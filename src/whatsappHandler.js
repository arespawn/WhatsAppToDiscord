import { DisconnectReason } from "baileys";
import { calls } from "./calls/bridge.js";
import { createWhatsAppClient, getBaileysVersion } from "./clientFactories.js";
import groupMetadataCache from "./groupMetadataCache.js";
import { createGroupRefreshScheduler } from "./groupMetadataRefresh.js";
import { withPollSecret } from "./pollUtils.js";
import state from "./state.js";
import storage from "./storage.js";
import utils from "./utils.js";
import {
	clearBrowserProfileHealthyTimer,
	clearWhatsAppPairingCodeBrowserProfile,
	readStoredWhatsAppBrowserProfile,
	readWhatsAppPairingCodeBrowserProfile,
	resolveWhatsAppBrowserProfile,
	saveWhatsAppBrowserProfile,
	scheduleWhatsAppBrowserProfileHealthyMarker,
	selectWhatsAppBrowserProfile,
	serializeWhatsAppBrowserProfile,
	shouldResetWhatsAppAuthForBrowserProfile,
} from "./whatsapp/browserProfile.js";
import { migrateLegacyChats, registerContacts } from "./whatsapp/contacts.js";
import {
	groupRefreshLastRun,
	patchGroupMetadataForCache,
	refreshGroupMetadata,
} from "./whatsapp/groups.js";
import { registerIncomingMessages } from "./whatsapp/inbound.js";
import { patchSendMessageForLinkPreviews } from "./whatsapp/linkPreviews.js";
import {
	createStartupProbeBaileysLogger,
	formatDisconnectReason,
	logWhatsAppStartupMemoryProbe,
	shouldSyncWhatsAppHistoryMessage,
	summarizeDisconnectError,
} from "./whatsapp/logging.js";
import { registerMessageActions } from "./whatsapp/messageActions.js";
import { getStoredMessageWithJidFallback } from "./whatsapp/messageStore.js";
import { registerNewsletterEvents } from "./whatsapp/newsletterEvents.js";
import { registerNotifications } from "./whatsapp/notifications.js";
import { registerOutgoingMessages } from "./whatsapp/outbound.js";
import { createReactionEchoes } from "./whatsapp/reactionEchoes.js";
import {
	getBaileysStatusCode,
	getReconnectDelayMs,
	shouldResetPartialWhatsAppAuth,
} from "./whatsapp/reconnect.js";
import { sleep } from "./whatsapp/routing.js";
import {
	createSocketListeners,
	disposeSocketListeners,
} from "./whatsapp/socketListeners.js";

export { WHATSAPP_BROWSER_PROFILE_ENV } from "./contracts.js";

