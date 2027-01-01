import fs from "node:fs/promises";
import path from "node:path";

import { pathToFileURL } from "node:url";

// Skip waiting for history without suppressing 7.4's background app-state sync.
const skipInitialBufferBefore = `                if (creds.me?.id) {
                    // start buffering important events
                    // if we're logged in
                    ev.buffer();
                    didStartBuffer = true;
                }`;
const skipInitialBufferAfter = `                const wa2dcSkipInitialBuffer = !config.shouldSyncHistoryMessage({
                    syncType: proto.HistorySync.HistorySyncType.RECENT
                });
                if (creds.me?.id && !wa2dcSkipInitialBuffer) {
                    ev.buffer();
                    didStartBuffer = true;
                }`;

const historyBuffer = `        logger.info('Connection is now AwaitingInitialSync, buffering events');
        ev.buffer();`;
const historyChoice = `        const willSyncHistory = shouldSyncHistoryMessage(proto.Message.HistorySyncNotification.create({
            syncType: proto.HistorySync.HistorySyncType.RECENT
        }));
        if (!willSyncHistory) {
            logger.info('History sync is disabled by config, not waiting for notification. Transitioning to Online.');
            syncState = SyncState.Online;`;
const backgroundSync = `            syncAppStateInBackground();
            return;
        }`;
const noDisabledHistoryBufferBefore = `${historyBuffer}
${historyChoice}
            setTimeout(() => flushEvents(ev, logger), 0);
${backgroundSync}`;
const noDisabledHistoryBufferAfter = `${historyChoice}
${backgroundSync}
${historyBuffer}`;

// Keep the upstream expiry rules, abort controller and tracked writes.
const boundedTcTokenPruneBefore = `            const allTokens = await authState.keys.get('tctoken', jids);
            const writes = {};
            const survivors = new Set();
            let mutated = 0;
            for (const jid of jids) {
                const entry = allTokens[jid];`;
const boundedTcTokenPruneAfter = `            const TC_TOKEN_PRUNE_BATCH_SIZE = 250;
            if (jids.length > 2000 && process.uptime() < 60) {
                logger.debug('tctoken prune deferred during startup');
                const timer = setTimeout(() => {
                    if (!stopped()) void pruneExpiredTcTokens();
                }, 60000);
                timer.unref?.();
                controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
                return;
            }
            const writes = {};
            const survivors = new Set();
            let mutated = 0;
            let batchTokens;
            for (const [i, jid] of jids.entries()) {
                if (i % TC_TOKEN_PRUNE_BATCH_SIZE === 0) {
                    if (stopped()) return;
                    const batch = jids.slice(i, i + TC_TOKEN_PRUNE_BATCH_SIZE);
                    batchTokens = await authState.keys.get('tctoken', batch);
                    if (stopped()) return;
                }
                const entry = batchTokens[jid];`;

const preserveDeliveredReceiptWhileUnavailableBefore = `                        else if (!sendActiveReceipts) {
                            type = 'inactive';
                        }`;

const preserveDeliveredReceiptWhileUnavailableAfter = `                        else if (!sendActiveReceipts) {
                            // WA2DC stays unavailable on connect so the phone keeps getting notifications,
                            // but inbound messages should still acknowledge delivery to the sender.
                        }`;

// Baileys filters out earlier stages. A primary_hello can still lack key material.
const skipIncompleteLinkCodePairingBefore = `                const ref = toRequiredBuffer(getBinaryNodeChildBuffer(linkCodeCompanionReg, 'link_code_pairing_ref'));
                const primaryIdentityPublicKey = toRequiredBuffer(getBinaryNodeChildBuffer(linkCodeCompanionReg, 'primary_identity_pub'));
                const primaryEphemeralPublicKeyWrapped = toRequiredBuffer(getBinaryNodeChildBuffer(linkCodeCompanionReg, 'link_code_pairing_wrapped_primary_ephemeral_pub'));`;

const skipIncompleteLinkCodePairingAfter = `                const pairingRef = getBinaryNodeChildBuffer(linkCodeCompanionReg, 'link_code_pairing_ref');
                const identityKey = getBinaryNodeChildBuffer(linkCodeCompanionReg, 'primary_identity_pub');
                const wrappedKey = getBinaryNodeChildBuffer(linkCodeCompanionReg, 'link_code_pairing_wrapped_primary_ephemeral_pub');
                if (pairingRef === undefined || identityKey === undefined || wrappedKey === undefined) {
                    logger.warn('skipping incomplete link code companion registration notification');
                    break;
                }
                const ref = toRequiredBuffer(pairingRef);
                const primaryIdentityPublicKey = toRequiredBuffer(identityKey);
                const primaryEphemeralPublicKeyWrapped = toRequiredBuffer(wrappedKey);`;

