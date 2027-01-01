import {
	applyMessageEdit,
	normalizeMessageContent,
	proto,
	updateMessageWithReaction,
	WAMessageStatus,
	WAMessageStubType,
} from "baileys";
import { directUser, localAlias } from "../internal/directUser.js";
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
import { eventFor, pollFor } from "../pollUtils.js";
import state from "../state.js";
import utils from "../utils.js";
import { interactiveMessageTypes } from "./interactive.js";
import {
	deleted,
	invalidateAction,
	storeMessage,
	trackRetryCache,
	verifiedOriginal,
} from "./messageStore.js";
import { messageParts } from "./messages.js";
import {
	mapNewsletterServerIdFromOutbound,
	mapPendingNewsletterServerId,
} from "./newsletterMapping.js";
import {
	parentContent,
	receiveOption,
	receiveResponses,
	saveParent,
	withParent,
} from "./polls.js";
import { allowsWhatsAppToDiscord, normalizeSendJid } from "./routing.js";

const isPinInChatMessage = (message = {}) => !!message?.pinInChatMessage;

function registerIncomingMessages({
	client,
	onEvent,
	echoes,
	deliveryWarnings,
}) {
	trackRetryCache(client);
	// Baileys emits history, upserts and updates in order but does not await
	// listeners. Keep their order across batches, even when alias lookups yield.
	let pending = Promise.resolve();
	const failed = () =>
		state.logger?.warn?.("Failed to process a WhatsApp message event");
	function ordered(items, handle) {
		pending = pending
			.then(async () => {
				for (const item of items) {
					try {
						await handle(item);
					} catch {
						failed();
					}
				}
			})
			.catch(failed);
		return pending;
	}

	function evict(keys) {
		for (const key of keys) {
			if (key.fromMe === false || !key.remoteJid || !key.id) continue;
			try {
				client.messageRetryManager?.deleteRecentMessage(key.remoteJid, key.id);
			} catch {
				failed();
			}
		}
	}
	// Purge synchronously, ahead of any queued media, alias or Discord work.
	// The store returns all known addresses and newsletter IDs for the row.
	function purge(key, resolve = true) {
		if (!key?.remoteJid || !key.id) return;
		let keys = [];
		try {
			keys = messageStore.delete(key);
		} catch {
			failed();
		}
		if (
			!keys.some(
				(item) => item.remoteJid === key.remoteJid && item.id === key.id,
			)
		)
			keys = [...keys, key];
		evict(keys);
		if (resolve && directUser(key.remoteJid))
			return localAlias(client, key.remoteJid)
				.then((alias) => {
					if (alias && state.waClient === client)
						purge({ ...key, remoteJid: alias }, false);
				})
				.catch(failed);
	}
	function clear(request, resolve = true) {
		if (!request?.id) return;
		try {
			evict(messageStore.clearChat(request));
			if (resolve && directUser(request.id))
				return localAlias(client, request.id)
					.then((alias) => {
						if (alias && state.waClient === client)
							clear({ ...request, id: alias }, false);
					})
					.catch(failed);
		} catch {
			failed();
		}
	}
	function revokeKey(key, update) {
		const protocol = normalizeMessageContent(update?.message)?.protocolMessage;
		if (update?.messageStubType === WAMessageStubType.REVOKE) return key;
		if (
			protocol?.type !== proto.Message.ProtocolMessage.Type.REVOKE &&
			protocol?.type !== proto.Message.ProtocolMessage.Type.MESSAGE_UNSCHEDULE
		)
			return;
		if (
			!protocol.key?.id ||
			(protocol.key.remoteJid && protocol.key.remoteJid !== key?.remoteJid)
		)
			return;
		// In an admin revoke the outer sender is the moderator. The nested
		// participant names the author whose sent copy must be evicted.
		const participant = directUser(protocol.key.participant);
		if (
			key?.remoteJid?.endsWith("@g.us") &&
			participant &&
			participant !== directUser(key.participant)
		) {
			const fromMe = [client.user?.id, client.user?.lid]
				.map(directUser)
				.includes(participant);
			return {
				remoteJid: key.remoteJid,
				id: protocol.key.id,
				participant,
				fromMe,
			};
		}
		return { ...key, id: protocol.key.id };
	}

	async function editMessage(key, update) {
		const { edit, protocol } = messageParts(update.message);
		const body = protocol?.editedMessage ?? edit?.message;
		const target = protocol?.key;
		if (
			!body ||
			(protocol && !target?.id) ||
			(target?.remoteJid && target.remoteJid !== key.remoteJid)
		)
			return;
		const changeKey = { ...key, id: target?.id ?? key.id };
		return withParent(changeKey.id, async () => {
			const row = await verifiedOriginal(changeKey);
			if (
				!row ||
				row.wa2dcActionInvalid ||
				deleted(row.key, row.messageTimestamp)
			)
				return;
			const current = { ...row, message: row.wa2dcEdit ?? row.message };
			if (
				interactiveMessageTypes.includes(messageParts(current.message).inner)
			) {
				await invalidateAction(changeKey, true);
				return;
			}
			const precise = update.editTimestampMs ?? protocol?.timestampMs;
			const time =
				precise == null
					? Number(update.messageTimestamp) * 1000
					: Number(precise);
			if (!Number.isSafeInteger(time) || time <= 0) return;
			// Only supply the canonical identity after verifying chat, direction
			// and participant. The envelope's nested key is sender-relative.
			const edited = applyMessageEdit(current, {
				key: {
					...row.key,
					participant: row.key.participant ?? row.participant,
				},
				update: {
					message: { editedMessage: { message: body } },
					messageTimestamp: time / 1000,
					editTimestampMs: precise == null ? undefined : time,
				},
			});
			if (
				edited === current ||
				(edited.editTimestampMs === row.editTimestampMs &&
					Buffer.compare(
						proto.Message.encode(edited.message).finish(),
						proto.Message.encode(current.message).finish(),
					) === 0)
			)
				return;
			const saved = {
				...row,
				wa2dcEdit: edited.message,
				editTimestampMs: edited.editTimestampMs,
			};
			if (pollFor(row) || eventFor(row)) {
				await saveParent(saved, parentContent(row));
				return;
			}
			messageStore.set(saved, { preserveExpiry: true });
			return { ...saved, message: edited.message };
		});
	}

	const handleUpsert = async (rawMessage, history = false) => {
		const key = rawMessage.key;
		if (!key?.id || !key.remoteJid || deleted(key, rawMessage.messageTimestamp))
			return;
		const parts = messageParts(rawMessage.message);
		const isEdit = !!parts.edit;
		if (isEdit) {
			rawMessage = await editMessage(key, rawMessage);
			if (!rawMessage || history || !allowsWhatsAppToDiscord()) return;
		} else if (normalizeMessageContent(rawMessage.message)?.protocolMessage)
			return;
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
		if (isEdit && typeof state.lastMessages?.[messageId] !== "string") return;
		if (!isEdit) {
			const { pollUpdates, eventResponses, pollAddOption } = rawMessage;
			if (pollAddOption) await receiveOption(key, pollAddOption);
			if (pollUpdates?.length || eventResponses?.length)
				await receiveResponses(key, rawMessage);
			if (history || deleted(key, rawMessage.messageTimestamp)) return;
			const current = messageStore.get(key);
			if (
				current?.wa2dcActionInvalid ||
				(current?.wa2dcEdit &&
					(!pollAddOption || state.lastMessages?.[messageId]))
			)
				return;
			if (pollUpdates || eventResponses || pollAddOption)
				rawMessage = current ?? rawMessage;
		}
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
			return;
		}
		if (newsletterChat && rawMessage?.key?.fromMe) {
			const rejectedId = sentCandidates.find((id) => getNewsletterAckError(id));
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
				return;
			}
		}
		if (
			newsletterChat &&
			rawMessage?.key?.fromMe &&
			outboundId &&
			state.lastMessages[outboundId]
		) {
			mapNewsletterServerIdFromOutbound({ outboundId, serverId });
			return;
		}
		if (!utils.whatsapp.inWhitelist(rawMessage)) return;
		const messageType = utils.whatsapp.getMessageType(rawMessage);
		if (!messageType || messageType === "pollUpdateMessage") return;
		if (
			!isEdit &&
			state.lastMessages?.[messageId] &&
			(pollFor(rawMessage) ||
				eventFor(rawMessage) ||
				interactiveMessageTypes.includes(parts.inner))
		)
			return;
		if (!isEdit && !utils.whatsapp.sentAfterStart(rawMessage)) return;

		if (
			utils.whatsapp.isStatusBroadcast(rawMessage) &&
			!state.settings.MirrorWAStatuses
		) {
			return;
		}

		const channelJid = await utils.whatsapp.getChannelJid(rawMessage);
		if (!channelJid) {
			return;
		}

		if (parts.inner === "pinInChatMessage") {
			const pinInChatMessage = parts.value;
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
						state.logger?.debug?.({ err }, "Failed to delete local pin notice");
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
			return;
		}

		const senderJid = await utils.whatsapp.getSenderJid(
			rawMessage,
			rawMessage.key?.fromMe,
			channelJid,
		);
		const pollCreation = pollFor(rawMessage);
		if (pollCreation || messageType === "eventMessage") {
			const pollText = parentContent(rawMessage);
			const name = await utils.whatsapp.getSenderName(rawMessage, senderJid);

			emitUnlessDeleted(rawMessage, {
				id: utils.whatsapp.getId(rawMessage),
				name,
				content: pollText,
				parentKey: rawMessage.key,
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
				isPoll: !!pollCreation,
				isEvent: !pollCreation,
				suppressEmbeds: true,
			});
			const ts = utils.whatsapp.getTimestamp(rawMessage);
			if (ts > state.startTime) state.startTime = ts;
			return;
		}

		const [nMsgType, message] = utils.whatsapp.getMessage(
			rawMessage,
			messageType,
		);
		if (!nMsgType || message == null) return;
		const { content, discordMentions, discordMentionEveryone } =
			await utils.whatsapp.getContent(message, nMsgType, messageType, {
				mentionTarget: "discord",
			});
		emitUnlessDeleted(rawMessage, {
			id: utils.whatsapp.getId(rawMessage),
			name: await utils.whatsapp.getSenderName(rawMessage, senderJid),
			content,
			quote: await utils.whatsapp.getQuote(rawMessage, channelJid),
			file: isEdit
				? null
				: await utils.whatsapp.getFile(rawMessage, messageType),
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
			isEdit,
			suppressEmbeds: interactiveMessageTypes.includes(nMsgType),
			discordMentions,
			discordMentionEveryone,
		});
		const ts = utils.whatsapp.getTimestamp(rawMessage);
		if (ts > state.startTime) state.startTime = ts;
	};
	function emitUnlessDeleted(raw, payload) {
		if (!deleted(raw.key, raw.messageTimestamp))
			state.dcClient.emit("whatsappMessage", payload);
	}

	function receiveBatch(messages, history) {
		const remaining = [];
		// Commit originals before yielding. A star or clear in the next batch
		// must see these rows even while a previous delivery is downloading.
		for (const item of messages ?? []) {
			try {
				const revoke = revokeKey(item?.key, item);
				if (revoke) {
					purge(revoke);
					continue;
				}
				if (!item?.key?.remoteJid || !item.key.id) continue;
				const { pollUpdates, eventResponses, pollAddOption, ...original } =
					item;
				if (
					item.message &&
					!messageParts(item.message).edit &&
					!normalizeMessageContent(item.message)?.protocolMessage &&
					(item.key.fromMe ||
						(utils.whatsapp.inWhitelist(item) &&
							(history || utils.whatsapp.sentAfterStart(item))))
				) {
					storeMessage(original);
				}
				remaining.push(item);
			} catch {
				failed();
			}
		}
		return ordered(remaining, (item) => handleUpsert(item, history));
	}
	onEvent("messaging-history.set", ({ messages }) =>
		receiveBatch(messages, true),
	);
	onEvent("messages.upsert", ({ type, messages }) => {
		if (type === "notify" || type === "append")
			return receiveBatch(messages, false);
	});

	onEvent("messages.reaction", (reactions) =>
		ordered(reactions, async (rawReaction) => {
			const { key, reaction } = rawReaction;
			if (deleted(key)) return;
			if (key?.remoteJid && reaction?.key) {
				const row = await verifiedOriginal(key);
				if (row && !deleted(row.key, row.messageTimestamp)) {
					updateMessageWithReaction(row, { ...reaction });
					messageStore.set(row, { preserveExpiry: true });
				}
			}
			if (
				!utils.whatsapp.inWhitelist(rawReaction) ||
				!utils.whatsapp.sentAfterStart(rawReaction)
			)
				return;

			const msgId = utils.whatsapp.getId(rawReaction);
			if (utils.whatsapp.isStatusBroadcast(rawReaction)) {
				if (!state.settings.MirrorWAStatuses || !allowsWhatsAppToDiscord())
					return;
				if (
					rawReaction.reaction?.key?.fromMe !== false &&
					echoes.consume(
						"status@broadcast",
						msgId,
						rawReaction.reaction?.text || "",
						"status",
					)
				)
					return;
			}
			if (state.sentReactions.has(msgId)) {
				state.sentReactions.delete(msgId);
				return;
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
		}),
	);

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

	onEvent("chats.clear", clear);
	onEvent("chats.delete", (ids) => {
		for (const id of ids) clear({ id });
	});
	const notifyDelete = async (key) => {
		if (
			!key?.id ||
			!utils.whatsapp.inWhitelist({ key }) ||
			!allowsWhatsAppToDiscord()
		)
			return;
		const jid = await utils.whatsapp.getChannelJid({ key });
		if (jid)
			state.dcClient.emit("whatsappDelete", {
				id: getNewsletterServerIdFromMessage({ key }) || key.id,
				jid,
			});
	};
	onEvent("messages.delete", (updates) => {
		if (updates.all) return clear({ id: updates.jid });
		const keys = Array.isArray(updates) ? updates : (updates.keys ?? []);
		for (const key of keys) purge(key);
		return ordered(keys, notifyDelete);
	});

	onEvent("messages.update", (updates) => {
		for (const entry of updates) {
			try {
				const { key, update } = entry;
				const revoke = revokeKey(key, update);
				if (revoke) purge(revoke);
				else if (
					typeof update.starred === "boolean" &&
					key?.id &&
					key.remoteJid
				) {
					const row = messageStore.get(key);
					if (row && !deleted(row.key, row.messageTimestamp))
						messageStore.set(
							{ ...row, starred: update.starred },
							{ preserveExpiry: true },
						);
				}
			} catch {
				failed();
			}
		}
		return ordered(updates, async ({ update, key }) => {
			const revoke = revokeKey(key, update);
			if (revoke) return notifyDelete(revoke);
			if (!key?.id || !key.remoteJid || deleted(key)) return;
			if (
				key.fromMe === true &&
				update.status === WAMessageStatus.ERROR &&
				!isNewsletterJid(key.remoteJid)
			)
				void deliveryWarnings?.reject(key);
			if (messageParts(update.message).edit)
				await handleUpsert({ ...update, key });
			if (update.pollAddOption) await receiveOption(key, update.pollAddOption);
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
			if (update.pollUpdates?.length || update.eventResponses?.length) {
				await receiveResponses(key, update);
				return;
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
				return;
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
		});
	});
}

export { registerIncomingMessages };
