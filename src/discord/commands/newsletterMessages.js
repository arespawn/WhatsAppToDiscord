import { ApplicationCommandOptionType } from "discord.js";
import { getChatTargetChannelId } from "../../chatLinks.js";
import messageStore from "../../messageStore.js";
import {
	getNewsletterAckError,
	getNewsletterMessageDebug,
	getPendingNewsletterSend,
	isLikelyNewsletterServerId,
	normalizeBridgeMessageId,
	resolveNewsletterServerIdForDiscordMessage,
} from "../../newsletterBridge.js";
import state from "../../state.js";
import utils from "../../utils.js";
import {
	collectMappedWhatsAppIdsForDiscordMessage,
	extractNewsletterInviteFromMetadata,
	formatJsonForReply,
	formatNewsletterJidForReply,
	parseNewsletterTextValue,
	requireNewsletterMethod,
	resolveNewsletterJidForDebug,
	resolveNewsletterJidFromCommand,
} from "../newsletters.js";

const newsletterMessagesCommands = {
	newslettermessages: {
		description: "Fetch recent messages from a newsletter.",
		options: [
			{
				name: "jid",
				description:
					"Target newsletter JID (optional if this channel is linked).",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
			{
				name: "count",
				description: "How many messages to fetch (1-50, default 10).",
				type: ApplicationCommandOptionType.Integer,
				required: false,
			},
			{
				name: "before",
				description: "Optional upper timestamp bound (unix seconds).",
				type: ApplicationCommandOptionType.Number,
				required: false,
			},
			{
				name: "after",
				description: "Optional lower timestamp bound (unix seconds).",
				type: ApplicationCommandOptionType.Number,
				required: false,
			},
		],
		async execute(ctx) {
			const fetchMessages = await requireNewsletterMethod(
				ctx,
				"newsletterFetchMessages",
			);
			if (!fetchMessages) {
				return;
			}
			const jid = await resolveNewsletterJidFromCommand(ctx);
			if (!jid) {
				return;
			}

			const rawCount = ctx.getIntegerOption("count");
			const count = Math.max(
				1,
				Math.min(50, Number.isFinite(rawCount) ? rawCount : 10),
			);
			const beforeRaw = ctx.getNumberOption("before");
			const afterRaw = ctx.getNumberOption("after");
			const before = Number.isFinite(beforeRaw)
				? Math.trunc(beforeRaw)
				: undefined;
			const after = Number.isFinite(afterRaw)
				? Math.trunc(afterRaw)
				: undefined;

			let result;
			try {
				result = await fetchMessages(jid, count, before, after);
			} catch (err) {
				state.logger?.error(
					{ err, jid, count, before, after },
					"Failed to fetch newsletter messages",
				);
				await ctx.reply(
					`Failed to fetch messages for \`${formatNewsletterJidForReply(jid)}\`.`,
				);
				return;
			}

			const messages = Array.isArray(result)
				? result
				: Array.isArray(result?.messages)
					? result.messages
					: [];
			if (!messages.length) {
				await ctx.reply(
					`Fetched 0 messages for \`${formatNewsletterJidForReply(jid)}\` (count=${count}${before ? `, before=${before}` : ""}${after ? `, after=${after}` : ""}).`,
				);
				return;
			}

			const lines = [
				`Fetched ${messages.length} message(s) for \`${formatNewsletterJidForReply(jid)}\`.`,
			];
			messages.slice(0, 10).forEach((entry, idx) => {
				const id =
					entry?.id ||
					entry?.messageServerID ||
					entry?.server_id ||
					entry?.key?.id ||
					"unknown-id";
				const ts =
					entry?.timestamp || entry?.messageTimestamp || entry?.ts || null;
				lines.push(`${idx + 1}. id=${id}${ts ? ` ts=${ts}` : ""}`);
			});
			if (messages.length > 10) {
				lines.push(`...and ${messages.length - 10} more.`);
			}
			await ctx.replyPartitioned(lines.join("\n"));
		},
	},
	newslettermessagedebug: {
		description:
			"Inspect WA2DC mapping/debug data for a newsletter Discord message ID.",
		options: [
			{
				name: "messageid",
				description: "Discord message ID to inspect.",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
			{
				name: "jid",
				description:
					"Target newsletter JID (optional if this channel is linked).",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
		],
		async execute(ctx) {
			const rawMessageId = ctx.getStringOption("messageid")?.trim();
			if (!rawMessageId) {
				await ctx.reply("Please provide `messageid`.");
				return;
			}
			const normalizedDiscordMessageId = normalizeBridgeMessageId(rawMessageId);
			if (!normalizedDiscordMessageId) {
				await ctx.reply("Invalid `messageid`.");
				return;
			}

			const explicitJid = ctx.getStringOption("jid");
			const targetJid = resolveNewsletterJidForDebug(ctx);
			if (explicitJid && !targetJid) {
				await ctx.reply(
					"`jid` must be a valid newsletter JID (`...@newsletter`).",
				);
				return;
			}

			const waIds = collectMappedWhatsAppIdsForDiscordMessage(
				normalizedDiscordMessageId,
			);
			const directMappedId = normalizeBridgeMessageId(
				state.lastMessages?.[normalizedDiscordMessageId],
			);
			const resolvedServerId = resolveNewsletterServerIdForDiscordMessage(
				normalizedDiscordMessageId,
				directMappedId,
				state.lastMessages,
			);
			const linkedChannelId = targetJid
				? getChatTargetChannelId(state.chats?.[targetJid]) || null
				: null;
			const pendingByDiscordId = getPendingNewsletterSend({
				jid: targetJid || null,
				discordMessageId: normalizedDiscordMessageId,
			});
			const pendingByOutboundId =
				!pendingByDiscordId && directMappedId
					? getPendingNewsletterSend({
							jid: targetJid || null,
							outboundId: directMappedId,
						})
					: null;
			const pending = pendingByDiscordId || pendingByOutboundId || null;

			const ackErrors = {};
			const reverseMap = {};
			const sentMessageFlags = {};
			const idsToInspect = [
				...new Set([directMappedId, ...waIds].filter(Boolean)),
			];
			idsToInspect.forEach((id) => {
				reverseMap[id] =
					normalizeBridgeMessageId(state.lastMessages?.[id]) || null;
				sentMessageFlags[id] = state.sentMessages.has(id);
				const errorCode = getNewsletterAckError(id);
				if (errorCode) {
					ackErrors[id] = errorCode;
				}
			});

			const messageStoreEntries = [];
			if (targetJid) {
				idsToInspect.forEach((id) => {
					const stored = messageStore.get({ remoteJid: targetJid, id });
					if (!stored) return;
					messageStoreEntries.push({
						id,
						key: {
							id: normalizeBridgeMessageId(stored?.key?.id) || null,
							server_id:
								normalizeBridgeMessageId(
									stored?.key?.server_id || stored?.key?.serverId,
								) || null,
							remoteJid:
								utils.whatsapp.formatJid(stored?.key?.remoteJid) || null,
							fromMe:
								typeof stored?.key?.fromMe === "boolean"
									? stored.key.fromMe
									: null,
						},
						messageTimestamp: stored?.messageTimestamp ?? null,
						hasMessage: Boolean(stored?.message),
					});
				});
			}
			const operationHistory = getNewsletterMessageDebug({
				discordMessageId: normalizedDiscordMessageId,
				jid: targetJid || null,
				limit: 30,
			});

			const debugPayload = {
				discordMessageId: normalizedDiscordMessageId,
				newsletterJid: targetJid || null,
				linkedChannelId,
				directMappedId: directMappedId || null,
				directMappedIdLooksServer: isLikelyNewsletterServerId(directMappedId),
				resolvedServerId: isLikelyNewsletterServerId(resolvedServerId)
					? resolvedServerId
					: null,
				mappedWaIds: waIds,
				reverseMap,
				sentMessageFlags,
				ackErrors,
				pendingSend: pending
					? {
							jid: pending.jid || null,
							discordMessageId: pending.discordMessageId || null,
							outboundId: pending.outboundId || null,
							type: pending.type || "",
							text: pending.text || "",
							timestamp: pending.timestamp || null,
						}
					: null,
				messageStoreEntries,
				operationHistory,
			};

			const lines = [
				`Discord message ID: \`${normalizedDiscordMessageId}\``,
				`Newsletter JID: ${targetJid ? `\`${formatNewsletterJidForReply(targetJid)}\`` : "`(not provided / not linked channel)`"}`,
				`Direct map: \`${directMappedId || "(none)"}\``,
				`Resolved server ID: \`${isLikelyNewsletterServerId(resolvedServerId) ? resolvedServerId : "(none)"}\``,
				`Mapped WA IDs: ${waIds.length ? waIds.map((id) => `\`${id}\``).join(", ") : "(none)"}`,
			];
			if (Object.keys(ackErrors).length) {
				lines.push(
					`Ack errors: ${Object.entries(ackErrors)
						.map(([id, code]) => `\`${id}\` -> ${code}`)
						.join(", ")}`,
				);
			}
			if (pending) {
				lines.push(
					`Pending send: outbound=\`${pending.outboundId || "(none)"}\`, type=${pending.type || "(none)"}`,
				);
			}
			if (operationHistory.length) {
				const historyLine = operationHistory
					.slice(-5)
					.map(
						(entry) => `${entry.operation || "op"}:${entry.phase || "phase"}`,
					)
					.join(", ");
				lines.push(`Recent ops: ${historyLine}`);
			}
			lines.push(
				"",
				"Raw debug payload:",
				`\`\`\`json\n${formatJsonForReply(debugPayload)}\n\`\`\``,
			);
			await ctx.replyPartitioned(lines.join("\n"));
		},
	},
	newslettersubscribeupdates: {
		description: "Subscribe to newsletter live updates.",
		options: [
			{
				name: "jid",
				description:
					"Target newsletter JID (optional if this channel is linked).",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
		],
		async execute(ctx) {
			const subscribeUpdates = await requireNewsletterMethod(
				ctx,
				"subscribeNewsletterUpdates",
			);
			if (!subscribeUpdates) {
				return;
			}
			const jid = await resolveNewsletterJidFromCommand(ctx);
			if (!jid) {
				return;
			}

			let result;
			try {
				result = await subscribeUpdates(jid);
			} catch (err) {
				state.logger?.error(
					{ err, jid },
					"Failed to subscribe to newsletter updates",
				);
				await ctx.reply(
					`Failed to subscribe to updates for \`${formatNewsletterJidForReply(jid)}\`.`,
				);
				return;
			}

			const duration = result?.duration;
			if (duration) {
				await ctx.reply(
					`Subscribed to live updates for \`${formatNewsletterJidForReply(jid)}\` (duration=${duration}).`,
				);
				return;
			}
			await ctx.reply(
				`Subscribed to live updates for \`${formatNewsletterJidForReply(jid)}\`.`,
			);
		},
	},
	newslettermetadata: {
		description: "Fetch newsletter metadata.",
		options: [
			{
				name: "jid",
				description:
					"Target newsletter JID (optional if this channel is linked).",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
		],
		async execute(ctx) {
			const fetchMetadata = await requireNewsletterMethod(
				ctx,
				"newsletterMetadata",
			);
			if (!fetchMetadata) {
				return;
			}
			const jid = await resolveNewsletterJidFromCommand(ctx);
			if (!jid) {
				return;
			}

			let metadata;
			try {
				metadata = await fetchMetadata("jid", jid);
			} catch (err) {
				state.logger?.error(
					{ err, jid },
					"Failed to fetch newsletter metadata",
				);
				await ctx.reply(
					`Failed to fetch metadata for \`${formatNewsletterJidForReply(jid)}\`.`,
				);
				return;
			}

			const name =
				parseNewsletterTextValue(metadata?.name) ||
				parseNewsletterTextValue(metadata?.threadMetadata?.name) ||
				parseNewsletterTextValue(metadata?.thread_metadata?.name) ||
				utils.whatsapp.jidToName(jid);
			const description =
				parseNewsletterTextValue(metadata?.description) ||
				parseNewsletterTextValue(metadata?.threadMetadata?.description) ||
				parseNewsletterTextValue(metadata?.thread_metadata?.description) ||
				"";
			const viewerRole =
				metadata?.viewerMetadata?.role ||
				metadata?.viewer_metadata?.role ||
				"UNKNOWN";
			const lines = [
				`Newsletter: **${name || "Unknown"}**`,
				`JID: \`${formatNewsletterJidForReply(jid)}\``,
				`Viewer role: ${viewerRole}`,
			];
			if (description) {
				lines.push(`Description: ${description}`);
			}
			lines.push(
				"",
				"Raw metadata:",
				`\`\`\`json\n${formatJsonForReply(metadata)}\n\`\`\``,
			);
			await ctx.replyPartitioned(lines.join("\n"));
		},
	},
	newsletterinviteinfo: {
		description: "Show invite link/code for a newsletter.",
		options: [
			{
				name: "jid",
				description:
					"Target newsletter JID (optional if this channel is linked).",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
		],
		async execute(ctx) {
			const fetchMetadata = await requireNewsletterMethod(
				ctx,
				"newsletterMetadata",
			);
			if (!fetchMetadata) {
				return;
			}
			const jid = await resolveNewsletterJidFromCommand(ctx);
			if (!jid) {
				return;
			}

			let metadata;
			try {
				metadata = await fetchMetadata("jid", jid);
			} catch (err) {
				state.logger?.error(
					{ err, jid },
					"Failed to fetch newsletter metadata for invite info",
				);
				await ctx.reply(
					`Failed to fetch invite info for \`${formatNewsletterJidForReply(jid)}\`.`,
				);
				return;
			}

			const inviteInfo = extractNewsletterInviteFromMetadata(metadata || {});
			if (!inviteInfo) {
				await ctx.reply(
					`No invite code/link is exposed for \`${formatNewsletterJidForReply(jid)}\` in the current metadata response.`,
				);
				return;
			}

			const lines = [`Newsletter: \`${formatNewsletterJidForReply(jid)}\``];
			if (inviteInfo.code) {
				lines.push(`Invite code: \`${inviteInfo.code}\``);
			}
			lines.push(`Invite link: ${inviteInfo.link}`);
			await ctx.replyPartitioned(lines.join("\n"));
		},
	},
};

export { newsletterMessagesCommands };
