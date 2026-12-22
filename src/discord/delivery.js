import { getDevice } from "baileys";
import { MessageFlags } from "discord.js";
import { getChatTargetChannelId } from "../chatLinks.js";
import { oneWayAllowsWhatsAppToDiscord } from "../contracts.js";
import { localAlias } from "../internal/directUser.js";
import { ExpiringCache } from "../internal/expiringCache.js";
import messageStore from "../messageStore.js";
import { normalizeBridgeMessageId } from "../newsletterBridge.js";
import state from "../state.js";
import utils from "../utils.js";
import { linkParent } from "../whatsapp/polls.js";
import {
	AnnouncementChannelTypes,
	DEFAULT_AVATAR_URL,
	resolveChannelIdForJid,
	resolveDiscordMessageIdForWhatsAppId,
} from "./targets.js";

function deliveryError(message, err) {
	return message.suppressEmbeds || message.quote?.suppressEmbeds ? {} : { err };
}

function registerDelivery(
	client,
	{
		resolveForwardSourceFromQuote,
		cacheDiscordMessageLocation,
		cacheQuotedWhatsAppMessageLocation,
		deliveredMessages,
		clearPinExpiryNotice,
		quotedWhatsAppMessageLocationCache,
		discordMessageLocationCache,
		discordMessageLocationMissCache,
		bridgePinnedMessages,
		schedulePinExpiryNotice,
		getPinDurationSeconds,
	},
) {
	const pendingAlbums = {};
	// Scheduled reveals are ordinary upserts. Claim each chat/message pair
	// through album collection and delivery, then ignore immediate replays.
	const inFlight = new Set();
	const recentlySent = new ExpiringCache(60_000);
	const deliveryKey = (jid, id) => JSON.stringify([jid, id]);
	const allowsWhatsAppToDiscord = () =>
		oneWayAllowsWhatsAppToDiscord(state.settings.oneWay);
	const sendWhatsappMessage = async (
		message,
		mediaFiles = [],
		messageIds = [],
	) => {
		let msgContent = "";
		const files = [];
		const largeFiles = [];
		const components = [];
		const normalizedChannelJid =
			utils.whatsapp.formatJid(message.channelJid) || message.channelJid;
		const restricted = message.suppressEmbeds || message.quote?.suppressEmbeds;
		const flags = restricted ? { flags: MessageFlags.SuppressEmbeds } : {};
		if (message.botPoll && message.isEdit) {
			const id = state.lastMessages?.[message.id];
			const target = resolveChannelIdForJid(normalizedChannelJid);
			if (!id || !target || state.lastMessages[id] !== message.id) return;
			const channel = await utils.discord.getChannel(target);
			await channel?.messages.edit(id, {
				content: message.content.slice(0, 2000),
				allowedMentions: { parse: [] },
				flags: MessageFlags.SuppressEmbeds,
			});
			return;
		}
		const webhook = await utils.discord.getOrCreateChannel(message.channelJid);
		const linkedTargetChannelId =
			getChatTargetChannelId(state.chats?.[normalizedChannelJid]) ||
			webhook?.wa2dcTargetChannelId ||
			webhook?.channelId ||
			null;
		const avatarURL = message.profilePic || DEFAULT_AVATAR_URL;
		const mentionIdsRaw = Array.isArray(message?.discordMentions)
			? message.discordMentions
			: [];
		const mentionIds = [
			...new Set(
				mentionIdsRaw.map((id) => String(id)).filter((id) => /^\d+$/.test(id)),
			),
		];
		const mentionEveryone = message?.discordMentionEveryone === true;
		const allowedMentions = restricted
			? { parse: [] }
			: {
					parse: mentionEveryone ? ["everyone"] : [],
					...(mentionIds.length ? { users: mentionIds } : {}),
				};
		const content = utils.discord.convertWhatsappFormatting(message.content);
		const quoteContent = message.quote
			? utils.discord.convertWhatsappFormatting(message.quote.content)
			: null;
		const forwardedSource = message.isForwarded
			? await resolveForwardSourceFromQuote(message)
			: null;

		if (message.isGroup && state.settings.WAGroupPrefix) {
			msgContent += `[${message.name}] `;
		}

		if (message.isForwarded) {
			const lines = ["Forwarded"];
			if (forwardedSource?.channelId) {
				lines.push(`Source: <#${forwardedSource.channelId}>`);
			}
			if (forwardedSource?.url) {
				lines.push(`Jump: ${forwardedSource.url}`);
			}
			const forwardedBody = (content || "").split("\n").join("\n> ");
			if (forwardedBody) {
				lines.push(`> ${forwardedBody}`);
			}
			msgContent += lines.join("\n");
		} else if (message.quote) {
			const lines = [];

			const qContentRaw = quoteContent ?? "";
			const qContent = qContentRaw ? qContentRaw.split("\n").join("\n> ") : "";
			if (message.quote.name || qContent) {
				let quoteLine = "> ";
				if (message.quote.name) {
					quoteLine += message.quote.name;
					quoteLine += qContent ? ": " : ":";
				}
				if (qContent) {
					quoteLine += qContent;
				}
				lines.push(quoteLine.trimEnd());
			}

			let segment = lines.join("\n");
			if (content) {
				segment += (segment ? "\n" : "") + content;
			}
			msgContent += segment || content || "";

			if (message.quote.file) {
				if (message.quote.file.largeFile && state.settings.LocalDownloads) {
					largeFiles.push(message.quote.file);
				} else if (
					message.quote.file === -1 &&
					!state.settings.LocalDownloads
				) {
					msgContent +=
						"WA2DC Attention: Received a file, but it's over Discord's upload limit. Check WhatsApp on your phone or enable local downloads.";
				} else {
					files.push(utils.discord.ensureSpoilerFileName(message.quote.file));
				}
			}
		} else {
			msgContent += content;
		}

		for (const file of mediaFiles) {
			if (file.largeFile && state.settings.LocalDownloads) {
				largeFiles.push(file);
			} else if (file === -1 && !state.settings.LocalDownloads) {
				msgContent +=
					"WA2DC Attention: Received a file, but it's over Discord's upload limit. Check WhatsApp on your phone or enable local downloads.";
			} else if (file !== -1) {
				files.push(utils.discord.ensureSpoilerFileName(file));
			}
		}

		if (!msgContent && !files.length && largeFiles.length) {
			const count = largeFiles.length;
			msgContent = `WA2DC: Received ${count} attachment${count === 1 ? "" : "s"} larger than Discord's upload limit. Download link${count === 1 ? "" : "s"} will be posted shortly.`;
		}

		if (state.settings.WASenderPlatformSuffix) {
			const idForDevice =
				typeof messageIds?.[0] === "string" ? messageIds[0] : message?.id;
			let platformLabel = null;
			if (typeof idForDevice === "string" && idForDevice.trim()) {
				try {
					const device = getDevice(idForDevice);
					if (device === "ios") platformLabel = "iOS";
					else if (device === "web") platformLabel = "Web";
					else if (device === "android") platformLabel = "Android";
					else if (device === "desktop") platformLabel = "Desktop";
				} catch {
					platformLabel = null;
				}
			}

			if (platformLabel) {
				const tag = `*(${platformLabel})*`;
				if (msgContent) {
					msgContent = `${msgContent}\n\n${tag}`;
				} else if (files.length || largeFiles.length) {
					msgContent = tag;
				}
			}
		}

		if (msgContent) {
			const normalization = utils.discord.ensureExplicitUrlScheme(msgContent);
			msgContent = normalization.text;
		}

		if (message.isPoll || message.isEvent)
			msgContent = msgContent.slice(0, 2000);
		if (message.isEdit) {
			const dcMessageId = state.lastMessages[message.id];
			if (dcMessageId) {
				try {
					await utils.discord.safeWebhookEdit(
						webhook,
						dcMessageId,
						{
							content: msgContent || null,
							components,
							allowedMentions,
							...flags,
						},
						message.channelJid,
					);
					return;
				} catch (err) {
					if (restricted)
						state.logger?.warn?.("Failed to edit a restricted WhatsApp mirror");
					else state.logger?.error(err);
				}
			}
			if (message.isPoll || message.isEvent) return;
			msgContent = `Edited message:\n${msgContent}`;
			const dcMessage = await utils.discord.safeWebhookSend(
				webhook,
				{
					content: msgContent,
					username: message.name,
					avatarURL,
					components,
					allowedMentions,
					...flags,
				},
				message.channelJid,
			);
			cacheDiscordMessageLocation(dcMessage, linkedTargetChannelId);
			if (message.id != null) {
				state.lastMessages[dcMessage.id] = message.id;
			}
			return;
		}

		if (msgContent || files.length) {
			msgContent = utils.discord.partitionText(msgContent);
			while (msgContent.length > 1) {
				await utils.discord.safeWebhookSend(
					webhook,
					{
						content: msgContent.shift(),
						username: message.name,
						avatarURL,
						components,
						allowedMentions,
						...flags,
					},
					message.channelJid,
				);
			}

			const fileChunks = utils.discord.chunkWebhookFilesForSend(files);
			const normalizedMessageIds = [
				...new Set(
					(messageIds.length ? messageIds : [message.id])
						.map((id) => normalizeBridgeMessageId(id))
						.filter(Boolean),
				),
			];
			if (!fileChunks.length) fileChunks.push([]);

			let lastDcMessage;
			let messageIdOffset = 0;
			for (let i = 0; i < fileChunks.length; i += 1) {
				const sendArgs = {
					content: i === 0 ? msgContent.shift() || null : null,
					username: message.name,
					files: fileChunks[i],
					avatarURL,
					components,
					allowedMentions,
					...flags,
				};
				lastDcMessage = await utils.discord.safeWebhookSend(
					webhook,
					sendArgs,
					message.channelJid,
				);
				cacheDiscordMessageLocation(lastDcMessage, linkedTargetChannelId);
				const lastDiscordMessageId = normalizeBridgeMessageId(
					lastDcMessage?.id,
				);
				if (!lastDiscordMessageId) {
					state.logger?.warn?.(
						{ jid: message.channelJid },
						"Skipped WhatsApp message mapping because Discord webhook response had no message ID",
					);
					continue;
				}

				const isLastFileChunk = i === fileChunks.length - 1;
				const nextMessageIdOffset = isLastFileChunk
					? normalizedMessageIds.length
					: Math.min(
							normalizedMessageIds.length,
							messageIdOffset + fileChunks[i].length,
						);
				const waIdsForChunk = normalizedMessageIds.slice(
					messageIdOffset,
					nextMessageIdOffset,
				);
				messageIdOffset = nextMessageIdOffset;
				for (const waId of waIdsForChunk) {
					if (message.parentKey?.id === waId)
						await linkParent(
							message.parentKey,
							lastDiscordMessageId,
							message.content,
						);
					else state.lastMessages[waId] = lastDiscordMessageId;
					recentlySent.set(deliveryKey(message.channelJid, waId), true);
					cacheQuotedWhatsAppMessageLocation({
						whatsAppMessageId: waId,
						discordMessageId: lastDiscordMessageId,
						fallbackChannelId: linkedTargetChannelId,
					});
				}
				if (i === 0) {
					const primaryWaId =
						waIdsForChunk[0] ||
						normalizedMessageIds[0] ||
						normalizeBridgeMessageId(message?.id);
					if (primaryWaId) {
						state.lastMessages[lastDiscordMessageId] = primaryWaId;
					}
				}

				if (fileChunks[i].length) {
					const mappedMessageCount = waIdsForChunk.filter(
						(waId) => state.lastMessages[waId] === lastDiscordMessageId,
					).length;
					state.logger?.info?.(
						{
							attachmentCount: fileChunks[i].length,
							sourceMessageCount: waIdsForChunk.length,
							mappedMessageCount,
							outcome:
								mappedMessageCount === waIdsForChunk.length
									? "success"
									: "incomplete",
						},
						"Recorded WhatsApp message mappings after Discord attachment upload.",
					);
				}

				if (
					i === 0 &&
					!restricted &&
					AnnouncementChannelTypes.includes(lastDcMessage?.channel?.type) &&
					state.settings.Publish
				) {
					void (async () => {
						const crosspostStartedAt = Date.now();
						try {
							await lastDcMessage.crosspost();
						} catch (err) {
							state.logger?.warn?.(
								{
									err,
									durationMs: Math.max(0, Date.now() - crosspostStartedAt),
								},
								"Discord announcement crosspost failed after message mapping.",
							);
						}
					})();
				}
			}

			if (largeFiles.length) {
				const placeholders = [];
				for (const file of largeFiles) {
					const placeholder = await utils.discord.safeWebhookSend(
						webhook,
						{
							content: `WA2DC: downloading "${file?.name || "attachment"}"...`,
							username: message.name,
							avatarURL,
							components: [],
						},
						message.channelJid,
					);
					placeholders.push(placeholder);
				}

				void (async () => {
					for (let i = 0; i < largeFiles.length; i += 1) {
						const file = largeFiles[i];
						const placeholder = placeholders[i];
						let downloadMessage;
						try {
							downloadMessage = await utils.discord.downloadLargeFile(file);
						} catch (err) {
							state.logger?.error(
								{ err },
								"Failed to download large WhatsApp attachment for local serving",
							);
							downloadMessage = `WA2DC Attention: Failed to download "${file?.name || "attachment"}". Please check WhatsApp.`;
						}
						const content =
							String(downloadMessage || "")
								.replace(/^\n+/, "")
								.trim() ||
							"WA2DC Attention: Download completed, but no message was generated.";
						try {
							await utils.discord.safeWebhookEdit(
								webhook,
								placeholder.id,
								{ content },
								message.channelJid,
							);
						} catch (err) {
							state.logger?.warn?.(
								{ err },
								"Failed to update local-download placeholder message",
							);
						}
					}
				})();
			}
		}
	};

	const flushAlbum = async (key) => {
		const album = pendingAlbums[key];
		if (!album) return;
		clearTimeout(album.timer);
		delete pendingAlbums[key];
		try {
			await sendWhatsappMessage(album.message, album.files, album.ids);
		} catch (err) {
			state.logger?.error(
				deliveryError(album.message, err),
				"Failed to forward WhatsApp album to Discord",
			);
		} finally {
			for (const id of album.ids)
				inFlight.delete(deliveryKey(album.message.channelJid, id));
		}
	};

	const updates = new Map();
	client.on("whatsappMessage", async (message) => {
		if (!allowsWhatsAppToDiscord()) {
			return;
		}
		const id = normalizeBridgeMessageId(message.id);
		const claim =
			!message.isEdit && id ? deliveryKey(message.channelJid, id) : null;
		if (claim) {
			if (inFlight.has(claim) || recentlySent.has(claim)) return;
			inFlight.add(claim);
		}
		let queued = false;
		try {
			const key = `${message.channelJid}:${message.name}`;

			if (message.file && !message.isEdit) {
				if (pendingAlbums[key]) {
					pendingAlbums[key].files.push(message.file);
					pendingAlbums[key].ids.push(id);
					queued = true;
					clearTimeout(pendingAlbums[key].timer);
					pendingAlbums[key].timer = setTimeout(() => flushAlbum(key), 500);
					return;
				}
				pendingAlbums[key] = {
					message,
					files: [message.file],
					ids: [id],
					timer: setTimeout(() => flushAlbum(key), 500),
				};
				queued = true;
				return;
			}

			if (pendingAlbums[key]) {
				await flushAlbum(key);
			}

			if (message.isPoll || message.isEvent) {
				const target = deliveryKey(message.channelJid, id);
				const next = (updates.get(target) ?? Promise.resolve())
					.catch(() => {})
					.then(() => sendWhatsappMessage(message));
				updates.set(target, next);
				try {
					await next;
				} finally {
					if (updates.get(target) === next) updates.delete(target);
				}
			} else
				await sendWhatsappMessage(message, message.file ? [message.file] : []);
		} catch (err) {
			state.logger?.error(
				deliveryError(message, err),
				"Failed to process incoming WhatsApp message",
			);
		} finally {
			if (!queued && claim) inFlight.delete(claim);
		}
	});

	client.on("whatsappReaction", async (reaction) => {
		if (!allowsWhatsAppToDiscord()) {
			state.logger?.debug?.(
				{
					jid: reaction?.jid,
					id: normalizeBridgeMessageId(reaction?.id),
					oneWay: state.settings?.oneWay,
				},
				"Skipping WhatsApp reaction mirror due to one-way settings",
			);
			return;
		}

		const normalizedReactionId = normalizeBridgeMessageId(reaction?.id);
		const normalizedReactionJid = utils.whatsapp.formatJid(reaction?.jid);
		const channelId = resolveChannelIdForJid(normalizedReactionJid);
		const messageId =
			resolveDiscordMessageIdForWhatsAppId(normalizedReactionId);
		if (channelId == null || messageId == null) {
			state.logger?.debug?.(
				{
					jid: normalizedReactionJid,
					id: normalizedReactionId,
					channelId: channelId || null,
					messageId: messageId || null,
				},
				"Skipping WhatsApp reaction mirror due to missing channel/message mapping",
			);
			return;
		}

		try {
			const channel = await utils.discord.getChannel(channelId);
			if (!channel?.messages?.fetch) {
				state.logger?.warn?.(
					{
						jid: normalizedReactionJid,
						id: normalizedReactionId,
						channelId,
					},
					"Skipping WhatsApp reaction mirror because Discord channel is unavailable",
				);
				return;
			}
			const cachedMessage =
				typeof channel?.messages?.cache?.get === "function"
					? channel.messages.cache.get(messageId)
					: null;
			const message =
				cachedMessage ||
				(await channel.messages.fetch(messageId).catch(() => null));
			if (!message) {
				state.logger?.debug?.(
					{
						jid: normalizedReactionJid,
						id: normalizedReactionId,
						channelId,
						messageId,
					},
					"Skipping WhatsApp reaction mirror because Discord message lookup failed",
				);
				return;
			}
			if (!state.reactions[messageId]) {
				state.reactions[messageId] = {};
			}
			const msgReactions = state.reactions[messageId];
			const isNewsletterSynthetic =
				typeof reaction.author === "string" &&
				reaction.author.startsWith("newsletter:");
			if (
				isNewsletterSynthetic &&
				!reaction.text &&
				reaction.author.split(":").length < 3
			) {
				const prefix = `${reaction.author}:`;
				for (const [authorKey, emoji] of Object.entries(msgReactions)) {
					if (!authorKey.startsWith(prefix)) continue;
					await message.reactions.cache
						.get(emoji)
						?.remove()
						.catch(() => {});
					delete msgReactions[authorKey];
				}
			}
			const prev = msgReactions[reaction.author];
			if (prev) {
				await message.reactions.cache
					.get(prev)
					?.remove()
					.catch(() => {});
				delete msgReactions[reaction.author];
			}
			if (reaction.text) {
				await message.react(reaction.text).catch(async (err) => {
					if (err.code === 10014) {
						await channel.send(
							`Unknown emoji reaction (${reaction.text}) received. Check WhatsApp app to see it.`,
						);
					}
				});
				msgReactions[reaction.author] = reaction.text;
			}
			if (!Object.keys(msgReactions).length) {
				delete state.reactions[messageId];
			}
		} catch (err) {
			state.logger?.error?.(
				{
					err,
					jid: normalizedReactionJid,
					id: normalizedReactionId,
					channelId,
					messageId,
				},
				"Failed to mirror WhatsApp reaction to Discord",
			);
		}
	});

	client.on("whatsappRead", async ({ id, jid }) => {
		if (!allowsWhatsAppToDiscord() || !state.settings.ReadReceipts) {
			return;
		}
		const channelId = getChatTargetChannelId(state.chats[jid]);
		const messageId = state.lastMessages[id];
		if (!channelId || !messageId || deliveredMessages.has(messageId)) {
			return;
		}
		deliveredMessages.add(messageId);
		const channel = await utils.discord.getChannel(channelId);
		const message = await channel.messages.fetch(messageId).catch(() => null);
		if (!message) {
			return;
		}
		const receiptMode = state.settings.ReadReceiptMode;

		if (message.webhookId) {
			await message.react("☑️").catch(() => {});
			return;
		}

		if (receiptMode === "dm") {
			const name = utils.whatsapp.jidToName(jid);
			const messageContent = (
				message.cleanContent ??
				message.content ??
				""
			).trim();
			let quote = null;

			if (messageContent) {
				const truncated =
					messageContent.length > 1800
						? `${messageContent.slice(0, 1797)}...`
						: messageContent;
				quote = truncated
					.split("\n")
					.map((line) => `> ${line || " "}`)
					.join("\n");
			} else if (message.attachments?.size) {
				const attachments = [...message.attachments.values()].map(
					(attachment) => attachment.name || attachment.url,
				);
				const [firstAttachment, ...restAttachments] = attachments;
				quote = `> [Attachment] ${firstAttachment}`;
				if (restAttachments.length) {
					quote += `\n> ... (${restAttachments.length} more attachment${restAttachments.length === 1 ? "" : "s"})`;
				}
			} else {
				quote = "> *(No text content)*";
			}

			const receiptLines = [`✅ Your message to ${name} was read.`];
			if (quote) {
				receiptLines.push("", quote);
			}
			if (message.url) {
				receiptLines.push("", message.url);
			}

			message.author.send(receiptLines.join("\n")).catch(() => {});
			return;
		}

		if (receiptMode === "reaction") {
			await message.react("☑️").catch(() => {});
			return;
		}

		const receipt = await channel
			.send({ content: "✅ Read", reply: { messageReference: messageId } })
			.catch(() => null);
		if (receipt) {
			setTimeout(() => receipt.delete().catch(() => {}), 5000);
		}
	});

	client.on("whatsappDelete", async ({ id, jid }) => {
		if (!state.settings.DeleteMessages || !allowsWhatsAppToDiscord()) {
			return;
		}

		const messageId = state.lastMessages[id];
		if (state.chats[jid] == null || messageId == null) {
			return;
		}

		const stored = messageStore.get({ id, remoteJid: jid });
		const alias = stored ? null : await localAlias(state.waClient, jid);
		const row = stored ?? (alias && messageStore.get({ id, remoteJid: alias }));
		if (row?.wa2dcBotPoll) {
			const target = resolveChannelIdForJid(jid);
			if (
				!target ||
				state.lastMessages[id] !== messageId ||
				state.lastMessages[messageId] !== id
			)
				return;
			// Drop the mapping first so the gateway deletion cannot revoke the WhatsApp poll.
			delete state.lastMessages[id];
			delete state.lastMessages[messageId];
			try {
				const channel = await utils.discord.getChannel(target);
				await channel.messages.delete(messageId);
			} catch {
				state.logger?.warn?.("Failed to remove a revoked Discord poll");
			}
		} else {
			const webhook = await utils.discord.getOrCreateChannel(jid);
			try {
				await utils.discord.safeWebhookDelete(webhook, messageId, jid);
			} catch {
				try {
					await utils.discord.safeWebhookEdit(
						webhook,
						messageId,
						{ content: "Message Deleted" },
						jid,
					);
				} catch (err) {
					state.logger?.error(err);
				}
			}
		}
		delete state.lastMessages[id];
		delete state.lastMessages[messageId];
		deliveredMessages.delete(messageId);
		delete state.reactions[messageId];
		clearPinExpiryNotice(messageId);
		quotedWhatsAppMessageLocationCache.delete(id);
		quotedWhatsAppMessageLocationCache.delete(messageId);
		discordMessageLocationCache.delete(messageId);
		discordMessageLocationMissCache.delete(messageId);
	});

	client.on("whatsappCall", async ({ call, jid }) => {
		try {
			if (!allowsWhatsAppToDiscord()) {
				return;
			}

			const webhook = await utils.discord.getOrCreateChannel(jid);

			const name = utils.whatsapp.jidToName(jid);
			const callType = call.isVideo ? "video" : "voice";
			let content = "";

			switch (call.status) {
				case "offer":
					content = `${name} is ${callType} calling you! Check your phone to respond.`;
					break;
				case "timeout":
					content = `Missed a ${callType} call from ${name}!`;
					break;
			}

			if (content !== "") {
				const avatarURL =
					(await utils.whatsapp.getProfilePic(call)) || DEFAULT_AVATAR_URL;
				await utils.discord.safeWebhookSend(
					webhook,
					{
						content,
						username: name,
						avatarURL,
					},
					jid,
				);
			}
		} catch (err) {
			state.logger?.error(
				{ err, jid, status: call?.status },
				"Failed to process WhatsApp call notification",
			);
		}
	});

	client.on("whatsappPin", async ({ jid, key, pinned }) => {
		if (!allowsWhatsAppToDiscord()) {
			return;
		}
		const channelId = getChatTargetChannelId(state.chats[jid]);
		const dcMessageId = state.lastMessages[key.id];
		if (!channelId || !dcMessageId) {
			return;
		}
		const channel = await utils.discord.getChannel(channelId);
		const message = await channel.messages.fetch(dcMessageId).catch(() => null);
		if (!message) {
			return;
		}
		bridgePinnedMessages.add(message.id);
		try {
			if (pinned) {
				await message.pin();
				schedulePinExpiryNotice(message, getPinDurationSeconds());
			} else {
				await message.unpin();
				clearPinExpiryNotice(message.id);
			}
		} catch (err) {
			state.logger?.warn({ err }, "Failed to sync WhatsApp pin to Discord");
		} finally {
			setTimeout(() => bridgePinnedMessages.delete(message.id), 5000);
		}
	});
}

export { registerDelivery };
