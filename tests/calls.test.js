import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { bridgeAudio, loadVoiceRuntime, mixFrame } from "../src/calls/audio.js";
import { CallBridge } from "../src/calls/bridge.js";
import { callCommands } from "../src/calls/commands.js";
import { builtin } from "../src/calls/greetingFiles.js";
import {
	changeGreeting,
	greeting,
	isVoiceNote,
	readWave,
	wave,
} from "../src/calls/greetings.js";
import { sendMissedReply } from "../src/calls/replies.js";
import { normalizeCalls } from "../src/calls/settings.js";
import { playGreeting, recordMessage } from "../src/calls/voicemail.js";
import sqliteStore from "../src/persistence/sqliteStore.js";
import state from "../src/state.js";
import utils from "../src/utils.js";

const jid = "123@s.whatsapp.net";
function member(id) {
	return {
		id,
		user: { bot: false },
		roles: { cache: new Map() },
		voice: { channelId: null },
	};
}
function setup(t) {
	const previous = {
		settings: state.settings,
		chats: state.chats,
		contacts: state.contacts,
	};
	state.contacts = {};
	state.settings = {
		...state.settings,
		GuildID: "10",
		Calls: normalizeCalls({ enabled: true, users: ["1", "2"] }),
	};
	state.chats = { [jid]: { channelId: "20", threadId: "30" } };
	const manager = Object.assign(new EventEmitter(), {
		ringing: new Map(),
		destroy: async () => {},
	});
	const events = [];
	const guild = {
		id: "10",
		client: { user: { id: "bot" } },
		members: { me: { id: "bot", voice: { channelId: "40" } } },
	};
	const target = {
		guild,
		id: "30",
		permissionsFor: (m) => ({ has: () => !m.blocked }),
		send: async (payload) => {
			events.push(payload);
			return { edit: async (p) => events.push(p) };
		},
	};
	const room = {
		id: "40",
		guild,
		members: new Map(),
		permissionOverwrites: { edit: async () => {} },
	};
	const call = Object.assign(new EventEmitter(), {
		hangup: t.mock.fn(async () => {}),
	});
	const offer = {
		id: "call-1",
		from: "123:2@s.whatsapp.net",
		caller: jid,
		isVideo: true,
		accept: t.mock.fn(async () => call),
		reject: t.mock.fn(async () => {}),
	};
	manager.ringing.set(offer.id, offer);
	manager.place = t.mock.fn(async () => call);
	t.mock.method(utils.discord, "getChannel", async () => target);
	t.mock.method(utils.discord, "getOrCreateChannel", async () => {});
	const voice = {
		VoiceConnectionStatus: { Ready: "ready", Disconnected: "disconnected" },
		joinVoiceChannel: () =>
			Object.assign(new EventEmitter(), {
				state: { status: "ready" },
				destroy() {},
			}),
		entersState: async () => {},
	};
	const voip = {
		createCallManager: () => manager,
		CallStatus: { Active: "active" },
		entersState: async () => {},
	};
	const audio = { sync: t.mock.fn(), close: t.mock.fn() };
	const removeRoom = t.mock.fn(async () => {});
	const bridge = new CallBridge({
		runtime: () => ({ voice, voip }),
		openRoom: async () => room,
		removeRoom,
		connectAudio: () => audio,
	});
	bridge.attach({
		user: { id: "444:1@s.whatsapp.net" },
		sendMessage: t.mock.fn(async () => {}),
	});
	const interaction = (id) => ({
		member: member(id),
		channel: target,
		channelId: target.id,
	});
	const action = (id, name, token = bridge.current?.token) =>
		bridge.action(interaction(id), name, token);
	t.after(async () => {
		await bridge.detach();
		Object.assign(state, previous);
	});
	return {
		bridge,
		manager,
		offer,
		room,
		call,
		action,
		interaction,
		events,
		audio,
		removeRoom,
		target,
	};
}

test("two answerers cannot race, only admitted speakers join, and control transfers in order", async (t) => {
	const {
		bridge,
		manager,
		offer,
		room,
		call,
		action,
		events,
		audio,
		removeRoom,
	} = setup(t);
	await bridge.incoming(offer, manager);
	assert.match(events[0].components[0].components[0].label, /audio/);
	assert.match(await action("3", "answer"), /operators/);
	await Promise.all([action("1", "answer"), action("2", "answer")]);
	assert.equal(offer.accept.mock.callCount(), 0);
	room.members.set("1", member("1"));
	bridge.reconcile();
	await flush();
	assert.equal(offer.accept.mock.callCount(), 1);
	assert.deepEqual(offer.accept.mock.calls[0].arguments, [{ video: false }]);
	assert.equal(bridge.current.phase, "active");
	for (const id of ["3", "2"]) {
		await action(id, "join");
		room.members.set(id, member(id));
		bridge.reconcile();
	}
	assert.deepEqual(audio.sync.mock.calls.at(-1).arguments, [["1", "3", "2"]]);
	room.members.delete("1");
	bridge.reconcile();
	assert.equal(bridge.current.controller, "2");
	room.members.delete("2");
	bridge.reconcile();
	await flush();
	assert.equal(bridge.current, null);
	assert.equal(removeRoom.mock.callCount(), 1);
	assert.equal(call.hangup.mock.callCount(), 1);
	assert.equal(audio.close.mock.callCount(), 1);
});

test("decline confirms globally, expires controls and respects a pickup elsewhere", async (t) => {
	const { bridge, manager, offer, action } = setup(t);
	await bridge.incoming(offer, manager);
	const token = bridge.current.token;
	assert.match((await action("1", "decline")).content, /every WhatsApp/);
	assert.equal(offer.reject.mock.callCount(), 0);
	manager.emit("endedElsewhere", offer.id, "accepted");
	assert.match(await action("1", "confirm", token), /no longer/);
	assert.equal(offer.reject.mock.callCount(), 0);
	const next = { ...offer, id: "new" };
	manager.ringing.set(next.id, next);
	await bridge.incoming(next, manager);
	await action("1", "confirm");
	assert.equal(offer.reject.mock.callCount(), 1);
});

