import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { setTimeout as delay } from "node:timers/promises";
import { acquireLock, recovery } from "../auth/sqliteAuthState.js";
import { prepareDatabase } from "./unified.js";

const STORAGE_DIR_MODE = 0o700;

const ENCRYPTION_CHECK_VALUE = "WA2DC-ENCRYPTION-CHECK-v1";

const deriveKey = (passphrase, saltBase64url) => {
	const salt = Buffer.from(saltBase64url, "base64url");
	return crypto.scryptSync(passphrase, salt, 32);
};

const encryptPayload = (value, key) => {
	const iv = crypto.randomBytes(12);
	const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
	const encrypted = Buffer.concat([
		cipher.update(value, "utf8"),
		cipher.final(),
	]);
	const tag = cipher.getAuthTag();
	return JSON.stringify({
		v: 1,
		alg: "aes-256-gcm",
		iv: iv.toString("base64url"),
		tag: tag.toString("base64url"),
		data: encrypted.toString("base64url"),
	});
};

const decryptPayload = (encoded, key) => {
	let payload;
	try {
		payload = JSON.parse(encoded);
	} catch {
		throw new Error("Failed to parse encrypted payload");
	}

	if (payload?.v !== 1 || payload?.alg !== "aes-256-gcm") {
		throw new Error("Unsupported encrypted payload envelope");
	}

	const iv = Buffer.from(payload.iv, "base64url");
	const tag = Buffer.from(payload.tag, "base64url");
	const data = Buffer.from(payload.data, "base64url");
	const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
	decipher.setAuthTag(tag);
	const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
	return decrypted.toString("utf8");
};

