import {
	updateMessageWithEventResponse,
	updateMessageWithPollAddOption,
	updateMessageWithPollUpdate,
} from "baileys";
import { getFutureProofMessage } from "baileys/lib/Utils/future-proof-message.js";
import { directUser, localAlias } from "../internal/directUser.js";
import messageStore from "../messageStore.js";
import {
	eventFor,
	formatEvent,
	getPollOptions,
	optionHash,
	pollFor,
	responseCode,
	selectableCount,
	selections,
} from "../pollUtils.js";
import state from "../state.js";
import utils from "../utils.js";
import { deleted, verifiedOriginal } from "./messageStore.js";
import { allowsWhatsAppToDiscord } from "./routing.js";

const pending = new Map();
// Serialize native updates and Discord sends, including concurrent confirmations.
export async function withParent(id, run) {
	const next = (pending.get(id) ?? Promise.resolve()).catch(() => {}).then(run);
	pending.set(id, next);
	try {
		return await next;
	} finally {
		if (pending.get(id) === next) pending.delete(id);
	}
}

export function formatPollForDiscord(parent) {
	const poll = pollFor(parent);
	if (!poll) return null;
	const names = getPollOptions(poll);
	const counts = names.map(() => []);
	const images = [2, "IMAGE"].includes(poll.pollContentType);
	const hashes = names.map((name, i) => {
		const hash = poll.options[i].optionHash;
		if (!images) return optionHash(name);
		return /^[a-f0-9]{64}$/i.test(hash)
			? Buffer.from(hash, "hex").toString("base64")
			: null;
	});
	let unknown = parent.wa2dcUnknownOption;
	for (const update of parent.pollUpdates ?? []) {
		const key = update.pollUpdateMessageKey;
		const jid = key.fromMe
			? state.waClient?.user?.id
			: (key.participant ?? key.remoteJid);
		for (const hash of new Set(selections(update))) {
			const idx = hashes.indexOf(hash);
			if (idx < 0) unknown = true;
			else counts[idx].push(jid);
		}
	}
	const lines = [`📊 Poll: ${poll.name || "Untitled poll"}`];
	if (unknown)
		lines.push(
			"Some options could not be verified. Check WhatsApp before voting.",
		);
	const limit = selectableCount(poll);
	if (limit !== 1)
		lines.push(
			limit === 0
				? "Select any number of options."
				: `Select up to ${limit} options.`,
		);
	names.forEach((name, i) => {
		const voters = poll.hideParticipantName
			? []
			: counts[i]
					.filter(Boolean)
					.map((jid) => utils.whatsapp.jidToName(utils.whatsapp.formatJid(jid)))
					.filter(Boolean);
		const count = counts[i].length;
		lines.push(
			`${i + 1}. ${name || "Unknown"} — ${count} vote${count === 1 ? "" : "s"}${voters.length ? `: ${voters.join(", ")}` : ""}`,
		);
	});
	return lines.join("\n");
}

export const parentContent = (parent) =>
	eventFor(parent)
		? formatEvent(eventFor(parent), parent.eventResponses)
		: formatPollForDiscord(parent);

async function lookupParent(key) {
	const row = await verifiedOriginal(key);
	if (
		row &&
		!row.wa2dcActionInvalid &&
		utils.whatsapp.inWhitelist(row) &&
		(pollFor(row) || eventFor(row))
	)
		return row;
}

function authorIds(key) {
	if (key.fromMe) return ["me"];
	const grouped = key.remoteJid.endsWith("@g.us");
	return (
		grouped
			? [key.participant, key.participantAlt]
			: [key.remoteJid, key.remoteJidAlt]
	)
		.map(directUser)
		.filter(Boolean);
}
async function recordResponse(parent, response, isEvent) {
	const list = isEvent ? "eventResponses" : "pollUpdates";
	const field = isEvent ? "eventResponseMessageKey" : "pollUpdateMessageKey";
	const key = response[field];
	if (!key?.id || !key.remoteJid || typeof key.fromMe !== "boolean")
		return false;
	if (
		key.remoteJid !== parent.key.remoteJid &&
		(await localAlias(state.waClient, key.remoteJid)) !== parent.key.remoteJid
	)
		return false;
	const ids = authorIds(key);
	if (!ids.length) return false;
	const alias = await localAlias(state.waClient, ids[0]);
	if (alias) ids.push(alias);
	const entries = parent[list] ?? [];
	const prior = entries.filter((entry) =>
		authorIds(entry[field]).some((id) => ids.includes(id)),
	);
	const timestamp = Number(
		response.senderTimestampMs ?? response.response?.timestampMs,
	);
	if (
		!Number.isSafeInteger(timestamp) ||
		timestamp <= 0 ||
		prior.some(
			(entry) =>
				entry[field].id === key.id ||
				Number(entry.senderTimestampMs) >= timestamp,
		)
	)
		return false;
	if (isEvent) {
		const value = responseCode(response);
		if (![0, 1, 2, 3].includes(value)) return false;
	} else if (
		!Array.isArray(response.vote?.selectedOptions) ||
		selections(response).some((hash) => !hash)
	)
		return false;
	// Keep empty votes as tombstones and retain both addresses across PN/LID changes.
	const storedKey = { ...key };
	if (!key.fromMe) {
		const grouped = key.remoteJid.endsWith("@g.us");
		storedKey[grouped ? "participantAlt" : "remoteJidAlt"] = [
			...ids,
			...prior.flatMap((entry) => authorIds(entry[field])),
		].find((id) => id !== ids[0]);
	}
	const stored = {
		...response,
		[field]: storedKey,
		senderTimestampMs: timestamp,
	};
	if (!isEvent) stored.vote = { selectedOptions: selections(response) };
	parent[list] = entries.filter((entry) => !prior.includes(entry));
	if (isEvent) updateMessageWithEventResponse(parent, stored);
	else {
		updateMessageWithPollUpdate(parent, stored);
		// Native aggregation removes withdrawals. Keep their clock so an older
		// vote cannot reappear after reconnect or a PN/LID switch.
		if (!stored.vote.selectedOptions.length) parent.pollUpdates.push(stored);
	}
	return true;
}

