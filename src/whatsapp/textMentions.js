import { getChatTargetChannelId } from "../chatLinks.js";
import { escapeRegex } from "../internal/strings.js";
import state from "../state.js";
import utils from "../utils.js";

const toMentionLabel = (value) => {
	if (typeof value !== "string") return null;
	const trimmed = value.trim().replace(/^@+/, "");
	if (!trimmed) return null;
	return `@${trimmed}`;
};

const replaceLiteralMentionTokens = (text, replacements = []) => {
	if (!text || !Array.isArray(replacements) || !replacements.length)
		return text;
	let nextText = text;
	for (const replacement of replacements) {
		const value =
			typeof replacement?.value === "string" ? replacement.value.trim() : "";
		if (!value) continue;
		const rawTokens = Array.isArray(replacement?.rawTokens)
			? replacement.rawTokens
			: [];
		const candidates = [
			...new Set(
				rawTokens
					.map((token) => (typeof token === "string" ? token.trim() : ""))
					.filter(Boolean),
			),
		];
		for (const token of candidates) {
			const regex = new RegExp(escapeRegex(token), "g");
			nextText = nextText.replace(regex, value);
		}
	}
	return nextText;
};

const DISCORD_USER_MENTION_REGEX = /<@!?(\d+)>/g;
const DISCORD_ROLE_MENTION_REGEX = /<@&(\d+)>/g;
const DISCORD_EVERYONE_MENTION_REGEX =
	/@(everyone|here)(?=$|\s|[\p{P}\p{S}])/giu;
const DISCORD_REPLY_PREFIX_REGEX = /^(<@!?\d+>|@\S+)\s*/;
const DISCORD_MESSAGE_TYPE_REPLY = 19;

const isDiscordReplyReference = (message = {}) => {
	if (!message?.reference) return false;
	const type = message?.type;
	if (typeof type === "undefined" || type === null) {
		// Test doubles and some synthetic payloads may omit type.
		return true;
	}
	if (typeof type === "number") {
		return type === DISCORD_MESSAGE_TYPE_REPLY;
	}
	return false;
};

const notifyLinkedDiscordChannel = async (jid, text) => {
	const channelId = getChatTargetChannelId(state.chats[jid]);
	if (!channelId || !text) return;
	const channel = await utils.discord.getChannel(channelId).catch(() => null);
	await channel?.send?.(text).catch(() => {});
};

const extractMentionIdsFromText = (text, regex) => {
	const ids = new Set();
	if (typeof text !== "string" || !text) return ids;
	for (const match of text.matchAll(regex)) {
		const id = String(match[1] || "").trim();
		if (/^\d+$/.test(id)) ids.add(id);
	}
	return ids;
};

