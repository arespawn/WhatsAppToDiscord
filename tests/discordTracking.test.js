import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import {
	resetClientFactoryOverrides,
	setClientFactoryOverrides,
} from "../src/clientFactories.js";
import messageStore from "../src/messageStore.js";
import state from "../src/state.js";
import utils from "../src/utils.js";

test("read tracking suppresses delayed duplicate receipts and releases deleted-message state without forwarding deletes", async (t) => {
	const snapshot = { ...state };
	const client = new EventEmitter();
	client.user = { id: "bot" };
	setClientFactoryOverrides({ createDiscordClient: () => client });
	t.after(() => {
		Object.assign(state, snapshot);
		resetClientFactoryOverrides();
	});
	state.settings = {
		...state.settings,
		ReadReceipts: true,
		ReadReceiptMode: "reaction",
		DeleteMessages: false,
	};
	state.lastMessages = { wa: "dc", dc: "wa" };
	state.chats = { "test@g.us": { channelId: "channel" } };
	state.reactions = { dc: { "test@s.whatsapp.net": "👍" } };
	state.dcClient = client;
	let receipts = 0;
	let forwards = 0;
	state.waClient = {
		ev: {
			emit() {
				forwards += 1;
			},
		},
	};
	t.mock.method(utils.discord, "channelIdToJid", () => "test@g.us");
	t.mock.method(utils.discord, "getChannel", async () => ({
		messages: {
			fetch: async () => ({
				react: async () => {
					receipts += 1;
				},
			}),
		},
	}));
	await import(`../src/discordHandler.js?test=tracking-cleanup`);
	const onRead = client.listeners("whatsappRead")[0];
	await onRead({ id: "wa", jid: "test@g.us" });
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	t.mock.timers.tick(100 * 86400000);
	await onRead({ id: "wa", jid: "test@g.us" });
	assert.equal(receipts, 1);
	await client.listeners("messageDelete")[0]({
		id: "dc",
		channelId: "channel",
	});
	assert.equal(state.reactions.dc, undefined);
	assert.equal(forwards, 0);
	await onRead({ id: "wa", jid: "test@g.us" });
	assert.equal(receipts, 2);
});

test("a cold Discord cache forwards a verified album deletion exactly once", async (t) => {
	const snapshot = { ...state };
	const client = new EventEmitter();
	client.user = { id: "bot" };
	const cache = new Map();
	client.channels = { cache: new Map([["thread", { messages: { cache } }]]) };
	setClientFactoryOverrides({ createDiscordClient: () => client });
	t.after(() => {
		Object.assign(state, snapshot);
		resetClientFactoryOverrides();
	});
	const jid = "test@g.us";
	state.settings = {
		...state.settings,
		DeleteMessages: true,
		oneWay: "bidirectional",
		Whitelist: [],
	};
	state.chats = { [jid]: { channelId: "host", threadId: "thread" } };
	state.dcClient = client;
	state.waClient = { ev: new EventEmitter() };
	const events = [];
	state.waClient.ev.on("discordDelete", ({ id }) => events.push(id));
	const ids = [
		"parent",
		"first",
		"last",
		"inbound",
		"wrongChat",
		"wrongId",
		"expired",
	];
	state.lastMessages = {
		dc: "last",
		...Object.fromEntries(ids.map((id) => [id, "dc"])),
	};
	t.mock.method(messageStore, "get", ({ id, remoteJid }) => {
		assert.equal(remoteJid, jid);
		if (id === "expired") return null;
		return {
			wa2dcBotPoll: id.startsWith("poll"),
			key: {
				fromMe: id !== "inbound",
				id: id === "wrongId" ? "other" : id,
				remoteJid: id === "wrongChat" ? "other@g.us" : jid,
			},
		};
	});
	await import("../src/discordHandler.js?test=cold-delete");
	const remove = (id = "dc") =>
		client.listeners("raw")[0]({
			t: "MESSAGE_DELETE",
			d: { id, channel_id: "thread" },
		});
	cache.set("dc", {});
	await remove();
	cache.clear();
	await remove("unknown");
	Object.assign(state.lastMessages, {
		poll1: "bot1",
		bot1: "poll1",
		poll2: "bot2",
		bot2: "poll2",
	});
	await remove("bot1");
	assert.deepEqual(events, []);
	const deleted = [];
	t.mock.method(utils.discord, "getOrCreateChannel", async () => ({}));
	t.mock.method(utils.discord, "safeWebhookDelete", async () => {});
	t.mock.method(utils.discord, "getChannel", async (target) => ({
		messages: {
			delete: async (id) => {
				deleted.push([target, id, state.lastMessages[id]]);
				await remove(id);
			},
		},
	}));
	await client.listeners("whatsappDelete")[0]({ id: "poll2", jid });
	assert.deepEqual(deleted, [["thread", "bot2", undefined]]);
	assert.deepEqual(events, []);

	state.settings.DeleteMessages = false;
	await remove();
	state.settings.DeleteMessages = true;
	state.settings.oneWay = "to-discord";
	await remove();
	state.settings.oneWay = "bidirectional";
	state.settings.Whitelist = ["other@g.us"];
	await remove();
	state.settings.Whitelist = [];
	state.lastMessages.dc = "inbound";
	await remove();
	assert.deepEqual(events, []);
	state.lastMessages.dc = "last";
	await remove();
	await remove();
	assert.deepEqual(events, ["parent", "first", "last"]);
	assert.equal(state.lastMessages.dc, undefined);
	assert.equal(state.lastMessages.first, undefined);
	assert.equal(state.lastMessages.inbound, "dc");
});
