import { getAggregateVotesInPollMessage } from "baileys";
import { getKeyAuthor } from "baileys/lib/Utils/generics.js";
import { decryptPollVote } from "baileys/lib/Utils/process-message.js";
import { getPollEncKey } from "../pollUtils.js";
import state from "../state.js";
import utils from "../utils.js";
import {
	expandJidVariants,
	getStoredMessageWithJidFallback,
	selectPnJid,
	toBuffer,
} from "./messageStore.js";

const getPollCreation = (message = {}) =>
	message.pollCreationMessage ||
	message.pollCreationMessageV2 ||
	message.pollCreationMessageV3 ||
	message.pollCreationMessageV4;

const aggregatePoll = (pollMessage) => {
	if (!pollMessage) return [];
	const message = pollMessage.message || pollMessage;
	const pollUpdates = pollMessage.pollUpdates || [];
	return getAggregateVotesInPollMessage(
		{ message, pollUpdates },
		state.waClient?.user?.id,
	);
};

const formatPollForDiscord = (pollMessage) => {
	const poll = getPollCreation(pollMessage?.message || pollMessage);
	if (!poll) return null;
	const aggregates = aggregatePoll(pollMessage);
	const selectable = poll.selectableOptionsCount || poll.selectableCount;
	const lines = [`📊 Poll: ${poll.name || "Untitled poll"}`];
	if (selectable && selectable > 1) {
		lines.push(`Select up to ${selectable} options.`);
	}
	aggregates.forEach((entry, idx) => {
		const voters = (entry.voters || [])
			.map((jid) => utils.whatsapp.jidToName(utils.whatsapp.formatJid(jid)))
			.filter(Boolean);
		const voteLabel = voters.length
			? `${voters.length} vote${voters.length === 1 ? "" : "s"}: ${voters.join(", ")}`
			: "0 votes";
		lines.push(`${idx + 1}. ${entry.name || "Unknown"} — ${voteLabel}`);
	});
	if (!aggregates.length && Array.isArray(poll.options)) {
		poll.options.forEach((opt, idx) => {
			lines.push(`${idx + 1}. ${opt.optionName || "Option"}`);
		});
	}
	return lines.join("\n");
};

