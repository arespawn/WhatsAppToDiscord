import messageStore from "../messageStore.js";
import {
	clearPendingNewsletterSends,
	getNewsletterAckError,
	getNewsletterServerIdFromMessage,
	isLikelyNewsletterServerId,
	isNewsletterJid,
	normalizeBridgeMessageId,
	resolvePendingNewsletterSend,
} from "../newsletterBridge.js";
import state from "../state.js";
import { storeMessage } from "./messageStore.js";
import { normalizeSendJid } from "./routing.js";
import { getByteLength, toIntegerOrNull } from "./values.js";

const getNewsletterMediaField = (content = {}) => {
	if (content?.image) return ["image", content.image];
	if (content?.video) return ["video", content.video];
	if (content?.audio) return ["audio", content.audio];
	if (content?.document) return ["document", content.document];
	return [null, null];
};

const summarizeNewsletterContentForDebug = (content = {}) => {
	const [kind, media] = getNewsletterMediaField(content);
	const source = Buffer.isBuffer(media)
		? "buffer"
		: media instanceof Uint8Array
			? "uint8array"
			: media && typeof media === "object" && typeof media.url === "string"
				? "url"
				: typeof media === "string"
					? "string"
					: "none";
	return {
		kind: kind || (typeof content?.text === "string" ? "text" : "unknown"),
		source,
		textLength: typeof content?.text === "string" ? content.text.length : 0,
		captionLength:
			typeof content?.caption === "string" ? content.caption.length : 0,
		mimetype: typeof content?.mimetype === "string" ? content.mimetype : null,
		fileName: typeof content?.fileName === "string" ? content.fileName : null,
	};
};

const mapDiscordMessageToWhatsAppMessage = ({
	discordMessageId,
	sentMessage,
	isNewsletter = false,
}) => {
	const outboundIdRaw = sentMessage?.key?.id;
	const outboundId = normalizeBridgeMessageId(outboundIdRaw);
	const serverId = isNewsletter
		? getNewsletterServerIdFromMessage(sentMessage)
		: null;
	const preferredId = serverId || outboundId || null;
	if (!discordMessageId || !preferredId) return;

	state.lastMessages[discordMessageId] = preferredId;
	state.lastMessages[preferredId] = discordMessageId;

	if (outboundId) {
		state.lastMessages[outboundId] = discordMessageId;
		state.sentMessages.add(outboundId);
	}
	if (serverId && outboundId && serverId !== outboundId) {
		state.lastMessages[discordMessageId] = serverId;
	}
	if (serverId && serverId !== outboundId) {
		state.sentMessages.add(serverId);
	}
};

const clearFailedNewsletterMapping = ({ discordMessageId, sentMessage }) => {
	const normalizedDiscordMessageId = normalizeBridgeMessageId(discordMessageId);
	if (!normalizedDiscordMessageId) return;
	const outboundId = normalizeBridgeMessageId(sentMessage?.key?.id);
	const serverId = normalizeBridgeMessageId(
		getNewsletterServerIdFromMessage(sentMessage),
	);
	clearPendingNewsletterSends({
		jid: sentMessage?.key?.remoteJid,
		discordMessageId: normalizedDiscordMessageId,
		outboundId,
	});
	const removeIfMatches = (key) => {
		if (!key) return;
		if (state.lastMessages[key] === normalizedDiscordMessageId) {
			delete state.lastMessages[key];
		}
	};
	if (
		state.lastMessages[normalizedDiscordMessageId] === outboundId ||
		(serverId && state.lastMessages[normalizedDiscordMessageId] === serverId)
	) {
		delete state.lastMessages[normalizedDiscordMessageId];
	}
	removeIfMatches(outboundId);
	removeIfMatches(serverId);
	if (outboundId) state.sentMessages.delete(outboundId);
	if (serverId) state.sentMessages.delete(serverId);
};

const mapNewsletterServerIdFromOutbound = ({ outboundId, serverId }) => {
	const normalizedOutboundId = normalizeBridgeMessageId(outboundId);
	const normalizedServerId = normalizeBridgeMessageId(serverId);
	if (
		!normalizedOutboundId ||
		!normalizedServerId ||
		normalizedOutboundId === normalizedServerId
	) {
		return null;
	}
	const discordMessageId = normalizeBridgeMessageId(
		state.lastMessages[normalizedOutboundId],
	);
	if (!discordMessageId) {
		return null;
	}
	clearPendingNewsletterSends({
		discordMessageId,
		outboundId: normalizedOutboundId,
	});
	state.lastMessages[discordMessageId] = normalizedServerId;
	state.lastMessages[normalizedServerId] = discordMessageId;
	state.sentMessages.add(normalizedServerId);
	return normalizedServerId;
};

// A live update for a post already mapped by an ACK must not consume
// the next pending send. The same number may exist in other newsletters.
const isMappedNewsletterPost = (jid, id) =>
	Boolean(state.lastMessages[id] && messageStore.get({ remoteJid: jid, id }));

