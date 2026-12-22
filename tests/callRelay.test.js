import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { loadVoiceRuntime } from "../src/calls/audio.js";
import { createRelayDialer } from "../src/calls/relay.js";
import { checkRelayOffer, dialTransport } from "../src/calls/relayTransport.js";
import state from "../src/state.js";

const { transport } = loadVoiceRuntime();
const endpoint = {
	ip: "192.0.2.3",
	port: 9999,
	iceUfrag: "private-name",
	icePwd: "private-password",
};

test("use both relay ports on the same host without changing the pinned security or channel settings", () => {
	const runtime = createRequire(import.meta.url);
	const { buildRelayAnswerSdp } = runtime(
		path.join(path.dirname(runtime.resolve("baileys-voip")), "relay", "sdp.js"),
	);
	const offer =
		"v=0\na=setup:actpass\na=ice-ufrag:local\na=ice-pwd:local\na=fingerprint:sha-256 local\na=mid:data\na=sctp-port:5000\na=candidate:local\n";
	for (const ip of ["192.0.2.3", "2001:db8::1"]) {
		for (const port of [3478, 9999, 3480]) {
			const target = { ...endpoint, ip, port };
			const base = buildRelayAnswerSdp(offer, target);
			const answer = transport.answer(offer, target);
			assert.equal(answer, base);
			assert.ok(
				answer.includes(
					"a=fingerprint:sha-256 F9:CA:0C:98:A3:CC:71:D6:42:CE:5A:E2:53:D2:15:20:D3:1B:BA:D8:57:A4:F0:AF:BE:0B:FB:F3:6B:0C:A0:68\r\n",
				),
			);
			assert.ok(answer.includes("a=ice-ufrag:private-name\r\n"));
			assert.ok(answer.includes("a=ice-pwd:private-password\r\n"));
			assert.ok(answer.includes("a=sctp-port:5000\r\n"));
			const candidates = answer
				.split("\r\n")
				.filter((line) => line.startsWith("a=candidate:"));
			assert.equal(candidates.length, port === 3480 ? 1 : 2);
			assert.ok(candidates[0].includes(` ${ip} ${port} typ host`));
			if (port === 3480) continue;
			const [first, second] = candidates.map((line) => line.split(" "));
			assert.notEqual(first[0], second[0]);
			assert.ok(Number(first[3]) > Number(second[3]));
			assert.deepEqual(second.slice(1, 3), ["1", "udp"]);
			assert.deepEqual(second.slice(4, 8), [ip, "3480", "typ", "host"]);
			assert.ok(answer.endsWith(`${candidates[1]}\r\na=end-of-candidates\r\n`));
		}
	}
	assert.throws(() =>
		transport.answer(offer, { ...endpoint, ip: "bad\r\na=candidate:injected" }),
	);
});

function harness(t) {
	const events = {};
	const channel = {
		onClosed: (fn) => {
			events.close = fn;
		},
		onOpen: (fn) => {
			events.open = fn;
		},
		onError: (fn) => {
			events.error = fn;
		},
		onMessage: (fn) => {
			events.message = fn;
		},
		isOpen: () => true,
		bufferedAmount: () => 0,
		sendMessageBinary: t.mock.fn(() => true),
	};
	const peer = {
		onStateChange: (fn) => {
			events.peer = fn;
		},
		onIceStateChange: (fn) => {
			events.ice = fn;
		},
		onGatheringStateChange: (fn) => {
			events.gathering = fn;
		},
		onLocalCandidate: (fn) => {
			events.candidate = fn;
		},
		onLocalDescription: (fn) => {
			events.offer = fn;
		},
		setLocalDescription: t.mock.fn(),
		setRemoteDescription: t.mock.fn(),
		getSelectedCandidatePair: () => null,
		createDataChannel: t.mock.fn(() => channel),
		close: t.mock.fn(),
	};
	const trace = [];
	const ctrl = new AbortController();
	const callbacks = { onClose: t.mock.fn(), onPacket: t.mock.fn() };
	const dial = (timeoutMs = 10000) =>
		dialTransport(
			{
				...transport,
				createPeer(_, options) {
					assert.deepEqual(options, {
						iceServers: [],
						disableAutoNegotiation: true,
					});
					return peer;
				},
			},
			endpoint,
			callbacks,
			{
				timeoutMs,
				signal: ctrl.signal,
				report: (event, data) => trace.push({ event, ...data }),
			},
		);
	return { peer, channel, trace, events, ctrl, callbacks, dial };
}

