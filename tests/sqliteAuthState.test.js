import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
	BufferJSON,
	Curve,
	DEFAULT_CONNECTION_CONFIG,
	initAuthCreds,
	openSqliteAuthStore,
} from "baileys";
import { makeSocket } from "baileys/lib/Socket/socket.js";
import { legacyState, openBridgeAuth } from "../src/auth/sqliteAuthState.js";
import db from "../src/persistence/sqliteStore.js";
import storage from "../src/storage.js";
import { legacyFixture } from "./legacySqlite.js";

async function setup(t, encrypted = false) {
	const original = storage._storageDir;
	const pass = process.env.WA2DC_DB_PASSPHRASE;
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wa2dc-account-"));
	await storage.close();
	storage._storageDir = dir;
	process.env.WA2DC_DB_PASSPHRASE = encrypted ? "test only" : "";
	t.after(async () => {
		await storage.close();
		storage._storageDir = original;
		if (pass === undefined) delete process.env.WA2DC_DB_PASSPHRASE;
		else process.env.WA2DC_DB_PASSPHRASE = pass;
		await fs.rm(dir, { recursive: true, force: true });
	});
	db.setStorageDir(dir);
	legacyFixture(db, dir);
	return path.join(dir, "baileys.sqlite");
}

function seed() {
	const creds = {
		...initAuthCreds(),
		registered: true,
		me: { id: "123:2@s.whatsapp.net", lid: "345:2@lid" },
		account: {
			details: Buffer.alloc(10, 1),
			accountSignature: Buffer.alloc(64, 2),
			accountSignatureKey: Buffer.alloc(32, 3),
			deviceSignature: Buffer.alloc(64, 4),
		},
		routingInfo: Buffer.from([255, 254, 253]),
		accountSyncCounter: 9,
		futureField: "retained",
	};
	const encode = (data) => JSON.stringify(data, BufferJSON.replacer);
	db.setAuthCreds(encode(creds));
	db.setAuthKeys({
		"app-state-sync-key-____8=.json": encode({ keyData: Buffer.alloc(32, 2) }),
		"app-state-sync-key-____8=.1.json": encode({
			keyData: Buffer.alloc(32, 1),
		}),
		"pre-key-2.json": encode(Curve.generateKeyPair()),
		"sender-key-memory-group.json": encode({ abc: true }),
		"device-list-123.json": encode(["2"]),
		"lid-mapping-123.json": encode("345"),
		"message-secret-123@lid_123@lid_ABC.json": encode({
			secret: Buffer.alloc(32, 3),
		}),
	});
	db.setAppState("whatsapp-browser-profile", '["13","Android",""]');
	db.setAppState("chats", '{"test":1}');
	return creds;
}

