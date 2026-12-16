import { downloadMediaMessage } from "baileys";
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
const attachments = {
	async getFile(rawMsg, msgType) {
		const [nMsgType, msg] = this.getMessage(rawMsg, msgType);
		if (msg?.fileLength == null) return;
		const remoteJid = this.formatJid(
			rawMsg?.key?.remoteJid ||
				rawMsg?.chatId ||
				rawMsg?.attrs?.from ||
				rawMsg?.remoteJid,
		);
		const isNewsletter =
			typeof remoteJid === "string" && remoteJid.endsWith("@newsletter");
		const hasMediaPath = Boolean(
			msg?.url || msg?.directPath || msg?.direct_path,
		);
		const mediaKeyLength = (() => {
			const mediaKey = msg?.mediaKey;
			if (!mediaKey) return 0;
			if (typeof mediaKey === "string") return mediaKey.length;
			if (Buffer.isBuffer(mediaKey) || mediaKey instanceof Uint8Array)
				return mediaKey.length;
			if (Array.isArray(mediaKey)) return mediaKey.length;
			if (typeof mediaKey === "object") {
				if (Array.isArray(mediaKey.data)) return mediaKey.data.length;
				if (typeof mediaKey.length === "number") return mediaKey.length;
				if (typeof mediaKey.byteLength === "number") return mediaKey.byteLength;
			}
			return 0;
		})();
		if (isNewsletter && hasMediaPath && mediaKeyLength === 0) {
			state.logger?.warn?.(
				{
					jid: remoteJid,
					id: this.getId(rawMsg),
					msgType: nMsgType,
				},
				"Skipping newsletter media download because media key is missing",
			);
			return null;
		}
		const fileLength =
			typeof msg.fileLength === "object"
				? (msg.fileLength.low ?? msg.fileLength.toNumber())
				: msg.fileLength;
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
				const stream = await downloadMediaMessage(
					rawMsg,
					"stream",
					{ options: { signal: AbortSignal.timeout(60_000) } },
					{
						logger: state.logger,
						reuploadRequest: state.waClient.updateMediaMessage,
					},
				);
				const attachmentBuffer = await readStreamToBuffer(
					stream,
					state.settings.DiscordFileSizeLimit,
				);
				const options = {
					attachmentBuffer,
					fileName: baseName,
					mimetype: msg.mimetype,
					jid: remoteJid,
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
				state.logger?.error(err);
			}
			return null;
		}
	},
};

export { attachments };