test("relay follows the pinned answer and channel contract without logging the offer, endpoint or packets", async (t) => {
	const { peer, channel, trace, events, callbacks, dial } = harness(t);
	const pending = dial();
	assert.deepEqual(peer.createDataChannel.mock.calls[0].arguments, [
		"pre-negotiated",
		{ id: 0, negotiated: true, unordered: true, maxRetransmits: 0 },
	]);
	assert.deepEqual(peer.setLocalDescription.mock.calls[0].arguments, ["offer"]);
	const offer =
		"v=0\r\na=setup:actpass\r\na=ice-ufrag:private-local\r\na=ice-pwd:private-local\r\na=fingerprint:sha-256 private-fingerprint\r\na=candidate:private-local\r\na=max-message-size:65536\r\n";
	events.offer(offer);
	const [answer, type] = peer.setRemoteDescription.mock.calls[0].arguments;
	assert.equal(type, "answer");
	assert.equal(answer, transport.answer(offer, endpoint));
	assert.match(answer, /a=setup:passive/);
	assert.match(answer, /a=fingerprint:sha-256 F9:CA:/);
	assert.match(answer, /a=max-message-size:1500/);
	assert.doesNotMatch(answer, /private-local/);
	events.candidate("candidate:1 1 UDP 1 192.0.2.4 5555 typ host");
	events.candidate("candidate:2 1 UDP 1 2001:db8::4 5555 typ host");
	events.gathering("complete");
	events.ice("checking");
	events.ice("checking");
	events.peer("private-raw-state");
	peer.getSelectedCandidatePair = () => ({ local: endpoint, remote: endpoint });
	events.ice("completed");
	events.open();
	const live = await pending;
	const packet = Buffer.from("private-packet");
	live.send(packet);
	live.send(packet);
	events.message(packet);
	events.message("private-text");
	channel.sendMessageBinary.mock.mockImplementation(() => false);
	live.send(packet);
	channel.sendMessageBinary.mock.mockImplementation(() => {
		throw new Error("private-error");
	});
	assert.throws(() => live.send(packet));
	channel.bufferedAmount = () => 120001;
	live.send(packet);
	assert.equal(channel.sendMessageBinary.mock.callCount(), 4);
	live.close();
	events.error("private-error");
	events.message(packet);
	assert.equal(callbacks.onPacket.mock.callCount(), 1);
	assert.equal(callbacks.onClose.mock.callCount(), 1);
	assert.equal(peer.close.mock.callCount(), 1);
	assert.equal(trace.filter((x) => x.event === "relayFirstSent").length, 1);
	assert.equal(trace.filter((x) => x.event === "relayState").length, 3);
	const summary = trace.at(-1);
	assert.equal(summary.event, "relaySummary");
	assert.equal(summary.selected, true);
	assert.equal(summary.remoteCandidates, 2);
	assert.equal(summary.selectedPath, "advertised");
	assert.deepEqual(
		[
			summary.ipv4,
			summary.ipv6,
			summary.sent,
			summary.received,
			summary.buffered,
			summary.dropped,
			summary.sendErrors,
		],
		[1, 1, 2, 1, 1, 1, 1],
	);
	assert.doesNotMatch(
		JSON.stringify(trace),
		/private|192\.0|2001:|5555|9999|F9:CA/,
	);
});