for (const encrypted of [false, true])
	test(`migrates a linked ${encrypted ? "encrypted" : "plain"} WA2DC database and reconnects offline`, async (t) => {
		const file = await setup(t, encrypted);
		const original = seed();
		db.close();
		if (encrypted) {
			await storage.close();
			process.env.WA2DC_DB_PASSPHRASE = "wrong";
			await assert.rejects(storage.whatsappAuth(), /passphrase/i);
			await assert.rejects(fs.stat(file), { code: "ENOENT" });
			process.env.WA2DC_DB_PASSPHRASE = "test only";
		}
		const first = await storage.whatsappAuth();
		assert.equal(first.state.creds.me.id, original.me.id);
		assert.deepEqual(
			first.state.creds.noiseKey.public,
			original.noiseKey.public,
		);
		assert.equal(db.getAuthCreds(), null);
		assert.deepEqual(db.listAuthFileKeys(""), []);
		assert.equal(db.getAppState("chats"), '{"test":1}');
		assert.equal(
			db.getAppState("whatsapp-browser-profile"),
			'["13","Android",""]',
		);
		if (process.platform !== "win32") {
			assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
			assert.equal((await fs.stat(path.dirname(file))).mode & 0o777, 0o700);
		}
		first.state.creds.accountSyncCounter++;
		await first.saveCreds();
		await storage.close();
		const { state } = await storage.whatsappAuth();
		assert.equal(state.creds.accountSyncCounter, 10);
		assert.equal(state.creds.futureField, "retained");
		const keys = await state.keys.get("app-state-sync-key", ["//8=", "//8=.1"]);
		assert.deepEqual(Buffer.from(keys["//8="].keyData), Buffer.alloc(32, 2));
		assert.deepEqual(Buffer.from(keys["//8=.1"].keyData), Buffer.alloc(32, 1));
		assert.deepEqual((await state.keys.get("device-list", ["123"]))["123"], [
			"2",
		]);
		const id = "123@lid_123@lid_ABC";
		assert.deepEqual(
			Buffer.from((await state.keys.get("message-secret", [id]))[id].secret),
			Buffer.alloc(32, 3),
		);
		for (const url of [
			DEFAULT_CONNECTION_CONFIG.waWebSocketUrl,
			"wss://custom.example/ws/chat",
		]) {
			const socket = makeSocket({
				...DEFAULT_CONNECTION_CONFIG,
				waWebSocketUrl: url,
				autoConnect: false,
				auth: state,
			});
			try {
				assert.equal(
					socket.ws.url.searchParams.get("ED"),
					String(url).includes("custom.example")
						? null
						: original.routingInfo.toString("base64url"),
				);
			} finally {
				await socket.destroy();
			}
		}
		await storage.close();
		const official = await openSqliteAuthStore({
			dbPath: file,
			driver: "node:sqlite",
		});
		try {
			assert.deepEqual(
				(await official.listAccounts()).map((a) => a.jid),
				[original.me.id],
			);
		} finally {
			await official.close();
		}
	});

test("resumes a committed import before source retirement without linking twice", async (t) => {
	const file = await setup(t);
	const creds = seed();
	db.setMeta(
		"baileys-store-v1",
		JSON.stringify({
			phase: "pending",
			id: "one",
			source: db.authFingerprint(),
		}),
	);
	const store = await openSqliteAuthStore({
		dbPath: file,
		driver: "node:sqlite",
	});
	try {
		await store.importAccount("one", legacyState(db));
	} finally {
		await store.close();
	}
	db.close();
	const { state } = await storage.whatsappAuth();
	assert.equal(state.creds.me.id, creds.me.id);
	assert.equal(db.getAuthCreds(), null);
	await assert.rejects(openBridgeAuth(db), /locked/);
	await storage.clearAuthState();
	assert.equal((await storage.whatsappAuth()).state.creds.me, undefined);
	await storage.close();
	assert.equal((await storage.whatsappAuth()).state.creds.me, undefined);
});

test("failed import preserves source and refuses to resume after a legacy write", async (t) => {
	const file = await setup(t);
	seed();
	db.setAuthKeys({ "pre-key-12.json": "broken record" });
	const before = db.authFingerprint();
	db.close();
	await assert.rejects(storage.whatsappAuth(), /incomplete/);
	legacyFixture(db, path.dirname(file));
	assert.equal(db.authFingerprint(), before);
	db.deleteAuthKeys(["pre-key-12.json"]);
	db.close();
	await assert.rejects(storage.whatsappAuth(), /mismatched/);
	await assert.rejects(fs.access(file));
});

test("fresh account persists pending pairing and stops if the active database is lost", async (t) => {
	const file = await setup(t);
	db.close();
	const first = await storage.whatsappAuth();
	first.state.creds.pairingCode = "TESTCODE";
	await first.saveCreds();
	await storage.close();
	assert.equal(
		(await storage.whatsappAuth()).state.creds.pairingCode,
		"TESTCODE",
	);
	await storage.close();
	await fs.rename(file, `${file}.saved`);
	await assert.rejects(storage.whatsappAuth(), /incomplete/);
	await assert.rejects(fs.stat(file), { code: "ENOENT" });
});

