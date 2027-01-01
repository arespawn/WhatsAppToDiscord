import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openSqliteAuthStore } from "baileys";
import { initialize, protectFile, recovery } from "../auth/sqliteAuthState.js";
import { addresses, convertRow, lookup, putRow } from "./messageCodec.js";

const AUTH = "baileys-store-v1";
const FORMAT = "unified-v2";
const legacy = "wa2dc.sqlite";
const current = "baileys.sqlite";
const guard = (id) => `WA2DC unified v2 ${id}\n`;
const check = (ok) => {
	if (!ok) throw recovery();
};
const parse = (value) => {
	try {
		return JSON.parse(value);
	} catch {
		throw recovery();
	}
};

async function sync(file, dir = false) {
	if (dir && process.platform === "win32") return;
	const fd = await fs.open(file, dir ? "r" : "r+");
	try {
		await fd.sync();
	} finally {
		await fd.close();
	}
}
async function publish(file, value) {
	const temp = `${file}.${randomUUID()}`;
	await fs.writeFile(temp, value, { flag: "wx", mode: 0o600, flush: true });
	await fs.rename(temp, file);
	await sync(path.dirname(file), true);
}
async function digest(file) {
	if (!(await protectFile(file))) return null;
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(file)) hash.update(chunk);
	return hash.digest("hex");
}
async function inspect(file, stopped = false) {
	const exists = await protectFile(file);
	for (const suffix of ["-wal", "-shm", "-journal"]) {
		if (await protectFile(file + suffix)) check(exists && !stopped);
	}
	return exists;
}

function verify(connection) {
	check(
		connection.prepare("PRAGMA integrity_check").get().integrity_check === "ok",
	);
}
async function seal(file) {
	check((await fs.stat(file)).size > 0);
	const db = new DatabaseSync(file);
	try {
		check(db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get().busy === 0);
		verify(db);
	} finally {
		db.close();
	}
	await inspect(file, true);
	await sync(file);
	return digest(file);
}

async function copy(file, destination, hash) {
	await fs.copyFile(file, destination, fs.constants.COPYFILE_EXCL);
	await sync(destination);
	check((await digest(destination)) === hash);
}

async function validateAuth(db, file) {
	const marker = parse(db.getMeta(AUTH));
	check(marker?.id && ["active", "reset"].includes(marker.phase));
	const { account, store } = await initialize(db, file);
	try {
		await account.close();
	} finally {
		await store.close();
	}
}

async function fresh(file) {
	check(!(await protectFile(file, true)));
	const store = await openSqliteAuthStore({
		dbPath: file,
		driver: "node:sqlite",
		synchronous: "full",
	});
	const id = randomUUID();
	try {
		await (await store.account(id)).close();
	} finally {
		await store.close();
	}
	return JSON.stringify({ phase: "active", id });
}

function copyApp(source, db, reset, logger) {
	let count = 0;
	const rows = () =>
		source._db.prepare("SELECT key,value FROM app_state").iterate();
	db.transaction(() => {
		for (const { key, value } of rows()) {
			if (
				reset &&
				["lastMessages", "lastTimestamp", "callReplies"].includes(key)
			)
				continue;
			const decoded = source._decodeStoredValue(value);
			if (
				[
					"settings",
					"chats",
					"contacts",
					"lastMessages",
					"callRooms",
					"callReplies",
				].includes(key)
			) {
				const data = parse(decoded);
				check(data && typeof data === "object");
			}
			db.setAppState(key, decoded);
			count++;
		}
		for (const { key, value } of source._db
			.prepare("SELECT key,value FROM meta")
			.iterate()) {
			if (!["encryption", AUTH, FORMAT].includes(key)) db.setMeta(key, value);
		}
	});
	let skipped = 0;
	if (!reset) {
		const cache = source._db
			.prepare(
				"SELECT * FROM (SELECT * FROM message_store WHERE expires_at>? ORDER BY updated_at DESC LIMIT 10000) ORDER BY updated_at ASC",
			)
			.iterate(Date.now());
		for (;;) {
			const batch = [];
			while (batch.length < 250) {
				const item = cache.next();
				if (item.done) break;
				batch.push(item.value);
			}
			if (!batch.length) break;
			db.transaction(() => {
				for (const row of batch) {
					let converted;
					try {
						converted = convertRow(row, source._decodeStoredValue(row.value));
					} catch {
						skipped++;
						continue;
					}
					const { msg, encoded, expiry } = converted;
					if (expiry <= Date.now()) continue;
					// A beta.5 newsletter may have two copies. Retain the local key
					// and make the server key an alias regardless of insertion order.
					if (
						addresses(msg).length === 1 &&
						db
							._prepare(
								"SELECT 1 FROM wa2dc_message_aliases WHERE chat=? AND id=? AND cache_key<>?",
							)
							.get(msg.key.remoteJid, msg.key.id, lookup(msg.key))
					)
						continue;
					for (const alias of addresses(msg).slice(1))
						db._prepare("DELETE FROM wa2dc_messages WHERE cache_key=?").run(
							lookup(alias),
						);
					const key = putRow(db, msg, encoded, expiry, row.updated_at);
					check(
						db.getMessageStore(key)?.value === encoded || expiry <= Date.now(),
					);
				}
			});
			if (batch.length < 250) break;
		}
	}
	if (skipped)
		logger?.warn?.(
			{ skipped },
			"Skipped unreadable temporary messages during the upgrade.",
		);
	return () => {
		check(
			db._db.prepare("SELECT count(*) AS n FROM wa2dc_app_state").get().n ===
				count,
		);
		for (const { key, value } of rows()) {
			if (
				reset &&
				["lastMessages", "lastTimestamp", "callReplies"].includes(key)
			)
				continue;
			check(db.getAppState(key) === source._decodeStoredValue(value));
		}
	};
}