test("dialing waits for Discord voice and stops if an unexpected user enters", async (t) => {
	const { bridge, manager, room, interaction } = setup(t);
	state.settings.Calls.access = "everyone";
	await bridge.dial(interaction("7"));
	assert.equal(manager.place.mock.callCount(), 0);
	room.members.set("7", member("7"));
	bridge.reconcile();
	await flush();
	assert.deepEqual(manager.place.mock.calls[0].arguments, [
		jid,
		{ video: false },
	]);
	room.members.set("9", member("9"));
	bridge.reconcile();
	assert.equal(bridge.current, null);
});

test("one-way and whitelist restrictions prevent calling, and a thread cannot be controlled via its parent", async (t) => {
	const { bridge, manager, offer, interaction } = setup(t);
	state.settings.oneWay = "to-discord";
	await bridge.incoming(offer, manager);
	assert.equal(bridge.current, undefined);
	state.settings.oneWay = "bidirectional";
	state.settings.Whitelist = ["456@lid"];
	await bridge.incoming(offer, manager);
	assert.equal(bridge.current, undefined);
	state.settings.Whitelist = [];
	await bridge.incoming(offer, manager);
	const i = interaction("1");
	i.channelId = "20";
	assert.match(
		await bridge.action(i, "answer", bridge.current.token),
		/no longer/,
	);
	assert.equal(offer.accept.mock.callCount(), 0);
});

test("the VoIP host cannot learn caller aliases or migrate Signal sessions", async (t) => {
	const { bridge } = setup(t);
	const { voip } = bridge.media;
	await bridge.detach();
	const { CallManager } = loadVoiceRuntime().voip;
	const lid = "456@lid";
	const lidMapping = {
		getPNForLID: async () => jid,
		getLIDForPN: async () => lid,
		storeLIDPNMappings: t.mock.fn(),
	};
	const migrateSession = t.mock.fn();
	const socket = {
		ev: new EventEmitter(),
		setCallStanzaHandler() {},
		signalRepository: { lidMapping, migrateSession },
	};
	// Use the pinned manager's engine test hook to exercise the real host offline.
	let host;
	voip.createCallManager = (sock, options) =>
		new CallManager(sock, options, (adapter) => {
			host = adapter;
			return { disconnect() {} };
		});
	bridge.attach(socket);
	await bridge.manager.ready;
	await host.learnIdentity(lid, "999@s.whatsapp.net", false, false);
	assert.equal(lidMapping.storeLIDPNMappings.mock.callCount(), 0);
	assert.equal(migrateSession.mock.callCount(), 0);
	assert.equal(socket.signalRepository.lidMapping, lidMapping);
	assert.equal(socket.signalRepository.migrateSession, migrateSession);
	assert.equal(await host.namespaceAlias(lid), jid);
	assert.equal(await host.resolvePeer(jid), lid);
});

test("caller claims cannot grant access, move a chat or trigger a missed reply", async (t) => {
	const { bridge, manager, offer, events } = setup(t);
	const lid = "456@lid";
	state.chats[lid] = { channelId: "other" };
	state.contacts[lid] = "Existing contact";
	state.settings.Whitelist = [jid];
	state.settings.Calls.reply = "text";
	const chats = structuredClone(state.chats);
	const contacts = structuredClone(state.contacts);
	const migrate = t.mock.method(utils.whatsapp, "migrateLegacyJid");
	for (const from of [
		"456:1@lid",
		"789@s.whatsapp.net",
		"12a3@lid",
		"123@s.whatsapp.net@lid",
		"123@g.us",
		undefined,
	]) {
		const incoming = bridge.incoming(
			{ ...offer, from, caller: lid, callerPn: jid },
			manager,
		);
		manager.emit("missed", offer.id, "remote");
		await incoming;
	}
	assert.equal(migrate.mock.callCount(), 0);
	assert.deepEqual(state.chats, chats);
	assert.deepEqual(state.contacts, contacts);
	assert.deepEqual(state.settings.Whitelist, [jid]);
	assert.equal(utils.discord.getOrCreateChannel.mock.callCount(), 0);
	assert.equal(events.length, 0);
	assert.equal(bridge.socket.sendMessage.mock.callCount(), 0);
});

test("an invalid sender cannot ring even with an unrestricted whitelist", async (t) => {
	const { bridge, manager, offer } = setup(t);
	state.settings.Whitelist = [];
	for (const from of [
		undefined,
		"",
		"@lid",
		"12a3@s.whatsapp.net",
		"123@g.us",
		"123:bad@lid",
		"123@lid@lid",
	]) {
		await bridge.incoming({ ...offer, from }, manager);
	}
	assert.equal(utils.discord.getOrCreateChannel.mock.callCount(), 0);
});

test("a known sender uses its linked chat and reply target despite conflicting caller details", async (t) => {
	await db(t);
	const { bridge, manager, offer } = setup(t);
	const lid = "456@lid";
	state.settings.Whitelist = [jid];
	state.settings.Calls.reply = "text";
	const getPNForLID = t.mock.fn(async () => "123:0@s.whatsapp.net");
	bridge.socket.signalRepository = { lidMapping: { getPNForLID } };
	await bridge.incoming(
		{
			...offer,
			from: "456:3@lid",
			caller: "999@lid",
			callerPn: "321@s.whatsapp.net",
		},
		manager,
	);
	assert.deepEqual(getPNForLID.mock.calls[0].arguments, [lid]);
	assert.equal(bridge.current.jid, jid);
	assert.equal(bridge.current.alt, lid);
	assert.equal(bridge.current.target.id, "30");
	manager.emit("missed", offer.id, "remote");
	const sent = bridge.socket.sendMessage.mock;
	assert.equal(sent.callCount(), 1);
	assert.equal(sent.calls[0].arguments[0], jid);
	state.sentMessages.delete(sent.calls[0].arguments[2].messageId);
});

