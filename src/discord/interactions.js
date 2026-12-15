import { calls } from "../calls/bridge.js";
import { callButton } from "../calls/commands.js";
import { buildInviteLink } from "../discordPermissions.js";
import state from "../state.js";
import utils from "../utils.js";
import { commandHandlers, slashCommands } from "./commands/registry.js";
import { CommandContext, CommandResponder } from "./responder.js";

function registerInteractions(client, getControlChannel) {
	let slashRegisterWarned = false;
	const registerSlashCommands = async () => {
		try {
			const guild = await utils.discord.getGuild();
			if (!guild) {
				state.logger?.error("Failed to load guild while registering commands.");
				return;
			}
			await guild.commands.set(slashCommands);
		} catch (err) {
			state.logger?.error({ err }, "Failed to register slash commands");
			const missingAccess =
				err?.code === 50001 || /Missing Access/i.test(err?.message || "");
			if (missingAccess && !slashRegisterWarned) {
				slashRegisterWarned = true;
				const link = buildInviteLink(client.user?.id, state.settings.GuildID);
				const warning = link
					? `Slash commands could not be registered (missing applications.commands scope). Re-invite the bot with this link:\n${link}`
					: "Slash commands could not be registered (missing applications.commands scope). Re-invite the bot with both bot and applications.commands scopes.";
				getControlChannel()
					?.send(warning)
					.catch(() => {});
			}
		}
	};

	const executeCommand = async (name, ctx) => {
		const handler = commandHandlers[name] || commandHandlers.unknown;
		await handler.execute(ctx);
		if (
			name === "oneway" ||
			name === "addtowhitelist" ||
			name === "removefromwhitelist" ||
			name === "move" ||
			name === "link"
		)
			await calls.refresh();
	};

	const handleInteractionCommand = async (interaction, commandName) => {
		const responder = new CommandResponder({
			interaction,
			channel: interaction.channel,
		});
		await responder.defer();
		const ctx = new CommandContext({ interaction, responder });
		await executeCommand(commandName, ctx);
	};

	const isUnknownInteractionError = (err) =>
		Number(err?.code) === 10062 ||
		Number(err?.rawError?.code) === 10062 ||
		String(err?.message || "")
			.toLowerCase()
			.includes("unknown interaction");

	const handleInteractionCommandFailure = async ({
		interaction,
		commandName,
		err,
	}) => {
		const logContext = {
			err,
			commandName,
			interactionId: interaction?.id,
			channelId: interaction?.channelId,
			customId: interaction?.customId,
		};
		if (isUnknownInteractionError(err)) {
			state.logger?.warn?.(
				logContext,
				"Discord rejected the interaction callback before WA2DC could acknowledge it",
			);
			return;
		}

		state.logger?.error?.(logContext, "Slash command handling failed");
		if (!interaction || interaction.deferred || interaction.replied) {
			return;
		}

		try {
			await interaction.reply({
				content: "Command failed. Check logs.",
				ephemeral: interaction.channelId !== state.settings.ControlChannelID,
			});
		} catch (replyErr) {
			state.logger?.warn?.(
				{ err: replyErr, commandName },
				"Failed to send interaction error reply",
			);
		}
	};

	for (const event of [
		"voiceStateUpdate",
		"channelUpdate",
		"threadUpdate",
		"roleUpdate",
		"guildMemberUpdate",
		"channelDelete",
		"threadDelete",
	]) {
		client.on(event, () => calls.reconcile());
	}
	client.on("shardDisconnect", () => {
		void calls.finish(calls.current, "Discord disconnected");
	});

	client.on("interactionCreate", async (interaction) => {
		try {
			if (interaction.isButton()) {
				if (interaction.customId?.startsWith("wa-call:")) {
					await callButton(interaction);
					return;
				}
				if (interaction.customId === utils.discord.updateButtonIds.APPLY) {
					await handleInteractionCommand(interaction, "update");
					return;
				}
				if (interaction.customId === utils.discord.updateButtonIds.SKIP) {
					await handleInteractionCommand(interaction, "skipupdate");
					return;
				}
				if (interaction.customId === utils.discord.rollbackButtonId) {
					await handleInteractionCommand(interaction, "rollback");
					return;
				}
				return;
			}

			if (!interaction.isCommand?.() && !interaction.isChatInputCommand?.()) {
				return;
			}

			const commandName = interaction.commandName?.toLowerCase();
			await handleInteractionCommand(interaction, commandName);
		} catch (err) {
			await handleInteractionCommandFailure({
				interaction,
				commandName:
					interaction.commandName?.toLowerCase() || interaction.customId,
				err,
			});
		}
	});

	return registerSlashCommands;
}

export { registerInteractions };
