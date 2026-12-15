import { ChannelType } from "discord.js";
import { getChatTargetChannelId, isThreadChatLink } from "../chatLinks.js";
import { normalizeBridgeMessageId } from "../newsletterBridge.js";
import state from "../state.js";
import utils from "../utils.js";

const DEFAULT_AVATAR_URL = "https://cdn.discordapp.com/embed/avatars/0.png";
const PIN_DURATION_PRESETS = {
	"24h": 24 * 60 * 60,
	"7d": 7 * 24 * 60 * 60,
	"30d": 30 * 24 * 60 * 60,
};
const normalizeManagedThreadHostNameOption = (value) =>
	String(value || "")
		.trim()
		.toLowerCase()
		.replace(/\s+/gu, "-")
		.replace(/[^a-z0-9_-]+/gu, "")
		.replace(/-+/gu, "-")
		.replace(/^[-_]+|[-_]+$/gu, "")
		.slice(0, 80);
const AnnouncementChannelTypes = [ChannelType.GuildAnnouncement];
const TextBridgeChannelTypes = [
	ChannelType.GuildText,
	ChannelType.GuildAnnouncement,
];
const ThreadBridgeChannelTypes = [
	ChannelType.PublicThread,
	ChannelType.AnnouncementThread,
];
const ForumChannelTypes = [ChannelType.GuildForum];
const resolveDiscordMessageIdForWhatsAppId = (whatsAppMessageId) => {
	const normalizedWaMessageId = normalizeBridgeMessageId(whatsAppMessageId);
	if (!normalizedWaMessageId) {
		return null;
	}

	const direct = normalizeBridgeMessageId(
		state.lastMessages?.[normalizedWaMessageId],
	);
	if (direct && direct !== normalizedWaMessageId && direct !== "true") {
		return direct;
	}

	for (const [keyRaw, valueRaw] of Object.entries(state.lastMessages || {})) {
		if (normalizeBridgeMessageId(valueRaw) !== normalizedWaMessageId) continue;
		const candidate = normalizeBridgeMessageId(keyRaw);
		if (
			!candidate ||
			candidate === normalizedWaMessageId ||
			candidate === "true"
		)
			continue;
		return candidate;
	}

	return null;
};

const resolveChannelIdForJid = (jid) => {
	const normalizedJid = utils.whatsapp.formatJid(jid);
	return (
		getChatTargetChannelId(state.chats?.[normalizedJid]) ||
		getChatTargetChannelId(state.chats?.[jid]) ||
		null
	);
};

const getDiscordTargetMentionForJid = (jid) => {
	const targetChannelId =
		utils.discord.getChatTargetChannelId?.(jid) || resolveChannelIdForJid(jid);
	return targetChannelId ? `<#${targetChannelId}>` : null;
};

const getChatModeLabel = (chatLink = {}) =>
	isThreadChatLink(chatLink) ? "Thread" : "Channel";

const resolveManualLinkTarget = async (channel) => {
	if (!channel) {
		return {
			ok: false,
			error:
				"Please choose a regular text/news channel or a forum thread from the configured Discord server.",
		};
	}

	if (TextBridgeChannelTypes.includes(channel.type)) {
		return {
			ok: true,
			hostChannel: channel,
			targetChannel: channel,
			targetChannelId: channel.id,
			threadId: null,
		};
	}

	if (!ThreadBridgeChannelTypes.includes(channel.type)) {
		return {
			ok: false,
			error:
				"Only text/news channels or forum threads can be linked to WhatsApp chats.",
		};
	}

	const parentId = channel.parentId || channel.parent?.id;
	const parentChannel =
		channel.parent ||
		(parentId ? await utils.discord.getChannel(parentId) : null);
	if (!parentChannel || !ForumChannelTypes.includes(parentChannel.type)) {
		return {
			ok: false,
			error:
				"WA2DC only supports linking WhatsApp threads to forum threads, not raw text-channel threads.",
		};
	}

	return {
		ok: true,
		hostChannel: parentChannel,
		targetChannel: channel,
		targetChannelId: channel.id,
		threadId: channel.id,
	};
};

const buildChatLinkFromWebhook = (webhook, { threadId = null } = {}) => ({
	id: webhook.id,
	type: webhook.type,
	token: webhook.token,
	channelId: webhook.channelId,
	...(threadId ? { threadId } : {}),
});

const isWebhookSharedAcrossChats = (webhookId, exceptJid = null) =>
	Object.entries(state.chats || {}).some(
		([jid, chatLink]) =>
			jid !== exceptJid &&
			String(chatLink?.id || "") === String(webhookId || ""),
	);

export {
	AnnouncementChannelTypes,
	buildChatLinkFromWebhook,
	DEFAULT_AVATAR_URL,
	getChatModeLabel,
	getDiscordTargetMentionForJid,
	isWebhookSharedAcrossChats,
	normalizeManagedThreadHostNameOption,
	PIN_DURATION_PRESETS,
	resolveChannelIdForJid,
	resolveDiscordMessageIdForWhatsAppId,
	resolveManualLinkTarget,
};
