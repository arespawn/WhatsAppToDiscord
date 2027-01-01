import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import store from "../src/persistence/sqliteStore.js";

const withStore = async (work) => {
	const originalDir = store.getStorageDir();
	const directory = await fs.mkdtemp(
		path.join(os.tmpdir(), "wa2dc-statements-"),
	);
	store.setStorageDir(directory);
	try {
		await store.init();
		await work();
	} finally {
		store.close();
		store.setStorageDir(originalDir);
		await fs.rm(directory, { recursive: true, force: true });
	}
};

test("SQLite reuses statement compilation across hot reads and writes", async (t) => {
	await withStore(() => {
		const prepare = t.mock.method(store._db, "prepare");
		for (let i = 0; i < 100; i += 1) {
			store.setAppState("key", String(i));
			assert.equal(store.getAppState("key"), String(i));
			store.setMessageStore("key", String(i), Date.now() + 60000);
			assert.equal(store.getMessageStore("key").value, String(i));
			store.pruneMessageStore(10000);
		}
		assert.equal(prepare.mock.callCount(), 6);
	});
});

test("SQLite statements remain usable after rollback and are released on close", async () => {
	await withStore(async () => {
		store.setAppState("key", "before");
		assert.throws(
			() =>
				store.transaction(() => {
					store.setAppState("key", "rolled-back");
					throw new Error("rollback");
				}),
			/rollback/,
		);
		assert.equal(store.getAppState("key"), "before");
		store.transaction(() => store.setAppState("key", "after"));
		assert.equal(store.getAppState("key"), "after");
		store.close();
		assert.equal(store._statements.size, 0);
		assert.throws(() => store.getAppState("key"), /not initialized/);
		await store.init();
		assert.equal(store.getAppState("key"), "after");
	});
});

test("SQLite statement reuse preserves message TTL, replacement and oldest-entry pruning", async (t) => {
	await withStore(() => {
		t.mock.timers.enable({ apis: ["Date"], now: 10000 });
		store.setMessageStore("old", "old", 20000);
		t.mock.timers.tick(1);
		store.setMessageStore("new", "new", 20000);
		t.mock.timers.tick(1);
		store.setMessageStore("expired", "expired", 10000);
		assert.equal(store.getMessageStore("expired"), null);
		store.pruneMessageStore(1);
		assert.equal(store.getMessageStore("old"), null);
		assert.equal(store.getMessageStore("new").value, "new");
		store.setMessageStore("new", "replacement", 20000);
		assert.equal(store.getMessageStore("new").value, "replacement");
		t.mock.timers.tick(10000);
		store.pruneMessageStore(1);
		assert.equal(store.getMessageStore("new"), null);
		store.clearMessageStore();
	});
});

test("message capacity pruning preserves timestamp ties, disabled limits and fractional-limit behavior", async (t) => {
	await withStore(() => {
		t.mock.timers.enable({ apis: ["Date"], now: 10000 });
		for (const key of ["a", "b", "c", "d"])
			store.setMessageStore(key, key, 20000);
		store.pruneMessageStore(2);
		assert.equal(store.getMessageStore("a"), null);
		assert.equal(store.getMessageStore("b"), null);
		assert.equal(store.getMessageStore("c").value, "c");
		assert.equal(store.getMessageStore("d").value, "d");
		for (const disabled of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
			store.pruneMessageStore(disabled);
		assert.equal(store.getMessageStore("c").value, "c");
		store.pruneMessageStore(2.5);
		assert.throws(() => store.pruneMessageStore(1.5), /datatype mismatch/);
		assert.equal(store.getMessageStore("d").value, "d");
	});
});

test("message insertion, replacement and pruning commit or roll back together", async (t) => {
	await withStore(() => {
		const expiry = Date.now() + 60_000;
		store.setMessageStore("existing", "original", expiry);
		const prune = t.mock.method(store, "pruneMessageStore", () => {
			store.clearMessageStore();
			throw new Error("pruning failed");
		});
		for (const key of ["new", "existing"]) {
			assert.throws(
				() => store.writeAndPruneMessage(key, "changed", expiry, 1),
				/pruning failed/,
			);
			assert.equal(store.getMessageStore("existing").value, "original");
			assert.equal(store.getMessageStore("new"), null);
		}
		prune.mock.restore();
		store.writeAndPruneMessage("new", "saved", expiry, 1);
		assert.equal(store.getMessageStore("existing"), null);
		assert.equal(store.getMessageStore("new").value, "saved");
	});
});

test("action changes preserve the original expiry and never recreate expired rows", async (t) => {
	const { default: messages } = await import("../src/messageStore.js");
	await withStore(() => {
		const key = { remoteJid: "123@g.us", id: "test" };
		t.mock.timers.enable({ apis: ["Date"], now: 100000 });
		const cacheKey = JSON.stringify([key.remoteJid, key.id, -1]);
		messages.set({ key });
		const expiry = store.getMessageStore(cacheKey).expiresAt;
		t.mock.timers.tick(100);
		messages.set({ key, wa2dcActionInvalid: true }, { preserveExpiry: true });
		assert.equal(store.getMessageStore(cacheKey).expiresAt, expiry);
		assert.equal(messages.get(key).wa2dcActionInvalid, true);
		t.mock.timers.tick(expiry - Date.now() + 1);
		messages.set({ key }, { preserveExpiry: true });
		assert.equal(messages.get(key), null);
	});
});
