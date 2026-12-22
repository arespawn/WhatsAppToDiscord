import { isIP } from "node:net";
import state from "../state.js";
import { isWhatsAppBrowserProfile } from "../whatsapp/browserProfile.js";
import { logCall } from "./diagnostics.js";
import { dialTransport } from "./relayTransport.js";

// The WASM backend drops the call after 20s. Leave room to signal hangup
// while the outgoing call still owns its entry in the engine's registry.
const budgets = [10000, 8000];
const retryable =
	/timed out opening|could not negotiate the relay connection|relay (?:ICE |peer )?connection failed|relay (?:data )?channel (?:failed|closed)/i;

export function createRelayDialer(voip, bridge, socket, transport) {
	// Android logins get relays without the WebRTC authentication token.
	const udp = isWhatsAppBrowserProfile(
		state.waConnection?.browserProfile,
		"android",
	);
	const factory = udp ? voip.createUdpDialer : voip.createNodeDatachannelDialer;
	if (!factory) {
		if (udp) throw new Error("Android calls require UDP relay support");
		return undefined;
	}
	const attempts = budgets.map((timeoutMs) => factory({ timeoutMs }));
	return async (endpoint, events) => {
		const s = bridge.current;
		const current = () => s && bridge.current === s && bridge.socket === socket;
		if (!current() || s.abort?.signal.aborted)
			throw new Error("Relay session expired");
		const started = performance.now();
		for (const [index, dial] of attempts.entries()) {
			s.relayAttempt = index + 1;
			logCall(s, index ? "relayRetry" : "relayOpening");
			// A rejected Node dial also calls onClose. Forward only the winning
			// channel's events or the first failure closes the engine's packet queue.
			let open = false;
			let closed = false;
			let cancel;
			let received = 0;
			const callbacks = {
				onPacket(packet) {
					if (open && !closed && current()) {
						received++;
						events.onPacket(packet);
					}
				},
				onClose(reason) {
					if (closed) return;
					closed = true;
					if (cancel) s.abort?.signal.removeEventListener("abort", cancel);
					if (udp)
						logCall(s, "relaySummary", {
							family: isIP(endpoint.ip),
							selectedPath: "udp",
							open,
							received,
						});
					if (open)
						events.onClose(udp && reason ? "Relay socket closed" : reason);
				},
			};
			try {
				const channel =
					!udp && transport
						? await dialTransport(transport, endpoint, callbacks, {
								timeoutMs: budgets[index],
								signal: s.abort?.signal,
								report(event, trace) {
									if (current() || event === "relaySummary")
										logCall(s, event, trace);
								},
							})
						: await dial(endpoint, callbacks);
				if (!current() || closed || s.abort?.signal.aborted) {
					channel.close?.();
					throw new Error("Relay channel closed before opening");
				}
				if (udp) {
					cancel = () => channel.close();
					s.abort?.signal.addEventListener("abort", cancel, { once: true });
				}
				open = true;
				logCall(s, "relayOpened");
				return channel;
			} catch (error) {
				if (!current()) throw error;
				const message = error?.message ?? "";
				const connecting =
					(s.phase === "connecting" || s.phase === "voicemail") &&
					!s.abort?.signal.aborted &&
					s.call?.state?.status !== "ended";
				if (
					connecting &&
					index === 0 &&
					retryable.test(message) &&
					performance.now() - started < 11000
				)
					continue;
				if (connecting) {
					if (/timed out/i.test(message))
						s.failure = "WhatsApp relay connection timed out";
					else if (/relay ICE connection failed/i.test(message))
						s.failure = "WhatsApp relay ICE connection failed";
					else if (/relay peer connection failed/i.test(message))
						s.failure = "WhatsApp relay peer connection failed";
					else if (/relay (?:data )?channel (?:failed|closed)/i.test(message))
						s.failure = "WhatsApp relay channel failed";
					else s.failure = "WhatsApp relay connection failed";
				}
				logCall(s, "relayOpenFailed");
				// Rejecting first makes the engine discard the handle. Never wait
				// for place/accept inside its own dialer, or block on Discord I/O.
				if (connecting && !s.offer && s.call)
					await bridge.finish(s, s.failure, { waitForDiscord: false });
				throw error;
			}
		}
	};
}
