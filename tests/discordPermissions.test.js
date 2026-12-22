import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { PermissionFlagsBits as P, PermissionsBitField } from "discord.js";
import { callCommands } from "../src/calls/commands.js";
import {
	resetClientFactoryOverrides,
	setClientFactoryOverrides,
} from "../src/clientFactories.js";
import {
	buildInviteLink,
	DISCORD_BOT_PERMISSIONS,
	permissionReport,
	warnMissingPermissions,
} from "../src/discordPermissions.js";
import state from "../src/state.js";
import utils from "../src/utils.js";
import { slashPath } from "./helpers/slashPath.js";

const settings = { ControlChannelID: "123" };
const full = BigInt(DISCORD_BOT_PERMISSIONS);
function makeGuild(bits = full) {
	const sent = [];
	const warnings = [];
	const me = { permissions: new PermissionsBitField(bits) };
	const control = {
		permissionsFor: () => me.permissions,
		send: async (payload) => sent.push(payload),
	};
	const guild = {
		id: "456",
		client: { user: { id: "789" } },
		members: { me },
		channels: { cache: new Map([["123", control]]) },
	};
	return {
		guild,
		control,
		sent,
		warnings,
		logger: { warn: (message) => warnings.push(message) },
	};
}

test("all invites request the exact bridge and voice permissions without Administrator", () => {
	const expected = new PermissionsBitField([
		P.ManageChannels,
		P.ManageMessages,
		P.ManageWebhooks,
		P.AddReactions,
		P.PinMessages,
		P.ViewChannel,
		P.SendMessages,
		P.ReadMessageHistory,
		P.AttachFiles,
		P.EmbedLinks,
		P.ManageThreads,
		P.SendMessagesInThreads,
		P.MentionEveryone,
		P.ManageRoles,
		P.Connect,
		P.Speak,
		P.UseVAD,
		P.MoveMembers,
	]);
	for (const server of [undefined, "456"]) {
		const url = new URL(buildInviteLink("789", server));
		assert.equal(url.origin, "https://discord.com");
		assert.equal(url.searchParams.get("scope"), "bot applications.commands");
		assert.equal(
			url.searchParams.get("permissions"),
			expected.bitfield.toString(),
		);
		assert.equal(url.searchParams.get("guild_id"), server ?? null);
		assert.equal(
			url.searchParams.get("disable_guild_select"),
			server ? "true" : null,
		);
	}
	assert.equal(full & P.Administrator, 0n);
});

test("an older install gets an actionable warning, complete access stays quiet", async () => {
	const { guild, sent, warnings, logger } = makeGuild(
		536879120n | P.ViewChannel | P.SendMessages,
	);
	await warnMissingPermissions(guild, settings, {}, logger);
	assert.equal(sent.length, 1);
	assert.equal(sent[0].content, warnings[0]);
	assert.match(sent[0].content, /Manage Roles/);
	assert.match(sent[0].content, /Use Voice Activity/);
	assert.match(sent[0].content, /Move Members \(automatic moves only\)/);
	assert.ok(sent[0].content.includes(buildInviteLink("789", "456")));
	assert.deepEqual(sent[0].allowedMentions, { parse: [] });
	for (const bits of [full, P.Administrator]) {
		guild.members.me.permissions = new PermissionsBitField(bits);
		await warnMissingPermissions(guild, settings, {}, logger);
	}
	assert.equal(warnings.length, 1);
	assert.equal(sent.length, 1);
});

