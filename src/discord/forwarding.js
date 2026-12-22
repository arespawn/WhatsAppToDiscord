import { MessageType } from "discord.js";
import {
	NEWSLETTER_SERVER_ID_WAIT_POLL_MS,
	NEWSLETTER_SERVER_ID_WAIT_TIMEOUT_MS,
	oneWayAllowsDiscordToWhatsApp,
} from "../contracts.js";
import messageStore from "../messageStore.js";
import {
	normalizeBridgeMessageId,
	waitForNewsletterServerId,
} from "../newsletterBridge.js";
import state from "../state.js";
import utils from "../utils.js";
import {
	collectMappedWhatsAppIdsForDiscordMessage,
	isNewsletterJid,
} from "./newsletters.js";

function registerForwarding(
	client,
	{
		extractForwardSnapshot,
		discordForwardContextCache,
		isBridgeWebhookId,
		isBroadcastWebhookMessage,
		consumeForwardContext,
		buildForwardContext,
		bridgePinnedMessages,
		getPinDurationSeconds,
		schedulePinExpiryNotice,
		clearPinExpiryNotice,
		deliveredMessages,
		discordMessageLocationCache,
		discordMessageLocationMissCache,
		quotedWhatsAppMessageLocationCache,
	},
) {
	client.on("raw", (packet = {}) => {
		// discord.js only emits messageDelete for cached messages. Its raw
		// event comes first, so leave a cache hit to the ordinary handler.
		if (packet.t === "MESSAGE_DELETE") {
			const { id, channel_id: channelId } = packet.d || {};
			if (!id || !channelId || !state.lastMessages?.[id]) return;
			const channel = client.channels?.cache.get(channelId);
			if (!channel || channel.messages?.cache.has(id)) return;
			return forwardDelete({ id, channelId }, true).catch(() => {
				state.logger?.warn?.("Unable to verify an uncached Discord deletion.");
			});
		}
		if (packet.t !== "MESSAGE_CREATE") {
			return;
		}

		const rawData = packet.d || {};
		const messageId = rawData.id ? String(rawData.id) : null;
		if (!messageId) {
			return;
		}

		const snapshots = Array.isArray(rawData.message_snapshots)
			? rawData.message_snapshots
			: Array.isArray(rawData.messageSnapshots)
				? rawData.messageSnapshots
				: [];
		const reference =
			rawData.message_reference || rawData.messageReference || {};
		const sourceChannelId = reference.channel_id || reference.channelId || null;
		const sourceMessageId = reference.message_id || reference.messageId || null;
		const sourceGuildId = reference.guild_id || reference.guildId || null;
		const hasForwardSignal = snapshots.length > 0;
		const hasSourceReference = Boolean(
			sourceChannelId || sourceMessageId || sourceGuildId,
		);
		const snapshot = extractForwardSnapshot(rawData);

		if (!hasForwardSignal && !hasSourceReference && !snapshot) {
			return;
		}

		discordForwardContextCache.set(messageId, {
			isForwarded: hasForwardSignal,
			sourceChannelId,
			sourceMessageId,
			sourceGuildId,
			snapshot,
		});
	});

	client.on("messageCreate", async (message) => {
		const isWebhookMessage = message.webhookId != null;

		if (
			message.author === client.user ||
			message.applicationId === client.user.id
		) {
			return;
		}

		if (isWebhookMessage) {
			if (isBridgeWebhookId(message.webhookId)) {
				return;
			}
			const isAnnouncementWebhook = isBroadcastWebhookMessage(message);
			if (isAnnouncementWebhook) {
				if (
					!state.settings.redirectWebhooks &&
					!state.settings.redirectAnnouncementWebhooks
				) {
					return;
				}
			} else if (!state.settings.redirectWebhooks) {
				return;
			}
		} else if (message.author?.bot && !state.settings.redirectBots) {
			return;
		}

		if (message.type === MessageType.ChannelPinnedMessage) {
			return;
		}

		if (message.channel.id === state.settings.ControlChannelID) {
			await message.channel.send(
				"Regular commands have been removed. Please use Discord slash commands (/) instead.",
			);
			return;
		}

		const jid = utils.discord.channelIdToJid(message.channel.id);
		if (jid == null) {
			return;
		}

		const rawForwardContext = consumeForwardContext(message.id);
		const forwardContext = buildForwardContext(message, rawForwardContext);
		const snapshot = rawForwardContext?.snapshot;
		if (snapshot) {
			message.wa2dcForwardSnapshot = snapshot;
		}
		state.waClient.ev.emit("discordMessage", { jid, message, forwardContext });
	});

	client.on("messageUpdate", async (oldMessage, message) => {
		const isWebhookMessage = message.webhookId != null;

		if (message.partial) {
			try {
				await message.fetch();
			} catch (err) {
				state.logger?.warn(err);
				return;
			}
		}

		const jid = utils.discord.channelIdToJid(message.channelId);
		if (jid == null) {
			return;
		}
		const newsletterChat = isNewsletterJid(jid);

		const oldPinned =
			typeof oldMessage?.pinned === "boolean" ? oldMessage.pinned : undefined;
		const newPinned = Boolean(message.pinned);
		const pinChanged =
			typeof oldPinned === "boolean"
				? oldPinned !== newPinned
				: newPinned === true;

		if (pinChanged) {
			const waId = state.lastMessages[message.id];
			if (waId == null) {
				await message.channel.send(
					`Couldn't ${newPinned ? "pin" : "unpin"} on WhatsApp. You can only pin messages synced with WhatsApp.`,
				);
			} else if (bridgePinnedMessages.has(message.id)) {
				bridgePinnedMessages.delete(message.id);
			} else {
				const stored = messageStore.get({ id: waId, remoteJid: jid });
				const key = stored?.key || {
					id: waId,
					remoteJid: jid,
					fromMe: stored?.key?.fromMe || false,
				};
				const pinType = newPinned ? 1 : 0;
				try {
					state.sentPins.add(key.id);
					const sentPinMsg = await state.waClient.sendMessage(jid, {
						pin: key,
						type: pinType,
						...(pinType === 1 ? { time: getPinDurationSeconds() } : {}),
					});
					const pinNoticeKey = sentPinMsg?.key
						? {
								...sentPinMsg.key,
								remoteJid: utils.whatsapp.formatJid(
									sentPinMsg.key.remoteJid || jid,
								),
								participant: utils.whatsapp.formatJid(
									sentPinMsg.key.participant || sentPinMsg.key.participantAlt,
								),
							}
						: null;
					if (pinNoticeKey?.id) {
						state.sentPins.add(pinNoticeKey.id);
					}
					if (newPinned) {
						schedulePinExpiryNotice(message, getPinDurationSeconds());
					} else {
						clearPinExpiryNotice(message.id);
					}
					setTimeout(() => state.sentPins.delete(key.id), 5 * 60 * 1000);
					if (pinNoticeKey?.id) {
						setTimeout(
							() => state.sentPins.delete(pinNoticeKey.id),
							5 * 60 * 1000,
						);
						try {
							await state.waClient.sendMessage(pinNoticeKey.remoteJid, {
								delete: pinNoticeKey,
							});
						} catch (err) {
							state.logger?.debug?.(
								{ err },
								"Failed to delete local pin notice",
							);
						}
					}
				} catch (err) {
					state.logger?.error(
						{ err },
						"Failed to sync Discord pin to WhatsApp",
					);
				}
			}
		}

		// The bridge updates its own call cards in linked chats. They never have a WhatsApp edit target.
		if (client.user?.id && message.author?.id === client.user.id) return;
		if (message.editedTimestamp == null || isWebhookMessage) {
			return;
		}

		if (newsletterChat) {
			await message.channel.send(
				"Newsletter message editing isn't supported by Baileys yet. Please edit the message directly in WhatsApp on your phone.",
			);
			return;
		}

		const messageId = state.lastMessages[message.id];
		if (messageId == null) {
			if (message.author?.bot && !state.settings.redirectBots) {
				return;
			}
			const reason = `Couldn't edit the message. You can only edit the last ${state.settings.lastMessageStorage} messages.`;
			await message.channel.send(reason);
			return;
		}

		if ((message.content || "").trim() === "") {
			await message.channel.send(
				"Edited message has no text to send to WhatsApp.",
			);
			return;
		}

		state.waClient.ev.emit("discordEdit", { jid, message });
	});

	const forwardDelete = async (message, uncached = false) => {
		deliveredMessages.delete(message?.id);
		delete state.reactions[message?.id];
		clearPinExpiryNotice(message?.id);
		discordMessageLocationCache.delete(message?.id);
		discordMessageLocationMissCache.delete(message?.id);
		quotedWhatsAppMessageLocationCache.delete(message?.id);
		discordForwardContextCache.delete(message?.id);
		if (!state.settings.DeleteMessages) {
			return;
		}

		const jid = utils.discord.channelIdToJid(message.channelId);
		if (jid == null) {
			return;
		}

		if (
			uncached &&
			(!oneWayAllowsDiscordToWhatsApp(state.settings.oneWay) ||
				isNewsletterJid(jid) ||
				jid.endsWith("@broadcast") ||
				!utils.whatsapp.inWhitelist({ key: { remoteJid: jid } }))
		)
			return;

		const waIds = [];
		for (const [waId, dcId] of Object.entries(state.lastMessages)) {
			if (dcId === message.id && waId !== message.id) {
				waIds.push(waId);
			}
		}
		const normalizedWaIds = [
			...new Set(
				waIds.map((id) => normalizeBridgeMessageId(id)).filter(Boolean),
			),
		];
		const newsletterChat = isNewsletterJid(jid);
		if (newsletterChat) {
			if (
				message.webhookId == null &&
				!(message.author?.bot && !state.settings.redirectBots) &&
				message.author?.id !== client.user.id
			) {
				await message.channel.send(
					"Newsletter message deletion isn't supported by Baileys yet. Please delete the message directly in WhatsApp on your phone.",
				);
			}
			for (const waId of normalizedWaIds) {
				delete state.lastMessages[waId];
				quotedWhatsAppMessageLocationCache.delete(waId);
			}
			delete state.lastMessages[message.id];
			clearPinExpiryNotice(message.id);
			return;
		}
		// A gateway delete has no author. Require both the saved mapping and
		// an outgoing key in this chat for each item, including album children.
		const waIdsToDelete = uncached
			? normalizedWaIds.filter((id) => {
					const stored = messageStore.get({ id, remoteJid: jid });
					if (stored?.wa2dcBotPoll) return false;
					const key = stored?.key;
					return key?.fromMe === true && key.id === id && key.remoteJid === jid;
				})
			: normalizedWaIds;
		if (uncached && !waIdsToDelete.includes(state.lastMessages[message.id]))
			return;
		if (message.webhookId != null && waIdsToDelete.length === 0) {
			return;
		}

		if (
			message.author?.bot &&
			!state.settings.redirectBots &&
			waIdsToDelete.length === 0
		) {
			return;
		}

		if (message.author?.id === client.user.id) {
			return;
		}

		if (waIdsToDelete.length === 0) {
			const reason = `Couldn't delete the message. You can only delete the last ${state.settings.lastMessageStorage} messages.`;
			await message.channel.send(reason);
			return;
		}

		for (const waId of waIdsToDelete) {
			state.waClient.ev.emit("discordDelete", {
				jid,
				id: waId,
				discordMessageId: message.id,
			});
		}
		for (const waId of waIdsToDelete) {
			delete state.lastMessages[waId];
			quotedWhatsAppMessageLocationCache.delete(waId);
		}
		delete state.lastMessages[message.id];
		clearPinExpiryNotice(message.id);
	};
	client.on("messageDelete", forwardDelete);

	const forwardReaction = async (reaction, user, removed) => {
		const jid = utils.discord.channelIdToJid(reaction.message.channel.id);
		if (jid == null) {
			return;
		}
		const newsletterChat = isNewsletterJid(jid);
		const isBotUser = user?.id === state.dcClient?.user?.id;
		if (
			isBotUser &&
			reaction.emoji?.name === "☑️" &&
			(reaction.message.webhookId != null ||
				deliveredMessages.has(reaction.message.id))
		) {
			return;
		}
		let messageId =
			normalizeBridgeMessageId(state.lastMessages?.[reaction.message.id]) ||
			collectMappedWhatsAppIdsForDiscordMessage(reaction.message.id)[0] ||
			null;
		if (messageId) {
			state.lastMessages[reaction.message.id] = messageId;
			state.lastMessages[messageId] = reaction.message.id;
		}
		// Once there is a mapping the WhatsApp handler owns the ACK wait and fetch.
		if (newsletterChat && !messageId) {
			const resolvedServerId = await waitForNewsletterServerId({
				discordMessageId: reaction.message.id,
				candidateId: messageId,
				timeoutMs: NEWSLETTER_SERVER_ID_WAIT_TIMEOUT_MS,
				pollMs: NEWSLETTER_SERVER_ID_WAIT_POLL_MS,
			});
			if (resolvedServerId) {
				messageId = resolvedServerId;
				state.lastMessages[reaction.message.id] = resolvedServerId;
				state.lastMessages[resolvedServerId] = reaction.message.id;
			}
		}
		if (messageId == null) {
			if (
				reaction.message.webhookId == null &&
				reaction.message.author?.bot &&
				!state.settings.redirectBots
			) {
				return;
			}
			const action = removed ? "remove" : "send";
			const reason = newsletterChat
				? `Couldn't ${action} the reaction because the newsletter server message ID is still unavailable.`
				: `Couldn't ${action} the reaction. You can only react to last ${state.settings.lastMessageStorage} messages.`;
			await reaction.message.channel.send(reason);
			return;
		}
		if (isBotUser) {
			return;
		}
		const selfJid =
			state.waClient?.user?.id &&
			utils.whatsapp.formatJid(state.waClient.user.id);
		if (selfJid && state.reactions[reaction.message.id]?.[selfJid]) {
			const prev = state.reactions[reaction.message.id][selfJid];
			await reaction.message.reactions.cache
				.get(prev)
				?.remove()
				.catch(() => {});
			delete state.reactions[reaction.message.id][selfJid];
			if (!Object.keys(state.reactions[reaction.message.id]).length) {
				delete state.reactions[reaction.message.id];
			}
		}
		state.waClient.ev.emit("discordReaction", {
			jid,
			reaction,
			removed,
			messageId,
		});
	};
	client.on("messageReactionAdd", (reaction, user) =>
		forwardReaction(reaction, user, false),
	);
	client.on("messageReactionRemove", (reaction, user) =>
		forwardReaction(reaction, user, true),
	);
}

export { registerForwarding };
