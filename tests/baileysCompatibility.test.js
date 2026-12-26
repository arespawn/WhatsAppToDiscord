import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import {
	Browsers,
	downloadMediaMessage,
	getBinaryNodeChild,
	getBinaryNodeChildBuffer,
	proto,
} from "baileys";
import { generateLoginNode } from "baileys/lib/Utils/validate-connection.js";
import { patchBaileys, replacements } from "../scripts/patchBaileys.js";

import {
	encryptTestMedia,
	mediaKey,
} from "./helpers/encryptWhatsAppTestMedia.js";

test("QR registration refresh rotates the secret without consuming refs or changing timers", async () => {
	const source = fs.readFileSync(
		"node_modules/baileys/lib/Socket/socket.js",
		"utf8",
	);
	const handlers = new Map();
	const timers = [];
	const events = [];
	const creds = {
		advSecretKey: randomBytes(32).toString("base64"),
		noiseKey: { public: Buffer.alloc(32) },
		signedIdentityKey: { public: Buffer.alloc(32) },
	};
	const ws = {
		isOpen: true,
		on: (name, handler) => handlers.set(name, handler),
	};
	const context = {
		ws,
		logger: { debug() {}, warn() {}, info() {} },
		creds,
		Buffer,
		randomBytes,
		browser: ["13", "Android", ""],
		qrTimeout: undefined,
		S_WHATSAPP_NET: "s.whatsapp.net",
		ev: { emit: (name, payload) => events.push({ name, payload }) },
		getBinaryNodeChild: (node, tag) => node.content?.find((n) => n.tag === tag),
		getBinaryNodeChildren: (node, tag) =>
			node.content.filter((n) => n.tag === tag),
		buildPairingQRData: (...fields) => fields.slice(0, 4).join(","),
		sendNode: async () => {},
		setTimeout: (callback, ms) => timers.push({ callback, ms }),
		Boom: Error,
		DisconnectReason: { timedOut: 408 },
		end: () => assert.fail("refresh exhausted QR refs"),
	};
	vm.runInNewContext(
		`let qrTimer, refreshPairingQR;\n${source.slice(source.indexOf("    // QR gen"), source.indexOf("    // device paired for the first time"))}`,
		context,
	);
	const refresh = handlers.get("CB:notification,type:companion_reg_refresh");
	const notification = (tag) => ({ content: [{ tag }] });
	const originalSecret = creds.advSecretKey;

	await handlers.get("CB:iq,type:set,pair-device")({
		attrs: { id: "synthetic" },
		content: [
			{
				tag: "pair-device",
				content: ["first", "second"].map((ref) => ({
					tag: "ref",
					content: Buffer.from(ref),
				})),
			},
		],
	});
	refresh(notification("unexpected"));
	assert.equal(creds.advSecretKey, originalSecret);
	for (let i = 0; i < 50; i++) {
		const previous = creds.advSecretKey;
		refresh(
			notification(i % 2 ? "pair-device-rotate-qr" : "companion_reg_refresh"),
		);
		assert.notEqual(creds.advSecretKey, previous);
		assert.equal(Buffer.from(creds.advSecretKey, "base64").length, 32);
		assert.equal(events.at(-1).payload.qr.split(",")[0], "first");
		assert.equal(events.at(-1).payload.qr.split(",")[3], creds.advSecretKey);
		assert.equal(events.at(-2).payload.advSecretKey, creds.advSecretKey);
	}
	assert.equal(timers.length, 1);
	assert.equal(timers[0].ms, 60000);
	timers[0].callback();
	assert.equal(events.at(-1).payload.qr.split(",")[0], "second");
	assert.equal(timers[1].ms, 20000);
	const lastSecret = creds.advSecretKey;
	creds.me = { id: "synthetic" };
	refresh(notification("companion_reg_refresh"));
	assert.equal(creds.advSecretKey, lastSecret);
	delete creds.me;
	ws.isOpen = false;
	const count = events.length;
	refresh(notification("companion_reg_refresh"));
	assert.equal(
		events.slice(count).some((event) => event.payload.qr),
		false,
	);
});

test("Baileys sticker downloads use trusted hosts and authenticated media", async (t) => {
	const plaintext = Buffer.from("synthetic sticker bytes");
	const encrypted = await encryptTestMedia(plaintext, "sticker");
	const directPath = "/synthetic-sticker.enc";
	const cases = [
		["https://a.whatsapp.net/old", directPath, {}, "mmg.whatsapp.net"],
		["https://web.whatsapp.net", directPath, {}, "mmg.whatsapp.net"],
		["https://mmg.whatsapp.net/old", directPath, {}, "mmg.whatsapp.net"],
		["https://custom.example/old", directPath, {}, "mmg.whatsapp.net"],
		[
			"https://a.whatsapp.net/old",
			directPath,
			{ host: "override.example" },
			"override.example",
		],
		["https://mmg.whatsapp.net/url-only", undefined, {}, "mmg.whatsapp.net"],
	];
	let requestedUrl;
	t.mock.method(globalThis, "fetch", async (url) => {
		requestedUrl = url;
		return new Response(encrypted);
	});
	for (const [url, mediaPath, options, expectedHost] of cases) {
		const message = {
			message: {
				stickerMessage: { url, directPath: mediaPath, mediaKey },
			},
		};
		const downloaded = await downloadMediaMessage(message, "buffer", options);
		assert.equal(
			requestedUrl,
			mediaPath ? `https://${expectedHost}${mediaPath}` : url,
		);
		assert.deepEqual(downloaded, plaintext);
	}
});