const collectDiscordMentionData = async (
	message,
	textCandidates = [],
	replyMentionId = null,
) => {
	const mentionDescriptors = [];
	const fallbackReplacements = [];
	const seenUsers = new Set();
	const seenRoles = new Set();

	const addUserMention = (user, member = null) => {
		if (!user?.id) return;
		if (replyMentionId && user.id === replyMentionId) return;
		if (seenUsers.has(user.id)) return;
		seenUsers.add(user.id);
		const displayTokens = [
			...new Set(
				[member?.displayName, user.globalName, user.username]
					.map((value) => (typeof value === "string" ? value.trim() : ""))
					.filter(Boolean),
			),
		];
		const rawTokens = [`<@${user.id}>`, `<@!${user.id}>`];
		mentionDescriptors.push({
			discordUserId: user.id,
			displayTokens,
			rawTokens,
		});
		const fallbackLabel = toMentionLabel(displayTokens[0]);
		if (fallbackLabel) {
			fallbackReplacements.push({ rawTokens, value: fallbackLabel });
		}
	};

	const addRoleMention = (role) => {
		if (!role?.id) return;
		if (seenRoles.has(role.id)) return;
		seenRoles.add(role.id);
		const fallbackLabel = toMentionLabel(role.name);
		if (!fallbackLabel) return;
		fallbackReplacements.push({
			rawTokens: [`<@&${role.id}>`],
			value: fallbackLabel,
		});
	};

	const mentionedUsers = message?.mentions?.users
		? [...message.mentions.users.values()]
		: [];
	for (const user of mentionedUsers) {
		const member = message?.mentions?.members?.get(user.id);
		addUserMention(user, member);
	}

	const mentionedRoles = message?.mentions?.roles
		? [...message.mentions.roles.values()]
		: [];
	for (const role of mentionedRoles) {
		addRoleMention(role);
	}

	const userIdsFromText = new Set();
	const roleIdsFromText = new Set();
	for (const candidate of textCandidates) {
		extractMentionIdsFromText(candidate, DISCORD_USER_MENTION_REGEX).forEach(
			(id) => {
				userIdsFromText.add(id);
			},
		);
		extractMentionIdsFromText(candidate, DISCORD_ROLE_MENTION_REGEX).forEach(
			(id) => {
				roleIdsFromText.add(id);
			},
		);
	}

	for (const userId of userIdsFromText) {
		if (replyMentionId && userId === replyMentionId) continue;
		if (seenUsers.has(userId)) continue;
		const user =
			message?.mentions?.users?.get(userId) ||
			(await message?.client?.users?.fetch?.(userId).catch(() => null));
		const member =
			message?.mentions?.members?.get(userId) ||
			message?.guild?.members?.cache?.get?.(userId) ||
			(await message?.guild?.members?.fetch?.(userId).catch(() => null));
		if (user) addUserMention(user, member);
	}

	for (const roleId of roleIdsFromText) {
		if (seenRoles.has(roleId)) continue;
		const role =
			message?.mentions?.roles?.get(roleId) ||
			message?.guild?.roles?.cache?.get?.(roleId) ||
			(await message?.guild?.roles?.fetch?.(roleId).catch(() => null));
		if (role) addRoleMention(role);
	}

	return { mentionDescriptors, fallbackReplacements };
};

const normalizeMentionJidsForChat = async (jid, mentionJids = []) => [
	...new Set(
		(
			await Promise.all(
				[
					...new Set(
						(Array.isArray(mentionJids) ? mentionJids : []).filter(Boolean),
					),
				].map((candidate) =>
					utils.whatsapp.preferMentionJidForChat(candidate, jid),
				),
			)
		).filter(Boolean),
	),
];

const resolveDiscordEveryoneMentionForWhatsApp = ({ message, text, jid }) => {
	const canMentionAll =
		typeof jid === "string" &&
		jid.endsWith("@g.us") &&
		message?.mentions?.everyone === true;
	if (!canMentionAll) return { text, mentionAll: false };

	let replaced = false;
	const sourceText = typeof text === "string" ? text : "";
	let nextText = sourceText.replace(DISCORD_EVERYONE_MENTION_REGEX, () => {
		replaced = true;
		return "@all";
	});
	if (!replaced) {
		nextText = nextText ? `@all ${nextText}` : "@all";
	}
	return { text: nextText, mentionAll: true };
};

const resolveDiscordTextMentionsForWhatsApp = async ({
	message,
	text,
	jid,
	textCandidates = [],
	replyMentionId = null,
}) => {
	const { mentionDescriptors, fallbackReplacements } =
		await collectDiscordMentionData(message, textCandidates, replyMentionId);
	const linkedMentions =
		typeof utils.whatsapp.applyDiscordMentionLinks === "function"
			? await utils.whatsapp.applyDiscordMentionLinks(
					text,
					mentionDescriptors,
					{ chatJid: jid },
				)
			: { text, mentionJids: [] };
	let updatedText = replaceLiteralMentionTokens(
		linkedMentions.text ?? text,
		fallbackReplacements,
	);
	const everyoneMention = resolveDiscordEveryoneMentionForWhatsApp({
		message,
		text: updatedText,
		jid,
	});
	updatedText = everyoneMention.text;
	const mentionJidsRaw = [
		...new Set([
			...(Array.isArray(linkedMentions.mentionJids)
				? linkedMentions.mentionJids
				: []),
			...utils.whatsapp.getMentionedJids(updatedText),
		]),
	];
	const mentionJids = await normalizeMentionJidsForChat(jid, mentionJidsRaw);
	return {
		text: updatedText,
		mentionJids,
		mentionAll: everyoneMention.mentionAll,
	};
};

export {
	DISCORD_REPLY_PREFIX_REGEX,
	isDiscordReplyReference,
	notifyLinkedDiscordChannel,
	resolveDiscordTextMentionsForWhatsApp,
};