test("incoming calls use local phone lookups and preserve a linked LID chat", async (t) => {
	const { bridge, manager, offer } = setup(t);
	const lid = "456@lid";
	state.chats = { [lid]: { channelId: "30" } };
	state.settings.Whitelist = [lid];
	const getLIDForPN = t.mock.fn(async () => "456:1@lid");
	bridge.socket.signalRepository = { lidMapping: { getLIDForPN } };
	await bridge.incoming(offer, manager);
	assert.deepEqual(getLIDForPN.mock.calls[0].arguments, [
		jid,
		{ useUSync: false },
	]);
	assert.equal(bridge.current.jid, lid);
	assert.equal(bridge.current.alt, jid);
	assert.deepEqual(Object.keys(state.chats), [lid]);
	assert.deepEqual(state.settings.Whitelist, [lid]);
	state.settings.Whitelist = ["999@lid"];
	assert.equal(bridge.valid(bridge.current), false);
});

test("a directly allowed LID still rings if its number is unavailable", async (t) => {
	const { bridge, manager, offer } = setup(t);
	const lid = "456@lid";
	state.chats = { [lid]: { channelId: "30" } };
	state.settings.Whitelist = [lid];
	bridge.socket.signalRepository = {
		lidMapping: {
			getPNForLID: async () => {
				throw new Error("lookup failed");
			},
		},
	};
	await bridge.incoming(
		{ ...offer, from: "456:1@lid", caller: lid, callerPn: jid },
		manager,
	);
	assert.equal(bridge.current.jid, lid);
	assert.equal(bridge.current.alt, null);
	assert.deepEqual(state.settings.Whitelist, [lid]);
});

test("config defaults are closed and changes require a control-channel administrator", async () => {
	const c = normalizeCalls({
		enabled: "true",
		access: "public",
		users: ["12", "12", "unknown"],
	});
	assert.equal(c.enabled, false);
	assert.equal(c.access, "operators");
	assert.deepEqual(c.users, ["12"]);
	let response;
	await callCommands.calls.execute({
		isControlChannel: false,
		reply: (s) => {
			response = s;
		},
	});
	assert.match(response, /administrators/);
});

test("live relay loads, mixes signed PCM without wraparound and round-trips an Opus packet", () => {
	const { Opus, voice, voip } = loadVoiceRuntime();
	assert.equal(typeof voip.createCallManager, "function");
	assert.equal(typeof voice.joinVoiceChannel, "function");
	const frame = Buffer.alloc(640);
	frame.writeInt16LE(21000, 0);
	frame.writeInt16LE(-24000, 2);
	const mixed = mixFrame([frame, frame]);
	assert.equal(mixed.readInt16LE(0), 32767);
	assert.equal(mixed.readInt16LE(2), -32768);
	const codec = new Opus(16000, 1, Opus.Application.VOIP);
	try {
		assert.equal(codec.decode(codec.encode(mixed, 320)).length, 640);
	} finally {
		codec.delete();
	}
});

async function db(t) {
	const previous = sqliteStore.getStorageDir();
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wa2dc-calls-"));
	sqliteStore.setStorageDir(dir);
	await sqliteStore.init();
	t.after(async () => {
		sqliteStore.close();
		sqliteStore.setStorageDir(previous);
		await fs.rm(dir, { recursive: true, force: true });
	});
}
test("missed and declined replies honor early hangups, sender tracking and the SQLite cooldown", async (t) => {
	await db(t);
	const { bridge, manager, offer, action } = setup(t);
	const c = state.settings.Calls;
	c.reply = "text";
	c.text = "Send a voice note or a text.";
	const incoming = bridge.incoming(offer, manager);
	manager.emit("missed", offer.id, "remote");
	await incoming;
	const sent = bridge.socket.sendMessage.mock;
	assert.equal(sent.callCount(), 1);
	const [to, body, options] = sent.calls[0].arguments;
	assert.equal(to, jid);
	assert.deepEqual(body, { text: c.text });
	assert.ok(state.sentMessages.delete(options.messageId));
	sqliteStore.close();
	await sqliteStore.init();
	await bridge.incoming(offer, manager);
	await action("1", "confirm");
	assert.equal(sent.callCount(), 1);
	assert.equal(offer.reject.mock.callCount(), 1);
	sqliteStore.setAppState("callReplies", "{}");
	await bridge.incoming(offer, manager);
	await action("1", "confirm");
	manager.emit("missed", offer.id, "remote");
	assert.equal(sent.callCount(), 2);
	state.sentMessages.delete(sent.calls[1].arguments[2].messageId);
});

test("reply-only mode excludes pickups elsewhere, offline events, disabled routes and groups", async (t) => {
	await db(t);
	const { bridge, manager, offer } = setup(t);
	Object.assign(state.settings.Calls, { enabled: false, reply: "text" });
	await bridge.refresh();
	await bridge.incoming({ ...offer, isGroup: true }, manager);
	assert.ok(!bridge.current);
	await bridge.incoming({ ...offer, isVoiceChat: true }, manager);
	assert.ok(!bridge.current);
	for (const [event, status] of [
		["missed", "offline"],
		["endedElsewhere", "accepted"],
	]) {
		await bridge.incoming(offer, manager);
		manager.emit(event, offer.id, status);
		assert.equal(bridge.current, null);
	}
	await bridge.incoming(offer, manager);
	state.settings.oneWay = "to-discord";
	manager.emit("missed", offer.id, "remote");
	assert.equal(bridge.socket.sendMessage.mock.callCount(), 0);
	state.settings.oneWay = "bidirectional";
	await bridge.incoming(offer, manager);
	manager.emit("endedElsewhere", offer.id, "rejected");
	assert.equal(bridge.socket.sendMessage.mock.callCount(), 1);
	state.sentMessages.delete(
		bridge.socket.sendMessage.mock.calls[0].arguments[2].messageId,
	);
});

