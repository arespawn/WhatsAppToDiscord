import { getImageSharp } from "../imageLibs.js";
import {
	isNewsletterJid,
	normalizeBridgeMessageId,
} from "../newsletterBridge.js";
import state from "../state.js";
import utils from "../utils.js";
import { toIntegerOrNull } from "./values.js";

const NEWSLETTER_IMAGE_NORMALIZATION_MAX_BYTES = 25 * 1024 * 1024;
const NEWSLETTER_IMAGE_JPEG_MIME_TYPES = new Set(["image/jpeg", "image/jpg"]);
const WHATSAPP_MEDIA_ALBUM_MAX_ITEMS = 10;
const WHATSAPP_OUTBOUND_JPEG_THUMB_WIDTH = 192;
const WHATSAPP_OUTBOUND_JPEG_THUMB_QUALITY = 50;
const WHATSAPP_SAFE_IMAGE_MIME_TYPES = new Set([
	"image/jpeg",
	"image/jpg",
	"image/png",
]);
const WHATSAPP_PRESERVE_SOURCE_IMAGE_MIME_TYPES = new Set(["image/gif"]);
const WHATSAPP_PREFER_PNG_NORMALIZATION_MIME_TYPES = new Set([
	"image/png",
	"image/webp",
	"image/avif",
	"image/heic",
	"image/heif",
	"image/bmp",
	"image/tiff",
]);
const DISCORD_ATTACHMENT_MIME_BY_EXTENSION = {
	gif: "image/gif",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	jpe: "image/jpeg",
	png: "image/png",
	webp: "image/webp",
	bmp: "image/bmp",
	tif: "image/tiff",
	tiff: "image/tiff",
	mp4: "video/mp4",
	webm: "video/webm",
	mov: "video/quicktime",
	mp3: "audio/mpeg",
	wav: "audio/wav",
	ogg: "audio/ogg",
	oga: "audio/ogg",
	opus: "audio/opus",
	m4a: "audio/mp4",
	flac: "audio/flac",
	aac: "audio/aac",
	pdf: "application/pdf",
	txt: "text/plain; charset=utf-8",
	log: "text/plain; charset=utf-8",
	json: "application/json; charset=utf-8",
	csv: "text/csv; charset=utf-8",
	zip: "application/zip",
	"7z": "application/x-7z-compressed",
	gz: "application/gzip",
	tar: "application/x-tar",
};
const guessAttachmentExtension = (value = "") => {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed) return null;
	const noFragment = trimmed.split("#")[0];
	const noQuery = noFragment.split("?")[0];
	const base = noQuery.split("/").filter(Boolean).pop() || noQuery;
	const match = base.match(/\.([a-z0-9]{1,16})$/i);
	return match ? match[1].toLowerCase() : null;
};
const inferAttachmentMimeType = (attachment = {}) => {
	const rawContentType = attachment?.contentType || attachment?.content_type;
	if (typeof rawContentType === "string") {
		const normalized = rawContentType.split(";")[0].trim().toLowerCase();
		if (
			normalized.includes("/") &&
			normalized !== "application/octet-stream" &&
			normalized !== "binary/octet-stream"
		) {
			return normalized;
		}
	}
	const extension =
		guessAttachmentExtension(attachment?.name) ||
		guessAttachmentExtension(attachment?.url);
	if (extension && DISCORD_ATTACHMENT_MIME_BY_EXTENSION[extension]) {
		return DISCORD_ATTACHMENT_MIME_BY_EXTENSION[extension];
	}
	return "application/octet-stream";
};
const normalizeAttachmentForWhatsAppSend = (attachment = {}) => {
	const normalized = { ...attachment };
	const normalizedName =
		typeof attachment?.name === "string" && attachment.name.trim()
			? attachment.name.trim()
			: "";
	const extensionFromName = guessAttachmentExtension(normalizedName);
	const extensionFromUrl = guessAttachmentExtension(attachment?.url);
	const mimetype = inferAttachmentMimeType(attachment);
	const extFromMime = mimetype.includes("/")
		? mimetype.split("/")[1]?.split("+")?.[0]
		: null;
	const extension =
		extensionFromName || extensionFromUrl || extFromMime || "bin";
	normalized.name = normalizedName || `attachment.${extension}`;
	normalized.contentType = mimetype;
	return normalized;
};

const isNewsletterSupportedMediaAttachment = (attachment = {}) => {
	const normalized = normalizeAttachmentForWhatsAppSend(attachment);
	if (normalized?.isSticker) {
		return false;
	}
	const mimetype = normalizeMimeType(normalized.contentType);
	const majorType = mimetype.split("/")[0];
	return majorType === "image" || majorType === "video";
};

