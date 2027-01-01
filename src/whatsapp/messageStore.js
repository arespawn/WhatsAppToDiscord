import { AsyncLocalStorage } from "node:async_hooks";
import { normalizeMessageContent } from "baileys";
import { directUser, localAlias } from "../internal/directUser.js";
import messageStore from "../messageStore.js";
import {
	getNewsletterServerIdFromMessage,
	isNewsletterJid,
	normalizeBridgeMessageId,
} from "../newsletterBridge.js";
import { expiration, week } from "../persistence/messageCodec.js";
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

export function deleted(key, messageTimestamp) {
	return (
		!!key?.id &&
		!!key.remoteJid &&
		messageStore.isDeleted(
			messageTimestamp == null ? key : { ...key, messageTimestamp },
		)
	);
}

// A participant identifies an author, never another chat to search.
const getStoredMessageWithJidFallback = async (key = {}) => {
	if (!key?.remoteJid || !key.id) return null;
	const chat = directUser(key.remoteJid) ?? key.remoteJid;
	const lookup = (remoteJid) => {
		const candidate = { remoteJid, id: key.id, fromMe: key.fromMe };
		const row = messageStore.get(candidate);
		if (
			!row?.message ||
			row.key?.remoteJid !== remoteJid ||
			(row.key.id !== key.id &&
				!(
					isNewsletterJid(remoteJid) &&
					getNewsletterServerIdFromMessage(row) === key.id
				)) ||
			(typeof key.fromMe === "boolean" && row.key.fromMe !== key.fromMe) ||
			deleted(row.key, row.messageTimestamp)
		)
			return null;
		return row;
	};
	if (deleted({ ...key, remoteJid: chat })) return null;
	const exact = lookup(chat);
	if (exact) return exact;
	const alias = await localAlias(state.waClient, chat);
	return alias ? lookup(alias) : null;
};

// Match against the stored sender or a verified local mapping. A claimed
// alternate on an incoming edit cannot grant access to another author's row.
export async function verifiedOriginal(key) {
	if (typeof key?.fromMe !== "boolean") return;
	const row = await getStoredMessageWithJidFallback(key);
	if (!row) return;
	if (!key.fromMe && /@(g\.us|broadcast)$/.test(row.key.remoteJid)) {
		const author = directUser(row.key.participant ?? row.participant);
		const sender = directUser(key.participant);
		if (
			!author ||
			!sender ||
			(sender !== author &&
				sender !== directUser(row.key.participantAlt) &&
				sender !== (await localAlias(state.waClient, author)))
		)
			return;
	}
	return row;
}

const tracked = new WeakSet();
// Baileys adds to its own cache after sending, even for calls to relayMessage
// which never produce a bridge upsert. Carry the send start through that await.
export function trackRetryCache(client) {
	const manager = client.messageRetryManager;
	if (!manager?.addRecentMessage || tracked.has(manager)) return;
	tracked.add(manager);
	const sends = new AsyncLocalStorage();
	for (const name of ["sendMessage", "relayMessage"]) {
		const send = client[name];
		if (!send) continue;
		client[name] = function (...args) {
			return sends.run(sends.getStore() ?? Math.floor(Date.now() / 1000), () =>
				send.apply(this, args),
			);
		};
	}
	const read = manager.getRecentMessage;
	if (read)
		manager.getRecentMessage = function (remoteJid, id) {
			const entry = read.call(this, remoteJid, id);
			if (!entry) return;
			const key = { remoteJid, id, fromMe: true };
			const timestamp = Math.floor(entry.timestamp / 1000);
			const deadline = expiration(
				{
					key,
					message: entry.message,
					messageTimestamp: timestamp,
					groupStatus: entry.groupStatus,
				},
				messageStore.retryExpiry(key),
			);
			if (deleted(key, timestamp) || deadline <= Date.now()) {
				this.deleteRecentMessage(remoteJid, id);
				return;
			}
			return entry;
		};
	const add = manager.addRecentMessage;
	manager.addRecentMessage = function (remoteJid, id, ...args) {
		const key = { remoteJid, id, fromMe: true };
		const timestamp = sends.getStore() ?? Math.floor(Date.now() / 1000);
		if (deleted(key, timestamp)) return this.deleteRecentMessage(remoteJid, id);
		const deadline = expiration(
			{
				key,
				message: args[0],
				messageTimestamp: timestamp,
				groupStatus: args[1]?.groupStatus,
			},
			messageStore.retryExpiry(key),
		);
		messageStore.trackSent(key, timestamp, deadline);
		// This cache has no requester argument. Force Status retries through
		// the socket's audience-checked getMessage callback.
		if (remoteJid === "status@broadcast" || deadline <= Date.now())
			return this.deleteRecentMessage(remoteJid, id);
		return add.call(this, remoteJid, id, ...args);
	};
}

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
	if (
		!normalizedKey.id ||
		!normalizedKey.remoteJid ||
		deleted(normalizedKey, message.messageTimestamp)
	)
		return;
	const serverId = normalizeBridgeMessageId(
		getNewsletterServerIdFromMessage(message),
	);
	if (serverId && isNewsletterJid(normalizedKey.remoteJid))
		normalizedKey.server_id = serverId;
	// The store indexes newsletter aliases alongside one immutable original.
	const previous = messageStore.get(normalizedKey);
	if (previous?.message) {
		const deadline = expiration(message, Date.now() + week);
		const addAlias =
			serverId &&
			isNewsletterJid(normalizedKey.remoteJid) &&
			previous.key.server_id !== serverId;
		if (addAlias || deadline < messageStore.retryExpiry(normalizedKey))
			return messageStore.set(
				addAlias
					? { ...previous, key: { ...previous.key, server_id: serverId } }
					: previous,
				{ preserveExpiry: true, deadline },
			);
		return previous;
	}
	return messageStore.set({ ...message, key: normalizedKey });
};

// The transport already submitted this message. A local failure must never
// turn into a second send, even if the caller has a media or poll fallback.
export function saveSentMessage(message) {
	try {
		if (storeMessage(message) !== null) return;
	} catch {
		// Avoid logging message bodies or storage errors containing payloads.
	}
	state.logger?.warn?.(
		"Could not cache a submitted WhatsApp message for retries",
	);
}

export {
	expandJidVariants,
	getStoredMessageWithJidFallback,
	selectPnJid,
	storeMessage,
	toBuffer,
};

// A choice edited on WhatsApp cannot safely be submitted from the old Discord card.
export async function invalidateAction(key, edited = false) {
	const row = await verifiedOriginal(key);
	if (!row || row.wa2dcActionInvalid || deleted(row.key, row.messageTimestamp))
		return;
	const inner = normalizeMessageContent(row.message);
	if (edited && !interactiveMessageTypes.some((type) => inner?.[type])) return;
	messageStore.set(
		{ ...row, wa2dcActionInvalid: true },
		{ preserveExpiry: true },
	);
}