test("automatic pickup waits for the tone and delivers a partial caller message on hangup", async (t) => {
	const { bridge, manager, offer, call, events, action } = setup(t);
	Object.assign(state.settings.Calls, {
		enabled: false,
		receptionist: true,
		ringSeconds: 5,
	});
	const stream = new PassThrough();
	call.receiver = { subscribe: t.mock.fn(() => stream) };
	const ready = Promise.withResolvers();
	bridge.greet = () => ready.promise;
	await bridge.incoming(offer, manager);
	const s = bridge.current;
	assert.equal(s.deadline - s.received, 5000);
	assert.match(await action("3", "mail"), /operators/);
	const recording = bridge.expire(s);
	await flush();
	assert.equal(offer.accept.mock.callCount(), 1);
	assert.equal(call.receiver.subscribe.mock.callCount(), 0);
	assert.match(await action("1", "answer"), /no longer/);
	ready.resolve();
	await flush();
	assert.equal(call.receiver.subscribe.mock.callCount(), 1);
	for (let i = 0; i < 12; i++) stream.write(Buffer.alloc(640, 12));
	call.emit("ended");
	await recording;
	const files = events.flatMap((event) => event.files ?? []);
	assert.equal(files.length, 1);
	assert.equal(files[0].attachment.readUInt32LE(40), 12 * 640);
	assert.equal(bridge.current, null);
	assert.equal(bridge.socket.sendMessage.mock.callCount(), 0);
});

test("turning the receptionist off cancels pickup and loss of attachment permission fails closed", async (t) => {
	const { bridge, manager, offer, target } = setup(t);
	state.settings.Calls.receptionist = true;
	await bridge.incoming(offer, manager);
	const s = bridge.current;
	state.settings.Calls.receptionist = false;
	await bridge.refresh();
	await bridge.expire(s);
	assert.equal(offer.accept.mock.callCount(), 0);
	state.settings.Calls.receptionist = true;
	await bridge.incoming(offer, manager);
	target.guild.members.me.blocked = true;
	await bridge.expire(bridge.current);
	assert.equal(offer.accept.mock.callCount(), 0);
});

test("voicemail drops silence, stops at the upload limit, and trims excess quiet", async () => {
	const capture = async (n, level, limit = 200000) => {
		const audio = new PassThrough();
		const result = recordMessage(
			audio,
			10,
			limit,
			new AbortController().signal,
		);
		for (let i = 0; i < n && !audio.destroyed; i++)
			audio.write(Buffer.alloc(640, level));
		if (!audio.destroyed) audio.end(Buffer.alloc(32000));
		return result;
	};
	assert.equal(await capture(50, 0), null);
	assert.equal(await capture(1, 12), null);
	assert.equal((await capture(70, 12, 32044)).length, 32044);
	assert.equal((await capture(10, 12)).length, 44 + 6400 + 16000);
});

test("real player sends a mono greeting followed by a tone and rejects incomplete playout", async () => {
	const { voip } = loadVoiceRuntime();
	const frames = [];
	const sink = { ready: () => true, writeFrame: (frame) => frames.push(frame) };
	const call = {
		subscribe(player) {
			player.subscribe(sink);
			return { unsubscribe: () => player.unsubscribe(sink) };
		},
	};
	const source = wave(Buffer.alloc(16000));
	await playGreeting(voip, call, new AbortController().signal, source);
	assert.ok(frames.length >= 16);
	assert.ok(
		frames.slice(-5).some((frame) => frame.some((sample) => sample !== 0)),
	);
	sink.ready = () => false;
	await assert.rejects(
		playGreeting(voip, call, new AbortController().signal, source),
		/interrupted/,
	);
});

test("bundled prompts, preview, custom audio and PTT replies use the expected formats", async (t) => {
	await db(t);
	const { bridge } = setup(t);
	assert.ok(readWave(builtin("live")));
	assert.ok(isVoiceNote(builtin("reply")));
	assert.equal(readWave(builtin("reply")), null);
	assert.equal(isVoiceNote(builtin("live")), false);
	assert.equal(isVoiceNote(builtin("reply").subarray(0, 55)), false);
	const wav = wave(Buffer.alloc(32000, 2));
	t.mock.method(globalThis, "fetch", async () => new Response(wav));
	await changeGreeting(
		"live",
		{ url: "https://cdn.discordapp.com/attachments/1/2/a.wav" },
		false,
	);
	assert.deepEqual(greeting("live"), wav);
	await changeGreeting("live", null, true);
	assert.deepEqual(greeting("live"), builtin("live"));
	await sendMissedReply(
		bridge.socket,
		{ jid, alt: "123@lid" },
		{ reply: "voice", cooldownMinutes: 60 },
	);
	await sendMissedReply(
		bridge.socket,
		{ jid: "123@lid" },
		{ reply: "text", cooldownMinutes: 60 },
	);
	const sent = bridge.socket.sendMessage.mock;
	assert.equal(sent.callCount(), 1);
	const [, note, options] = sent.calls[0].arguments;
	assert.equal(note.ptt, true);
	assert.ok(isVoiceNote(note.audio));
	state.sentMessages.delete(options.messageId);
});

test("a second caller gets a missed reply without interrupting an existing session", async (t) => {
	await db(t);
	const { bridge, manager, offer } = setup(t);
	state.settings.Calls.reply = "text";
	await bridge.incoming(offer, manager);
	const second = {
		...offer,
		id: "other",
		from: "321:2@s.whatsapp.net",
		caller: "321@s.whatsapp.net",
	};
	state.chats[second.caller] = { channelId: "30" };
	manager.ringing.set(second.id, second);
	await bridge.incoming(second, manager);
	manager.emit("missed", second.id, "remote");
	assert.equal(bridge.current.offer.id, offer.id);
	const sent = bridge.socket.sendMessage.mock;
	assert.equal(sent.callCount(), 1);
	assert.equal(sent.calls[0].arguments[0], second.caller);
	state.sentMessages.delete(sent.calls[0].arguments[2].messageId);
});

