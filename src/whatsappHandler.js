import { DisconnectReason } from "baileys";
import { calls } from "./calls/bridge.js";
import { createWhatsAppClient, getBaileysVersion } from "./clientFactories.js";
import groupMetadataCache from "./groupMetadataCache.js";
import { createGroupRefreshScheduler } from "./groupMetadataRefresh.js";
import { directUser } from "./internal/directUser.js";
import { week } from "./persistence/messageCodec.js";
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
import { createDeliveryWarnings } from "./whatsapp/deliveryWarnings.js";
import { createGroupRefresh } from "./whatsapp/groups.js";
import { registerIncomingMessages } from "./whatsapp/inbound.js";
import { patchSendMessageForLinkPreviews } from "./whatsapp/linkPreviews.js";
import {
	createStartupProbeBaileysLogger,
	formatDisconnectReason,
	logWhatsAppStartupMemoryProbe,
	shouldSyncWhatsAppHistoryMessage,
} from "./whatsapp/logging.js";
import { registerMessageActions } from "./whatsapp/messageActions.js";
import { getStoredMessageWithJidFallback } from "./whatsapp/messageStore.js";
import { registerNewsletterEvents } from "./whatsapp/newsletterEvents.js";
import { registerNotifications } from "./whatsapp/notifications.js";
import { registerOutgoingMessages } from "./whatsapp/outbound.js";
import { createReactionEchoes } from "./whatsapp/reactionEchoes.js";
import {
	getBaileysStatusCode,
	isLocalStorageFailure,
	reconnectDelay,
	shouldResetPartialWhatsAppAuth,
} from "./whatsapp/reconnect.js";
import {
	createSocketListeners,
	disposeSocketListeners,
} from "./whatsapp/socketListeners.js";
import { clearNewsletterSubscriptions } from "./whatsapp/subscriptions.js";

export { WHATSAPP_BROWSER_PROFILE_ENV } from "./contracts.js";

const stops = new WeakMap();