const normalizeMimeType = (value = "") => {
	if (typeof value !== "string") return "";
	return value.split(";")[0].trim().toLowerCase();
};

const isNewsletterImageContent = (content = {}) => {
	if (!content?.image) return false;
	const mimetype = normalizeMimeType(content?.mimetype);
	if (!mimetype) return true;
	return mimetype.startsWith("image/");
};

const loadImageBufferForNormalization = async (source = null) => {
	if (Buffer.isBuffer(source)) {
		return source;
	}
	if (source instanceof Uint8Array) {
		return Buffer.from(source);
	}
	const sourceUrl = typeof source?.url === "string" ? source.url.trim() : "";
	if (sourceUrl.startsWith("data:")) {
		const commaIndex = sourceUrl.indexOf(",");
		if (commaIndex < 0) {
			return null;
		}
		const meta = sourceUrl.slice(0, commaIndex);
		const payload = sourceUrl.slice(commaIndex + 1);
		if (!payload) {
			return null;
		}
		const isBase64 = /;base64$/i.test(meta);
		const decoded = isBase64
			? Buffer.from(payload, "base64")
			: Buffer.from(decodeURIComponent(payload), "utf8");
		if (decoded.length > NEWSLETTER_IMAGE_NORMALIZATION_MAX_BYTES) {
			throw new Error(`buffer_length_exceeded:${decoded.length}`);
		}
		return decoded;
	}
	if (!/^https?:\/\//i.test(sourceUrl)) {
		return null;
	}
	const result = await utils.requests.fetchPublicBuffer(sourceUrl, {
		maxBytes: NEWSLETTER_IMAGE_NORMALIZATION_MAX_BYTES,
		accept: "image/*,*/*;q=0.8",
	});
	return result?.buffer || null;
};

const buildDocumentFallbackContent = ({
	attachment,
	content,
	sourceMime = "",
	documentSource = null,
} = {}) => {
	const fallbackSource = documentSource || content?.image || content?.document;
	if (!fallbackSource) {
		return content;
	}
	return {
		document: fallbackSource,
		mimetype:
			sourceMime ||
			normalizeMimeType(content?.mimetype) ||
			"application/octet-stream",
		fileName:
			attachment?.name ||
			(typeof content?.fileName === "string" && content.fileName.trim()
				? content.fileName.trim()
				: "attachment"),
	};
};

const chooseNormalizedStaticImageMimeType = ({
	sourceMime = "",
	hasAlpha = false,
} = {}) =>
	hasAlpha || WHATSAPP_PREFER_PNG_NORMALIZATION_MIME_TYPES.has(sourceMime)
		? "image/png"
		: "image/jpeg";

const buildNormalizedImageContent = ({
	content,
	outboundBuffer,
	outboundMime,
	width = null,
	height = null,
} = {}) => {
	const normalizedContent = {
		...content,
		image: outboundBuffer,
		mimetype: outboundMime,
	};
	if (width) {
		normalizedContent.width = width;
	} else {
		delete normalizedContent.width;
	}
	if (height) {
		normalizedContent.height = height;
	} else {
		delete normalizedContent.height;
	}
	return normalizedContent;
};

const normalizeImageBufferWithSharp = async ({
	sourceBuffer,
	sourceMime,
} = {}) => {
	const sharp = await getImageSharp();
	if (!sharp) {
		return null;
	}
	const image = sharp(sourceBuffer, { animated: true });
	const metadata = await image.metadata();
	const width = toIntegerOrNull(metadata?.width);
	const height = toIntegerOrNull(metadata?.height);
	const frameCount = toIntegerOrNull(metadata?.pages) || 1;
	if (frameCount > 1) {
		return {
			decoder: "sharp",
			animated: true,
			width,
			height,
		};
	}
	const outboundMime = chooseNormalizedStaticImageMimeType({
		sourceMime,
		hasAlpha: metadata?.hasAlpha === true,
	});
	const outboundBuffer =
		outboundMime === "image/jpeg"
			? await image.rotate().jpeg({ quality: 82 }).toBuffer()
			: await image.rotate().png().toBuffer();
	return {
		decoder: "sharp",
		animated: false,
		outboundBuffer,
		outboundMime,
		width,
		height,
	};
};

const readImageDimensionsWithSharp = async ({ sourceBuffer } = {}) => {
	const sharp = await getImageSharp();
	if (!sharp) {
		return null;
	}
	const metadata = await sharp(sourceBuffer, { animated: true }).metadata();
	return {
		decoder: "sharp",
		width: toIntegerOrNull(metadata?.width),
		height: toIntegerOrNull(metadata?.height),
	};
};

