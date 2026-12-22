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
