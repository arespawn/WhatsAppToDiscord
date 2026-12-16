import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

import { getImageSharp } from "../src/imageLibs.js";
import { checkPackagedMedia } from "../src/internal/packagedMediaCheck.js";
import { createStickerSendContentNormalizer } from "../src/internal/stickerSendNormalization.js";

test("a zero-scale Lottie layer leaves the visible animation intact", async () => {
	await checkPackagedMedia();
});

test("Lottie Discord stickers can be converted to animated WhatsApp stickers", async (t) => {
	const sharp = await getImageSharp();
	if (!sharp) {
		t.skip("sharp is not available");
		return;
	}

	const normalizeStickerSendContentForWhatsApp =
		createStickerSendContentNormalizer({
			getLogger: () => ({ warn() {}, debug() {} }),
			normalizeBridgeMessageId: (value) => value,
			getImageSharp,
		});

	const animationData = {
		v: "5.7.4",
		fr: 10,
		ip: 0,
		op: 10,
		w: 32,
		h: 32,
		nm: "wa2dc-test-sticker",
		ddd: 0,
		assets: [],
		layers: [
			{
				ddd: 0,
				ind: 1,
				ty: 4,
				nm: "shape",
				sr: 1,
				ks: {
					o: { a: 0, k: 100 },
					r: { a: 0, k: 0 },
					p: {
						a: 1,
						k: [
							{
								t: 0,
								s: [8, 16, 0],
								e: [24, 16, 0],
								i: { x: [0.667, 0.667, 0.667], y: [1, 1, 1] },
								o: { x: [0.333, 0.333, 0.333], y: [0, 0, 0] },
							},
							{ t: 10, s: [24, 16, 0] },
						],
					},
					a: { a: 0, k: [0, 0, 0] },
					s: { a: 0, k: [100, 100, 100] },
				},
				shapes: [
					{
						ty: "gr",
						it: [
							{
								ty: "rc",
								p: { a: 0, k: [0, 0] },
								s: { a: 0, k: [12, 12] },
								r: { a: 0, k: 4 },
								nm: "rect",
							},
							{
								ty: "fl",
								c: { a: 0, k: [1, 0.25, 0, 1] },
								o: { a: 0, k: 100 },
								r: 1,
								nm: "fill",
							},
							{
								ty: "tr",
								p: { a: 0, k: [0, 0] },
								a: { a: 0, k: [0, 0] },
								s: { a: 0, k: [100, 100] },
								r: { a: 0, k: 0 },
								o: { a: 0, k: 100 },
								sk: { a: 0, k: 0 },
								sa: { a: 0, k: 0 },
								nm: "transform",
							},
						],
						nm: "group",
					},
				],
				ao: 0,
				ip: 0,
				op: 10,
				st: 0,
				bm: 0,
			},
		],
	};
	const lottieBuffer = Buffer.from(JSON.stringify(animationData), "utf8");
	const normalized = await normalizeStickerSendContentForWhatsApp({
		attachment: {
			isSticker: true,
			discordStickerFormat: 3,
			contentType: "application/json; charset=utf-8",
			url: `data:application/json;base64,${lottieBuffer.toString("base64")}`,
			name: "moving-square.json",
		},
		jid: "120363123456789@s.whatsapp.net",
		discordMessageId: "dc-lottie-sticker",
	});

	assert.ok(normalized);
	assert.ok(Buffer.isBuffer(normalized.sticker));
	assert.equal(normalized.mimetype, "image/webp");
	assert.equal(normalized.isAnimated, true);
	assert.equal(normalized.width, 512);
	assert.equal(normalized.height, 512);

	const metadata = await sharp(normalized.sticker, {
		animated: true,
	}).metadata();
	assert.ok((Number(metadata.pages) || 1) > 1);
	assert.equal(metadata.width, 512);
	assert.equal(metadata.pageHeight, 512);
	assert.equal(metadata.pages, 10);
	assert.deepEqual(metadata.delay, new Array(10).fill(100));
	const first = await sharp(normalized.sticker, { page: 0, pages: 1 })
		.ensureAlpha()
		.raw()
		.toBuffer();
	const last = await sharp(normalized.sticker, { page: 9, pages: 1 })
		.ensureAlpha()
		.raw()
		.toBuffer();
	const alpha = (pixels, x, y) => pixels[(y * 512 + x) * 4 + 3];
	assert.ok(alpha(first, 128, 256) > 128);
	assert.equal(alpha(first, 384, 256), 0);
	assert.equal(alpha(last, 128, 256), 0);
	assert.ok(alpha(last, 384, 256) > 128);
});

