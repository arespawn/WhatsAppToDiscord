import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import store from "../src/messageStore.js";
import state from "../src/state.js";
import { sendMediaAlbumToWhatsApp } from "../src/whatsapp/albums.js";

function fixture(t, upload) {
	t.mock.method(store, "get", () => null);
	t.mock.method(store, "isDeleted", () => false);
	t.mock.method(store, "set", () => {});
	const snapshot = {
		lastMessages: state.lastMessages,
		sentMessages: state.sentMessages,
	};
	t.after(() => Object.assign(state, snapshot));
	state.lastMessages = {};
	state.sentMessages = new Set();
	const messages = [];
	const client = {
		user: { id: "1001@s.whatsapp.net" },
		waUploadToServer: upload,
		relayMessage: async (_jid, message) => {
			messages.push(message);
		},
	};
	const contents = [1, 2, 3].map((i) => ({
		video: Buffer.alloc(512 * 1024 + i, i),
		width: 512,
		height: 512,
		seconds: 10,
		jpegThumbnail: Buffer.alloc(24),
		mimetype: "video/mp4",
	}));
	const send = (reserve) =>
		sendMediaAlbumToWhatsApp({
			client,
			contents,
			reserve,
			jid: "1002@s.whatsapp.net",
			discordMessageId: "dc",
			captionText: "caption",
		});
	return { client, messages, contents, send };
}

const uploaded = {
	mediaUrl: "https://example.test/video",
	directPath: "/test",
};

test("album uploads overlap in pairs and relay the exact bytes in source order", {
	timeout: 10000,
}, async (t) => {
	let running = 0,
		peak = 0,
		calls = 0;
	const gate = Promise.withResolvers();
	const { messages, contents, send } = fixture(t, async () => {
		running++;
		peak = Math.max(peak, running);
		if (++calls === 1) await gate.promise;
		if (calls === 3) gate.resolve();
		running--;
		return uploaded;
	});
	const result = await send();
	assert.equal(result.sentChildren, 3);
	assert.equal(peak, 2);
	assert.equal(messages[0].albumMessage.expectedVideoCount, 3);
	for (const [i, content] of contents.entries()) {
		const { videoMessage: video, messageContextInfo: ctx } = messages[i + 1];
		assert.equal(ctx.messageAssociation.messageIndex, i);
		assert.deepEqual(
			Buffer.from(video.fileSha256),
			createHash("sha256").update(content.video).digest(),
		);
		assert.equal(video.caption || "", i === 0 ? "caption" : "");
	}
});

test("an album failure waits for the other upload and never relays a partial album", {
	timeout: 10000,
}, async (t) => {
	let calls = 0,
		finished = false;
	const { messages, contents, send } = fixture(t, async () => {
		if (++calls === 1) throw new Error("upload failed");
		await delay(100);
		finished = true;
		return uploaded;
	});
	const result = await send();
	assert.equal(calls, 2);
	assert.equal(finished, true);
	assert.match(result.error.message, /upload failed/);
	assert.equal(result.startedRelay, false);
	assert.deepEqual(messages, []);
	assert.ok(contents.every((content) => Buffer.isBuffer(content.video)));
});

test("albums reserve parent and child IDs before relay and never repeat an uncertain relay", async (t) => {
	const { send, client } = fixture(t, async () => uploaded);
	const reserved = [],
		relayed = [];
	client.relayMessage = async (_jid, _message, { messageId }) => {
		relayed.push(messageId);
		assert.deepEqual(relayed, reserved);
	};
	store.set.mock.mockImplementation(() => {
		throw new Error("write failed");
	});
	const result = await send((id) => reserved.push(id));
	assert.equal(result.sentChildren, 3);
	assert.equal(new Set(reserved).size, 4);
	client.relayMessage = async () => {
		throw Object.assign(new Error("timeout"), { statusCode: 408 });
	};
	const failure = await send();
	assert.equal(failure.startedRelay, true);
	assert.equal(failure.sentChildren, 0);
});
