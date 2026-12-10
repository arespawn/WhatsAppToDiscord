import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { loadVoiceRuntime, mixFrame } from "../src/calls/audio.js";
import { CallBridge } from "../src/calls/bridge.js";
import { callCommands } from "../src/calls/commands.js";
import { normalizeCalls } from "../src/calls/settings.js";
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
	const previous = { settings: state.settings, chats: state.chats };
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
	const guild = { id: "10", client: { user: { id: "bot" } }, members: {} };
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
	bridge.attach({});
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
