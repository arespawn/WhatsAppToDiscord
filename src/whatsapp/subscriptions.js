import { isNewsletterJid } from "../newsletterBridge.js";
import state from "../state.js";
import { normalizeSendJid } from "./routing.js";
import { toIntegerOrNull } from "./values.js";

const NEWSLETTER_SUBSCRIPTION_DEFAULT_TTL_MS = 15 * 60 * 1000;
const NEWSLETTER_SUBSCRIPTION_RETRY_TTL_MS = 2 * 60 * 1000;
const subscriptions = new WeakMap();
export const clearNewsletterSubscriptions = (client) =>
	subscriptions.delete(client);
const ensureNewsletterLiveUpdatesSubscription = async (client, jid) => {
	if (typeof client?.subscribeNewsletterUpdates !== "function") {
		return;
	}
	const normalizedJid = normalizeSendJid(jid);
	if (!isNewsletterJid(normalizedJid)) {
		return;
	}
	let newsletterLiveUpdatesExpiresAt = subscriptions.get(client);
	if (!newsletterLiveUpdatesExpiresAt) {
		newsletterLiveUpdatesExpiresAt = new Map();
		subscriptions.set(client, newsletterLiveUpdatesExpiresAt);
	}
	const now = Date.now();
	const expiresAt = newsletterLiveUpdatesExpiresAt.get(normalizedJid) || 0;
	if (expiresAt > now) {
		return;
	}
	try {
		const result = await client.subscribeNewsletterUpdates(normalizedJid);
		const durationSeconds = toIntegerOrNull(result?.duration);
		const ttlMs =
			durationSeconds && durationSeconds > 0
				? Math.max(60 * 1000, (durationSeconds - 15) * 1000)
				: NEWSLETTER_SUBSCRIPTION_DEFAULT_TTL_MS;
		newsletterLiveUpdatesExpiresAt.set(normalizedJid, now + ttlMs);
		state.logger?.debug?.(
			{ jid: normalizedJid, duration: durationSeconds || null },
			"Subscribed to newsletter live updates for server ID mapping",
		);
	} catch (err) {
		newsletterLiveUpdatesExpiresAt.set(
			normalizedJid,
			now + NEWSLETTER_SUBSCRIPTION_RETRY_TTL_MS,
		);
		state.logger?.debug?.(
			{ err, jid: normalizedJid },
			"Failed to subscribe to newsletter live updates",
		);
	}
};

export { ensureNewsletterLiveUpdatesSubscription };