test("server grants and forum overrides are checked separately without leaking chats or spamming", () => {
	const { guild } = makeGuild();
	const chats = {};
	for (let i = 0; i < 30; i++) {
		const channelId = String(500 + i);
		guild.channels.cache.set(channelId, {
			permissionsFor: () =>
				new PermissionsBitField(full & ~P.SendMessagesInThreads),
		});
		chats[`private-${i}`] = { channelId, threadId: String(1000 + i) };
	}
	chats.duplicate = { channelId: "500", threadId: "2000" };
	const report = permissionReport(guild, settings, chats);
	assert.match(report, /<#500> — Send Messages In Threads/);
	assert.match(report, /26 more channels/);
	assert.doesNotMatch(report, /private|oauth2|2000/);
	assert.ok(report.length <= 2000);
});

test("when the control channel is blocked or sending fails the warning stays in logs", async () => {
	const { guild, control, logger, warnings, sent } = makeGuild();
	control.permissionsFor = () =>
		new PermissionsBitField(full & ~P.SendMessages);
	await warnMissingPermissions(guild, settings, {}, logger);
	assert.match(warnings[0], /<#123> — Send Messages/);
	assert.equal(sent.length, 0);
	control.permissionsFor = () => new PermissionsBitField(full);
	control.send = async () => {
		throw Error("Forbidden");
	};
	await warnMissingPermissions(
		guild,
		settings,
		{ chat: { channelId: "321" } },
		logger,
	);
	assert.match(warnings[1], /could not verify access/);
	assert.match(warnings[2], /control channel access/);
});

test("enabling calls with missing room access does not change settings", async (t) => {
	const { guild } = makeGuild(full & ~P.Speak);
	const old = state.settings;
	t.after(() => {
		state.settings = old;
	});
	state.settings = { GuildID: guild.id, Calls: { enabled: false } };
	const ctx = {
		isControlChannel: true,
		interaction: {
			guildId: guild.id,
			guild,
			memberPermissions: new PermissionsBitField(P.Administrator),
			options: { getBoolean: () => true },
		},
		reply: (payload) => payload.content,
	};
	const result = await callCommands.calls.execute(ctx);
	assert.match(result, /Speak/);
	assert.match(result, /guild_id=456/);
	assert.equal(state.settings.Calls.enabled, false);
	guild.members.me.permissions = new PermissionsBitField(full & ~P.MoveMembers);
	const status = await callCommands.callstatus.execute(ctx);
	assert.match(status, /Voice room permissions ready/);
	assert.match(status, /join manually/);
});

test("startup reports missing permissions before repair and keeps inaccessible links", async (t) => {
	const { guild, control, logger, sent } = makeGuild(full & ~P.ManageChannels);
	const previous = {
		settings: state.settings,
		logger: state.logger,
		chats: state.chats,
	};
	t.after(() => Object.assign(state, previous));
	state.logger = logger;
	state.settings = { ...settings, Categories: ["800"] };
	state.chats = { private: { channelId: "600" }, gone: { channelId: "700" } };
	control.id = "123";
	guild.channels.cache.set("800", { id: "800" });
	guild.channels.fetch = async (id) => {
		if (!id) return guild.channels.cache;
		if (guild.channels.cache.has(id)) return guild.channels.cache.get(id);
		throw Object.assign(new Error(), { code: id === "600" ? 50001 : 10003 });
	};
	t.mock.method(utils.discord, "getGuild", async () => guild);
	await utils.discord.repairChannels();
	assert.equal(sent.length, 1);
	assert.match(sent[0].content, /Manage Channels/);
	assert.deepEqual(state.chats, { private: { channelId: "600" } });
});

test("/bot permissions is limited to control-channel admins and rechecks the current grants", async (t) => {
	const client = new EventEmitter();
	const { guild } = makeGuild(full & ~P.PinMessages);
	const old = state.settings;
	t.after(() => {
		state.settings = old;
		resetClientFactoryOverrides();
	});
	state.settings = { ...settings, GuildID: guild.id };
	setClientFactoryOverrides({ createDiscordClient: () => client });
	await import("../src/discordHandler.js?permission-test");
	async function check(channelId, bits) {
		let response;
		const i = {
			channelId,
			channel: { id: channelId },
			...slashPath("bot permissions"),
			guild,
			guildId: guild.id,
			memberPermissions: new PermissionsBitField(bits),
			isButton: () => false,
			isChatInputCommand: () => true,
			deferReply: async () => {},
			editReply: async (payload) => {
				response = payload.content;
			},
		};
		await client.listeners("interactionCreate")[0](i);
		return response;
	}
	assert.match(await check("123", 0n), /Only administrators/);
	assert.match(await check("999", P.Administrator), /Only administrators/);
	assert.match(await check("123", P.Administrator), /Pin Messages/);
	guild.members.me.permissions = new PermissionsBitField(full);
	assert.match(
		await check("123", P.Administrator),
		/has the permissions it needs/,
	);
});

test("repair checks a shared host once and keeps newly linked channels in place", async (t) => {
	const { guild, control, logger } = makeGuild();
	const previous = {
		settings: state.settings,
		logger: state.logger,
		chats: state.chats,
	};
	t.after(() => Object.assign(state, previous));
	state.logger = logger;
	state.settings = { ...settings, Categories: ["800"] };
	state.chats = {
		direct: { channelId: "600" },
		a: { channelId: "700", threadId: "701" },
		b: { channelId: "700", threadId: "702" },
	};
	control.id = "123";
	control.edit = async () => {};
	guild.channels.cache.set("800", { id: "800" });
	const edits = [],
		fetched = [];
	for (const id of ["600", "700", "701", "702", "900", "901"])
		guild.channels.cache.set(id, {
			id,
			parentId: "800",
			permissionsFor: control.permissionsFor,
			async edit() {
				edits.push(id);
				state.chats.late = { channelId: "901" };
			},
		});
	guild.channels.fetch = async (id) => {
		fetched.push(id);
		return id ? guild.channels.cache.get(id) : guild.channels.cache;
	};
	t.mock.method(utils.discord, "getGuild", async () => guild);
	await utils.discord.repairChannels();
	for (const id of ["600", "700", "701", "702"])
		assert.equal(fetched.filter((other) => other === id).length, 1);
	assert.deepEqual(edits, ["900"]);
});