test("answered call without active media reports the relay failure and releases the room", async (t) => {
	const { bridge, room, interaction, events, call, removeRoom, audio } =
		setup(t);
	const logs = [];
	const previous = state.logger;
	t.after(() => {
		state.logger = previous;
	});
	state.logger = { info: (entry) => logs.push(entry) };
	call.state = { status: "connecting" };
	call.stats = () => ({ rtpReceived: 0, privateId: "private-value" });
	bridge.media.voip.entersState = (_, __, signal) =>
		new Promise((_, reject) =>
			signal.addEventListener("abort", () => reject(signal.reason)),
		);
	room.members.set("1", member("1"));
	await bridge.dial(interaction("1"));
	await flush();
	call.emit("debug", {
		type: "relayAllocateTimedOut",
		endpoint: "private-value",
	});
	call.emit(
		"ended",
		{},
		{ endReason: { by: "media", detail: "private-value" } },
	);
	await flush();
	assert.equal(bridge.current, null);
	assert.equal(removeRoom.mock.callCount(), 1);
	assert.equal(audio.sync.mock.callCount(), 0);
	assert.match(events.at(-1).content, /relay allocation timed out/);
	assert.ok(logs.some((l) => l.event === "connecting" && !l.audioStarted));
	assert.doesNotMatch(JSON.stringify(logs), /private-value/);
});

test("an active call keeps the actual end reason on its card", async (t) => {
	const { bridge, room, interaction, events, call } = setup(t);
	room.members.set("1", member("1"));
	await bridge.dial(interaction("1"));
	await flush();
	assert.match(events.at(-1).content, /Connected/);
	call.emit("ended", {}, { endReason: { by: "connection" } });
	await flush();
	assert.match(events.at(-1).content, /WhatsApp disconnected/);
});

test("live players relay speech in both directions and recover after an idle or damaged packet", async (t) => {
	const media = loadVoiceRuntime();
	const { Opus } = media;
	const dcIn = new PassThrough({ objectMode: true });
	const waIn = new PassThrough();
	const dcCodec = new Opus(48000, 2, Opus.Application.VOIP);
	const dcDecode = new Opus(48000, 2, Opus.Application.VOIP);
	const heard = { dc: false, wa: false };
	const connection = {
		state: { status: "ready" },
		receiver: { subscribe: () => dcIn },
		subscribe(player) {
			return player.subscribe(this);
		},
		onSubscriptionRemoved() {},
		setSpeaking() {},
		dispatchAudio() {},
		prepareAudioPacket(packet) {
			const pcm = dcDecode.decode(packet);
			if (pcm.some((_, i) => i % 2 === 0 && Math.abs(pcm.readInt16LE(i)) > 500))
				heard.dc = true;
		},
	};
	let ready = false;
	const sink = {
		ready: () => ready,
		writeFrame(frame) {
			if (frame.some((sample) => Math.abs(sample) > 500)) heard.wa = true;
		},
	};
	const call = {
		receiver: { subscribe: () => waIn },
		subscribe(player) {
			player.subscribe(sink);
			return { unsubscribe: () => player.unsubscribe(sink) };
		},
	};
	let failed = false;
	const audio = bridgeAudio(media, connection, call, () => {
		failed = true;
	});
	t.after(() => {
		audio.close();
		dcCodec.delete();
		dcDecode.delete();
	});
	audio.sync(["caller"]);
	const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	await delay(160);
	assert.equal(audio.stats().toWhatsapp, 0);
	assert.equal(audio.stats().toDiscord, 0);
	assert.ok(audio.stats().whatsappPadding > 0);
	ready = true;
	const stereo = Buffer.alloc(3840);
	const mono = Buffer.alloc(640);
	for (let i = 0; i < 960; i++) {
		const sample = Math.round(10000 * Math.sin((i * Math.PI) / 48));
		stereo.writeInt16LE(sample, 4 * i);
		stereo.writeInt16LE(sample, 4 * i + 2);
		if (i % 3 === 0) mono.writeInt16LE(sample, (i / 3) * 2);
	}
	dcIn.write(Buffer.alloc(2, 255));
	for (let i = 0; i < 9; i++) dcIn.write(dcCodec.encode(stereo, 960));
	for (let i = 0; i < 60 && !heard.wa; i++) await delay(25);
	assert.ok(heard.wa);
	assert.equal(audio.stats().toDiscord, 0);
	for (let i = 0; i < 9; i++) waIn.write(mono);
	for (let i = 0; i < 60 && !heard.dc; i++) await delay(25);
	assert.ok(heard.dc);
	assert.ok(audio.stats().toWhatsapp > 0 && audio.stats().toDiscord > 0);
	assert.ok(audio.stats().decodeErrors > 0);
	assert.equal(failed, false);
});
async function pendingOutgoing(t, dial) {
	const context = setup(t);
	const { bridge, call, room, interaction, manager } = context;
	const logs = [];
	const previous = state.logger;
	t.after(() => {
		state.logger = previous;
	});
	state.logger = { info: (entry) => logs.push(entry) };
	const { voip } = bridge.media;
	await bridge.detach();
	let open;
	voip.createNodeDatachannelDialer =
		({ timeoutMs }) =>
		(endpoint, events) =>
			dial(timeoutMs, endpoint, events);
	voip.createCallManager = (_, options) => {
		open = options.dialRelay;
		return manager;
	};
	voip.entersState = loadVoiceRuntime().voip.entersState;
	call.state = { status: "connecting" };
	bridge.attach({});
	room.members.set("1", member("1"));
	await bridge.dial(interaction("1"));
	await flush();
	return { ...context, open, logs };
}

