import { generateMessageIDV2 } from "baileys";
import { directUser, localAlias } from "../internal/directUser.js";
import state from "../state.js";
import utils from "../utils.js";
import { deleted } from "./messageStore.js";
import { allowsDiscordToWhatsApp } from "./routing.js";

const lifetime = 60 * 60 * 1000;
const capacity = 10000;
const destination = (jid) =>
	directUser(jid) ?? (/^\d+(?:-\d+)?@g\.us$/.test(jid) ? jid : null);

// One managed socket survives reconnects. Keep only IDs and share a single
// warning reservation across all outgoing parts of each Discord post.
export function createDeliveryWarnings(
	client,
	isActive = () => state.waClient === client && !state.shutdownRequested,
) {
	const parts = new Map();
	const sources = new Map();

	function prune(map) {
		for (const [id, source] of map) {
			if (map.size < capacity && source.expires > Date.now()) break;
			map.delete(id);
		}
	}

	function forPost(message, target) {
		const jid = destination(target);
		const account = client.user?.id;
		const channelId = message.channelId ?? message.channel?.id;
		const guildId = message.guildId ?? message.channel?.guildId;
		const id = message.id;
		if (!account || !jid || !id || !channelId || !guildId) return;
		prune(sources);
		let source = sources.get(id);
		if (!source) {
			source = {
				id,
				channelId,
				guildId,
				account,
				jid,
				expires: Date.now() + lifetime,
			};
			sources.set(id, source);
		}
		if (
			source.jid !== jid ||
			source.channelId !== channelId ||
			source.guildId !== guildId ||
			source.account !== account
		)
			return;
		return (partId = generateMessageIDV2(account)) => {
			prune(parts);
			parts.set(partId, source);
			return partId;
		};
	}

	async function reject(key) {
		const source = parts.get(key.id);
		if (!source || key.fromMe !== true || source.warned) return;
		const { channelId, guildId, account, id, jid } = source;
		try {
			const remote = destination(key.remoteJid);
			if (!remote) return;
			if (!isActive() || source.expires <= Date.now()) return;
			const alias = await localAlias(client, jid);
			if (remote !== jid && remote !== alias) return;
			const current = () => {
				const links = utils.discord.channelIdToJids(channelId);
				return (
					isActive() &&
					client.user?.id === account &&
					guildId === state.settings.GuildID &&
					channelId !== state.settings.ControlChannelID &&
					source.expires > Date.now() &&
					parts.get(key.id) === source &&
					sources.get(id) === source &&
					links.length === 1 &&
					(links[0] === jid || (alias && links[0] === alias)) &&
					allowsDiscordToWhatsApp() &&
					utils.whatsapp.inWhitelist({
						key: { remoteJid: jid, remoteJidAlt: alias },
					}) &&
					!deleted(key) &&
					!deleted({ ...key, remoteJid: jid })
				);
			};
			if (source.warned || !current()) return;
			source.warned = true;
			const channel = await utils.discord.getChannel(channelId);
			if (!channel) {
				state.logger?.warn?.(
					"Could not access the Discord channel for a WhatsApp rejection",
				);
				return;
			}
			if (channel.id !== channelId || channel.guildId !== guildId || !current())
				return;
			const post = await channel.messages.fetch({ message: id, force: true });
			if (post?.id !== id || post.channelId !== channelId || !current()) return;
			await post.react("⚠️");
		} catch {
			state.logger?.warn?.(
				"Could not mark a rejected WhatsApp send on Discord",
			);
		}
	}

	return {
		forPost,
		reject,
		clear() {
			parts.clear();
			sources.clear();
		},
	};
}