export const replacements = [
	// Baileys requests and preserves newsletter thumbnails itself.
	// Keep the extra transcode hint for newsletter videos.
	{
		purpose: "newsletter video transcoding",
		file: "lib/Utils/messages-media.js",
		before:
			"NEWSLETTER_SERVER_THUMB_MEDIA_TYPES.has(mediaType) ? '&server_thumb_gen=1' : '';",
		after:
			"NEWSLETTER_SERVER_THUMB_MEDIA_TYPES.has(mediaType) ? '&server_thumb_gen=1' + (mediaType === 'video' ? '&server_transcode=1' : '') : '';",
	},
	{
		purpose: "direct-path media fallback",
		file: "lib/Utils/messages-media.js",
		before: "return hostname !== PLACEHOLDER_MEDIA_HOST && hostname.endsWith(",
		after:
			"return hostname !== PLACEHOLDER_MEDIA_HOST && hostname !== 'web.whatsapp.net' && hostname.endsWith(",
	},
	{
		purpose: "first connection buffer",
		file: "lib/Socket/socket.js",
		before: skipInitialBufferBefore,
		after: skipInitialBufferAfter,
	},
	{
		purpose: "disabled history buffer",
		file: "lib/Socket/chats.js",
		before: noDisabledHistoryBufferBefore,
		after: noDisabledHistoryBufferAfter,
	},
	// Retain ack-only processing for top-level statuses, live and offline.
	{
		purpose: "status acknowledgements",
		file: "lib/Socket/messages-recv.js",
		before: `    const handleStatus = async (node) => {
        const from = node.attrs.from;
        if (!from || (!isJidStatusBroadcast(from) && !isJidGroup(from) && !isJidNewsletter(from))) {
            offlineSlots.get(node)?.release();
            await sendMessageAck(node, NACK_REASONS.ParsingError);
            return;
        }
        await handleMessage(node);
    };`,
		after: `    const handleStatus = async (node) => {
        offlineSlots.get(node)?.release();
        try {
            await sendMessageAck(node);
        } catch (error) {
            onUnexpectedError(error, 'acking status stanza');
        }
    };`,
	},
	{
		purpose: "bounded token pruning",
		file: "lib/Socket/messages-recv.js",
		before: boundedTcTokenPruneBefore,
		after: boundedTcTokenPruneAfter,
	},
	{
		purpose: "delivery receipts",
		file: "lib/Socket/messages-recv.js",
		before: preserveDeliveredReceiptWhileUnavailableBefore,
		after: preserveDeliveredReceiptWhileUnavailableAfter,
	},
	{
		purpose: "phone pairing",
		file: "lib/Socket/messages-recv.js",
		before: skipIncompleteLinkCodePairingBefore,
		after: skipIncompleteLinkCodePairingAfter,
	},
	{
		purpose: "HTTP error body cleanup",
		file: "lib/Utils/messages-media.js",
		before: `        throw new Boom(\`Failed to fetch stream from \${url}\`, { statusCode: response.status, data: { url } });`,
		after: `        if (response.body instanceof Readable) response.body.destroy();
        else await response.body?.cancel().catch(() => {});
        throw new Boom(\`Failed to fetch stream from \${url}\`, { statusCode: response.status, data: { url } });`,
	},
];

export async function patchBaileys(
	root = path.resolve("node_modules", "baileys"),
) {
	const { version } = JSON.parse(
		await fs.readFile(path.join(root, "package.json"), "utf8"),
	);
	if (version !== "7.4.0")
		throw new Error(
			`Baileys compatibility patch expects 7.4.0, found ${version}`,
		);

	// Validate all source snippets before the first write. Some replacements
	// contain their original snippet, so exclude the complete replacement first.
	const sources = new Map();
	const changed = new Set();
	for (const { file, purpose, before, after } of replacements) {
		const source =
			sources.get(file) ?? (await fs.readFile(path.join(root, file), "utf8"));
		const parts = source.split(after);
		if (parts.length === 2 && !parts.some((part) => part.includes(before)))
			continue;
		if (parts.length !== 1 || source.split(before).length !== 2) {
			throw new Error(
				`Could not apply Baileys compatibility patch for ${purpose} in ${file}: unexpected source layout`,
			);
		}
		sources.set(
			file,
			source.replace(before, () => after),
		);
		changed.add(file);
	}
	for (const file of changed)
		await fs.writeFile(path.join(root, file), sources.get(file));
	return [...changed];
}

if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	const changed = await patchBaileys();
	if (changed.length)
		console.log(
			`Applied Baileys compatibility patches to ${changed.join(", ")}`,
		);
}
