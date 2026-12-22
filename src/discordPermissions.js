import { PermissionFlagsBits as P } from "discord.js";
import { getChatHostChannelId, isThreadChatLink } from "./chatLinks.js";

const messages = [
	P.ViewChannel,
	P.SendMessages,
	P.ReadMessageHistory,
	P.EmbedLinks,
	P.AttachFiles,
];
const bridge = [
	...messages,
	P.AddReactions,
	P.ManageMessages,
	P.PinMessages,
	P.ManageChannels,
	P.ManageWebhooks,
	P.MentionEveryone,
];
// Forum posts use Send Messages. Replies and renaming linked threads need these.
const forum = [...bridge, P.SendMessagesInThreads, P.ManageThreads];
export const voiceAccess = [P.ViewChannel, P.Connect, P.Speak, P.UseVAD];
export const voicePermissions = [
	...voiceAccess,
	P.ManageChannels,
	P.ManageRoles,
];
const allFeatures = [
	...new Set([...forum, ...voicePermissions, P.MoveMembers]),
];
export const DISCORD_BOT_PERMISSIONS = allFeatures
	.reduce((bits, flag) => bits | flag, 0n)
	.toString();

export function buildInviteLink(clientId, guildId) {
	if (!clientId) return null;
	const link = `https://discord.com/oauth2/authorize?client_id=${clientId}&scope=bot%20applications.commands&permissions=${DISCORD_BOT_PERMISSIONS}`;
	return guildId
		? `${link}&guild_id=${guildId}&disable_guild_select=true`
		: link;
}

const labels = new Map([
	[P.UseVAD, "Use Voice Activity"],
	[P.MentionEveryone, "Mention Everyone and All Roles"],
	[P.MoveMembers, "Move Members (automatic moves only)"],
]);
function describe(flags) {
	return Object.entries(P)
		.filter(([, flag]) => flags.includes(flag))
		.map(
			([name, flag]) =>
				labels.get(flag) ?? name.replace(/([a-z])([A-Z])/g, "$1 $2"),
		)
		.join(", ");
}

export function missingServerPermissions(guild, flags = allFeatures) {
	const permissions = guild?.members.me?.permissions;
	if (!permissions)
		return "Could not read the bot’s server permissions. Try /bot permissions again.";
	const missing = flags.filter((flag) => !permissions.has(flag));
	if (!missing.length) return "";
	return [
		`Missing server permissions for WA2DC — ${describe(missing)}.`,
		"An admin can grant these to the bot role or review this server’s invite.",
		`<${buildInviteLink(guild.client.user.id, guild.id)}>`,
	].join("\n");
}

export function permissionReport(guild, settings, chats) {
	const server = missingServerPermissions(guild);
	const bot = guild?.members.me;
	const permissions = bot?.permissions;
	if (!permissions) return server;
	const channels = new Map([
		[settings.ControlChannelID, [...messages, P.ManageChannels]],
	]);
	for (const link of Object.values(chats)) {
		const id = getChatHostChannelId(link);
		if (!id || id === settings.ControlChannelID) continue;
		if (isThreadChatLink(link)) channels.set(id, forum);
		else if (!channels.has(id)) channels.set(id, bridge);
	}
	const issues = [];
	for (const [id, flags] of channels) {
		const effective = guild.channels.cache.get(id)?.permissionsFor(bot);
		if (!effective) {
			issues.push(`<#${id}> — could not verify access`);
			continue;
		}
		const blocked = flags.filter(
			(flag) => permissions.has(flag) && !effective.has(flag),
		);
		if (blocked.length) issues.push(`<#${id}> — ${describe(blocked)}`);
	}
	const lines = server ? [server] : [];
	if (issues.length) {
		lines.push(
			"Check channel or category overrides. Re-inviting won’t change these.",
			...issues.slice(0, 4),
		);
		if (issues.length > 4)
			lines.push(`… and ${issues.length - 4} more channels.`);
	}
	if (!lines.length) return "";
	return [
		...lines,
		"Run /bot permissions in the control channel to check again.",
	].join("\n");
}

export async function warnMissingPermissions(guild, settings, chats, logger) {
	try {
		if (guild && !guild.members.me) await guild.members.fetchMe();
		const content = permissionReport(guild, settings, chats);
		if (!content) return;
		logger.warn(content);
		const control = guild?.channels.cache.get(settings.ControlChannelID);
		if (
			control
				?.permissionsFor(guild.members.me)
				?.has([P.ViewChannel, P.SendMessages])
		) {
			await control.send({ content, allowedMentions: { parse: [] } });
		}
	} catch {
		logger.warn(
			"Could not check or post Discord permissions. Check the bot role and control channel access.",
		);
	}
}
