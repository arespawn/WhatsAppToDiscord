import assert from "node:assert/strict";
import test from "node:test";
import { PermissionsBitField as Permissions } from "discord.js";
import { normalizeSettings } from "../src/contracts.js";
import {
	actionMessage,
	actionTarget,
	sendAction,
} from "../src/discord/actionAccess.js";
import messageStore from "../src/messageStore.js";
import state from "../src/state.js";

const jid = "12345-123@g.us";
const channelId = "111111111111111111";
const guildId = "222222222222222222";
const messageId = "333333333333333333";
const role = "444444444444444444";
function setup() {
	state.settings = normalizeSettings({
		GuildID: guildId,
		ActionOperatorRole: role,
	});
	state.waClient = { user: { id: "123@s.whatsapp.net" } };
	state.chats = { [jid]: { channelId: "555", threadId: channelId } };
	state.lastMessages = { [messageId]: "M", M: messageId };
	return {
		guildId,
		channelId,
		channel: {
			id: channelId,
			isThread: () => true,
			messages: { fetch: async () => ({ id: messageId, channelId }) },
		},
		memberPermissions: new Permissions([
			"ViewChannel",
			"SendMessagesInThreads",
			"ReadMessageHistory",
		]),
		member: { roles: { cache: new Map([[role, {}]]) } },
	};
}
test("a new action requires a single permitted thread, direction and current role", async () => {
	const i = setup();
	assert.equal(await actionTarget(i), jid);
	i.member.roles.cache.clear();
	assert.equal(await actionTarget(i), null);
	i.memberPermissions.add("Administrator");
	assert.equal(await actionTarget(i), jid);
	state.settings.Whitelist = ["999@g.us"];
	assert.equal(await actionTarget(i), null);
	state.settings.Whitelist = [];
	state.settings.oneWay = "to-discord";
	assert.equal(await actionTarget(i), null);
	state.settings.oneWay = "bidirectional";
	state.chats["999@g.us"] = { channelId };
	assert.equal(await actionTarget(i), null);
	assert.equal(await actionTarget({ ...i, guildId: "other" }), null);
});
test("actions require a surviving same-chat reciprocal mapping and live Discord post", async (t) => {
	const i = setup();
	const row = {
		key: { remoteJid: jid, id: "M", fromMe: false },
		message: { conversation: "test" },
	};
	t.mock.method(messageStore, "get", () => row);
	assert.equal(
		await actionMessage(
			i,
			jid,
			`https://discord.com/channels/${guildId}/${channelId}/${messageId}`,
		),
		row,
	);
	assert.equal(
		await actionMessage(
			i,
			jid,
			`https://discord.com/channels/${guildId}/999/${messageId}`,
		),
		null,
	);
	row.key.remoteJid = "999@g.us";
	assert.equal(await actionMessage(i, jid, messageId), null);
	row.key.remoteJid = jid;
	state.lastMessages.M = "other";
	assert.equal(await actionMessage(i, jid, messageId), null);
	state.lastMessages.M = messageId;
	i.channel.messages.fetch = async () => null;
	assert.equal(await actionMessage(i, jid, messageId), null);
});
test("reserve the echo ID before sending and release failed attempts", async (t) => {
	setup();
	const stored = t.mock.method(messageStore, "set", () => {});
	state.waClient.sendMessage = async (target, message, { messageId: id }) => {
		assert.equal(state.sentMessages.has(id), true);
		return { key: { remoteJid: target, id, fromMe: true }, message };
	};
	const sent = await sendAction(jid, { text: "Hello" });
	assert.equal(stored.mock.callCount(), 1);
	state.sentMessages.delete(sent.key.id);
	state.waClient.sendMessage = async () => {
		throw new Error("offline");
	};
	await assert.rejects(sendAction(jid, { text: "Hello" }), /offline/);
	assert.equal(state.sentMessages.size, 0);
});

import { moderationCommands as actions } from "../src/discord/commands/moderation.js";
import storage from "../src/storage.js";

