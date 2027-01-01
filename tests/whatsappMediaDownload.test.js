import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { downloadMediaMessage } from "baileys";
import { stageWhatsAppDiscordAttachments } from "../src/internal/whatsappDiscordMediaStaging.js";
import state from "../src/state.js";
import utils from "../src/utils.js";
import { downloadWhatsAppMedia } from "../src/whatsapp/attachments.js";
import {
	encryptTestMedia,
	mediaKey,
} from "./helpers/encryptWhatsAppTestMedia.js";

const content = Buffer.from("synthetic image");
const digest = createHash("sha256").update(content).digest();
function message(remoteJid, fields = {}) {
	return {
		key: { remoteJid, id: "synthetic" },
		messageTimestamp: 12345,
		message: {
			imageMessage: {
				fileLength: content.length,
				mimetype: "image/jpeg",
				url: "https://mmg.whatsapp.net/example",
				...fields,
			},
		},
	};
}

async function setup(t) {
	const dir = await mkdtemp(path.join(os.tmpdir(), "wa2dc-media-"));
	const original = { settings: state.settings, waClient: state.waClient };
	t.after(async () => {
		Object.assign(state, original);
		await rm(dir, { recursive: true, force: true });
	});
	state.settings = {
		...original.settings,
		LocalDownloads: true,
		DownloadDir: dir,
		LocalDownloadServer: false,
		LocalDownloadMessage: "{abs}",
		DiscordFileSizeLimit: 2,
	};
	const requests = [],
		retries = [];
	state.waClient = {
		downloadMediaMessage(raw, type, options, ctx) {
			requests.push({ raw, type, options, ctx });
			return downloadMediaMessage(raw, type, options, ctx);
		},
		updateMediaMessage(raw) {
			assert.equal(this, state.waClient);
			retries.push(raw);
			return raw;
		},
	};
	return { dir, requests, retries };
}

const getFile = (raw) => utils.whatsapp.getFile(raw, "imageMessage");
const local = (file) => utils.discord.downloadLargeFile(file);

test("media lengths use the entire 64-bit value and reject unsafe or malformed declarations", async (t) => {
	await setup(t);
	const file = (fileLength) =>
		getFile(message("123@s.whatsapp.net", { mediaKey, fileLength }));
	assert.equal((await file({ high: 1, low: 1 })).declaredSize, 4294967297);
	assert.equal(
		(await file({ high: 0, low: -1, unsigned: true })).declaredSize,
		4294967295,
	);
	for (const bad of [
		0,
		-1,
		1.1,
		NaN,
		Infinity,
		"123",
		{},
		{ high: 0x200000, low: 1 },
		{ low: 3, high: -1 },
	]) {
		assert.equal(await file(bad), null);
	}
});

test("only a channel key with a SHA-256 digest permits missing media keys", async (t) => {
	await setup(t);
	for (const jid of [
		"123@s.whatsapp.net",
		"123@g.us",
		"status@broadcast",
		"123@lid@newsletter",
		"bad@newsletter",
		undefined,
	]) {
		const raw = message(jid, { fileSha256: digest });
		raw.chatId = "123@newsletter";
		assert.equal(await getFile(raw), null);
	}
	for (const fileSha256 of [
		undefined,
		Buffer.alloc(31),
		Buffer.alloc(33),
		"x".repeat(32),
	]) {
		assert.equal(
			await getFile(message("123@newsletter", { fileSha256 })),
			null,
		);
	}
});

test("a quoted channel key or a thumbnail cannot authorize an unencrypted file", async (t) => {
	await setup(t);
	const quote = message("123@newsletter", { fileSha256: digest });
	delete quote.messageTimestamp;
	assert.equal(await getFile(quote), null);
	quote.key.server_id = "124";
	assert.ok(await getFile(quote));
	delete quote.message.imageMessage.url;
	quote.message.imageMessage.thumbnailDirectPath = "/thumbnail";
	assert.equal(await getFile(quote), null);
});

test("cancelled or replaced sockets cannot send late re-upload requests", async (t) => {
	const { retries } = await setup(t);
	const raw = message("123@s.whatsapp.net", { mediaKey });
	for (const replace of [false, true]) {
		const controller = new AbortController();
		state.waClient.downloadMediaMessage = async (
			message,
			type,
			options,
			ctx,
		) => {
			assert.equal(type, "stream");
			assert.equal(options.options.signal, controller.signal);
			if (replace) state.waClient = {};
			else controller.abort();
			return ctx.reuploadRequest(message);
		};
		await assert.rejects(
			downloadWhatsAppMedia(
				{ downloadCtx: raw },
				{ signal: controller.signal },
			),
			/abort|replaced/i,
		);
	}
	assert.equal(retries.length, 0);
});

