import { ApplicationCommandOptionType } from "discord.js";
import { ONE_WAY_MODES } from "../../contracts.js";
import state from "../../state.js";

const bridgeCommands = {
	publishing: {
		description: "Toggle publishing messages in news channels automatically.",
		options: [
			{
				name: "enabled",
				description:
					"Whether messages sent to news channels should be cross-posted automatically.",
				type: ApplicationCommandOptionType.Boolean,
				required: true,
			},
		],
		async execute(ctx) {
			const enabled = Boolean(ctx.getBooleanOption("enabled"));
			state.settings.Publish = enabled;
			await ctx.reply(
				`Publishing messages in news channels is set to ${state.settings.Publish}.`,
			);
		},
	},
	changenotifications: {
		description:
			"Toggle profile/status change notifications (and WhatsApp Status mirroring).",
		options: [
			{
				name: "enabled",
				description:
					"Whether change notifications and WhatsApp Status mirroring are enabled.",
				type: ApplicationCommandOptionType.Boolean,
				required: true,
			},
		],
		async execute(ctx) {
			const enabled = Boolean(ctx.getBooleanOption("enabled"));
			state.settings.ChangeNotifications = enabled;
			state.settings.MirrorWAStatuses = enabled;
			await ctx.reply(
				`Change notifications are set to ${state.settings.ChangeNotifications}.`,
			);
		},
	},
	autosaveinterval: {
		description: "Set the auto-save interval (seconds).",
		options: [
			{
				name: "seconds",
				description: "Number of seconds between saves.",
				type: ApplicationCommandOptionType.Integer,
				required: true,
			},
		],
		async execute(ctx) {
			const seconds = ctx.getIntegerOption("seconds");
			state.settings.autoSaveInterval = seconds;
			await ctx.reply(`Changed auto save interval to ${seconds}.`);
		},
	},
	lastmessagestorage: {
		description: "Set how many recent messages can be edited/deleted.",
		options: [
			{
				name: "size",
				description: "Number of messages to keep.",
				type: ApplicationCommandOptionType.Integer,
				required: true,
			},
		],
		async execute(ctx) {
			const size = ctx.getIntegerOption("size");
			state.settings.lastMessageStorage = size;
			await ctx.reply(`Changed last message storage size to ${size}.`);
		},
	},
	oneway: {
		description: "Set one-way communication mode.",
		options: [
			{
				name: "direction",
				description: "Choose direction or disable one-way.",
				type: ApplicationCommandOptionType.String,
				required: true,
				choices: [
					{ name: "discord", value: "discord" },
					{ name: "whatsapp", value: "whatsapp" },
					{ name: "disabled", value: "disabled" },
				],
			},
		],
		async execute(ctx) {
			const direction = ctx.getStringOption("direction");

			if (direction === "disabled") {
				state.settings.oneWay = ONE_WAY_MODES.TWO_WAY;
				await ctx.reply("Two way communication is enabled.");
			} else if (direction === "whatsapp") {
				state.settings.oneWay = ONE_WAY_MODES.TO_WHATSAPP_ONLY;
				await ctx.reply("Messages will be only sent to WhatsApp.");
			} else if (direction === "discord") {
				state.settings.oneWay = ONE_WAY_MODES.TO_DISCORD_ONLY;
				await ctx.reply("Messages will be only sent to Discord.");
			}
		},
	},
	redirectbots: {
		description: "Toggle redirecting bot messages to WhatsApp.",
		options: [
			{
				name: "enabled",
				description: "Whether bot messages should be redirected.",
				type: ApplicationCommandOptionType.Boolean,
				required: true,
			},
		],
		async execute(ctx) {
			const enabled = Boolean(ctx.getBooleanOption("enabled"));
			state.settings.redirectBots = enabled;
			await ctx.reply(
				`Redirecting bots is set to ${state.settings.redirectBots}.`,
			);
		},
	},
	redirectwebhooks: {
		description: "Toggle redirecting webhook messages to WhatsApp.",
		options: [
			{
				name: "enabled",
				description: "Whether webhook messages should be redirected.",
				type: ApplicationCommandOptionType.Boolean,
				required: true,
			},
		],
		async execute(ctx) {
			const enabled = Boolean(ctx.getBooleanOption("enabled"));
			state.settings.redirectWebhooks = enabled;
			await ctx.reply(
				`Redirecting webhooks is set to ${state.settings.redirectWebhooks}.`,
			);
		},
	},
	redirectannouncements: {
		description:
			"Toggle redirecting announcement/crosspost webhook messages to WhatsApp.",
		options: [
			{
				name: "enabled",
				description:
					"Whether announcement/crosspost webhook messages should be redirected.",
				type: ApplicationCommandOptionType.Boolean,
				required: true,
			},
		],
		async execute(ctx) {
			const enabled = Boolean(ctx.getBooleanOption("enabled"));
			state.settings.redirectAnnouncementWebhooks = enabled;
			await ctx.reply(
				`Redirecting announcement webhooks is set to ${state.settings.redirectAnnouncementWebhooks}.`,
			);
		},
	},
};

export { bridgeCommands };
