import { DisconnectReason, defaultReconnectPolicy } from "baileys";

export const isLinkedWhatsAppAuth = (creds) =>
	Boolean(creds?.registered || (creds?.me?.id && creds.account));

export const isPartialUnregisteredWhatsAppAuth = (creds = {}) => {
	if (!creds || isLinkedWhatsAppAuth(creds)) {
		return false;
	}
	return Boolean(creds.me || creds.account);
};
const getBaileysStatusCode = (error) =>
	typeof error?.output?.statusCode === "number"
		? error.output.statusCode
		: typeof error?.statusCode === "number"
			? error.statusCode
			: undefined;
const getDisconnectMessage = (error) => String(error?.message || error || "");
const shouldResetPartialWhatsAppAuth = ({ creds, error } = {}) => {
	if (!isPartialUnregisteredWhatsAppAuth(creds)) {
		return false;
	}
	const statusCode = getBaileysStatusCode(error);
	return (
		statusCode === DisconnectReason.timedOut &&
		getDisconnectMessage(error).includes("QR refs attempts ended")
	);
};

// The phone-code handshake sets me before the phone has linked the device.
// Baileys only checks me.id, so supply the stronger WA2DC login test.
export function reconnectDelay(context, creds) {
	if (isLocalStorageFailure(context.error)) return false;
	return defaultReconnectPolicy({
		...context,
		statusCode: context.statusCode ?? getBaileysStatusCode(context.error),
		isLoggedIn: isLinkedWhatsAppAuth(creds),
	});
}

export function isLocalStorageFailure(error) {
	for (let depth = 0; error && depth < 4; depth++, error = error.cause) {
		if (
			/^(?:ERR_)?SQLITE(?:_|$)/.test(error.code) ||
			["ENOSPC", "EROFS", "EDQUOT"].includes(error.code)
		)
			return true;
	}
	return false;
}

export { getBaileysStatusCode, shouldResetPartialWhatsAppAuth };

// Only an explicit refusal or a failed preparation makes a second post safe.
// Timeouts, broken connections and unclassified errors leave delivery unknown.
export function canFallbackAfterSend(error) {
	const code = getBaileysStatusCode(error);
	return (
		[400, 403, 404, 405, 413, 415, 422].includes(code) ||
		error?.message === "Media upload failed on all hosts"
	);
}
