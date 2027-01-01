// CI runs each phase in a separate offline container with the same volume.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { initialize } from "../src/auth/sqliteAuthState.js";
import db from "../src/persistence/sqliteStore.js";
import storage from "../src/storage.js";
import { legacyFixture } from "./legacySqlite.js";

const dir = storage._storageDir;
const file = path.join(dir, "baileys.sqlite");
const step = process.argv[2];
if (step === "seed") {
	assert.deepEqual(await fs.readdir(dir), []);
	legacyFixture(db, dir);
	db.setAppState("volume-probe", "survived");
	const { account, store } = await initialize(db, file);
	account.state.creds.pairingCode = "TESTCODE";
	await account.saveCreds();
	await account.close();
	await store.close();
	db.close();
} else {
	assert.ok(["upgrade", "reopen"].includes(step));
	if (step === "reopen")
		assert.equal(process.env.WA2DC_DB_PASSPHRASE, undefined);
	const account = await storage.whatsappAuth();
	assert.equal(account.state.creds.pairingCode, "TESTCODE");
	assert.equal(db.getAppState("volume-probe"), "survived");
	assert.equal(db._encryption.enabled, false);
	await storage.close();
	assert.equal(
		(await fs.readdir(dir)).filter((name) => name.startsWith("recovery-"))
			.length,
		1,
	);
}