test("retry uses a fresh channel for the same offer and isolates failed channel events", async (t) => {
	const attempts = [];
	const channel = {};
	const endpoint = { icePwd: "private-value" };
	const { open, call, manager, bridge, logs } = await pendingOutgoing(
		t,
		async (timeout, peer, events) => {
			attempts.push({ timeout, peer, events });
			if (attempts.length === 1) {
				events.onClose("private-value");
				throw new Error("Timed out opening the relay channel");
			}
			return channel;
		},
	);
	const onClose = t.mock.fn();
	const onPacket = t.mock.fn();
	assert.equal(await open(endpoint, { onClose, onPacket }), channel);
	assert.deepEqual(
		attempts.map((a) => a.timeout),
		[10000, 8000],
	);
	assert.ok(attempts.every((a) => a.peer === endpoint));
	assert.equal(manager.place.mock.callCount(), 1);
	assert.equal(call.hangup.mock.callCount(), 0);
	attempts[0].events.onPacket("late");
	attempts[1].events.onPacket("current");
	assert.equal(onClose.mock.callCount(), 0);
	assert.deepEqual(
		onPacket.mock.calls.map((c) => c.arguments),
		[["current"]],
	);
	call.emit("active");
	await flush();
	assert.equal(bridge.current.phase, "active");
	attempts[1].events.onClose();
	assert.equal(onClose.mock.callCount(), 1);
	assert.ok(
		logs.some((l) => l.event === "relayOpened" && l.relayAttempt === 2),
	);
	assert.doesNotMatch(JSON.stringify(logs), /private-value/);
});

test("exhausted relay attempts request hangup before the engine discards the outgoing handle", async (t) => {
	const { open, call, bridge, manager, removeRoom, events, audio, logs } =
		await pendingOutgoing(t, async (_, __, callbacks) => {
			callbacks.onClose();
			throw new Error("Timed out opening the relay channel private-value");
		});
	const order = [];
	call.hangup.mock.mockImplementation(async () => {
		await flush();
		order.push("hangup");
		call.emit("ended", {}, { endReason: { by: "local" } });
	});
	await assert.rejects(
		open({}, { onClose: assert.fail }).catch((error) => {
			order.push("rejected");
			throw error;
		}),
		/Timed out/,
	);
	assert.deepEqual(order, ["hangup", "rejected"]);
	assert.equal(manager.place.mock.callCount(), 1);
	assert.equal(call.hangup.mock.callCount(), 1);
	assert.equal(bridge.current, null);
	assert.equal(removeRoom.mock.callCount(), 1);
	assert.equal(audio.sync.mock.callCount(), 0);
	assert.match(events.at(-1).content, /relay connection timed out/);
	assert.doesNotMatch(JSON.stringify(logs), /private-value/);
});

test("a stale relay failure cannot retry or hang up a subsequent call", async (t) => {
	let reject;
	const dial = t.mock.fn(
		() =>
			new Promise((_, fail) => {
				reject = fail;
			}),
	);
	const { open, bridge, call } = await pendingOutgoing(t, dial);
	const result = open({}, {});
	await bridge.finish(bridge.current, "Cancelled");
	const replacement = { phase: "connecting", call };
	bridge.current = replacement;
	reject(new Error("Timed out opening the relay channel"));
	await assert.rejects(result, /Timed out/);
	assert.equal(dial.mock.callCount(), 1);
	assert.equal(bridge.current, replacement);
	assert.equal(call.hangup.mock.callCount(), 1);
	bridge.current = null;
});

test("the engine's own setup deadline is classified without exposing raw reasons", async (t) => {
	const { call, logs, events } = await pendingOutgoing(t, assert.fail);
	call.emit("debug", {
		type: "mediaSetupFailed",
		reason:
			"relay connect failed: the relay transport did not connect within 20s private-value",
	});
	call.emit("ended", {}, { endReason: { by: "media" } });
	await flush();
	assert.match(events.at(-1).content, /relay connection timed out/);
	assert.doesNotMatch(JSON.stringify(logs), /private-value/);
});

test("late successful relay is closed when the socket or session has changed", async (t) => {
	const pending = Promise.withResolvers();
	const { open, bridge, call } = await pendingOutgoing(
		t,
		() => pending.promise,
	);
	const first = open({}, { onClose: assert.fail, onPacket: assert.fail });
	await bridge.finish(bridge.current, "Cancelled");
	const close = t.mock.fn();
	bridge.attach({});
	pending.resolve({ close });
	await assert.rejects(first, /closed|expired/);
	assert.equal(close.mock.callCount(), 1);
	assert.equal(call.hangup.mock.callCount(), 1);
	await assert.rejects(open({}, {}), /expired/);
});

test("Discord cleanup cannot hold relay failure open past WhatsApp hangup", async (t) => {
	const blocked = Promise.withResolvers();
	const { open, removeRoom, call, bridge } = await pendingOutgoing(
		t,
		async () => {
			throw new Error("Relay peer connection failed");
		},
	);
	removeRoom.mock.mockImplementation(() => blocked.promise);
	try {
		const result = assert.rejects(open({}, {}), /failed/).then(() => true);
		assert.equal(await Promise.race([result, flush(false)]), true);
		assert.equal(bridge.current, null);
		assert.equal(call.hangup.mock.callCount(), 1);
	} finally {
		blocked.resolve();
	}
});

for (const incoming of [true, false]) {
	test(`stalled ${incoming ? "accept" : "place"} releases the room and hangs up a late call once`, async (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const {
			bridge,
			offer,
			manager,
			room,
			interaction,
			action,
			call,
			removeRoom,
			audio,
			events,
		} = setup(t);
		const handle = Promise.withResolvers();
		const operation = incoming ? offer.accept : manager.place;
		operation.mock.mockImplementation(() => handle.promise);
		room.members.set("1", member("1"));
		if (incoming) {
			await bridge.incoming(offer, manager);
			await action("1", "answer");
		} else await bridge.dial(interaction("1"));
		await flush();
		assert.equal(operation.mock.callCount(), 1);
		assert.equal(bridge.current.phase, "connecting");
		t.mock.timers.tick(incoming ? 30000 : 45000);
		await flush();
		assert.equal(bridge.current, null);
		assert.match(events.at(-1).content, /setup timed out/);
		assert.equal(removeRoom.mock.callCount(), 1);
		assert.equal(call.hangup.mock.callCount(), 0);
		const next = Object.assign(new EventEmitter(), {
			hangup: t.mock.fn(async () => {}),
		});
		manager.place.mock.mockImplementation(async () => next);
		await bridge.dial(interaction("1"));
		await flush();
		assert.equal(bridge.current.call, next);
		handle.resolve(call);
		await flush();
		assert.equal(call.hangup.mock.callCount(), 1);
		assert.equal(next.hangup.mock.callCount(), 0);
		assert.equal(audio.sync.mock.callCount(), 1);
		assert.equal(bridge.current.phase, "active");
	});
}

