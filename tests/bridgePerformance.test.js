import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { registerForwarding } from "../src/discord/forwarding.js";
import { createMessageContext } from "../src/discord/messageContext.js";
import messageStore from "../src/messageStore.js";
import state from "../src/state.js";
import utils from "../src/utils.js";
import { migrateLegacyChats } from "../src/whatsapp/contacts.js";
import { registerIncomingMessages } from "../src/whatsapp/inbound.js";

const pn = "12345678@s.whatsapp.net";
const lid = "5678@lid";
const wa = utils.whatsapp;

test.beforeEach((t) => {
	const previous = { ...state };
	t.after(() => Object.assign(state, previous));
	state.settings = {
		...state.settings,
		Whitelist: [],
		CustomContactAvatars: {},
	};
	state.contacts = { [pn]: "Alice" };
	state.chats = {};
	state.lastMessages = {};
	state.dcClient = new EventEmitter();
	state.waClient = {
		user: { id: "99000@s.whatsapp.net" },
		ev: new EventEmitter(),
		async profilePictureUrl() {
			return null;
		},
	};
});

test("plain text and stripped Discord tokens skip contact enumeration", () => {
	state.waClient.contacts = new Proxy(
		{},
		{
			ownKeys() {
				throw new Error("contact scan");
			},
		},
	);
	assert.deepEqual(wa.getMentionedJids("Hi there"), []);
	assert.deepEqual(wa.getMentionedJids("<@123> <@&456>"), []);
	delete state.waClient.contacts;
	assert.deepEqual(wa.getMentionedJids("Hi @Alice"), [pn]);
});

test("whitelist replacement, same-length edits and LID migration take effect immediately", () => {
	state.settings.Whitelist = ["5678:4@lid"];
	assert.equal(wa.inWhitelist({ chatId: pn }), false);
	assert.equal(wa.inWhitelist({ chatId: pn, remoteJidAlt: lid }), true);
	wa.migrateLegacyJid(lid, pn);
	assert.equal(wa.inWhitelist({ chatId: pn }), true);
	assert.equal(wa.inWhitelist({ chatId: lid }), false);
	state.settings.Whitelist = ["42@g.us"];
	assert.equal(wa.inWhitelist({ chatId: pn }), false);
	state.settings.Whitelist = [];
	assert.equal(wa.inWhitelist({ chatId: pn }), true);
});

test("upsert resolves a direct sender once and keeps group participants distinct", async (t) => {
	const events = {};
	const lookups = t.mock.fn(async () => null);
	state.waClient.signalRepository = { lidMapping: { getLIDForPN: lookups } };
	t.mock.method(messageStore, "set", () => {});
	registerIncomingMessages({
		client: state.waClient,
		onEvent: (name, fn) => {
			events[name] = fn;
		},
	});
	const results = [];
	state.dcClient.on("whatsappMessage", (m) =>
		results.push([m.channelJid, m.name]),
	);
	const messages = [
		{ remoteJid: pn },
		{ remoteJid: "77@g.us", participant: lid, participantAlt: pn },
		{ remoteJid: pn, fromMe: true },
	].map((key, i) => ({
		key: { ...key, id: String(i) },
		message: { conversation: "hello" },
		messageTimestamp: 1,
	}));
	await events["messages.upsert"]({ type: "notify", messages });
	assert.equal(lookups.mock.callCount(), 2);
	assert.deepEqual(results, [
		[pn, "Alice"],
		["77@g.us", "Alice"],
		[pn, "You"],
	]);
});

test("a missing quoted body only looks up each candidate once", async (t) => {
	const read = t.mock.method(messageStore, "get", () => null);
	const quote = await wa.getQuote({
		key: { remoteJid: "77@g.us" },
		message: {
			extendedTextMessage: {
				text: "response",
				contextInfo: { stanzaId: "missing", participant: pn },
			},
		},
	});
	assert.equal(read.mock.callCount(), 1);
	assert.equal(quote.name, "Alice");
});

test("reaction hits avoid scanning album aliases and misses still recover them", async () => {
	state.chats[pn] = { channelId: "1" };
	const app = state.dcClient;
	app.user = { id: "bot" };
	registerForwarding(app, createMessageContext());
	const react = app.listeners("messageReactionAdd")[0];
	const sent = [];
	state.waClient.ev.on("discordReaction", (e) => sent.push(e.messageId));
	state.lastMessages = new Proxy(
		{ dc: "wa" },
		{
			ownKeys() {
				throw new Error("mapping scan");
			},
		},
	);
	const reaction = { message: { id: "dc", channel: { id: "1" } } };
	await react(reaction, { id: "person" });
	state.lastMessages = { alias: "dc" };
	await react(reaction, { id: "person" });
	assert.deepEqual(sent, ["wa", "alias"]);
});

test("reconnect consumes Baileys pairs and falls back only for unresolved LIDs", async (t) => {
	state.chats = {
		[lid]: { channelId: "1" },
		"42@lid": { channelId: "2" },
		"43@lid": { channelId: "3" },
	};
	const lookup = t.mock.fn(async (id) =>
		id === "42@lid" ? "12345@s.whatsapp.net" : null,
	);
	await migrateLegacyChats({
		signalRepository: {
			lidMapping: {
				getPNsForLIDs: async () => [
					{ lid, pn: "12345678:0@s.whatsapp.net" },
					{ lid: "43@lid", pn: "77@g.us" },
				],
				getPNForLID: lookup,
			},
		},
	});
	assert.deepEqual(
		lookup.mock.calls.map((c) => c.arguments[0]),
		["42@lid", "43@lid"],
	);
	assert.deepEqual(state.chats, {
		[pn]: { channelId: "1" },
		"12345@s.whatsapp.net": { channelId: "2" },
		"43@lid": { channelId: "3" },
	});
});

test("one failed LID lookup does not block the rest after a batch failure", async () => {
	state.chats = { "42@lid": { channelId: "1" }, [lid]: { channelId: "2" } };
	await migrateLegacyChats({
		signalRepository: {
			lidMapping: {
				async getPNsForLIDs() {
					throw new Error("offline");
				},
				async getPNForLID(id) {
					if (id === lid) return pn;
					throw new Error("missing");
				},
			},
		},
	});
	assert.deepEqual(state.chats, {
		"42@lid": { channelId: "1" },
		[pn]: { channelId: "2" },
	});
});
