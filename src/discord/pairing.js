import { DisconnectReason } from "baileys";
import state from "../state.js";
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
const getWhatsAppPairingReadyAt = () => {
	const waConnection = state.waConnection || {};
	const lastReadyAt =
		waConnection.hasQr === true
			? waConnection.qrAt || waConnection.updatedAt
			: waConnection.connection === "connecting"
				? waConnection.updatedAt
				: 0;
	return lastReadyAt && Date.now() - lastReadyAt <= PAIRING_READY_FRESH_MS
		? lastReadyAt
		: 0;
};
const isWhatsAppPairingReady = () => Boolean(getWhatsAppPairingReadyAt());
const isWhatsAppAuthRegistered = () =>
	state.waClient?.authState?.creds?.registered === true ||
	state.waConnection?.registered === true;
const isUsingPairingCodeBrowserProfile = () =>
	isWhatsAppBrowserProfile(
		state.waConnection?.browserProfile,
		PAIRING_CODE_BROWSER_PROFILE,
	);
const isWhatsAppBrowserProfileForced = () =>
	Boolean(String(process.env[WHATSAPP_BROWSER_PROFILE_ENV] || "").trim());
const waitBeforePairingCodeRequest = async () => {
	const readyAt = getWhatsAppPairingReadyAt();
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
		return "WhatsApp closed the current pairing window before a code could be requested. Wait for the next fresh QR/pairing prompt, then run `/pairwithcode` again.";
	}
	if (statusCode === DisconnectReason.loggedOut) {
		return "WhatsApp rejected the current saved session while requesting a pairing code. Wait for WA2DC to show a fresh QR/pairing prompt, then run `/pairwithcode` again.";
	}
	return null;
};
const waitForWhatsAppPairingReady = async (client) => {
	if (!client?.ev || typeof client.ev.on !== "function") {
		return { ok: false, reason: "unavailable" };
	}
	if (state.waConnection?.connection === "open") {
		return { ok: false, reason: "connected" };
	}
	if (isWhatsAppPairingReady()) {
		return { ok: true };
	}

	return new Promise((resolve) => {
		let settled = false;
		let timer = null;
		const cleanup = () => {
			if (timer) clearTimeout(timer);
			if (typeof client.ev.off === "function") {
				client.ev.off("connection.update", onUpdate);
			} else if (typeof client.ev.removeListener === "function") {
				client.ev.removeListener("connection.update", onUpdate);
			}
		};
		const finish = (result) => {
			if (settled) return;
			settled = true;
			cleanup();
			resolve(result);
		};
		const onUpdate = (update = {}) => {
			if (update.connection === "open") {
				finish({ ok: false, reason: "connected" });
				return;
			}
			if (update.connection === "close") {
				finish({ ok: false, reason: "closed" });
				return;
			}
			if (update.connection === "connecting" || update.qr) {
				finish({ ok: true });
			}
		};

		client.ev.on("connection.update", onUpdate);
		timer = setTimeout(
			() => finish({ ok: false, reason: "timeout" }),
			PAIRING_READY_WAIT_MS,
		);
		timer?.unref?.();
	});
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
