import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import messages from "../src/messageStore.js";
import db from "../src/persistence/sqliteStore.js";
import storage from "../src/storage.js";
import { legacyFixture } from "./legacySqlite.js";

async function setup(t, legacy = false) {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wa2dc-cache-"));
	const original = storage._storageDir;
	storage._storageDir = dir;
	t.after(async () => {
		await storage.close();
		storage._storageDir = original;
		await fs.rm(dir, { recursive: true, force: true });
	});
	if (legacy) legacyFixture(db, dir);
	else await storage.ensureInitialized();
}
async function restart() {
	await storage.close();
	await storage.ensureInitialized();
}
const key = {
	remoteJid: "123@newsletter",
	id: "client",
	server_id: "77",
	fromMe: true,
};
const original = {
	conversation: "private",
	messageContextInfo: { messageSecret: Buffer.alloc(32, 3) },
};
const record = {
	key,
	message: original,
	wa2dcEdit: { conversation: "updated" },
	editTimestampMs: 999,
};

test("newsletter aliases share one encrypted protobuf original and a separate edit", async (t) => {
	const old = process.env.WA2DC_DB_PASSPHRASE;
	t.after(() => {
		if (old == null) delete process.env.WA2DC_DB_PASSPHRASE;
		else process.env.WA2DC_DB_PASSPHRASE = old;
	});
	process.env.WA2DC_DB_PASSPHRASE = "test only";
	await setup(t, true);
	for (const id of ["77", "client"])
		db.setMessageStore(
			`123@newsletter|${id}`,
			JSON.stringify({ ...record, key: { ...key, id } }),
			Date.now() + 100000,
		);
	db.close();
	await storage.ensureInitialized();
	const alias = { ...key, id: "77" };
	const rows = () => db._db.prepare("SELECT value FROM wa2dc_messages").all();
	assert.equal(rows().length, 1);
	assert.equal(JSON.parse(rows()[0].value).alg, "aes-256-gcm");
	assert.deepEqual(messages.get(alias), record);
	assert.deepEqual(messages.get(key), record);
	assert.equal(messages.delete(alias).length, 2);
	assert.equal(rows().length, 0);
	assert.equal(
		db._db.prepare("SELECT count(*) n FROM wa2dc_message_aliases").get().n,
		0,
	);
	await restart();
	assert.equal(messages.set(record), null);
	assert.equal(messages.get(key), null);
	assert.equal(messages.get(alias), null);
});

test("busy deletion evicts queued media, preserves opposite direction and survives restart", async (t) => {
	await setup(t);
	const peer = { ...key, fromMe: false };
	messages.set({ ...record, key: peer });
	messages.set(record);
	assert.equal(messages.get({ remoteJid: key.remoteJid, id: key.id }), null);
	const other = new DatabaseSync(db.getDbPath());
	try {
		other.exec("BEGIN IMMEDIATE");
		messages.set(
			{ ...record, editTimestampMs: 1000 },
			{ preserveExpiry: true },
		);
		assert.equal(messages.get(key).editTimestampMs, 1000);
		messages.delete(key);
		assert.equal(messages.get(key), null);
		assert.equal(messages.set(record), null);
		other.exec("ROLLBACK");
	} finally {
		other.close();
	}
	await restart();
	assert.equal(messages.get(key), null);
	assert.deepEqual(messages.get(peer).message, original);
});

test("chat ranges respect stars, timestamps, retry-only sends and other chats", async (t) => {
	await setup(t);
	const id = "444@g.us";
	const k = (name, remoteJid = id) => ({ id: name, remoteJid, fromMe: true });
	for (const [name, time] of [
		["a", 10],
		["b", 11],
		["c", 12],
	])
		messages.set({
			key: k(name),
			message: original,
			starred: name === "a",
			messageTimestamp: time,
		});
	messages.set({ key: k("b", "555@g.us"), message: original });
	messages.trackSent(k("outgoing"), 8);
	const removed = messages.clearChat({
		id,
		keepStarred: true,
		messageRange: { lastMessageTimestamp: 11 },
	});
	assert.deepEqual(removed.map((k) => k.id).sort(), ["b", "outgoing"]);
	await restart();
	assert.ok(messages.get(k("a")));
	assert.ok(messages.get(k("c")));
	assert.ok(messages.get(k("b", "555@g.us")));
	assert.equal(messages.get(k("b")), null);
	assert.equal(
		messages.set({ key: k("late"), message: original, messageTimestamp: 5 }),
		null,
	);
	messages.clearChat({ id });
	assert.equal(messages.get(k("a")), null);
	assert.equal(messages.get(k("c")), null);
});

test("Status and disappearing content expire early, and logout clears account history", async (t) => {
	await setup(t);
	const now = Math.floor(Date.now() / 1000);
	const expiry = (remoteJid, messageTimestamp) =>
		messages.set({
			key: { remoteJid, id: "x" },
			messageTimestamp,
			message: original,
		});
	assert.equal(expiry("status@broadcast", now - 86401), null);
	assert.equal(
		messages.set({
			key,
			message: original,
			messageTimestamp: now - 65,
			ephemeralDuration: 60,
		}),
		null,
	);
	messages.set(record);
	await storage.upsert("custom", "persist");
	const previous = JSON.parse(db.getMeta("baileys-store-v1")).id;
	await storage.clearAuthState();
	await restart();
	assert.equal(messages.get(key), null);
	assert.equal(db.getAppState("custom"), "persist");
	assert.notEqual(JSON.parse(db.getMeta("baileys-store-v1")).id, previous);
});
