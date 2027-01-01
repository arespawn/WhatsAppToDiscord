import { Browsers } from "baileys";
import {
	WHATSAPP_BROWSER_PROFILE_ENV,
	WHATSAPP_BROWSER_PROFILES,
} from "../contracts.js";
import { UPDATE_VALIDATION_WINDOW_MS } from "../runnerLogic.js";
import state from "../state.js";
import storage from "../storage.js";

const WHATSAPP_BROWSER_PROFILE_STORAGE_KEY = "whatsapp-browser-profile";
const WHATSAPP_BROWSER_PROFILE_HEALTHY_STORAGE_KEY =
	"whatsapp-browser-profile-healthy";
const WHATSAPP_PAIRING_CODE_BROWSER_PROFILE_STORAGE_KEY =
	"whatsapp-pairing-code-browser-profile";
const DEFAULT_WHATSAPP_BROWSER_PROFILE = WHATSAPP_BROWSER_PROFILES.ANDROID;
export const PAIRING_CODE_BROWSER_PROFILE =
	WHATSAPP_BROWSER_PROFILES.MACOS_CHROME;
const getBaileysBrowserProfile = (preset, args) => {
	const factory = Browsers?.[preset];
	if (typeof factory !== "function") {
		throw new Error(`Baileys browser profile is unavailable: ${preset}`);
	}
	return factory(...args);
};
export const resolveWhatsAppBrowserProfile = (
	value = DEFAULT_WHATSAPP_BROWSER_PROFILE,
) => {
	switch (
		String(value || DEFAULT_WHATSAPP_BROWSER_PROFILE)
			.trim()
			.toLowerCase()
	) {
		case WHATSAPP_BROWSER_PROFILES.ANDROID:
			return getBaileysBrowserProfile("android", ["13"]);
		case WHATSAPP_BROWSER_PROFILES.MACOS_CHROME:
			return getBaileysBrowserProfile("macOS", ["Chrome"]);
		case WHATSAPP_BROWSER_PROFILES.WINDOWS_CHROME:
			return getBaileysBrowserProfile("windows", ["Chrome"]);
		case WHATSAPP_BROWSER_PROFILES.UBUNTU_CHROME:
			return getBaileysBrowserProfile("ubuntu", ["Chrome"]);
		case WHATSAPP_BROWSER_PROFILES.BAILEYS:
			return getBaileysBrowserProfile("baileys", ["Chrome"]);
		default:
			throw new Error(`Unsupported WhatsApp browser profile: ${value}`);
	}
};
let browserProfileHealthyTimer = null;

export const serializeWhatsAppBrowserProfile = (browser = []) =>
	Array.isArray(browser) ? browser.map((part) => String(part ?? "")) : [];

export const selectWhatsAppBrowserProfile = ({
	creds,
	pairingCodeProfile,
	storedProfile,
	envValue = process.env[WHATSAPP_BROWSER_PROFILE_ENV],
} = {}) => {
	if (String(envValue || "").trim()) {
		return resolveWhatsAppBrowserProfile(envValue);
	}
	if (
		creds?.registered &&
		Array.isArray(storedProfile) &&
		storedProfile.length
	) {
		return serializeWhatsAppBrowserProfile(storedProfile);
	}
	if (!creds?.registered && String(pairingCodeProfile || "").trim()) {
		return resolveWhatsAppBrowserProfile(pairingCodeProfile);
	}
	if (!creds?.registered) {
		return resolveWhatsAppBrowserProfile(DEFAULT_WHATSAPP_BROWSER_PROFILE);
	}
	return resolveWhatsAppBrowserProfile(DEFAULT_WHATSAPP_BROWSER_PROFILE);
};

export const isWhatsAppBrowserProfile = (browser, profileName) =>
	JSON.stringify(serializeWhatsAppBrowserProfile(browser)) ===
	JSON.stringify(resolveWhatsAppBrowserProfile(profileName));