test("Baileys supports the WA2DC Android browser profile", () => {
	assert.equal(typeof Browsers.android, "function");
	assert.deepEqual(Browsers.android("13"), ["13", "Android", ""]);

	const payload = generateLoginNode("12345:1@s.whatsapp.net", {
		browser: Browsers.android("13"),
		countryCode: "US",
		version: [2, 3000, 0],
	});
	const userAgent = proto.ClientPayload.toObject(payload).userAgent;

	assert.equal(
		userAgent.platform,
		proto.ClientPayload.UserAgent.Platform.ANDROID,
	);
});

test("Baileys advertises the Windows hybrid subplatform for desktop history sync", () => {
	const payload = generateLoginNode("12345:1@s.whatsapp.net", {
		browser: Browsers.windows("Desktop"),
		countryCode: "US",
		version: [2, 3000, 0],
		syncFullHistory: true,
	});
	assert.equal(
		payload.webInfo.webSubPlatform,
		proto.ClientPayload.WebInfo.WebSubPlatform.WIN_HYBRID,
	);
});

test("disabled history goes online immediately on first connection and reconnect", () => {
	const socket = fs.readFileSync(
		"node_modules/baileys/lib/Socket/socket.js",
		"utf8",
	);
	const chats = fs.readFileSync(
		"node_modules/baileys/lib/Socket/chats.js",
		"utf8",
	);
	const startup = socket.slice(
		socket.indexOf("const wa2dcSkipInitialBuffer"),
		socket.indexOf("ev.emit('connection.update', { connection: 'connecting'"),
	);
	const start = chats.indexOf(
		"ev.on('connection.update', ({ connection, receivedPendingNotifications })",
	);
	const close = "\n    });";
	const end = chats.indexOf(close, start);
	assert.ok(start >= 0 && end > start);
	const handler = chats.slice(start, end + close.length);
	assert.match(startup, /WA2DC skipped Baileys initial event buffer/u);
	assert.match(
		handler,
		/WA2DC history sync disabled before Baileys event buffer/u,
	);
	assert.match(
		handler,
		/Reconnection with existing sync data, skipping history sync wait/u,
	);

	for (const accountSyncCounter of [0, 1]) {
		const creds = { me: { id: "123@s.whatsapp.net" }, accountSyncCounter };
		const shouldSyncHistoryMessage = ({ syncType }) => {
			assert.equal(syncType, proto.HistorySync.HistorySyncType.RECENT);
			return false;
		};
		const context = {
			proto,
			creds,
			authState: { creds },
			config: { shouldSyncHistoryMessage },
			shouldSyncHistoryMessage,
			SyncState: { Connecting: 0, AwaitingInitialSync: 1, Online: 2 },
			syncState: 0,
			historySyncStatus: {},
			historySyncPausedTimeout: undefined,
			clearTimeout,
			setTimeout: () => assert.fail("unexpected wait or deferred flush"),
			ev: {
				on: (_name, callback) =>
					callback({ receivedPendingNotifications: true }),
				buffer: () => assert.fail("unexpected startup buffer"),
			},
			logger: { info() {} },
		};
		vm.runInNewContext(`${startup}\n${handler}`, context);
		assert.equal(context.syncState, context.SyncState.Online);
	}
});

test("Baileys logs summarized own LID migration probes", () => {
	const socketSource = fs.readFileSync(
		"node_modules/baileys/lib/Socket/socket.js",
		"utf8",
	);

	assert.match(socketSource, /WA2DC starting own LID mapping store/u);
	assert.match(socketSource, /WA2DC starting own LID session migration/u);
	assert.match(socketSource, /WA2DC own LID session migration complete/u);
	assert.match(socketSource, /hasPN: Boolean\(myPN\)/u);
	assert.doesNotMatch(
		socketSource,
		/logger\.info\(\{ myPN, myLID \}, 'Own LID session created successfully'\)/u,
	);
});

test("Baileys tctoken prune is bounded during startup", () => {
	const messagesRecvSource = fs.readFileSync(
		"node_modules/baileys/lib/Socket/messages-recv.js",
		"utf8",
	);

	assert.match(messagesRecvSource, /TC_TOKEN_PRUNE_BATCH_SIZE = 250/u);
	assert.match(messagesRecvSource, /starting bounded tctoken prune/u);
	assert.match(messagesRecvSource, /tctoken prune deferred during startup/u);
	assert.match(
		messagesRecvSource,
		/batchTokens = await authState\.keys\.get\('tctoken', batch\)/u,
	);
	assert.doesNotMatch(
		messagesRecvSource,
		/const allTokens = await authState\.keys\.get\('tctoken', jids\)/u,
	);
});

