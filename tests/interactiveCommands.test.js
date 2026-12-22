import assert from "node:assert/strict";
import test from "node:test";
import { generateWAMessage, generateWAMessageContent } from "baileys";
import { PermissionsBitField } from "discord.js";
import { normalizeSettings } from "../src/contracts.js";
import { interactiveCommands } from "../src/discord/commands/interactive.js";
import { CommandContext, CommandResponder } from "../src/discord/responder.js";
import messageStore from "../src/messageStore.js";
import state from "../src/state.js";

const channelId = "111111111111111111",
	guildId = "222222222222222222",
	message = "333333333333333333";
const jid = "123@lid";
const text = "Your discount",
	code = "SAVE",
	link = "https://example.org/save";
const expires = "2099-12-01T04:30:00+02:00",
	format = "interactive";

function setup(t, target = jid) {
	const sent = [],
		replies = [];
	const userJid = "987@s.whatsapp.net";
	state.settings = normalizeSettings({ GuildID: guildId });
	state.chats = { [target]: { channelId } };
	state.lastMessages = { [message]: "M", M: message };
	state.waClient = {
		user: { id: userJid },
		async sendMessage(dest, content, options) {
			const result = await generateWAMessage(dest, content, {
				...options,
				userJid,
				getUrlInfo: () => {
					throw new Error("Unwanted link preview");
				},
			});
			sent.push(result.message);
			return result;
		},
	};
	t.mock.method(messageStore, "set", () => {});
	const interaction = {
		id: "test",
		channelId,
		guildId,
		user: { id: "operator" },
		channel: {
			id: channelId,
			messages: { fetch: async () => ({ id: message, channelId }) },
		},
		memberPermissions: new PermissionsBitField("Administrator"),
		async deferReply(data) {
			assert.equal(data.ephemeral, true);
		},
		async editReply(payload) {
			replies.push(payload);
			return {
				awaitMessageComponent: async ({ filter }) => {
					const customId = payload.components[0].components[0].custom_id;
					const click = {
						...interaction,
						customId,
						values: ["1"],
						deferUpdate: async () => {},
					};
					assert.equal(filter({ ...click, user: { id: "other" } }), false);
					assert.ok(filter(click));
					interaction.beforeClick?.(click);
					return click;
				},
			};
		},
	};
	async function run(name, args = {}) {
		interaction.options = { getString: (key) => args[key] ?? null };
		const responder = new CommandResponder({ interaction });
		await responder.defer();
		await interactiveCommands[name].execute(
			new CommandContext({ interaction, responder }),
		);
	}
	return { run, sent, replies, interaction };
}

test("a location prompt sends once to a direct LID, never a group", async (t) => {
	const direct = setup(t);
	await direct.run("location request");
	assert.deepEqual(Object.keys(direct.sent[0].requestLocationMessage), []);
	assert.equal(direct.sent.length, 1);
	const group = setup(t, "123-4@g.us");
	await group.run("location request");
	assert.equal(group.sent.length, 0);
	assert.match(group.replies[0].content, /direct/i);
});

test("offer and copy require an explicit format, include an inline fallback, and never retry as a second message", async (t) => {
	const { run, sent } = setup(t);
	for (const [name, args] of [
		["send offer", { text, code, expires }],
		["send copy", { text, code }],
	]) {
		await run(name, args);
		assert.equal(sent.length, 0);
		const formatOption = interactiveCommands[name].options.find(
			(o) => o.name === "format",
		);
		assert.match(formatOption.choices.map((c) => c.name).join(" "), /Mac/);
	}
	await run("send offer", { text, code, expires, format });
	const offer = sent[0].interactiveMessage;
	assert.match(offer.body.text, /SAVE[\s\S]*2099-12-01T02:30/);
	assert.equal(
		JSON.parse(offer.nativeFlowMessage.messageParamsJson).limited_time_offer
			.expiration_time,
		Date.parse(expires),
	);
	await run("send copy", { text, code, format });
	assert.match(sent[1].interactiveMessage.body.text, /SAVE/);
	assert.equal(
		sent[1].interactiveMessage.nativeFlowMessage.buttons[0].name,
		"cta_copy",
	);
	await run("send offer", { text, link, format: "plain" });
	assert.match(sent[2].extendedTextMessage.text, /https:\/\/example.org\/save/);
	await run("send offer", { text, link, format });
	assert.equal(
		JSON.parse(sent[3].interactiveMessage.nativeFlowMessage.messageParamsJson)
			.limited_time_offer.url,
		link,
	);
	assert.equal(sent.length, 4);
});