const mapPendingNewsletterServerId = ({
	jid,
	serverId,
	pending = null,
	message = null,
	source = "unknown",
	updateTimestamp = null,
} = {}) => {
	const normalizedJid = normalizeSendJid(jid);
	const normalizedServerId = normalizeBridgeMessageId(serverId);
	if (
		!isNewsletterJid(normalizedJid) ||
		!isLikelyNewsletterServerId(normalizedServerId)
	) {
		return null;
	}

	if (!pending && isMappedNewsletterPost(normalizedJid, normalizedServerId))
		return null;
	const resolvedPending =
		pending ||
		resolvePendingNewsletterSend({
			jid: normalizedJid,
			serverId: normalizedServerId,
			message,
		});
	const mappedDiscordMessageId = normalizeBridgeMessageId(
		resolvedPending?.discordMessageId,
	);
	if (!mappedDiscordMessageId) {
		return null;
	}
	const mappedOutboundId = normalizeBridgeMessageId(
		resolvedPending?.outboundId,
	);

	if (
		mappedOutboundId === normalizedServerId ||
		getNewsletterAckError(mappedOutboundId)
	)
		return null;
	state.lastMessages[mappedDiscordMessageId] = normalizedServerId;
	state.lastMessages[normalizedServerId] = mappedDiscordMessageId;
	if (mappedOutboundId) {
		state.lastMessages[mappedOutboundId] = mappedDiscordMessageId;
		const stored = messageStore.get({
			remoteJid: normalizedJid,
			id: mappedOutboundId,
		});
		if (stored)
			storeMessage({
				...stored,
				key: { ...stored.key, server_id: normalizedServerId },
			});
	}
	state.sentMessages.add(normalizedServerId);
	clearPendingNewsletterSends({
		jid: normalizedJid,
		discordMessageId: mappedDiscordMessageId,
		outboundId: mappedOutboundId || null,
	});

	const ts = toIntegerOrNull(updateTimestamp);
	if (ts && ts > state.startTime) {
		state.startTime = ts;
	}

	state.logger?.info?.(
		{
			jid: normalizedJid,
			discordMessageId: mappedDiscordMessageId,
			candidateId: mappedOutboundId || undefined,
			serverId: normalizedServerId,
			source,
		},
		"Mapped newsletter server ID from pending send",
	);

	return {
		jid: normalizedJid,
		discordMessageId: mappedDiscordMessageId,
		outboundId: mappedOutboundId,
		serverId: normalizedServerId,
	};
};

const summarizeNewsletterMediaMessageForDebug = (message = {}) => {
	const mediaType = [
		"imageMessage",
		"videoMessage",
		"audioMessage",
		"documentMessage",
	].find((type) => message?.[type]);
	if (!mediaType) return null;
	const mediaMessage = message[mediaType];
	const url = typeof mediaMessage.url === "string" ? mediaMessage.url : "";
	const directPath =
		typeof mediaMessage.directPath === "string"
			? mediaMessage.directPath
			: typeof mediaMessage.direct_path === "string"
				? mediaMessage.direct_path
				: "";
	return {
		messageType: mediaType,
		mimetype:
			typeof mediaMessage.mimetype === "string" ? mediaMessage.mimetype : null,
		fileLength: toIntegerOrNull(mediaMessage.fileLength),
		width: toIntegerOrNull(mediaMessage.width),
		height: toIntegerOrNull(mediaMessage.height),
		seconds: toIntegerOrNull(mediaMessage.seconds),
		pageCount: toIntegerOrNull(mediaMessage.pageCount),
		captionLength:
			typeof mediaMessage.caption === "string"
				? mediaMessage.caption.length
				: 0,
		fileName:
			typeof mediaMessage.fileName === "string" ? mediaMessage.fileName : null,
		hasUrl: Boolean(url),
		hasDirectPath: Boolean(directPath),
		fileSha256Bytes: getByteLength(mediaMessage.fileSha256),
		fileEncSha256Bytes: getByteLength(mediaMessage.fileEncSha256),
		mediaKeyBytes: getByteLength(mediaMessage.mediaKey),
		jpegThumbnailBytes: getByteLength(mediaMessage.jpegThumbnail),
		waveformBytes: getByteLength(mediaMessage.waveform),
		ptt: Boolean(mediaMessage.ptt),
		gifPlayback: Boolean(mediaMessage.gifPlayback),
		mediaKeyTimestamp: toIntegerOrNull(mediaMessage.mediaKeyTimestamp),
	};
};

export {
	clearFailedNewsletterMapping,
	mapDiscordMessageToWhatsAppMessage,
	mapNewsletterServerIdFromOutbound,
	mapPendingNewsletterServerId,
	summarizeNewsletterContentForDebug,
	summarizeNewsletterMediaMessageForDebug,
};
