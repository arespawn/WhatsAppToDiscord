import { DisconnectReason } from "baileys";

export const isPartialUnregisteredWhatsAppAuth = (creds = {}) => {
	if (!creds || creds.registered === true) {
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
	if (
		statusCode === DisconnectReason.loggedOut ||
		statusCode === DisconnectReason.badSession ||
		statusCode === DisconnectReason.forbidden ||
		statusCode === DisconnectReason.multideviceMismatch
	) {
		return true;
	}
	return (
		statusCode === DisconnectReason.timedOut &&
		getDisconnectMessage(error).includes("QR refs attempts ended")
	);
};
const getReconnectDelayMs = (retry) => {
	if (retry <= 3) {
		return 0;
	}
	const slowAttempt = retry - 3;
	const baseDelay = 5000;
	const maxDelay = 60000;
	return Math.min(baseDelay * 2 ** (slowAttempt - 1), maxDelay);
};

export {
	getBaileysStatusCode,
	getReconnectDelayMs,
	shouldResetPartialWhatsAppAuth,
};