test("Lottie renderer setup failure closes its window and keeps the existing fallback", async (t) => {
	const require = createRequire(import.meta.url);
	const { JSDOM } = require("jsdom");
	const canvas = require("canvas");
	const windowGetter = Object.getOwnPropertyDescriptor(
		JSDOM.prototype,
		"window",
	).get;
	const closes = [];
	t.mock.getter(JSDOM.prototype, "window", function () {
		const window = windowGetter.call(this);
		closes.push(t.mock.method(window, "close"));
		return window;
	});
	t.mock.method(canvas, "createCanvas", () => {
		throw new Error("synthetic renderer setup failure");
	});
	const normalize = createStickerSendContentNormalizer({ getImageSharp });
	const result = await normalize({
		attachment: {
			isSticker: true,
			discordStickerFormat: 3,
			contentType: "application/json",
			url: `data:application/json;base64,${Buffer.from(JSON.stringify({ w: 32, h: 32, fr: 10, ip: 0, op: 10, layers: [], assets: [] })).toString("base64")}`,
		},
	});
	assert.equal(result, null);
	assert.equal(closes.length, 1);
	assert.equal(closes[0].mock.callCount(), 1);
});

const movingSticker = (frames, fps) => {
	const data = {
		v: "5.7.4",
		w: 512,
		h: 512,
		fr: fps,
		ip: 0,
		op: frames,
		assets: [],
		layers: [
			{
				ty: 1,
				ind: 1,
				sw: 20,
				sh: 20,
				sc: "#ff0000",
				sr: 1,
				ip: 0,
				op: frames,
				st: 0,
				ks: {
					o: { a: 0, k: 100 },
					r: { a: 0, k: 0 },
					a: { a: 0, k: [0, 0, 0] },
					s: { a: 0, k: [100, 100, 100] },
					p: {
						a: 1,
						k: [
							{
								t: 0,
								s: [0, 240, 0],
								e: [490, 240, 0],
								i: { x: [0.667, 0.667, 0.667], y: [0.667, 0.667, 0.667] },
								o: { x: [0.333, 0.333, 0.333], y: [0.333, 0.333, 0.333] },
							},
							{ t: frames, s: [490, 240, 0] },
						],
					},
				},
			},
		],
	};
	return {
		attachment: {
			isSticker: true,
			discordStickerFormat: 3,
			contentType: "application/json",
			url: `data:application/json;base64,${Buffer.from(JSON.stringify(data)).toString("base64")}`,
		},
	};
};

test("a 60 fps sticker keeps all 150 frames and exact timing while concurrent repeats share a render", async (t) => {
	const sharp = await getImageSharp();
	const load = t.mock.fn(async () => sharp);
	const normalize = createStickerSendContentNormalizer({ getImageSharp: load });
	const input = movingSticker(150, 60);
	const [a, b] = await Promise.all([normalize(input), normalize(input)]);
	assert.equal(load.mock.callCount(), 1);
	assert.ok(a?.isAnimated);
	assert.deepEqual(a.sticker, b.sticker);
	a.caption = "only the first send";
	assert.equal(b.caption, undefined);
	assert.equal((await normalize(input)).caption, undefined);
	assert.ok(a.sticker.length <= 500 * 1024);
	const meta = await sharp(a.sticker, { animated: true }).metadata();
	assert.equal(meta.pages, 150);
	assert.equal(meta.width, 512);
	assert.equal(meta.pageHeight, 512);
	assert.equal(meta.loop, 0);
	assert.ok(meta.delay.every((ms) => ms === 16 || ms === 17));
	assert.equal(
		meta.delay.reduce((a, b) => a + b, 0),
		2500,
	);
	for (const [page, x] of [
		[0, 40],
		[149, 464],
	]) {
		const pixels = await sharp(a.sticker, { page, pages: 1 })
			.ensureAlpha()
			.raw()
			.toBuffer();
		assert.ok(pixels[(246 * 512 + x) * 4 + 3] > 128);
	}
});

test("oversized animation retries keep both endpoints and duration, and a failure never poisons the queue", async () => {
	const attempts = [];
	const normalize = createStickerSendContentNormalizer({
		getImageSharp: async () => (frames) => ({
			webp({ delay }) {
				attempts.push({ frames, delay });
				if (attempts.length === 1) throw new Error("test encode failure");
				return {
					toBuffer: async () =>
						Buffer.alloc(attempts.length === 2 ? 700000 : 42),
				};
			},
		}),
	});
	const input = movingSticker(10, 10);
	assert.equal(await normalize(input), null);
	assert.equal((await normalize(input)).sticker.length, 42);
	assert.equal(attempts.length, 3);
	const [, first, retry] = attempts;
	assert.ok(retry.frames.length < first.frames.length);
	assert.deepEqual(retry.frames[0], first.frames[0]);
	assert.deepEqual(retry.frames.at(-1), first.frames.at(-1));
	assert.equal(
		retry.delay.reduce((a, b) => a + b, 0),
		1000,
	);
});