export const shouldResetWhatsAppAuthForBrowserProfile = ({
	creds,
	storedProfile,
	currentProfile,
} = {}) => {
	if (!creds?.registered) {
		return false;
	}
	if (!Array.isArray(currentProfile) || currentProfile.length === 0) {
		return false;
	}
	if (!Array.isArray(storedProfile) || storedProfile.length === 0) {
		// Older linked accounts may predate the browser marker.
		return !(creds.me?.id && creds.account);
	}
	return JSON.stringify(storedProfile) !== JSON.stringify(currentProfile);
};

const readStoredWhatsAppBrowserProfile = async () => {
	const raw = await storage.get(WHATSAPP_BROWSER_PROFILE_STORAGE_KEY);
	if (!raw) {
		return [];
	}
	try {
		const parsed = JSON.parse(raw.toString("utf8"));
		return serializeWhatsAppBrowserProfile(parsed);
	} catch (err) {
		state.logger?.warn(
			{ err },
			"Failed to parse stored WhatsApp browser profile.",
		);
		return [];
	}
};

const saveWhatsAppBrowserProfile = async (browser) => {
	await storage.upsert(
		WHATSAPP_BROWSER_PROFILE_STORAGE_KEY,
		JSON.stringify(serializeWhatsAppBrowserProfile(browser)),
	);
};
const clearBrowserProfileHealthyTimer = () => {
	if (!browserProfileHealthyTimer) {
		return;
	}
	clearTimeout(browserProfileHealthyTimer);
	browserProfileHealthyTimer = null;
};
const scheduleWhatsAppBrowserProfileHealthyMarker = (browser) => {
	clearBrowserProfileHealthyTimer();
	const browserProfile = serializeWhatsAppBrowserProfile(browser);
	if (
		!isWhatsAppBrowserProfile(browserProfile, DEFAULT_WHATSAPP_BROWSER_PROFILE)
	) {
		return;
	}
	browserProfileHealthyTimer = setTimeout(() => {
		browserProfileHealthyTimer = null;
		storage
			.upsert(
				WHATSAPP_BROWSER_PROFILE_HEALTHY_STORAGE_KEY,
				JSON.stringify({
					browserProfile,
					healthyAt: new Date().toISOString(),
					uptimeMs: Math.round(process.uptime() * 1000),
				}),
			)
			.then(() => {
				state.logger?.info(
					{ browserProfile },
					"Marked WhatsApp Android browser profile healthy.",
				);
			})
			.catch((err) => {
				state.logger?.warn(
					{ err },
					"Failed to persist WhatsApp browser profile healthy marker.",
				);
			});
	}, UPDATE_VALIDATION_WINDOW_MS);
	if (typeof browserProfileHealthyTimer.unref === "function") {
		browserProfileHealthyTimer.unref();
	}
};

const readWhatsAppPairingCodeBrowserProfile = async () => {
	const raw = await storage.get(
		WHATSAPP_PAIRING_CODE_BROWSER_PROFILE_STORAGE_KEY,
	);
	return raw?.toString("utf8").trim() || "";
};

export const saveWhatsAppPairingCodeBrowserProfile = async (
	profile = PAIRING_CODE_BROWSER_PROFILE,
) => {
	await storage.upsert(
		WHATSAPP_PAIRING_CODE_BROWSER_PROFILE_STORAGE_KEY,
		String(profile || "").trim(),
	);
};

const clearWhatsAppPairingCodeBrowserProfile = async () => {
	await saveWhatsAppPairingCodeBrowserProfile("");
};

export {
	clearBrowserProfileHealthyTimer,
	clearWhatsAppPairingCodeBrowserProfile,
	readStoredWhatsAppBrowserProfile,
	readWhatsAppPairingCodeBrowserProfile,
	saveWhatsAppBrowserProfile,
	scheduleWhatsAppBrowserProfileHealthyMarker,
};
