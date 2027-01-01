import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { registerForwarding } from "../src/discord/forwarding.js";
import { createMessageContext } from "../src/discord/messageContext.js";
import messageStore from "../src/messageStore.js";
import state from "../src/state.js";
import utils from "../src/utils.js";
import { migrateLegacyChats } from "../src/whatsapp/contacts.js";
import { createDeliveryWarnings } from "../src/whatsapp/deliveryWarnings.js";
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
	t.mock.method(messageStore, "get", () => null);
	t.mock.method(messageStore, "set", () => {});
	t.mock.method(messageStore, "isDeleted", () => false);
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

test("Baileys direct and protocol edits share the original target and malformed edits do not interrupt a batch", async (t) => {
	const events = {};
	const original = {
		key: { id: "original", remoteJid: pn, fromMe: false },
		message: { conversation: "first" },
	};
	let current = original;
	t.mock.method(messageStore, "get", (key) =>
		key.id === original.key.id ? current : null,
	);
	const stored = t.mock.method(messageStore, "set", (row) => {
		if (row.key.id === original.key.id) current = row;
	});
	state.lastMessages.original = "discord";
	state.settings.oneWay = "bidirectional";
	state.startTime = 0;
	t.mock.method(messageStore, "isDeleted", () => false);
	registerIncomingMessages({
		client: state.waClient,
		onEvent: (name, fn) => {
			events[name] = fn;
		},
	});
	const results = [];
	state.dcClient.on("whatsappMessage", (m) =>
		results.push([m.id, m.isEdit, m.content]),
	);
	const edit = (id, message) => ({
		key: { id, remoteJid: pn, fromMe: false },
		messageTimestamp: 10,
		message: { editedMessage: { message } },
	});
	const direct = edit("original", {
		extendedTextMessage: { text: "direct" },
		protocolMessage: null,
	});
	await events["messages.upsert"]({
		type: "append",
		messages: [
			direct,
			edit("envelope", {
				protocolMessage: {
					key: { id: "original" },
					editedMessage: { conversation: "wrapped" },
				},
			}),
			edit("missing", null),
			edit("empty", { protocolMessage: {} }),
			{
				key: { id: "next", remoteJid: pn },
				message: { conversation: "after" },
			},
		],
	});
	assert.deepEqual(results, [
		["original", true, "direct"],
		["original", true, "wrapped"],
		["next", false, "after"],
	]);
	assert.equal(
		await wa.getFile(edit("empty", null), "editedMessage"),
		undefined,
	);
	const { key, ...update } = edit("original", { conversation: "updated" });
	update.messageTimestamp = 11;
	state.lastMessages.original = "discord";
	const before = stored.mock.callCount();
	await events["messages.update"]([{ key, update }]);
	assert.deepEqual(results.at(-1), ["original", true, "updated"]);
	state.settings.Whitelist = ["42@g.us"];
	await events["messages.update"]([
		{ key, update: { ...update, messageTimestamp: 12 } },
	]);
	state.settings.Whitelist = [];
	state.settings.oneWay = "to-whatsapp";
	await events["messages.update"]([
		{ key, update: { ...update, messageTimestamp: 13 } },
	]);
	state.settings.oneWay = "bidirectional";
	state.lastMessages.reaction = true;
	await events["messages.update"]([
		{ key: { ...key, id: "unknown" }, update },
		{ key: { ...key, id: "reaction" }, update },
	]);
	state.sentMessages.add("original");
	t.after(() => state.sentMessages.delete("original"));
	await events["messages.update"]([
		{ key, update: { ...update, messageTimestamp: 14 } },
	]);
	assert.equal(stored.mock.callCount(), before + 4);
	assert.equal(current.editTimestampMs, 14000);
	assert.deepEqual(current.message, original.message);
	assert.equal(current.wa2dcEdit.conversation, "updated");
	assert.equal(results.length, 4);
});

test("bot warnings never echo or report an unmapped post, human warnings still forward", async () => {
	state.chats[pn] = { channelId: "1" };
	const bot = state.dcClient;
	bot.user = { id: "bot" };
	registerForwarding(bot, createMessageContext());
	const sent = [];
	state.waClient.ev.on("discordReaction", (e) => sent.push(e.messageId));
	const reaction = {
		emoji: { name: "⚠️" },
		message: { id: "dc", channel: { id: "1" } },
	};
	await bot.listeners("messageReactionAdd")[0](reaction, bot.user);
	state.lastMessages.dc = "wa";
	await bot.listeners("messageReactionAdd")[0](reaction, { id: "user" });
	assert.deepEqual(sent, ["wa"]);
});

test("warning reservations reject stale or ambiguous routes, deduplicate concurrent parts and expire", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: 1800000000000 });
	const client = state.waClient;
	state.settings.GuildID = "g";
	state.settings.oneWay = "bidirectional";
	const source = { id: "post", guildId: "g", channelId: "c" };
	const warn = createDeliveryWarnings(client);
	const reserve = warn.forPost(source, pn);
	const part = () => ({ remoteJid: pn, id: reserve(), fromMe: true });
	const key = part();
	const other = part();
	const react = t.mock.fn();
	const fetch = t.mock.fn(async ({ message: id }) => ({
		...source,
		id,
		react,
	}));
	t.mock.method(utils.discord, "getChannel", async () => ({
		id: "c",
		guildId: "g",
		messages: { fetch },
	}));
	state.chats[lid] = { channelId: "c" };
	await warn.reject(key);
	state.chats[pn] = { channelId: "c" };
	await warn.reject(key);
	delete state.chats[lid];
	state.waClient = { ...client };
	await warn.reject(key);
	state.waClient = client;
	state.settings.oneWay = "to-discord";
	await warn.reject(key);
	state.settings.oneWay = "bidirectional";
	state.settings.Whitelist = ["999@lid"];
	await warn.reject(key);
	state.settings.Whitelist = [];
	assert.equal(fetch.mock.callCount(), 0);
	await Promise.all([warn.reject(key), warn.reject(other), warn.reject(key)]);
	assert.equal(fetch.mock.callCount(), 1);
	assert.equal(react.mock.callCount(), 1);
	const next = (id) => ({ ...key, id: warn.forPost({ ...source, id }, pn)() });
	const gone = next("gone");
	fetch.mock.mockImplementationOnce(async () => null);
	await warn.reject(gone);
	const denied = next("denied");
	react.mock.mockImplementationOnce(async () => {
		throw new Error("Missing Permissions");
	});
	await warn.reject(denied);
	await warn.reject(denied);
	assert.equal(react.mock.callCount(), 2);
	const expired = next("old");
	t.mock.timers.tick(3600000);
	await warn.reject(expired);
	const closed = next("new");
	warn.clear();
	await warn.reject(closed);
	assert.equal(fetch.mock.callCount(), 3);
});