test("record the winning web candidate without exposing relay data", async (t) => {
	const { dial, events, peer, trace } = harness(t);
	const pending = dial();
	events.offer("v=0\r\n");
	peer.getSelectedCandidatePair = () => ({
		local: endpoint,
		remote: { ...endpoint, port: 3480 },
	});
	events.ice("connected");
	events.open();
	const live = await pending;
	live.close();
	assert.equal(trace.at(-1).remoteCandidates, 2);
	assert.equal(trace.at(-1).selectedPath, "web");
	assert.doesNotMatch(JSON.stringify(trace), /private|192\.0|3480|9999/);
});

test("cancel, timeout, failure and a slow open settle once and discard late callbacks", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	for (const mode of ["cancel", "timeout", "failure", "success"]) {
		const { dial, ctrl, events, peer, trace, callbacks } = harness(t);
		const pending = dial();
		peer.getSelectedCandidatePair = () => {
			throw new Error("unavailable");
		};
		events.ice("checking");
		t.mock.timers.tick(9999);
		if (mode === "cancel") ctrl.abort();
		if (mode === "timeout") t.mock.timers.tick(1);
		if (mode === "failure") events.ice("failed");
		if (mode === "success") {
			events.open();
			const live = await pending;
			t.mock.timers.tick(20000);
			assert.equal(peer.close.mock.callCount(), 0);
			live.close();
		} else await assert.rejects(pending, /closed|Timed out|failed/);
		events.open();
		events.close();
		events.offer("late");
		events.peer("connected");
		assert.equal(trace.at(-1).event, "relaySummary");
		assert.equal(trace.at(-1).selected, null);
		assert.equal(peer.setRemoteDescription.mock.callCount(), 0);
		assert.equal(peer.close.mock.callCount(), 1);
		assert.equal(callbacks.onClose.mock.callCount(), 1);
	}
});

test("native module creates an offline offer through the same runtime as the call manager", async () => {
	const native = await import("node-datachannel");
	assert.equal(
		native.PeerConnection,
		createRequire(import.meta.url)("node-datachannel").PeerConnection,
	);
	await checkRelayOffer(transport);
});

test("offline smoke detects a runtime missing the alternate relay port", async () => {
	await assert.rejects(
		checkRelayOffer({
			...transport,
			answer: () =>
				"a=candidate:2 1 udp 2122262783 127.0.0.1 9000 typ host\r\n",
		}),
		/Relay fallback missing/,
	);
});

// Substitute a second local peer for the remote answer. Both sides retain
// certificate verification. Only the local peer supplies test candidates.
test("negotiated native relay channel exchanges binary data both ways on loopback", {
	timeout: 10000,
}, async (t) => {
	const config = {
		iceServers: [],
		disableAutoNegotiation: true,
		bindAddress: "127.0.0.1",
	};
	const local = transport.createPeer("test-local", config);
	const remote = transport.createPeer("test-remote", config);
	const other = remote.createDataChannel(transport.label, transport.options);
	const ready = Promise.withResolvers();
	const inbound = Promise.withResolvers();
	const outbound = Promise.withResolvers();
	const trace = [];
	other.onClosed(() => {});
	other.onOpen(() => ready.resolve());
	other.onMessage((packet) => outbound.resolve(packet));
	remote.onStateChange(() => {});
	remote.onLocalDescription((answer) =>
		local.setRemoteDescription(answer, "answer"),
	);
	remote.onLocalCandidate((candidate, mid) => {
		if (candidate.includes(" 127.0.0.1 "))
			local.addRemoteCandidate(candidate, mid);
	});
	const ctrl = new AbortController();
	t.after(() => {
		ctrl.abort();
		other.close();
		remote.close();
	});
	const adapter = {
		...transport,
		answer: (offer) => offer,
		createPeer() {
			return new Proxy(local, {
				get(target, name) {
					if (name === "setRemoteDescription")
						return (offer) => {
							remote.setRemoteDescription(offer, "offer");
							remote.setLocalDescription("answer");
						};
					return target[name].bind(target);
				},
			});
		},
	};
	const channel = await dialTransport(
		adapter,
		{ ip: "127.0.0.1" },
		{
			onClose() {},
			onPacket(data) {
				inbound.resolve(data);
			},
		},
		{
			timeoutMs: 5000,
			signal: ctrl.signal,
			report: (event, data) => trace.push({ event, ...data }),
		},
	);
	await ready.promise;
	channel.send(Buffer.from([1, 2, 3]));
	other.sendMessageBinary(Buffer.from([4, 5, 6]));
	assert.deepEqual([...(await outbound.promise)], [1, 2, 3]);
	assert.deepEqual([...(await inbound.promise)], [4, 5, 6]);
	channel.close();
	assert.equal(trace.at(-1).selected, true);
	assert.equal(trace.at(-1).received, 1);
	assert.equal(trace.at(-1).sent, 1);
});

