import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";
import test from "node:test";

// Exercise the Baileys receive socket and offline queue with an in-memory transport.
const hook = registerHooks({
	resolve(specifier, context, nextResolve) {
		if (
			specifier === "./messages-send.js" &&
			context.parentURL?.endsWith("/Socket/messages-recv.js")
		) {
			return {
				url: "data:text/javascript,export const rememberGroupStatusId = () => {}; export const messageAckKey = JSON.stringify; export const makeMessagesSocket = config => config.transport",
				shortCircuit: true,
			};
		}
		return nextResolve(specifier, context);
	},
});

const { makeMessagesRecvSocket } = await import(
	"baileys/lib/Socket/messages-recv.js"
);
hook.deregister();
const { proto } = await import("baileys");

test("Baileys acknowledges live, queued, and ignored top-level statuses", async (t) => {
	const ws = Object.assign(new EventEmitter(), { isOpen: true });
	const sent = [];
	const errors = [];
	makeMessagesRecvSocket({
		logger: { debug() {}, warn() {} },
		shouldIgnoreJid: (jid) => jid === "ignored@g.us",
		transport: {
			scheduledMessageCache: new Map(),
			messageSecretStore: { finish() {} },
			learnUsernames() {},
			ws,
			ev: Object.assign(new EventEmitter(), {
				buffer() {},
				flush() {},
				createBufferedFunction: (fn) => fn,
			}),
			authState: { creds: {}, keys: { get: async () => ({}) } },
			signalRepository: { lidMapping: { getLIDForPN() {} } },
			registerConnectionEndHandler: (cleanup) => t.after(cleanup),
			registerSocketEndHandler: (cleanup) => t.after(cleanup),
			onUnexpectedError: (error) => errors.push(error.message),
			sendNode: async (node) => {
				if (node.attrs.id === "failed") throw new Error("send failed");
				sent.push(node);
			},
		},
	});
	assert.equal(ws.listenerCount("CB:status"), 1);
	const attrs = { from: "group@g.us", participant: "test@lid", type: "media" };
	for (const extra of [
		{ id: "live" },
		{ id: "failed", offline: "1" },
		{ id: "queued", offline: "1" },
		{ id: "ignored", from: "ignored@g.us" },
	]) {
		ws.emit("CB:status", { tag: "status", attrs: { ...attrs, ...extra } });
	}
	await t.waitFor(() => assert.equal(sent.length, 3));
	assert.deepEqual(errors, ["send failed"]);
	assert.deepEqual(sent.map((node) => node.attrs.id).sort(), [
		"ignored",
		"live",
		"queued",
	]);
	for (const node of sent) {
		assert.deepEqual(node, {
			tag: "ack",
			attrs: {
				id: node.attrs.id,
				class: "status",
				to: node.attrs.id === "ignored" ? "ignored@g.us" : attrs.from,
				type: attrs.type,
				participant: attrs.participant,
			},
		});
	}
});

test("unavailable sockets deliver even when a receipt fails and address sender receipts to the originating device", async (t) => {
	const ws = Object.assign(new EventEmitter(), { isOpen: true });
	const ev = Object.assign(new EventEmitter(), {
		buffer() {},
		flush() {},
		createBufferedFunction: (fn) => fn,
	});
	const me = { id: "100:5@s.whatsapp.net", lid: "200:5@lid" };
	const receipts = [],
		acks = [],
		delivered = [],
		errors = [];
	makeMessagesRecvSocket({
		logger: {
			debug() {},
			warn() {},
			trace() {},
			error(_err, message) {
				errors.push(message);
			},
		},
		shouldIgnoreJid: () => false,
		transport: {
			scheduledMessageCache: new Map(),
			messageSecretStore: { finish() {} },
			learnUsernames() {},
			ws,
			ev,
			authState: { creds: { me }, keys: { get: async () => ({}) } },
			signalRepository: { lidMapping: { getLIDForPN() {} } },
			messageMutex: { mutex: (_jid, fn) => fn() },
			registerConnectionEndHandler: (cleanup) => t.after(cleanup),
			registerSocketEndHandler: (cleanup) => t.after(cleanup),
			onUnexpectedError: (error) => errors.push(error.message),
			sendNode: async (node) => acks.push(node.attrs),
			sendReceipt: async (chat, participant, [id], type) => {
				receipts.push({ chat, participant, id, type });
				if (id === "failed") throw new Error("synthetic receipt error");
			},
			upsertInboundMessage: async (msg, type) =>
				delivered.push([msg.key.id, msg.message.conversation, type]),
		},
	});
	ev.emit("connection.update", { isOnline: false });
	const pn = "123@s.whatsapp.net",
		lid = "456@lid";
	for (const attrs of [
		{ id: "regular", from: pn },
		{ id: "failed", from: pn, offline: "1" },
		{ id: "sender-pn", from: "100:1@s.whatsapp.net", recipient: pn },
		{ id: "sender-lid", from: "200:2@lid", recipient: lid },
	]) {
		await ws.listeners("CB:message")[0]({
			tag: "message",
			attrs: { t: "100", ...attrs },
			content: [
				{
					tag: "plaintext",
					attrs: {},
					content: proto.Message.encode({ conversation: "hello" }).finish(),
				},
			],
		});
	}
	await t.waitFor(() => assert.equal(delivered.length, 4));
	assert.deepEqual(errors, ["failed to send delivery receipt"]);
	assert.deepEqual(
		acks.map((a) => [a.id, a.error]),
		[["failed", undefined]],
	);
	assert.deepEqual(
		receipts.sort((a, b) => a.id.localeCompare(b.id)),
		[
			{ chat: pn, participant: undefined, id: "failed", type: undefined },
			{ chat: pn, participant: undefined, id: "regular", type: undefined },
			{ chat: lid, participant: "200:2@lid", id: "sender-lid", type: "sender" },
			{
				chat: pn,
				participant: "100:1@s.whatsapp.net",
				id: "sender-pn",
				type: "sender",
			},
		],
	);
	assert.deepEqual(delivered.sort(), [
		["failed", "hello", "append"],
		["regular", "hello", "notify"],
		["sender-lid", "hello", "notify"],
		["sender-pn", "hello", "notify"],
	]);
});
