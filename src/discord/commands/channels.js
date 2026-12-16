import { ApplicationCommandOptionType } from "discord.js";
import { getChatHostChannelId } from "../../chatLinks.js";
import state from "../../state.js";
import storage from "../../storage.js";
import utils from "../../utils.js";
import {
	buildChatLinkFromWebhook,
	isWebhookSharedAcrossChats,
	normalizeManagedThreadHostNameOption,
	resolveManualLinkTarget,
} from "../targets.js";
import { discardWebhook, releaseWebhookRun } from "../webhookClients.js";

const channelsCommands = {
	defaultchat: {
		description:
			"Choose whether new WhatsApp chats are created as channels or threads.",
		options: [
			{
				name: "mode",
				description: "Default Discord target type for new WhatsApp chats.",
				type: ApplicationCommandOptionType.String,
				required: true,
				choices: [
					{ name: "Channel", value: "channel" },
					{ name: "Thread", value: "thread" },
				],
			},
			{
				name: "host_name",
				description:
					"Optional forum-channel name for new thread-mode WhatsApp chats.",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
		],
		async execute(ctx) {
			const mode = ctx.getStringOption("mode");
			if (!["channel", "thread"].includes(mode || "")) {
				await ctx.reply("Choose either `channel` or `thread`.");
				return;
			}
			const hostName = normalizeManagedThreadHostNameOption(
				ctx.getStringOption("host_name"),
			);
			state.settings.DefaultChatType = mode;
			if (mode === "thread") {
				state.settings.DefaultThreadHostName = hostName;
			}
			await storage.saveSettings().catch(() => {});
			await ctx.reply(
				mode === "thread"
					? `Default chat mode set to \`thread\`. New WhatsApp chats will be created as forum threads under managed \`${hostName || "whatsapp-threads"}\` channels.`
					: "Default chat mode set to `channel`. New WhatsApp chats will keep using regular Discord channels.",
			);
		},
	},
	threadnotifications: {
		description:
			"Toggle the one-time notification post when WA2DC creates a new WhatsApp thread.",
		options: [
			{
				name: "enabled",
				description:
					"Whether new WA-created threads should ping configured users/roles.",
				type: ApplicationCommandOptionType.Boolean,
				required: true,
			},
		],
		async execute(ctx) {
			const enabled = Boolean(ctx.getBooleanOption("enabled"));
			state.settings.ThreadNotificationsEnabled = enabled;
			await storage.saveSettings().catch(() => {});
			await ctx.reply(
				`Thread creation notifications are ${enabled ? "enabled" : "disabled"}.`,
			);
		},
	},
	threadtargets: {
		description:
			"Manage which Discord users/roles are pinged when WA2DC creates a new WhatsApp thread.",
		options: [
			{
				name: "action",
				description:
					"Add, remove, or list configured thread-notification targets.",
				type: ApplicationCommandOptionType.String,
				required: true,
				choices: [
					{ name: "Add", value: "add" },
					{ name: "Remove", value: "remove" },
					{ name: "List", value: "list" },
				],
			},
			{
				name: "user",
				description: "Discord user to notify on new thread creation.",
				type: ApplicationCommandOptionType.User,
				required: false,
			},
			{
				name: "role",
				description: "Discord role to notify on new thread creation.",
				type: ApplicationCommandOptionType.Role,
				required: false,
			},
		],
		async execute(ctx) {
			const action = ctx.getStringOption("action");
			const user = ctx.getUserOption("user");
			const role = ctx.getRoleOption("role");

			if (action === "list") {
				const roleTargets = [
					...new Set(state.settings.ThreadNotificationRoles || []),
				];
				const userTargets = [
					...new Set(state.settings.ThreadNotificationUsers || []),
				];
				await ctx.reply(
					[
						`Thread notifications: ${state.settings.ThreadNotificationsEnabled ? "enabled" : "disabled"}`,
						`Roles: ${roleTargets.length ? roleTargets.map((id) => `<@&${id}>`).join(", ") : "(none)"}`,
						`Users: ${userTargets.length ? userTargets.map((id) => `<@${id}>`).join(", ") : "(none)"}`,
					].join("\n"),
				);
				return;
			}

			if (!["add", "remove"].includes(action || "")) {
				await ctx.reply("Choose `add`, `remove`, or `list`.");
				return;
			}
			if (Boolean(user) === Boolean(role)) {
				await ctx.reply("Choose exactly one target: either `user` or `role`.");
				return;
			}

			const isRoleTarget = Boolean(role);
			const targetId = String(role?.id || user?.id || "");
			const targetLabel = isRoleTarget ? `<@&${targetId}>` : `<@${targetId}>`;
			const notificationListKey = isRoleTarget
				? "ThreadNotificationRoles"
				: "ThreadNotificationUsers";
			state.settings[notificationListKey] ??= [];
			const list = state.settings[notificationListKey];
			const alreadyConfigured = list.includes(targetId);

			if (action === "add") {
				if (alreadyConfigured) {
					await ctx.reply(`${targetLabel} is already configured.`);
					return;
				}
				list.push(targetId);
				await storage.saveSettings().catch(() => {});
				await ctx.reply(`Added ${targetLabel} to thread notifications.`);
				return;
			}

			if (!alreadyConfigured) {
				await ctx.reply(`${targetLabel} is not configured.`);
				return;
			}
			if (isRoleTarget) {
				state.settings.ThreadNotificationRoles =
					state.settings.ThreadNotificationRoles.filter(
						(id) => id !== targetId,
					);
			} else {
				state.settings.ThreadNotificationUsers =
					state.settings.ThreadNotificationUsers.filter(
						(id) => id !== targetId,
					);
			}
			await storage.saveSettings().catch(() => {});
			await ctx.reply(`Removed ${targetLabel} from thread notifications.`);
		},
	},
	link: {
		description: "Link a WhatsApp chat to an existing channel.",
		options: [
			{
				name: "contact",
				description: "Number with country code or contact name.",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
			{
				name: "channel",
				description: "Target Discord channel.",
				type: ApplicationCommandOptionType.Channel,
				required: true,
			},
			{
				name: "force",
				description: "Override an existing link.",
				type: ApplicationCommandOptionType.Boolean,
				required: false,
			},
		],
		async execute(ctx) {
			const force = Boolean(ctx.getBooleanOption("force"));
			const channel = ctx.getChannelOption("channel");
			const contactQuery = ctx.getStringOption("contact");

			if (!channel || !contactQuery) {
				await ctx.reply(
					"Please provide a contact and a channel. Usage: `link <number with country code or name> #<channel>`",
				);
				return;
			}

			if (channel.id === state.settings.ControlChannelID) {
				await ctx.reply(
					"The control channel cannot be linked. Please choose another channel.",
				);
				return;
			}

			if (channel.guildId !== state.settings.GuildID) {
				await ctx.reply(
					"Please choose a channel from the configured Discord server.",
				);
				return;
			}
			const targetInfo = await resolveManualLinkTarget(channel);
			if (!targetInfo.ok) {
				await ctx.reply(targetInfo.error);
				return;
			}

			const jid = utils.whatsapp.toJid(contactQuery);
			const normalizedJid = utils.whatsapp.formatJid(jid);
			if (!normalizedJid) {
				await ctx.reply(`Couldn't find \`${contactQuery}\`.`);
				return;
			}

			const existingJid = utils.discord.channelIdToJid(
				targetInfo.targetChannelId,
			);
			const forcedTakeover = Boolean(
				existingJid && existingJid !== normalizedJid && force,
			);
			let displacedChat;
			let displacedRun;
			if (existingJid && existingJid !== normalizedJid) {
				if (!force) {
					await ctx.reply(
						"That channel is already linked to another WhatsApp conversation. Enable the force option (or use the move command) to override it.",
					);
					return;
				}
				displacedChat = state.chats[existingJid];
				displacedRun = state.goccRuns[existingJid];
				delete state.chats[existingJid];
				delete state.goccRuns[existingJid];
			}

			let webhook;
			try {
				webhook = await utils.discord.getOrCreateOwnedWebhook(
					targetInfo.hostChannel,
				);
			} catch (err) {
				state.logger?.error(err);
				if (forcedTakeover) {
					if (displacedChat) state.chats[existingJid] = displacedChat;
					if (displacedRun) state.goccRuns[existingJid] = displacedRun;
				}
				await ctx.reply(
					"Failed to access or create a webhook for that channel. Check the bot's permissions.",
				);
				return;
			}

			const previousChat = state.chats[normalizedJid];
			const previousHostChannelId = getChatHostChannelId(previousChat);
			const previousRun = state.goccRuns[normalizedJid];
			state.chats[normalizedJid] = buildChatLinkFromWebhook(webhook, {
				threadId: targetInfo.threadId,
			});
			delete state.goccRuns[normalizedJid];

			try {
				await storage.save();
			} catch (err) {
				state.logger?.error(err);
				if (previousChat) {
					state.chats[normalizedJid] = previousChat;
				} else {
					delete state.chats[normalizedJid];
				}
				discardWebhook(normalizedJid);
				if (previousRun) state.goccRuns[normalizedJid] = previousRun;
				if (forcedTakeover) {
					if (displacedChat) {
						state.chats[existingJid] = displacedChat;
					}
					if (displacedRun) {
						state.goccRuns[existingJid] = displacedRun;
					}
				}
				await ctx.reply(
					"Linked the channel, but failed to finalize the setup. Please try again.",
				);
				return;
			}

			releaseWebhookRun(previousRun);
			releaseWebhookRun(displacedRun);
			if (
				previousHostChannelId &&
				previousHostChannelId !== webhook.channelId &&
				previousChat?.id &&
				!isWebhookSharedAcrossChats(previousChat.id, normalizedJid)
			) {
				try {
					const previousChannel = await utils.discord.getChannel(
						previousHostChannelId,
					);
					const previousWebhooks = await previousChannel?.fetchWebhooks();
					const previousWebhook =
						previousWebhooks?.get(previousChat.id) ||
						previousWebhooks?.find((hook) => hook.id === previousChat.id);
					await previousWebhook?.delete("WA2DC channel relinked");
				} catch (err) {
					state.logger?.warn(err);
				}
			}

			const forcedSuffix = forcedTakeover
				? ` (overrode the previous link to \`${utils.whatsapp.jidToName(existingJid)}\`).`
				: ".";
			await ctx.reply(
				`Linked <#${targetInfo.targetChannelId}> with \`${utils.whatsapp.jidToName(normalizedJid)}\`${forcedSuffix}`,
			);
		},
	},
	move: {
		description: "Move a WhatsApp link from one channel to another.",
		options: [
			{
				name: "from",
				description: "Current channel.",
				type: ApplicationCommandOptionType.Channel,
				required: true,
			},
			{
				name: "to",
				description: "Destination channel.",
				type: ApplicationCommandOptionType.Channel,
				required: true,
			},
			{
				name: "force",
				description: "Override any existing link on the destination.",
				type: ApplicationCommandOptionType.Boolean,
				required: false,
			},
		],
		async execute(ctx) {
			const source = ctx.getChannelOption("from");
			const target = ctx.getChannelOption("to");
			const force = Boolean(ctx.getBooleanOption("force"));

			if (!source || !target) {
				await ctx.reply(
					"Please mention the current channel and the new channel. Usage: `move #old-channel #new-channel` (enable the force option to override existing links)",
				);
				return;
			}

			if (source.id === target.id) {
				await ctx.reply(
					"Please mention two different channels to move between.",
				);
				return;
			}

			if (
				source.id === state.settings.ControlChannelID ||
				target.id === state.settings.ControlChannelID
			) {
				await ctx.reply(
					"The control channel cannot participate in moves. Choose two regular text channels.",
				);
				return;
			}

			if (
				source.guildId !== state.settings.GuildID ||
				target.guildId !== state.settings.GuildID
			) {
				await ctx.reply(
					"Please choose channels from the configured Discord server.",
				);
				return;
			}

			const targetInfo = await resolveManualLinkTarget(target);
			if (!targetInfo.ok) {
				await ctx.reply(targetInfo.error);
				return;
			}

			const sourceJidRaw = utils.discord.channelIdToJid(source.id);
			const normalizedJid = utils.whatsapp.formatJid(sourceJidRaw);
			if (!normalizedJid) {
				await ctx.reply(
					"The source channel is not linked to any WhatsApp conversation.",
				);
				return;
			}

			const existingTargetJid = utils.discord.channelIdToJid(
				targetInfo.targetChannelId,
			);
			const forcedTakeover = Boolean(
				existingTargetJid && existingTargetJid !== normalizedJid && force,
			);
			let displacedChat;
			let displacedRun;
			if (existingTargetJid && existingTargetJid !== normalizedJid) {
				if (!force) {
					await ctx.reply(
						"That destination channel is already linked to another conversation. Enable the force option to override it.",
					);
					return;
				}
				displacedChat = state.chats[existingTargetJid];
				displacedRun = state.goccRuns[existingTargetJid];
				delete state.chats[existingTargetJid];
				delete state.goccRuns[existingTargetJid];
			}

			let webhook;
			try {
				webhook = await utils.discord.getOrCreateOwnedWebhook(
					targetInfo.hostChannel,
				);
			} catch (err) {
				state.logger?.error(err);
				if (forcedTakeover) {
					if (displacedChat) {
						state.chats[existingTargetJid] = displacedChat;
					}
					if (displacedRun) {
						state.goccRuns[existingTargetJid] = displacedRun;
					}
				}
				await ctx.reply(
					"Failed to access or create a webhook for the destination channel. Check the bot's permissions.",
				);
				return;
			}

			const previousChat = state.chats[normalizedJid];
			const previousHostChannelId = getChatHostChannelId(previousChat);
			const previousRun = state.goccRuns[normalizedJid];
			state.chats[normalizedJid] = buildChatLinkFromWebhook(webhook, {
				threadId: targetInfo.threadId,
			});
			delete state.goccRuns[normalizedJid];

			try {
				await storage.save();
			} catch (err) {
				state.logger?.error(err);
				if (previousChat) {
					state.chats[normalizedJid] = previousChat;
				} else {
					delete state.chats[normalizedJid];
				}
				discardWebhook(normalizedJid);
				if (previousRun) state.goccRuns[normalizedJid] = previousRun;
				if (forcedTakeover) {
					if (displacedChat) {
						state.chats[existingTargetJid] = displacedChat;
					}
					if (displacedRun) {
						state.goccRuns[existingTargetJid] = displacedRun;
					}
				}
				await ctx.reply(
					"Moved the channel, but failed to finalize the setup. Please try again.",
				);
				return;
			}

			releaseWebhookRun(previousRun);
			releaseWebhookRun(displacedRun);
			if (
				previousHostChannelId &&
				previousHostChannelId !== webhook.channelId &&
				previousChat?.id &&
				!isWebhookSharedAcrossChats(previousChat.id, normalizedJid)
			) {
				try {
					const previousChannel = await utils.discord.getChannel(
						previousHostChannelId,
					);
					const previousWebhooks = await previousChannel?.fetchWebhooks();
					const previousWebhook =
						previousWebhooks?.get(previousChat.id) ||
						previousWebhooks?.find((hook) => hook.id === previousChat.id);
					await previousWebhook?.delete("WA2DC channel moved");
				} catch (err) {
					state.logger?.warn(err);
				}
			}

			const forcedSuffix = forcedTakeover
				? ` (overrode the previous link to \`${utils.whatsapp.jidToName(existingTargetJid)}\`).`
				: ".";
			await ctx.reply(
				`Moved \`${utils.whatsapp.jidToName(normalizedJid)}\` from <#${source.id}> to <#${targetInfo.targetChannelId}>${forcedSuffix}`,
			);
		},
	},
	list: {
		description: "List contacts and groups.",
		options: [
			{
				name: "query",
				description: "Optional search text.",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
		],
		async execute(ctx) {
			let contacts = utils.whatsapp.contacts();
			const query = ctx.getStringOption("query")?.toLowerCase();
			if (query) {
				contacts = contacts.filter((name) =>
					name.toLowerCase().includes(query),
				);
			}
			contacts = contacts.sort((a, b) => a.localeCompare(b)).join("\n");
			const message = utils.discord.partitionText(
				contacts.length
					? `${contacts}\n\nNot the whole list? You can refresh your contacts by typing \`resync\``
					: "No results were found.",
			);
			while (message.length !== 0) {
				await ctx.reply(message.shift());
			}
		},
	},
};

export { channelsCommands };
