import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import {
	createSocketListeners,
	disposeSocketListeners,
} from "../src/whatsapp/socketListeners.js";
import { ensureNewsletterLiveUpdatesSubscription } from "../src/whatsapp/subscriptions.js";

test("replacing or closing a socket releases only the bridge listeners once", () => {
	const client = { ev: new EventEmitter(), ws: new EventEmitter() };
	const seen = [];
	client.ev.on("update", () => seen.push("external"));
	const first = createSocketListeners(client, () => seen.push("first cleanup"));
	first.onEvent("update", () => seen.push("stale"));
	first.onSocket("raw", () => seen.push("stale"));
	const next = createSocketListeners(client, () => seen.push("second cleanup"));
	next.onEvent("update", () => seen.push("new"));
	client.ev.emit("update");
	client.ws.emit("raw");
	disposeSocketListeners(client);
	disposeSocketListeners(client);
	client.ev.emit("update");
	assert.deepEqual(seen, [
		"first cleanup",
		"external",
		"new",
		"second cleanup",
		"external",
	]);
});

test("a new socket renews newsletter subscriptions even inside the previous TTL", async () => {
	let count = 0;
	const socket = () => ({
		subscribeNewsletterUpdates: async () => {
			count++;
			return { duration: 900 };
		},
	});
	const first = socket();
	for (const client of [first, first, socket()])
		await ensureNewsletterLiveUpdatesSubscription(client, "123@newsletter");
	assert.equal(count, 2);
});
