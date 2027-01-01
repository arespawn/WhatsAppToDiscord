import discordJs, { ApplicationCommandOptionType } from "discord.js";
import { getChatHostChannelId, isThreadChatLink } from "../../chatLinks.js";
import { permissionReport } from "../../discordPermissions.js";
import state from "../../state.js";
import utils from "../../utils.js";
import { isLinkedWhatsAppAuth } from "../../whatsapp/reconnect.js";
import {
	destroyWhatsApp,
	PAIRING_CODE_BROWSER_PROFILE,
	saveWhatsAppPairingCodeBrowserProfile,
	WHATSAPP_BROWSER_PROFILE_ENV,
} from "../../whatsappHandler.js";
import { updateContactAvatar } from "../avatars.js";
import { isNewsletterJid } from "../newsletters.js";
import {
	getPairingCodeFailureReply,
	isUsingPairingCodeBrowserProfile,
	isWhatsAppAuthRegistered,
	isWhatsAppBrowserProfileForced,
	isWhatsAppPairingReady,
	normalizePairingPhoneNumber,
	waitBeforePairingCodeRequest,
	waitForWhatsAppPairingReady,
} from "../pairing.js";
import { requestSafeRestart } from "../restart.js";
import { getChatModeLabel, getDiscordTargetMentionForJid } from "../targets.js";