let authState;
let saveState;
let groupCachePruneInterval = null;
let currentWhatsAppBrowser = resolveWhatsAppBrowserProfile();
const connectToWhatsApp = async (retry = 1) => {
	const echoes = createReactionEchoes();
	const controlChannel = await utils.discord
		.getControlChannel()
		.catch(() => null);
	const { version } = await getBaileysVersion(authState?.creds);
	const sendControlMessage = async (message) => {
		if (!controlChannel || state.shutdownRequested) {
			return;
		}
		try {
			await controlChannel.send(message);
		} catch (err) {
			state.logger?.debug?.(
				{ err },
				"Failed to send WhatsApp status to control channel",
			);
		}
	};

	if (!groupCachePruneInterval) {
		groupCachePruneInterval = setInterval(
			() => {
				groupMetadataCache.prune();
				const cutoff = Date.now() - 30 * 1000;
				for (const [jid, lastRun] of groupRefreshLastRun) {
					if (lastRun <= cutoff) groupRefreshLastRun.delete(jid);
				}
			},
			60 * 60 * 1000,
		);
		if (typeof groupCachePruneInterval?.unref === "function") {
			groupCachePruneInterval.unref();
		}
	}

	logWhatsAppStartupMemoryProbe("before-whatsapp-socket-create", {
		browserProfile: serializeWhatsAppBrowserProfile(currentWhatsAppBrowser),
	});

	const client = createWhatsAppClient({
		...(version && { version }),
		printQRInTerminal: false,
		auth: authState,
		logger: createStartupProbeBaileysLogger(state.logger),
		markOnlineOnConnect: false,
		syncFullHistory: false,
		shouldSyncHistoryMessage: shouldSyncWhatsAppHistoryMessage,
		generateHighQualityLinkPreview: true,
		cachedGroupMetadata: async (jid) =>
			groupMetadataCache.get(utils.whatsapp.formatJid(jid)),
		getMessage: async (key) => {
			if (typeof key?.fromMe !== "boolean" || !key.remoteJid || !key.id)
				return null;
			// A group participant is not an alias for the chat that requested a retry.
			const stored = await getStoredMessageWithJidFallback({
				id: key.id,
				remoteJid: key.remoteJid,
			});
			return stored?.key?.fromMe === key.fromMe
				? withPollSecret(stored.message)
				: null;
		},
		browser: currentWhatsAppBrowser,
	});
	logWhatsAppStartupMemoryProbe("after-whatsapp-socket-create", {
		browserProfile: serializeWhatsAppBrowserProfile(currentWhatsAppBrowser),
	});
	// The official store binds writes to this socket’s claimed key store.
	client.authState ??= authState;
	state.waConnection = {
		browserProfile: serializeWhatsAppBrowserProfile(currentWhatsAppBrowser),
		connection: null,
		hasQr: false,
		qrAt: 0,
		registered: authState?.creds?.registered ?? null,
		updatedAt: Date.now(),
	};
	client.contacts = state.contacts;
	patchSendMessageForLinkPreviews(client);
	patchGroupMetadataForCache(client);
	const groupRefreshScheduler = createGroupRefreshScheduler({
		refreshFn: (jid) => refreshGroupMetadata(client, jid),
	});
	const credsListener = async () => {
		state.waConnection = {
			...(state.waConnection || {}),
			registered: authState?.creds?.registered ?? null,
		};
		try {
			await saveState?.();
		} catch {
			state.logger?.error(
				"Could not save WhatsApp credentials. Check storage before restarting.",
			);
		}
	};
	const { onEvent, onSocket } = createSocketListeners(client, () =>
		groupRefreshScheduler.clearAll(),
	);
	onEvent("creds.update", credsListener);

	onEvent("connection.update", async (update) => {
		try {
			if (update.connection === "close" || state.shutdownRequested)
				disposeSocketListeners(client);
			if (state.shutdownRequested) {
				return;
			}

			const { connection, lastDisconnect, qr } = update;
			const now = Date.now();
			const previousWaConnection = state.waConnection || {};
			const hasQr = Boolean(qr);
			const shouldClearQr =
				connection === "close" ||
				connection === "open" ||
				connection === "connecting";
			state.waConnection = {
				...previousWaConnection,
				browserProfile: serializeWhatsAppBrowserProfile(currentWhatsAppBrowser),
				...(connection ? { connection } : {}),
				hasQr: hasQr
					? true
					: shouldClearQr
						? false
						: Boolean(previousWaConnection.hasQr),
				qrWindow: hasQr
					? Symbol()
					: shouldClearQr
						? null
						: previousWaConnection.qrWindow,
				qrAt: hasQr ? now : shouldClearQr ? 0 : previousWaConnection.qrAt || 0,
				registered:
					authState?.creds?.registered ??
					previousWaConnection.registered ??
					null,
				updatedAt: now,
			};
			if (qr) {
				utils.whatsapp.sendQR(qr);
			}
			if (connection === "close") {
				void calls.detach(client);
				clearBrowserProfileHealthyTimer();

				groupMetadataCache.clear();
				const error = lastDisconnect?.error;
				const statusCode = getBaileysStatusCode(error);
				// Baileys also uses badSession as a fallback for uncoded stream errors.
				const missedStatusAck =
					statusCode === DisconnectReason.badSession &&
					error?.data?.tag === "ack" &&
					error.data.attrs?.class === "status";
				state.logger.warn(
					{
						disconnect: summarizeDisconnectError(lastDisconnect?.error),
					},
					"WhatsApp connection closed.",
				);
				if (
					shouldResetPartialWhatsAppAuth({
						creds: client.authState?.creds || authState?.creds,
						error: lastDisconnect?.error,
					})
				) {
					await sendControlMessage(
						"WhatsApp pairing ended with a stale partial session. WA2DC cleared the WhatsApp auth state; scan the next fresh QR code or request a fresh pairing code.",
					);
					await utils.whatsapp.deleteSession();
					await actions.start(true);
					return;
				}
				if (
					statusCode === DisconnectReason.forbidden ||
					statusCode === DisconnectReason.multideviceMismatch
				) {
					await sendControlMessage(
						`WhatsApp refused this session (${statusCode}). Check the linked device before restarting. Your session was kept.`,
					);
					return;
				}
				if (statusCode === DisconnectReason.loggedOut) {
					await sendControlMessage(
						"WhatsApp session invalid. Please rescan the QR code.",
					);
					await utils.whatsapp.deleteSession();
					await actions.start(true);
					return;
				}
				if (statusCode === DisconnectReason.restartRequired) {
					await Promise.resolve(saveState?.()).catch((err) => {
						state.logger?.warn(
							{ err },
							"Failed to save WhatsApp creds before restartRequired reconnect.",
						);
					});
					await sendControlMessage(
						"WhatsApp pairing restart requested. Reconnecting with the saved session...",
					);
					if (!state.shutdownRequested) {
						await connectToWhatsApp(1);
					}
					return;
				}
				if (statusCode === DisconnectReason.connectionReplaced) {
					await sendControlMessage(
						"Another socket took over this WhatsApp account. Stop the other client before restarting WA2DC.",
					);
					return;
				}
				const delayMs = getReconnectDelayMs(retry);
				const humanReason = missedStatusAck
					? "missed status acknowledgment"
					: formatDisconnectReason(statusCode);
				if (delayMs === 0) {
					await sendControlMessage(
						`WhatsApp connection failed (${humanReason}). Trying to reconnect! Retry #${retry}`,
					);
				} else {
					const delaySeconds = Math.round(delayMs / 1000);
					await sendControlMessage(
						`WhatsApp connection failed (${humanReason}). Waiting ${delaySeconds} seconds before trying to reconnect! Retry #${retry}.`,
					);
					await sleep(delayMs);
				}
				if (!state.shutdownRequested) {
					await connectToWhatsApp(retry + 1);
				}
				return;
			} else if (connection === "open") {
				state.waClient = client;
				calls.attach(client);

				retry = 1;
				logWhatsAppStartupMemoryProbe("after-connection-update-open", {
					browserProfile: serializeWhatsAppBrowserProfile(
						currentWhatsAppBrowser,
					),
				});
				await saveWhatsAppBrowserProfile(currentWhatsAppBrowser).catch(
					(err) => {
						state.logger?.warn(
							{ err },
							"Failed to persist WhatsApp browser profile.",
						);
					},
				);
				await clearWhatsAppPairingCodeBrowserProfile().catch((err) => {
					state.logger?.warn(
						{ err },
						"Failed to clear WhatsApp pairing-code browser profile.",
					);
				});
				scheduleWhatsAppBrowserProfileHealthyMarker(currentWhatsAppBrowser);
				await sendControlMessage("WhatsApp connection successfully opened!");

				try {
					await migrateLegacyChats(client);
				} catch (err) {
					state.logger?.error(err);
				}
			}
		} catch (err) {
			state.logger?.warn(
				{ err },
				"Failed to handle WhatsApp connection.update",
			);
		}
	});
	const session = { client, onEvent, onSocket, echoes, groupRefreshScheduler };
	registerContacts(session);
	registerIncomingMessages(session);
	registerNotifications(session);
	registerNewsletterEvents(session);
	registerOutgoingMessages(session);
	registerMessageActions(session);
	return client;
};

