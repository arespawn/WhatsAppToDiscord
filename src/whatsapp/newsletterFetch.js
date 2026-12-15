import { proto } from "baileys";
import messageStore from "../messageStore.js";
import {
	getNewsletterServerIdFromMessage,
	getPendingNewsletterSend,
	isLikelyNewsletterServerId,
	isNewsletterJid,
	normalizeBridgeMessageId,
} from "../newsletterBridge.js";
import state from "../state.js";
import { mapPendingNewsletterServerId } from "./newsletterMapping.js";
import { normalizeSendJid } from "./routing.js";
import { toBufferIfPresent, toIntegerOrNull } from "./values.js";

const NEWSLETTER_SERVER_ID_FETCH_FALLBACK_COUNT = 30;
const NEWSLETTER_SERVER_ID_FETCH_WINDOW_SECONDS = 12 * 60;
const normalizeNewsletterSignatureText = (value) => {
	if (typeof value !== "string") return "";
	return value.replace(/\s+/g, " ").trim().slice(0, 512);
};

const getNewsletterSignatureFromMessagePayload = (message = {}) => {
	if (!message || typeof message !== "object") {
		return { type: "", text: "" };
	}
	if (typeof message.conversation === "string") {
		return {
			type: "text",
			text: normalizeNewsletterSignatureText(message.conversation),
		};
	}
	if (typeof message.extendedTextMessage?.text === "string") {
		return {
			type: "text",
			text: normalizeNewsletterSignatureText(message.extendedTextMessage.text),
		};
	}
	if (message.imageMessage) {
		return {
			type: "image",
			text: normalizeNewsletterSignatureText(
				message.imageMessage.caption || "",
			),
		};
	}
	if (message.videoMessage) {
		return {
			type: "video",
			text: normalizeNewsletterSignatureText(
				message.videoMessage.caption || "",
			),
		};
	}
	if (message.audioMessage) {
		return { type: "audio", text: "" };
	}
	if (message.documentMessage) {
		return {
			type: "document",
			text: normalizeNewsletterSignatureText(
				message.documentMessage.caption || "",
			),
		};
	}
	return { type: "", text: "" };
};

const getPlaintextNodes = (content = []) => {
	if (!Array.isArray(content)) return [];
	return content.filter((entry) => entry?.tag === "plaintext");
};

const decodeNewsletterPlaintextNode = (node = {}) => {
	const payload = toBufferIfPresent(node?.content);
	if (!payload) return null;
	try {
		const decoded = proto.Message.decode(payload);
		return decoded && typeof decoded.toJSON === "function"
			? decoded.toJSON()
			: decoded;
	} catch {
		return null;
	}
};

const parseNewsletterFetchEntry = (entry = {}) => {
	if (!entry || typeof entry !== "object") return null;
	const serverId = normalizeBridgeMessageId(
		getNewsletterServerIdFromMessage(entry) ||
			entry?.attrs?.message_id ||
			entry?.attrs?.server_id ||
			entry?.id ||
			entry?.message_id ||
			entry?.server_id ||
			entry?.key?.id,
	);
	if (!isLikelyNewsletterServerId(serverId)) return null;

	const messageTimestamp = toIntegerOrNull(
		entry?.messageTimestamp ??
			entry?.timestamp ??
			entry?.ts ??
			entry?.t ??
			entry?.attrs?.t,
	);

	let payload = null;
	if (entry?.message && typeof entry.message === "object") {
		payload = entry.message;
	} else if (entry?.msg && typeof entry.msg === "object") {
		payload = entry.msg;
	}
	if (!payload) {
		const plaintextNode = getPlaintextNodes(entry?.content)[0];
		payload = decodeNewsletterPlaintextNode(plaintextNode);
	}

	const { type, text } = getNewsletterSignatureFromMessagePayload(
		payload || {},
	);
	return {
		id: serverId,
		timestamp: messageTimestamp,
		type,
		text,
	};
};

const parseNewsletterFetchMessagesResult = (result) => {
	const entries = [];
	const visited = new Set();
	const queue = [result];
	const enqueue = (value) => {
		if (value == null) return;
		queue.push(value);
	};

	while (queue.length) {
		const current = queue.shift();
		if (current == null) continue;
		if (Array.isArray(current)) {
			current.forEach(enqueue);
			continue;
		}
		if (typeof current !== "object") continue;
		if (visited.has(current)) continue;
		visited.add(current);

		const parsed = parseNewsletterFetchEntry(current);
		if (parsed) {
			entries.push(parsed);
		}

		if (Array.isArray(current.messages)) {
			current.messages.forEach(enqueue);
		}
		if (Array.isArray(current.content)) {
			current.content.forEach(enqueue);
		}
		if (current.message && typeof current.message === "object") {
			enqueue(current.message);
		}
	}

	const deduped = new Map();
	for (const entry of entries) {
		if (!entry?.id) continue;
		const existing = deduped.get(entry.id);
		const existingTs = toIntegerOrNull(existing?.timestamp) || 0;
		const nextTs = toIntegerOrNull(entry.timestamp) || 0;
		if (!existing || nextTs >= existingTs) {
			deduped.set(entry.id, entry);
		}
	}
	return [...deduped.values()].sort((a, b) => {
		const tsA = toIntegerOrNull(a?.timestamp) || 0;
		const tsB = toIntegerOrNull(b?.timestamp) || 0;
		return tsB - tsA;
	});
};