const buildJpegThumbnailWithSharp = async ({ sourceBuffer } = {}) => {
	const sharp = await getImageSharp();
	if (!sharp) {
		return null;
	}
	const image = sharp(sourceBuffer, { animated: true });
	const metadata = await image.metadata();
	return {
		decoder: "sharp",
		jpegThumbnail: await image
			.resize({
				width: WHATSAPP_OUTBOUND_JPEG_THUMB_WIDTH,
				fit: "inside",
				withoutEnlargement: true,
			})
			.jpeg({ quality: WHATSAPP_OUTBOUND_JPEG_THUMB_QUALITY })
			.toBuffer(),
		width: toIntegerOrNull(metadata?.width),
		height: toIntegerOrNull(metadata?.height),
	};
};

const ensureImageThumbForWhatsAppSend = async ({
	content,
	jid,
	discordMessageId,
} = {}) => {
	if (isNewsletterJid(jid) || !content?.image || content?.jpegThumbnail) {
		return content;
	}
	const normalizedSourceMime = normalizeMimeType(content?.mimetype);
	if (normalizedSourceMime && !normalizedSourceMime.startsWith("image/")) {
		return content;
	}
	try {
		const sourceBuffer = await loadImageBufferForNormalization(content?.image);
		if (!sourceBuffer?.length) {
			return content;
		}
		try {
			const thumbnailResult = await buildJpegThumbnailWithSharp({
				sourceBuffer,
			});
			if (!thumbnailResult?.jpegThumbnail?.length) {
				return content;
			}
			return {
				...content,
				jpegThumbnail: thumbnailResult.jpegThumbnail,
				width: content.width || thumbnailResult.width || undefined,
				height: content.height || thumbnailResult.height || undefined,
			};
		} catch (err) {
			state.logger?.debug?.(
				{
					err,
					jid,
					discordMessageId: normalizeBridgeMessageId(discordMessageId),
					sourceMime: normalizedSourceMime || null,
				},
				"Failed to generate outbound WhatsApp image thumbnail",
			);
		}
	} catch (err) {
		state.logger?.debug?.(
			{
				err,
				jid,
				discordMessageId: normalizeBridgeMessageId(discordMessageId),
				sourceMime: normalizedSourceMime || null,
			},
			"Failed to load outbound Discord image while preparing WhatsApp thumbnail",
		);
	}
	return content;
};

const normalizeNewsletterImageSendContent = async ({
	content,
	jid,
	discordMessageId,
} = {}) => {
	if (!isNewsletterJid(jid) || !isNewsletterImageContent(content)) {
		return content;
	}
	const normalizedSourceMime = normalizeMimeType(content?.mimetype);
	const shouldForceJpeg =
		!NEWSLETTER_IMAGE_JPEG_MIME_TYPES.has(normalizedSourceMime);
	try {
		const sourceBuffer = await loadImageBufferForNormalization(content?.image);
		if (!sourceBuffer?.length) {
			return content;
		}
		let outboundBuffer = sourceBuffer;
		let outboundMime =
			normalizedSourceMime || content?.mimetype || "image/jpeg";
		let width = null;
		let height = null;
		let lastNormalizationError = null;

		if (shouldForceJpeg) {
			try {
				const normalizedResult = await normalizeImageBufferWithSharp({
					sourceBuffer,
					sourceMime: "image/jpeg",
				});
				if (normalizedResult?.outboundBuffer?.length) {
					outboundBuffer = normalizedResult.outboundBuffer;
					outboundMime = normalizedResult.outboundMime || "image/jpeg";
					width = normalizedResult.width;
					height = normalizedResult.height;
				}
			} catch (err) {
				lastNormalizationError = err;
			}
			if (outboundMime !== "image/jpeg" && lastNormalizationError) {
				state.logger?.debug?.(
					{
						err: lastNormalizationError,
						jid,
						discordMessageId: normalizeBridgeMessageId(discordMessageId),
						sourceMime: normalizedSourceMime || null,
					},
					"Failed to decode newsletter image for JPEG normalization; falling back to raw buffer send",
				);
				outboundMime = normalizedSourceMime || "image/jpeg";
			}
		}
		if (!width || !height) {
			try {
				const dimensions = await readImageDimensionsWithSharp({ sourceBuffer });
				if (dimensions) {
					width = dimensions.width;
					height = dimensions.height;
				}
			} catch {}
		}

		const normalizedContent = {
			...content,
			image: outboundBuffer,
			mimetype: outboundMime,
		};
		if (width) normalizedContent.width = width;
		if (height) normalizedContent.height = height;
		state.logger?.debug?.(
			{
				jid,
				discordMessageId: normalizeBridgeMessageId(discordMessageId),
				sourceMime: normalizedSourceMime || null,
				sourceBytes: sourceBuffer.length,
				outboundBytes: outboundBuffer.length,
				outboundMime,
				transformed: shouldForceJpeg && outboundMime === "image/jpeg",
				width,
				height,
			},
			"Prepared newsletter image attachment payload before send",
		);
		return normalizedContent;
	} catch (err) {
		state.logger?.debug?.(
			{
				err,
				jid,
				discordMessageId: normalizeBridgeMessageId(discordMessageId),
				sourceMime: normalizedSourceMime || null,
			},
			"Failed to normalize newsletter image attachment",
		);
		return content;
	}
};