const setupCommands = {
	permissions: {
		description: "Check the bot’s server and channel permissions.",
		async execute(ctx) {
			const i = ctx.interaction;
			if (
				!ctx.isControlChannel ||
				i.guildId !== state.settings.GuildID ||
				!i.memberPermissions?.has(discordJs.PermissionFlagsBits.Administrator)
			) {
				return ctx.reply(
					"Only administrators can check permissions in the control channel.",
				);
			}
			return ctx.reply({
				content:
					permissionReport(i.guild, state.settings, state.chats) ||
					"WA2DC has the permissions it needs. No overrides are blocking the checked channels.",
				allowedMentions: { parse: [] },
			});
		},
	},
	setavatar: {
		description: "Set a WhatsApp contact's avatar in Discord.",
		options: [
			{
				name: "contact",
				description: "Contact name, number with country code, or JID.",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
			{
				name: "url",
				description: "Stable HTTPS URL of the image to use.",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
		],
		execute: (ctx) => updateContactAvatar(ctx),
	},
	resetavatar: {
		description: "Restore a WhatsApp contact's avatar in Discord.",
		options: [
			{
				name: "contact",
				description: "Contact name, number with country code, or JID.",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
		],
		execute: (ctx) => updateContactAvatar(ctx, true),
	},
	ping: {
		description: "Check the bot latency.",
		async execute(ctx) {
			await ctx.reply(`Pong ${Date.now() - ctx.createdTimestamp}ms!`);
		},
	},
	chatinfo: {
		description: "Show which WhatsApp chat this channel is linked to.",
		async execute(ctx) {
			const jid = utils.discord.channelIdToJid(ctx.channel?.id);
			if (!jid) {
				await ctx.reply("This channel is not linked to a WhatsApp chat.");
				return;
			}

			const name = utils.whatsapp.jidToName(jid);
			const displayJid = utils.whatsapp.formatJidForDisplay(jid) || jid;
			const chatLink = state.chats?.[jid] || {};
			const targetMention = getDiscordTargetMentionForJid(jid);
			const mode = getChatModeLabel(chatLink);
			const type =
				jid === "status@broadcast"
					? "Status"
					: jid.endsWith("@g.us")
						? "Group"
						: isNewsletterJid(jid)
							? "Newsletter"
							: "DM";

			const lines = [
				`Linked chat: **${name}**`,
				`JID: \`${displayJid}\``,
				`Type: ${type}`,
				`Discord target: ${targetMention || "Unknown"}`,
				`Link mode: ${mode}`,
			];
			if (isThreadChatLink(chatLink)) {
				lines.push(`Host forum: <#${getChatHostChannelId(chatLink)}>`);
			}
			await ctx.reply(lines.join("\n"));
		},
	},
	pairwithcode: {
		description: "Request a WhatsApp pairing code.",
		options: [
			{
				name: "phone",
				description: "Phone number with country code, such as +12025550123.",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
		],
		async execute(ctx) {
			const rawNumber = ctx.getStringOption("phone");
			const number = normalizePairingPhoneNumber(rawNumber);
			if (!number) {
				await ctx.reply(
					"Please enter a phone number with country code, such as `+12025550123` or `12025550123`.",
				);
				return;
			}

			if (typeof state.waClient?.requestPairingCode !== "function") {
				await ctx.reply(
					"WhatsApp is not ready yet. Wait for the QR/pairing prompt, then run `/bot pair` again.",
				);
				return;
			}
			if (state.waConnection?.connection === "open") {
				await ctx.reply(
					"WhatsApp is already connected. To pair a different account, remove the existing WhatsApp linked device/session first, then restart pairing.",
				);
				return;
			}
			if (isWhatsAppAuthRegistered()) {
				await ctx.reply(
					"WhatsApp already has a registered auth session. If you need to pair again, remove the saved WhatsApp session first and restart pairing.",
				);
				return;
			}

			const client = state.waClient;
			const ready = await waitForWhatsAppPairingReady(client);
			if (!ready.ok) {
				const message =
					ready.reason === "connected"
						? "WhatsApp is already connected. To pair a different account, remove the existing WhatsApp linked device/session first, then restart pairing."
						: "WhatsApp is not ready for pairing yet. Wait for the QR/pairing prompt, then run `/bot pair` again.";
				await ctx.reply(message);
				return;
			}
			if (!isUsingPairingCodeBrowserProfile()) {
				if (isWhatsAppBrowserProfileForced()) {
					await ctx.reply(
						`WA2DC is currently forced to use \`${process.env[WHATSAPP_BROWSER_PROFILE_ENV]}\` through \`${WHATSAPP_BROWSER_PROFILE_ENV}\`. Pairing codes need the \`${PAIRING_CODE_BROWSER_PROFILE}\` profile. Remove the override or set \`${WHATSAPP_BROWSER_PROFILE_ENV}=${PAIRING_CODE_BROWSER_PROFILE}\`, restart, then run \`/bot pair\` again.`,
					);
					return;
				}

				await saveWhatsAppPairingCodeBrowserProfile(
					PAIRING_CODE_BROWSER_PROFILE,
				);
				if (!isWhatsAppPairingReady(client, ready.window))
					return ctx.reply(
						"WhatsApp pairing window changed. Wait for a fresh QR prompt.",
					);
				if (
					!(await destroyWhatsApp(client)) ||
					state.shutdownRequested ||
					isLinkedWhatsAppAuth(client.authState?.creds)
				)
					return ctx.reply(
						"WhatsApp pairing stopped. Check the saved session before restarting.",
					);
				await utils.whatsapp.deleteSession();
				await requestSafeRestart(ctx, {
					message: `Pairing codes need the \`${PAIRING_CODE_BROWSER_PROFILE}\` WhatsApp browser profile, so WA2DC will restart and switch profiles. This profile is not expected to support WhatsApp view-once media as the default Android profile; Android remains the default for QR pairing and view-once support. After the restart, run \`/bot pair phone:${number}\` again to get the code.`,
					reason: "pairing-code-browser-profile",
				});
				return;
			}

			await waitBeforePairingCodeRequest();
			if (
				state.waConnection?.connection === "open" ||
				isWhatsAppAuthRegistered()
			) {
				await ctx.reply(
					"WhatsApp connected before a pairing code was requested. No code is needed.",
				);
				return;
			}
			if (!isWhatsAppPairingReady(client, ready.window)) {
				await ctx.reply(
					"WhatsApp pairing window changed before a code could be requested. Wait for the next QR/pairing prompt, then run `/bot pair` again.",
				);
				return;
			}

			let code;
			try {
				code = await client.requestPairingCode(number);
				if (!isWhatsAppPairingReady(client, ready.window))
					return ctx.reply(
						"WhatsApp pairing window changed. Wait for a fresh QR prompt.",
					);
			} catch (err) {
				const message = getPairingCodeFailureReply(err);
				if (!message) {
					throw err;
				}
				state.logger?.warn?.(
					{ err },
					"WhatsApp pairing code request failed because the pairing window closed.",
				);
				await ctx.reply(message);
				return;
			}
			await ctx.reply(
				`Your pairing code is: ${code}\nEnter it immediately in WhatsApp. If it is rejected, wait for the next QR/pairing prompt and request a fresh code.`,
			);
		},
	},
	start: {
		description: "Start a conversation with a contact or number.",
		options: [
			{
				name: "contact",
				description: "Number with country code or contact name.",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
		],
		async execute(ctx) {
			const contact = ctx.getStringOption("contact");
			if (!contact) {
				await ctx.reply(
					"Please enter a phone number or name. Usage: `start <number with country code or name>`.",
				);
				return;
			}
			const jid = utils.whatsapp.toJid(contact);
			if (!jid) {
				await ctx.reply(`Couldn't find \`${contact}\`.`);
				return;
			}
			const webhook = await utils.discord.getOrCreateChannel(jid);
			if (!webhook) {
				await ctx.reply("Failed to start the conversation. Please try again.");
				return;
			}

			if (state.settings.Whitelist.length) {
				const normalized = utils.whatsapp.formatJid(jid);
				if (normalized && !state.settings.Whitelist.includes(normalized)) {
					state.settings.Whitelist = [...state.settings.Whitelist, normalized];
				}
			}

			const channelMention =
				getDiscordTargetMentionForJid(utils.whatsapp.formatJid(jid) || jid) ||
				(webhook?.wa2dcTargetChannelId
					? `<#${webhook.wa2dcTargetChannelId}>`
					: webhook?.channelId
						? `<#${webhook.channelId}>`
						: "the linked channel");
			await ctx.reply(`Started a conversation in ${channelMention}.`);
		},
	},
};

export { setupCommands };
