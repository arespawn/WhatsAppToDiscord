import { generateMessageIDV2 } from "baileys";
import { PermissionFlagsBits as P } from "discord.js";
import { directUser, localAlias } from "../internal/directUser.js";
import messageStore from "../messageStore.js";
import state from "../state.js";
import utils from "../utils.js";
import { saveSentMessage } from "../whatsapp/messageStore.js";
import { allowsDiscordToWhatsApp } from "../whatsapp/routing.js";

export function administrator(i) {
	return Boolean(
		i.guildId &&
			i.guildId === state.settings.GuildID &&
			i.memberPermissions?.has(P.Administrator),
	);
}

export async function actionTarget(i) {
	const role = state.settings.ActionOperatorRole;
	const operator =
		role && role !== i.guildId && i.member?.roles?.cache?.has(role);
	const channel = i.channel;
	if (
		!i.guildId ||
		i.guildId !== state.settings.GuildID ||
		!channel ||
		channel.id !== i.channelId ||
		i.channelId === state.settings.ControlChannelID ||
		(!administrator(i) && !operator) ||
		!i.memberPermissions?.has(P.ViewChannel) ||
		!i.memberPermissions.has(
			channel.isThread?.() ? P.SendMessagesInThreads : P.SendMessages,
		) ||
		!state.waClient?.user?.id ||
		!allowsDiscordToWhatsApp()
	)
		return null;
	const links = utils.discord.channelIdToJids(i.channelId);
	if (links.length !== 1) return null;
	const jid = links[0];
	if (!directUser(jid) && !/^\d+(?:-\d+)?@g\.us$/.test(jid)) return null;
	const alias = state.settings.Whitelist.length
		? await localAlias(state.waClient, jid)
		: null;
	return utils.whatsapp.inWhitelist({
		key: { remoteJid: jid, remoteJidAlt: alias },
	})
		? jid
		: null;
}

export async function actionMessage(i, jid, input) {
	const match =
		/^(?:https:\/\/(?:www\.)?discord\.com\/channels\/(\d+)\/(\d+)\/)?(\d{16,20})$/.exec(
			input?.trim(),
		);
	if (
		!match ||
		(match[1] && (match[1] !== i.guildId || match[2] !== i.channelId)) ||
		!i.memberPermissions?.has(P.ReadMessageHistory)
	)
		return null;
	const id = match[3];
	const wa = state.lastMessages?.[id];
	if (!wa || state.lastMessages[wa] !== id) return null;
	const live = await i.channel.messages
		.fetch({ message: id, force: true })
		.catch(() => null);
	if (
		live?.id !== id ||
		live.channelId !== i.channelId ||
		(await actionTarget(i)) !== jid
	)
		return null;
	const alias = await localAlias(state.waClient, jid);
	if (state.lastMessages[id] !== wa || state.lastMessages[wa] !== id)
		return null;
	for (const remoteJid of [jid, alias].filter(Boolean)) {
		const row = messageStore.get({ id: wa, remoteJid });
		if (
			row?.key?.id === wa &&
			row.key.remoteJid === remoteJid &&
			!row.wa2dcActionInvalid &&
			typeof row.key.fromMe === "boolean" &&
			row.message
		) {
			// Only album-capable posts need the extra scan of the bounded mapping.
			if (
				(row.message.imageMessage ||
					row.message.videoMessage ||
					live.attachments?.size > 1) &&
				Object.keys(state.lastMessages).some(
					(other) => other !== wa && state.lastMessages[other] === id,
				)
			)
				return null;
			return row;
		}
	}
	return null;
}

export async function sendAction(jid, content, options = {}) {
	const socket = state.waClient;
	const messageId = generateMessageIDV2(socket.user.id);
	state.sentMessages.add(messageId);
	setTimeout(() => state.sentMessages.delete(messageId), 300000).unref();
	let sent;
	try {
		sent = await socket.sendMessage(jid, content, { ...options, messageId });
	} catch (error) {
		state.sentMessages.delete(messageId);
		throw error;
	}
	if (socket === state.waClient) saveSentMessage(sent);
	return sent;
}

export function groupMembership(metadata, user) {
	const mine = new Set([user.id, user.lid].map(directUser).filter(Boolean));
	const member = metadata.participants?.find((p) =>
		[p.id, p.lid, p.phoneNumber].some((id) => mine.has(directUser(id))),
	);
	if (!member) return null;
	return ["admin", "superadmin"].includes(member.admin) ? "admin" : "member";
}

export async function canPostToGroup(i, jid) {
	const socket = state.waClient;
	const metadata = await socket.groupMetadata(jid);
	if (
		metadata.id !== jid ||
		metadata.suspended ||
		socket !== state.waClient ||
		(await actionTarget(i)) !== jid
	)
		return false;
	const membership = groupMembership(metadata, socket.user);
	return (
		membership === "admin" || (membership === "member" && !metadata.announce)
	);
}