const handlePollUpdateMessage = async (client, rawMessage) => {
	const pollUpdate = rawMessage?.message?.pollUpdateMessage;
	const pollKey = pollUpdate?.pollCreationMessageKey;
	if (!pollUpdate || !pollKey) return false;

	const normalizedKey = {
		...pollKey,
		remoteJid: utils.whatsapp.formatJid(
			pollKey.remoteJid || rawMessage.key?.remoteJid,
		),
		participant: utils.whatsapp.formatJid(
			pollKey.participant || pollKey.participantAlt,
		),
	};
	const pollMessage = await getStoredMessageWithJidFallback(normalizedKey);
	if (!pollMessage) {
		state.logger?.warn(
			{ key: normalizedKey },
			"Received poll vote without cached poll message",
		);
		return false;
	}

	const pollEncKey = toBuffer(
		getPollEncKey(pollMessage.message || pollMessage),
	);
	if (!pollEncKey) {
		state.logger?.warn(
			{ key: normalizedKey },
			"Missing poll enc key for incoming poll update",
		);
		return false;
	}

	const meIdRaw = utils.whatsapp.formatJid(client?.user?.id);
	const [mePrimary, meFallback] = await utils.whatsapp.hydrateJidPair(meIdRaw);
	const meId = utils.whatsapp.formatJid(mePrimary || meFallback || meIdRaw);
	const creationKeyForAuth = {
		...pollUpdate.pollCreationMessageKey,
		remoteJid: utils.whatsapp.formatJid(
			pollUpdate.pollCreationMessageKey?.remoteJid ||
				pollMessage.key?.remoteJid,
		),
		participant: utils.whatsapp.formatJid(
			pollUpdate.pollCreationMessageKey?.participant,
		),
	};
	const pollCreatorJid = pollUpdate.pollCreationMessageKey?.fromMe
		? meId
		: getKeyAuthor(creationKeyForAuth, meId);
	const voterPn = selectPnJid(
		[
			rawMessage.key?.participant,
			rawMessage.key?.remoteJid,
			pollUpdate.pollCreationMessageKey?.remoteJid,
			pollMessage.key?.remoteJid,
			pollMessage.key?.remoteJidAlt,
		].map(utils.whatsapp.formatJid),
	);
	const voterJid = voterPn || getKeyAuthor(rawMessage.key, meId);

	const encPayload = toBuffer(pollUpdate.vote?.encPayload);
	const encIv = toBuffer(pollUpdate.vote?.encIv);
	if (!encPayload || !encIv) {
		state.logger?.warn(
			{ key: normalizedKey },
			"Missing poll vote payload bytes",
		);
		return false;
	}

	const baseCreatorCandidates = [
		pollCreatorJid,
		utils.whatsapp.formatJid(pollUpdate.pollCreationMessageKey?.participant),
		utils.whatsapp.formatJid(pollUpdate.pollCreationMessageKey?.remoteJidAlt),
		utils.whatsapp.formatJid(pollMessage.key?.remoteJidAlt),
		utils.whatsapp.formatJid(pollMessage.key?.remoteJid),
	].filter(Boolean);
	const baseVoterCandidates = [
		voterJid,
		selectPnJid(
			[
				rawMessage.key?.remoteJidAlt,
				pollUpdate.pollCreationMessageKey?.remoteJidAlt,
				pollMessage.key?.remoteJidAlt,
			].map(utils.whatsapp.formatJid),
		),
		utils.whatsapp.formatJid(rawMessage.key?.remoteJidAlt),
		utils.whatsapp.formatJid(rawMessage.key?.participant),
	].filter(Boolean);

	const creatorCandidates = (
		await Promise.all(baseCreatorCandidates.map(expandJidVariants))
	)
		.flat()
		.filter(Boolean);
	const voterCandidates = (
		await Promise.all(baseVoterCandidates.map(expandJidVariants))
	)
		.flat()
		.filter(Boolean);

	let voteMsg = null;
	let usedCreator = null;
	let usedVoter = null;
	const pollMsgId =
		pollUpdate.pollCreationMessageKey?.id ||
		(pollMessage.key || normalizedKey).id;

	for (const creator of creatorCandidates) {
		for (const voter of voterCandidates) {
			try {
				voteMsg = decryptPollVote(
					{ encPayload, encIv },
					{
						pollEncKey,
						pollCreatorJid: creator,
						pollMsgId,
						voterJid: voter,
					},
				);
				usedCreator = creator;
				usedVoter = voter;
				break;
			} catch (_err) {}
		}
		if (voteMsg) break;
	}

	state.logger?.info(
		{
			key: normalizedKey,
			pollCreationKey: pollUpdate.pollCreationMessageKey,
			pollMessageKey: pollMessage?.key,
			pollCreatorCandidates: creatorCandidates,
			pollVoterCandidates: voterCandidates,
			pollCreatorJid,
			voterJid,
			usedCreator,
			usedVoter,
			encKeyLen: pollEncKey?.length,
			encPayloadLen: encPayload?.length,
			encIvLen: encIv?.length,
			success: !!voteMsg,
		},
		"Poll vote debug",
	);

	if (!voteMsg) {
		state.logger?.warn({ pollMsgId }, "Failed to decrypt poll vote");
		return false;
	}

	const update = {
		pollUpdateMessageKey: rawMessage.key,
		vote: voteMsg,
		senderTimestampMs: Number(pollUpdate.senderTimestampMs) || Date.now(),
	};

	client.ev.emit("messages.update", [
		{ key: normalizedKey, update: { pollUpdates: [update] } },
	]);
	state.logger?.info(
		{
			pollCreationKey: normalizedKey,
			pollCreatorJid: usedCreator,
			voterJid: usedVoter,
			senderTimestampMs: update.senderTimestampMs,
		},
		"Poll vote decrypted",
	);
	return true;
};

export { formatPollForDiscord, getPollCreation, handlePollUpdateMessage };
