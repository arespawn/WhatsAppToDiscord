import { decryptMessageAddon, getMessageAddonKind } from "baileys";
import { directUser, localAlias } from "../internal/directUser.js";
import messageStore from "../messageStore.js";
import {
	eventFor,
	formatEvent,
	getPollCreation,
	getPollEncKey,
	getPollOptions,
	optionHash,
	pollFor,
	responseCode,
	selectableCount,
	selections,
} from "../pollUtils.js";
import state from "../state.js";
import utils from "../utils.js";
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
	const hashes = names.map(optionHash);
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
	if (!key?.id || !key.remoteJid || typeof key.fromMe !== "boolean") return;
	const chat = utils.whatsapp.formatJid(key.remoteJid);
	const alias = await localAlias(state.waClient, chat);
	for (const remoteJid of [chat, alias].filter(Boolean)) {
		const row = messageStore.get({ remoteJid, id: key.id });
		if (!row) continue;
		if (
			row.wa2dcActionInvalid ||
			row.key?.fromMe !== key.fromMe ||
			row.key?.remoteJid !== remoteJid ||
			row.key.id !== key.id ||
			!utils.whatsapp.inWhitelist(row)
		)
			return;
		if (!row.key.fromMe && remoteJid.endsWith("@g.us")) {
			const author = directUser(row.key.participant);
			if (
				!author ||
				!key.participant ||
				![
					author,
					directUser(row.key.participantAlt),
					await localAlias(state.waClient, author),
				]
					.filter(Boolean)
					.includes(directUser(key.participant))
			)
				return;
		}
		if (pollFor(row) || eventFor(row)) return row;
	}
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
	const prev = entries.find((entry) =>
		authorIds(entry[field]).some((id) => ids.includes(id)),
	);
	const timestamp = Number(response.senderTimestampMs);
	if (
		!Number.isSafeInteger(timestamp) ||
		timestamp <= 0 ||
		prev?.[field].id === key.id ||
		Number(prev?.senderTimestampMs) >= timestamp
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
	if (!key.fromMe && key.remoteJid.endsWith("@g.us")) {
		storedKey.participantAlt = [
			...ids,
			...(prev ? authorIds(prev[field]) : []),
		].find((id) => id !== directUser(key.participant));
	}
	const stored = {
		...response,
		[field]: storedKey,
		senderTimestampMs: timestamp,
	};
	if (!isEvent) stored.vote = { selectedOptions: selections(response) };
	parent[list] = entries.filter((entry) => entry !== prev);
	parent[list].push(stored);
	return true;
}

export async function saveParent(parent, previous) {
	messageStore.set(parent, { preserveExpiry: true });
	await emitParentEdit(parent, previous);
}

// Responses can arrive during profile lookup or the initial webhook request.
// Serialize the mapping with updates so each change is shown exactly once.
export function linkParent(key, discordId, postedContent) {
	return withParent(key.id, async () => {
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
	state.dcClient.emit("whatsappMessage", {
		id,
		channelJid,
		content,
		isGroup: utils.whatsapp.isGroup(parent),
		name: await utils.whatsapp.getSenderName(parent),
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

export async function receiveOption(raw) {
	if (getMessageAddonKind(raw.message) !== "pollAddOption") return false;
	const target = raw.message.secretEncryptedMessage?.targetMessageKey;
	if (
		!target?.remoteJid?.endsWith("@g.us") ||
		target.remoteJid !== raw.key.remoteJid
	)
		return true;
	await withParent(target.id, async () => {
		const parent = await lookupParent(target);
		if (!parent || pollFor(parent)?.allowAddOption !== true) return;
		const before = parentContent(parent);
		const decoded = await decryptMessageAddon(raw, {
			me: state.waClient.user,
			lidMapping: state.waClient.signalRepository?.lidMapping,
			getParent: async () => ({ messageSecret: getPollEncKey(parent) }),
		});
		const option = decoded.ok && decoded.message?.pollAddOptionMessage;
		const name = option?.addOption?.optionName;
		if (
			!name?.trim() ||
			name.length > 255 ||
			option.pollCreationMessageKey?.id !== target.id ||
			option.pollCreationMessageKey.remoteJid !== target.remoteJid
		) {
			parent.wa2dcUnknownOption = true;
		} else if (!getPollOptions(pollFor(parent)).includes(name)) {
			parent.wa2dcOptions = [...(parent.wa2dcOptions ?? []), name];
		} else return;
		await saveParent(parent, before);
	});
	return true;
}
export async function receiveParentEdit(key, update) {
	const body = update.message?.editedMessage?.message;
	const edit = body?.protocolMessage?.editedMessage ?? body;
	if (!edit || (!edit.eventMessage && !getPollCreation(edit))) return false;
	const target = body.protocolMessage?.key ?? key;
	if (target.remoteJid !== key.remoteJid) return true;
	await withParent(target.id, async () => {
		const parent = await lookupParent(target);
		if (!parent || !!eventFor(parent) !== !!edit.eventMessage) return;
		const timestamp = Number(update.messageTimestamp);
		if (!Number.isFinite(timestamp) || timestamp < (parent.wa2dcEditTime ?? 0))
			return;
		const before = parentContent(parent);
		parent.wa2dcEdit = edit;
		parent.wa2dcEditTime = timestamp;
		await saveParent(parent, before);
	});
	return true;
}
