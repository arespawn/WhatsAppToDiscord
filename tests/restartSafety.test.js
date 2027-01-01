import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import makeWASocket, {
	Curve,
	DEFAULT_CONNECTION_CONFIG,
	initAuthCreds,
	makeNoiseHandler,
	NOISE_WA_HEADER,
	proto,
} from "baileys";

import {
	resetClientFactoryOverrides,
	setClientFactoryOverrides,
} from "../src/clientFactories.js";
import { getNewsletterAckError } from "../src/newsletterBridge.js";
import state from "../src/state.js";
import storage from "../src/storage.js";
import utils from "../src/utils.js";
import { ensureNewsletterLiveUpdatesSubscription } from "../src/whatsapp/subscriptions.js";
import { connectToWhatsApp, destroyWhatsApp } from "../src/whatsappHandler.js";
import initIsolatedStorage from "./helpers/initIsolatedStorage.js";

await initIsolatedStorage(import.meta.url);

const snapshotObject = (value) => ({ ...value });
const restoreObject = (target, snapshot) => {
	Object.keys(target).forEach((key) => {
		delete target[key];
	});
	Object.assign(target, snapshot);
};

const stubWhatsappUtils = () => ({
	sendQR() {},
	updateContacts() {},
	formatJid: (jid) => jid,
	hydrateJidPair: async (jid) => [jid, null],
	migrateLegacyJid() {},
	isPhoneJid: () => true,
	generateLinkPreview: async () => null,
	deleteSession: async () => {},
});

class FakeWhatsAppClient {
	constructor() {
		this.ev = new EventEmitter();
		this.contacts = {};
		this.signalRepository = {};
		this.ws = new EventEmitter();
		this.groupFetchCalls = 0;
	}

	registerConnectionEndHandler(fn) {
		this.endConnection = fn;
	}
	registerSocketEndHandler(fn) {
		this.endSocket = fn;
	}
	async connect() {
		assert.equal(state.waClient, this);
		assert.equal(this.ev.listenerCount("connection.update"), 1);
		assert.equal(this.ev.listenerCount("creds.update"), 1);
		assert.equal(this.ws.listenerCount("CB:ack,class:message"), 1);
	}
	async drop(
		statusCode,
		{
			error = new Error("transport closed"),
			initiatedBy = "server",
			attempt = 1,
		} = {},
	) {
		error.output = { ...error.output, statusCode };
		await this.endConnection(error);
		this.ev.emit("connection.update", {
			connection: "close",
			lastDisconnect: { error, initiatedBy },
		});
		return this.config.reconnect({
			error,
			statusCode,
			attempt,
			initiatedBy,
			isLoggedIn: true,
		});
	}
	async destroy() {
		this.destroyed = true;
		await this.endSocket();
	}
	async sendMessage() {
		return { key: { id: "sent-1", remoteJid: "jid@s.whatsapp.net" } };
	}

	async groupMetadata() {
		return null;
	}

	async groupFetchAllParticipating() {
		this.groupFetchCalls += 1;
		return {};
	}
}