function editablePoll(parent) {
	const message = { ...(parent.wa2dcEdit ?? parent.message) };
	let cursor = message;
	for (let depth = 0; depth < 5; depth++) {
		const wrapper = getFutureProofMessage(cursor);
		if (!wrapper?.message) break;
		const field = Object.keys(cursor).find((key) => cursor[key] === wrapper);
		cursor[field] = { ...wrapper, message: { ...wrapper.message } };
		cursor = cursor[field].message;
	}
	const poll = pollFor({ message });
	const field = Object.keys(cursor).find((key) => cursor[key] === poll);
	if (!field) return;
	cursor[field] = { ...poll, options: [...(poll.options ?? [])] };
	return message;
}

export async function saveParent(parent, previous) {
	if (deleted(parent.key, parent.messageTimestamp)) return;
	if (parent.wa2dcOptions?.length) {
		const message = editablePoll(parent);
		if (message) {
			for (const optionName of parent.wa2dcOptions)
				updateMessageWithPollAddOption(
					{ message },
					{ addOption: { optionName } },
				);
			parent.wa2dcEdit = message;
			delete parent.wa2dcOptions;
		}
	}
	messageStore.set(parent, { preserveExpiry: true });
	await emitParentEdit(parent, previous);
}

// Responses can arrive during profile lookup or the initial webhook request.
// Serialize the mapping with updates so each change is shown exactly once.
export function linkParent(key, discordId, postedContent) {
	return withParent(key.id, async () => {
		if (deleted(key)) return;
		state.lastMessages[key.id] = discordId;
		state.lastMessages[discordId] = key.id;
		const parent = await lookupParent(key);
		if (parent) await emitParentEdit(parent, postedContent);
	});
}

async function emitParentEdit(parent, previous) {
	const content = parentContent(parent);
	if (!content || content === previous || !allowsWhatsAppToDiscord()) return;
	const id = parent.key.id;
	if (
		typeof state.lastMessages?.[id] !== "string" ||
		state.lastMessages[state.lastMessages[id]] !== id
	)
		return;
	const channelJid = await utils.whatsapp.getChannelJid(parent);
	if (!channelJid) return;
	const name = await utils.whatsapp.getSenderName(parent);
	if (deleted(parent.key, parent.messageTimestamp)) return;
	state.dcClient.emit("whatsappMessage", {
		id,
		channelJid,
		content,
		isGroup: utils.whatsapp.isGroup(parent),
		name,
		isEdit: true,
		isPoll: !!pollFor(parent),
		isEvent: !!eventFor(parent),
		suppressEmbeds: true,
		botPoll: parent.wa2dcBotPoll,
	});
}

export async function applyResponses(parent, update) {
	const isEvent = !!eventFor(parent);
	const entries = isEvent ? update.eventResponses : update.pollUpdates;
	if (!Array.isArray(entries)) return;
	const before = parentContent(parent);
	let changed = false;
	for (const entry of entries) {
		if (await recordResponse(parent, entry, isEvent)) changed = true;
	}
	if (changed) await saveParent(parent, before);
}
export function receiveResponses(key, update) {
	return withParent(key?.id, async () => {
		const parent = await lookupParent(key);
		if (parent) await applyResponses(parent, update);
	});
}

export function receiveOption(key, option) {
	return withParent(key?.id, async () => {
		const target = option?.pollCreationMessageKey;
		const name = option?.addOption?.optionName;
		if (
			!key?.remoteJid?.endsWith("@g.us") ||
			target?.id !== key.id ||
			target?.remoteJid !== key.remoteJid ||
			target.fromMe !== key.fromMe ||
			typeof name !== "string" ||
			!name.trim() ||
			name.length > 255
		)
			return;
		const parent = await lookupParent(key);
		const poll = parent && pollFor(parent);
		// messages.update identifies the poll, not the adding device. A secret
		// alone cannot establish creator privileges on a closed poll.
		if (
			poll?.allowAddOption !== true ||
			getPollOptions(poll).includes(name) ||
			!(await verifiedOriginal(target))
		)
			return;
		if (
			[2, "IMAGE"].includes(poll.pollContentType) &&
			!/^[a-f0-9]{64}$/i.test(option.addOption.optionHash)
		)
			return;
		const before = parentContent(parent);
		// The Baileys helper mutates poll.options. Do not share that array with
		// the retry copy, or clone protobuf Long instances into plain objects.
		const message = editablePoll(parent);
		if (!message) return;
		updateMessageWithPollAddOption({ message }, option);
		parent.wa2dcEdit = message;
		await saveParent(parent, before);
	});
}
