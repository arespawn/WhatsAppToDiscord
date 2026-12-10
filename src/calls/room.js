import { ChannelType, PermissionFlagsBits as P } from "discord.js";
import sqliteStore from "../persistence/sqliteStore.js";

const voiceAccess = [P.ViewChannel, P.Connect, P.Speak, P.UseVAD];
export const requiredPermissions = [
	...voiceAccess,
	P.ManageChannels,
	P.ManageRoles,
];
export const canRead = (target, member) =>
	Boolean(
		member &&
			!member.user?.bot &&
			!member.isCommunicationDisabled?.() &&
			target
				?.permissionsFor(member)
				?.has([P.ViewChannel, P.ReadMessageHistory]),
	);
export const canControl = (config, member) =>
	config.access === "everyone" ||
	config.users.includes(member.id) ||
	config.roles.some((id) => member.roles.cache.has(id));

const roomKey = "callRooms";
function ownedRooms() {
	return JSON.parse(sqliteStore.getAppState(roomKey) ?? "{}");
}
function remember(id, owner) {
	const rooms = ownedRooms();
	if (owner) rooms[id] = owner;
	else delete rooms[id];
	sqliteStore.setAppState(roomKey, JSON.stringify(rooms));
}
export async function recoverRooms(guild, activeId) {
	for (const [id, owner] of Object.entries(ownedRooms())) {
		if (owner !== guild.client.user.id || activeId === id) continue;
		try {
			const room = await guild.channels.fetch(id);
			if (
				room?.type === ChannelType.GuildVoice &&
				room.permissionOverwrites.cache.has(owner)
			)
				await room.delete("Clean up interrupted WhatsApp call");
			else if (room) continue;
			remember(id, null);
		} catch (err) {
			if (err.code === 10003) remember(id, null);
		}
	}
}
export async function deleteRoom(room) {
	if (!room) return;
	await room.delete("WhatsApp call ended").catch((err) => {
		if (err.code !== 10003) throw err;
	});
	remember(room.id, null);
}

export async function createRoom(target, member, name) {
	const guild = target.guild;
	const room = await guild.channels.create({
		name: `📞 ${name}`.slice(0, 95),
		type: ChannelType.GuildVoice,
		permissionOverwrites: [
			{ id: guild.id, deny: [P.ViewChannel, P.Connect] },
			{ id: guild.client.user.id, allow: voiceAccess },
			{ id: member.id, allow: voiceAccess },
		],
		reason: "Private WhatsApp call",
	});
	try {
		remember(room.id, guild.client.user.id);
	} catch (err) {
		await room.delete().catch(() => {});
		throw err;
	}
	return room;
}
export async function invite(room, member) {
	await room.permissionOverwrites.edit(member.id, {
		ViewChannel: true,
		Connect: true,
		Speak: true,
		UseVAD: true,
	});
}
export async function moveOrLink(room, member) {
	if (
		member.voice.channelId &&
		member.voice.channelId !== room.id &&
		room.permissionsFor(room.guild.members.me)?.has(P.MoveMembers)
	) {
		await member.voice
			.setChannel(room, "Joining a WhatsApp call")
			.catch(() => {});
	}
	return (
		"Join <#" +
		room.id +
		"> to connect. Everyone who joins can hear you and talk to WhatsApp."
	);
}