test("WhatsApp client config avoids full/recent history sync buffering", async () => {
	const originalLogger = state.logger;
	const originalShutdownRequested = state.shutdownRequested;
	const originalContacts = snapshotObject(state.contacts);
	const originalGetControlChannel = utils.discord.getControlChannel;
	const originalWhatsappUtils = utils.whatsapp;

	try {
		state.logger = { info() {}, error() {}, warn() {}, debug() {} };
		state.shutdownRequested = false;
		restoreObject(state.contacts, {});
		utils.discord.getControlChannel = async () => null;
		utils.whatsapp = stubWhatsappUtils();

		let createdConfig = null;
		setClientFactoryOverrides({
			createWhatsAppClient: (config) => {
				createdConfig = config;
				return new FakeWhatsAppClient();
			},
			getBaileysVersion: async () => ({ version: [1, 0, 0] }),
		});

		await connectToWhatsApp();

		assert.equal(createdConfig.syncFullHistory, false);
		assert.equal(
			createdConfig.shouldSyncHistoryMessage({
				syncType: proto.HistorySync.HistorySyncType.RECENT,
			}),
			false,
		);
		assert.equal(
			createdConfig.shouldSyncHistoryMessage({
				syncType: proto.HistorySync.HistorySyncType.FULL,
			}),
			false,
		);
		assert.equal(
			createdConfig.shouldSyncHistoryMessage({
				syncType: proto.HistorySync.HistorySyncType.INITIAL_BOOTSTRAP,
			}),
			false,
		);
		assert.equal(
			createdConfig.shouldSyncHistoryMessage({
				syncType: proto.HistorySync.HistorySyncType.NON_BLOCKING_DATA,
			}),
			false,
		);
		assert.equal(
			createdConfig.shouldSyncHistoryMessage({
				syncType: proto.HistorySync.HistorySyncType.INITIAL_STATUS_V3,
			}),
			false,
		);
		assert.equal(
			createdConfig.shouldSyncHistoryMessage({
				syncType: proto.HistorySync.HistorySyncType.PUSH_NAME,
			}),
			true,
		);
	} finally {
		state.logger = originalLogger;
		state.shutdownRequested = originalShutdownRequested;
		restoreObject(state.contacts, originalContacts);
		utils.discord.getControlChannel = originalGetControlChannel;
		utils.whatsapp = originalWhatsappUtils;
		resetClientFactoryOverrides();
	}
});

test("Baileys logger supports Noise and bounds log payloads", async (t) => {
	const originalLogger = state.logger;
	const originalShutdownRequested = state.shutdownRequested;
	const originalContacts = snapshotObject(state.contacts);
	const originalGetControlChannel = utils.discord.getControlChannel;
	const originalWhatsappUtils = utils.whatsapp;

	try {
		const calls = [];
		state.logger = {
			info: (...args) => calls.push(args),
			error: (...args) => calls.push(args),
			warn: (...args) => calls.push(args),
			debug: (...args) => calls.push(args),
		};
		state.shutdownRequested = false;
		restoreObject(state.contacts, {});
		utils.discord.getControlChannel = async () => null;
		utils.whatsapp = stubWhatsappUtils();

		let createdConfig = null;
		setClientFactoryOverrides({
			createWhatsAppClient: (config) => {
				createdConfig = config;
				return new FakeWhatsAppClient();
			},
			getBaileysVersion: async () => ({ version: [1, 0, 0] }),
		});

		await connectToWhatsApp();

		// Baileys registers the logger with WASM when it creates the Signal repository.
		const { logger } = createdConfig;
		const repository = DEFAULT_CONNECTION_CONFIG.makeSignalRepository(
			{ keys: {} },
			logger,
		);
		t.after(() => repository.close());
		const noise = makeNoiseHandler({
			keyPair: Curve.generateKeyPair(),
			NOISE_HEADER: NOISE_WA_HEADER,
			logger,
		});
		const frames = [];
		// A three-byte length followed by a one-byte handshake payload.
		await noise.decodeFrame(Buffer.from([0, 0, 1, 42]), (frame) =>
			frames.push([...frame]),
		);
		assert.deepEqual(frames, [[42]]);
		assert.equal(logger.level, "info");
		logger
			.child({ module: "baileys-voip" })
			.warn({ target: "whatsapp_rust::voip::facade" }, "private-call-id");
		assert.equal(JSON.stringify(calls).includes("private-call-id"), false);
		state.logger.level = "warn";
		assert.equal(logger.child({ class: "ns" }).level, "warn");

		const err = new Error("restart required");
		err.stack = `Error: restart required\n    at data:text/javascript;base64,${"x".repeat(100_000)}`;
		createdConfig.logger.info(
			{
				trace: `data:text/javascript;base64,${"y".repeat(100_000)}`,
				err,
				buffer: Buffer.alloc(4096),
			},
			"connection errored",
		);

		const baileysLogCall = calls.find(
			(call) => call[1] === "connection errored",
		);
		assert.ok(baileysLogCall);
		assert.ok(
			JSON.stringify(baileysLogCall).length < 4000,
			"Baileys log payload should be bounded",
		);
		assert.equal(baileysLogCall[0].buffer.byteLength, 4096);
		assert.match(baileysLogCall[0].trace, /omitted .* bundled stack trace/u);
	} finally {
		state.logger = originalLogger;
		state.shutdownRequested = originalShutdownRequested;
		restoreObject(state.contacts, originalContacts);
		utils.discord.getControlChannel = originalGetControlChannel;
		utils.whatsapp = originalWhatsappUtils;
		resetClientFactoryOverrides();
	}
});

