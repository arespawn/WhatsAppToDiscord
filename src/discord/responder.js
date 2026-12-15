import state from "../state.js";
import utils from "../utils.js";

class CommandResponder {
	constructor({ interaction, channel }) {
		this.interaction = interaction;
		this.channel = channel;
		this.replied = false;
		this.deferred = false;
		this.firstEditSent = false;
		this.ephemeral = interaction
			? interaction.channelId !== state.settings.ControlChannelID
			: false;
	}

	async defer() {
		if (!this.interaction || this.deferred || this.replied) {
			return;
		}
		await this.interaction.deferReply({ ephemeral: this.ephemeral });
		this.deferred = true;
		this.replied = true;
	}

	async send(payload) {
		const normalized =
			typeof payload === "string" ? { content: payload } : payload;
		if (this.interaction) {
			if (this.deferred) {
				if (!this.firstEditSent) {
					const reply = await this.interaction.editReply(normalized);
					this.firstEditSent = true;
					return reply;
				}
				return this.interaction.followUp({
					...normalized,
					ephemeral: this.ephemeral,
				});
			}
			if (!this.replied) {
				const reply = await this.interaction.reply({
					...normalized,
					ephemeral: this.ephemeral,
				});
				this.replied = true;
				return reply;
			}
			return this.interaction.followUp({
				...normalized,
				ephemeral: this.ephemeral,
			});
		}

		return this.channel?.send(normalized);
	}

	async sendPartitioned(text) {
		const parts = utils.discord.partitionText(text || "");
		for (const part of parts) {
			await this.send(part);
		}
	}
}

class CommandContext {
	constructor({ interaction, responder }) {
		this.interaction = interaction;
		this.responder = responder;
	}

	get channel() {
		return this.interaction?.channel ?? null;
	}

	get createdTimestamp() {
		return this.interaction?.createdTimestamp ?? Date.now();
	}

	get isControlChannel() {
		return this.channel?.id === state.settings.ControlChannelID;
	}

	async reply(payload) {
		return this.responder.send(payload);
	}

	async replyPartitioned(text) {
		return this.responder.sendPartitioned(text);
	}

	async defer() {
		return this.responder.defer();
	}

	getStringOption(name) {
		return this.interaction?.options?.getString(name);
	}

	getBooleanOption(name) {
		return this.interaction?.options?.getBoolean(name);
	}

	getIntegerOption(name) {
		return this.interaction?.options?.getInteger(name);
	}

	getNumberOption(name) {
		return this.interaction?.options?.getNumber(name);
	}

	getChannelOption(name) {
		return this.interaction?.options?.getChannel(name);
	}

	getRoleOption(name) {
		return this.interaction?.options?.getRole(name);
	}

	getUserOption(name) {
		return this.interaction?.options?.getUser(name);
	}
}

export { CommandContext, CommandResponder };
