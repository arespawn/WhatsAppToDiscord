import { randomUUID } from "node:crypto";
import { ApplicationCommandOptionType, MessageFlags } from "discord.js";
import { ExpiringCache } from "../../internal/expiringCache.js";
import {
	eventChoices,
	eventFor,
	getPollEncKey,
	getPollOptions,
	optionHash,
	pollFor,
	responseCode,
	selectableCount,
	selections,
} from "../../pollUtils.js";
import state from "../../state.js";
import {
	applyResponses,
	parentContent,
	saveParent,
	withParent,
} from "../../whatsapp/polls.js";
import {
	actionMessage,
	actionTarget,
	groupMembership,
	sendAction,
} from "../actionAccess.js";

const prompts = new ExpiringCache(120000);
const rejected =
	"This action is unavailable. Check your role and use a recent message from this linked chat.";
const stale =
	"This prompt is stale or the shared answer changed. Open the action again.";
const unsupported =
	"The options could not be verified. Check WhatsApp before voting.";
const row = (component) => [{ type: 1, components: [component] }];
const button = (id, label) => ({ type: 2, style: 2, custom_id: id, label });
const prompt = (i, data, content, component) => {
	const id = `wa-poll:${randomUUID()}`;
	prompts.set(id, { ...data, user: i.user.id, channel: i.channelId });
	return {
		content: content.slice(0, 2000),
		components: row({ ...component, custom_id: id }),
		allowedMentions: { parse: [] },
		flags: MessageFlags.SuppressEmbeds,
	};
};
export const sharedPollPost = (parent) => ({
	content: parentContent(parent).slice(0, 2000),
	components: [
		{
			type: 1,
			components: [
				button("wa-poll:vote", "Vote"),
				button("wa-poll:clear", "Clear vote"),
			],
		},
	],
	allowedMentions: { parse: [] },
	flags: MessageFlags.SuppressEmbeds,
});
const expired = (time) => Number(time) > 0 && Number(time) <= Date.now() / 1000;

async function executeAction(i, request) {
	const jid = await actionTarget(i);
	if (!jid || (request.jid && request.jid !== jid)) return rejected;
	// Use the mapping only to select the lock. Resolve the live message under it.
	const discordId = request.input?.trim().split("/").at(-1);
	const id = state.lastMessages?.[discordId];
	if (typeof id !== "string") return rejected;
	return withParent(id, async () => {
		const socket = state.waClient;
		if (jid.endsWith("@g.us")) {
			const metadata = await socket.groupMetadata(jid);
			const membership = groupMembership(metadata, socket.user);
			if (
				metadata.id !== jid ||
				metadata.suspended ||
				!membership ||
				(request.action === "add" &&
					metadata.announce &&
					membership !== "admin")
			)
				return rejected;
		}
		const parent = await actionMessage(i, jid, request.input);
		if (
			!parent ||
			socket !== state.waClient ||
			parent.key.id !== id ||
			(request.shared && !parent.wa2dcBotPoll)
		)
			return rejected;
		const { key } = parent;
		const messageSecret = getPollEncKey(parent);
		if (
			!messageSecret ||
			(jid.endsWith("@g.us") && !key.fromMe && !key.participant)
		)
			return rejected;
		const { action, input, confirmation, option, response } = request;
		const event = eventFor(parent);
		const poll = pollFor(parent);
		const own = event
			? parent.eventResponses?.find((u) => u.eventResponseMessageKey.fromMe)
			: parent.pollUpdates?.find((u) => u.pollUpdateMessageKey.fromMe);
		const snapshot = JSON.stringify([key, event ?? poll, own]);
		if (request.snapshot && snapshot !== request.snapshot) return stale;
		const pending = { action, input, jid, snapshot };
		const params = { key, messageSecret };
		const now = Math.max(Date.now(), Number(own?.senderTimestampMs ?? 0) + 1);
		if (action === "respond") {
			if (
				!event ||
				event.isCanceled ||
				expired(event.endTime || event.startTime) ||
				!Object.hasOwn(eventChoices, response)
			)
				return rejected;
			const previous = Object.values(eventChoices).find(
				(c) => c.value === responseCode(own),
			)?.label;
			const choice = eventChoices[response];
			if (!confirmation)
				return prompt(
					i,
					{ ...pending, confirmation: true, response },
					`Respond as the shared WhatsApp account to ${event.name || "this event"}? Previous response: ${previous ?? "unknown"}. New response: ${choice.label}.`,
					button("", `Confirm · ${choice.label}`),
				);
			const sent = await sendAction(jid, {
				eventResponse: { ...params, response },
			});
			if (!sent?.key?.id) return rejected;
			await applyResponses(parent, {
				eventResponses: [
					{
						eventResponseMessageKey: sent.key,
						response: { response: choice.value },
						senderTimestampMs: now,
					},
				],
			});
			return `Shared response sent: ${choice.label}.`;
		}
		if (!poll || expired(poll.endTime)) return rejected;
		const names = getPollOptions(poll);
		const hashes = names.map(optionHash);
		const votes = selections(own);
		const limit = selectableCount(poll);
		if (
			!Number.isInteger(limit) ||
			limit < 0 ||
			limit > names.length ||
			names.length < 2 ||
			new Set(names).size !== names.length ||
			names.some((n) => !n.trim()) ||
			parent.wa2dcUnknownOption ||
			[2, "IMAGE"].includes(poll.pollContentType) ||
			[1, "QUIZ"].includes(poll.pollType) ||
			parent.pollUpdates?.some((u) =>
				selections(u).some((h) => !hashes.includes(h)),
			)
		)
			return unsupported;
		if (action === "add") {
			if (!jid.endsWith("@g.us") || poll.allowAddOption !== true)
				return "Only group polls open to new choices accept additions.";
			if (!option || option.length > 255 || names.includes(option))
				return "Choose a new option of 1–255 characters.";
			const sent = await sendAction(jid, {
				addPollOption: { ...params, optionName: option },
			});
			if (!sent?.key?.id) return rejected;
			const before = parentContent(parent);
			parent.wa2dcOptions = [...(parent.wa2dcOptions ?? []), option];
			await saveParent(parent, before);
			return "Poll option sent to WhatsApp.";
		}
		const previous = votes.map((h) => names[hashes.indexOf(h)]).join(", ");
		const title = `You are voting as the shared WhatsApp account. Current vote: ${previous.slice(0, 650) || "none recorded"}.\n${(poll.name || "Poll").slice(0, 300)}`;
		const max = limit || names.length;
		if (action === "vote" && !request.indices) {
			if (names.length > 25)
				return "This poll has too many options for Discord. Vote on WhatsApp.";
			return prompt(i, { ...pending, select: true }, title, {
				type: 3,
				placeholder: "Select your vote",
				min_values: 1,
				max_values: max,
				options: names.map((name, index) => ({
					label: `${index + 1}. ${name}`.slice(0, 100),
					value: String(index),
				})),
			});
		}
		const indices = action === "clear" ? [] : request.indices;
		if (
			!Array.isArray(indices) ||
			indices.length > max ||
			new Set(indices).size !== indices.length ||
			indices.some((idx) => !/^\d+$/.test(idx) || !names[idx]) ||
			(action === "vote" && !indices.length)
		)
			return rejected;
		const selectedOptions = indices.map((index) => names[index]);
		if (!confirmation && (votes.length || action === "clear")) {
			const clear = action === "clear";
			const text = clear
				? "Clear the shared vote?"
				: `Replace the shared vote with ${selectedOptions.join(", ").slice(0, 850)}?`;
			return prompt(
				i,
				{ ...pending, confirmation: true, indices },
				`${title}\n${text}`,
				button("", clear ? "Confirm clear" : "Confirm replacement"),
			);
		}
		const sent = await sendAction(jid, {
			pollVote: { ...params, selectedOptions },
		});
		if (!sent?.key?.id) return rejected;
		await applyResponses(parent, {
			pollUpdates: [
				{
					pollUpdateMessageKey: sent.key,
					vote: { selectedOptions: selectedOptions.map(optionHash) },
					senderTimestampMs: Math.max(
						Number(sent.message?.pollUpdateMessage?.senderTimestampMs) || 0,
						now,
					),
				},
			],
		});
		return selectedOptions.length
			? "Shared vote sent to WhatsApp."
			: "Shared vote cleared.";
	});
}

