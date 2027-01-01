import { DisconnectReason } from "baileys";
import state from "../state.js";
import { isLinkedWhatsAppAuth } from "../whatsapp/reconnect.js";
import {
	isWhatsAppBrowserProfile,
	PAIRING_CODE_BROWSER_PROFILE,
	WHATSAPP_BROWSER_PROFILE_ENV,
} from "../whatsappHandler.js";

const normalizePairingPhoneNumber = (value) => {
	const raw = String(value ?? "").trim();
	if (!raw || !/^\+?[\d\s().-]+$/.test(raw)) {
		return null;
	}

	const digits = raw.replace(/\D/g, "");
	return /^[1-9]\d{6,14}$/.test(digits) ? digits : null;
};

const PAIRING_READY_WAIT_MS = 15_000;
const PAIRING_READY_FRESH_MS = 45_000;
const PAIRING_CODE_REQUEST_DELAY_MS = 5_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isWhatsAppAuthRegistered = () =>
	isLinkedWhatsAppAuth(state.waClient?.authState?.creds) ||
	state.waConnection?.registered === true;
const currentWindow = () =>
	state.waConnection?.qrWindow ?? state.waConnection?.qrAt;
const isWhatsAppPairingReady = (client, window) => {
	const { connection, hasQr, qrAt } = state.waConnection || {};
	const age = Date.now() - qrAt;
	return Boolean(
		client &&
			client === state.waClient &&
			!state.shutdownRequested &&
			!isWhatsAppAuthRegistered() &&
			connection !== "close" &&
			connection !== "open" &&
			hasQr &&
			qrAt &&
			age >= 0 &&
			age <= PAIRING_READY_FRESH_MS &&
			window === currentWindow(),
	);
};
const isUsingPairingCodeBrowserProfile = () =>
	isWhatsAppBrowserProfile(
		state.waConnection?.browserProfile,
		PAIRING_CODE_BROWSER_PROFILE,
	);
const isWhatsAppBrowserProfileForced = () =>
	Boolean(String(process.env[WHATSAPP_BROWSER_PROFILE_ENV] || "").trim());
const waitBeforePairingCodeRequest = async () => {
	const readyAt = state.waConnection?.qrAt ?? 0;
	const waitMs = readyAt + PAIRING_CODE_REQUEST_DELAY_MS - Date.now();
	if (waitMs > 0) {
		await sleep(waitMs);
	}
};
const getBaileysErrorStatusCode = (err) =>
	typeof err?.output?.statusCode === "number"
		? err.output.statusCode
		: typeof err?.statusCode === "number"
			? err.statusCode
			: undefined;
const getPairingCodeFailureReply = (err) => {
	const statusCode = getBaileysErrorStatusCode(err);
	if (
		statusCode === DisconnectReason.connectionClosed ||
		statusCode === DisconnectReason.timedOut
	) {
		return "WhatsApp closed the current pairing window before a code could be requested. Wait for the next fresh QR/pairing prompt, then run `/bot pair` again.";
	}
	if (statusCode === DisconnectReason.loggedOut) {
		return "WhatsApp rejected the current saved session while requesting a pairing code. Wait for WA2DC to show a fresh QR/pairing prompt, then run `/bot pair` again.";
	}
	return null;
};
const waitForWhatsAppPairingReady = async (client) => {
	const unavailable = { ok: false, reason: "unavailable" };
	if (!client || state.waClient !== client || state.shutdownRequested)
		return unavailable;
	if (state.waConnection?.connection === "open" || isWhatsAppAuthRegistered())
		return { ok: false, reason: "connected" };
	if (state.waConnection?.connection === "close") return unavailable;
	// waitForConnectionUpdate observes future events only. The handler records
	// each QR window before this listener runs, even on a reused socket.
	if (!isWhatsAppPairingReady(client, currentWindow())) {
		if (!client.waitForConnectionUpdate) return unavailable;
		try {
			await client.waitForConnectionUpdate(
				({ qr, connection }) =>
					Boolean(qr || connection === "open" || client !== state.waClient),
				PAIRING_READY_WAIT_MS,
			);
		} catch {
			return unavailable;
		}
	}
	const window = currentWindow();
	return isWhatsAppPairingReady(client, window)
		? { ok: true, window }
		: unavailable;
};

export {
	getPairingCodeFailureReply,
	isUsingPairingCodeBrowserProfile,
	isWhatsAppAuthRegistered,
	isWhatsAppBrowserProfileForced,
	isWhatsAppPairingReady,
	normalizePairingPhoneNumber,
	waitBeforePairingCodeRequest,
	waitForWhatsAppPairingReady,
};