async function stage(db, plan, work, backup, logger) {
	const file = path.join(work, current);
	const source = Object.assign(Object.create(db), {
		_db: null,
		_lock: null,
		_statements: new Map(),
		_updates: new Map(),
	});
	let marker,
		reset = false;
	try {
		if (plan.app) {
			const from = path.join(work, legacy);
			await copy(path.join(backup, legacy), from, plan.app);
			source.openFile(from, { legacy: true });
			const before = parse(source.getMeta(AUTH));
			reset = before?.phase === "reset";
			if (plan.auth) {
				check(before);
				await copy(path.join(backup, current), file, plan.auth);
			}
			await validateLegacy(source, file);
			marker = source.getMeta(AUTH);
		} else marker = await fresh(file);
		const passphrase =
			plan.app && (!source._encryption.enabled || plan.remove)
				? ""
				: process.env.WA2DC_DB_PASSPHRASE;
		db.openFile(file, { create: true, passphrase });
		db.setMeta(AUTH, marker);
		const compare = plan.app && copyApp(source, db, reset, logger);
		db.setMeta(FORMAT, plan.id);
		db.closeFile();
		db.openFile(file, { passphrase });
		if (compare) compare();
		await validateAuth(db, file);
		check(db.getMeta(FORMAT) === plan.id);
	} finally {
		source.closeFile();
		db.closeFile();
	}
	return seal(file);
}

async function validateLegacy(source, file) {
	const { account, store } = await initialize(source, file);
	try {
		await account.close();
	} finally {
		await store.close();
	}
}

