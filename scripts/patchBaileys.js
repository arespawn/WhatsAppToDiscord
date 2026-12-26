import fs from "node:fs/promises";
import path from "node:path";

import { pathToFileURL } from "node:url";

const skipInitialBufferBefore = `            if (creds.me?.id) {
                // start buffering important events
                // if we're logged in
                ev.buffer();
                didStartBuffer = true;
            }`;

const skipInitialBufferAfter = `            const wa2dcSkipInitialBuffer = !config.shouldSyncHistoryMessage({
                syncType: proto.HistorySync.HistorySyncType.RECENT
            });
            if (creds.me?.id && !wa2dcSkipInitialBuffer) {
                ev.buffer();
                didStartBuffer = true;
            } else if (creds.me?.id) {
                logger.info('WA2DC skipped Baileys initial event buffer because recent history sync is disabled');
            }`;

const noDisabledHistoryBufferBefore = `        syncState = SyncState.AwaitingInitialSync;
        logger.info('Connection is now AwaitingInitialSync, buffering events');
        ev.buffer();
        const willSyncHistory = shouldSyncHistoryMessage(proto.Message.HistorySyncNotification.create({
            syncType: proto.HistorySync.HistorySyncType.RECENT
        }));
        if (!willSyncHistory) {
            logger.info('History sync is disabled by config, not waiting for notification. Transitioning to Online.');
            syncState = SyncState.Online;
            setTimeout(() => ev.flush(), 0);
            return;
        }`;

const noDisabledHistoryBufferAfter = `        syncState = SyncState.AwaitingInitialSync;
        const willSyncHistory = shouldSyncHistoryMessage(proto.Message.HistorySyncNotification.create({
            syncType: proto.HistorySync.HistorySyncType.RECENT
        }));
        if (!willSyncHistory) {
            logger.info('History sync is disabled by config, not waiting for notification. Transitioning to Online.');
            logger.info('WA2DC history sync disabled before Baileys event buffer');
            syncState = SyncState.Online;
            return;
        }
        logger.info('Connection is now AwaitingInitialSync, buffering events');
        ev.buffer();`;

const ownLidMigrationBefore = `                    const myPN = authState.creds.me.id;
                    // Store our own LID-PN mapping
                    await signalRepository.lidMapping.storeLIDPNMappings([{ lid: myLID, pn: myPN }]);
                    // Create device list for our own user (needed for bulk migration)
                    const { user, device } = jidDecode(myPN);
                    await authState.keys.set({
                        'device-list': {
                            [user]: [device?.toString() || '0']
                        }
                    });
                    // migrate our own session
                    await signalRepository.migrateSession(myPN, myLID);
                    logger.info({ myPN, myLID }, 'Own LID session created successfully');`;

const ownLidMigrationAfter = `                    const myPN = authState.creds.me.id;
                    const { user, device } = jidDecode(myPN);
                    const lidDevice = jidDecode(myLID)?.device;
                    const migrationLogContext = {
                        hasPN: Boolean(myPN),
                        hasLID: Boolean(myLID),
                        pnDevice: device ?? 0,
                        lidDevice: lidDevice ?? null
                    };
                    logger.info(migrationLogContext, 'WA2DC starting own LID mapping store');
                    // Store our own LID-PN mapping
                    await signalRepository.lidMapping.storeLIDPNMappings([{ lid: myLID, pn: myPN }]);
                    // Create device list for our own user (needed for bulk migration)
                    await authState.keys.set({
                        'device-list': {
                            [user]: [device?.toString() || '0']
                        }
                    });
                    logger.info(migrationLogContext, 'WA2DC starting own LID session migration');
                    // migrate our own session
                    const migrationResult = await signalRepository.migrateSession(myPN, myLID);
                    logger.info({
                        ...migrationLogContext,
                        migrated: migrationResult?.migrated ?? null,
                        skipped: migrationResult?.skipped ?? null,
                        total: migrationResult?.total ?? null
                    }, 'WA2DC own LID session migration complete');
                    logger.info(migrationLogContext, 'Own LID session created successfully');`;

const boundedTcTokenPruneBefore = `    async function pruneExpiredTcTokens() {
        try {
            await tcTokenIndexLoaded;
            // Union with the persisted index picks up JIDs added by other layers
            // (history sync) without needing inter-module wiring.
            const persisted = await readTcTokenIndex(authState.keys);
            const allJids = new Set(tcTokenKnownJids);
            for (const jid of persisted)
                allJids.add(jid);
            if (!allJids.size)
                return;
            const jids = [...allJids];
            const allTokens = await authState.keys.get('tctoken', jids);
            const writes = {};
            const survivors = new Set();
            let mutated = 0;
            for (const jid of jids) {
                const entry = allTokens[jid];
                if (!entry) {
                    // Tracked but nothing in store — drop from index.
                    mutated++;
                    continue;
                }
                const hasPeerToken = !!entry.token?.length;
                const peerTokenExpired = hasPeerToken && isTcTokenExpired(entry.timestamp);
                const hasSenderTs = entry.senderTimestamp !== undefined;
                const senderTsExpired = hasSenderTs && isTcTokenExpired(entry.senderTimestamp);
                const keepPeerToken = hasPeerToken && !peerTokenExpired;
                const keepSenderTs = hasSenderTs && !senderTsExpired;
                if (!keepPeerToken && !keepSenderTs) {
                    writes[jid] = null;
                    mutated++;
                }
                else if (peerTokenExpired && keepSenderTs) {
                    writes[jid] = { token: Buffer.alloc(0), senderTimestamp: entry.senderTimestamp };
                    survivors.add(jid);
                    mutated++;
                }
                else {
                    survivors.add(jid);
                }
            }
            if (mutated === 0)
                return;
            await authState.keys.set({
                tctoken: {
                    ...writes,
                    [TC_TOKEN_INDEX_KEY]: {
                        token: Buffer.from(JSON.stringify([...survivors]))
                    }
                }
            });
            tcTokenKnownJids.clear();
            for (const jid of survivors)
                tcTokenKnownJids.add(jid);
            logger.debug({ mutated, remaining: survivors.size }, 'pruned expired tctokens');
        }
        catch (err) {
            logger.warn({ err: err?.message }, 'failed to prune expired tctokens');
        }
    }`;

