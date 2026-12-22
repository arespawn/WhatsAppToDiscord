import { ApplicationCommandOptionType } from "discord.js";
import messageStore from "../../messageStore.js";
import { waitForNewsletterAckError } from "../../newsletterBridge.js";
import state from "../../state.js";
import utils from "../../utils.js";
import { withParent } from "../../whatsapp/polls.js";
import {
	allowsDiscordToWhatsApp,
	allowsWhatsAppToDiscord,
} from "../../whatsapp/routing.js";
import { sendAction } from "../actionAccess.js";
import {
	isNewsletterJid,
	newsletterAckWaitMsForSentMessage,
} from "../newsletters.js";
import { PIN_DURATION_PRESETS } from "../targets.js";
import { sharedPollPost } from "./pollActions.js";

const pollsCommands = {
	poll: {
		description: "Create a WhatsApp poll in this channel.",
		options: [
			{
				name: "question",
				description: "Poll question/title.",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
			{
				name: "options",
				description: "Comma-separated options (min 2).",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
			{
				name: "select",
				description: "How many options can be selected. Use 0 for any number.",
				type: ApplicationCommandOptionType.Integer,
				required: false,
			},
			{
				name: "announcement",
				description: "Send as an announcement-group poll.",
				type: ApplicationCommandOptionType.Boolean,
				required: false,
			},
		],
		async execute(ctx) {
			const jid = utils.discord.channelIdToJid(ctx.channel?.id);
			if (!jid) {
				await ctx.reply(
					"This command only works in channels linked to WhatsApp chats.",
				);
				return;
			}
			const normalizedJid = utils.whatsapp.formatJid(jid) || jid;
			if (
				!allowsDiscordToWhatsApp() ||
				!utils.whatsapp.inWhitelist({ key: { remoteJid: normalizedJid } })
			) {
				return ctx.reply("Sending to this chat is disabled.");
			}
			const question = ctx.getStringOption("question")?.trim();
			const rawOptions = ctx.getStringOption("options") || "";
			const values = rawOptions
				.split(",")
				.map((opt) => opt.trim())
				.filter(Boolean);
			if (!question) {
				await ctx.reply("Please provide a poll question.");
				return;
			}
			if (values.length < 2) {
				await ctx.reply(
					"Please provide at least two poll options (comma-separated).",
				);
				return;
			}
			const selectableCount = ctx.getIntegerOption("select") ?? 1;
			if (selectableCount < 0 || selectableCount > values.length) {
				await ctx.reply(
					"Selectable count must be at least 0 and no more than the number of options.",
				);
				return;
			}
			const toAnnouncementGroup = Boolean(ctx.getBooleanOption("announcement"));
			const pollPayload = {
				poll: {
					name: question,
					values,
					selectableCount,
					toAnnouncementGroup,
				},
			};
			if (isNewsletterJid(normalizedJid)) {
				let interactiveError = null;
				let ackErrorCode = null;
				try {
					const sentInteractive = await state.waClient.sendMessage(
						normalizedJid,
						pollPayload,
					);
					messageStore.set(sentInteractive);
					const ackWaitMs = newsletterAckWaitMsForSentMessage(sentInteractive);
					ackErrorCode = await waitForNewsletterAckError(
						sentInteractive?.key?.id,
						ackWaitMs,
					);
					if (!ackErrorCode) {
						await ctx.reply("Interactive newsletter poll sent to WhatsApp!");
						return;
					}
				} catch (err) {
					interactiveError = err;
				}

				if (interactiveError) {
					state.logger?.warn?.(
						{ err: interactiveError, jid: normalizedJid },
						"Interactive newsletter poll failed; falling back to text poll",
					);
				} else {
					state.logger?.warn?.(
						{
							jid: normalizedJid,
							error: ackErrorCode,
						},
						"Interactive newsletter poll rejected by WhatsApp ack; falling back to text poll",
					);
				}
				const pollLines = [
					`📊 Poll: ${question}`,
					...values.map((value, index) => `${index + 1}. ${value}`),
					"",
					"(Newsletter fallback: interactive poll payload was not accepted by WhatsApp.)",
				];
				try {
					const sentFallback = await state.waClient.sendMessage(normalizedJid, {
						text: pollLines.join("\n"),
					});
					messageStore.set(sentFallback);
					if (interactiveError) {
						await ctx.reply(
							"Interactive newsletter poll failed, so WA2DC sent a text fallback poll.",
						);
					} else {
						await ctx.reply(
							`Interactive newsletter poll was rejected (ack ${ackErrorCode || "unknown"}), so WA2DC sent a text fallback poll.`,
						);
					}
				} catch (err) {
					state.logger?.error(
						{ err },
						"Failed to send newsletter poll fallback to WhatsApp",
					);
					await ctx.reply(
						"Interactive newsletter poll failed, and text fallback also failed. Please try again.",
					);
				}
				return;
			}
			if (values.length > 25 || new Set(values).size !== values.length)
				return ctx.reply("Choose up to 25 distinct options.");
			let sent;
			try {
				sent = await sendAction(normalizedJid, pollPayload);
				if (!sent?.key?.id) throw new Error("Missing message ID");
			} catch {
				return ctx.reply(
					"Could not confirm the send. Check WhatsApp before trying again.",
				);
			}
			if (allowsWhatsAppToDiscord()) {
				try {
					await withParent(sent.key.id, async () => {
						const parent = messageStore.get(sent.key) ?? sent;
						const post = await ctx.channel.send(sharedPollPost(parent));
						state.lastMessages[post.id] = sent.key.id;
						state.lastMessages[sent.key.id] = post.id;
						parent.wa2dcBotPoll = true;
						messageStore.set(parent);
					});
				} catch {
					return ctx.reply(
						"Poll sent to WhatsApp, but the Discord post could not be linked.",
					);
				}
			}
			await ctx.reply("Poll sent to WhatsApp!");
		},
	},
	setpinduration: {
		description: "Set the default pin duration for WhatsApp pins.",
		options: [
			{
				name: "duration",
				description: "How long pins last by default.",
				type: ApplicationCommandOptionType.String,
				required: true,
				choices: [
					{ name: "24 hours", value: "24h" },
					{ name: "7 days", value: "7d" },
					{ name: "30 days", value: "30d" },
				],
			},
		],
		async execute(ctx) {
			const choice = ctx.getStringOption("duration");
			const seconds = PIN_DURATION_PRESETS[choice];
			if (!seconds) {
				await ctx.reply("Invalid duration. Choose 24h, 7d, or 30d.");
				return;
			}
			state.settings.PinDurationSeconds = seconds;
			await ctx.reply(`Default pin duration set to ${choice}.`);
		},
	},
};

export { pollActions, pollInteraction } from "./pollActions.js";
export { pollsCommands };