const normalizeRegularImageSendContentForWhatsApp = async ({
	attachment,
	content,
	jid,
	discordMessageId,
} = {}) => {
	if (isNewsletterJid(jid) || !content?.image) {
		return content;
	}
	const normalizedSourceMime = normalizeMimeType(content?.mimetype);
	if (
		!normalizedSourceMime.startsWith("image/") ||
		WHATSAPP_SAFE_IMAGE_MIME_TYPES.has(normalizedSourceMime) ||
		WHATSAPP_PRESERVE_SOURCE_IMAGE_MIME_TYPES.has(normalizedSourceMime)
	) {
		return content;
	}
	const fallbackToDocument = (documentSource = null) =>
		buildDocumentFallbackContent({
			attachment,
			content,
			sourceMime: normalizedSourceMime,
			documentSource,
		});
	try {
		const sourceBuffer = await loadImageBufferForNormalization(content?.image);
		if (!sourceBuffer?.length) {
			state.logger?.debug?.(
				{
					jid,
					discordMessageId: normalizeBridgeMessageId(discordMessageId),
					sourceMime: normalizedSourceMime || null,
				},
				"Could not load unsupported Discord image for normalization; falling back to document send",
			);
			return fallbackToDocument();
		}

		try {
			const normalizedResult = await normalizeImageBufferWithSharp({
				sourceBuffer,
				sourceMime: normalizedSourceMime,
			});
			if (!normalizedResult) {
				return fallbackToDocument(sourceBuffer);
			}
			if (normalizedResult.animated) {
				state.logger?.debug?.(
					{
						jid,
						discordMessageId: normalizeBridgeMessageId(discordMessageId),
						sourceMime: normalizedSourceMime || null,
						sourceBytes: sourceBuffer.length,
						decoder: normalizedResult.decoder,
					},
					"Unsupported animated Discord image cannot be safely flattened; falling back to document send",
				);
				return fallbackToDocument(sourceBuffer);
			}
			if (!normalizedResult.outboundBuffer?.length) {
				return fallbackToDocument(sourceBuffer);
			}
			state.logger?.debug?.(
				{
					jid,
					discordMessageId: normalizeBridgeMessageId(discordMessageId),
					sourceMime: normalizedSourceMime || null,
					sourceBytes: sourceBuffer.length,
					outboundBytes: normalizedResult.outboundBuffer.length,
					outboundMime: normalizedResult.outboundMime,
					width: normalizedResult.width,
					height: normalizedResult.height,
					decoder: normalizedResult.decoder,
				},
				"Normalized Discord image attachment before WhatsApp send",
			);
			return buildNormalizedImageContent({
				content,
				outboundBuffer: normalizedResult.outboundBuffer,
				outboundMime: normalizedResult.outboundMime,
				width: normalizedResult.width,
				height: normalizedResult.height,
			});
		} catch (err) {
			state.logger?.debug?.(
				{
					err,
					jid,
					discordMessageId: normalizeBridgeMessageId(discordMessageId),
					sourceMime: normalizedSourceMime || null,
				},
				"Failed to decode unsupported Discord image with normalizer",
			);
		}

		state.logger?.debug?.(
			{
				jid,
				discordMessageId: normalizeBridgeMessageId(discordMessageId),
				sourceMime: normalizedSourceMime || null,
				sourceBytes: sourceBuffer.length,
			},
			"No supported decoder was available for unsupported Discord image; falling back to document send",
		);
		return fallbackToDocument(sourceBuffer);
	} catch (err) {
		state.logger?.debug?.(
			{
				err,
				jid,
				discordMessageId: normalizeBridgeMessageId(discordMessageId),
				sourceMime: normalizedSourceMime || null,
			},
			"Failed to pre-normalize Discord image attachment",
		);
		return fallbackToDocument();
	}
};

export {
	ensureImageThumbForWhatsAppSend,
	isNewsletterSupportedMediaAttachment,
	normalizeAttachmentForWhatsAppSend,
	normalizeNewsletterImageSendContent,
	normalizeRegularImageSendContentForWhatsApp,
	WHATSAPP_MEDIA_ALBUM_MAX_ITEMS,
};
