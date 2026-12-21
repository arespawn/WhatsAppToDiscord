import state from "../state.js";

// Engine payloads can contain device identifiers, relay addresses and credentials.
// Only copy known events and numeric counters into WA2DC's logs.
const failures = {
	relayAllocateFailed: "WhatsApp relay allocation failed",
	relayAllocateTimedOut: "WhatsApp relay allocation timed out",
	relayReconnectTimedOut: "WhatsApp relay reconnect timed out",
	mediaSetupFailed: "WhatsApp media setup failed",
};
const events = new Set([
	"relayAllocated",
	"mediaConnected",
	"audioSilent",
	"audioStalled",
	...Object.keys(failures),
]);
const phases = new Set([
	"offering",
	"ringing",
	"waiting",
	"connecting",
	"active",
	"ended",
]);
const metrics = [
	"rtpReceived",
	"audioFramesDecoded",
	"audioFramesDelivered",
	"audioFramesConcealed",
	"audioFramesWithoutDecoder",
	"srtpUnprotectFailed",
	"inboundDropped",
	"framesDropped",
	"sinkDropped",
];

export function logCall(s, event, transport) {
	const media = {};
	try {
		const stats = !transport && s.call?.stats?.();
		for (const key of metrics)
			if (Number.isFinite(stats?.[key])) media[key] = stats[key];
	} catch {
		// The engine may already have released this call.
	}
	state.logger?.info?.(
		{
			event,
			sequence: s.sequence,
			failure: s.failure,
			transport,
			direction: s.offer ? "incoming" : "outgoing",
			phase: s.phase,
			elapsedMs: Date.now() - s.received,
			audioStarted: Boolean(s.audio),
			relay: s.relay,
			relayAttempt: s.relayAttempt,
			media: transport ? undefined : media,
			frames: transport ? undefined : s.audio?.stats?.(),
		},
		"WhatsApp call progress",
	);
}

export function observeCall(s, call) {
	const update = (status) => {
		if (s.phase === "done" || !phases.has(status)) return;
		if (status !== "ended") s.callStatus = status;
		logCall(s, status);
	};
	update(call.state?.status);
	call.on("stateChange", (_, next) => update(next?.status));
	call.on("debug", ({ type, reason }) => {
		if (s.phase === "done" || !events.has(type)) return;
		if (type === "mediaConnected") s.failure = undefined;
		if (type === "mediaSetupFailed") {
			if (
				/timed out opening the relay channel|relay transport did not connect within/i.test(
					reason,
				)
			)
				s.failure = "WhatsApp relay connection timed out";
			else if (/server did not ack the offer in time/i.test(reason))
				s.failure = "WhatsApp offer acknowledgement timed out";
			else s.failure ??= failures[type];
		} else if (Object.hasOwn(failures, type)) s.failure = failures[type];
		if (type !== "audioSilent" && type !== "audioStalled") s.relay = type;
		// A stalled engine can repeat the same warning every tick.
		if (s.lastEvent === type) return;
		s.lastEvent = type;
		logCall(s, type);
	});
	call.on("error", (error) => {
		if (s.phase === "done") return;
		if (/timed out opening the relay channel/i.test(error?.message))
			s.failure = "WhatsApp relay connection timed out";
		logCall(s, "mediaError");
	});
}

export function callEnded(s, reason) {
	if (reason?.reason === "declined") return "Declined";
	if (reason?.by === "connection") return "WhatsApp disconnected";
	if (s.failure) return s.failure;
	if (reason?.by === "media") return "WhatsApp media connection lost";
	if (!s.audio)
		return s.callStatus === "connecting"
			? "Call ended before audio connected"
			: "Call ended before the bridge started";
	return reason?.by === "peer" ? "Other party ended the call" : "Call ended";
}
