import { MessageFlags, MessageType } from "discord.js";
import { getChatTargetChannelId } from "../chatLinks.js";
import { ExpiringCache } from "../internal/expiringCache.js";
import { normalizeBridgeMessageId } from "../newsletterBridge.js";
import state from "../state.js";
import utils from "../utils.js";
import { AnnouncementChannelTypes, PIN_DURATION_PRESETS } from "./targets.js";

function createMessageContext() {
	const deliveredMessages = new Set();
	const bridgePinnedMessages = new Set();
	const pinExpiryTimers = new Map();
	const DISCORD_FORWARD_CONTEXT_TTL_MS = 5 * 60 * 1000;
	const DISCORD_MESSAGE_LOCATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
	const DISCORD_MESSAGE_LOCATION_MISS_TTL_MS = 10 * 1000;
	const discordForwardContextCache = new ExpiringCache(
		DISCORD_FORWARD_CONTEXT_TTL_MS,
	);
	const discordMessageLocationCache = new ExpiringCache(
		DISCORD_MESSAGE_LOCATION_TTL_MS,
	);
	const discordMessageLocationMissCache = new ExpiringCache(
		DISCORD_MESSAGE_LOCATION_MISS_TTL_MS,
	);
	const quotedWhatsAppMessageLocationCache = new ExpiringCache(
		DISCORD_MESSAGE_LOCATION_TTL_MS,
	);
	const getPinDurationSeconds = () => {
		const configured = Number(state.settings.PinDurationSeconds);
		if (Number.isFinite(configured) && configured > 0) {
			return configured;
		}
		return PIN_DURATION_PRESETS["7d"];
	};

	const schedulePinExpiryNotice = (message, durationSeconds) => {
		const durationMs = durationSeconds * 1000;
		if (!message || durationMs <= 0) {
			return;
		}
		const existing = pinExpiryTimers.get(message.id);
		if (existing) {
			clearTimeout(existing);
		}
		const timer = setTimeout(async () => {
			pinExpiryTimers.delete(message.id);
			let target = message;
			try {
				target = await message.fetch();
			} catch (err) {
				void err;
			}
			if (!target?.pinned) return;
			bridgePinnedMessages.add(target.id);
			try {
				await target.unpin();
			} catch (err) {
				void err;
			} finally {
				bridgePinnedMessages.delete(target.id);
			}
			await target.channel
				?.send(
					`Pin expired after ${Math.round(durationSeconds / 86400)} day${durationSeconds === 86400 ? "" : "s"}.`,
				)
				.catch(() => {});
		}, durationMs);
		pinExpiryTimers.set(message.id, timer);
	};

	const clearPinExpiryNotice = (messageId) => {
		const timer = pinExpiryTimers.get(messageId);
		if (timer) {
			clearTimeout(timer);
			pinExpiryTimers.delete(messageId);
		}
	};

	const consumeForwardContext = (messageId) => {
		if (!messageId) return null;
		const normalizedId = String(messageId);
		const context = discordForwardContextCache.get(normalizedId) || null;
		discordForwardContextCache.delete(normalizedId);
		return context;
	};

	const buildDiscordMessageUrl = ({ guildId, channelId, messageId }) => {
		if (!guildId || !channelId || !messageId) return null;
		return `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;
	};

	const normalizeForwardSnapshotAttachment = (attachment, index = 0) => {
		if (!attachment || typeof attachment !== "object") return null;
		const url =
			attachment.url || attachment.proxy_url || attachment.proxyUrl || null;
		if (!url || typeof url !== "string") return null;
		const id = attachment.id ? String(attachment.id) : `${index + 1}`;
		const name = attachment.filename || attachment.name || `forwarded-${id}`;
		const contentType =
			attachment.content_type ||
			attachment.contentType ||
			"application/octet-stream";
		return {
			url,
			name,
			contentType,
		};
	};

	const normalizeForwardSnapshotEmbedMedia = (media = {}) => {
		if (!media || typeof media !== "object") return null;
		const url = media.url || null;
		const proxyURL =
			media.proxyURL || media.proxy_url || media.proxyUrl || null;
		if (!url && !proxyURL) return null;
		return {
			...(url ? { url } : {}),
			...(proxyURL ? { proxyURL } : {}),
		};
	};

	const normalizeForwardSnapshotEmbed = (embed = {}) => {
		if (!embed || typeof embed !== "object") return null;

		const fields = Array.isArray(embed.fields)
			? embed.fields
					.map((field = {}) => {
						if (!field || typeof field !== "object") return null;
						const name = typeof field.name === "string" ? field.name : "";
						const value = typeof field.value === "string" ? field.value : "";
						if (!name && !value) return null;
						return {
							...(name ? { name } : {}),
							...(value ? { value } : {}),
						};
					})
					.filter(Boolean)
			: [];
		const authorName = embed.author?.name;
		const footerText = embed.footer?.text;
		const providerName = embed.provider?.name;
		const image = normalizeForwardSnapshotEmbedMedia(embed.image);
		const video = normalizeForwardSnapshotEmbedMedia(embed.video);
		const thumbnail = normalizeForwardSnapshotEmbedMedia(embed.thumbnail);
		const normalized = {
			...(typeof authorName === "string" && authorName.trim()
				? { author: { name: authorName } }
				: {}),
			...(typeof embed.title === "string" && embed.title.trim()
				? { title: embed.title }
				: {}),
			...(typeof embed.description === "string" && embed.description.trim()
				? { description: embed.description }
				: {}),
			...(typeof embed.url === "string" && embed.url.trim()
				? { url: embed.url }
				: {}),
			...(fields.length ? { fields } : {}),
			...(typeof footerText === "string" && footerText.trim()
				? { footer: { text: footerText } }
				: {}),
			...(typeof providerName === "string" && providerName.trim()
				? { provider: { name: providerName } }
				: {}),
			...(image ? { image } : {}),
			...(video ? { video } : {}),
			...(thumbnail ? { thumbnail } : {}),
		};
		if (!Object.keys(normalized).length) return null;
		return normalized;
	};

	const extractForwardSnapshot = (rawData = {}) => {
		const snapshots = Array.isArray(rawData.message_snapshots)
			? rawData.message_snapshots
			: Array.isArray(rawData.messageSnapshots)
				? rawData.messageSnapshots
				: [];
		if (!snapshots.length) return null;

		const rawSnapshot = snapshots[0] || {};
		const snapshotMessage =
			rawSnapshot?.message && typeof rawSnapshot.message === "object"
				? rawSnapshot.message
				: rawSnapshot?.data && typeof rawSnapshot.data === "object"
					? rawSnapshot.data
					: rawSnapshot;

		const content =
			typeof snapshotMessage?.content === "string"
				? snapshotMessage.content
				: "";
		const snapshotAttachments = Array.isArray(snapshotMessage?.attachments)
			? snapshotMessage.attachments
			: [];
		const attachments = snapshotAttachments
			.map((attachment, index) =>
				normalizeForwardSnapshotAttachment(attachment, index),
			)
			.filter(Boolean);
		const snapshotEmbeds = Array.isArray(snapshotMessage?.embeds)
			? snapshotMessage.embeds
			: [];
		const embeds = snapshotEmbeds
			.map((embed) => normalizeForwardSnapshotEmbed(embed))
			.filter(Boolean);

		if (!content && !attachments.length && !embeds.length) return null;
		return { content, attachments, ...(embeds.length ? { embeds } : {}) };
	};

	const cacheDiscordMessageLocation = (message, fallbackChannelId = null) => {
		const messageId = message?.id ? String(message.id) : null;
		if (!messageId) return;
		const channelId =
			message?.channelId || message?.channel?.id || fallbackChannelId || null;
		const guildId =
			message?.guildId || message?.guild?.id || state.settings.GuildID || null;
		const url =
			typeof message?.url === "string"
				? message.url
				: buildDiscordMessageUrl({ guildId, channelId, messageId });
		if (!channelId && !url) return;
		discordMessageLocationMissCache.delete(messageId);
		discordMessageLocationCache.set(messageId, {
			channelId: channelId || null,
			url: url || null,
		});
	};

	const getCachedQuotedWhatsAppMessageLocation = (
		whatsAppMessageId,
		discordMessageId = null,
	) => {
		const normalizedWaId = normalizeBridgeMessageId(whatsAppMessageId);
		if (!normalizedWaId) return null;
		const cached = quotedWhatsAppMessageLocationCache.get(normalizedWaId);
		if (!cached) return null;
		const normalizedCachedDiscordId = normalizeBridgeMessageId(
			cached.discordId,
		);
		const normalizedDiscordId = normalizeBridgeMessageId(discordMessageId);
		if (
			normalizedDiscordId &&
			normalizedCachedDiscordId &&
			normalizedDiscordId !== normalizedCachedDiscordId
		) {
			return null;
		}
		return cached;
	};

	const cacheQuotedWhatsAppMessageLocation = ({
		whatsAppMessageId,
		discordMessageId = null,
		location = null,
		fallbackChannelId = null,
	} = {}) => {
		const normalizedWaId = normalizeBridgeMessageId(whatsAppMessageId);
		if (!normalizedWaId) return;

		const normalizedDiscordId = normalizeBridgeMessageId(discordMessageId);
		const cachedLocationByDiscordId = normalizedDiscordId
			? discordMessageLocationCache.get(normalizedDiscordId)
			: null;
		const resolvedLocation = location || cachedLocationByDiscordId || null;
		const channelId = resolvedLocation?.channelId || fallbackChannelId || null;
		const url =
			resolvedLocation?.url ||
			(normalizedDiscordId && channelId
				? buildDiscordMessageUrl({
						guildId: state.settings.GuildID || null,
						channelId,
						messageId: normalizedDiscordId,
					})
				: null);
		if (!channelId && !url && !normalizedDiscordId) return;

		quotedWhatsAppMessageLocationCache.set(normalizedWaId, {
			discordId: normalizedDiscordId || null,
			channelId: channelId || null,
			url: url || null,
		});
	};

	const buildForwardContext = (message, rawContext = null) => {
		const isReplyMessage = message.type === MessageType.Reply;
		const fallbackIsForwarded = Boolean(message.reference && !isReplyMessage);
		const sourceChannelId =
			rawContext?.sourceChannelId || message.reference?.channelId || null;
		const sourceMessageId =
			rawContext?.sourceMessageId || message.reference?.messageId || null;
		const sourceGuildId =
			rawContext?.sourceGuildId || message.reference?.guildId || null;

		return {
			isForwarded: rawContext
				? Boolean(rawContext.isForwarded)
				: fallbackIsForwarded,
			sourceChannelId,
			sourceMessageId,
			sourceGuildId,
		};
	};

	const getMessageFlagsBitfield = (message = {}) => {
		if (typeof message?.flags === "number") return message.flags;
		if (typeof message?.flags?.bitfield === "number")
			return message.flags.bitfield;
		return 0;
	};

	const isBroadcastWebhookMessage = (message = {}) => {
		const flags = getMessageFlagsBitfield(message);
		const crosspostedMask = MessageFlags.Crossposted ?? 1;
		const isCrosspostMask = MessageFlags.IsCrosspost ?? 2;
		return (
			AnnouncementChannelTypes.includes(message?.channel?.type) ||
			(flags & crosspostedMask) !== 0 ||
			(flags & isCrosspostMask) !== 0
		);
	};

	const isBridgeWebhookId = (webhookId) => {
		if (!webhookId) return false;
		const normalized = String(webhookId);
		return Object.values(state.chats || {}).some(
			(chat) => String(chat?.id || "") === normalized,
		);
	};

	const collectSourceJidCandidates = async (sourceJid) => {
		const addCandidate = (set, value) => {
			const formatted = utils.whatsapp.formatJid(value);
			if (!formatted) return;
			set.add(formatted);
			const [userPart, serverPart] = formatted.split("@");
			if (
				(serverPart === "s.whatsapp.net" || serverPart === "lid") &&
				/^\d+$/.test(userPart)
			) {
				set.add(`${userPart}@${serverPart}`);
				set.add(`+${userPart}@${serverPart}`);
			}
		};

		const candidates = new Set();
		addCandidate(candidates, sourceJid);

		if (typeof utils.whatsapp.hydrateJidPair === "function") {
			try {
				const [primary, alternate] = await utils.whatsapp.hydrateJidPair(
					sourceJid,
					null,
				);
				addCandidate(candidates, primary);
				addCandidate(candidates, alternate);
			} catch (err) {
				state.logger?.debug?.(
					{ err },
					"Failed to hydrate forwarded source JID",
				);
			}
		}

		if (
			typeof utils.whatsapp.resolveKnownJid === "function" &&
			candidates.size
		) {
			const resolved = utils.whatsapp.resolveKnownJid(...candidates);
			addCandidate(candidates, resolved);
		}

		return [...candidates];
	};

	const resolveForwardSourceChannelId = async (sourceJid) => {
		if (!sourceJid) return null;
		const candidates = await collectSourceJidCandidates(sourceJid);
		for (const candidate of candidates) {
			const channelId = getChatTargetChannelId(state.chats?.[candidate]);
			if (channelId) return channelId;
		}
		return null;
	};

	const resolveForwardSourceFromQuote = async (message) => {
		const quotedWaId = normalizeBridgeMessageId(message?.quote?.id);
		const quotedSourceJid =
			message?.quote?.sourceJid || message?.quote?.remoteJid || null;
		const sourceChannelId =
			await resolveForwardSourceChannelId(quotedSourceJid);
		if (!quotedWaId && !quotedSourceJid) return null;

		const mappedDiscordIdRaw = quotedWaId
			? state.lastMessages?.[quotedWaId]
			: null;
		const mappedDiscordId = normalizeBridgeMessageId(mappedDiscordIdRaw);
		const cachedByQuotedWaId = quotedWaId
			? getCachedQuotedWhatsAppMessageLocation(quotedWaId, mappedDiscordId)
			: null;
		if (cachedByQuotedWaId?.channelId || cachedByQuotedWaId?.url) {
			return {
				channelId: cachedByQuotedWaId.channelId || sourceChannelId || null,
				url: cachedByQuotedWaId.url || null,
			};
		}
		if (!mappedDiscordId) {
			if (sourceChannelId) return { channelId: sourceChannelId, url: null };
			return null;
		}

		const cached = discordMessageLocationCache.get(mappedDiscordId);
		if (cached) {
			cacheQuotedWhatsAppMessageLocation({
				whatsAppMessageId: quotedWaId,
				discordMessageId: mappedDiscordId,
				location: cached,
				fallbackChannelId: sourceChannelId,
			});
			return {
				channelId: cached.channelId || sourceChannelId || null,
				url: cached.url || null,
			};
		}

		if (discordMessageLocationMissCache.has(mappedDiscordId)) {
			if (sourceChannelId) {
				const sourceChannel = await utils.discord.getChannel(sourceChannelId);
				const sourceFound = await sourceChannel?.messages
					?.fetch?.(mappedDiscordId)
					.catch(() => null);
				if (sourceFound) {
					cacheDiscordMessageLocation(sourceFound, sourceChannelId);
					const resolved = discordMessageLocationCache.get(mappedDiscordId);
					if (resolved) {
						cacheQuotedWhatsAppMessageLocation({
							whatsAppMessageId: quotedWaId,
							discordMessageId: mappedDiscordId,
							location: resolved,
							fallbackChannelId: sourceChannelId,
						});
						return {
							channelId: resolved.channelId || sourceChannelId,
							url: resolved.url || null,
						};
					}
				}
			}
			if (sourceChannelId) return { channelId: sourceChannelId, url: null };
			return null;
		}

		const channelIds = [];
		const seenChannelIds = new Set();
		const pushChannelId = (channelId) => {
			if (!channelId || seenChannelIds.has(channelId)) return;
			seenChannelIds.add(channelId);
			channelIds.push(channelId);
		};
		pushChannelId(sourceChannelId);
		pushChannelId(cachedByQuotedWaId?.channelId || null);
		for (const channelId of Object.values(state.chats || {})
			.map((chat) => getChatTargetChannelId(chat))
			.filter(Boolean)) {
			pushChannelId(channelId);
		}

		for (const channelId of channelIds) {
			const channel = await utils.discord.getChannel(channelId);
			if (!channel?.messages?.fetch) continue;

			const found = await channel.messages
				.fetch(mappedDiscordId)
				.catch(() => null);
			if (!found) continue;
			cacheDiscordMessageLocation(found, channelId);
			const resolved = discordMessageLocationCache.get(mappedDiscordId);
			if (resolved) {
				cacheQuotedWhatsAppMessageLocation({
					whatsAppMessageId: quotedWaId,
					discordMessageId: mappedDiscordId,
					location: resolved,
					fallbackChannelId: sourceChannelId || channelId,
				});
				return {
					channelId: resolved.channelId || sourceChannelId || channelId,
					url: resolved.url || null,
				};
			}
			const fallbackLocation = {
				channelId,
				url: buildDiscordMessageUrl({
					guildId: found.guildId || state.settings.GuildID || null,
					channelId,
					messageId: mappedDiscordId,
				}),
			};
			cacheQuotedWhatsAppMessageLocation({
				whatsAppMessageId: quotedWaId,
				discordMessageId: mappedDiscordId,
				location: fallbackLocation,
				fallbackChannelId: sourceChannelId || channelId,
			});
			return {
				channelId: fallbackLocation.channelId,
				url: fallbackLocation.url,
			};
		}

		discordMessageLocationMissCache.set(mappedDiscordId, true);
		if (sourceChannelId) return { channelId: sourceChannelId, url: null };

		return null;
	};

	return {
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
		extractForwardSnapshot,
		discordForwardContextCache,
		isBridgeWebhookId,
		isBroadcastWebhookMessage,
		consumeForwardContext,
		buildForwardContext,
	};
}

export { createMessageContext };