test("a relay failure during accept keeps its cause and never reaccepts a consumed offer", async (t) => {
	const { bridge, offer, manager, room, action, events, removeRoom } = setup(t);
	const { voip } = bridge.media;
	await bridge.detach();
	let open;
	const fail = t.mock.fn(async () => {
		throw new Error("Timed out opening the relay channel private-value");
	});
	voip.createNodeDatachannelDialer = () => fail;
	voip.createCallManager = (_, options) => {
		open = options.dialRelay;
		return manager;
	};
	bridge.attach({});
	offer.accept.mock.mockImplementation(() =>
		open({}, { onClose: assert.fail }),
	);
	room.members.set("1", member("1"));
	await bridge.incoming(offer, manager);
	await action("1", "answer");
	await flush();
	assert.equal(offer.accept.mock.callCount(), 1);
	assert.equal(fail.mock.callCount(), 2);
	assert.equal(removeRoom.mock.callCount(), 1);
	assert.equal(bridge.current, null);
	assert.match(events.at(-1).content, /relay connection timed out/);
	assert.doesNotMatch(events.at(-1).content, /private-value/);
});

async function voicemailSetup(t) {
	await db(t);
	const ctx = setup(t);
	const { bridge, manager, offer } = ctx;
	const logs = [];
	const previous = state.logger;
	t.after(() => {
		state.logger = previous;
	});
	state.logger = { info: (entry) => logs.push(entry) };
	Object.assign(state.settings.Calls, {
		enabled: false,
		receptionist: true,
		reply: "text",
	});
	const sent = bridge.socket.sendMessage.mock;
	t.after(() => {
		for (const entry of sent.calls)
			state.sentMessages.delete(entry.arguments[2].messageId);
	});
	await bridge.incoming(offer, manager);
	return { ...ctx, logs, sent, run: () => bridge.expire(bridge.current) };
}

for (const recover of [true, false]) {
	test(`voicemail retries the relay without reaccepting and ${recover ? "records after recovery" : "requests one voice note after timeout"}`, async (t) => {
		const { bridge, manager, offer, call, sent, events, logs, run } =
			await voicemailSetup(t);
		const attempts = [];
		const { voip } = bridge.media;
		const socket = bridge.socket;
		await bridge.detach();
		let open;
		voip.createCallManager = (_, options) => {
			open = options.dialRelay;
			return manager;
		};
		voip.createNodeDatachannelDialer =
			({ timeoutMs }) =>
			async (_, events) => {
				attempts.push(timeoutMs);
				if (recover && attempts.length === 2) return {};
				events.onClose("private-value");
				throw new Error("Timed out opening the relay channel private-value");
			};
		bridge.attach(socket);
		await bridge.incoming(offer, manager);
		offer.accept.mock.mockImplementation(async () => {
			await open({}, { onClose: assert.fail });
			return call;
		});
		bridge.greet = t.mock.fn(async () => {});
		call.receiver = {
			subscribe: () => {
				const stream = new PassThrough();
				for (let i = 0; i < 10; i++) stream.write(Buffer.alloc(640, 12));
				stream.end();
				return stream;
			},
		};
		await run();
		assert.deepEqual(attempts, [10000, 8000]);
		assert.equal(offer.accept.mock.callCount(), 1);
		assert.equal(bridge.current, null);
		assert.doesNotMatch(JSON.stringify([events, logs]), /private-value/);
		assert.equal(bridge.greet.mock.callCount(), Number(recover));
		if (recover) {
			assert.match(events.at(-1).content, /Voicemail received/);
			assert.equal(sent.callCount(), 0);
		} else {
			assert.match(events.at(-1).content, /relay connection timed out/i);
			assert.ok(
				logs.some(
					(l) =>
						l.event === "voicemailFailed" &&
						/relay connection timed out/i.test(l.failure) &&
						l.relayAttempt === 2,
				),
			);
			assert.equal(sent.callCount(), 1);
			const [to, body, options] = sent.calls[0].arguments;
			assert.equal(to, jid);
			assert.match(body.text, /φωνητικό μήνυμα/);
			assert.match(body.text, /voice note/);
			assert.ok(logs.some((l) => l.event === "voicemailFallbackSent"));
			assert.ok(state.sentMessages.has(options.messageId));
			await bridge.incoming(offer, manager);
			await run();
			assert.equal(sent.callCount(), 1);
		}
	});
}

test("voicemail distinguishes greeting and recording errors and respects disabled replies", async (t) => {
	const { bridge, offer, manager, call, events, logs, sent, run } =
		await voicemailSetup(t);
	state.settings.Calls.reply = "off";
	bridge.greet = async () => {
		throw new Error("private-value");
	};
	await run();
	assert.match(events.at(-1).content, /greeting/i);
	assert.equal(sent.callCount(), 0);
	await bridge.incoming(offer, manager);
	state.settings.Calls.reply = "text";
	bridge.greet = async () => {};
	call.receiver = {
		subscribe: () => {
			throw new Error("private-value");
		},
	};
	await run();
	assert.match(events.at(-1).content, /recording/i);
	assert.equal(sent.callCount(), 1);
	assert.doesNotMatch(JSON.stringify([events, logs]), /private-value/);
});

