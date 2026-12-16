import discordJs, { GatewayIntentBits } from "discord.js";
import { calls } from "./calls/bridge.js";
import {
	createDiscordClient,
	createDiscordRestOptions,
} from "./clientFactories.js";
import { registerDelivery } from "./discord/delivery.js";
import { registerForwarding } from "./discord/forwarding.js";
import { registerInteractions } from "./discord/interactions.js";
import { createMessageContext } from "./discord/messageContext.js";
import { registerTyping } from "./discord/typing.js";
import { discardWebhook } from "./discord/webhookClients.js";
import state from "./state.js";
import utils from "./utils.js";

const client = createDiscordClient({
	rest: createDiscordRestOptions(),
	// Only explicit bridge metadata or configured notifications may ping groups.
	allowedMentions: { parse: ["users"] },
	intents: [
		GatewayIntentBits.Guilds,
		GatewayIntentBits.GuildVoiceStates,
		GatewayIntentBits.GuildMessages,
		GatewayIntentBits.GuildMessageReactions,
		GatewayIntentBits.GuildMessageTyping,
		GatewayIntentBits.MessageContent,
	],
});
let controlChannel;
const setControlChannel = async () => {
	controlChannel = await utils.discord.getControlChannel();
};

const registerSlashCommands = registerInteractions(
	client,
	() => controlChannel,
);
client.on(discordJs.Events.ClientReady, async () => {
	await setControlChannel();
	await registerSlashCommands();
	await calls
		.recover(await utils.discord.getGuild())
		.catch(() => state.logger?.warn?.("Unable to clean up interrupted calls"));
});

const removeDeletedLinkedChannel = (channel) => {
	const targetJids = utils.discord.channelIdToJids?.(channel?.id) || [];
	const hostJids = utils.discord.hostChannelIdToJids?.(channel?.id) || [];
	for (const jid of [...new Set([...targetJids, ...hostJids])]) {
		delete state.chats[jid];
		discardWebhook(jid);
	}
};

client.on("channelDelete", async (channel) => {
	if (channel.id === state.settings.ControlChannelID) {
		controlChannel = await utils.discord.getControlChannel();
	} else {
		removeDeletedLinkedChannel(channel);
		state.settings.Categories = state.settings.Categories.filter(
			(id) => channel.id !== id,
		);
	}
});

client.on("threadDelete", (thread) => {
	removeDeletedLinkedChannel(thread);
});

const messages = createMessageContext();
registerTyping(client);
registerDelivery(client, messages);
registerForwarding(client, messages);

export { slashCommands } from "./discord/commands/registry.js";

const discordHandler = {
	start: async () => {
		await client.login(state.settings.Token);
		return client;
	},
	getCachedControlChannel: () => controlChannel ?? null,
	setControlChannel,
};

export default discordHandler;