const sqliteStore = {
	_storageDir: "./storage",
	_dbFileName: "baileys.sqlite",
	_db: null,
	_statements: new Map(),
	_encryption: { enabled: false, key: null },
	_logger: null,

	setStorageDir(storageDir) {
		this._storageDir = storageDir;
	},

	getStorageDir() {
		return this._storageDir;
	},

	getDbPath() {
		return path.join(this._storageDir, this._dbFileName);
	},

	async ensureStorageDir() {
		await fs.mkdir(this._storageDir, {
			recursive: true,
			mode: STORAGE_DIR_MODE,
		});
		if (process.platform !== "win32") {
			await fs.chmod(this._storageDir, STORAGE_DIR_MODE).catch(() => {});
		}
	},

	_ensureDbReady() {
		if (!this._db) {
			throw new Error("SQLite store is not initialized");
		}
	},

	isReady() {
		return !!this._db;
	},

	_prepare(sql) {
		this._ensureDbReady();
		if (this._legacy)
			sql = sql
				.replaceAll("wa2dc_meta", "meta")
				.replaceAll("wa2dc_app_state", "app_state")
				.replaceAll("wa2dc_messages", "message_store");
		let statement = this._statements.get(sql);
		if (!statement) {
			statement = this._db.prepare(sql);
			this._statements.set(sql, statement);
		}
		return statement;
	},

	_decodeStoredValue(value) {
		if (!this._encryption.enabled) {
			return value;
		}
		return decryptPayload(value, this._encryption.key);
	},

	_encodeStoredValue(value) {
		if (!this._encryption.enabled) {
			return value;
		}
		return encryptPayload(value, this._encryption.key);
	},

	_getMetaValue(key) {
		const row = this._prepare("SELECT value FROM wa2dc_meta WHERE key = ?").get(
			key,
		);
		return row?.value ?? null;
	},

	_setMetaValue(key, value) {
		this._prepare(`
      INSERT INTO wa2dc_meta (key, value)
      VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, value);
	},

	_configureEncryption(passphraseRaw) {
		const passphrase = typeof passphraseRaw === "string" ? passphraseRaw : "";
		const encryptionMetaRaw = this._getMetaValue("encryption");

		if (!encryptionMetaRaw) {
			if (!passphrase) {
				this._setMetaValue(
					"encryption",
					JSON.stringify({ v: 1, enabled: false }),
				);
				this._encryption = { enabled: false, key: null };
				return;
			}

			const salt = crypto.randomBytes(16).toString("base64url");
			const key = deriveKey(passphrase, salt);
			const check = encryptPayload(ENCRYPTION_CHECK_VALUE, key);
			this._setMetaValue(
				"encryption",
				JSON.stringify({
					v: 1,
					enabled: true,
					kdf: "scrypt",
					salt,
					check,
				}),
			);
			this._encryption = { enabled: true, key };
			this._logger?.info?.("WA2DC SQLite payload encryption is enabled.");
			return;
		}

		let encryptionMeta;
		try {
			encryptionMeta = JSON.parse(encryptionMetaRaw);
		} catch {
			throw new Error("Invalid SQLite encryption metadata");
		}

		if (
			encryptionMeta?.v !== 1 ||
			typeof encryptionMeta.enabled !== "boolean" ||
			(encryptionMeta.enabled && encryptionMeta.kdf !== "scrypt")
		)
			throw recovery();
		if (!encryptionMeta.enabled) {
			this._encryption = { enabled: false, key: null };
			if (passphrase) {
				this._logger?.warn?.(
					"WA2DC_DB_PASSPHRASE is set, but existing SQLite DB is not encrypted. Ignoring passphrase.",
				);
			}
			return;
		}

		if (!passphrase) {
			throw new Error(
				"SQLite DB is encrypted but WA2DC_DB_PASSPHRASE is not set.",
			);
		}

		if (!encryptionMeta.salt || !encryptionMeta.check) {
			throw new Error("SQLite encryption metadata is incomplete.");
		}

		const key = deriveKey(passphrase, encryptionMeta.salt);
		let checkValue;
		try {
			checkValue = decryptPayload(encryptionMeta.check, key);
		} catch {
			throw new Error("Invalid WA2DC_DB_PASSPHRASE for encrypted SQLite DB.");
		}

		if (checkValue !== ENCRYPTION_CHECK_VALUE) {
			throw new Error("Invalid WA2DC_DB_PASSPHRASE for encrypted SQLite DB.");
		}

		this._encryption = { enabled: true, key };
	},

	async init({ logger } = {}) {
		if (this._db && !this._opening) return;
		this._opening ??= this._start(logger).finally(() => {
			this._opening = null;
		});
		return this._opening;
	},

	async _start(logger) {
		this._logger = logger;
		await this.ensureStorageDir();
		this._lock = await acquireLock(this._storageDir);
		try {
			await prepareDatabase(this, logger);
		} catch (error) {
			this.close();
			throw error;
		}
	},

	openFile(
		file,
		{
			legacy = false,
			create = false,
			passphrase = process.env.WA2DC_DB_PASSPHRASE,
		} = {},
	) {
		this._legacy = legacy;
		this._db = new DatabaseSync(file);
		try {
			this._db.exec(
				"PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=0; PRAGMA foreign_keys=ON;",
			);
			if (create && !legacy)
				this._db.exec(`
      CREATE TABLE wa2dc_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE wa2dc_app_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE wa2dc_messages (
        cache_key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE wa2dc_message_aliases (
        chat TEXT NOT NULL, id TEXT NOT NULL, direction INTEGER NOT NULL,
        cache_key TEXT NOT NULL REFERENCES wa2dc_messages(cache_key) ON DELETE CASCADE,
        stamp INTEGER NOT NULL, starred INTEGER NOT NULL,
        PRIMARY KEY(chat,id,direction)
      );
      CREATE INDEX wa2dc_alias_parent ON wa2dc_message_aliases(cache_key);
      CREATE TABLE wa2dc_deletions (
        chat TEXT NOT NULL, id TEXT NOT NULL, direction INTEGER NOT NULL,
        cutoff INTEGER NOT NULL, expires INTEGER NOT NULL,
        PRIMARY KEY(chat,id,direction)
      );
      CREATE INDEX wa2dc_delete_expiry ON wa2dc_deletions(expires);
      CREATE INDEX idx_wa2dc_messages_expires_at ON wa2dc_messages(expires_at);
      CREATE INDEX idx_wa2dc_messages_updated_at ON wa2dc_messages(updated_at);
`);
			if (!create && !this.getMeta("encryption")) throw recovery();
			this._configureEncryption(passphrase);
		} catch (error) {
			this.closeFile();
			throw error;
		}
	},

	closeFile() {
		this._messageState = null;
		this._db?.close();
		this._db = null;
		this._statements.clear();
		this._encryption = { enabled: false, key: null };
	},

	close() {
		if (this._pending || this._claimed)
			throw new Error("Flush WhatsApp storage before closing");
		this.closeFile();
		this._lock?.close();
		this._lock = null;
		this._failure = null;
	},

	// Baileys may yield with a write transaction open on this same JS thread.
	// Never sleep inside SQLite. Retry the entire synchronous unit in FIFO order.
	write(work) {
		if (this._failure) throw this._failure;
		const deadline = performance.now() + 5000;
		const busy = (error) => (error.errcode & 255) === 5;
		if (!this._pending) {
			try {
				return work();
			} catch (error) {
				if (!busy(error)) throw error;
			}
		}
		if (this._queued >= 10000) throw new Error("SQLite write backlog full");
		this._queued = (this._queued ?? 0) + 1;
		const task = Promise.resolve(this._pending).then(async () => {
			for (let ms = 2; ; ms = Math.min(50, ms * 2)) {
				if (this._failure) throw this._failure;
				try {
					return work();
				} catch (error) {
					if (!busy(error) || performance.now() >= deadline) throw error;
					await delay(ms);
				}
			}
		});
		const tail = task
			.catch((error) => {
				if (!this._failure)
					this._logger?.error?.(
						"SQLite write failed. Stop WA2DC and check storage.",
					);
				this._failure = error;
			})
			.finally(() => {
				this._queued--;
				if (this._pending === tail) this._pending = null;
			});
		this._pending = tail;
		return task;
	},

	async flush() {
		while (this._pending) await this._pending;
		if (this._failure) throw this._failure;
	},

	resetAccountCache() {
		this.clearMessageStore();
		this._db.exec("DELETE FROM wa2dc_deletions");
		this._messageState = null;
		this._db.exec(
			"DELETE FROM wa2dc_app_state WHERE key IN ('lastMessages','lastTimestamp','callReplies')",
		);
	},

	transaction(work) {
		this._ensureDbReady();
		this._db.exec("BEGIN IMMEDIATE");
		try {
			const result = work();
			this._db.exec("COMMIT");
			return result;
		} catch (err) {
			this._db.exec("ROLLBACK");
			throw err;
		}
	},

	getMeta(key) {
		return this._getMetaValue(key);
	},

	setMeta(key, value) {
		this._setMetaValue(key, value);
	},

	_updates: new Map(),
	getAppState(key) {
		if (this._updates.has(key)) return this._updates.get(key).value;
		const row = this._prepare(
			"SELECT value FROM wa2dc_app_state WHERE key = ?",
		).get(key);
		if (!row) {
			return null;
		}
		return this._decodeStoredValue(row.value);
	},

	setAppState(key, value) {
		if (this._db?.isTransaction) return this._put(key, value);
		const update = { value };
		const task = this.write(() => this._put(key, value));
		if (!task) return;
		this._updates.set(key, update);
		const done = () => {
			if (this._updates.get(key) === update) this._updates.delete(key);
		};
		task.then(done, done);
		return task;
	},
	_put(key, value) {
		const now = Date.now();
		this._prepare(`
      INSERT INTO wa2dc_app_state (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(key, this._encodeStoredValue(value), now);
	},

	authTransition(work) {
		return this.transaction(work);
	},

	// Detect writes from an older client between an interrupted copy and retry.
	authFingerprint() {
		const hash = crypto.createHash("sha256");
		for (const row of this._prepare("SELECT value FROM auth_creds").iterate())
			hash.update(JSON.stringify(row));
		for (const row of this._prepare(
			"SELECT file_key, value FROM auth_keys ORDER BY file_key",
		).iterate())
			hash.update(JSON.stringify(row));
		return hash.digest("hex");
	},

	getAuthCreds() {
		if (!this._legacy) return null;
		const row = this._prepare(
			"SELECT value FROM auth_creds WHERE id = 1",
		).get();
		if (!row) {
			return null;
		}
		return this._decodeStoredValue(row.value);
	},

	setAuthCreds(value) {
		const now = Date.now();
		this._prepare(`
      INSERT INTO auth_creds (id, value, updated_at)
      VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(this._encodeStoredValue(value), now);
	},

	listAuthFileKeys(prefix) {
		if (!this._legacy) return [];
		return this._prepare(
			"SELECT file_key FROM auth_keys WHERE substr(file_key,1,length(?))=?",
		)
			.all(prefix, prefix)
			.map((row) => row.file_key);
	},

	getAuthKeys(fileKeys = []) {
		const result = {};
		const stmt = this._prepare(
			"SELECT value FROM auth_keys WHERE file_key = ?",
		);
		for (const fileKey of fileKeys) {
			const row = stmt.get(fileKey);
			if (row) {
				result[fileKey] = this._decodeStoredValue(row.value);
			}
		}
		return result;
	},

	setAuthKeys(entries = {}) {
		const now = Date.now();
		const stmt = this._prepare(`
      INSERT INTO auth_keys (file_key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(file_key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `);

		for (const [fileKey, value] of Object.entries(entries)) {
			stmt.run(fileKey, this._encodeStoredValue(value), now);
		}
	},

	deleteAuthKeys(fileKeys = []) {
		const stmt = this._prepare("DELETE FROM auth_keys WHERE file_key = ?");
		for (const fileKey of fileKeys) {
			stmt.run(fileKey);
		}
	},

	clearAuthState() {
		this._ensureDbReady();
		this._db.exec("DELETE FROM auth_keys; DELETE FROM auth_creds;");
	},

	getMessageStore(cacheKey) {
		const row = this._prepare(
			"SELECT value, expires_at AS expiresAt FROM wa2dc_messages WHERE cache_key = ?",
		).get(cacheKey);
		if (!row) {
			return null;
		}
		if (row.expiresAt <= Date.now()) {
			this._prepare("DELETE FROM wa2dc_messages WHERE cache_key = ?").run(
				cacheKey,
			);
			return null;
		}
		return {
			value: this._decodeStoredValue(row.value),
			expiresAt: row.expiresAt,
		};
	},

	setMessageStore(cacheKey, value, expiresAt, now = Date.now()) {
		this._prepare(`
      INSERT INTO wa2dc_messages (cache_key, value, expires_at, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(cache_key)
      DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at, updated_at = excluded.updated_at
    `).run(cacheKey, this._encodeStoredValue(value), expiresAt, now);
	},

	writeAndPruneMessage(cacheKey, value, expiresAt, maxEntries) {
		this.transaction(() => {
			this.setMessageStore(cacheKey, value, expiresAt);
			this.pruneMessageStore(maxEntries);
		});
	},

	pruneMessageStore(maxEntries) {
		const now = Date.now();
		this._prepare("DELETE FROM wa2dc_messages WHERE expires_at <= ?").run(now);
		if (!Number.isFinite(maxEntries) || maxEntries <= 0) {
			return;
		}
		this._prepare(`
      DELETE FROM wa2dc_messages
      WHERE cache_key IN (
        SELECT cache_key FROM wa2dc_messages
        ORDER BY updated_at ASC
        LIMIT MAX(0, (SELECT COUNT(*) FROM wa2dc_messages) - ?)
      )
    `).run(maxEntries);
	},

	clearMessageStore() {
		this._prepare("DELETE FROM wa2dc_messages").run();
	},
};

export default sqliteStore;