test("unsafe links, empty offers, and expired or ambiguous dates cannot send", async (t) => {
	const { run, sent } = setup(t);
	for (const args of [
		{},
		{ link: "javascript:alert(1)" },
		{ code, link: "https://user:pass@invalid" },
		{ code, expires: "2099-01-01" },
		{ code, expires: "2020-03-01T00:00Z" },
		{ code, expires: "2099-02-31T12:30Z" },
	])
		await run("send offer", { text, format, ...args });
	assert.equal(sent.length, 0);
});

test("send options are distinct and bounded, using standard lists and native quick replies", async (t) => {
	const { run, sent } = setup(t);
	for (const name of ["send buttons", "send list"]) {
		for (const options of [
			"a",
			"a,A",
			"a,,b",
			Array.from({ length: 11 }, (_, i) => i).join(","),
		])
			await run(name, { text, options });
		await run(name, { text, options: "Dawn, Noon" });
	}
	assert.equal(sent.length, 2);
	assert.equal(
		sent[0].interactiveMessage.nativeFlowMessage.buttons[0].name,
		"quick_reply",
	);
	assert.equal(sent[1].listMessage.sections[0].rows[1].title, "Noon");
});

test("private reply picker sends one original option, quoted to its original message", async (t) => {
	const { run, sent, replies } = setup(t);
	const original = await generateWAMessageContent(
		{
			replyButtons: {
				body: "Choose",
				buttons: [
					{ id: "A", text: "Dawn" },
					{ id: "B", text: "Noon" },
				],
			},
		},
		{},
	);
	t.mock.method(messageStore, "get", () => ({
		key: { id: "M", remoteJid: jid, fromMe: false },
		message: original,
	}));
	await run("message reply", { message });
	assert.equal(sent.length, 1);
	const reply = sent[0].templateButtonReplyMessage;
	assert.equal(reply.contextInfo.stanzaId, "M");
	assert.equal(reply.selectedId, "B");
	assert.deepEqual(replies.at(-1).components, []);
});

test("a revoked role, forged selection, missing or changed original cannot send", async (t) => {
	const { run, sent, interaction } = setup(t);
	const original = await generateWAMessageContent(
		{
			replyButtons: {
				body: "Choose",
				buttons: [
					{ id: "A", text: "Dawn" },
					{ id: "B", text: "Noon" },
				],
			},
		},
		{},
	);
	const row = {
		key: { id: "M", remoteJid: jid, fromMe: false },
		message: original,
	};
	t.mock.method(messageStore, "get", () => row);
	for (const mutate of [
		(i) => {
			i.memberPermissions = new PermissionsBitField();
		},
		(i) => {
			i.values = ["2"];
		},
		() => {
			original.interactiveMessage.body.text = "Changed";
		},
		() => {
			original.interactiveMessage.nativeFlowMessage.buttons.reverse();
		},
		() => {
			state.lastMessages = {};
		},
	]) {
		interaction.beforeClick = mutate;
		await run("message reply", { message });
	}
	await run("message reply", { message });
	assert.equal(sent.length, 0);
});

test("an uncertain copy send is never retried and diagnostics stay private", async (t) => {
	const { run, replies } = setup(t);
	let attempts = 0;
	state.waClient.sendMessage = async () => {
		attempts++;
		throw new Error(code);
	};
	await run("send copy", { text, code, format });
	assert.equal(attempts, 1);
	assert.doesNotMatch(replies[0].content, /SAVE/);
	assert.match(replies[0].content, /check WhatsApp/i);
});

test("group buttons require membership and a group that accepts messages", async (t) => {
	const group = setup(t, "123-4@g.us");
	const meta = { id: "123-4@g.us", participants: [] };
	state.waClient.groupMetadata = async () => meta;
	const send = () =>
		group.run("send buttons", { text: "Test", options: "Yes,No" });
	await send();
	meta.participants.push({ id: "987@s.whatsapp.net", admin: null });
	meta.suspended = true;
	await send();
	meta.suspended = false;
	meta.announce = true;
	await send();
	assert.equal(group.sent.length, 0);
	meta.participants[0].admin = "admin";
	await send();
	assert.equal(group.sent.length, 1);
});