test("the delivery patch only removes the inactive receipt branch", () => {
	const messagesRecvSource = fs.readFileSync(
		"node_modules/baileys/lib/Socket/messages-recv.js",
		"utf8",
	);

	assert.match(
		messagesRecvSource,
		/WA2DC stays unavailable on connect so the phone keeps getting notifications/u,
	);
	assert.doesNotMatch(
		messagesRecvSource,
		/else if \(!sendActiveReceipts\) \{\s*type = 'inactive';\s*\}/u,
	);
});

test("Baileys notification ack tolerates pre-auth pairing notifications", () => {
	const messagesRecvSource = fs.readFileSync(
		"node_modules/baileys/lib/Socket/messages-recv.js",
		"utf8",
	);

	assert.match(
		messagesRecvSource,
		/buildAckStanza\(node, errorCode, authState\.creds\.me\?\.id\)/u,
	);
	assert.doesNotMatch(
		messagesRecvSource,
		/buildAckStanza\(node, errorCode, authState\.creds\.me\.id\)/u,
	);
});

test("Baileys leaves newsletter live updates to the bridge socket listener", () => {
	const source = fs.readFileSync(
		"node_modules/baileys/lib/Socket/messages-recv.js",
		"utf8",
	);
	assert.match(
		source,
		/case 'live_updates':\s*break;\s*default:\s*logger.warn\(\{ node, child \}, 'Unknown newsletter notification child'/u,
	);
});

test("phone pairing ignores other stages and skips only incomplete primary hellos", () => {
	const source = fs.readFileSync(
		"node_modules/baileys/lib/Socket/messages-recv.js",
		"utf8",
	);
	const start = source.indexOf("case 'link_code_companion_reg':");
	const end = source.indexOf(
		"const codePairingPublicKey = await decipherLinkPublicKey",
		start,
	);
	assert.ok(start >= 0 && end > start);
	const warnings = [];
	const pair = vm.runInNewContext(
		`(node) => {
			switch ('link_code_companion_reg') {
				${source.slice(start, end)}
				return [ref, primaryIdentityPublicKey, primaryEphemeralPublicKeyWrapped];
			}
		}`,
		{
			getBinaryNodeChild,
			getBinaryNodeChildBuffer,
			toRequiredBuffer: (value) => Buffer.from(value),
			logger: { warn: (...args) => warnings.push(args) },
		},
	);
	const fields = [
		"link_code_pairing_ref",
		"primary_identity_pub",
		"link_code_pairing_wrapped_primary_ephemeral_pub",
	].map((tag, i) => ({ tag, content: Buffer.from([i + 1]) }));
	const notification = (stage, content) => ({
		content: [{ tag: "link_code_companion_reg", attrs: { stage }, content }],
	});
	assert.equal(pair({ content: [] }), undefined);
	assert.equal(pair(notification("companion_hello", fields)), undefined);
	assert.equal(warnings.length, 0);
	for (const missing of fields) {
		const partial = fields.filter((field) => field !== missing);
		assert.equal(pair(notification("primary_hello", partial)), undefined);
	}
	const complete = pair(notification("primary_hello", fields));
	assert.deepEqual(
		[...complete],
		fields.map((field) => field.content),
	);
	assert.deepEqual(
		warnings,
		fields.map(() => [
			"skipping incomplete link code companion registration notification",
		]),
	);
});

test("the complete Baileys compatibility patch validates before writing and applies once", async (t) => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "wa2dc-patch-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const file = (name) => path.join(root, name);
	fs.writeFileSync(file("package.json"), JSON.stringify({ version: "7.3.1" }));
	const originals = new Map();
	for (const { file: name, before, after } of replacements) {
		const installed = fs.readFileSync(
			path.resolve("node_modules/baileys", name),
			"utf8",
		);
		assert.equal(installed.split(after).length, 2);
		originals.set(
			name,
			(originals.get(name) ?? installed).replace(after, () => before),
		);
	}
	for (const [name, source] of originals) {
		fs.mkdirSync(path.dirname(file(name)), { recursive: true });
		fs.writeFileSync(file(name), source);
	}
	const last = replacements.at(-1);
	fs.appendFileSync(file(last.file), last.before);
	await assert.rejects(patchBaileys(root), /unexpected source layout/);
	for (const [name, source] of originals)
		assert.equal(
			fs.readFileSync(file(name), "utf8"),
			source + (name === last.file ? last.before : ""),
		);
	fs.writeFileSync(file(last.file), originals.get(last.file));
	assert.equal((await patchBaileys(root)).length, originals.size);
	assert.deepEqual(await patchBaileys(root), []);
	for (const name of originals.keys())
		assert.equal(
			fs.readFileSync(file(name), "utf8"),
			fs.readFileSync(path.resolve("node_modules/baileys", name), "utf8"),
		);
});