test("voicemail never sends a failure reply for a pickup elsewhere or changed routing", async (t) => {
	const { bridge, manager, offer, sent, run } = await voicemailSetup(t);
	offer.accept.mock.mockImplementation(async () => {
		manager.emit("endedElsewhere", offer.id, "accepted");
		throw new Error("not ringing");
	});
	await run();
	assert.equal(sent.callCount(), 0);
	await bridge.incoming(offer, manager);
	offer.accept.mock.mockImplementation(async () => {
		state.settings.oneWay = "toDiscord";
		throw new Error("private-value");
	});
	await run();
	assert.equal(sent.callCount(), 0);
	assert.equal(bridge.current, null);
});

test("failed Discord uploads request a voice note once after both attempts", async (t) => {
	const { bridge, target, call, events, sent, run } = await voicemailSetup(t);
	bridge.greet = async () => {};
	const stream = new PassThrough();
	call.receiver = { subscribe: () => stream };
	target.send = t.mock.fn(async () => {
		throw new Error("private-value");
	});
	const pending = run();
	await flush();
	for (let i = 0; i < 10; i++) stream.write(Buffer.alloc(640, 12));
	call.emit("ended");
	await pending;
	assert.equal(target.send.mock.callCount(), 2);
	assert.match(events.at(-1).content, /upload voicemail/);
	assert.equal(sent.callCount(), 1);
});

test("attachment failures wait for a missed call and suppress replies on pickup elsewhere", async (t) => {
	const { bridge, manager, offer, target, sent, run } = await voicemailSetup(t);
	target.guild.members.me.blocked = true;
	await run();
	assert.equal(sent.callCount(), 0);
	manager.emit("endedElsewhere", offer.id, "accepted");
	assert.equal(sent.callCount(), 0);
	await bridge.incoming(offer, manager);
	await run();
	manager.emit("missed", offer.id, "remote");
	assert.match(sent.calls[0].arguments[1].text, /voice note/);
});

test("voicemail accepts only once and disposes a late handle after timeout", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { offer, call, bridge, events, sent, run } = await voicemailSetup(t);

	const handle = Promise.withResolvers();
	offer.accept.mock.mockImplementation(() => handle.promise);
	const pending = run();
	await flush();
	t.mock.timers.tick(30000);
	await flush();
	assert.equal(bridge.current, null);
	assert.match(events.at(-1).content, /setup timed out/);
	handle.resolve(call);
	await pending;
	assert.equal(call.hangup.mock.callCount(), 1);
	assert.equal(sent.callCount(), 1);
});

test("normal hangup and silence never trigger a voicemail failure reply", async (t) => {
	const { bridge, manager, offer, call, sent, run } = await voicemailSetup(t);
	bridge.greet = async () => {
		call.emit("ended");
		throw new Error("aborted");
	};
	await run();
	await bridge.incoming(offer, manager);
	bridge.greet = async () => {};
	call.receiver = { subscribe: () => new PassThrough().end() };
	await run();
	assert.equal(sent.callCount(), 0);
});

test("one pinned VoIP stanza handler survives transport changes and detaches only on final close", async (t) => {
	const { bridge } = setup(t);
	const { voip } = bridge.media;
	await bridge.detach();
	const { CallManager } = loadVoiceRuntime().voip;
	const socket = {
		ev: new EventEmitter(),
		signalRepository: { lidMapping: {} },
		setCallStanzaHandler: t.mock.fn(),
	};
	const disconnect = t.mock.fn();
	voip.createCallManager = (sock, options) =>
		new CallManager(sock, options, () => ({ disconnect }));
	bridge.attach(socket);
	const manager = bridge.manager;
	await manager.ready;
	for (let i = 0; i < 3; i++) {
		socket.ev.emit("connection.update", { connection: "close" });
		await bridge.disconnected(socket);
		bridge.attach(socket);
		assert.equal(bridge.manager, manager);
		assert.equal(socket.ev.listenerCount("call"), 1);
		assert.equal(socket.ev.listenerCount("connection.update"), 1);
	}
	assert.equal(disconnect.mock.callCount(), 3);
	assert.equal(socket.setCallStanzaHandler.mock.callCount(), 1);
	await bridge.detach();
	assert.equal(socket.setCallStanzaHandler.mock.callCount(), 2);
	assert.equal(
		socket.setCallStanzaHandler.mock.calls[1].arguments[0],
		undefined,
	);
	assert.equal(socket.ev.listenerCount("connection.update"), 0);
	assert.equal(socket.ev.listenerCount("call"), 0);
});

test("reopening permits fresh incoming, outbound and voicemail calls without reviving pending offers", async (t) => {
	const {
		bridge,
		manager,
		offer,
		interaction,
		action,
		room,
		audio,
		removeRoom,
		call,
	} = setup(t);
	const socket = bridge.socket;
	const stale = bridge.incoming(offer, manager);
	await bridge.disconnected(socket);
	await bridge.refresh();
	assert.match(await bridge.dial(interaction("1")), /disconnected/);
	bridge.attach(socket);
	await stale;
	assert.ok(!bridge.current);
	await bridge.incoming(offer, manager);
	room.members.set("1", member("1"));
	await action("1", "answer");
	await flush();
	assert.equal(bridge.current.phase, "active");
	await bridge.disconnected(socket);
	assert.equal(audio.close.mock.callCount(), 1);
	assert.equal(removeRoom.mock.callCount(), 1);
	assert.equal(call.hangup.mock.callCount(), 1);
	bridge.attach(socket);
	await bridge.dial(interaction("1"));
	await flush();
	assert.equal(manager.place.mock.callCount(), 1);
	await bridge.disconnected(socket);
	bridge.attach(socket);
	state.settings.Calls.receptionist = true;
	bridge.greet = t.mock.fn(async () => {});
	const stream = new PassThrough();
	call.receiver = { subscribe: () => stream };
	await bridge.incoming(offer, manager);
	const recording = bridge.expire(bridge.current);
	await flush();
	assert.equal(bridge.greet.mock.callCount(), 1);
	await bridge.disconnected(socket);
	await recording;
	assert.equal(bridge.current, null);
	assert.equal(manager.listenerCount("incoming"), 1);
	assert.equal(socket.sendMessage.mock.callCount(), 0);
});
