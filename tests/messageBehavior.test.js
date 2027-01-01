import assert from "node:assert/strict";
import test from "node:test";
import { MessageRetryManager, proto, WAMessageStubType } from "baileys";
import store from "../src/messageStore.js";
import state from "../src/state.js";
import utils from "../src/utils.js";
import { registerIncomingMessages } from "../src/whatsapp/inbound.js";
import { getStoredMessageWithJidFallback } from "../src/whatsapp/messageStore.js";

const chat = "42@g.us";
const author = "44@s.whatsapp.net";
const alias = "555@lid";
const key = {
	id: "original",
	remoteJid: chat,
	participant: author,
	fromMe: false,
};
const original = {
	key,
	messageTimestamp: 12,
	message: {
		messageContextInfo: { messageSecret: Buffer.alloc(32, 1) },
		imageMessage: {
			caption: "first",
			directPath: "/original",
			contextInfo: { stanzaId: "quoted" },
		},
	},
};
const change = (caption, editTimestampMs, target = key) => ({
	key: target,
	update: {
		editTimestampMs,
		message: {
			editedMessage: {
				message: { imageMessage: { caption, directPath: "/replaced" } },
			},
		},
	},
});

function setup(t) {
	const rows = new Map(),
		tombstones = new Set(),
		recent = new Map();
	const id = (key) => JSON.stringify([key.remoteJid, key.id, key.fromMe]);
	const emitted = [];
	const previous = { ...state };
	t.after(() => Object.assign(state, previous));
	state.dcClient = { emit: (name, payload) => emitted.push([name, payload]) };
	state.settings = {
		...state.settings,
		Whitelist: [],
		oneWay: "bidirectional",
	};
	state.startTime = 0;
	state.lastMessages = { original: "discord", discord: "original" };
	state.sentMessages = new Set();
	const wait = Promise.withResolvers();
	const manager = {
		addRecentMessage(jid, id, body) {
			recent.set(jid + id, body);
		},
		deleteRecentMessage(jid, id) {
			recent.delete(jid + id);
		},
	};
	const client = {
		user: { id: "11@s.whatsapp.net" },
		messageRetryManager: manager,
		signalRepository: {
			lidMapping: {
				getLIDForPN: async (jid) => (jid === author ? alias : null),
				getPNForLID: async (jid) => (jid === alias ? author : null),
			},
		},
		async sendMessage(jid, body) {
			await wait.promise;
			manager.addRecentMessage(jid, "late", body);
		},
	};
	state.waClient = client;
	t.mock.method(store, "get", (key) => structuredClone(rows.get(id(key))));
	t.mock.method(store, "set", (row) =>
		rows.set(id(row.key), structuredClone(row)),
	);
	t.mock.method(store, "isDeleted", (key) => tombstones.has(id(key)));
	t.mock.method(store, "trackSent", (key) => rows.set(id(key), { key }));
	t.mock.method(store, "delete", (key) => {
		tombstones.add(id(key));
		rows.delete(id(key));
		return [key, { ...key, remoteJid: alias }];
	});
	t.mock.method(store, "clearChat", ({ id, keepStarred, messageRange }) => {
		const removed = [];
		for (const row of rows.values()) {
			if (
				row.key.remoteJid !== id ||
				(keepStarred && row.starred) ||
				row.messageTimestamp > messageRange?.lastMessageTimestamp
			)
				continue;
			removed.push(...store.delete(row.key));
		}
		return removed;
	});
	t.mock.method(
		utils.whatsapp,
		"getChannelJid",
		async (raw) => raw.key.remoteJid,
	);
	t.mock.method(utils.whatsapp, "getProfilePic", async () => null);
	t.mock.method(utils.whatsapp, "getSenderName", async () => "sender");
	t.mock.method(utils.whatsapp, "getSenderJid", async () => author);
	t.mock.method(utils.whatsapp, "getQuote", async () => null);
	const handlers = {};
	const register = () =>
		registerIncomingMessages({
			client,
			onEvent: (name, fn) => {
				handlers[name] = fn;
			},
		});
	register();
	return { handlers, client, wait, manager, recent, register, emitted };
}