test("connection open does not eagerly fetch all participating groups", async () => {
	const originalLogger = state.logger;
	const originalShutdownRequested = state.shutdownRequested;
	const originalContacts = snapshotObject(state.contacts);
	const originalGetControlChannel = utils.discord.getControlChannel;
	const originalWhatsappUtils = utils.whatsapp;

	try {
		state.logger = { info() {}, error() {}, warn() {}, debug() {} };
		state.shutdownRequested = false;
		restoreObject(state.contacts, {});
		utils.discord.getControlChannel = async () => null;
		utils.whatsapp = stubWhatsappUtils();

		const client = new FakeWhatsAppClient();
		setClientFactoryOverrides({
			createWhatsAppClient: () => client,
			getBaileysVersion: async () => ({ version: [1, 0, 0] }),
		});

		await connectToWhatsApp();

		client.ev.emit("connection.update", { connection: "open" });
		await delay(20);

		assert.equal(client.groupFetchCalls, 0);
	} finally {
		state.logger = originalLogger;
		state.shutdownRequested = originalShutdownRequested;
		restoreObject(state.contacts, originalContacts);
		utils.discord.getControlChannel = originalGetControlChannel;
		utils.whatsapp = originalWhatsappUtils;
		resetClientFactoryOverrides();
	}
});

const linkedCreds = () => ({
	registered: false,
	me: { id: "123:2@s.whatsapp.net" },
	account: {},
});

async function managed(
	t,
	{ creds = linkedCreds(), saveCreds = async () => {}, create, send } = {},
) {
	const previous = {
		logger: state.logger,
		waClient: state.waClient,
		waConnection: state.waConnection,
		shutdownRequested: state.shutdownRequested,
	};
	const messages = [],
		clients = [],
		warnings = [];
	state.logger = {
		info() {},
		debug() {},
		warn: (...args) => warnings.push(args),
		error() {},
	};
	t.mock.method(utils.discord, "getControlChannel", async () => ({
		send: send ?? (async (message) => messages.push(message)),
	}));
	const reset = t.mock.method(utils.whatsapp, "deleteSession", async () => {});
	setClientFactoryOverrides({
		getBaileysVersion: async () => ({ version: [1, 0, 0] }),
		createWhatsAppClient(config) {
			assert.equal(config.autoConnect, false);
			const client = create ? create(config) : new FakeWhatsAppClient();
			if (!create) client.config = config;
			clients.push(client);
			return client;
		},
	});
	t.after(async () => {
		await destroyWhatsApp();
		resetClientFactoryOverrides();
		Object.assign(state, previous);
	});
	const client = await connectToWhatsApp({
		state: { creds, keys: { get: async () => ({}), set: async () => {} } },
		saveCreds,
	});
	return { client, clients, reset, messages, warnings };
}

test("native backoff preserves linked QR and registered sessions including non-status 500s", async (t) => {
	for (const registered of [false, true])
		await t.test(String(registered), async (t) => {
			const { client, clients, reset, messages } = await managed(t, {
				creds: { ...linkedCreds(), registered },
			});
			assert.equal(Object.hasOwn(client.config, "version"), false);
			for (const code of [408, 428, 500, 503]) {
				const error = Object.assign(new Error("lost"), {
					data: { tag: "ack", attrs: { class: "message" } },
				});
				assert.ok((await client.drop(code, { error })) > 0);
			}
			assert.ok(
				(await client.drop(500, {
					error: Object.assign(new Error(), {
						data: { tag: "ack", attrs: { class: "status" } },
					}),
				})) > 0,
			);
			assert.equal(await client.drop(428, { initiatedBy: "local" }), false);
			assert.equal(clients.length, 1);
			assert.equal(messages.length, 5);
			assert.equal(reset.mock.callCount(), 0);
		});
});

