import { createHash } from "node:crypto";
import fs from "node:fs";
import { runtimeRequire } from "../runtimeModules.js";
import { loadAttachmentBuffer } from "./attachmentBuffer.js";

const DISCORD_STICKER_FETCH_MAX_BYTES = 8 * 1024 * 1024;
const DISCORD_STICKER_TARGET_SIZE = 512;
const DISCORD_STICKER_TARGET_FPS = 60;
const DISCORD_STICKER_MAX_FRAMES = 180;
const ANIMATED_STICKER_MAX_BYTES = 500 * 1024;
const MAX_RECENT_ANIMATIONS = 6;
const DISCORD_STICKER_WEBP_QUALITY = 72;
const DISCORD_STICKER_WEBP_EFFORT = 4;
const DISCORD_STICKER_LOTTIE_FORMAT = 3;

let stickerDependencyPromise = null;
let lottieBootstrapPromise = null;

const normalizeMimeType = (value = "") => {
	if (typeof value !== "string") return "";
	return value.split(";")[0].trim().toLowerCase();
};

const loadStickerDependencies = async () => {
	if (!stickerDependencyPromise) {
		stickerDependencyPromise = (async () => {
			try {
				const load = runtimeRequire();
				const jsdomMod = load("jsdom");
				const canvasMod = load("canvas");
				const JSDOM = jsdomMod?.JSDOM || null;
				const lottiePlayerPath = load.resolve(
					"lottie-web/build/player/lottie.js",
				);
				if (
					!JSDOM ||
					typeof canvasMod?.createCanvas !== "function" ||
					typeof canvasMod?.loadImage !== "function" ||
					!lottiePlayerPath
				) {
					return null;
				}
				return {
					JSDOM,
					canvasMod,
					lottiePlayerPath,
				};
			} catch {
				return null;
			}
		})();
	}
	return stickerDependencyPromise;
};

const loadLottieBootstrap = (lottiePlayerPath) => {
	if (!lottieBootstrapPromise) {
		lottieBootstrapPromise = fs.promises
			.readFile(lottiePlayerPath, "utf8")
			.then((playerSource) => {
				const patchedSource = playerSource.replace(
					"function ImagePreloaderFactory() {",
					`function createImgData(assetData) {
  var path = getAssetsPath(assetData, this.assetsPath, this.path);
  var ob = { assetData };
  loadImage(path).then(image => {
    ob.img = image;
    this._imageLoaded();
  });
  return ob;
}; function ImagePreloaderFactory() {`,
				);
				return new Function(
					"window",
					"document",
					"navigator",
					"Canvas",
					"loadImage",
					`const exports = undefined;
const module = undefined;
const self = window;
const global = window;
const globalThis = window;
const Image = Canvas.Image;
const setTimeout = window.setTimeout.bind(window);
const clearTimeout = window.clearTimeout.bind(window);
const setInterval = window.setInterval.bind(window);
const clearInterval = window.clearInterval.bind(window);
${patchedSource}
return window.lottie;`,
				);
			});
	}
	return lottieBootstrapPromise;
};

function stickerContext(canvas) {
	const context = canvas.getContext("2d");
	const setTransform = context.setTransform.bind(context);
	// A zero-scale layer is invisible. Passing its singular matrix to Cairo
	// breaks the context for every subsequent layer and frame. Keep the
	// transform invertible with a scale far below one pixel instead.
	context.setTransform = (...args) => {
		// Flat edges compress efficiently for vector animation.
		context.antialias = "none";
		const [a, b, c, d, x, y] = args;
		if (args.length === 6 && a * d === b * c)
			return setTransform(1e-8, 0, 0, 1e-8, x, y);
		return setTransform(...args);
	};
	return context;
}

const buildLottieAnimationRenderer = async (animationData, size) => {
	const deps = await loadStickerDependencies();
	if (!deps) {
		return null;
	}
	const { JSDOM, canvasMod, lottiePlayerPath } = deps;
	const bootstrapLottie = await loadLottieBootstrap(lottiePlayerPath);

	const { Canvas, createCanvas, loadImage } = canvasMod;
	const { window } = new JSDOM("<!doctype html><body></body>", {
		pretendToBeVisual: true,
	});
	try {
		const { document } = window;
		const originalCreateElement = document.createElement.bind(document);
		document.createElement = (localName) =>
			localName === "canvas" ? new Canvas() : originalCreateElement(localName);

		bootstrapLottie(window, document, window.navigator, Canvas, loadImage);
		if (typeof window?.lottie?.loadAnimation !== "function") {
			throw new Error("lottie_player_unavailable");
		}
		const canvas = createCanvas(size, size);
		const animation = window.lottie.loadAnimation({
			animationData,
			renderer: "canvas",
			autoplay: false,
			rendererSettings: {
				context: stickerContext(canvas),
				clearCanvas: true,
			},
		});
		return {
			window,
			canvas,
			animation,
			loadImage,
		};
	} catch (error) {
		window.close();
		throw error;
	}
};

