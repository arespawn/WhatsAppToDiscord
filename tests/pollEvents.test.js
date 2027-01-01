import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
	buildPollVoteMessage,
	decryptMessageAddon,
	makeEventBuffer,
	proto,
} from "baileys";
import {
	ChannelType,
	MessageFlags,
	PermissionsBitField as Permissions,
} from "discord.js";
import {
	pollActions,
	pollInteraction,
	pollsCommands,
} from "../src/discord/commands/polls.js";
import { registerDelivery } from "../src/discord/delivery.js";
import messageStore from "../src/messageStore.js";
import { withPollSecret } from "../src/pollUtils.js";
import state from "../src/state.js";
import utils from "../src/utils.js";
import { registerIncomingMessages } from "../src/whatsapp/inbound.js";

const chat = "444@g.us",
	creator = "12@s.whatsapp.net",
	voter = "22@s.whatsapp.net",
	secret = Buffer.alloc(32, 42);
const key = {
	id: "parent",
	remoteJid: chat,
	participant: creator,
	fromMe: false,
};
const poll = {
	name: "When?",
	options: [{ optionName: "Friday" }, { optionName: "Saturday" }],
	selectableOptionsCount: 0,
	allowAddOption: true,
};
const parent = (version = "V5") => ({
	key,
	message: {
		messageContextInfo: { messageSecret: secret },
		[`pollCreationMessage${version}`]: poll,
	},
	messageTimestamp: 1,
});
function setup(t, message = parent()) {
	const rows = new Map();
	t.mock.method(messageStore, "get", (k) =>
		JSON.parse(rows.get(k.remoteJid + k.id) ?? "null"),
	);
	t.mock.method(messageStore, "set", (m) =>
		rows.set(m.key.remoteJid + m.key.id, JSON.stringify(m)),
	);
	t.mock.method(messageStore, "delete", (key) => {
		rows.delete(key.remoteJid + key.id);
		return [key];
	});
	t.mock.method(messageStore, "isDeleted", () => false);
	if (message) messageStore.set(message);
	const emitted = [],
		handlers = {};
	state.waClient = { user: { id: "99@s.whatsapp.net", lid: "999@lid" } };
	state.dcClient = { emit: (_type, m) => emitted.push(m) };
	state.chats = { [chat]: { channelId: "111" } };
	state.lastMessages = { parent: "123", 123: "parent" };
	state.startTime = 0;
	state.contacts = { [voter]: "Bob" };
	t.mock.method(utils.whatsapp, "getProfilePic", async () => null);
	t.mock.method(utils.whatsapp, "getSenderName", async () => "Alice");
	registerIncomingMessages({
		client: state.waClient,
		onEvent: (name, cb) => {
			handlers[name] = cb;
		},
	});
	return {
		emitted,
		remove: (k) => handlers["messages.delete"]({ keys: [k] }),
		upsert: (m) =>
			handlers["messages.upsert"]({ type: "notify", messages: [m] }),
		update: (update, k = key) =>
			handlers["messages.update"]([{ key: k, update }]),
	};
}
function vote(name, timestamp, participant = voter, participantAlt) {
	return {
		pollUpdates: [
			{
				pollUpdateMessageKey: {
					...key,
					id: `vote${timestamp}`,
					participant,
					participantAlt,
				},
				vote: {
					selectedOptions: name
						? [new Uint8Array(createHash("sha256").update(name).digest())]
						: [],
				},
				senderTimestampMs: timestamp,
			},
		],
	};
}
test("native V5/V6 poll updates survive serialisation, aliases, clears, and late replays", async (t) => {
	const { update, emitted, upsert } = setup(t);
	const payload = buildPollVoteMessage(
		{ key, selectedOptions: ["Friday"] },
		secret,
		{ originalSender: creator, addonSender: voter },
	);
	const raw = {
		key: { ...key, participant: voter, id: "v" },
		message: payload,
	};
	await upsert(raw);
	assert.equal(emitted.length, 0);
	const addon = await decryptMessageAddon(raw, {
		me: state.waClient.user,
		getParent: async () => ({
			messageSecret: withPollSecret(messageStore.get(key).message)
				.messageContextInfo.messageSecret,
		}),
	});
	assert.equal(addon.ok, true);
	const first = vote("Friday", 10);
	first.pollUpdates[0].vote = addon.message;
	await Promise.all([update(first), update(first)]);
	assert.equal(emitted.length, 1);
	assert.match(emitted[0].content, /Friday — 1 vote/);
	await update(vote("Saturday", 12, "234@lid", voter));
	assert.equal(emitted.length, 2);
	assert.match(emitted[1].content, /Friday — 0 votes/);
	assert.match(emitted[1].content, /Saturday — 1 vote/);
	await update(vote("", 14, "234@lid"));
	await update(first);
	assert.equal(emitted.length, 3);
	assert.doesNotMatch(emitted.at(-1).content, /1 vote/);
	messageStore.set(parent("V6"));
	await update(vote("Friday", 20));
	assert.match(emitted.at(-1).content, /Friday — 1 vote/);
});
test("poll actions ignore missing, cross-chat or wrong-direction parents", async (t) => {
	const { update, emitted } = setup(t);
	await update(vote("Friday", 1), { ...key, fromMe: true });
	await update(vote("Friday", 2), { ...key, remoteJid: creator });
	await update(vote("Friday", 3), { ...key, id: "missing" });
	const wrong = vote("Friday", 4);
	wrong.pollUpdates[0].pollUpdateMessageKey.remoteJid = "999@g.us";
	await update(wrong);
	assert.deepEqual(emitted, []);
});
test("native poll additions require an open, verified parent and keep retry options intact", async (t) => {
	const { update, emitted } = setup(t);
	const option = (target = key, name = "Sunday") => ({
		pollAddOption: {
			pollCreationMessageKey: target,
			addOption: { optionName: name, optionDatetime: 321 },
		},
	});
	for (const target of [
		{ ...key, remoteJid: "88@g.us" },
		{ ...key, id: "other" },
		{ ...key, fromMe: true },
		{ ...key, participant: voter },
	])
		await update(option(target));
	await update(option(key, " "));
	await update(option(key, "Friday"));
	assert.equal(emitted.length, 0);
	await Promise.all([update(option()), update(option())]);
	assert.equal(emitted.length, 1);
	assert.match(emitted[0].content, /Sunday/);
	const row = messageStore.get(key);
	assert.equal(row.message.pollCreationMessageV5.options.length, 2);
	assert.equal(
		row.wa2dcEdit.pollCreationMessageV5.options[2].optionDatetime,
		321,
	);
	await update({
		message: {
			editedMessage: {
				message: { pollCreationMessage: { name: "New title" } },
			},
		},
		editTimestampMs: 2000,
	});
	assert.match(emitted.at(-1).content, /New title[\s\S]*Sunday/);
	messageStore.set({
		...parent(),
		message: { pollCreationMessageV5: { ...poll, allowAddOption: false } },
	});
	await update(option(key, "Monday"));
	messageStore.set({
		...parent(),
		message: { messageContextInfo: { messageSecret: secret } },
	});
	await update(option(key, "Monday"));
	assert.equal(emitted.length, 2);
});

