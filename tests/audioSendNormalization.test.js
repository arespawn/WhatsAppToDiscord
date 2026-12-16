import assert from "node:assert/strict";
import childProcess from "node:child_process";
import test from "node:test";
import { prepareWAMessageMedia } from "baileys";
import { builtin } from "../src/calls/greetingFiles.js";
import { createAudioSendContentNormalizer } from "../src/internal/audioSendNormalization.js";
import { monoOpusSamples } from "../src/internal/oggOpus.js";

test("audio normalizer leaves non-audio content unchanged", async () => {
	const normalizeAudioSendContentForWhatsApp =
		createAudioSendContentNormalizer();
	const content = {
		image: { url: "https://cdn.discordapp.com/attachments/test.png" },
		mimetype: "image/png",
	};
	const normalized = await normalizeAudioSendContentForWhatsApp({
		attachment: { url: "https://cdn.discordapp.com/attachments/test.png" },
		content,
	});
	assert.equal(normalized, content);
});

test("audio normalizer marks voice-like attachments and hydrates audio buffer", async () => {
	const normalizeAudioSendContentForWhatsApp = createAudioSendContentNormalizer(
		{
			getLogger: () => ({ warn() {}, debug() {} }),
			normalizeBridgeMessageId: (value) => value,
		},
	);
	const payload = Buffer.from("tiny-audio", "utf8");
	const normalized = await normalizeAudioSendContentForWhatsApp({
		attachment: {
			url: `data:audio/mpeg;base64,${payload.toString("base64")}`,
			name: "voice-note.m4a",
			contentType: "audio/mpeg",
			duration: 2.4,
		},
		content: {
			audio: { url: "https://cdn.discordapp.com/attachments/audio.m4a" },
			mimetype: "audio/mpeg",
		},
		jid: "123@s.whatsapp.net",
		discordMessageId: "dc-1",
	});
	assert.equal(normalized.ptt, true);
	assert.equal(normalized.seconds, 2);
	assert.equal("waveform" in normalized, false);
	assert.ok(Buffer.isBuffer(normalized.audio));
	assert.ok(normalized.audio.length > 0);
});

test("native Discord voice notes keep their bytes and declare Opus in the Baileys payload without FFmpeg", async (t) => {
	const spawn = t.mock.method(childProcess, "spawn", () => {
		throw new Error("unexpected conversion");
	});
	const audio = builtin("reply");
	const url = `data:audio/ogg;base64,${audio.toString("base64")}`;
	const normalize = createAudioSendContentNormalizer();
	const content = { audio: { url }, mimetype: "audio/ogg" };
	const attachment = {
		name: "voice-message.ogg",
		url,
		duration: 5.1,
		waveform: Buffer.from(Array.from({ length: 52 }, (_, i) => i)).toString(
			"base64",
		),
	};
	const result = await normalize({ attachment, content });
	assert.equal(spawn.mock.callCount(), 0);
	assert.deepEqual(result.audio, audio);
	const prepared = await prepareWAMessageMedia(result, {
		upload: async () => ({
			mediaUrl: "https://example.test/voice",
			directPath: "/voice",
		}),
	});
	const note = prepared.audioMessage;
	assert.equal(note.ptt, true);
	assert.equal(note.mimetype, "audio/ogg; codecs=opus");
	assert.equal(note.seconds, 5);
	assert.equal(note.waveform.length, 64);
	assert.equal(note.waveform[0], 0);
	assert.equal(note.waveform[63], 100);
	const missing = await normalize({
		attachment: { url, waveform: "not valid" },
		content,
	});
	assert.equal(missing.waveform, undefined);
	assert.ok(missing.seconds > 0);
});

test("incomplete streams, stereo and non-Opus Ogg cannot bypass conversion", () => {
	const audio = builtin("reply");
	assert.equal(monoOpusSamples(audio.subarray(0, -1)), null);
	assert.equal(monoOpusSamples(Buffer.concat([audio, audio])), null);
	const header = audio.indexOf("OpusHead");
	assert.ok(header > 0);
	const stereo = Buffer.from(audio);
	stereo[header + 9] = 2;
	assert.equal(monoOpusSamples(stereo), null);
	const other = Buffer.from(audio);
	other[header] = 0;
	assert.equal(monoOpusSamples(other), null);
});
