import {
	proto,
	updateMessageWithPollUpdate,
	WAMessageStatus,
	WAMessageStubType,
} from "baileys";
import messageStore from "../messageStore.js";
import {
	getNewsletterAckError,
	getNewsletterServerIdFromMessage,
	getPendingNewsletterSend,
	isLikelyNewsletterServerId,
	isNewsletterJid,
	normalizeBridgeMessageId,
	noteNewsletterAckError,
	resolveNewsletterAckWaiters,
} from "../newsletterBridge.js";
import { getPollOptions } from "../pollUtils.js";
import state from "../state.js";
import utils from "../utils.js";
import { storeMessage } from "./messageStore.js";
import {
	mapNewsletterServerIdFromOutbound,
	mapPendingNewsletterServerId,
} from "./newsletterMapping.js";
import {
	formatPollForDiscord,
	getPollCreation,
	handlePollUpdateMessage,
} from "./polls.js";
import { allowsWhatsAppToDiscord, normalizeSendJid } from "./routing.js";

const isPinInChatMessage = (message = {}) => !!message?.pinInChatMessage;

function registerIncomingMessages({ client, onEvent, echoes }) {
	const handleUpsert = async (update) => {
		if (["notify", "append"].includes(update.type)) {
			for await (const rawMessage of update.messages) {
				const messageId = normalizeBridgeMessageId(
					utils.whatsapp.getId(rawMessage),
				);
				const outboundId = normalizeBridgeMessageId(rawMessage?.key?.id);
				const serverId = normalizeBridgeMessageId(
					getNewsletterServerIdFromMessage(rawMessage),
				);
				const remoteJid = normalizeSendJid(
					rawMessage?.key?.remoteJid ||
						rawMessage?.chatId ||
						rawMessage?.attrs?.from,
				);
				const newsletterChat = isNewsletterJid(remoteJid);
				if (newsletterChat) {
					const resolvedServerId = normalizeBridgeMessageId(
						serverId || messageId || outboundId,
					);
					const pending =
						serverId && outboundId
							? getPendingNewsletterSend({ jid: remoteJid, outboundId })
							: null;
					mapPendingNewsletterServerId({
						jid: remoteJid,
						serverId: resolvedServerId,
						pending,
						message: rawMessage,
						source: "messages.upsert",
					});
				}
				const sentCandidates = [
					...new Set([messageId, outboundId, serverId].filter(Boolean)),
				];
				if (sentCandidates.some((id) => state.sentMessages.has(id))) {
					if (newsletterChat) {
						mapNewsletterServerIdFromOutbound({ outboundId, serverId });
					}
					sentCandidates.forEach((id) => {
						state.sentMessages.delete(id);
					});
					continue;
				}
				if (newsletterChat && rawMessage?.key?.fromMe) {
					const rejectedId = sentCandidates.find((id) =>
						getNewsletterAckError(id),
					);
					if (rejectedId) {
						const ackError = getNewsletterAckError(rejectedId);
						state.logger?.debug?.(
							{
								jid: remoteJid,
								outboundId,
								messageId,
								serverId,
								rejectedId,
								error: ackError,
							},
							"Skipping newsletter fromMe upsert for ack-rejected send",
						);
						continue;
					}
				}
				if (
					newsletterChat &&
					rawMessage?.key?.fromMe &&
					outboundId &&
					state.lastMessages[outboundId]
				) {
					mapNewsletterServerIdFromOutbound({ outboundId, serverId });
					continue;
				}
				const messageType = utils.whatsapp.getMessageType(rawMessage);
				if (
					!utils.whatsapp.inWhitelist(rawMessage) ||
					!utils.whatsapp.sentAfterStart(rawMessage) ||
					!messageType
				)
					continue;

				// A mapped edit is a patch. Keep the original payload for retries and message secrets.
				if (messageType !== "editedMessage" || !state.lastMessages[messageId])
					storeMessage(rawMessage);

				if (
					utils.whatsapp.isStatusBroadcast(rawMessage) &&
					!state.settings.MirrorWAStatuses
				) {
					continue;
				}

				if (messageType === "pollUpdateMessage") {
					const handled = await handlePollUpdateMessage(client, rawMessage);
					if (handled) continue;
				}

				const channelJid = await utils.whatsapp.getChannelJid(rawMessage);
				if (!channelJid) {
					continue;
				}

				if (isPinInChatMessage(rawMessage.message)) {
					const { pinInChatMessage } = rawMessage.message;
					const targetKey = {
						...pinInChatMessage.key,
						remoteJid: utils.whatsapp.formatJid(
							pinInChatMessage.key?.remoteJid || channelJid,
						),
					};
					const isPin =
						pinInChatMessage.type ===
							proto.Message.PinInChatMessage.Type.PIN_FOR_ALL ||
						pinInChatMessage.type === 1;
					const pinNoticeKey = rawMessage?.key?.id
						? {
								...rawMessage.key,
								remoteJid: utils.whatsapp.formatJid(
									rawMessage.key.remoteJid || channelJid,
								),
								participant: utils.whatsapp.formatJid(
									rawMessage.key.participant || rawMessage.key.participantAlt,
								),
							}
						: null;
					const isSelfPin =
						state.sentPins.has(targetKey.id) ||
						(pinNoticeKey?.id && state.sentPins.has(pinNoticeKey.id));
					if (isSelfPin) {
						state.sentPins.delete(targetKey.id);
						if (pinNoticeKey?.id) state.sentPins.delete(pinNoticeKey.id);
						if (pinNoticeKey?.id) {
							try {
								await client.sendMessage(pinNoticeKey.remoteJid, {
									delete: pinNoticeKey,
								});
							} catch (err) {
								state.logger?.debug?.(
									{ err },
									"Failed to delete local pin notice",
								);
							}
						}
					} else {
						state.dcClient.emit("whatsappPin", {
							jid: channelJid,
							key: targetKey,
							pinned: isPin,
							actor: await utils.whatsapp.getSenderName(rawMessage),
						});
					}
					continue;
				}

				const senderJid = await utils.whatsapp.getSenderJid(
					rawMessage,
					rawMessage.key?.fromMe,
					channelJid,
				);
				const pollCreation = getPollCreation(rawMessage.message);
				if (pollCreation) {
					const pollText = formatPollForDiscord(rawMessage);
					const name = await utils.whatsapp.getSenderName(
						rawMessage,
						senderJid,
					);
					const pollOptions = getPollOptions(pollCreation);
					state.dcClient.emit("whatsappMessage", {
						id: utils.whatsapp.getId(rawMessage),
						name,
						content: pollText || pollCreation.name || "Poll",
						quote: await utils.whatsapp.getQuote(rawMessage, channelJid),
						file: null,
						profilePic: await utils.whatsapp.getProfilePic(
							rawMessage,
							senderJid,
							client,
						),
						channelJid,
						isGroup: utils.whatsapp.isGroup(rawMessage),
						isForwarded: utils.whatsapp.isForwarded(
							rawMessage.message,
							rawMessage?.message?.messageContextInfo,
						),
						isEdit: false,
						isPoll: true,
						pollOptions,
						pollSelectableCount:
							pollCreation.selectableOptionsCount ||
							pollCreation.selectableCount ||
							1,
					});
					const ts = utils.whatsapp.getTimestamp(rawMessage);
					if (ts > state.startTime) state.startTime = ts;
					continue;
				}

				const [nMsgType, message] = utils.whatsapp.getMessage(
					rawMessage,
					messageType,
				);
				if (messageType === "editedMessage" && (!nMsgType || message == null))
					continue;
				const { content, discordMentions, discordMentionEveryone } =
					await utils.whatsapp.getContent(message, nMsgType, messageType, {
						mentionTarget: "discord",
					});
				state.dcClient.emit("whatsappMessage", {
					id: utils.whatsapp.getId(rawMessage),
					name: await utils.whatsapp.getSenderName(rawMessage, senderJid),
					content,
					quote: await utils.whatsapp.getQuote(rawMessage, channelJid),
					file: await utils.whatsapp.getFile(rawMessage, messageType),
					profilePic: await utils.whatsapp.getProfilePic(
						rawMessage,
						senderJid,
						client,
					),
					channelJid,
					isGroup: utils.whatsapp.isGroup(rawMessage),
					isForwarded: utils.whatsapp.isForwarded(
						message,
						rawMessage?.message?.messageContextInfo,
					),
					isEdit: messageType === "editedMessage",
					discordMentions,
					discordMentionEveryone,
				});
				const ts = utils.whatsapp.getTimestamp(rawMessage);
				if (ts > state.startTime) state.startTime = ts;
			}
		}
	};
	onEvent("messages.upsert", handleUpsert);

	onEvent("messages.reaction", async (reactions) => {
		for await (const rawReaction of reactions) {
			if (
				!utils.whatsapp.inWhitelist(rawReaction) ||
				!utils.whatsapp.sentAfterStart(rawReaction)
			)
				continue;

			const msgId = utils.whatsapp.getId(rawReaction);
			if (utils.whatsapp.isStatusBroadcast(rawReaction)) {
				if (!state.settings.MirrorWAStatuses || !allowsWhatsAppToDiscord())
					continue;
				if (
					rawReaction.reaction?.key?.fromMe !== false &&
					echoes.consume(
						"status@broadcast",
						msgId,
						rawReaction.reaction?.text || "",
						"status",
					)
				)
					continue;
			}
			if (state.sentReactions.has(msgId)) {
				state.sentReactions.delete(msgId);
				continue;
			}

			state.dcClient.emit("whatsappReaction", {
				id: msgId,
				jid: await utils.whatsapp.getChannelJid(rawReaction),
				text: rawReaction.reaction.text,
				author: await utils.whatsapp.getSenderJid(
					rawReaction,
					rawReaction.key.fromMe,
				),
			});
			const ts = utils.whatsapp.getTimestamp(rawReaction);
			if (ts > state.startTime) state.startTime = ts;
		}
	});

	onEvent("newsletter.reaction", async (update = {}) => {
		const jid = utils.whatsapp.formatJid(update?.id);
		if (!isNewsletterJid(jid) || !allowsWhatsAppToDiscord()) {
			return;
		}
		if (!utils.whatsapp.inWhitelist({ key: { remoteJid: jid } })) {
			return;
		}

		const serverId =
			typeof update?.server_id === "string"
				? update.server_id.trim()
				: String(update?.server_id || "").trim();
		if (!serverId) {
			return;
		}
		const reactionCode =
			typeof update?.reaction?.code === "string"
				? update.reaction.code.trim()
				: "";
		const removed = Boolean(update?.reaction?.removed) || !reactionCode;
		if (echoes.consume(jid, serverId, removed ? "" : reactionCode, "typed"))
			return;
		const syntheticAuthor = reactionCode
			? `newsletter:${serverId}:${reactionCode}`
			: `newsletter:${serverId}`;

		state.dcClient.emit("whatsappReaction", {
			id: serverId,
			jid,
			text: removed ? "" : reactionCode,
			author: syntheticAuthor,
		});
	});

	onEvent("messages.delete", async (updates) => {
		const keys = "keys" in updates ? updates.keys : updates;
		for (const key of keys) {
			if (!utils.whatsapp.inWhitelist({ key })) continue;
			const jid = await utils.whatsapp.getChannelJid({ key });
			if (!jid) continue;
			const id = getNewsletterServerIdFromMessage({ key }) || key?.id;
			if (!id) continue;
			state.dcClient.emit("whatsappDelete", {
				id,
				jid,
			});
		}
	});

	onEvent("messages.update", async (updates) => {
		for (const { update, key } of updates) {
			// Outside a buffered batch Baileys sends the same edit separately.
			if (
				update?.message?.editedMessage &&
				key?.id &&
				key.remoteJid &&
				typeof state.lastMessages[key.id] === "string" &&
				allowsWhatsAppToDiscord()
			) {
				await handleUpsert({ type: "notify", messages: [{ ...update, key }] });
			}
			const normalizedRemoteJid = normalizeSendJid(key?.remoteJid);
			if (
				key?.fromMe &&
				update?.status === WAMessageStatus.SERVER_ACK &&
				isNewsletterJid(normalizedRemoteJid)
			) {
				// Baileys emits the accepted post's server ID on the nested key.
				// Match the exact send so an out-of-order ACK cannot claim a sibling.
				const outboundId = normalizeBridgeMessageId(key.id);
				const serverId = getNewsletterServerIdFromMessage(update);
				const pending =
					outboundId &&
					getPendingNewsletterSend({ jid: normalizedRemoteJid, outboundId });
				if (
					pending &&
					isLikelyNewsletterServerId(serverId) &&
					!getNewsletterAckError(outboundId) &&
					(!update.key?.id || update.key.id === key.id) &&
					(!update.key?.remoteJid ||
						normalizeSendJid(update.key.remoteJid) === normalizedRemoteJid)
				) {
					const mapped = mapPendingNewsletterServerId({
						jid: normalizedRemoteJid,
						serverId,
						pending,
						source: "messages.update",
					});
					if (mapped) resolveNewsletterAckWaiters(outboundId, null);
				}
			}
			if (
				key?.fromMe &&
				update?.status === WAMessageStatus.ERROR &&
				isNewsletterJid(normalizedRemoteJid)
			) {
				const [errorCodeRaw] = Array.isArray(update?.messageStubParameters)
					? update.messageStubParameters
					: [];
				const errorCode = normalizeBridgeMessageId(errorCodeRaw) || "unknown";
				noteNewsletterAckError({
					messageId: key?.id,
					jid: normalizedRemoteJid,
					errorCode,
				});
				state.logger?.warn?.(
					{
						jid: normalizedRemoteJid,
						id: key?.id,
						error: errorCode,
					},
					"Newsletter send failed with ack error",
				);
			}
			if (Array.isArray(update.pollUpdates) && update.pollUpdates.length) {
				const pollMessage = messageStore.get({
					...key,
					remoteJid: utils.whatsapp.formatJid(key?.remoteJid),
				});
				if (!pollMessage) {
					state.logger?.warn(
						{ key },
						"Received poll update without stored poll creation message",
					);
					continue;
				}
				for (const pollUpdate of update.pollUpdates) {
					updateMessageWithPollUpdate(pollMessage, pollUpdate);
				}
				storeMessage(pollMessage);
				const pollText = formatPollForDiscord(pollMessage);
				const channelJid = await utils.whatsapp.getChannelJid({ key });
				if (pollText && channelJid) {
					state.dcClient.emit("whatsappMessage", {
						id: key.id,
						name: await utils.whatsapp.getSenderName(pollMessage),
						content: pollText,
						channelJid,
						profilePic: await utils.whatsapp.getProfilePic(pollMessage),
						isGroup: utils.whatsapp.isGroup({ key }),
						isForwarded: false,
						isEdit: true,
						isPoll: true,
						pollOptions: getPollOptions(getPollCreation(pollMessage.message)),
						pollSelectableCount:
							pollMessage?.message?.pollCreationMessage
								?.selectableOptionsCount ||
							pollMessage?.message?.pollCreationMessage?.selectableCount ||
							pollMessage?.message?.pollCreationMessageV2
								?.selectableOptionsCount ||
							pollMessage?.message?.pollCreationMessageV2?.selectableCount ||
							pollMessage?.message?.pollCreationMessageV3
								?.selectableOptionsCount ||
							pollMessage?.message?.pollCreationMessageV3?.selectableCount ||
							pollMessage?.message?.pollCreationMessageV4
								?.selectableOptionsCount ||
							pollMessage?.message?.pollCreationMessageV4?.selectableCount ||
							1,
					});
				}
				continue;
			}
			if (isPinInChatMessage(update.message)) {
				const { pinInChatMessage } = update.message;
				const targetKey = {
					...pinInChatMessage.key,
					remoteJid: utils.whatsapp.formatJid(
						pinInChatMessage.key?.remoteJid || key?.remoteJid,
					),
				};
				const isPin =
					pinInChatMessage.type ===
						proto.Message.PinInChatMessage.Type.PIN_FOR_ALL ||
					pinInChatMessage.type === 1;
				const pinNoticeKey = key?.id
					? {
							...key,
							remoteJid: utils.whatsapp.formatJid(
								key.remoteJid || targetKey.remoteJid,
							),
							participant: utils.whatsapp.formatJid(
								key.participant || key.participantAlt,
							),
						}
					: null;
				const isSelfPin =
					state.sentPins.has(targetKey.id) ||
					(pinNoticeKey?.id && state.sentPins.has(pinNoticeKey.id));
				if (isSelfPin) {
					state.sentPins.delete(targetKey.id);
					if (pinNoticeKey?.id) state.sentPins.delete(pinNoticeKey.id);
					if (pinNoticeKey?.id) {
						try {
							await client.sendMessage(pinNoticeKey.remoteJid, {
								delete: pinNoticeKey,
							});
						} catch (err) {
							state.logger?.debug?.(
								{ err },
								"Failed to delete local pin notice",
							);
						}
					}
				} else {
					state.dcClient.emit("whatsappPin", {
						jid: await utils.whatsapp.getChannelJid({ key }),
						key: targetKey,
						pinned: isPin,
						actor: await utils.whatsapp.getSenderName({ ...update, key }),
					});
				}
				continue;
			}
			if (
				typeof update.status !== "undefined" &&
				key.fromMe &&
				[WAMessageStatus.READ, WAMessageStatus.PLAYED].includes(update.status)
			) {
				state.dcClient.emit("whatsappRead", {
					id: key.id,
					jid: await utils.whatsapp.getChannelJid({ key }),
				});
			}

			const protocol = update.message?.protocolMessage;
			const isDelete =
				protocol?.type === proto.Message.ProtocolMessage.Type.REVOKE ||
				update.messageStubType === WAMessageStubType.REVOKE;
			if (!isDelete) continue;
			const msgKey = protocol?.key || key;
			if (!utils.whatsapp.inWhitelist({ key: msgKey })) continue;
			state.dcClient.emit("whatsappDelete", {
				id: msgKey.id,
				jid: await utils.whatsapp.getChannelJid({ key: msgKey }),
			});
		}
	});
}

export { registerIncomingMessages };