test("Discord status failure does not block retry and shutdown blocks all retries", async (t) => {
	const send = t.mock.fn(async () => {
		throw new Error("unavailable");
	});
	const { client } = await managed(t, { send });
	assert.ok((await client.drop(500)) > 0);
	state.shutdownRequested = true;
	assert.equal(await client.drop(500), false);
	assert.equal(send.mock.callCount(), 1);
});

for (const code of [403, 411, 440])
	test(`refusal ${code} stops without deleting the account`, async (t) => {
		const { client, clients, reset, messages } = await managed(t);
		assert.equal(await client.drop(code), false);
		assert.equal(clients.length, 1);
		assert.equal(reset.mock.callCount(), 0);
		assert.match(messages[0], /refused|took over/);
		assert.equal(client.destroyed, true);
	});

test("515 waits for durable credentials, retries promptly once and redacts payloads", async (t) => {
	const saved = Promise.withResolvers();
	const { client, messages, warnings } = await managed(t, {
		saveCreds: () => saved.promise,
	});
	const pending = client.drop(515, {
		error: Object.assign(new Error("private"), {
			output: { payload: "x".repeat(2000000) },
		}),
	});
	await delay(0);
	assert.deepEqual(messages, []);
	saved.resolve();
	assert.equal(await pending, 0);
	assert.ok((await client.drop(515, { attempt: 2 })) > 0);
	assert.match(messages[0], /saved session/);
	assert.ok(warnings.length && JSON.stringify(warnings).length < 2000);
	assert.doesNotMatch(JSON.stringify(warnings), /private/);
});

for (const partial of [true, false])
	test(`${partial ? "stale QR stub" : "confirmed logout"} destroys and drains before reset and fresh pairing`, async (t) => {
		const saved = Promise.withResolvers();
		const { client, clients, reset } = await managed(t, {
			creds: partial ? { me: { id: "123@s.whatsapp.net" } } : linkedCreds(),
			saveCreds: () => saved.promise,
		});
		const order = [];
		const destroyed = Promise.withResolvers();
		t.mock.method(client, "destroy", async () => {
			await destroyed.promise;
			order.push("destroy");
		});
		reset.mock.mockImplementation(async () => order.push("reset"));
		t.mock.method(storage, "whatsappAuth", async () => ({
			state: { creds: {} },
			saveCreds: async () => {},
		}));
		client.ev.emit("creds.update", {});
		const drop = partial
			? client.drop(408, {
					error: new Error("QR refs attempts ended"),
					initiatedBy: "local",
				})
			: client.drop(401);
		await delay(0);
		assert.equal(reset.mock.callCount(), 0);
		saved.resolve();
		assert.equal(await drop, false);
		assert.deepEqual(order, []);
		destroyed.resolve();
		await t.waitFor(() => assert.equal(clients.length, 2));
		assert.deepEqual(order, ["destroy", "reset"]);
		assert.equal(client.ev.listenerCount("connection.update"), 0);
		assert.equal(clients[1].config.version[0], 1);
	});

test("QR timeout does not clear a linked device with registered false", async (t) => {
	const { client, reset } = await managed(t);
	await client.drop(408, {
		error: new Error("QR refs attempts ended"),
		initiatedBy: "local",
	});
	assert.equal(reset.mock.callCount(), 0);
});

test("failed local saves prevent restart, pairing and automatic retry", async (t) => {
	for (const reason of ["update", "515", "sqlite"])
		await t.test(reason, async (t) => {
			const { client, clients, reset, messages } = await managed(t, {
				saveCreds: async () => {
					throw new Error("private");
				},
			});
			if (reason === "update") client.ev.emit("creds.update", {});
			const error =
				reason === "sqlite"
					? Object.assign(new Error(), { code: "ERR_SQLITE_ERROR" })
					: new Error();
			assert.equal(
				await client.drop(reason === "515" ? 515 : 500, { error }),
				false,
			);
			await t.waitFor(() => assert.equal(client.destroyed, true));
			assert.equal(clients.length, 1);
			assert.equal(reset.mock.callCount(), 0);
			assert.match(messages[0], /storage/);
		});
});

