import { ApplicationCommandOptionType } from "discord.js";
import state from "../../state.js";
import utils from "../../utils.js";

const downloadsCommands = {
	localdownloads: {
		description: "Toggle local downloads for large files.",
		options: [
			{
				name: "enabled",
				description:
					"Whether large WhatsApp attachments should be downloaded locally.",
				type: ApplicationCommandOptionType.Boolean,
				required: true,
			},
		],
		async execute(ctx) {
			const enabled = Boolean(ctx.getBooleanOption("enabled"));
			state.settings.LocalDownloads = enabled;
			await ctx.reply(
				`Local downloads are set to ${state.settings.LocalDownloads}.`,
			);
		},
	},
	getdownloadmessage: {
		description: "Show the current download message template.",
		async execute(ctx) {
			await ctx.reply(
				`Download message format is set to "${state.settings.LocalDownloadMessage}"`,
			);
		},
	},
	setdownloadmessage: {
		description: "Update the download message template.",
		options: [
			{
				name: "message",
				description: "Template text.",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
		],
		async execute(ctx) {
			const message = ctx.getStringOption("message");
			state.settings.LocalDownloadMessage = message;
			await ctx.reply(
				`Set download message format to "${state.settings.LocalDownloadMessage}"`,
			);
		},
	},
	getdownloaddir: {
		description: "Show the download directory.",
		async execute(ctx) {
			await ctx.reply(
				`Download path is set to "${state.settings.DownloadDir}"`,
			);
		},
	},
	setdownloaddir: {
		description: "Set the download directory.",
		options: [
			{
				name: "path",
				description: "Directory path for downloads.",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
		],
		async execute(ctx) {
			const dir = ctx.getStringOption("path");
			state.settings.DownloadDir = dir;
			await ctx.reply(`Set download path to "${state.settings.DownloadDir}"`);
		},
	},
	setdownloadlimit: {
		description: "Set the local download directory size limit in GB.",
		options: [
			{
				name: "size",
				description: "Size limit in gigabytes.",
				type: ApplicationCommandOptionType.Number,
				required: true,
			},
		],
		async execute(ctx) {
			const gb = ctx.getNumberOption("size");
			if (!Number.isNaN(gb) && gb >= 0) {
				state.settings.DownloadDirLimitGB = gb;
				await ctx.reply(`Set download directory size limit to ${gb} GB.`);
			} else {
				await ctx.reply("Please provide a valid size in gigabytes.");
			}
		},
	},
	setfilesizelimit: {
		description: "Set the Discord upload size limit used by the bot.",
		options: [
			{
				name: "bytes",
				description: "Maximum size in bytes.",
				type: ApplicationCommandOptionType.Integer,
				required: true,
			},
		],
		async execute(ctx) {
			const size = ctx.getIntegerOption("bytes");
			if (!Number.isNaN(size) && size > 0) {
				state.settings.DiscordFileSizeLimit = size;
				await ctx.reply(`Set Discord file size limit to ${size} bytes.`);
			} else {
				await ctx.reply("Please provide a valid size in bytes.");
			}
		},
	},
	setwamediaburstsize: {
		description:
			"Set how many WhatsApp attachments are uploaded to Discord per batch.",
		options: [
			{
				name: "count",
				description:
					"Attachment count per Discord upload batch for WhatsApp media bursts (1-10).",
				type: ApplicationCommandOptionType.Integer,
				required: true,
			},
		],
		async execute(ctx) {
			const count = ctx.getIntegerOption("count");
			if (!Number.isInteger(count) || count < 1 || count > 10) {
				await ctx.reply(
					"Please provide a valid attachment count between 1 and 10.",
				);
				return;
			}
			state.settings.WhatsAppDiscordMediaBurstSize = count;
			await ctx.reply(
				`WhatsApp to Discord media burst size is set to ${count} attachment${count === 1 ? "" : "s"} per batch.`,
			);
		},
	},
	localdownloadserver: {
		description: "Toggle the local download server.",
		options: [
			{
				name: "enabled",
				description: "Whether the local download server should be running.",
				type: ApplicationCommandOptionType.Boolean,
				required: true,
			},
		],
		async execute(ctx) {
			const enabled = Boolean(ctx.getBooleanOption("enabled"));
			state.settings.LocalDownloadServer = enabled;
			if (enabled) {
				utils.ensureDownloadServer();
				await ctx.reply(
					`Local download server is set to true (port ${state.settings.LocalDownloadServerPort}).`,
				);
				return;
			}

			utils.stopDownloadServer();
			await ctx.reply("Local download server is set to false.");
		},
	},
	setlocaldownloadserverport: {
		description: "Set the download server port.",
		options: [
			{
				name: "port",
				description: "Port number.",
				type: ApplicationCommandOptionType.Integer,
				required: true,
			},
		],
		async execute(ctx) {
			const port = ctx.getIntegerOption("port");
			if (!Number.isNaN(port) && port > 0 && port <= 65535) {
				state.settings.LocalDownloadServerPort = port;
				utils.stopDownloadServer();
				utils.ensureDownloadServer();
				await ctx.reply(`Set local download server port to ${port}.`);
			} else {
				await ctx.reply("Please provide a valid port.");
			}
		},
	},
	setlocaldownloadserverhost: {
		description: "Set the download server host.",
		options: [
			{
				name: "host",
				description: "Hostname or IP for the download server.",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
		],
		async execute(ctx) {
			const host = ctx.getStringOption("host");
			state.settings.LocalDownloadServerHost = host;
			utils.stopDownloadServer();
			utils.ensureDownloadServer();
			await ctx.reply(`Set local download server host to ${host}.`);
		},
	},
	setlocaldownloadserverbindhost: {
		description: "Set the download server bind/listen host.",
		options: [
			{
				name: "host",
				description: "Bind host (e.g., 127.0.0.1 or 0.0.0.0).",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
		],
		async execute(ctx) {
			const host = ctx.getStringOption("host");
			state.settings.LocalDownloadServerBindHost = host;
			utils.stopDownloadServer();
			utils.ensureDownloadServer();
			await ctx.reply(`Set local download server bind host to ${host}.`);
		},
	},
	setdownloadlinkttl: {
		description: "Set local download link expiry in seconds (0 = never).",
		options: [
			{
				name: "seconds",
				description: "Seconds until links expire.",
				type: ApplicationCommandOptionType.Integer,
				required: true,
			},
		],
		async execute(ctx) {
			const seconds = ctx.getIntegerOption("seconds");
			if (!Number.isNaN(seconds) && seconds >= 0) {
				state.settings.LocalDownloadLinkTTLSeconds = seconds;
				await ctx.reply(`Set local download link TTL to ${seconds} seconds.`);
			} else {
				await ctx.reply(
					"Please provide a valid number of seconds (0 or higher).",
				);
			}
		},
	},
	setdownloadmaxage: {
		description:
			"Set max age (days) for files in the download directory (0 = keep forever).",
		options: [
			{
				name: "days",
				description: "Maximum age in days.",
				type: ApplicationCommandOptionType.Number,
				required: true,
			},
		],
		async execute(ctx) {
			const days = ctx.getNumberOption("days");
			if (!Number.isNaN(days) && days >= 0) {
				state.settings.DownloadDirMaxAgeDays = days;
				await ctx.reply(`Set download directory max age to ${days} day(s).`);
			} else {
				await ctx.reply("Please provide a valid number of days (0 or higher).");
			}
		},
	},
	setdownloadminfree: {
		description:
			"Set minimum free disk space (GB) to keep by pruning downloads (0 = disabled).",
		options: [
			{
				name: "gb",
				description: "Minimum free space in gigabytes.",
				type: ApplicationCommandOptionType.Number,
				required: true,
			},
		],
		async execute(ctx) {
			const gb = ctx.getNumberOption("gb");
			if (!Number.isNaN(gb) && gb >= 0) {
				state.settings.DownloadDirMinFreeGB = gb;
				await ctx.reply(
					`Set download directory minimum free space to ${gb} GB.`,
				);
			} else {
				await ctx.reply(
					"Please provide a valid size in gigabytes (0 or higher).",
				);
			}
		},
	},
	httpsdownloadserver: {
		description: "Toggle HTTPS for the local download server.",
		options: [
			{
				name: "enabled",
				description:
					"Whether HTTPS should be enabled for the local download server.",
				type: ApplicationCommandOptionType.Boolean,
				required: true,
			},
		],
		async execute(ctx) {
			const enabled = Boolean(ctx.getBooleanOption("enabled"));
			state.settings.UseHttps = enabled;
			utils.stopDownloadServer();
			utils.ensureDownloadServer();
			await ctx.reply(
				`HTTPS for local download server is set to ${state.settings.UseHttps}.`,
			);
		},
	},
	sethttpscert: {
		description: "Set HTTPS certificate paths for the download server.",
		options: [
			{
				name: "key_path",
				description: "Path to the TLS key.",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
			{
				name: "cert_path",
				description: "Path to the TLS certificate.",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
		],
		async execute(ctx) {
			const key = ctx.getStringOption("key_path");
			const cert = ctx.getStringOption("cert_path");
			[state.settings.HttpsKeyPath, state.settings.HttpsCertPath] = [key, cert];
			utils.stopDownloadServer();
			utils.ensureDownloadServer();
			await ctx.reply(`Set HTTPS key path to ${key} and cert path to ${cert}.`);
		},
	},
};

export { downloadsCommands };