test("large wrapped downloads re-upload once using the active socket and original message", async (t) => {
	const { requests, retries } = await setup(t);
	const encrypted = await encryptTestMedia(content, "image");
	let calls = 0;
	t.mock.method(globalThis, "fetch", async () =>
		++calls === 1
			? new Response(null, { status: 410 })
			: new Response(encrypted),
	);
	const raw = message("123@s.whatsapp.net", { mediaKey });
	raw.message = { viewOnceMessage: { message: raw.message } };
	const file = await utils.whatsapp.getFile(raw, "viewOnceMessage");
	const filename = await local(file);
	assert.deepEqual(await readFile(filename), content);
	assert.match(path.basename(filename), /^SPOILER_/u);
	if (process.platform !== "win32")
		assert.equal((await stat(filename)).mode & 0o777, 0o600);
	assert.equal(requests.length, 1);
	assert.equal(requests[0].raw, raw);
	assert.equal(requests[0].type, "stream");
	assert.ok(requests[0].options.options.signal instanceof AbortSignal);
	assert.deepEqual(retries, [raw]);
	assert.equal(calls, 2);
});

test("persistent 404, server errors and untrusted hosts leave no local file or outer retry", async (t) => {
	const { dir, retries } = await setup(t);
	let status = 404,
		calls = 0;
	t.mock.method(globalThis, "fetch", async () => {
		calls++;
		return new Response(null, { status });
	});
	const ordinary = await getFile(message("123@s.whatsapp.net", { mediaKey }));
	assert.match(await local(ordinary), /Failed to download/);
	assert.equal(calls, 2);
	status = 503;
	assert.match(await local(ordinary), /Failed to download/);
	assert.equal(calls, 3);
	const unsafe = await getFile(
		message("123@s.whatsapp.net", {
			mediaKey,
			url: "https://example.org/media",
		}),
	);
	assert.match(await local(unsafe), /Failed to download/);
	assert.equal(calls, 3);
	assert.equal(retries.length, 1);
	assert.deepEqual(await readdir(dir), []);
});

test("local channel files are published only after full digest and length validation", async (t) => {
	const { dir, requests, retries } = await setup(t);
	let status = 200;
	t.mock.method(
		globalThis,
		"fetch",
		async () => new Response(content, { status }),
	);
	const channel = (fields) =>
		getFile(message("123@newsletter", { fileSha256: digest, ...fields }));
	for (const fields of [
		{ fileSha256: Buffer.alloc(32) },
		{ fileLength: content.length - 1 },
		{ fileLength: content.length + 1 },
	]) {
		assert.match(await local(await channel(fields)), /Failed to download/);
		assert.deepEqual(await readdir(dir), []);
	}
	status = 404;
	assert.match(await local(await channel()), /Failed to download/);
	assert.deepEqual(await readdir(dir), []);
	status = 200;
	const file = await channel();
	const paths = await Promise.all([local(file), local(file)]);
	assert.notEqual(paths[0], paths[1]);
	for (const name of paths) assert.deepEqual(await readFile(name), content);
	assert.equal(
		requests.every((entry) => entry.ctx === undefined),
		true,
	);
	assert.equal(retries.length, 0);
});

test("Discord staging rejects a late channel digest error and cleans partial data", async (t) => {
	const { dir } = await setup(t);
	state.settings.DiscordFileSizeLimit = 1024;
	t.mock.method(globalThis, "fetch", async () => new Response(content));
	const files = await Promise.all(
		[Buffer.alloc(32), digest].map((fileSha256) =>
			getFile(message("123@newsletter", { fileSha256 })),
		),
	);
	const result = await stageWhatsAppDiscordAttachments(files, {
		download: downloadWhatsAppMedia,
		maxBytes: 1024,
		temporaryDirectory: dir,
	});
	assert.equal(result.failures.length, 1);
	assert.equal(result.files.length, 1);
	assert.deepEqual(await readFile(result.files[0].attachment), content);
	await result.cleanup();
	assert.deepEqual(await readdir(dir), []);
});

test("verified downloads still work on filesystems without hard links", async (t) => {
	await setup(t);
	t.mock.method(globalThis, "fetch", async () => new Response(content));
	t.mock.method(fs.promises, "link", async () => {
		throw Object.assign(new Error("unsupported"), { code: "ENOTSUP" });
	});
	const file = await getFile(message("123@newsletter", { fileSha256: digest }));
	const first = await local(file);
	const second = await local(file);
	assert.notEqual(first, second);
	assert.deepEqual(await readFile(first), content);
	assert.deepEqual(await readFile(second), content);
});
