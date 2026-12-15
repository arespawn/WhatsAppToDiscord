import path from "node:path";

const sanitizeFileName = (name = "", fallback = "file") => {
	const normalized = name
		.replace(/[^\w.-]+/g, "-")
		.replace(/-+/g, "-")
		.slice(0, 64);
	return normalized || fallback;
};
const DISCORD_SPOILER_PREFIX = "SPOILER_";
const isWhatsAppViewOnceMessageType = (msgType = "") =>
	[
		"viewOnceMessage",
		"viewOnceMessageV2",
		"viewOnceMessageV2Extension",
	].includes(msgType);
const isWhatsAppViewOnceMediaMessage = (
	rawMsg = {},
	msgType = "",
	msg = {},
) => {
	if (isWhatsAppViewOnceMessageType(msgType)) return true;
	if (msg?.viewOnce === true) return true;
	const typedMessage = rawMsg?.message?.[msgType];
	if (typedMessage?.viewOnce === true) return true;
	return false;
};
const asDiscordSpoilerFileName = (name = "attachment") => {
	const fileName = String(name || "attachment");
	return fileName.toUpperCase().startsWith(DISCORD_SPOILER_PREFIX)
		? fileName
		: `${DISCORD_SPOILER_PREFIX}${fileName}`;
};
const ensureDiscordSpoilerFileName = (file = {}) => {
	if (!file || typeof file !== "object" || file.spoiler !== true) return file;
	const name =
		typeof file.name === "string" && file.name.trim()
			? file.name.trim()
			: typeof file.attachment?.name === "string" && file.attachment.name.trim()
				? file.attachment.name.trim()
				: "attachment";
	const spoilerName = asDiscordSpoilerFileName(name);
	return spoilerName === file.name ? file : { ...file, name: spoilerName };
};

const WINDOWS_RESERVED_BASENAMES = new Set([
	"con",
	"prn",
	"aux",
	"nul",
	...Array.from({ length: 9 }, (_, idx) => `com${idx + 1}`),
	...Array.from({ length: 9 }, (_, idx) => `lpt${idx + 1}`),
]);

const isWindowsReservedBasename = (value = "") =>
	WINDOWS_RESERVED_BASENAMES.has(String(value).toLowerCase());

const sanitizePathSegment = (name = "", fallback = "file") => {
	const raw = String(name)
		.replace(/[\\/]+/g, "-")
		.replace(/\0/g, "")
		.trim();
	const base = path.basename(raw);
	let normalized = base
		.replace(/[^\w.-]+/g, "-")
		.replace(/-+/g, "-")
		.slice(0, 128);
	normalized = normalized.replace(/[. ]+$/g, "");
	const parsed = path.parse(normalized);
	if (parsed.name && isWindowsReservedBasename(parsed.name)) {
		normalized = `_${parsed.name}${parsed.ext}`.slice(0, 128);
	}

	normalized = normalized.replace(/[. ]+$/g, "");
	if (!normalized || normalized === "." || normalized === "..") {
		return fallback;
	}
	return normalized;
};

export {
	asDiscordSpoilerFileName,
	ensureDiscordSpoilerFileName,
	isWhatsAppViewOnceMediaMessage,
	isWhatsAppViewOnceMessageType,
	sanitizeFileName,
	sanitizePathSegment,
};
