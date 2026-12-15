import { DisconnectReason, proto } from "baileys";
import state from "../state.js";

const MAX_BAILEYS_LOG_STRING_LENGTH = 2000;
const MAX_BAILEYS_LOG_ARRAY_LENGTH = 25;
const MAX_BAILEYS_LOG_DEPTH = 4;
const BYTES_PER_MIB = 1024 * 1024;
const HISTORY_SYNC_TYPES_TO_SKIP = new Set([
	proto.HistorySync.HistorySyncType.INITIAL_BOOTSTRAP,
	proto.HistorySync.HistorySyncType.INITIAL_STATUS_V3,
	proto.HistorySync.HistorySyncType.FULL,
	proto.HistorySync.HistorySyncType.RECENT,
	proto.HistorySync.HistorySyncType.NON_BLOCKING_DATA,
	proto.HistorySync.HistorySyncType.ON_DEMAND,
]);
const formatDisconnectReason = (statusCode) => {
	if (typeof statusCode !== "number") return "unknown";
	const label = DisconnectReason[statusCode];
	return label ? `${label} (${statusCode})` : `code ${statusCode}`;
};
const sanitizeBaileysLogString = (value) => {
	if (value.length <= MAX_BAILEYS_LOG_STRING_LENGTH) {
		return value;
	}
	if (value.includes("data:text/javascript;base64")) {
		return `[omitted ${value.length} character bundled stack trace]`;
	}
	return `${value.slice(0, MAX_BAILEYS_LOG_STRING_LENGTH)}... [truncated ${value.length - MAX_BAILEYS_LOG_STRING_LENGTH} chars]`;
};
const sanitizeBaileysLogValue = (
	value,
	{ depth = 0, seen = new WeakSet() } = {},
) => {
	if (typeof value === "string") {
		return sanitizeBaileysLogString(value);
	}
	if (
		value == null ||
		typeof value === "number" ||
		typeof value === "boolean"
	) {
		return value;
	}
	if (typeof value === "bigint") {
		return `${value}n`;
	}
	if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
		return {
			type: Buffer.isBuffer(value) ? "Buffer" : value.constructor.name,
			byteLength: value.byteLength,
		};
	}
	if (value instanceof Error) {
		return summarizeDisconnectError(value);
	}
	if (typeof value !== "object") {
		return String(value);
	}
	if (seen.has(value)) {
		return "[Circular]";
	}
	if (depth >= MAX_BAILEYS_LOG_DEPTH) {
		return `[${Array.isArray(value) ? "Array" : "Object"}]`;
	}
	seen.add(value);
	if (Array.isArray(value)) {
		const entries = value
			.slice(0, MAX_BAILEYS_LOG_ARRAY_LENGTH)
			.map((entry) =>
				sanitizeBaileysLogValue(entry, { depth: depth + 1, seen }),
			);
		if (value.length > MAX_BAILEYS_LOG_ARRAY_LENGTH) {
			entries.push(
				`[truncated ${value.length - MAX_BAILEYS_LOG_ARRAY_LENGTH} items]`,
			);
		}
		return entries;
	}
	return Object.fromEntries(
		Object.entries(value).map(([key, entry]) => [
			key,
			sanitizeBaileysLogValue(entry, { depth: depth + 1, seen }),
		]),
	);
};
const sanitizeBaileysLogArgs = (args) =>
	args.map((arg) => sanitizeBaileysLogValue(arg));
const formatMemoryUsageMiB = (usage = process.memoryUsage()) =>
	Object.fromEntries(
		Object.entries(usage).map(([key, value]) => [
			key,
			Math.round((Number(value || 0) / BYTES_PER_MIB) * 10) / 10,
		]),
	);
const logWhatsAppStartupMemoryProbe = (milestone, extra = {}) => {
	state.logger?.info?.(
		{
			milestone,
			memoryMiB: formatMemoryUsageMiB(),
			uptimeMs: Math.round(process.uptime() * 1000),
			...extra,
		},
		"WhatsApp startup memory probe.",
	);
};
const createBaileysLogger = (baseLogger) => {
	const levels = ["trace", "debug", "info", "warn", "error", "fatal"];
	const logger = {
		// baileys-core reads this string from WASM while decoding the first frame.
		get level() {
			const level = baseLogger?.level;
			return typeof level === "string" && level ? level : "info";
		},
	};
	for (const level of levels) {
		logger[level] = (...args) => {
			// Rust's raw VoIP traces embed call IDs and relay details. The call
			// bridge emits allowlisted state transitions and frame counts instead.
			if (
				typeof args[0]?.target === "string" &&
				args[0].target.startsWith("whatsapp_rust::voip")
			)
				return;
			const target =
				typeof baseLogger?.[level] === "function"
					? baseLogger[level]
					: typeof baseLogger?.info === "function"
						? baseLogger.info
						: null;
			if (target) {
				target.apply(baseLogger, sanitizeBaileysLogArgs(args));
			}
		};
	}
	logger.child = () => logger;
	return logger;
};
const createStartupProbeBaileysLogger = (baseLogger) => {
	const logger = createBaileysLogger(baseLogger);
	const probeOnce = new Set();
	const wrapProbe = (level) => {
		const base = logger[level];
		logger[level] = (...args) => {
			base(...args);
			const message = args.find((arg) => typeof arg === "string");
			if (!message) return;
			const probe = [
				{
					match: "connected to WA",
					milestone: "after-connected-to-wa",
				},
				{
					match: "opened connection to WA",
					milestone: "after-opened-connection-to-wa",
				},
				{
					match: "Own LID session created successfully",
					milestone: "after-lid-session-migration",
				},
				{
					match:
						"Timeout in AwaitingInitialSync, forcing state to Online and flushing buffer",
					milestone: "after-first-event-buffer-flush",
					deferMs: 25,
				},
			].find(({ match }) => message.includes(match));
			if (!probe || probeOnce.has(probe.milestone)) return;
			probeOnce.add(probe.milestone);
			if (typeof probe.deferMs === "number") {
				setTimeout(
					() => logWhatsAppStartupMemoryProbe(probe.milestone),
					probe.deferMs,
				).unref?.();
				return;
			}
			logWhatsAppStartupMemoryProbe(probe.milestone);
		};
	};
	for (const level of ["info", "warn", "error"]) {
		wrapProbe(level);
	}
	return logger;
};
const shouldSyncWhatsAppHistoryMessage = ({ syncType } = {}) =>
	!HISTORY_SYNC_TYPES_TO_SKIP.has(syncType);
const summarizeBaileysErrorStack = (stack) => {
	if (typeof stack !== "string") return undefined;
	if (
		stack.length > MAX_BAILEYS_LOG_STRING_LENGTH ||
		stack.includes("data:text/javascript;base64")
	) {
		return sanitizeBaileysLogString(stack);
	}
	return stack.split("\n").slice(0, 6).map(sanitizeBaileysLogString).join("\n");
};
const summarizeDisconnectError = (error) => {
	if (!error) {
		return { message: "unknown" };
	}
	return {
		message: String(error.message || error),
		name: typeof error.name === "string" ? error.name : undefined,
		statusCode:
			typeof error.output?.statusCode === "number"
				? error.output.statusCode
				: typeof error.statusCode === "number"
					? error.statusCode
					: undefined,
		code: error.code,
		stack: summarizeBaileysErrorStack(error.stack),
	};
};

export {
	createStartupProbeBaileysLogger,
	formatDisconnectReason,
	logWhatsAppStartupMemoryProbe,
	shouldSyncWhatsAppHistoryMessage,
	summarizeDisconnectError,
};
