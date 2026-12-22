import { normalizeMessageContent } from "baileys";
import { directUser, localAlias } from "../internal/directUser.js";
import messageStore from "../messageStore.js";
import {
	getNewsletterServerIdFromMessage,
	isNewsletterJid,
	normalizeBridgeMessageId,
} from "../newsletterBridge.js";
import state from "../state.js";
import utils from "../utils.js";
import { interactiveMessageTypes } from "./interactive.js";

const toBuffer = (val) => {
	if (!val) return null;
	if (Buffer.isBuffer(val)) return val;
	if (val instanceof Uint8Array) return Buffer.from(val);
	if (
		typeof val === "object" &&
		val?.type === "Buffer" &&
		Array.isArray(val?.data)
	) {
		return Buffer.from(val.data);
	}
	if (typeof val === "string") {
		try {
			return Buffer.from(val, "base64");
		} catch {
			return Buffer.from(val);
		}
	}
	return null;
};
const selectPnJid = (list = []) =>
	list.find(
		(jid) => typeof jid === "string" && jid.endsWith("@s.whatsapp.net"),
	) || null;

const expandJidVariants = async (jid) => {
	const variants = new Set();
	const formatted = utils.whatsapp.formatJid(jid);
	if (formatted) variants.add(formatted);
	try {
		const [primary, alternate] = await utils.whatsapp.hydrateJidPair(formatted);
		[primary, alternate].map(utils.whatsapp.formatJid).forEach((entry) => {
			if (entry) variants.add(entry);
		});
	} catch (err) {
		state.logger?.debug?.({ err }, "Failed to expand JID variants");
	}
	return Array.from(variants);
};

const getStoredMessageWithJidFallback = async (key = {}) => {
	const formattedRemote = utils.whatsapp.formatJid(key?.remoteJid);
	const formattedAlt = utils.whatsapp.formatJid(
		key?.participant || key?.participantAlt || key?.remoteJidAlt,
	);
	const [primary, fallback] = await utils.whatsapp.hydrateJidPair(
		formattedRemote,
		formattedAlt,
	);
	const candidates = new Set(
		[formattedRemote, formattedAlt, primary, fallback].filter(Boolean),
	);
	for (const remote of candidates) {
		const found = messageStore.get({ ...key, remoteJid: remote });
		if (found) {
			if (formattedRemote && remote && formattedRemote !== remote) {
				utils.whatsapp.migrateLegacyJid(formattedRemote, remote);
			}
			return found;
		}
	}
	return null;
};

const storeMessage = (message) => {
	if (!message?.key) return;
	const normalizedKey = {
		...message.key,
		remoteJid: utils.whatsapp.formatJid(message.key.remoteJid),
		participant:
			message.key.remoteJid === "status@broadcast"
				? directUser(message.key.participant ?? message.key.participantAlt)
				: utils.whatsapp.formatJid(
						message.key.participant || message.key.participantAlt,
					),
	};
	const normalizedMessage = { ...message, key: normalizedKey };
	messageStore.set(normalizedMessage);

	const serverId = normalizeBridgeMessageId(
		getNewsletterServerIdFromMessage(normalizedMessage),
	);
	if (
		isNewsletterJid(normalizedKey.remoteJid || "") &&
		serverId &&
		serverId !== normalizedKey.id
	) {
		messageStore.set({
			...normalizedMessage,
			key: {
				...normalizedKey,
				id: serverId,
			},
		});
	}
};

export {
	expandJidVariants,
	getStoredMessageWithJidFallback,
	selectPnJid,
	storeMessage,
	toBuffer,
};

// Preserve retry payloads even when an edit or revoke makes the Discord action unsafe.
export async function invalidateAction(key, edited = false) {
	if (!key?.id || !key.remoteJid || !state.lastMessages?.[key.id]) return;
	const chat = utils.whatsapp.formatJid(key.remoteJid);
	const alias = await localAlias(state.waClient, chat);
	for (const remoteJid of [chat, alias].filter(Boolean)) {
		const row = messageStore.get({ remoteJid, id: key.id });
		if (
			!row?.message ||
			row.key?.remoteJid !== remoteJid ||
			row.key.id !== key.id ||
			row.wa2dcActionInvalid
		)
			continue;
		const inner = normalizeMessageContent(row.message);
		if (edited && !interactiveMessageTypes.some((type) => inner?.[type]))
			continue;
		messageStore.set(
			{ ...row, wa2dcActionInvalid: true },
			{ preserveExpiry: true },
		);
	}
}