test("anonymous image polls count option hashes, retain withdrawals and never name voters", async (t) => {
	const hash = Buffer.alloc(32, 9);
	const imagePoll = {
		...poll,
		hideParticipantName: true,
		pollContentType: "IMAGE",
		options: [{ optionName: "Friday", optionHash: hash.toString("hex") }],
	};
	const { update, emitted } = setup(t, {
		...parent(),
		message: {
			pollCreationMessageV4: { message: { pollCreationMessageV6: imagePoll } },
		},
	});
	const selected = vote("Friday", 10);
	selected.pollUpdates[0].vote.selectedOptions = [hash];
	await update(selected);
	assert.match(emitted[0].content, /Friday — 1 vote/);
	assert.doesNotMatch(emitted[0].content, /Bob|22@|could not be verified/);
	await update(vote("", 11));
	await update(selected);
	assert.equal(emitted.length, 2);
	assert.equal(messageStore.get(key).pollUpdates[0].senderTimestampMs, 11);
});

test("event edits retain the original key, secret and anonymous totals", async (t) => {
	const eventMessage = {
		name: "Dinner",
		startTime: 2100000000,
		endTime: 2100003600,
		location: { degreesLatitude: 52.11, degreesLongitude: 7.22 },
	};
	const event = {
		...parent(),
		message: { eventMessage, messageContextInfo: { messageSecret: secret } },
	};
	const { upsert, emitted, update } = setup(t, null);
	state.lastMessages = {};
	await upsert(event);
	assert.match(emitted[0].content, /52.11/);
	assert.match(emitted[0].content, /2100000000/);
	state.lastMessages = { parent: "123", 123: "parent" };
	const answer = {
		eventResponses: [
			{
				eventResponseMessageKey: { ...key, participant: voter, id: "answer" },
				response: proto.Message.EventResponseMessage.create({ response: 1 }),
				senderTimestampMs: 100,
			},
		],
	};
	await update(answer);
	await update(answer);
	assert.equal(emitted.length, 2);
	assert.match(emitted[1].content, /Going: 1/);
	assert.doesNotMatch(emitted[1].content, /Bob|22@/);
	await update({
		message: {
			editedMessage: {
				message: { eventMessage: { ...eventMessage, isCanceled: true } },
			},
		},
		messageTimestamp: 120,
	});
	assert.equal(emitted.length, 3);
	assert.match(emitted[2].content, /cancelled/i);
	assert.match(emitted[2].content, /Going: 1/);
	assert.ok(messageStore.get(key).message.messageContextInfo.messageSecret);
});
test("stored numeric byte objects and legacy poll keys revive safely for Baileys", () => {
	for (const value of [
		Array.from(secret),
		{ ...secret },
		secret.toString("base64"),
		secret.toJSON(),
	]) {
		const message = withPollSecret({
			pollCreationMessageV6: { ...poll, encKey: value },
		});
		assert.deepEqual(message.messageContextInfo.messageSecret, secret);
	}
});

