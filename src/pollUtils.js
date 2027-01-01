import { createHash } from "node:crypto";
import {
	getPollCreationMessage,
	normalizeMessageContent,
	proto,
} from "baileys";
import { formatLocation } from "./whatsapp/interactive.js";

export function getPollCreation(message) {
	const poll = getPollCreationMessage(message);
	if (poll) return poll;
	// Old rows stored V4 directly rather than in a FutureProofMessage.
	const legacy = message?.pollCreationMessageV4;
	if (!legacy?.message && Array.isArray(legacy?.options)) return legacy;
}

export const pollFor = (parent) => {
	const poll = getPollCreation(parent.wa2dcEdit ?? parent.message);
	if (!poll || !parent.wa2dcOptions?.length) return poll;
	return {
		...poll,
		options: [
			...(poll.options ?? []),
			...parent.wa2dcOptions
				.filter((name) => !poll.options?.some((o) => o.optionName === name))
				.map((optionName) => ({ optionName })),
		],
	};
};
export const eventFor = (parent) =>
	normalizeMessageContent(parent.wa2dcEdit ?? parent.message)?.eventMessage;
export const selectableCount = (poll) =>
	poll.selectableOptionsCount ?? poll.selectableCount ?? 1;
export const getPollOptions = (poll) =>
	Array.isArray(poll?.options)
		? poll.options.map((opt) => opt?.optionName || "")
		: [];

// protobuf JSON may be base64, Buffer JSON, or a plain object with numeric keys.
export const bytes32 = (value) => {
	if (!value) return null;
	if (typeof value === "string") {
		if (!/^[A-Za-z0-9+/]{43}=?$/.test(value)) return null;
		return Buffer.from(value, "base64");
	}
	if (value.type === "Buffer") value = value.data;
	if (!value || typeof value !== "object" || Object.keys(value).length !== 32)
		return null;
	const bytes = Array.from({ length: 32 }, (_, i) => value[i]);
	return bytes.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)
		? Buffer.from(bytes)
		: null;
};
export const getPollEncKey = (parent = {}) => {
	const message = parent.message ?? parent;
	const poll = getPollCreation(message);
	return (
		[
			message.messageContextInfo?.messageSecret,
			message.pollCreationMessageV4?.message?.messageContextInfo?.messageSecret,
			poll?.contextInfo?.messageSecret,
			message.contextInfo?.messageSecret,
			poll?.encKey,
		]
			.map(bytes32)
			.find(Boolean) ?? null
	);
};
export const withPollSecret = (message) => {
	if (
		!message ||
		(!normalizeMessageContent(message)?.eventMessage &&
			!getPollCreation(message))
	)
		return message;
	const messageSecret = getPollEncKey(message);
	return messageSecret
		? {
				...message,
				messageContextInfo: { ...message.messageContextInfo, messageSecret },
			}
		: message;
};
export const optionHash = (name) =>
	createHash("sha256").update(name).digest("base64");
export const selections = (update) =>
	(update?.vote?.selectedOptions ?? []).map((hash) =>
		bytes32(hash)?.toString("base64"),
	);
export const eventChoices = {
	going: {
		label: "Going",
		value: proto.Message.EventResponseMessage.EventResponseType.GOING,
	},
	maybe: {
		label: "Maybe",
		value: proto.Message.EventResponseMessage.EventResponseType.MAYBE,
	},
	notGoing: {
		label: "Not going",
		value: proto.Message.EventResponseMessage.EventResponseType.NOT_GOING,
	},
};
// Protobuf serializes the numeric response enum by name in the message store.
export function responseCode(entry) {
	const value = (entry?.response ?? entry?.eventResponseMessage)?.response;
	return typeof value === "string"
		? proto.Message.EventResponseMessage.EventResponseType[value]
		: value;
}
export const formatEvent = (event, eventResponses = []) => {
	const lines = [
		`📅 ${event.isCanceled ? "Cancelled · " : ""}${event.name || "WhatsApp event"}`,
	];
	for (const [label, time] of [
		["Starts", event.startTime],
		["Ends", event.endTime],
	]) {
		if (Number.isSafeInteger(Number(time)) && Number(time) > 0)
			lines.push(`${label} <t:${Number(time)}:F>`);
	}
	if (event.location) lines.push(formatLocation(event.location));
	const responses = eventResponses.map(responseCode);
	lines.push(
		Object.values(eventChoices)
			.map(
				({ label, value }) =>
					`${label}: ${responses.filter((code) => code === value).length}`,
			)
			.join(" · "),
	);
	if (event.description) lines.push(event.description);
	return lines.join("\n");
};
