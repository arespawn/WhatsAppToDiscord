import groupMetadataCache from "../groupMetadataCache.js";
import state from "../state.js";

const active = (client) =>
	state.waClient === client &&
	!state.shutdownRequested &&
	client.ws?.isOpen !== false &&
	state.waConnection?.connection !== "close";

function cacheGroupMetadata(id, metadata, client) {
	if (metadata?.id !== id || !active(client)) return false;
	const { participants, size, subject } = metadata;
	if (subject) {
		state.contacts[id] = subject;
		if (client.contacts) client.contacts[id] = subject;
	}
	if (
		!Array.isArray(participants) ||
		!participants.length ||
		(size != null && Number(size) !== participants.length) ||
		participants.some((member) => !member?.id)
	)
		return false;
	groupMetadataCache.set(id, metadata);
	return true;
}

const rateLimited = (status) =>
	String(status) === "429" || status === "rate-overlimit";

// A permission check always goes to WhatsApp, even on a cache hit.
// Only background refreshes share the timer and cooldown.
export function createGroupRefresh(client) {
	const fetchOne = client.groupMetadata?.bind(client);
	async function queryOne(id, current, ...args) {
		const read = groupMetadataCache.beginRead(id);
		try {
			const metadata = await fetchOne(id, ...args);
			// A superseded response is not an incomplete roster. The event that
			// invalidated it owns any follow-up, including Baileys' send-time refresh.
			if (!current() || !read.current()) return { metadata, retry: false };
			return { metadata, retry: !cacheGroupMetadata(id, metadata, client) };
		} finally {
			read.finish();
		}
	}
	if (fetchOne) {
		client.groupMetadata = async (id, ...args) =>
			(await queryOne(id, () => true, ...args)).metadata;
	}
	return async (ids, current) => {
		if (!active(client)) return;
		try {
			if (ids.length > 1) return await queryBatch(client, ids, current);
			const { retry } = await queryOne(ids[0], current);
			if (retry && current() && active(client)) return { retry: ids };
		} catch (error) {
			if (!current() || !active(client)) return;
			const limited =
				rateLimited(
					error?.output?.statusCode ?? error?.data ?? error?.status,
				) || error?.message?.includes("rate-overlimit");
			state.logger?.[limited ? "debug" : "warn"]?.(
				{ count: ids.length },
				"Failed to refresh group metadata",
			);
			return { rateLimited: limited };
		}
	};
}

async function queryBatch(client, ids, current) {
	const reads = new Map(
		ids.map((id) => [id, groupMetadataCache.beginRead(id)]),
	);
	try {
		const {
			groups,
			errors = [],
			truncated = [],
			missing = [],
		} = await client.groupMetadataBatch(ids);
		if (!current() || !active(client)) return;
		const failed = new Map(errors.map(({ jid, status }) => [jid, status]));
		const incomplete = new Set([
			...missing,
			...truncated.map((entry) => entry.jid),
		]);
		const retry = [];
		for (const [id, read] of reads) {
			if (!read.current()) continue;
			if (failed.has(id)) {
				const status = failed.get(id);
				if (rateLimited(status) || Number(status) >= 500) retry.push(id);
			} else if (
				incomplete.has(id) ||
				!cacheGroupMetadata(id, groups?.[id], client)
			) {
				retry.push(id);
			}
		}
		return {
			retry,
			rateLimited: errors.some((entry) => rateLimited(entry.status)),
		};
	} finally {
		for (const read of reads.values()) read.finish();
	}
}
