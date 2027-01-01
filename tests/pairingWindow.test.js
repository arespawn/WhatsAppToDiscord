import assert from "node:assert/strict";
import test from "node:test";
import {
	getBaileysVersion,
	resetClientFactoryOverrides,
	setClientFactoryOverrides,
} from "../src/clientFactories.js";
import {
	isWhatsAppPairingReady,
	waitForWhatsAppPairingReady,
} from "../src/discord/pairing.js";
import state from "../src/state.js";
import { selectWhatsAppBrowserProfile } from "../src/whatsapp/browserProfile.js";

const linked = {
	registered: false,
	me: { id: "123:4@s.whatsapp.net" },
	account: {},
};

test("linked devices omit version overrides and retain their chosen browser", async (t) => {
	let requests = 0;
	setClientFactoryOverrides({
		getBaileysVersion: async () => {
			requests++;
			return { version: [1, 2, 3] };
		},
	});
	t.after(() => resetClientFactoryOverrides());
	for (const creds of [linked, { registered: true }]) {
		assert.deepEqual(await getBaileysVersion(creds), {});
		const storedProfile = ["Mac OS", "Chrome", "14.4.1"];
		assert.deepEqual(
			selectWhatsAppBrowserProfile({ creds, storedProfile, envValue: "" }),
			storedProfile,
		);
	}
	assert.equal(requests, 0);
	await getBaileysVersion({ me: linked.me });
	assert.equal(requests, 1);
});

test("phone pairing waits for a QR and rejects a superseded window", async (t) => {
	const { waClient, waConnection } = state;
	t.after(() => Object.assign(state, { waClient, waConnection }));
	let waits = 0;
	const client = {
		authState: { creds: {} },
		async waitForConnectionUpdate(check, timeout) {
			waits++;
			assert.equal(timeout, 15000);
			assert.equal(check({ connection: "connecting" }), false);
			state.waConnection = {
				connection: "connecting",
				hasQr: true,
				qrAt: Date.now(),
				qrWindow: Symbol(),
			};
			assert.equal(check({ qr: "prompt" }), true);
		},
	};
	state.waClient = client;
	state.waConnection = { connection: "connecting", updatedAt: Date.now() };
	const ready = await waitForWhatsAppPairingReady(client);
	assert.equal(ready.ok, true);
	assert.deepEqual(await waitForWhatsAppPairingReady(client), ready);
	assert.equal(waits, 1);
	state.waConnection.qrWindow = Symbol();
	assert.equal(isWhatsAppPairingReady(client, ready.window), false);
	state.waConnection.qrAt = Date.now() - 46000;
	client.waitForConnectionUpdate = async () => {
		throw new Error("timeout");
	};
	assert.equal((await waitForWhatsAppPairingReady(client)).ok, false);
	state.waConnection.qrAt = Date.now();
	client.authState.creds = linked;
	assert.equal((await waitForWhatsAppPairingReady(client)).ok, false);
	client.authState.creds = {};
	state.waConnection.connection = "close";
	assert.equal((await waitForWhatsAppPairingReady(client)).ok, false);
	state.waConnection.connection = "connecting";
	state.waClient = {};
	assert.equal((await waitForWhatsAppPairingReady(client)).ok, false);
});
