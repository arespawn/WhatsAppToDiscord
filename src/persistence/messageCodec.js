import { BufferJSON, normalizeMessageContent, proto } from "baileys";
import { getNewsletterServerIdFromMessage } from "../newsletterBridge.js";

export const week = 7 * 86400000;
export const direction = (key) =>
	typeof key.fromMe === "boolean" ? Number(key.fromMe) : -1;
export const lookup = (key) =>
	JSON.stringify([key.remoteJid, String(key.id), direction(key)]);
export function addresses(msg) {
	const { key } = msg;
	const id =
		key.remoteJid.endsWith("@newsletter") &&
		getNewsletterServerIdFromMessage(msg);
	return id && id !== key.id ? [key, { ...key, id }] : [key];
}
export function expiration(msg, limit) {
	const inner = normalizeMessageContent(msg.message);
	const context = Object.values(inner ?? {}).find(
		(value) => value?.contextInfo,
	)?.contextInfo;
	const timestamp = Number(msg.messageTimestamp);
	const hasTime = Number.isFinite(timestamp) && timestamp > 0;
	if (hasTime) limit = Math.min(limit, timestamp * 1000 + week);
	if (
		msg.key.remoteJid === "status@broadcast" ||
		msg.message?.groupStatusMessage ||
		msg.message?.groupStatusMessageV2 ||
		msg.groupStatus === true
	) {
		if (!hasTime) return 0;
		limit = Math.min(limit, (timestamp + 86400) * 1000);
	}
	for (const duration of [context?.expiration, msg.ephemeralDuration]) {
		if (duration == null || Number(duration) === 0) continue;
		const seconds = Number(duration);
		const start = Number(msg.ephemeralStartTimestamp) || timestamp;
		if (
			!Number.isSafeInteger(seconds) ||
			seconds < 0 ||
			!Number.isFinite(start) ||
			start <= 0
		)
			return 0;
		limit = Math.min(limit, (start + seconds) * 1000);
	}
	return limit;
}

function encode(body) {
	if (!body) return;
	const wire = proto.Message.encode(
		proto.Message.fromObject(
			typeof body === "string" ? { conversation: body } : body,
		),
	).finish();
	if (!wire.length && Object.keys(body).length)
		throw new Error("Unrecognized temporary message");
	return Buffer.from(wire).toString("base64");
}
function decode(body) {
	if (body == null) return;
	return proto.Message.toObject(
		proto.Message.decode(Buffer.from(body, "base64")),
		{ bytes: Buffer },
	);
}

// Encode the two protobuf bodies independently. BufferJSON preserves binary
// poll and event updates outside the schema. Encrypt the whole envelope.
export function encodeRow({ message, wa2dcEdit, ...meta }) {
	return JSON.stringify(
		{ original: encode(message), current: encode(wa2dcEdit), meta },
		BufferJSON.replacer,
	);
}
export function decodeRow(raw) {
	const { original, current, meta } = JSON.parse(raw, BufferJSON.reviver);
	const row = { ...meta };
	if (original != null) row.message = decode(original);
	if (current != null) row.wa2dcEdit = decode(current);
	return row;
}
export function putRow(db, msg, value, expiry, updated = Date.now()) {
	const key = lookup(msg.key);
	db.setMessageStore(key, value, expiry, updated);
	const insert = db._prepare(
		"INSERT OR REPLACE INTO wa2dc_message_aliases(chat,id,direction,cache_key,stamp,starred) VALUES(?,?,?,?,?,?)",
	);
	for (const address of addresses(msg))
		insert.run(
			address.remoteJid,
			String(address.id),
			direction(address),
			key,
			Number(msg.messageTimestamp) || Math.floor(updated / 1000),
			Number(!!msg.starred),
		);
	return key;
}

export function convertRow(row, data) {
	// beta.5 JSON.stringify used Node's numeric Buffer representation.
	const msg = JSON.parse(data, (key, value) => {
		if (value?.type === "Buffer" && Array.isArray(value.data)) {
			if (!value.data.every((n) => Number.isInteger(n) && n >= 0 && n <= 255))
				throw new Error("Invalid cached bytes");
			return Buffer.from(value.data);
		}
		return BufferJSON.reviver(key, value);
	});
	if (
		!msg?.key?.id ||
		!msg.key.remoteJid ||
		row.cache_key !== `${msg.key.remoteJid}|${msg.key.id}`
	)
		throw new Error("Invalid temporary message");
	const encoded = encodeRow(msg);
	const decoded = decodeRow(encoded);
	if (lookup(decoded.key) !== lookup(msg.key) || encodeRow(decoded) !== encoded)
		throw new Error("Message round trip failed");
	return { msg, encoded, expiry: expiration(msg, row.expires_at) };
}