test("ordered edits survive restart, retain media and secrets, and reject mismatched authors and replay", async (t) => {
	const { handlers, register, emitted } = setup(t);
	const aliasKey = { ...key, participant: alias };
	await Promise.all([
		handlers["messaging-history.set"]({ messages: [original] }),
		handlers["messages.update"]([
			change("second", 12345, aliasKey),
			change("third", 12456),
		]),
	]);
	register();
	await handlers["messages.update"]([
		change("older", 12455),
		change("third", 12456),
		change("wrong", 13000, { ...key, fromMe: true }),
		change("wrong", 13000, {
			...key,
			participant: "33@lid",
			participantAlt: author,
		}),
		change("wrong", 13000, { ...key, remoteJid: "52@g.us" }),
	]);
	await handlers["messages.upsert"]({ type: "append", messages: [original] });
	const row = store.get(key);
	assert.equal(row.editTimestampMs, 12456);
	assert.equal(row.message.imageMessage.caption, "first");
	assert.equal(row.wa2dcEdit.imageMessage.caption, "third");
	assert.equal(row.wa2dcEdit.imageMessage.directPath, "/original");
	assert.equal(row.wa2dcEdit.imageMessage.contextInfo.stanzaId, "quoted");
	assert.equal(row.wa2dcEdit.messageContextInfo.messageSecret.byteLength, 32);
	assert.equal(row.messageTimestamp, 12);
	assert.deepEqual(
		emitted.map(([, m]) => m.content),
		["second", "third"],
	);
	assert.deepEqual(store.set.mock.calls.at(-1).arguments[1], {
		preserveExpiry: true,
	});
	assert.equal(utils.whatsapp.getMessage(row)[1].caption, "third");
});

test("deletion evicts sent aliases immediately and blocks late work even with delivery excluded", async (t) => {
	const { handlers, client, wait, manager, recent, emitted } = setup(t);
	const sent = { remoteJid: author, id: "late", fromMe: true };
	const sending = client.sendMessage(author, { conversation: "race" });
	manager.addRecentMessage(alias, "late", { conversation: "alias" });
	manager.addRecentMessage(author, "late", { conversation: "cache" });
	state.settings.Whitelist = ["999@g.us"];
	const pending = handlers["messages.delete"]({ keys: [sent] });
	assert.equal(recent.size, 0);
	assert.ok(store.isDeleted(sent));
	wait.resolve();
	await Promise.all([pending, sending]);
	assert.equal(recent.size, 0);
	await handlers["messages.upsert"]({
		type: "append",
		messages: [{ key: sent, message: { conversation: "late" } }],
	});
	await handlers["messages.update"]([change("late", 14000, sent)]);
	assert.equal(store.get(sent), undefined);
	assert.deepEqual(emitted, []);
});

test("clear ranges, starred exceptions, chat deletes and both revoke shapes purge without bulk Discord deletes", async (t) => {
	const { handlers, emitted, manager, recent } = setup(t);
	const sent = { ...key, fromMe: true };
	for (const [id, messageTimestamp, starred] of [
		["keep", 5, true],
		["old", 6, false],
		["new", 16, false],
	]) {
		const key = { ...sent, id };
		manager.addRecentMessage(chat, id, {});
		store.set({ key, messageTimestamp, starred });
	}
	const starred = handlers["messages.update"]([
		{ key: { ...sent, id: "old" }, update: { starred: true } },
		{ key: { ...sent, id: "keep" }, update: { starred: false } },
	]);
	handlers["chats.clear"]({
		id: chat,
		keepStarred: true,
		messageRange: { lastMessageTimestamp: 10 },
	});
	await starred;
	assert.deepEqual([...recent.keys()], [`${chat}old`, `${chat}new`]);
	handlers["messages.delete"]({ jid: chat, all: true });
	assert.equal(recent.size, 0);
	manager.addRecentMessage(author, "direct", {});
	handlers["chats.delete"]([author]);
	assert.equal(recent.size, 0);
	assert.deepEqual(emitted, []);
	state.settings.oneWay = "to-whatsapp";
	store.set(original);
	await handlers["messages.update"]([
		{
			key,
			update: { messageStubType: WAMessageStubType.REVOKE, message: null },
		},
	]);
	assert.ok(store.isDeleted(key));
	await handlers["messages.upsert"]({
		type: "notify",
		messages: [
			{
				key: { ...key, id: "envelope" },
				message: {
					protocolMessage: {
						type: proto.Message.ProtocolMessage.Type.REVOKE,
						key: { ...key, id: "target" },
					},
				},
			},
		],
	});
	assert.ok(store.isDeleted({ ...key, id: "target" }));
	assert.deepEqual(emitted, []);
});