async function safelyExecute(i, request) {
	try {
		return await executeAction(i, request);
	} catch {
		return "Could not confirm the action. Check WhatsApp before trying again.";
	}
}

export async function pollInteraction(i) {
	const shared = ["wa-poll:vote", "wa-poll:clear"].includes(i.customId);
	const data = shared
		? { shared: true, input: i.message.id, action: i.customId.split(":")[1] }
		: prompts.get(i.customId);
	const valid =
		shared || (data && data.user === i.user.id && data.channel === i.channelId);
	if (valid && !shared) prompts.delete(i.customId);
	await i.deferReply({ ephemeral: true });
	if (!valid) return i.editReply({ content: stale });
	if (data.select) {
		if (!Array.isArray(i.values)) return i.editReply({ content: stale });
		data.indices = i.values;
	}
	const result = await safelyExecute(i, data);
	await i.editReply(typeof result === "string" ? { content: result } : result);
}

const stringOption = (name, description) => ({
	type: ApplicationCommandOptionType.String,
	name,
	description,
	required: true,
});
function action(action, description, extra = []) {
	return {
		description,
		options: [
			stringOption("message", "Discord message ID or link in this chat."),
			...extra,
		],
		async execute(ctx) {
			return ctx.reply(
				await safelyExecute(ctx.interaction, {
					action,
					input: ctx.getStringOption("message"),
					response: ctx.getStringOption("response"),
					option: ctx.getStringOption("option")?.trim(),
				}),
			);
		},
	};
}
export const pollActions = {
	"poll vote": action("vote", "Choose the shared WhatsApp account's vote."),
	"poll clear": action(
		"clear",
		"Clear the shared WhatsApp vote after confirmation.",
	),
	"poll add": action("add", "Add an option to an open group poll.", [
		stringOption("option", "New poll option."),
	]),
	"event respond": action(
		"respond",
		"Respond to a WhatsApp event as the shared account.",
		[
			{
				...stringOption("response", "Shared response."),
				choices: Object.entries(eventChoices).map(
					([value, { label: name }]) => ({ name, value }),
				),
			},
		],
	),
};