const discordId = "555555555555555555";
function operator(t, m = parent()) {
	const { emitted } = setup(t, m);
	const replies = [],
		sends = [],
		posts = [];
	state.settings.GuildID = "101";
	state.settings.ActionOperatorRole = "104";
	state.lastMessages = { parent: discordId, [discordId]: "parent" };
	const channel = {
		id: "111",
		messages: { fetch: async () => ({ id: discordId, channelId: "111" }) },
		send: async (payload) => {
			posts.push(payload);
			return { id: discordId };
		},
	};
	const i = {
		channel,
		guildId: "101",
		channelId: "111",
		memberPermissions: new Permissions([
			"ViewChannel",
			"SendMessages",
			"ReadMessageHistory",
		]),
		member: { roles: { cache: new Map([["104", {}]]) } },
		user: { id: "103" },
		deferReply: async (opts) => assert.equal(opts.ephemeral, true),
		editReply: async (payload) => replies.push(payload),
	};
	state.waClient.groupMetadata = async (id) => ({
		id,
		participants: [state.waClient.user],
	});
	state.waClient.sendMessage = async (jid, content, options) => {
		sends.push(content);
		return {
			key: { fromMe: true, id: options.messageId, remoteJid: jid },
			message: content.poll ? parent("V6").message : {},
		};
	};
	const command = (name, options = {}) =>
		(pollActions[name] ?? pollsCommands[name]).execute({
			interaction: i,
			channel,
			getStringOption: (n) => (n === "message" ? discordId : options[n]),
			getIntegerOption: () => 0,
			getBooleanOption: () => false,
			reply: async (payload) => replies.push(payload),
		});
	const click = async (
		customId = replies.at(-1).components[0].components[0].custom_id,
		values = ["0"],
	) => pollInteraction({ ...i, customId, values, message: { id: discordId } });
	return { i, replies, posts, sends, command, click, emitted };
}
test("a private picker validates the original options and serializes simultaneous confirmations", async (t) => {
	const { sends, replies, command, click, emitted } = operator(t);
	await command("poll vote");
	assert.match(replies.at(-1).content, /shared/i);
	assert.equal(replies.at(-1).components[0].components[0].max_values, 2);
	await click(undefined, ["0", "1"]);
	assert.deepEqual(sends[0].pollVote.selectedOptions, ["Friday", "Saturday"]);
	assert.equal(emitted.length, 1);
	await command("poll vote");
	await click();
	assert.match(replies.at(-1).content, /replace/i);
	assert.equal(sends.length, 1);
	const confirmation = replies.at(-1).components[0].components[0].custom_id;
	await command("poll clear");
	assert.match(replies.at(-1).content, /clear/i);
	const clear = replies.at(-1).components[0].components[0].custom_id;
	await Promise.all([click(confirmation), click(confirmation)]);
	await click(clear);
	assert.equal(sends.length, 2);
	assert.match(replies.at(-1).content, /stale|changed/i);
	await command("poll clear");
	await click();
	assert.deepEqual(sends[2].pollVote.selectedOptions, []);
});
test("pickers fail closed on role revocation, tampered indices and invalid options", async (t) => {
	const { i, sends, command, click } = operator(t);
	await command("poll vote");
	await click(undefined, ["42"]);
	await command("poll vote");
	i.member.roles.cache.clear();
	await click();
	assert.deepEqual(sends, []);
});
test("only group polls open to new choices accept additions", async (t) => {
	const { sends, command } = operator(t);
	await command("poll add", { option: "Sunday" });
	assert.equal(sends[0].addPollOption.optionName, "Sunday");
	await command("poll add", { option: "Sunday" });
	const closed = parent();
	closed.message.pollCreationMessageV5 = { ...poll, allowAddOption: false };
	messageStore.set(closed);
	await command("poll add", { option: "Monday" });
	assert.equal(sends.length, 1);
});
test("shared bot poll creation maps one bot post; one-way sends remain private", async (t) => {
	const { command, posts, sends, click } = operator(t);
	await command("poll", { question: "When?", options: "Friday,Saturday" });
	assert.equal(posts.length, 1);
	assert.equal(sends[0].poll.selectableCount, 0);
	assert.deepEqual(posts[0].allowedMentions, { parse: [] });
	assert.equal(state.lastMessages[state.lastMessages[discordId]], discordId);
	await click(posts[0].components[0].components[0].custom_id);
	await click();
	assert.equal(sends.length, 2);
	state.settings.oneWay = "to-whatsapp";
	try {
		await command("poll", { question: "When?", options: "Friday,Saturday" });
		assert.equal(posts.length, 1);
		assert.equal(sends.length, 3);
	} finally {
		state.settings.oneWay = "bidirectional";
	}
});
test("event confirmations name the previous response, respect cancellation and send once", async (t) => {
	const m = parent();
	m.message = {
		eventMessage: { name: "Dinner", startTime: 2100000000 },
		messageContextInfo: { messageSecret: secret },
	};
	m.eventResponses = [
		{
			eventResponseMessageKey: { ...key, id: "r", fromMe: true },
			response: proto.Message.EventResponseMessage.create({ response: 1 }),
			senderTimestampMs: 1,
		},
	];
	const { sends, replies, command, click } = operator(t, m);
	await command("event respond", { response: "maybe" });
	assert.match(replies.at(-1).content, /Going/);
	await click();
	assert.equal(sends[0].eventResponse.response, "maybe");
	await command("event respond", { response: "going" });
	m.message.eventMessage.isCanceled = true;
	messageStore.set(m);
	await click();
	assert.equal(sends.length, 1);
});