test("official mixed key writes roll back together on SQLite failure", async (t) => {
	const file = await setup(t);
	seed();
	db.close();
	const {
		state: { keys },
	} = await storage.whatsappAuth();
	const second = new DatabaseSync(file);
	try {
		second.exec(
			"CREATE TRIGGER fail_write BEFORE INSERT ON baileys_sql_keys BEGIN SELECT RAISE(ABORT,'test failure'); END",
		);
		await assert.rejects(
			keys.set({ "device-list": { 123: null, 321: ["2"] } }),
			/test failure/,
		);
		second.exec("DROP TRIGGER fail_write");
		assert.deepEqual((await keys.get("device-list", ["123"]))["123"], ["2"]);
		await keys.set({ "device-list": { 123: null, 321: ["2"] } });
		const values = await keys.get("device-list", ["123", "321"]);
		assert.ok(!values["123"]);
		assert.deepEqual(values["321"], ["2"]);
	} finally {
		second.close();
	}
});

test("an unmatched destination cannot replace the original session", async (t) => {
	const file = await setup(t);
	seed();
	const before = db.authFingerprint();
	db.close();
	await fs.writeFile(file, "unrelated");
	await assert.rejects(storage.whatsappAuth(), /mismatched/);
	legacyFixture(db, path.dirname(file));
	assert.equal(db.authFingerprint(), before);
	assert.equal(await fs.readFile(file, "utf8"), "unrelated");
});

test("legacy group IDs and versioned sync keys retain their delimiters", async (t) => {
	await setup(t);
	seed();
	db.setAuthKeys({ "sender-key-12-45@g.us--345--2.json": "[1,2]" });
	const { keys } = legacyState(db);
	assert.deepEqual(await Array.fromAsync(keys.list("sender-key")), [
		["12-45@g.us::345::2", [1, 2]],
	]);
	assert.deepEqual(
		(await Array.fromAsync(keys.list("app-state-sync-key")))
			.map(([id]) => id)
			.sort(),
		["//8=", "//8=.1"],
	);
});

for (const remove of [true, false])
	test(`beta.5 upgrades with interrupted activation and passphrase removal = ${remove}`, async (t) => {
		const file = await setup(t, true),
			dir = path.dirname(file);
		const env = process.env.WA2DC_REMOVE_DB_PASSPHRASE;
		t.after(() => {
			if (env === undefined) delete process.env.WA2DC_REMOVE_DB_PASSPHRASE;
			else process.env.WA2DC_REMOVE_DB_PASSPHRASE = env;
		});
		process.env.WA2DC_REMOVE_DB_PASSPHRASE = remove ? "1" : "0";
		const before = seed();
		db.setAppState("private-extension", "a test secret");
		const { initialize, acquireLock } = await import(
			"../src/auth/sqliteAuthState.js"
		);
		const auth = await initialize(db, file);
		await auth.account.close();
		await auth.store.close();
		db.close();
		const rename = fs.rename;
		const interrupt = t.mock.method(fs, "rename", async (from, to) => {
			if (to === file) throw new Error("simulate interruption");
			await rename(from, to);
		});
		await assert.rejects(storage.ensureInitialized(), /simulate interruption/);
		interrupt.mock.restore();
		const old = path.join(dir, "wa2dc.sqlite");
		const downgrade = new DatabaseSync(old);
		try {
			assert.throws(
				() => downgrade.exec("PRAGMA journal_mode=WAL"),
				/not a database/,
			);
		} finally {
			downgrade.close();
		}
		const folders = async () =>
			(await fs.readdir(dir)).filter((f) => f.startsWith("recovery-"));
		const [folder] = await folders();
		const copy = path.join(dir, folder, "wa2dc.sqlite");
		const bytes = await fs.readFile(copy);
		assert.ok(!bytes.includes("a test secret"));
		if (process.platform !== "win32") {
			assert.equal((await fs.stat(copy)).mode & 0o777, 0o600);
			assert.equal((await fs.stat(path.dirname(copy))).mode & 0o777, 0o700);
		}
		await storage.ensureInitialized();
		await assert.rejects(acquireLock(dir), /locked/);
		assert.equal(db.getAppState("private-extension"), "a test secret");
		assert.equal(db._encryption.enabled, !remove);
		await storage.close();
		delete process.env.WA2DC_REMOVE_DB_PASSPHRASE;
		delete process.env.WA2DC_DB_PASSPHRASE;
		if (!remove) {
			await assert.rejects(storage.ensureInitialized(), /passphrase/i);
			process.env.WA2DC_DB_PASSPHRASE = "test only";
		}
		assert.equal(
			(await storage.whatsappAuth()).state.creds.me.id,
			before.me.id,
		);
		assert.equal(db.getAppState("private-extension"), "a test secret");
		assert.deepEqual(await folders(), [folder]);
		assert.deepEqual(await fs.readFile(copy), bytes);
	});