// Nothing connects while the intent exists. Once ready, recovery only rolls
// forward from the verified stage. A backup is never a live login candidate.
async function convert(db, dir, logger) {
	const old = path.join(dir, legacy),
		live = path.join(dir, current);
	const intent = path.join(dir, ".wa2dc-upgrade");
	let plan;
	if (await protectFile(intent)) {
		plan = parse(await fs.readFile(intent, "utf8"));
		const validHash = (value) =>
			typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
		check(
			plan?.version === 2 &&
				/^[a-f0-9-]{36}$/.test(plan.id) &&
				typeof plan.remove === "boolean" &&
				(plan.app === null || validHash(plan.app)) &&
				(plan.auth === null || (plan.app && validHash(plan.auth))) &&
				(plan.ready === undefined || validHash(plan.ready)),
		);
	} else {
		const app = await inspect(old),
			auth = await inspect(live);
		check(app || !auth);
		if (!app)
			check(
				!(await fs.readdir(dir)).some((name) =>
					/^(recovery-|\.stage-|\.snapshot-)/.test(name),
				),
			);
		if (app) {
			db.openFile(old, { legacy: true });
			try {
				const marker = parse(db.getMeta(AUTH));
				check(!auth || marker);
				check(auth || !marker || marker.phase === "pending");
				check(
					db._db
						.prepare(
							"SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
						)
						.all()
						.map((row) => row.name)
						.join(",") === "app_state,auth_creds,auth_keys,message_store,meta",
				);
			} finally {
				db.closeFile();
			}
		}
		const stats = await fs.statfs(dir);
		let needed = 0;
		for (const file of [old, live])
			if (await protectFile(file)) needed += (await fs.stat(file)).size;
		if (stats.bavail * stats.bsize <= needed * 4 + 4194304)
			throw new Error("Insufficient free space for a verified SQLite upgrade.");
		plan = {
			version: 2,
			id: randomUUID(),
			app: app ? await seal(old) : null,
			auth: auth ? await seal(live) : null,
			remove: process.env.WA2DC_REMOVE_DB_PASSPHRASE === "1",
		};
		await publish(intent, JSON.stringify(plan));
	}
	const work = path.join(dir, `.stage-${plan.id}`);
	const backup = path.join(dir, `recovery-${plan.id}`);
	const unchanged = async (file, hash) => {
		await inspect(file, true);
		check((await digest(file)) === hash);
	};
	if (plan.app) {
		if (!plan.snapshot) {
			await unchanged(old, plan.app);
			await unchanged(live, plan.auth);
			const tmp = await fs.mkdtemp(path.join(dir, ".snapshot-"));
			try {
				await copy(old, path.join(tmp, legacy), plan.app);
				if (plan.auth) await copy(live, path.join(tmp, current), plan.auth);
				await sync(tmp, true);
				await fs.rename(tmp, backup);
			} catch (error) {
				await fs.rm(tmp, { recursive: true, force: true });
				if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(error.code)) throw error;
			}
		}
		check((await fs.lstat(backup)).isDirectory());
		if (process.platform !== "win32") await fs.chmod(backup, 0o700);
		await unchanged(path.join(backup, legacy), plan.app);
		await unchanged(path.join(backup, current), plan.auth);
		if (!plan.snapshot) {
			plan.snapshot = true;
			await publish(intent, JSON.stringify(plan));
		}
	}
	if (!plan.ready) {
		await unchanged(old, plan.app);
		await unchanged(live, plan.auth);
		await fs.rm(work, { recursive: true, force: true });
		await fs.mkdir(work, { mode: 0o700 });
		plan.ready = await stage(db, plan, work, backup, logger);
		await sync(work, true);
		await publish(intent, JSON.stringify(plan));
	}
	const staged = path.join(work, current);
	const blocked = await readGuard(old);
	if (!blocked) {
		await unchanged(old, plan.app);
		await unchanged(live, plan.auth);
		await unchanged(staged, plan.ready);
		await publish(old, guard(plan.id));
	} else check(blocked === plan.id);
	if (await protectFile(staged)) {
		await unchanged(live, plan.auth);
		await unchanged(staged, plan.ready);
		await fs.rename(staged, live);
		await sync(dir, true);
	}
	await unchanged(live, plan.ready);
	await fs.rm(work, { recursive: true, force: true });
	await fs.unlink(intent);
	await sync(dir, true);
	if (plan.app)
		logger?.info?.(
			"Unified SQLite migration complete. Keep the protected recovery directory and original passphrase until recovery is no longer needed.",
		);
}

async function readGuard(file) {
	if (
		!(await protectFile(file)) ||
		(await fs.stat(file)).size !== guard("x".repeat(36)).length
	)
		return null;
	const value = await fs.readFile(file, "utf8");
	const id = value.slice(-37, -1);
	check(value === guard(id));
	return id;
}

export async function prepareDatabase(db, logger) {
	const dir = db.getStorageDir(),
		file = db.getDbPath(),
		old = path.join(dir, legacy);
	const pending = await protectFile(path.join(dir, ".wa2dc-upgrade"));
	if (pending || !(await readGuard(old))) await convert(db, dir, logger);
	check(await inspect(file));
	await inspect(old, true);
	db.openFile(file);
	check(db.getMeta(FORMAT) === (await readGuard(old)));
	db._db
		.prepare("SELECT key,value,updated_at FROM wa2dc_app_state LIMIT 0")
		.all();
	db._db
		.prepare(
			"SELECT cache_key,value,expires_at,updated_at FROM wa2dc_messages LIMIT 0",
		)
		.all();
	db._db
		.prepare(
			"SELECT chat,id,direction,cache_key,stamp,starred FROM wa2dc_message_aliases LIMIT 0",
		)
		.all();
	db._db
		.prepare(
			"SELECT chat,id,direction,cutoff,expires FROM wa2dc_deletions LIMIT 0",
		)
		.all();
	const appTables = db._db
		.prepare(
			"SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'wa2dc_*'",
		)
		.all();
	check(appTables.length === 5);
	await validateAuth(db, file);
}