test("wrapped copy messages and their quotes suppress mentions, previews, crossposts and replay", async (t) => {
	const { upsert, emitted } = setup(t, null);
	const wrapped = {
		documentWithCaptionMessage: {
			message: {
				interactiveMessage: {
					body: { text: "Hello" },
					nativeFlowMessage: {
						buttons: [
							{
								name: "cta_copy",
								buttonParamsJson: JSON.stringify({
									copy_code: "SAVE",
									display_text: "Copy",
								}),
							},
						],
					},
				},
			},
		},
	};
	const raw = {
		key: { ...key, id: "wire" },
		message: wrapped,
		messageTimestamp: 3,
	};
	await upsert(raw);
	assert.equal(emitted[0].suppressEmbeds, true);
	assert.match(emitted[0].content, /Hello/);
	state.lastMessages.wire = "999";
	await upsert({ ...raw, messageTimestamp: 12 });
	assert.equal(emitted.length, 1);
	const quote = await utils.whatsapp.getQuote(
		{
			key,
			message: {
				extendedTextMessage: {
					contextInfo: { stanzaId: "wire", quotedMessage: wrapped },
				},
			},
		},
		chat,
	);
	assert.equal(quote.suppressEmbeds, true);
	const handlers = {},
		sent = [],
		edits = [];
	const crosspost = t.mock.fn();
	const client = {
		on: (name, cb) => {
			handlers[name] = cb;
		},
	};
	registerDelivery(client, {
		cacheDiscordMessageLocation: () => {},
		cacheQuotedWhatsAppMessageLocation: () => {},
	});
	t.mock.method(utils.discord, "getOrCreateChannel", async () => ({
		channelId: "111",
	}));
	t.mock.method(utils.discord, "safeWebhookSend", async (_, payload) => {
		sent.push(payload);
		return {
			id: "1111",
			channel: { type: ChannelType.GuildAnnouncement },
			crosspost,
		};
	});
	t.mock.method(utils.discord, "getChannel", async () => ({
		messages: { edit: async (id, payload) => edits.push({ id, payload }) },
	}));
	state.settings.Publish = true;
	await handlers.whatsappMessage({
		id: "reply",
		channelJid: chat,
		quote,
		content: "@everyone",
		discordMentionEveryone: true,
	});
	assert.equal(sent[0].flags, MessageFlags.SuppressEmbeds);
	assert.deepEqual(sent[0].allowedMentions, { parse: [] });
	assert.equal(crosspost.mock.callCount(), 0);
	await handlers.whatsappMessage({
		id: "parent",
		channelJid: chat,
		isPoll: true,
		botPoll: true,
		isEdit: true,
		content: "updated",
	});
	assert.equal(edits.length, 1);
	assert.equal(edits[0].id, "123");
	assert.equal(edits[0].payload.content, "updated");
	assert.equal(sent.length, 1);
});

