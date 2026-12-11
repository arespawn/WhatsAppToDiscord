import { logCall } from "./diagnostics.js";

// The WASM backend drops the call after 20s. Leave room to signal hangup
// while the outgoing call still owns its entry in the engine's registry.
const budgets = [10000, 8000];
const retryable =
	/timed out opening|relay (?:ICE |peer )?connection failed|relay (?:data )?channel (?:failed|closed)/i;

export function createRelayDialer(voip, bridge, socket) {
	if (!voip.createNodeDatachannelDialer) return undefined;
	const attempts = budgets.map((timeoutMs) =>
		voip.createNodeDatachannelDialer({ timeoutMs }),
	);
	return async (endpoint, events) => {
		const s = bridge.current;
		const current = () => s && bridge.current === s && bridge.socket === socket;
		const started = performance.now();
		for (const [index, dial] of attempts.entries()) {
			if (current()) {
				s.relayAttempt = index + 1;
				logCall(s, index ? "relayRetry" : "relayOpening");
			}
			// A rejected Node dial also calls onClose. Forward only the winning
			// channel's events or the first failure closes the engine's packet queue.
			let open = false;
			let closed = false;
			try {
				const channel = await dial(endpoint, {
					onPacket(packet) {
						if (open && !closed) events.onPacket(packet);
					},
					onClose(reason) {
						if (open && !closed) events.onClose(reason);
						closed = true;
					},
				});
				if (closed) throw new Error("Relay channel closed before opening");
				open = true;
				if (current()) logCall(s, "relayOpened");
				return channel;
			} catch (error) {
				if (!current()) throw error;
				const message = error?.message ?? "";
				const connecting =
					s.phase === "connecting" && s.call?.state?.status !== "ended";
				if (
					connecting &&
					index === 0 &&
					retryable.test(message) &&
					performance.now() - started < 11000
				)
					continue;
				if (connecting)
					s.failure = /timed out/i.test(message)
						? "WhatsApp relay connection timed out"
						: "WhatsApp relay connection failed";
				logCall(s, "relayOpenFailed");
				// Rejecting first makes the engine discard the handle. hangup()
				// then becomes a no-op, leaving the other phone in the call.
				if (connecting && !s.offer && s.call) await bridge.finish(s, s.failure);
				throw error;
			}
		}
	};
}