test("one subscription and one raw ACK listener across reconnects, then final cleanup", async (t) => {
	const { client } = await managed(t);
	client.subscribeNewsletterUpdates = t.mock.fn(async () => ({
		duration: 900,
	}));
	for (let i = 0; i < 3; i++) {
		await ensureNewsletterLiveUpdatesSubscription(client, "123@newsletter");
		await ensureNewsletterLiveUpdatesSubscription(client, "123@newsletter");
		client.ev.emit("group-participants.update", { id: "123@g.us" });
		await client.drop(503);
		assert.equal(client.ws.listenerCount("CB:ack,class:message"), 1);
		assert.equal(client.ev.listenerCount("messages.upsert"), 1);
	}
	assert.equal(client.subscribeNewsletterUpdates.mock.callCount(), 3);
	client.ws.emit("CB:ack,class:message", {
		attrs: { id: "after-retry", from: "123@newsletter", error: "405" },
	});
	assert.equal(getNewsletterAckError("after-retry"), "405");
	const destroy = t.mock.method(client, "destroy");
	await Promise.all([destroyWhatsApp(), destroyWhatsApp()]);
	assert.equal(destroy.mock.callCount(), 1);
	assert.equal(client.ws.listenerCount("CB:ack,class:message"), 0);
	assert.equal(client.ev.listenerCount("messages.upsert"), 0);
});

test("installed Baileys keeps its emitter, cancels backoff and never opens a real transport", async (t) => {
	const connect = t.mock.fn();
	const { client, clients } = await managed(t, {
		creds: { ...initAuthCreds(), ...linkedCreds() },
		create(config) {
			const socket = makeWASocket(config);
			socket.ws.connect = connect;
			return socket;
		},
	});
	const { ws, ev } = client;
	assert.equal(connect.mock.callCount(), 1);
	ws.emit("CB:failure", { tag: "failure", attrs: { reason: "515" } });
	await t.waitFor(() => assert.equal(connect.mock.callCount(), 2));
	assert.equal(client.ws, ws);
	assert.equal(client.ev, ev);
	ws.emit("CB:failure", { tag: "failure", attrs: { reason: "503" } });
	await t.waitFor(() => assert.equal(client.getStatus(), "reconnecting"));
	state.shutdownRequested = true;
	await destroyWhatsApp();
	assert.equal(client.getStatus(), "destroyed");
	assert.equal(clients.length, 1);
	assert.equal(connect.mock.callCount(), 2);
});

test("explicit restart waits for final credentials and stops before writing a flag if SQLite close fails", async (t) => {
	const { requestSafeRestart } = await import("../src/discord/restart.js");
	const order = [];
	const saved = Promise.withResolvers();
	const { client } = await managed(t, {
		saveCreds: async () => {
			order.push("save credentials");
			await saved.promise;
		},
	});
	t.mock.method(storage, "save", async () => order.push("save app"));
	t.mock.method(storage, "close", async () => {
		order.push("close");
		throw new Error("failed");
	});
	const reply = t.mock.fn(async () => {});
	const restart = requestSafeRestart({ reply });
	await t.waitFor(() => assert.equal(order.length, 1));
	assert.equal(client.destroyed, true);
	assert.deepEqual(order, ["save credentials"]);
	saved.resolve();
	await restart;
	assert.deepEqual(order, ["save credentials", "save app", "close"]);
	assert.match(reply.mock.calls[0].arguments[0], /Restart stopped/);
});

test("a failed destroy never resets a logged out socket", async (t) => {
	const { client, reset, clients } = await managed(t);
	t.mock.method(client, "destroy", async () => {
		throw new Error("close failed");
	});
	assert.equal(await client.drop(401), false);
	await delay(0);
	assert.equal(reset.mock.callCount(), 0);
	assert.equal(clients.length, 1);
});