const findNewsletterServerIdFromFetchedMessages = ({
	messages = [],
	pending = null,
}) => {
	if (!Array.isArray(messages) || !messages.length) return null;
	const pendingText = normalizeNewsletterSignatureText(pending?.text || "");
	const pendingType = typeof pending?.type === "string" ? pending.type : "";
	const pendingTimestamp = toIntegerOrNull(
		Math.floor((pending?.timestamp || 0) / 1000),
	);
	// A nearby timestamp or a matching media type alone could point at a
	// different post. Only recover an unambiguous text or caption match.
	if (!pendingText) return null;
	const matches = messages.filter((entry) => {
		const ts = toIntegerOrNull(entry.timestamp);
		return (
			entry.text === pendingText &&
			(!pendingType || entry.type === pendingType) &&
			(!ts ||
				!pendingTimestamp ||
				Math.abs(ts - pendingTimestamp) <=
					NEWSLETTER_SERVER_ID_FETCH_WINDOW_SECONDS)
		);
	});
	return matches.length === 1 ? matches[0].id : null;
};

const resolveNewsletterServerIdFromFetch = async ({
	client,
	jid,
	discordMessageId,
	candidateId = null,
}) => {
	if (typeof client?.newsletterFetchMessages !== "function") {
		return null;
	}
	const normalizedJid = normalizeSendJid(jid);
	if (!isNewsletterJid(normalizedJid)) {
		return null;
	}
	const normalizedCandidateId = normalizeBridgeMessageId(candidateId);
	const normalizedDiscordMessageId = normalizeBridgeMessageId(discordMessageId);
	let pending = getPendingNewsletterSend({
		jid: normalizedJid,
		outboundId: normalizedCandidateId,
		discordMessageId: normalizedDiscordMessageId,
	});
	if (!pending && normalizedCandidateId) {
		const storedMessage = messageStore.get({
			remoteJid: normalizedJid,
			id: normalizedCandidateId,
		});
		if (storedMessage) {
			const storedTimestamp = toIntegerOrNull(
				storedMessage?.messageTimestamp ??
					storedMessage?.messageTimestampMs ??
					storedMessage?.message?.messageTimestamp,
			);
			const timestampMs = storedTimestamp
				? storedTimestamp > 1_000_000_000_000
					? storedTimestamp
					: storedTimestamp * 1000
				: Date.now();
			const signature = getNewsletterSignatureFromMessagePayload(
				storedMessage?.message || {},
			);
			pending = {
				jid: normalizedJid,
				discordMessageId: normalizedDiscordMessageId || null,
				outboundId: normalizedCandidateId,
				type: signature?.type || "",
				text: signature?.text || "",
				timestamp: timestampMs,
			};
		}
	}
	if (!pending) {
		return null;
	}
	const pendingTimestamp = Number(pending.timestamp) || 0;
	const since = pendingTimestamp
		? Math.max(
				0,
				Math.floor(
					(pendingTimestamp -
						NEWSLETTER_SERVER_ID_FETCH_WINDOW_SECONDS * 1000) /
						1000,
				),
			)
		: undefined;

	let result = null;
	try {
		result = await client.newsletterFetchMessages(
			normalizedJid,
			NEWSLETTER_SERVER_ID_FETCH_FALLBACK_COUNT,
			since,
			undefined,
		);
	} catch (err) {
		state.logger?.debug?.(
			{
				err,
				jid: normalizedJid,
				discordMessageId,
				candidateId: normalizedCandidateId,
			},
			"Failed to fetch newsletter messages for server ID resolution",
		);
		return null;
	}

	const parsedMessages = parseNewsletterFetchMessagesResult(result);
	const serverId = normalizeBridgeMessageId(
		findNewsletterServerIdFromFetchedMessages({
			messages: parsedMessages,
			pending,
		}),
	);
	if (!isLikelyNewsletterServerId(serverId)) {
		state.logger?.debug?.(
			{
				jid: normalizedJid,
				discordMessageId: normalizedDiscordMessageId || undefined,
				candidateId: normalizedCandidateId || undefined,
				parsedCount: parsedMessages.length,
			},
			"Newsletter message fetch fallback did not yield a server ID",
		);
		return null;
	}

	const mapped = mapPendingNewsletterServerId({
		jid: normalizedJid,
		serverId,
		pending: {
			...pending,
			discordMessageId: normalizedDiscordMessageId || pending.discordMessageId,
			outboundId: normalizedCandidateId || pending.outboundId,
		},
		source: "newsletter.fetch_messages",
	});
	return mapped?.serverId || null;
};

export { resolveNewsletterServerIdFromFetch };