const boundedTcTokenPruneAfter = `    const TC_TOKEN_PRUNE_BATCH_SIZE = 250;
    const TC_TOKEN_PRUNE_STARTUP_DEFER_MS = 60_000;
    const TC_TOKEN_PRUNE_STARTUP_DEFER_THRESHOLD = 2_000;
    let tcTokenPruneDeferred = false;
    async function pruneExpiredTcTokens() {
        try {
            await tcTokenIndexLoaded;
            // Union with the persisted index picks up JIDs added by other layers
            // (history sync) without needing inter-module wiring.
            const persisted = await readTcTokenIndex(authState.keys);
            const allJids = new Set(tcTokenKnownJids);
            for (const jid of persisted)
                allJids.add(jid);
            if (!allJids.size)
                return;
            const jids = [...allJids];
            logger.info({ count: jids.length, batchSize: TC_TOKEN_PRUNE_BATCH_SIZE }, 'starting bounded tctoken prune');
            const uptimeMs = typeof process?.uptime === 'function' ? process.uptime() * 1000 : TC_TOKEN_PRUNE_STARTUP_DEFER_MS;
            if (jids.length > TC_TOKEN_PRUNE_STARTUP_DEFER_THRESHOLD && uptimeMs < TC_TOKEN_PRUNE_STARTUP_DEFER_MS) {
                if (!tcTokenPruneDeferred) {
                    tcTokenPruneDeferred = true;
                    const delayMs = Math.max(1_000, TC_TOKEN_PRUNE_STARTUP_DEFER_MS - uptimeMs);
                    logger.warn({ count: jids.length, delayMs }, 'tctoken prune deferred during startup');
                    setTimeout(() => {
                        tcTokenPruneDeferred = false;
                        void pruneExpiredTcTokens();
                    }, delayMs).unref?.();
                }
                return;
            }
            const writes = {};
            const survivors = new Set();
            let mutated = 0;
            for (let offset = 0; offset < jids.length; offset += TC_TOKEN_PRUNE_BATCH_SIZE) {
                const batch = jids.slice(offset, offset + TC_TOKEN_PRUNE_BATCH_SIZE);
                const batchTokens = await authState.keys.get('tctoken', batch);
                for (const jid of batch) {
                    const entry = batchTokens[jid];
                    if (!entry) {
                        // Tracked but nothing in store — drop from index.
                        mutated++;
                        continue;
                    }
                    const hasPeerToken = !!entry.token?.length;
                    const peerTokenExpired = hasPeerToken && isTcTokenExpired(entry.timestamp);
                    const hasSenderTs = entry.senderTimestamp !== undefined;
                    const senderTsExpired = hasSenderTs && isTcTokenExpired(entry.senderTimestamp);
                    const keepPeerToken = hasPeerToken && !peerTokenExpired;
                    const keepSenderTs = hasSenderTs && !senderTsExpired;
                    if (!keepPeerToken && !keepSenderTs) {
                        writes[jid] = null;
                        mutated++;
                    }
                    else if (peerTokenExpired && keepSenderTs) {
                        writes[jid] = { token: Buffer.alloc(0), senderTimestamp: entry.senderTimestamp };
                        survivors.add(jid);
                        mutated++;
                    }
                    else {
                        survivors.add(jid);
                    }
                }
            }
            if (mutated === 0)
                return;
            await authState.keys.set({
                tctoken: {
                    ...writes,
                    [TC_TOKEN_INDEX_KEY]: {
                        token: Buffer.from(JSON.stringify([...survivors]))
                    }
                }
            });
            tcTokenKnownJids.clear();
            for (const jid of survivors)
                tcTokenKnownJids.add(jid);
            logger.debug({ mutated, remaining: survivors.size }, 'pruned expired tctokens');
        }
        catch (err) {
            logger.warn({ err: err?.message }, 'failed to prune expired tctokens');
        }
    }`;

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
	{
		purpose: "LID migration diagnostics",
		file: "lib/Socket/socket.js",
		before: ownLidMigrationBefore,
		after: ownLidMigrationAfter,
	},
	// WA2DC handles live_updates on the socket, including newsletter server IDs.
	{
		purpose: "newsletter live updates",
		file: "lib/Socket/messages-recv.js",
		before: `                default:
                    logger.warn({ node, child }, 'Unknown newsletter notification child');`,
		after: `                case 'live_updates':
                    break;
                default:
                    logger.warn({ node, child }, 'Unknown newsletter notification child');`,
	},
	// Retain ack-only processing for top-level statuses, live and offline.
	{
		purpose: "status acknowledgements",
		file: "lib/Socket/messages-recv.js",
		before: `    const handleStatus = async (node) => {
        const from = node.attrs.from;
        if (!from || (!isJidStatusBroadcast(from) && !isJidGroup(from) && !isJidNewsletter(from))) {
            await sendMessageAck(node, NACK_REASONS.ParsingError);
            return;
        }
        await handleMessage(node);
    };`,
		after: `    const handleStatus = async (node) => {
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
	if (version !== "7.3.1")
		throw new Error(
			`Baileys compatibility patch expects 7.3.1, found ${version}`,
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
