import {
	ActionRowBuilder,
	ApplicationCommandOptionType,
	ButtonBuilder,
	ButtonStyle,
} from "discord.js";
import state from "../../state.js";
import utils from "../../utils.js";
import { requestSafeRestart } from "../restart.js";

const maintenanceCommands = {
	restart: {
		description: "Restart the bot safely.",
		async execute(ctx) {
			if (!ctx.isControlChannel) {
				await ctx.reply(
					"For safety, `/bot restart` can only be used in the control channel.",
				);
				return;
			}

			await requestSafeRestart(ctx, {
				message: "Saved state. Restarting...",
				reason: "manual",
			});
		},
	},
	updatechannel: {
		description: "Switch update channel between stable and unstable.",
		options: [
			{
				name: "channel",
				description: "Release channel.",
				type: ApplicationCommandOptionType.String,
				required: true,
				choices: [
					{ name: "stable", value: "stable" },
					{ name: "unstable", value: "unstable" },
				],
			},
		],
		async execute(ctx) {
			const channel = ctx.getStringOption("channel");

			state.settings.UpdateChannel = channel;
			await ctx.reply(
				`Update channel set to ${channel}. Checking for new releases...`,
			);
			await utils.updater.run(state.version, { prompt: false });
			await utils.discord.syncUpdatePrompt();
			await utils.discord.syncRollbackPrompt();
			if (state.updateInfo) {
				if (ctx.isControlChannel) {
					await ctx.reply(
						"Update available. The persistent update prompt in this channel has been refreshed.",
					);
				} else {
					const message = utils.updater.formatUpdateMessage(state.updateInfo);
					await ctx.replyPartitioned(message);
				}
			} else {
				await ctx.reply("No updates are available on that channel right now.");
			}
		},
	},
	update: {
		description: "Install the available update.",
		async execute(ctx) {
			await ctx.defer();
			if (!state.updateInfo) {
				await ctx.reply("No update available.");
				return;
			}
			if (!state.updateInfo.canSelfUpdate) {
				await ctx.replyPartitioned(
					`A new ${state.updateInfo.channel || "stable"} release (${state.updateInfo.version}) is available, but this installation cannot self-update.\n` +
						"Pull the new image or binary for the requested release and restart the bot.",
				);
				return;
			}

			const targetVersion = state.updateInfo.version;
			await ctx.reply("Updating...");
			const success = await utils.updater.update(state.updateInfo.version);
			if (!success) {
				await ctx.reply("Update failed. Check logs.");
				return;
			}

			state.updateInfo = null;
			await utils.discord.syncUpdatePrompt();
			await utils.discord.syncRollbackPrompt();
			await requestSafeRestart(ctx, {
				message: "Update downloaded. Restarting...",
				reason: "update",
				targetVersion,
			});
		},
	},
	checkupdate: {
		description: "Check for updates now.",
		async execute(ctx) {
			await ctx.defer();
			await utils.updater.run(state.version, { prompt: false });
			await utils.discord.syncUpdatePrompt();
			await utils.discord.syncRollbackPrompt();
			if (state.updateInfo) {
				if (ctx.isControlChannel) {
					await ctx.reply(
						"Update available. The persistent update prompt in this channel has been refreshed.",
					);
				} else {
					const message = utils.updater.formatUpdateMessage(state.updateInfo);
					const buttons = [];
					if (state.updateInfo.canSelfUpdate) {
						buttons.push(
							new ButtonBuilder()
								.setCustomId(utils.discord.updateButtonIds.APPLY)
								.setLabel("Update")
								.setStyle(ButtonStyle.Primary),
						);
					}
					buttons.push(
						new ButtonBuilder()
							.setCustomId(utils.discord.updateButtonIds.SKIP)
							.setLabel("Skip update")
							.setStyle(ButtonStyle.Secondary),
					);
					const components = [new ActionRowBuilder().addComponents(...buttons)];
					await ctx.reply({ content: message, components });
				}
			} else {
				await ctx.reply("No update available.");
			}
		},
	},
	skipupdate: {
		description: "Clear the current update notification.",
		async execute(ctx) {
			state.updateInfo = null;
			await utils.discord.syncUpdatePrompt();
			await utils.discord.syncRollbackPrompt();
			await ctx.reply("Update skipped.");
		},
	},
	rollback: {
		description: "Roll back to the previous packaged binary.",
		async execute(ctx) {
			await ctx.defer();
			const result = await utils.updater.rollback();
			if (result.success) {
				await utils.discord.syncRollbackPrompt();
				await requestSafeRestart(ctx, {
					message: "Rolled back to the previous packaged binary. Restarting...",
					reason: "rollback",
				});
				return;
			}

			if (result.reason === "node") {
				await ctx.replyPartitioned(
					"Rollback is only available for packaged binaries. To roll back a Docker or source install, pull the previous image/tag and restart.",
				);
				return;
			}

			if (result.reason === "no-backup") {
				await ctx.reply(
					"No previous packaged binary is available to roll back to.",
				);
				return;
			}

			await ctx.reply("Rollback failed. Check logs for details.");
		},
	},
};

export { maintenanceCommands };
