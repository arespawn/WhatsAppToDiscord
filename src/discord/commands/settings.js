import { ApplicationCommandOptionType } from "discord.js";
import state from "../../state.js";
import utils from "../../utils.js";
import { resyncWhatsAppContactsAndGroups } from "../../whatsappResync.js";

const settingsCommands = {
	setdcprefix: {
		description: "Set a static prefix for Discord messages.",
		options: [
			{
				name: "prefix",
				description: "Prefix text. Leave empty to reset to username.",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
		],
		async execute(ctx) {
			const prefix = ctx.getStringOption("prefix");
			if (prefix) {
				state.settings.DiscordPrefixText = prefix;
				await ctx.reply(`Discord prefix is set to ${prefix}!`);
			} else {
				state.settings.DiscordPrefixText = null;
				await ctx.reply("Discord prefix is set to your discord username!");
			}
		},
	},
	dcprefix: {
		description: "Toggle Discord username prefixes.",
		options: [
			{
				name: "enabled",
				description: "Whether Discord username prefixes should be used.",
				type: ApplicationCommandOptionType.Boolean,
				required: true,
			},
		],
		async execute(ctx) {
			const enabled = Boolean(ctx.getBooleanOption("enabled"));
			state.settings.DiscordPrefix = enabled;
			await ctx.reply(
				`Discord username prefix is set to ${state.settings.DiscordPrefix}.`,
			);
		},
	},
	waprefix: {
		description: "Toggle WhatsApp name prefixes on Discord.",
		options: [
			{
				name: "enabled",
				description:
					"Whether WhatsApp sender names should be prepended inside Discord messages.",
				type: ApplicationCommandOptionType.Boolean,
				required: true,
			},
		],
		async execute(ctx) {
			const enabled = Boolean(ctx.getBooleanOption("enabled"));
			state.settings.WAGroupPrefix = enabled;
			await ctx.reply(
				`WhatsApp name prefix is set to ${state.settings.WAGroupPrefix}.`,
			);
		},
	},
	waplatformsuffix: {
		description: "Toggle WhatsApp sender platform suffix on Discord.",
		options: [
			{
				name: "enabled",
				description:
					"Whether WhatsApp messages mirrored to Discord should include a sender platform suffix.",
				type: ApplicationCommandOptionType.Boolean,
				required: true,
			},
		],
		async execute(ctx) {
			const enabled = Boolean(ctx.getBooleanOption("enabled"));
			state.settings.WASenderPlatformSuffix = enabled;
			await ctx.reply(
				`WhatsApp sender platform suffix is set to ${state.settings.WASenderPlatformSuffix}.`,
			);
		},
	},
	waaudiomp3: {
		description: "Toggle MP3 conversion for WhatsApp audio sent to Discord.",
		options: [
			{
				name: "enabled",
				description:
					"Whether WhatsApp audio should be converted to MP3 before Discord upload.",
				type: ApplicationCommandOptionType.Boolean,
				required: true,
			},
		],
		async execute(ctx) {
			const enabled = Boolean(ctx.getBooleanOption("enabled"));
			state.settings.WhatsAppAudioConversionFormat = enabled
				? "mp3"
				: "original";
			await ctx.reply(
				enabled
					? "WhatsApp audio MP3 conversion is enabled. Install ffmpeg on the host for conversion."
					: "WhatsApp audio MP3 conversion is disabled. WhatsApp audio will be mirrored in its original format.",
			);
		},
	},
	hidephonenumbers: {
		description:
			"Hide WhatsApp phone numbers on Discord (use pseudonyms when needed).",
		options: [
			{
				name: "enabled",
				description: "Whether phone numbers should be hidden on Discord.",
				type: ApplicationCommandOptionType.Boolean,
				required: true,
			},
		],
		async execute(ctx) {
			const enabled = Boolean(ctx.getBooleanOption("enabled"));
			state.settings.HidePhoneNumbers = enabled;
			if (enabled) {
				utils.whatsapp.ensurePrivacySalt();
			}
			await ctx.reply(
				`Hide phone numbers is set to ${state.settings.HidePhoneNumbers}.`,
			);
		},
	},
	waupload: {
		description: "Toggle uploading attachments to WhatsApp.",
		options: [
			{
				name: "enabled",
				description:
					"Whether Discord attachments should be uploaded to WhatsApp (vs sending as links).",
				type: ApplicationCommandOptionType.Boolean,
				required: true,
			},
		],
		async execute(ctx) {
			const enabled = Boolean(ctx.getBooleanOption("enabled"));
			state.settings.UploadAttachments = enabled;
			await ctx.reply(
				`Uploading attachments to WhatsApp is set to ${state.settings.UploadAttachments}.`,
			);
		},
	},
	newsletterurlfallback: {
		description:
			"Send newsletter image/video attachments as links instead of uploading them.",
		options: [
			{
				name: "enabled",
				description: "Send newsletter image/video attachments as plain links.",
				type: ApplicationCommandOptionType.Boolean,
				required: true,
			},
		],
		async execute(ctx) {
			const enabled = Boolean(ctx.getBooleanOption("enabled"));
			state.settings.NewsletterMediaUrlFallback = enabled;
			await ctx.reply(
				enabled
					? "Newsletter media URL fallback is enabled. Image/video attachments will be sent as plain links."
					: "Newsletter media URL fallback is disabled. Image/video attachments will be uploaded to newsletters.",
			);
		},
	},
	waembeds: {
		description: "Toggle mirroring Discord embeds to WhatsApp.",
		options: [
			{
				name: "enabled",
				description:
					"Whether Discord embed text/media should be mirrored to WhatsApp.",
				type: ApplicationCommandOptionType.Boolean,
				required: true,
			},
		],
		async execute(ctx) {
			const enabled = Boolean(ctx.getBooleanOption("enabled"));
			state.settings.DiscordEmbedsToWhatsApp = enabled;
			await ctx.reply(
				`Mirroring Discord embeds to WhatsApp is set to ${state.settings.DiscordEmbedsToWhatsApp}.`,
			);
		},
	},
	deletes: {
		description: "Toggle mirrored message deletions.",
		options: [
			{
				name: "enabled",
				description:
					"Whether message deletions should be mirrored between Discord and WhatsApp.",
				type: ApplicationCommandOptionType.Boolean,
				required: true,
			},
		],
		async execute(ctx) {
			const enabled = Boolean(ctx.getBooleanOption("enabled"));
			state.settings.DeleteMessages = enabled;
			await ctx.reply(
				`Mirrored message deletions are set to ${state.settings.DeleteMessages}.`,
			);
		},
	},
	readreceipts: {
		description: "Toggle read receipts.",
		options: [
			{
				name: "enabled",
				description: "Whether read receipts are enabled.",
				type: ApplicationCommandOptionType.Boolean,
				required: true,
			},
		],
		async execute(ctx) {
			const enabled = Boolean(ctx.getBooleanOption("enabled"));
			state.settings.ReadReceipts = enabled;
			await ctx.reply(
				`Read receipts are set to ${state.settings.ReadReceipts}.`,
			);
		},
	},
	dmreadreceipts: {
		description: "Send read receipts via DM.",
		async execute(ctx) {
			state.settings.ReadReceiptMode = "dm";
			await ctx.reply("Read receipts will be sent via DM.");
		},
	},
	publicreadreceipts: {
		description: "Send read receipts as channel replies.",
		async execute(ctx) {
			state.settings.ReadReceiptMode = "public";
			await ctx.reply("Read receipts will be posted publicly.");
		},
	},
	reactionreadreceipts: {
		description: "Send read receipts as reactions.",
		async execute(ctx) {
			state.settings.ReadReceiptMode = "reaction";
			await ctx.reply("Read receipts will be added as ☑️ reactions.");
		},
	},
	help: {
		description: "Show help link.",
		async execute(ctx) {
			await ctx.reply(
				"See all the available commands at https://arespawn.github.io/WhatsAppToDiscord/#/commands",
			);
		},
	},
	resync: {
		description: "Re-sync WhatsApp contacts and groups.",
		options: [
			{
				name: "rename",
				description: "Rename channels to match WhatsApp names.",
				type: ApplicationCommandOptionType.Boolean,
				required: false,
			},
		],
		async execute(ctx) {
			await ctx.defer();
			const { contactCount, groupCount } =
				await resyncWhatsAppContactsAndGroups(state.waClient);
			const shouldRename = Boolean(ctx.getBooleanOption("rename"));
			if (shouldRename) {
				try {
					await utils.discord.renameChannels();
				} catch (err) {
					state.logger?.error(err);
				}
			}
			await ctx.reply(
				`Re-synced ${contactCount} WhatsApp contacts/groups (${groupCount} participating groups refreshed).`,
			);
		},
	},
};

export { settingsCommands };