test("busy writes yield to the lock owner, stay ordered and drain on close", async (t) => {
	const file = await setup(t);
	seed();
	db.close();
	const auth = await storage.whatsappAuth();
	const other = new DatabaseSync(file);
	try {
		other.exec("BEGIN IMMEDIATE");
		const start = performance.now();
		const writes = Array.from({ length: 50 }, (_, i) =>
			db.setAppState("count", String(i)),
		);
		assert.ok(performance.now() - start < 1000);
		assert.equal(db.getAppState("count"), "49");
		await new Promise((resolve) => setTimeout(resolve, 20));
		other.exec("ROLLBACK");
		await Promise.all([
			...writes,
			auth.saveCreds(),
			auth.state.keys.set({ "device-list": { 456: ["8"] } }),
		]);
		await storage.close();
		assert.equal((await storage.get("count")).toString(), "49");
		const account = await storage.whatsappAuth();
		assert.deepEqual(
			(await account.state.keys.get("device-list", ["456"]))["456"],
			["8"],
		);
		assert.equal(
			other.prepare("pragma integrity_check").get().integrity_check,
			"ok",
		);
	} finally {
		other.close();
	}
});

test("low disk space stops before copying or retiring the source", async (t) => {
	const file = await setup(t);
	seed();
	db.close();
	const mock = t.mock.method(fs, "statfs", async () => ({
		bavail: 0,
		bsize: 1,
	}));
	await assert.rejects(storage.ensureInitialized(), /space/);
	mock.mock.restore();
	await assert.rejects(fs.stat(file), { code: "ENOENT" });
	assert.equal(
		(await storage.whatsappAuth()).state.creds.me.id,
		"123:2@s.whatsapp.net",
	);
});

for (const phase of ["snapshot", "stage", "guard", "cleanup"])
	test(`migration resumes after interruption during ${phase}`, async (t) => {
		const file = await setup(t);
		const dir = path.dirname(file);
		const original = seed();
		db.close();
		const [method, match] = {
			snapshot: [
				"rename",
				(_, to) => path.basename(to).startsWith("recovery-"),
			],
			stage: [
				"copyFile",
				(_, to) => path.basename(path.dirname(to)).startsWith(".stage-"),
			],
			guard: ["rename", (_, to) => to === path.join(dir, "wa2dc.sqlite")],
			cleanup: ["unlink", (name) => name === path.join(dir, ".wa2dc-upgrade")],
		}[phase];
		const real = fs[method];
		const mock = t.mock.method(fs, method, async (...args) => {
			if (match(...args)) throw new Error("simulated interruption");
			return real(...args);
		});
		await assert.rejects(storage.ensureInitialized(), /simulated interruption/);
		mock.mock.restore();
		assert.equal(
			(await storage.whatsappAuth()).state.creds.me.id,
			original.me.id,
		);
		const contents = await fs.readdir(dir);
		assert.equal(
			contents.filter((name) => name.startsWith("recovery-")).length,
			1,
		);
		assert.equal(
			contents.some(
				(name) => name.startsWith(".stage-") || name === ".wa2dc-upgrade",
			),
			false,
		);
	});

test("unknown unified schema and orphaned sidecars stop before pairing", async (t) => {
	const file = await setup(t);
	db.close();
	await fs.writeFile(`${file}-wal`, "orphan");
	await assert.rejects(storage.whatsappAuth(), /incomplete/);
	await fs.unlink(`${file}-wal`);
	await storage.ensureInitialized();
	db._db.exec("CREATE TABLE wa2dc_future(x TEXT)");
	await storage.close();
	await assert.rejects(storage.ensureInitialized(), /incomplete/);
});