// All exit paths share the same promise. A second Baileys destroy() call
// does not wait for the full cleanup started by the first one.
export async function destroyWhatsApp(client = state.waClient) {
	return stops.get(client)?.() ?? true;
}
let groupCachePruneInterval = null;
const connectToWhatsApp = async (
	{ state: authState, saveCreds } = {},
	currentWhatsAppBrowser = resolveWhatsAppBrowserProfile(),
) => {
	const echoes = createReactionEchoes();
	const controlChannel = await utils.discord
		.getControlChannel()
		.catch(() => null);
	const { version } = await getBaileysVersion(authState?.creds);
	if (state.shutdownRequested) return;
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
			() => groupMetadataCache.prune(),
			60 * 60 * 1000,
		);
		if (typeof groupCachePruneInterval?.unref === "function") {
			groupCachePruneInterval.unref();
		}
	}

	logWhatsAppStartupMemoryProbe("before-whatsapp-socket-create", {
		browserProfile: serializeWhatsAppBrowserProfile(currentWhatsAppBrowser),
	});

	let stopping = false;
	let failed = false;
	let generation = 0;
	const current = () =>
		!stopping &&
		!failed &&
		!state.shutdownRequested &&
		state.waClient === client;
	const client = createWhatsAppClient({
		autoConnect: false,
		recentMessageCache: { maxMessages: 256, ttlMs: week },
		detectGroupDistributionMismatch: true,
		reconnect(context) {
			if (!current()) return false;
			const delay = reconnectDelay(context, client.authState?.creds);
			if (delay !== false) {
				const code = context.statusCode ?? getBaileysStatusCode(context.error);
				void sendControlMessage(
					code === DisconnectReason.restartRequired && context.attempt === 1
						? "WhatsApp pairing restart requested. Reconnecting with the saved session..."
						: `WhatsApp connection failed (${formatDisconnectReason(code)}). Reconnecting in ${Math.ceil(delay / 1000)}s (attempt ${context.attempt}).`,
				);
			}
			return delay;
		},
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
				return undefined;
			// A group participant is not an alias for the chat that requested a retry.
			const stored = await getStoredMessageWithJidFallback({
				id: key.id,
				fromMe: key.fromMe,
				remoteJid: key.remoteJid,
			});
			if (
				key.remoteJid === "status@broadcast" &&
				key.fromMe &&
				(!directUser(key.participant) ||
					!Array.isArray(stored?.statusJidList) ||
					!stored.statusJidList.includes(key.participant))
			)
				return undefined;
			return stored?.key?.fromMe === key.fromMe
				? withPollSecret(stored.message)
				: undefined;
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
	const groupRefreshScheduler = createGroupRefreshScheduler({
		refreshFn: createGroupRefresh(client),
	});
	const deliveryWarnings = createDeliveryWarnings(client, current);
	const { onEvent, onSocket } = createSocketListeners(client, () => {
		groupRefreshScheduler.clearAll();
		deliveryWarnings.clear();
	});
	const pendingSaves = new Set();
	const storageFailure = () => {
		if (failed) return;
		failed = true;
		const message =
			"WhatsApp stopped because local credentials could not be saved. Check storage before restarting.";
		state.logger?.error(message);
		void sendControlMessage(message);
	};
	const save = async () => {
		if (failed) return;
		try {
			await saveCreds?.();
		} catch {
			storageFailure();
		}
	};
	const drain = async () => {
		while (pendingSaves.size) await Promise.all(pendingSaves);
	};
	let closing;
	const stop = () => {
		if (closing) return closing;
		stopping = true;
		closing = (async () => {
			try {
				const [socket, voice] = await Promise.allSettled([
					client.destroy(),
					calls.detach(client),
				]);
				await drain();
				if (socket.status === "rejected" || voice.status === "rejected") {
					state.logger?.error(
						"Could not finish WhatsApp shutdown. Check the session before restarting.",
					);
					return false;
				}
				if (state.shutdownRequested) await save();
				return !failed;
			} finally {
				disposeSocketListeners(client);
				if (state.waClient === client) {
					state.waClient = null;
					state.waConnection = {
						...state.waConnection,
						connection: "close",
						hasQr: false,
						qrAt: 0,
						qrWindow: null,
					};
				}
			}
		})();
		return closing;
	};
	stops.set(client, stop);
	onEvent("creds.update", () => {
		if (client === state.waClient)
			state.waConnection.registered =
				client.authState?.creds?.registered ?? null;
		const pending = save();
		pendingSaves.add(pending);
		void pending.then(() => {
			pendingSaves.delete(pending);
			if (failed && !stopping) void stop().catch(storageFailure);
		});
	});

	// Runs before the close event and the synchronous native retry policy.
	client.registerConnectionEndHandler(async (error) => {
		generation++;
		groupRefreshScheduler.clearAll();
		clearNewsletterSubscriptions(client);
		if (state.waClient === client) {
			clearBrowserProfileHealthyTimer();
			groupMetadataCache.clear();
		}
		if (isLocalStorageFailure(error)) storageFailure();
		await drain();
		if (
			!stopping &&
			getBaileysStatusCode(error) === DisconnectReason.restartRequired
		)
			await save();
	});
	client.registerSocketEndHandler(async (error) => {
		// The auth store can end a socket directly on loss of its claim.
		if (!stopping) {
			stopping = true;
			if (getBaileysStatusCode(error) === DisconnectReason.connectionReplaced)
				void sendControlMessage(
					"Another socket took over this WhatsApp account. Stop the other client before restarting WA2DC.",
				);
			else storageFailure();
			await calls.detach(client);
			disposeSocketListeners(client);
			if (state.waClient === client) state.waClient = null;
		}
		await drain();
	});

	onEvent("connection.update", async (update) => {
		try {
			if (stopping || client !== state.waClient || state.shutdownRequested) {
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
				const error = lastDisconnect?.error;
				const statusCode = getBaileysStatusCode(error);
				state.logger?.warn({ statusCode }, "WhatsApp connection closed.");
				if (isLocalStorageFailure(error)) storageFailure();
				if (failed) {
					await stop();
					return;
				}
				const partial = shouldResetPartialWhatsAppAuth({
					creds: client.authState?.creds,
					error,
				});
				const logout = statusCode === DisconnectReason.loggedOut;
				if (partial || logout) {
					if (!(await stop()) || state.shutdownRequested) return;
					await utils.whatsapp.deleteSession();
					if (state.shutdownRequested) return;
					void sendControlMessage(
						partial
							? "WhatsApp pairing ended with a stale partial session. WA2DC cleared the WhatsApp auth state; scan the next fresh QR code or request a fresh pairing code."
							: "WhatsApp session invalid. Please rescan the QR code.",
					);
					await actions.start();
					return;
				}
				if (
					statusCode === DisconnectReason.forbidden ||
					statusCode === DisconnectReason.multideviceMismatch
				) {
					void sendControlMessage(
						`WhatsApp refused this session (${statusCode}). Check the linked device before restarting. Your session was kept.`,
					);
					await stop();
				} else if (statusCode === DisconnectReason.connectionReplaced) {
					void sendControlMessage(
						"Another socket took over this WhatsApp account. Stop the other client before restarting WA2DC.",
					);
					await stop();
				} else {
					await calls.disconnected(client);
				}
				return;
			} else if (connection === "open") {
				const opened = generation;
				calls.attach(client);
				logWhatsAppStartupMemoryProbe("after-connection-update-open", {
					browserProfile: serializeWhatsAppBrowserProfile(
						currentWhatsAppBrowser,
					),
				});
				try {
					await saveWhatsAppBrowserProfile(currentWhatsAppBrowser);
					if (!current() || generation !== opened) return;
					await clearWhatsAppPairingCodeBrowserProfile();
				} catch {
					storageFailure();
					await stop();
					return;
				}
				if (!current() || generation !== opened) return;
				scheduleWhatsAppBrowserProfileHealthyMarker(currentWhatsAppBrowser);
				await sendControlMessage("WhatsApp connection successfully opened!");

				if (!current() || generation !== opened) return;
				try {
					await migrateLegacyChats(client);
				} catch (err) {
					state.logger?.error(err);
				}
			}
		} catch {
			state.logger?.error(
				"Could not complete the WhatsApp connection update. Check local storage before restarting.",
			);
		}
	});
	const session = {
		client,
		onEvent,
		onSocket,
		echoes,
		groupRefreshScheduler,
		deliveryWarnings,
	};
	registerContacts(session);
	registerIncomingMessages(session);
	registerNotifications(session);
	registerNewsletterEvents(session);
	registerOutgoingMessages(session);
	registerMessageActions(session);
	// connect() resolves only after login. Publish first so /bot pair works.
	state.waClient = client;
	void client.connect().catch(() => {
		if (!current()) return;
		void sendControlMessage(
			"WhatsApp could not connect. Check the pairing window and restart WA2DC.",
		);
		void stop().catch(storageFailure);
	});
	return client;
};

async function startSession() {
	let baileyState = await storage.whatsappAuth();
	let storedBrowserProfile = await readStoredWhatsAppBrowserProfile();
	let pairingCodeBrowserProfile = await readWhatsAppPairingCodeBrowserProfile();
	let currentWhatsAppBrowser = selectWhatsAppBrowserProfile({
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
		if (state.shutdownRequested) return;
		baileyState = await storage.whatsappAuth();
		storedBrowserProfile = await readStoredWhatsAppBrowserProfile();
		pairingCodeBrowserProfile = await readWhatsAppPairingCodeBrowserProfile();
		currentWhatsAppBrowser = selectWhatsAppBrowserProfile({
			creds: baileyState.state?.creds,
			pairingCodeProfile: pairingCodeBrowserProfile,
			storedProfile: storedBrowserProfile,
		});
	}
	return connectToWhatsApp(baileyState, currentWhatsAppBrowser);
}

let starting;
const actions = {
	destroy: destroyWhatsApp,
	async start() {
		if (state.shutdownRequested) return;
		if (state.waClient && stops.has(state.waClient)) return state.waClient;
		starting ??= startSession().finally(() => {
			starting = null;
		});
		return starting;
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
