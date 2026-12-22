import { calls } from "../calls/bridge.js";
import { callButton } from "../calls/commands.js";
import { buildInviteLink } from "../discordPermissions.js";
import state from "../state.js";
import utils from "../utils.js";
import { extraCommands } from "./commands/extra.js";
import { pollInteraction } from "./commands/pollActions.js";
import {
	commandHandlers,
	resolveCommand,
	slashCommands,
} from "./commands/registry.js";
import { CommandContext, CommandResponder } from "./responder.js";

// Discord may omit empty subcommand options. discord.js distinguishes them from [].
function omitEmptyOptions(option) {
	if (!option.options) return option;
	return {
		...option,
		options: option.options.length
			? option.options.map(omitEmptyOptions)
			: undefined,
	};
}

// Discord removes overrides on rename/deletion. A restriction on a single old
// action cannot safely be copied to every action under the new command.
async function registerGuildCommands(manager, appId, warn) {
	const current = await manager.fetch();
	const planned = new Map(
		slashCommands.map((command) => [command.name, command]),
	);
	const unchanged = (command) => {
		const next = planned.get(command.name);
		return (
			!!next &&
			!command.nsfw &&
			command.defaultMemberPermissions == null &&
			(command.equals?.(next) || command.equals?.(omitEmptyOptions(next)))
		);
	};
	if (current.size === planned.size && [...current.values()].every(unchanged))
		return;

	const rules = await manager.permissions.fetch();
	for (const [id, permissions] of rules) {
		if (id === appId || !permissions.length) continue;
		const old = current.get(id);
		if (!old || !unchanged(old)) {
			return warn(old ? `/${old.name}` : "an unrecognized command");
		}
	}
	for (const old of current.values()) {
		if (old.defaultMemberPermissions != null || old.nsfw)
			return warn(`/${old.name}`);
	}
	await manager.set(slashCommands);
}

function registerInteractions(client, getControlChannel) {
	let slashRegisterWarned = false;
	const registerSlashCommands = async () => {
		try {
			const guild = await utils.discord.getGuild();
			if (!guild) {
				state.logger?.error("Failed to load guild while registering commands.");
				return;
			}
			await registerGuildCommands(
				guild.commands,
				client.user.id,
				async (name) => {
					const warning = `Slash commands were left unchanged because ${name} has custom access restrictions. An administrator must review Server Settings → Integrations and protect the affected actions with app-wide rules before clearing old command overrides and restarting WA2DC.`;
					state.logger?.warn?.(warning);
					await getControlChannel()?.send({
						content: warning,
						allowedMentions: { parse: [] },
					});
				},
			);
		} catch (err) {
			state.logger?.error({ err }, "Failed to register slash commands");
			const missingAccess =
				err?.code === 50001 || /Missing Access/i.test(err?.message || "");
			if (!missingAccess && !slashRegisterWarned) {
				slashRegisterWarned = true;
				getControlChannel()
					?.send(
						"Could not verify or register slash commands. Check Discord access and the bot logs before restarting.",
					)
					.catch(() => {});
			}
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
		if (Object.hasOwn(extraCommands, commandName)) responder.ephemeral = true;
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
		// Discord REST errors can contain the message body. Log only the API code.
		const logContext = {
			code: Number(err?.code) || undefined,
			commandName,
			interactionId: interaction?.id,
			channelId: interaction?.channelId,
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
				ephemeral: true,
			});
		} catch (replyErr) {
			state.logger?.warn?.(
				{ code: Number(replyErr?.code) || undefined, commandName },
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
			if (
				(interaction.isButton() || interaction.isStringSelectMenu?.()) &&
				interaction.customId?.startsWith("wa-poll:")
			) {
				await pollInteraction(interaction);
				return;
			}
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

			if (!interaction.isChatInputCommand?.()) {
				return;
			}

			const commandName = resolveCommand(interaction);
			await handleInteractionCommand(interaction, commandName);
		} catch (err) {
			await handleInteractionCommandFailure({
				interaction,
				commandName: interaction.commandName || "component",
				err,
			});
		}
	});

	return registerSlashCommands;
}

export { registerInteractions };