function context(i, values = {}) {
	const replies = [];
	return {
		interaction: i,
		replies,
		reply: async (text) => {
			replies.push(text);
		},
		replyPartitioned: async (text) => {
			replies.push(text);
		},
		getBooleanOption: (n) => values[n],
		getStringOption: (n) => values[n],
		getRoleOption: (n) => values[n],
		isControlChannel: i.channelId === state.settings.ControlChannelID,
	};
}
test("a private admin report lists counts but never reporter IDs and checks WhatsApp admin rights", async (t) => {
	t.mock.method(messageStore, "get", () => ({
		key: { id: "M", remoteJid: jid, fromMe: false },
		message: { conversation: "hello" },
	}));
	const i = setup();
	const ctx = context(i);
	const fetch = t.mock.fn(async () => [
		{
			messageId: "M",
			reporters: [{ jid: "private@s.whatsapp.net", timestamp: 1700000000 }],
		},
	]);
	state.waClient.groupFetchAdminReports = fetch;
	let admin = null;
	state.waClient.groupMetadata = async () => ({
		id: jid,
		participants: [{ id: "123:4@s.whatsapp.net", admin }],
	});
	await actions["group reports"].execute(ctx);
	i.memberPermissions.add("Administrator");
	await actions["group reports"].execute(ctx);
	assert.equal(fetch.mock.callCount(), 0);
	admin = "admin";
	await actions["group reports"].execute(ctx);
	assert.equal(fetch.mock.callCount(), 1);
	assert.match(ctx.replies.at(-1), /1 report/);
	assert.ok(ctx.replies.at(-1).includes(messageId));
	assert.doesNotMatch(ctx.replies.at(-1), /private|whatsapp.net/);
});
test("keeping or reporting requires confirmation, unkeep cannot revoke our message", async (t) => {
	const i = setup();
	const row = {
		key: { remoteJid: jid, id: "M", fromMe: false },
		message: {
			extendedTextMessage: { text: "test", contextInfo: { expiration: 600 } },
		},
	};
	t.mock.method(messageStore, "get", () => row);
	t.mock.method(messageStore, "set", () => {});
	const send = t.mock.fn(async () => ({ key: { id: "sent" } }));
	const report = t.mock.fn(async () => {});
	state.waClient.sendMessage = send;
	state.waClient.groupReportMessageToAdmins = report;
	const metadata = { id: jid, allowAdminReports: true, participants: [] };
	state.waClient.groupMetadata = async () => metadata;
	for (const name of ["message keep", "group report"])
		await actions[name].execute(
			context(i, { message: messageId, confirm: false }),
		);
	assert.equal(report.mock.callCount() + send.mock.callCount(), 0);
	const ctx = context(i, { message: messageId, confirm: true });
	for (const suspended of [false, true]) {
		metadata.suspended = suspended;
		if (suspended) metadata.participants.push({ id: "123@s.whatsapp.net" });
		for (const name of ["message keep", "message unkeep", "group report"])
			await actions[name].execute(ctx);
		assert.equal(report.mock.callCount() + send.mock.callCount(), 0);
	}
	metadata.suspended = false;
	await actions["group report"].execute(ctx);
	assert.deepEqual(report.mock.calls[0].arguments, [jid, "M"]);
	await actions["message keep"].execute(ctx);
	assert.deepEqual(send.mock.calls[0].arguments[1], { keep: row.key });
	row.messageTimestamp = 1;
	await actions["message keep"].execute(ctx);
	assert.equal(send.mock.callCount(), 1);
	row.key.fromMe = true;
	await actions["message unkeep"].execute(ctx);
	assert.equal(send.mock.callCount(), 1);
});
test("only control channel admins can set an operator role, group alerts leave Status alone", async (t) => {
	const i = setup();
	state.settings.ControlChannelID = channelId;
	t.mock.method(storage, "saveSettings", async () => {});
	state.settings.ActionOperatorRole = null;
	const ctx = context(i, { role: { id: role }, action: "set", enabled: false });
	await actions["bot operator"].execute(ctx);
	assert.equal(state.settings.ActionOperatorRole, null);
	i.memberPermissions.add("Administrator");
	await actions["bot operator"].execute(ctx);
	assert.equal(state.settings.ActionOperatorRole, role);
	await actions["group alerts"].execute(ctx);
	assert.equal(state.settings.GroupSuspensionAlerts, false);
	assert.equal(state.settings.MirrorWAStatuses, true);
	assert.equal(state.settings.ChangeNotifications, false);
});

test("ambiguous albums, revoked messages and edited choices cannot be acted on", async (t) => {
	const i = setup();
	const row = {
		key: {
			remoteJid: jid,
			id: "M",
			fromMe: false,
			participant: "234@s.whatsapp.net",
		},
		message: { imageMessage: {} },
	};
	t.mock.method(messageStore, "get", () => row);
	t.mock.method(messageStore, "set", (data) => Object.assign(row, data));
	state.lastMessages.sibling = messageId;
	assert.equal(await actionMessage(i, jid, messageId), null);
	delete state.lastMessages.sibling;
	t.mock.method(messageStore, "isDeleted", () => false);
	const { invalidateAction } = await import("../src/whatsapp/messageStore.js");
	await invalidateAction(row.key, true);
	assert.equal(await actionMessage(i, jid, messageId), row);
	row.message = { listMessage: { title: "old" } };
	await invalidateAction(row.key, true);
	assert.equal(await actionMessage(i, jid, messageId), null);
	delete row.wa2dcActionInvalid;
	row.message = { conversation: "ok" };
	await invalidateAction(row.key);
	assert.equal(await actionMessage(i, jid, messageId), null);
});
