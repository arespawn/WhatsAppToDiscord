import groupMetadataCache from "../groupMetadataCache.js";
import state from "../state.js";
import utils from "../utils.js";

const cacheGroupMetadata = (metadata, client) => {
	const normalizedJid = utils.whatsapp.formatJid(metadata?.id);
	if (!normalizedJid) {
		return;
	}
	groupMetadataCache.set(normalizedJid, metadata);
	if (metadata.subject) {
		state.contacts[normalizedJid] = metadata.subject;
		client.contacts[normalizedJid] = metadata.subject;
	}
};

const groupRefreshLastRun = new Map();
const refreshGroupMetadata = async (client, groupId) => {
	const normalizedId = utils.whatsapp.formatJid(groupId);
	if (!normalizedId) {
		return null;
	}
	const now = Date.now();
	const last = groupRefreshLastRun.get(normalizedId) || 0;
	const minGapMs = 30 * 1000;
	if (now - last < minGapMs) {
		return null;
	}
	groupRefreshLastRun.set(normalizedId, now);
	try {
		groupMetadataCache.invalidate(normalizedId);
		const metadata = await client.groupMetadata(normalizedId);
		cacheGroupMetadata(metadata, client);
		return metadata;
	} catch (err) {
		const isRateLimit =
			err?.message?.includes("rate-overlimit") || err?.data === 429;
		const level = isRateLimit ? "debug" : "warn";
		state.logger?.[level]?.(
			{ err, groupId: normalizedId },
			"Failed to refresh group metadata",
		);
		if (isRateLimit) {
			groupRefreshLastRun.set(normalizedId, now + minGapMs);
		}
		return null;
	}
};

const patchGroupMetadataForCache = (client) => {
	if (
		!client ||
		client.__wa2dcGroupCachePatched ||
		typeof client.groupMetadata !== "function"
	) {
		return;
	}
	const baseGroupMetadata = client.groupMetadata.bind(client);
	client.groupMetadata = async (...args) => {
		const metadata = await baseGroupMetadata(...args);
		cacheGroupMetadata(metadata, client);
		return metadata;
	};
	client.__wa2dcGroupCachePatched = true;
};

export {
	cacheGroupMetadata,
	groupRefreshLastRun,
	patchGroupMetadataForCache,
	refreshGroupMetadata,
};
