import { isIP } from "node:net";
import path from "node:path";

// Some relays advertise one port but answer only on the WhatsApp Web port.
// Backport WhiskeySockets/Baileys#3079 until the pinned dialer offers both.
// Keep the original credentials, fingerprint and preferred candidate intact.
const webRelayPort = 3480;

function includeWebRelay(answer, { ip, port }) {
	if (port === webRelayPort || answer.match(/^a=candidate:/gm)?.length !== 1)
		return answer;
	const alternate = `a=candidate:3 1 udp 2122262782 ${ip} ${webRelayPort} typ host generation 0 network-cost 5`;
	return answer.replace(
		"a=end-of-candidates\r\n",
		`${alternate}\r\na=end-of-candidates\r\n`,
	);
}

// baileys-voip 0.1.1 exposes dialRelay, but its Node dialer hides every
// setup transition until channel.onOpen. Reuse its answer builder, channel
// settings and lifecycle from the same pinned runtime as the call manager.
// See WhiskeySockets/Baileys packages/voip/src/relay/node.ts (MIT).
export function loadRelayTransport(runtime, native) {
	const dir = path.join(path.dirname(runtime.resolve("baileys-voip")), "relay");
	const { buildRelayAnswerSdp } = runtime(path.join(dir, "sdp.js"));
	const { openRelay, RELAY_CHANNEL_LABEL, RELAY_CHANNEL_OPTIONS } = runtime(
		path.join(dir, "connection.js"),
	);
	return {
		createPeer: (name, options) => new native.PeerConnection(name, options),
		answer: (offer, endpoint) =>
			includeWebRelay(buildRelayAnswerSdp(offer, endpoint), endpoint),
		openRelay,
		label: RELAY_CHANNEL_LABEL,
		options: { ...RELAY_CHANNEL_OPTIONS, unordered: true },
	};
}

const states = new Set([
	"new",
	"gathering",
	"complete",
	"checking",
	"connecting",
	"connected",
	"completed",
	"disconnected",
	"failed",
	"closed",
]);

export function dialTransport(
	transport,
	endpoint,
	events,
	{ timeoutMs, signal, report },
) {
	let peer;
	let cancel;
	const start = performance.now();
	const trace = {
		family: isIP(endpoint.ip),
		ipv4: 0,
		ipv6: 0,
		other: 0,
		selected: null,
		open: false,
		answerApplied: false,
		sent: 0,
		buffered: 0,
		received: 0,
		dropped: 0,
		sendErrors: 0,
	};
	const emit = (event) => {
		if (event !== "relaySummary" && event !== "relayState")
			trace.lastStep = event;
		report(event, {
			...trace,
			elapsedMs: Math.round(performance.now() - start),
		});
	};
	const selected = () => {
		try {
			const pair = peer.getSelectedCandidatePair();
			if (pair?.local && pair.remote) {
				trace.selected = true;
				if (pair.remote.port === endpoint.port)
					trace.selectedPath = "advertised";
				else if (pair.remote.port === webRelayPort) trace.selectedPath = "web";
				else trace.selectedPath = "unknown";
			} else trace.selected ??= false;
		} catch {
			// Some native builds cannot answer until ICE has connected.
		}
	};
	return transport.openRelay(
		events,
		{ timeoutMs },
		async (connection) => {
			cancel = () => connection.close();
			if (signal?.aborted) return cancel();
			signal?.addEventListener("abort", cancel, { once: true });
			emit("relayNativeReady");
			peer = transport.createPeer("baileys-voip-relay", {
				iceServers: [],
				disableAutoNegotiation: true,
			});
			emit("relayPeerCreated");
			const transition = (key, value) => {
				if (connection.closed || !states.has(value) || trace[key] === value)
					return;
				trace[key] = value;
				selected();
				emit("relayState");
				if (value === "failed")
					connection.fail(
						key === "ice"
							? "Relay ICE connection failed"
							: "Relay peer connection failed",
					);
				if (value === "closed") connection.close();
			};
			peer.onStateChange((value) => transition("peer", value));
			peer.onIceStateChange((value) => transition("ice", value));
			peer.onGatheringStateChange((value) => transition("gathering", value));
			peer.onLocalCandidate((candidate) => {
				if (connection.closed) return;
				// Only retain the family. The candidate itself contains local addresses.
				const family = isIP(candidate.split(/\s+/)[4]);
				if (family === 4) trace.ipv4++;
				else if (family === 6) trace.ipv6++;
				else trace.other++;
			});
			const channel = peer.createDataChannel(
				transport.label,
				transport.options,
			);
			emit("relayChannelCreated");
			channel.onClosed(() => connection.close());
			channel.onError(() => connection.fail("Relay data channel failed"));
			channel.onMessage((packet) => {
				if (connection.closed || typeof packet === "string") return;
				if (++trace.received === 1) emit("relayFirstReceived");
				connection.packet(
					packet instanceof ArrayBuffer ? new Uint8Array(packet) : packet,
				);
			});
			channel.onOpen(() => {
				if (connection.closed || trace.open) return;
				trace.open = true;
				selected();
				emit("relayChannelOpen");
				connection.open(
					(packet) => {
						if (!channel.isOpen() || channel.bufferedAmount() > 120_000) {
							trace.dropped++;
							return;
						}
						try {
							const bytes = Buffer.from(
								packet.buffer,
								packet.byteOffset,
								packet.byteLength,
							);
							if (!channel.sendMessageBinary(bytes)) {
								trace.buffered++;
								return;
							}
							if (++trace.sent === 1) emit("relayFirstSent");
						} catch (error) {
							trace.sendErrors++;
							if (trace.sendErrors === 1) emit("relaySendError");
							if (channel.isOpen()) throw error;
						}
					},
					() => channel.bufferedAmount(),
				);
			});
			peer.onLocalDescription((offer) => {
				if (connection.closed) return;
				emit("relayLocalOffer");
				try {
					const answer = transport.answer(offer, endpoint);
					trace.remoteCandidates = answer.match(/^a=candidate:/gm)?.length ?? 0;
					peer.setRemoteDescription(answer, "answer");
					trace.answerApplied = true;
					emit("relayAnswerApplied");
				} catch {
					connection.fail("Could not negotiate the relay connection");
				}
			});
			peer.setLocalDescription("offer");
		},
		() => {
			if (cancel) signal?.removeEventListener("abort", cancel);
			if (peer) selected();
			emit("relaySummary");
			peer?.close();
		},
	);
}

// Smoke builds only. No remote description, STUN server or WhatsApp login.
export async function checkRelayOffer(transport) {
	const peer = transport.createPeer("wa2dc-smoke", {
		iceServers: [],
		disableAutoNegotiation: true,
		bindAddress: "127.0.0.1",
	});
	let timer;
	try {
		await new Promise((resolve, reject) => {
			timer = setTimeout(
				() => reject(new Error("Relay offer timed out")),
				5000,
			);
			peer.onStateChange(() => {});
			const channel = peer.createDataChannel(
				transport.label,
				transport.options,
			);
			channel.onClosed(() => {});
			peer.onLocalDescription((offer) => {
				try {
					transport.answer(offer, {
						ip: "127.0.0.1",
						port: 9000,
						iceUfrag: "test",
						icePwd: "offline-test-credentials",
					});
					resolve();
				} catch {
					reject(new Error("Relay offer incompatible"));
				}
			});
			peer.setLocalDescription("offer");
		});
	} finally {
		clearTimeout(timer);
		peer.close();
	}
}
