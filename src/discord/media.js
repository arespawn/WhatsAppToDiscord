import { StickerFormatType } from "discord.js";
import { sanitizeFileName } from "../internal/filenames.js";
import {
	buildLinkPreviewInfo,
	extractUrlCandidate,
	isHostnameEqualOrSubdomain,
	normalizeHostname,
	normalizePreviewUrl,
	replaceFirstInstance,
} from "../internal/preview.js";

const CUSTOM_EMOJI_REGEX = /<(a?):([a-zA-Z0-9_]{1,32}):(\d+)>/g;
const GIF_URL_EXTENSION_REGEX = /\.(gif|mp4|webm)(?:[?#]|$)/i;
const GIF_PROVIDER_HINTS = ["tenor", "giphy", "imgur", "gyazo"];
const isKnownGifProvider = (value = "") =>
	GIF_PROVIDER_HINTS.some((hint) => value.includes(hint));
const isKnownGifProviderEmbed = (embed = {}) => {
	const shareCandidate =
		typeof embed?.url === "string" ? embed.url.toLowerCase() : "";
	const providerCandidate =
		typeof embed?.provider?.name === "string"
			? embed.provider.name.toLowerCase()
			: "";
	return (
		isKnownGifProvider(shareCandidate) || isKnownGifProvider(providerCandidate)
	);
};
const MIME_BY_EXTENSION = {
	gif: "image/gif",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	jpe: "image/jpeg",
	png: "image/png",
	apng: "image/png",
	webp: "image/webp",
	bmp: "image/bmp",
	tif: "image/tiff",
	tiff: "image/tiff",
	svg: "image/svg+xml",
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
const guessExtensionFromUrl = (url = "") => {
	const match = url.match(/\.([a-z0-9]+)(?:[?#]|$)/i);
	return match ? match[1].toLowerCase() : null;
};

const extensionToMime = (ext = "") =>
	MIME_BY_EXTENSION[ext] || "application/octet-stream";

const normalizeAttachmentMimeType = (value = "") =>
	typeof value === "string" ? value.split(";")[0].trim().toLowerCase() : "";

const isSupportedGifUrl = (url = "") => GIF_URL_EXTENSION_REGEX.test(url);
const resolveEmbedList = (input = null) => {
	const embeds = Array.isArray(input) ? input : input?.embeds;
	return Array.isArray(embeds) ? embeds : [];
};

const pickEmbedMediaUrl = (embed = {}) => {
	const candidates = [
		embed.video?.url,
		embed.video?.proxyURL,
		embed.video?.proxy_url,
		embed.image?.url,
		embed.image?.proxyURL,
		embed.image?.proxy_url,
		embed.thumbnail?.url,
		embed.thumbnail?.proxyURL,
		embed.thumbnail?.proxy_url,
	].filter(
		(candidate) =>
			typeof candidate === "string" && candidate.startsWith("http"),
	);
	if (!candidates.length) {
		return null;
	}
	const supported = candidates.find((candidate) =>
		isSupportedGifUrl(candidate),
	);
	return supported || candidates[0] || null;
};

const pickEmbedMediaCandidates = (embed = {}) =>
	[
		embed.image?.url,
		embed.image?.proxyURL,
		embed.image?.proxy_url,
		embed.video?.url,
		embed.video?.proxyURL,
		embed.video?.proxy_url,
		embed.thumbnail?.url,
		embed.thumbnail?.proxyURL,
		embed.thumbnail?.proxy_url,
	].filter(
		(candidate) =>
			typeof candidate === "string" && candidate.startsWith("http"),
	);

const buildGifEmbedAttachmentEntry = (embed = {}) => {
	const mediaUrl = pickEmbedMediaUrl(embed);
	if (!mediaUrl) return null;

	const normalizedMediaUrl = normalizeAttachmentUrlForDedupe(mediaUrl);
	const isVideoCandidate = [
		embed.video?.url,
		embed.video?.proxyURL,
		embed.video?.proxy_url,
	]
		.filter(
			(candidate) =>
				typeof candidate === "string" && candidate.startsWith("http"),
		)
		.some(
			(candidate) =>
				normalizeAttachmentUrlForDedupe(candidate) === normalizedMediaUrl,
		);
	const extension = guessExtensionFromUrl(mediaUrl);
	const inferredExtension =
		isSupportedGifUrl(mediaUrl) && extension
			? extension
			: isKnownGifProviderEmbed(embed) && isVideoCandidate
				? "mp4"
				: null;
	if (!inferredExtension) {
		return null;
	}

	const baseName = embed?.title || embed?.provider?.name || "discord-gif";
	const shareCandidate = (embed?.url || "").toLowerCase();
	const providerCandidate = (embed?.provider?.name || "").toLowerCase();
	const shouldConsumeUrl =
		isKnownGifProvider(shareCandidate) || isKnownGifProvider(providerCandidate);
	const contentType = extensionToMime(inferredExtension);
	return {
		attachment: {
			url: mediaUrl,
			name: `${sanitizeFileName(baseName, "discord-gif")}.${inferredExtension}`,
			contentType,
			...(contentType.startsWith("video/") ? { gifPlayback: true } : {}),
		},
		sourceUrl: shouldConsumeUrl ? embed?.url : null,
		shareUrl: typeof embed?.url === "string" ? embed.url : null,
	};
};

const formatEmbedTextBlock = (embed = {}, includeUrls = true) => {
	if (!embed || typeof embed !== "object") return "";
	const lines = [];
	const pushLine = (value) => {
		if (typeof value !== "string") return;
		const trimmed = value.trim();
		if (!trimmed) return;
		lines.push(trimmed);
	};

	pushLine(embed.author?.name);
	pushLine(embed.title);
	pushLine(embed.description);

	const fields = Array.isArray(embed.fields) ? embed.fields : [];
	for (const field of fields) {
		const name = typeof field?.name === "string" ? field.name.trim() : "";
		const value = typeof field?.value === "string" ? field.value.trim() : "";
		if (!name && !value) continue;
		pushLine(name && value ? `${name}: ${value}` : name || value);
	}

	pushLine(embed.footer?.text);
	if (includeUrls) {
		pushLine(embed.url);
	}

	return lines.join("\n").trim();
};

const normalizeAttachmentUrlForDedupe = (value = "") => {
	if (typeof value !== "string") return "";
	const trimmed = value.trim();
	if (!trimmed) return "";
	try {
		const parsed = new URL(trimmed);
		const normalizedHost = normalizeHostname(parsed.hostname);
		if (!["http:", "https:"].includes(parsed.protocol)) {
			return trimmed;
		}

		if (isHostnameEqualOrSubdomain(normalizedHost, "discordapp.net")) {
			const match = parsed.pathname.match(/\/(https|http)\/([^/]+)\/(.+)/);
			if (match) {
				const [, protocol, host, rest] = match;
				return normalizeAttachmentUrlForDedupe(`${protocol}://${host}/${rest}`);
			}
		}
		parsed.search = "";
		parsed.hash = "";
		if (normalizedHost === "media.discordapp.net") {
			parsed.hostname = "cdn.discordapp.com";
		}
		return parsed.toString();
	} catch {
		return trimmed;
	}
};

const normalizeDiscordUploadedMediaKey = (value = "") => {
	if (typeof value !== "string" || !value.trim()) return "";
	try {
		const parsed = new URL(value);
		let host = normalizeHostname(parsed.hostname);
		if (host === "media.discordapp.net") {
			host = "cdn.discordapp.com";
		}
		if (host !== "cdn.discordapp.com") {
			return "";
		}
		const parts = parsed.pathname.split("/").filter(Boolean);
		if (parts[0] !== "attachments" || parts.length < 4) {
			return "";
		}
		const fileName = parts[parts.length - 1] || "";
		const stem = fileName.replace(/\.[^.]+$/u, "").toLowerCase();
		if (!stem) {
			return "";
		}
		return `${host}/${parts.slice(0, -1).join("/")}/${stem}`;
	} catch {
		return "";
	}
};

const isGifLikeAttachment = (attachment = {}) => {
	const contentType = normalizeAttachmentMimeType(
		attachment?.contentType || attachment?.content_type,
	);
	if (contentType === "image/gif") {
		return true;
	}
	const fileName =
		typeof attachment?.name === "string" ? attachment.name.trim() : "";
	if (/\.gif$/iu.test(fileName)) {
		return true;
	}
	return guessExtensionFromUrl(attachment?.url) === "gif";
};

const isVideoLikeAttachment = (attachment = {}) =>
	normalizeAttachmentMimeType(
		attachment?.contentType || attachment?.content_type,
	).startsWith("video/");

const shouldPreferGifEmbedAttachment = (
	attachment = {},
	gifEmbedEntry = {},
) => {
	if (
		!isGifLikeAttachment(attachment) ||
		!isVideoLikeAttachment(gifEmbedEntry?.attachment)
	) {
		return false;
	}
	const attachmentUrl = normalizeAttachmentUrlForDedupe(attachment?.url);
	const embedShareUrl = normalizeAttachmentUrlForDedupe(
		gifEmbedEntry?.shareUrl || gifEmbedEntry?.sourceUrl,
	);
	if (attachmentUrl && embedShareUrl && attachmentUrl === embedShareUrl) {
		return true;
	}
	const attachmentKey = normalizeDiscordUploadedMediaKey(attachment?.url);
	const embedKey = normalizeDiscordUploadedMediaKey(
		gifEmbedEntry?.attachment?.url,
	);
	return Boolean(attachmentKey && embedKey && attachmentKey === embedKey);
};

const getAttachmentDedupeKey = (attachment, fallbackIndex = 0) => {
	const urlKey = normalizeAttachmentUrlForDedupe(attachment?.url);
	const idKey = attachment?.id ? String(attachment.id) : "";
	const nameKey =
		typeof attachment?.name === "string"
			? attachment.name.trim().toLowerCase()
			: "";
	const contentTypeKey =
		typeof attachment?.contentType === "string"
			? attachment.contentType.trim().toLowerCase()
			: "";
	return urlKey
		? `url:${urlKey}`
		: idKey
			? `id:${idKey}`
			: nameKey
				? `name:${nameKey}|type:${contentTypeKey}`
				: `idx:${fallbackIndex}`;
};

const createAttachmentAccumulator = (initialAttachments = []) => {
	const seen = new Set();
	const attachments = [];
	const push = (attachment) => {
		const key = getAttachmentDedupeKey(attachment, attachments.length);
		if (seen.has(key)) return false;
		seen.add(key);
		attachments.push(attachment);
		return true;
	};
	const append = (attachmentList = []) => {
		if (!Array.isArray(attachmentList)) return;
		for (const attachment of attachmentList) {
			push(attachment);
		}
	};
	append(initialAttachments);
	return {
		append,
		push,
		toArray: () => [...attachments],
	};
};

const dedupeAttachments = (attachments = []) =>
	createAttachmentAccumulator(attachments).toArray();

const media = {
	stripCustomEmojiCodes(text = "") {
		if (!text) return "";
		return text.replace(CUSTOM_EMOJI_REGEX, " ").replace(/ {2,}/g, " ");
	},
	ensureExplicitUrlScheme(text = "") {
		const candidate = extractUrlCandidate(text);
		if (!candidate) {
			return { text, matched: null, normalized: null };
		}
		const normalized = normalizePreviewUrl(candidate);
		if (!normalized || normalized === candidate) {
			return { text, matched: candidate, normalized: normalized || candidate };
		}
		const variants = [candidate, `<${candidate}>`];
		let updated = text;
		for (const variant of variants) {
			const next = replaceFirstInstance(updated, variant, normalized);
			if (next !== updated) {
				updated = next;
				break;
			}
		}
		return { text: updated, matched: candidate, normalized };
	},
	normalizeAttachmentUrl(url = "") {
		return normalizeAttachmentUrlForDedupe(url);
	},
	dedupeCollectedAttachments(attachments = []) {
		return dedupeAttachments(attachments);
	},
	mergeCollectedAttachments(...attachmentLists) {
		const accumulator = createAttachmentAccumulator();
		for (const list of attachmentLists) {
			accumulator.append(list);
		}
		return accumulator.toArray();
	},
	extractCustomEmojiData(message) {
		const content = message?.content ?? "";
		if (!content) {
			return { matches: [], rawWithoutEmoji: "" };
		}
		const matches = [...content.matchAll(CUSTOM_EMOJI_REGEX)].map(
			([, animatedFlag, name, id]) => ({
				animated: animatedFlag === "a",
				name,
				id,
			}),
		);
		const rawWithoutEmoji = content.replace(CUSTOM_EMOJI_REGEX, " ");
		return { matches, rawWithoutEmoji };
	},
	buildCustomEmojiAttachments(matches = []) {
		if (!matches.length) return [];
		const unique = new Map();
		for (const entry of matches) {
			if (!entry?.id || unique.has(entry.id)) continue;
			const extension = entry.animated ? "gif" : "png";
			unique.set(entry.id, {
				url: `https://cdn.discordapp.com/emojis/${entry.id}.${extension}?quality=lossless`,
				name: `${sanitizeFileName(entry.name || "emoji", "emoji")}-${entry.id}.${extension}`,
				contentType: extensionToMime(extension),
			});
		}
		return [...unique.values()];
	},
	_buildStickerAttachment(sticker) {
		const id = sticker?.id;
		if (!id) return null;
		const format = sticker?.format;
		const explicitUrl =
			typeof sticker?.url === "string" ? sticker.url.trim() : "";
		let extension = guessExtensionFromUrl(explicitUrl) || "png";
		if (!explicitUrl) {
			if (format === StickerFormatType.GIF) {
				extension = "gif";
			} else if (format === StickerFormatType.Lottie) {
				extension = "json";
			}
		}
		const url =
			explicitUrl || `https://cdn.discordapp.com/stickers/${id}.${extension}`;
		return {
			url,
			name: `${sanitizeFileName(sticker?.name || "sticker", "sticker")}-${id}.${extension}`,
			contentType: extensionToMime(extension),
			isSticker: true,
			discordStickerFormat: format || null,
		};
	},
	collectStickerAttachments(message) {
		const stickers = message?.stickers;
		if (!stickers?.size) return [];
		const attachments = [];
		const seen = new Set();
		for (const sticker of stickers.values()) {
			if (!sticker?.id || seen.has(sticker.id)) continue;
			const attachment = this._buildStickerAttachment(sticker);
			if (attachment) {
				seen.add(sticker.id);
				attachments.push(attachment);
			}
		}
		return attachments;
	},
	extractGifEmbedAttachments(messageOrEmbeds) {
		const embeds = resolveEmbedList(messageOrEmbeds);
		if (!embeds.length) return [];
		return embeds.map(buildGifEmbedAttachmentEntry).filter(Boolean);
	},
	extractEmbedMediaAttachments(messageOrEmbeds) {
		const embeds = resolveEmbedList(messageOrEmbeds);
		if (!embeds.length) return [];
		const attachments = [];
		const seenUrls = new Set();
		for (const embed of embeds) {
			if (buildGifEmbedAttachmentEntry(embed)) {
				continue;
			}
			const baseName = embed?.title || embed?.provider?.name || "discord-embed";
			for (const mediaUrl of pickEmbedMediaCandidates(embed)) {
				const normalizedUrl = normalizeAttachmentUrlForDedupe(mediaUrl);
				if (
					!normalizedUrl ||
					seenUrls.has(normalizedUrl) ||
					isSupportedGifUrl(mediaUrl)
				)
					continue;
				const extension = guessExtensionFromUrl(mediaUrl);
				if (!extension) continue;
				const contentType = extensionToMime(extension);
				if (
					!contentType.startsWith("image/") &&
					!contentType.startsWith("video/")
				)
					continue;
				seenUrls.add(normalizedUrl);
				attachments.push({
					url: mediaUrl,
					name: `${sanitizeFileName(baseName, "discord-embed")}.${extension}`,
					contentType,
				});
			}
		}
		return attachments;
	},
	extractEmbedText(messageOrEmbeds, { includeUrls = true } = {}) {
		const embeds = resolveEmbedList(messageOrEmbeds);
		if (!embeds.length) return "";
		const blocks = embeds
			.map((embed) => formatEmbedTextBlock(embed, includeUrls))
			.filter(Boolean);
		if (!blocks.length) return "";
		return blocks.join("\n\n");
	},
	collectMessageMedia(
		message,
		{
			includeEmojiAttachments = false,
			emojiMatches = [],
			includeEmbedAttachments = false,
		} = {},
	) {
		const baseAttachments = message?.attachments?.size
			? [...message.attachments.values()]
			: [];
		const stickerAttachments = this.collectStickerAttachments(message);
		const gifEmbeds = this.extractGifEmbedAttachments(message);
		const filteredBaseAttachments = baseAttachments.filter(
			(attachment) =>
				!gifEmbeds.some((entry) =>
					shouldPreferGifEmbedAttachment(attachment, entry),
				),
		);
		const embedAttachments = includeEmbedAttachments
			? this.extractEmbedMediaAttachments(message)
			: [];
		const emojiAttachments = includeEmojiAttachments
			? this.buildCustomEmojiAttachments(emojiMatches)
			: [];
		const consumedUrls = gifEmbeds
			.map((entry) => entry.sourceUrl)
			.filter(Boolean);
		const combined = this.mergeCollectedAttachments(
			filteredBaseAttachments,
			stickerAttachments,
			gifEmbeds.map((entry) => entry.attachment),
			embedAttachments,
			emojiAttachments,
		);
		return { attachments: combined, consumedUrls };
	},
	convertWhatsappFormatting(text = "") {
		if (!text) return text;
		let converted = text;
		converted = converted.replace(/_\*(.+?)\*_/g, "***$1***");
		converted = converted.replace(
			/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g,
			"**$1**",
		);
		converted = converted.replace(/(?<!_)_(?!_)(.+?)(?<!_)_(?!_)/g, "*$1*");
		converted = converted.replace(/~(.+?)~/g, "~~$1~~");
		return converted;
	},
	async generateLinkPreview(text, { uploadImage, logger } = {}) {
		return buildLinkPreviewInfo(text, { uploadImage, logger });
	},
};

export { extensionToMime, media };
