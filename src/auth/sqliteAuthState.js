import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BufferJSON, openSqliteAuthStore, proto } from "baileys";

const META = "baileys-store-v1";
const recovery = () =>
	new Error(
		"WhatsApp storage is incomplete or mismatched. Stop WA2DC and check both SQLite files in storage before restarting. No pairing was started.",
	);

function decode(raw) {
	try {
		return JSON.parse(raw, BufferJSON.reviver);
	} catch {
		throw recovery();
	} // JSON errors can contain private key material.
}

// Legacy keys used filename escaping, even though they lived in SQLite.
// Decode only the delimiters that belong to each namespace.
export function legacyState(db) {
	const raw = db.getAuthCreds();
	if (raw === null) {
		if (db.listAuthFileKeys("").length) throw recovery();
		return null;
	}
	const creds = decode(raw);
	if (!creds?.me?.id || !creds.account) {
		if (
			!creds ||
			creds.registered ||
			creds.account ||
			db.listAuthFileKeys("").length
		)
			throw recovery();
		// An unfinished QR/code request is not a linked device.
		return null;
	}
	return {
		creds,
		keys: {
			async *list(type) {
				const prefix = `${type}-`;
				const files = db
					.listAuthFileKeys(prefix)
					.filter(
						(name) =>
							name.endsWith(".json") &&
							!(type === "sender-key" && name.startsWith("sender-key-memory-")),
					);
				for (let i = 0; i < files.length; i += 250) {
					const batch = files.slice(i, i + 250);
					const rows = db.getAuthKeys(batch);
					for (const name of batch) {
						let id = name.slice(prefix.length, -5);
						let value = decode(rows[name]);
						if (type === "sender-key") id = id.replaceAll("--", "::");
						if (type === "app-state-sync-key") {
							id = id.replaceAll("__", "/");
							value = proto.Message.AppStateSyncKeyData.fromObject(value);
						}
						yield [id, value];
					}
				}
			},
		},
	};
}

async function protectFile(file, create = false) {
	const stat = await fs.lstat(file).catch((err) => {
		if (err.code !== "ENOENT") throw err;
	});
	if (!stat) {
		if (create) await (await fs.open(file, "wx", 0o600)).close();
		return false;
	}
	if (!stat.isFile() || stat.nlink !== 1) throw recovery();
	if (process.platform !== "win32") await fs.chmod(file, 0o600);
	return true;
}

async function verifyImport(account, source) {
	const { creds, keys } = account.state;
	if (
		creds.me?.id !== source.creds.me.id ||
		!Buffer.from(creds.signedIdentityKey.public).equals(
			source.creds.signedIdentityKey.public,
		) ||
		!Buffer.from(creds.noiseKey.public).equals(source.creds.noiseKey.public)
	)
		throw recovery();
	// Baileys moves PN sessions to LIDs and rotates own group keys. These
	// namespaces have stable IDs and must survive unchanged.
	for (const [type, field] of [
		["app-state-sync-key", "keyData"],
		["pre-key", "private"],
	]) {
		const batch = [];
		const check = async () => {
			const rows = await keys.get(
				type,
				batch.map(([id]) => id),
			);
			for (const [id, value] of batch) {
				if (
					!rows[id]?.[field] ||
					!Buffer.from(rows[id][field]).equals(value[field])
				)
					throw recovery();
			}
			batch.length = 0;
		};
		for await (const entry of source.keys.list(type)) {
			batch.push(entry);
			if (batch.length === 250) await check();
		}
		if (batch.length) await check();
	}
}

async function initialize(db, dbPath, logger) {
	let marker = decode(db.getMeta(META));
	const present = await protectFile(dbPath);
	for (const suffix of ["-wal", "-shm", "-journal"]) {
		if ((await protectFile(dbPath + suffix)) && !present) throw recovery();
	}
	if (!marker) {
		if (present) throw recovery();
		marker = {
			phase: "pending",
			id: randomUUID(),
			source: db.authFingerprint(),
		};
		db.authTransition(() => db.setMeta(META, JSON.stringify(marker)));
	}
	const { id, phase } = marker;
	if (!id || !["pending", "active", "reset"].includes(phase)) throw recovery();
	if (phase === "pending") {
		if (marker.source !== db.authFingerprint()) throw recovery();
	} else if (
		!present ||
		db.getAuthCreds() !== null ||
		db.listAuthFileKeys("").length
	)
		throw recovery();

	const source = phase === "pending" ? legacyState(db) : null;
	if (!present && (await protectFile(dbPath, true))) throw recovery();
	const open = () =>
		openSqliteAuthStore({ dbPath, driver: "node:sqlite", synchronous: "full" });
	let store = await open();
	try {
		const accounts = await store.listAccounts();
		if (
			accounts.some((a) => a.id !== id) ||
			(phase === "active" && !accounts.length)
		)
			throw recovery();
		if (phase === "reset") await store.deleteAccount(id);
		if (phase === "pending") {
			if (source) {
				if (!accounts.length) await store.importAccount(id, source);
				// Reopen from disk even after an interrupted import. Never
				// activate the source and destination sockets together.
				await store.close();
				store = await open();
				const check = await store.account(id, { readOnly: true });
				try {
					await verifyImport(check, source);
				} finally {
					await check.close();
				}
			} else if (accounts[0]?.jid) throw recovery();
		}
		const account = await store.account(id);
		if (phase !== "active") {
			db.authTransition(() => {
				if (phase === "pending") {
					if (marker.source !== db.authFingerprint()) throw recovery();
					db.clearAuthState();
				}
				db.setMeta(META, JSON.stringify({ phase: "active", id }));
			});
			if (source)
				logger?.info?.(
					"Migrated WhatsApp authentication to storage/baileys.sqlite. Protect this file separately from app database encryption.",
				);
		}
		return { account, store, id };
	} catch (error) {
		await store.close();
		throw error;
	}
}

// A separate SQLite lock spans the two databases, including crash recovery.
// The OS releases it on exit. Never unlink the lock while another process waits.
export async function openBridgeAuth(db, logger) {
	const dir = db.getStorageDir();
	const lockPath = path.join(dir, "baileys.lock");
	await protectFile(lockPath, true);
	const lock = new DatabaseSync(lockPath);
	try {
		lock.exec("BEGIN EXCLUSIVE");
		const { account, store, id } = await initialize(
			db,
			path.join(dir, "baileys.sqlite"),
			logger,
		);
		return {
			account,
			async reset() {
				db.authTransition(() =>
					db.setMeta(META, JSON.stringify({ phase: "reset", id })),
				);
				await store.deleteAccount(id);
			},
			async close() {
				// If flushing fails, retain ownership so close() can be retried.
				await account.close();
				await store.close();
				lock.close();
			},
		};
	} catch (error) {
		lock.close();
		throw error;
	}
}
