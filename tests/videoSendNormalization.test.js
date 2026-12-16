import assert from "node:assert/strict";
import test from "node:test";
import { normalizeQuickTimeVideo } from "../src/internal/videoSendNormalization.js";

const input = Buffer.from("....ftypqt  ....");
const content = {
	video: { url: "https://cdn.discordapp.com/test.mov" },
	mimetype: "video/quicktime",
};
const attachment = {
	url: content.video.url,
	name: "test.mov",
	size: input.length,
};
const fetchBuffer = async () => ({ buffer: input });

test("QuickTime clips are remuxed once and sent as AVC MP4", async () => {
	const output = Buffer.from("....ftypmp42....stsd............avc1....mdat");
	let calls = 0;
	const result = await normalizeQuickTimeVideo({
		content,
		attachment,
		fetchBuffer,
		remux: async (bytes) => {
			calls++;
			assert.equal(bytes, input);
			return output;
		},
	});
	assert.equal(calls, 1);
	assert.equal(result.video, output);
	assert.equal(result.mimetype, "video/mp4");
	assert.equal(content.mimetype, "video/quicktime");
});
test("missing converters, HEVC output and invalid files preserve the original document", async () => {
	for (const remux of [
		async () => {
			throw new Error("ENOENT");
		},
		async () => Buffer.from("....ftypavc1....stsd............hvc1....mdat"),
		async () => null,
		async () => input,
	]) {
		const result = await normalizeQuickTimeVideo({
			content,
			attachment,
			fetchBuffer,
			remux,
		});
		assert.deepEqual(result, {
			document: input,
			fileName: "test.mov",
			mimetype: "video/quicktime",
		});
	}
});
test("ordinary videos and GIF playback skip conversion, large movies use a document URL", async () => {
	let reads = 0;
	const fetchBuffer = async () => {
		reads++;
		return { buffer: input };
	};
	for (const other of [
		{ ...content, mimetype: "video/mp4" },
		{ ...content, gifPlayback: true },
	]) {
		assert.equal(
			await normalizeQuickTimeVideo({
				content: other,
				attachment,
				fetchBuffer,
			}),
			other,
		);
	}
	const big = await normalizeQuickTimeVideo({
		content,
		attachment: { ...attachment, size: 26 * 1024 * 1024 },
		fetchBuffer,
	});
	assert.equal(big.document, content.video);
	assert.equal(reads, 0);
});