test("voicemail traces each relay attempt without logging addresses, passwords or packets", async (t) => {
	const logs = [];
	const original = state.logger;
	state.logger = { info: (entry) => logs.push(entry) };
	t.after(() => {
		state.logger = original;
	});
	const bridge = {
		current: {
			phase: "voicemail",
			received: Date.now(),
			offer: {},
			abort: new AbortController(),
		},
		socket: {},
	};
	const first = harness(t);
	const second = harness(t);
	const peers = [first.peer, second.peer];
	const open = createRelayDialer(
		{ createNodeDatachannelDialer: () => assert.fail },
		bridge,
		bridge.socket,
		{ ...transport, createPeer: () => peers.shift() },
	);
	const pending = open(endpoint, first.callbacks);
	first.events.offer("v=0\r\na=setup:actpass\r\n");
	first.events.ice("checking");
	first.events.ice("failed");
	await new Promise((resolve) => setImmediate(resolve));
	second.events.offer("v=0\r\na=setup:actpass\r\n");
	second.events.ice("connected");
	second.events.open();
	const channel = await pending;
	channel.close();
	const summaries = logs.filter((l) => l.event === "relaySummary");
	assert.deepEqual(
		summaries.map((l) => [l.relayAttempt, l.transport.ice, l.transport.open]),
		[
			[1, "failed", false],
			[2, "connected", true],
		],
	);
	assert.doesNotMatch(JSON.stringify(logs), /private-|192\.0\.2\.3/);
});

test("Android sessions use the UDP relay for voicemail and calls, closing on abort", {
	timeout: 5000,
}, async (t) => {
	const { createSocket } = await import("node:dgram");
	const { once } = await import("node:events");
	const { Browsers } = await import("baileys");
	const before = state.waConnection;
	state.waConnection = { browserProfile: Browsers.android("13") };
	t.after(() => {
		state.waConnection = before;
	});
	const peer = createSocket("udp4");
	t.after(() => peer.close());
	peer.bind(0, "127.0.0.1");
	await once(peer, "listening");
	peer.on("message", (data, addr) => peer.send(data, addr.port, addr.address));
	const { voip } = loadVoiceRuntime();
	for (const phase of ["voicemail", "connecting"]) {
		const current = { phase, abort: new AbortController() };
		const bridge = { current, socket: {} };
		const dial = createRelayDialer(
			{
				...voip,
				createNodeDatachannelDialer: () => assert.fail("wrong transport"),
			},
			bridge,
			bridge.socket,
			transport,
		);
		const packet = Promise.withResolvers();
		const onClose = t.mock.fn();
		const channel = await dial(
			{ ip: "127.0.0.1", port: peer.address().port },
			{ onPacket: packet.resolve, onClose },
		);
		t.after(() => channel.close());
		channel.send(new Uint8Array([5, 6, 7]));
		assert.deepEqual([...(await packet.promise)], [5, 6, 7]);
		current.abort.abort();
		assert.equal(onClose.mock.callCount(), 1);
		await assert.rejects(dial(endpoint, { onClose }), /expired/);
	}
});