const actions = {
	dispose: disposeSocketListeners,
	async start() {
		let baileyState = await storage.whatsappAuth();
		let storedBrowserProfile = await readStoredWhatsAppBrowserProfile();
		let pairingCodeBrowserProfile =
			await readWhatsAppPairingCodeBrowserProfile();
		currentWhatsAppBrowser = selectWhatsAppBrowserProfile({
			creds: baileyState.state?.creds,
			pairingCodeProfile: pairingCodeBrowserProfile,
			storedProfile: storedBrowserProfile,
		});
		const currentBrowserProfile = serializeWhatsAppBrowserProfile(
			currentWhatsAppBrowser,
		);
		if (
			shouldResetWhatsAppAuthForBrowserProfile({
				creds: baileyState.state?.creds,
				storedProfile: storedBrowserProfile,
				currentProfile: currentBrowserProfile,
			})
		) {
			state.logger?.warn(
				{
					storedBrowserProfile,
					currentBrowserProfile,
				},
				"WhatsApp browser profile changed; clearing WhatsApp auth state for a fresh pairing.",
			);
			await utils.whatsapp.deleteSession();
			await utils.discord
				.getControlChannel()
				.then((channel) =>
					channel?.send?.(
						"WhatsApp browser profile changed in this update, so the saved WhatsApp session was reset. Please scan the new QR code or use `/bot pair` to pair again.",
					),
				)
				.catch((err) => {
					state.logger?.debug?.(
						{ err },
						"Failed to send WhatsApp browser profile reset notice.",
					);
				});
			baileyState = await storage.whatsappAuth();
			storedBrowserProfile = await readStoredWhatsAppBrowserProfile();
			pairingCodeBrowserProfile = await readWhatsAppPairingCodeBrowserProfile();
			currentWhatsAppBrowser = selectWhatsAppBrowserProfile({
				creds: baileyState.state?.creds,
				pairingCodeProfile: pairingCodeBrowserProfile,
				storedProfile: storedBrowserProfile,
			});
		}
		authState = baileyState.state;
		saveState = baileyState.saveCreds;
		state.waClient = await connectToWhatsApp();
	},
};

export { connectToWhatsApp };
export default actions;
export {
	isWhatsAppBrowserProfile,
	PAIRING_CODE_BROWSER_PROFILE,
	resolveWhatsAppBrowserProfile,
	saveWhatsAppPairingCodeBrowserProfile,
	selectWhatsAppBrowserProfile,
	serializeWhatsAppBrowserProfile,
	shouldResetWhatsAppAuthForBrowserProfile,
} from "./whatsapp/browserProfile.js";
export { isPartialUnregisteredWhatsAppAuth } from "./whatsapp/reconnect.js";