test("restricted quotes require the current chat or a locally confirmed alias", async (t) => {
	setup(t, null);
	const location = {
		locationMessage: { degreesLatitude: 12.75, degreesLongitude: 1 },
	};
	messageStore.set({
		key: { ...key, id: "pin", remoteJid: voter },
		message: location,
	});
	const quote = (remoteJid, source, embedded = false) =>
		utils.whatsapp.getQuote(
			{
				key: { ...key, remoteJid, participantAlt: voter },
				message: {
					extendedTextMessage: {
						contextInfo: {
							stanzaId: "pin",
							remoteJid: source,
							quotedMessage: embedded ? location : undefined,
						},
					},
				},
			},
			remoteJid,
		);
	for (const embedded of [false, true]) {
		assert.doesNotMatch(
			(await quote(chat, voter, embedded))?.content ?? "",
			/12.75/,
		);
		assert.doesNotMatch(
			(await quote("88@lid", voter, embedded))?.content ?? "",
			/12.75/,
		);
	}
	assert.doesNotMatch((await quote(chat))?.content ?? "", /12.75/);
	state.waClient.signalRepository = {
		lidMapping: {
			getPNForLID: async (lid) => (lid === "88@lid" ? voter : null),
		},
	};
	for (const embedded of [false, true])
		assert.match((await quote("88@lid", voter, embedded)).content, /12.75/);
});

