import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import state from "../state.js";
import storage from "../storage.js";
import { updater } from "../updater.js";

const UPDATE_BUTTON_IDS = {
	APPLY: "wa2dc:update",
	SKIP: "wa2dc:skip-update",
};
const ROLLBACK_BUTTON_ID = "wa2dc:rollback";
const updatePrompts = {
	updateButtonIds: UPDATE_BUTTON_IDS,
	rollbackButtonId: ROLLBACK_BUTTON_ID,
	async _fetchUpdatePromptMessage() {
		const ref = state.settings.UpdatePromptMessage;
		if (!ref?.messageId) {
			return null;
		}
		const channelId = ref.channelId || state.settings.ControlChannelID;
		try {
			const channel = await this.getChannel(channelId);
			if (!channel) {
				state.settings.UpdatePromptMessage = null;
				return null;
			}
			const message = await channel.messages.fetch(ref.messageId);
			return message;
		} catch (err) {
			state.logger?.debug?.(
				{ err },
				"Failed to fetch stored update prompt message",
			);
			state.settings.UpdatePromptMessage = null;
			return null;
		}
	},
	async ensureUpdatePrompt(updateInfo) {
		if (!updateInfo) {
			await this.clearUpdatePrompt();
			return;
		}
		const content = updater.formatUpdateMessage(updateInfo);
		const buttons = [];
		if (updateInfo.canSelfUpdate) {
			buttons.push(
				new ButtonBuilder()
					.setCustomId(UPDATE_BUTTON_IDS.APPLY)
					.setLabel("Update")
					.setStyle(ButtonStyle.Primary),
			);
		}
		buttons.push(
			new ButtonBuilder()
				.setCustomId(UPDATE_BUTTON_IDS.SKIP)
				.setLabel("Skip update")
				.setStyle(ButtonStyle.Secondary),
		);
		const components = [new ActionRowBuilder().addComponents(...buttons)];

		let message = await this._fetchUpdatePromptMessage();
		if (message) {
			await message.edit({ content, components });
			return;
		}

		const channel = await this.getControlChannel();
		if (!channel) {
			return;
		}
		message = await channel.send({ content, components });
		state.settings.UpdatePromptMessage = {
			channelId: channel.id,
			messageId: message.id,
		};
		try {
			await storage.save();
		} catch (err) {
			state.logger?.warn({ err }, "Failed to persist update prompt metadata");
		}
	},
	async clearUpdatePrompt() {
		const ref = state.settings.UpdatePromptMessage;
		const hadStoredMessage = Boolean(ref);
		if (ref?.messageId) {
			const message = await this._fetchUpdatePromptMessage();
			await message?.delete().catch(() => {});
		}
		state.settings.UpdatePromptMessage = null;
		if (hadStoredMessage) {
			try {
				await storage.save();
			} catch (err) {
				state.logger?.warn(
					{ err },
					"Failed to persist cleared update prompt metadata",
				);
			}
		}
	},
	async syncUpdatePrompt() {
		try {
			if (state.updateInfo) {
				await this.ensureUpdatePrompt(state.updateInfo);
			} else {
				await this.clearUpdatePrompt();
			}
		} catch (err) {
			state.logger?.warn({ err }, "Failed to sync update prompt");
		}
	},
	async _fetchRollbackPromptMessage() {
		const ref = state.settings.RollbackPromptMessage;
		if (!ref?.messageId) {
			return null;
		}
		const channelId = ref.channelId || state.settings.ControlChannelID;
		try {
			const channel = await this.getChannel(channelId);
			if (!channel) {
				state.settings.RollbackPromptMessage = null;
				return null;
			}
			const message = await channel.messages.fetch(ref.messageId);
			return message;
		} catch (err) {
			state.logger?.debug?.(
				{ err },
				"Failed to fetch stored rollback prompt message",
			);
			state.settings.RollbackPromptMessage = null;
			return null;
		}
	},
	async ensureRollbackPrompt() {
		if (updater.isNode) {
			await this.clearRollbackPrompt();
			return;
		}
		const hasBackup = await updater.hasBackup();
		if (!hasBackup) {
			await this.clearRollbackPrompt();
			return;
		}
		const content =
			"A backup of the previous version is available. Use the button below to roll back if you encounter issues.";
		const components = [
			new ActionRowBuilder().addComponents(
				new ButtonBuilder()
					.setCustomId(ROLLBACK_BUTTON_ID)
					.setLabel("Roll back")
					.setStyle(ButtonStyle.Danger),
			),
		];
		let message = await this._fetchRollbackPromptMessage();
		if (message) {
			await message.edit({ content, components });
			return;
		}
		const channel = await this.getControlChannel();
		if (!channel) {
			return;
		}
		message = await channel.send({ content, components });
		state.settings.RollbackPromptMessage = {
			channelId: channel.id,
			messageId: message.id,
		};
		try {
			await storage.save();
		} catch (err) {
			state.logger?.warn({ err }, "Failed to persist rollback prompt metadata");
		}
	},
	async clearRollbackPrompt() {
		const ref = state.settings.RollbackPromptMessage;
		const hadStoredMessage = Boolean(ref);
		if (ref?.messageId) {
			const message = await this._fetchRollbackPromptMessage();
			await message?.delete().catch(() => {});
		}
		state.settings.RollbackPromptMessage = null;
		if (hadStoredMessage) {
			try {
				await storage.save();
			} catch (err) {
				state.logger?.warn(
					{ err },
					"Failed to persist cleared rollback prompt metadata",
				);
			}
		}
	},
	async syncRollbackPrompt() {
		try {
			if (updater.isNode) {
				await this.clearRollbackPrompt();
				return;
			}
			const hasBackup = await updater.hasBackup();
			if (hasBackup) {
				await this.ensureRollbackPrompt();
			} else {
				await this.clearRollbackPrompt();
			}
		} catch (err) {
			state.logger?.warn({ err }, "Failed to sync rollback prompt");
		}
	},
};

export { updatePrompts };