// Sample the whole timeline, including the final pose. Rounding frame boundaries
// instead of individual delays keeps e.g. 150 frames at 60 fps exactly 2500 ms.
function stickerTimeline(data) {
	const frames = Math.max(
		1,
		Math.round(Number(data.op) - Number(data.ip ?? 0)) || 1,
	);
	const fps = Math.max(1, Number(data.fr) || 1);
	const duration = Math.min(
		10000,
		Math.max(8, Math.round((frames * 1000) / fps)),
	);
	const count = Math.min(
		frames,
		DISCORD_STICKER_MAX_FRAMES,
		Math.max(1, Math.round((duration * DISCORD_STICKER_TARGET_FPS) / 1000)),
	);
	return { frames, count, duration };
}

const renderLottieStickerFrameBuffers = async (animationData) => {
	const { frames, count, duration } = stickerTimeline(animationData);
	// Leave room for a transparent border on dense clips to keep more frames
	// under the WebP limit. Render the vectors directly at their final size.
	const inset = count > 90 ? 32 : 0;
	const renderer = await buildLottieAnimationRenderer(
		animationData,
		DISCORD_STICKER_TARGET_SIZE - 2 * inset,
	);
	if (!renderer) return null;
	const { animation, canvas, window } = renderer;
	try {
		const frameBuffers = [];
		const delays = [];
		let previous = 0;
		for (let i = 0; i < count; i++) {
			const source =
				count === 1 ? 0 : Math.round((i * (frames - 1)) / (count - 1));
			animation.goToAndStop(source, true);
			await new Promise((resolve) => setImmediate(resolve));
			const png = canvas.toBuffer("image/png", {
				compressionLevel: 1,
				filters: canvas.PNG_FILTER_NONE,
			});
			const end = Math.round(((i + 1) * duration) / count);
			if (frameBuffers.at(-1)?.equals(png)) {
				delays[delays.length - 1] += end - previous;
			} else {
				frameBuffers.push(png);
				delays.push(end - previous);
			}
			previous = end;
		}
		if (frameBuffers.length === 1) {
			const pixels = canvas
				.getContext("2d")
				.getImageData(0, 0, canvas.width, canvas.height).data;
			if (!pixels.some((v, i) => i % 4 === 3 && v > 0))
				throw new Error("empty_sticker_render");
		}
		return { frameBuffers, delays, inset };
	} finally {
		try {
			animation.destroy?.();
		} catch {}
		try {
			window.close?.();
		} catch {}
	}
};

const encodePngSequenceToAnimatedSticker = async ({
	frameBuffers,
	delays,
	inset,
	getImageSharp,
}) => {
	const sharp = await getImageSharp();
	if (!sharp) return null;
	// Retry oversized animations with fewer samples across the whole loop.
	// Accumulate skipped delays so the loop still takes the same time.
	let count = frameBuffers.length;
	for (let attempt = 0; attempt < 3; attempt++) {
		const selected = [];
		const delay = [];
		for (let i = 0; i < frameBuffers.length; i++) {
			const slot = Math.round(
				(i * (count - 1)) / Math.max(1, frameBuffers.length - 1),
			);
			if (!selected[slot] || i === frameBuffers.length - 1)
				selected[slot] = frameBuffers[i];
			delay[slot] = (delay[slot] ?? 0) + delays[i];
		}
		const image = sharp(selected, { animated: true, join: { animated: true } });
		if (inset)
			image.extend({
				top: inset,
				bottom: inset,
				left: inset,
				right: inset,
				background: { r: 0, g: 0, b: 0, alpha: 0 },
			});
		const sticker = await image
			.webp({
				lossless: true,
				effort: 2,
				loop: 0,
				delay,
			})
			.toBuffer();
		if (sticker.length <= ANIMATED_STICKER_MAX_BYTES) return sticker;
		if (count <= 2) break;
		count = Math.max(
			2,
			Math.floor(((count * ANIMATED_STICKER_MAX_BYTES) / sticker.length) * 0.9),
		);
	}
	return null;
};

const convertRasterStickerBufferToWebp = async ({
	sourceBuffer,
	getImageSharp,
} = {}) => {
	if (!sourceBuffer?.length || typeof getImageSharp !== "function") {
		return null;
	}
	const sharp = await getImageSharp();
	if (!sharp) {
		return null;
	}
	const sourceImage = sharp(sourceBuffer, { animated: true });
	const metadata = await sourceImage.metadata();
	const frameCount = Number(metadata?.pages) || 1;
	const webpBuffer = await sourceImage
		.resize({
			width: DISCORD_STICKER_TARGET_SIZE,
			height: DISCORD_STICKER_TARGET_SIZE,
			fit: "contain",
			background: { r: 0, g: 0, b: 0, alpha: 0 },
		})
		.webp({
			quality: DISCORD_STICKER_WEBP_QUALITY,
			effort: DISCORD_STICKER_WEBP_EFFORT,
			loop: 0,
		})
		.toBuffer();
	return {
		webpBuffer,
		isAnimated: frameCount > 1,
	};
};