test("revoked and edited choices expire while Discord forwarding is disabled", async (t) => {
	const { update, remove, emitted } = setup(t);
	state.settings.oneWay = "to-whatsapp";
	try {
		await remove(key);
		assert.equal(messageStore.get(key), null);
		await update(vote("Friday", 10));
		assert.equal(messageStore.get(key), null);
		messageStore.set(parent());
		await update({
			message: {
				protocolMessage: {
					type: proto.Message.ProtocolMessage.Type.REVOKE,
					key,
				},
			},
		});
		assert.equal(messageStore.get(key), null);
		messageStore.set({
			key,
			message: { buttonsMessage: { contentText: "A" } },
		});
		await update({
			message: { editedMessage: { message: { conversation: "changed" } } },
		});
		assert.equal(messageStore.get(key).wa2dcActionInvalid, true);
		assert.ok(emitted.every((item) => !item.content));
	} finally {
		state.settings.oneWay = "bidirectional";
	}
});

test("the linked account must still be a member of a live group at submit", async (t) => {
	const { command, sends, click } = operator(t);
	await command("poll vote");
	state.waClient.groupMetadata = async (id) => ({ id, participants: [] });
	await click();
	state.waClient.groupMetadata = async (id) => ({
		id,
		suspended: true,
		participants: [state.waClient.user],
	});
	await command("poll add", { option: "Thursday" });
	assert.equal(sends.length, 0);
});

test("an early vote while the webhook is posting is reflected once after mapping", async (t) => {
	const { emitted, upsert, update } = setup(t, null);
	state.lastMessages = {};
	await upsert(parent());
	assert.equal(emitted.length, 1);
	const handlers = {};
	registerDelivery(
		{
			on: (name, cb) => {
				handlers[name] = cb;
			},
		},
		{
			cacheDiscordMessageLocation: () => {},
			cacheQuotedWhatsAppMessageLocation: () => {},
		},
	);
	t.mock.method(utils.discord, "getOrCreateChannel", async () => ({
		channelId: "111",
	}));
	const early = vote("Friday", 10);
	t.mock.method(utils.discord, "safeWebhookSend", async () => {
		await update(early);
		assert.equal(emitted.length, 1);
		return { id: "123" };
	});
	await handlers.whatsappMessage(emitted[0]);
	assert.equal(state.lastMessages.parent, "123");
	await update(early);
	assert.equal(emitted.length, 2);
	assert.equal(emitted[1].isEdit, true);
	assert.match(emitted[1].content, /Friday — 1 vote/);
});

test("Baileys buffered poll additions and edits apply in sequence without replacing the original", async (t) => {
	const { update, upsert } = setup(t, null);
	state.lastMessages = {};
	const ev = makeEventBuffer({ debug() {}, trace() {}, warn() {} });
	t.after(() => ev.destroy());
	const jobs = [];
	ev.on("messages.upsert", (batch) => {
		for (const message of batch.messages) jobs.push(upsert(message));
	});
	ev.on("messages.update", (batch) => {
		for (const change of batch) jobs.push(update(change.update, change.key));
	});
	ev.buffer();
	ev.emit("messages.upsert", { type: "append", messages: [parent()] });
	ev.emit(
		"messages.update",
		["Sunday", "Monday", "Sunday"].map((optionName) => ({
			key,
			update: {
				pollAddOption: {
					pollCreationMessageKey: key,
					addOption: { optionName },
				},
			},
		})),
	);
	ev.emit("messages.update", [
		{
			key,
			update: {
				message: {
					editedMessage: {
						message: { pollCreationMessage: { name: "Next week?" } },
					},
				},
				editTimestampMs: 5001,
			},
		},
	]);
	ev.flush();
	await Promise.all(jobs);
	const row = messageStore.get(key);
	assert.equal(row.message.pollCreationMessageV5.options.length, 2);
	assert.deepEqual(
		row.wa2dcEdit.pollCreationMessageV5.options.map((o) => o.optionName),
		["Friday", "Saturday", "Sunday", "Monday"],
	);
	assert.equal(row.wa2dcEdit.pollCreationMessageV5.name, "Next week?");
	assert.equal(row.editTimestampMs, 5001);
});