test("a purge during delivery cannot resurrect the post or block the rest of the batch", async (t) => {
	const { handlers, emitted } = setup(t);
	const entered = Promise.withResolvers(),
		resume = Promise.withResolvers();
	utils.whatsapp.getProfilePic.mock.mockImplementationOnce(() => {
		entered.resolve();
		return resume.promise;
	});
	const delivery = handlers["messages.upsert"]({
		type: "notify",
		messages: [original, null, { ...original, key: { ...key, id: "second" } }],
	});
	await entered.promise;
	const removal = handlers["messages.delete"]({ keys: [key] });
	assert.equal(store.get(key), undefined);
	resume.resolve();
	await Promise.all([delivery, removal]);
	assert.deepEqual(
		emitted.map(([name, m]) => [name, m.id]),
		[
			["whatsappMessage", "second"],
			["whatsappDelete", "original"],
		],
	);
});

test("only known direct aliases widen a lookup and nested view-once and interactive context survive", async (t) => {
	setup(t);
	const direct = { ...key, remoteJid: author };
	store.set({ ...original, key: direct });
	assert.equal(
		(await getStoredMessageWithJidFallback({ ...direct, remoteJid: alias })).key
			.remoteJid,
		author,
	);
	assert.equal(
		await getStoredMessageWithJidFallback({
			...key,
			participant: author,
			remoteJidAlt: author,
		}),
		null,
	);
	const wa = utils.whatsapp;
	const wrapped = {
		message: {
			ephemeralMessage: {
				message: {
					viewOnceMessageV2: {
						message: {
							documentWithCaptionMessage: {
								message: { interactiveMessage: { body: { text: "test" } } },
							},
						},
					},
				},
			},
		},
	};
	assert.equal(wa.getMessageType(wrapped), "viewOnceMessageV2");
	assert.equal(wa.getMessage(wrapped)[0], "interactiveMessage");
	assert.equal(
		wa.getMessageType({
			message: {
				pollCreationOptionImageMessage: { message: { imageMessage: {} } },
			},
		}),
		undefined,
	);
	assert.equal(
		wa.getMessageType({
			message: { ephemeralMessage: { message: { unsupportedMessage: {} } } },
		}),
		undefined,
	);
});

test("a group admin revoking our message evicts Baileys' actual retry entry, preserving other sends", async (t) => {
	const { handlers, client, register } = setup(t);
	const manager = new MessageRetryManager({ debug() {}, warn() {} }, 5);
	client.messageRetryManager = manager;
	t.after(() => manager.clear());
	register();
	for (const id of ["revoked", "other"])
		manager.addRecentMessage(chat, id, { conversation: "sent" });
	assert.ok(manager.getRecentMessage(chat, "revoked"));
	const revoke = handlers["messages.upsert"]({
		type: "append",
		messages: [
			{
				key: { ...key, id: "admin-revoke" },
				message: {
					protocolMessage: {
						type: proto.Message.ProtocolMessage.Type.REVOKE,
						key: {
							remoteJid: chat,
							participant: client.user.id,
							id: "revoked",
							fromMe: false,
						},
					},
				},
			},
		],
	});
	assert.equal(manager.getRecentMessage(chat, "revoked"), undefined);
	assert.ok(manager.getRecentMessage(chat, "other"));
	await revoke;
	manager.addRecentMessage(chat, "revoked", { conversation: "late" });
	assert.equal(manager.getRecentMessage(chat, "revoked"), undefined);
});
