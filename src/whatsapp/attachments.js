import { addAbortSignal } from "node:stream";
import { extractMessageContent, getContentType, toNumber } from "baileys";
import { readStreamToBuffer } from "../internal/attachmentBuffer.js";
import {
	asDiscordSpoilerFileName,
	isWhatsAppViewOnceMediaMessage,
} from "../internal/filenames.js";
import { createWhatsAppAudioToDiscordFileNormalizer } from "../internal/whatsappAudioToDiscordNormalization.js";
import { createWhatsAppGifToDiscordFileNormalizer } from "../internal/whatsappGifToDiscordNormalization.js";
import state from "../state.js";

const normalizeWhatsAppGifFileForDiscord =
	createWhatsAppGifToDiscordFileNormalizer({
		getLogger: () => state.logger,
	});
const normalizeWhatsAppAudioFileForDiscord =
	createWhatsAppAudioToDiscordFileNormalizer({
		getLogger: () => state.logger,
	});

function mediaLength(length) {
	if (
		typeof length === "object" &&
		length &&
		typeof length.toNumber !== "function"
	) {
		if (
			!Number.isInteger(length.low) ||
			!Number.isInteger(length.high) ||
			length.low < -0x80000000 ||
			length.low > 0xffffffff ||
			length.high < -0x80000000 ||
			length.high > 0xffffffff
		)
			return null;
	}
	const bytes = toNumber(length);
	return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
}

function validMedia(message, media) {
	const jid = message?.key?.remoteJid;
	if (typeof jid !== "string" || !jid || !media) return false;
	const channel = jid.endsWith("@newsletter");
	if (channel && !/^\d+@newsletter$/u.test(jid)) return false;
	if (media.mediaKey?.length) return true;
	// getQuote also constructs a key from sender-supplied context. It has
	// neither the original stanza timestamp nor a server-issued message ID.
	// Require a full file path so Baileys cannot select a thumbnail instead.
	return (
		channel &&
		Boolean(message.messageTimestamp || message.key.server_id) &&
		Boolean(media.url || media.directPath) &&
		media.fileSha256 instanceof Uint8Array &&
		media.fileSha256.length === 32
	);
}

// Let the socket select trusted media hosts, verify the full channel digest
// and perform its one eligible re-upload. Never retry a failed stream here.
export async function downloadWhatsAppMedia(
	{ downloadCtx: message },
	{ signal = AbortSignal.timeout(60_000) } = {},
) {
	signal.throwIfAborted();
	const client = state.waClient;
	const body = extractMessageContent(message?.message);
	const media = body?.[getContentType(body)];
	if (!validMedia(message, media))
		throw new Error("Missing or invalid WhatsApp media credentials");
	const retry =
		!message.key.remoteJid.endsWith("@newsletter") &&
		typeof client?.updateMediaMessage === "function";
	const stream = await client.downloadMediaMessage(
		message,
		"stream",
		{ options: { signal } },
		retry
			? {
					logger: {
						info: () =>
							state.logger?.debug?.("Requesting WhatsApp media re-upload"),
					},
					reuploadRequest: (original) => {
						signal.throwIfAborted();
						if (client !== state.waClient)
							throw new Error("WhatsApp socket replaced");
						return client.updateMediaMessage(original);
					},
				}
			: undefined,
	);
	if (signal.aborted) {
		stream.destroy();
		signal.throwIfAborted();
	}
	return addAbortSignal(signal, stream);
}

const attachments = {
	async getFile(rawMsg, msgType) {
		const [nMsgType, msg] = this.getMessage(rawMsg, msgType);
		if (msg?.fileLength == null) return;
		const fileLength = mediaLength(msg.fileLength);
		if (!fileLength || !validMedia(rawMsg, msg)) return null;
		const largeFile = fileLength > state.settings.DiscordFileSizeLimit;
		if (largeFile && !state.settings.LocalDownloads) return -1;
		try {
			const baseName = this.getFilename(msg, nMsgType);
			const viewOnce = isWhatsAppViewOnceMediaMessage(rawMsg, msgType, msg);
			const fileName = viewOnce ? asDiscordSpoilerFileName(baseName) : baseName;
			if (largeFile && state.settings.LocalDownloads) {
				return {
					name: fileName,
					downloadCtx: rawMsg,
					declaredSize: fileLength,
					msgType: nMsgType,
					largeFile: true,
					spoiler: viewOnce,
				};
			}
			const isGif = nMsgType === "videoMessage" && msg.gifPlayback;
			const convertAudio =
				nMsgType === "audioMessage" &&
				state.settings.WhatsAppAudioConversionFormat === "mp3";
			if (isGif || convertAudio) {
				const stream = await downloadWhatsAppMedia({ downloadCtx: rawMsg });
				const attachmentBuffer = await readStreamToBuffer(
					stream,
					state.settings.DiscordFileSizeLimit,
				);
				const options = {
					attachmentBuffer,
					fileName: baseName,
					mimetype: msg.mimetype,
					jid: this.formatJid(rawMsg.key.remoteJid),
					messageId: this.getId(rawMsg),
					maxBytes: state.settings.DiscordFileSizeLimit,
				};
				const normalized = isGif
					? await normalizeWhatsAppGifFileForDiscord(options)
					: await normalizeWhatsAppAudioFileForDiscord({
							...options,
							targetFormat: "mp3",
						});
				return {
					name: viewOnce
						? asDiscordSpoilerFileName(normalized.fileName)
						: normalized.fileName,
					attachment: normalized.attachmentBuffer,
					contentType: normalized.contentType,
					largeFile,
					downloadCtx: rawMsg,
					msgType: nMsgType,
					spoiler: viewOnce,
				};
			}
			return {
				name: fileName,
				largeFile,
				downloadCtx: rawMsg,
				declaredSize: fileLength,
				msgType: nMsgType,
				spoiler: viewOnce,
				wa2dcLazyWhatsAppMedia: true,
			};
		} catch (err) {
			if (err?.code === "WA2DC_ATTACHMENT_TOO_LARGE") {
				if (!state.settings.LocalDownloads) return -1;
				const spoiler = isWhatsAppViewOnceMediaMessage(rawMsg, msgType, msg);
				const name = this.getFilename(msg, nMsgType);
				return {
					name: spoiler ? asDiscordSpoilerFileName(name) : name,
					downloadCtx: rawMsg,
					declaredSize: fileLength,
					msgType: nMsgType,
					largeFile: true,
					spoiler,
				};
			}
			if (
				err?.message?.includes("Unrecognised filter type") ||
				err?.message?.includes("Unrecognized filter type")
			) {
				state.logger?.warn(
					"Skipped sending attachment due to an invalid PNG file",
				);
			} else {
				state.logger?.error?.(
					{ code: err?.code },
					"WhatsApp attachment conversion failed",
				);
			}
			return null;
		}
	},
};

export { attachments };