const isLottieStickerAttachment = (attachment = {}, mimetype = "") =>
	Number(attachment?.discordStickerFormat) === DISCORD_STICKER_LOTTIE_FORMAT ||
	mimetype === "application/json";

export const createStickerSendContentNormalizer = ({
	getLogger = null,
	normalizeBridgeMessageId = (value) => value,
	getImageSharp = async () => null,
	fetchBuffer = null,
} = {}) => {
	let lottieDependencyMissingLogged = false;
	let renderTail = Promise.resolve();
	const recent = new Map();
	const convertLottie = async (sourceBuffer, logger) => {
		const animationData = JSON.parse(sourceBuffer.toString("utf8"));
		const renderedFrames = await renderLottieStickerFrameBuffers(animationData);
		if (!renderedFrames?.frameBuffers?.length) {
			if (!lottieDependencyMissingLogged) {
				lottieDependencyMissingLogged = true;
				logger?.warn?.(
					"Discord Lottie sticker support is unavailable because the runtime renderer dependencies could not be loaded",
				);
			}
			return null;
		}
		const animatedStickerBuffer = await encodePngSequenceToAnimatedSticker({
			...renderedFrames,
			getImageSharp,
		});
		if (!animatedStickerBuffer?.length) {
			return null;
		}
		return {
			sticker: animatedStickerBuffer,
			mimetype: "image/webp",
			isAnimated: renderedFrames.frameBuffers.length > 1,
			width: DISCORD_STICKER_TARGET_SIZE,
			height: DISCORD_STICKER_TARGET_SIZE,
		};
	};

	const loggerForCall = () =>
		typeof getLogger === "function" ? getLogger() : getLogger;
	return async ({ attachment, jid, discordMessageId } = {}) => {
		if (!attachment?.isSticker) {
			return null;
		}
		const logger = loggerForCall();
		const normalizedMime = normalizeMimeType(attachment?.contentType);
		let sourceBuffer = null;
		try {
			sourceBuffer = await loadAttachmentBuffer(attachment, {
				maxBytes: DISCORD_STICKER_FETCH_MAX_BYTES,
				accept: "image/*,application/json;q=0.9,*/*;q=0.8",
				fetchBuffer,
			});
		} catch (err) {
			logger?.debug?.(
				{
					err,
					jid,
					discordMessageId: normalizeBridgeMessageId(discordMessageId),
					attachmentName: attachment?.name || null,
					mimetype: normalizedMime || null,
				},
				"Failed to fetch Discord sticker attachment before WhatsApp send",
			);
			return null;
		}
		if (!sourceBuffer?.length) {
			return null;
		}

		try {
			if (isLottieStickerAttachment(attachment, normalizedMime)) {
				// Bound simultaneous canvas and WebP allocations. Look up completed
				// results inside the queue so concurrent repeats only render once.
				const key = createHash("sha256").update(sourceBuffer).digest("hex");
				const job = renderTail.then(async () => {
					if (recent.has(key)) return recent.get(key);
					const result = await convertLottie(sourceBuffer, logger);
					if (result) {
						recent.set(key, result);
						if (recent.size > MAX_RECENT_ANIMATIONS)
							recent.delete(recent.keys().next().value);
					}
					return result;
				});
				renderTail = job.then(
					() => {},
					() => {},
				);
				// Outbound handling may add a caption or mentions to this send.
				const result = await job;
				return result ? { ...result } : null;
			}

			const normalizedSticker = await convertRasterStickerBufferToWebp({
				sourceBuffer,
				getImageSharp,
			});
			if (!normalizedSticker?.webpBuffer?.length) {
				return null;
			}
			return {
				sticker: normalizedSticker.webpBuffer,
				mimetype: "image/webp",
				isAnimated: Boolean(normalizedSticker.isAnimated),
				width: DISCORD_STICKER_TARGET_SIZE,
				height: DISCORD_STICKER_TARGET_SIZE,
			};
		} catch (err) {
			logger?.debug?.(
				{
					err,
					jid,
					discordMessageId: normalizeBridgeMessageId(discordMessageId),
					attachmentName: attachment?.name || null,
					mimetype: normalizedMime || null,
				},
				"Failed to convert Discord sticker to WhatsApp sticker payload",
			);
			return null;
		}
	};
};
