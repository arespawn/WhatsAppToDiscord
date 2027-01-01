import { createHash, randomUUID } from "node:crypto";
import { PermissionFlagsBits as P } from "discord.js";
import { getChatTargetChannelId } from "../chatLinks.js";
import { directUser, localAlias } from "../internal/directUser.js";
import state from "../state.js";
import utils from "../utils.js";
import { bridgeAudio, loadVoiceRuntime } from "./audio.js";
import { card, confirmDecline } from "./controls.js";
import { callEnded, logCall, observeCall } from "./diagnostics.js";
import { createRelayDialer } from "./relay.js";
import { sendMissedReply } from "./replies.js";
import {
	canControl,
	canRead,
	createRoom,
	deleteRoom,
	invite,
	moveOrLink,
	recoverRooms,
} from "./room.js";
import { playGreeting, recordMessage } from "./voicemail.js";

const direct = (jid) =>
	utils.whatsapp.isPhoneJid(jid) || utils.whatsapp.isLidJid(jid);
const warn = () => state.logger?.warn?.("WhatsApp call operation failed");
const safe = (promise) => void promise.catch(warn);
const linkKey = (jid) =>
	createHash("sha256").update(jid).digest("hex").slice(0, 16);
const config = () => state.settings.Calls;
const permitted = () =>
	!state.shutdownRequested && state.settings.oneWay === "bidirectional";
const eligible = () =>
	permitted() &&
	(config().enabled || config().receptionist || config().reply !== "off");
const allowed = (jid, alt) =>
	direct(jid) && utils.whatsapp.inWhitelist({ chatId: jid, remoteJidAlt: alt });

// baileys-voip's learnIdentity can write an offer's claims before "incoming".
// Suppress both writes only for the call manager. Normal Baileys sync and
// encryption keep the original repository and its session lifecycle.
function callManagerSocket(socket) {
	const repository = socket.signalRepository;
	const view = Object.create(socket);
	view.signalRepository = {
		...repository,
		lidMapping: {
			getPNForLID: (...args) => repository.lidMapping.getPNForLID(...args),
			getLIDForPN: (...args) => repository.lidMapping.getLIDForPN(...args),
			async storeLIDPNMappings() {},
		},
		async migrateSession() {},
	};
	return view;
}

let nextSequence = 0;
const sessionFor = (jid, target, offer = null) => ({
	sequence: ++nextSequence,
	jid,
	target,
	offer,
	token: `${randomUUID()}.${linkKey(jid)}`,
	name: utils.whatsapp.jidToChannelName(jid, offer?.name),
	phase: offer ? "ringing" : "waiting",
	invited: new Set(),
	participants: new Set(),
	updates: Promise.resolve(),
	received: Date.now(),
});

export class CallBridge {
	constructor({
		runtime = loadVoiceRuntime,
		openRoom = createRoom,
		removeRoom = deleteRoom,
		connectAudio = bridgeAudio,
		greet = playGreeting,
	} = {}) {
		this.greet = greet;
		this.resolving = new Map();
		this.unanswered = new Map();
		this.runtime = runtime;
		this.openRoom = openRoom;
		this.removeRoom = removeRoom;
		this.connectAudio = connectAudio;
	}
	attach(socket) {
		if (this.socket !== socket) {
			safe(this.detach());
			this.socket = socket;
		}
		this.connected = true;
		if (!eligible() || this.manager) return;
		try {
			this.media = this.runtime();
			const { voip } = this.media;
			const manager = voip.createCallManager(callManagerSocket(socket), {
				dialRelay: createRelayDialer(voip, this, socket, this.media.transport),
			});
			this.engineIssue = null;
			this.manager = manager;
			manager.on("error", () =>
				state.logger?.warn?.("WhatsApp call manager reported an error."),
			);
			manager.ready?.catch(() => {
				if (this.manager !== manager) return;
				this.manager = null;
				this.engineIssue =
					"Could not initialize baileys-voip. Check the runtime and restart.";
				state.logger?.warn?.(this.engineIssue);
				safe(manager.destroy());
			});
			manager.on("incoming", (offer) => safe(this.incoming(offer, manager)));
			manager.on("missed", (id, reason) =>
				this.notice(
					manager,
					id,
					reason === "offline" ? "Offline" : "Missed call",
					reason !== "offline",
				),
			);
			manager.on("endedElsewhere", (id, outcome) =>
				this.notice(
					manager,
					id,
					outcome === "accepted"
						? "Answered on another device"
						: "Declined on another device",
					outcome === "rejected",
				),
			);
		} catch (error) {
			this.engineIssue = error.runtimePackage
				? "Cannot load " +
					error.runtimePackage +
					". Check the runtime and restart."
				: "Call engine initialization failed. Check the runtime and restart.";
			state.logger?.warn?.(this.engineIssue);
		}
	}
	clearPendingOffers() {
		this.resolving.clear();
		for (const session of this.unanswered.values())
			clearTimeout(session.missedTimer);
		this.unanswered.clear();
	}
	// The VoIP manager owns one stanza handler on the logical socket. It
	// observes connection loss itself, but Discord resources are ours.
	async disconnected(socket) {
		if (socket !== this.socket) return;
		this.connected = false;
		this.clearPendingOffers();
		await this.finish(this.current, "Disconnected");
	}
	async detach(socket = this.socket) {
		if (socket !== this.socket) return;
		const manager = this.manager;
		this.connected = false;
		this.socket = null;
		this.manager = null;
		this.clearPendingOffers();
		await Promise.allSettled([
			this.finish(this.current, "Disconnected"),
			manager?.destroy(),
		]);
	}
	async refresh() {
		const socket = this.socket;
		if (!socket) return;
		if (!eligible()) {
			const manager = this.manager;
			this.manager = null;
			this.clearPendingOffers();
			await Promise.allSettled([
				this.finish(this.current, "Calling disabled"),
				manager?.destroy(),
			]);
			return;
		}
		if (!this.connected) return;
		this.attach(socket);
		const s = this.current;
		if (s?.phase === "voicemail" && !config().receptionist)
			return this.finish(s, "Voicemail disabled");
		this.reconcile();
		if (this.current && s?.offer && ["ringing", "waiting"].includes(s.phase)) {
			this.schedule(s);
			await this.display(s);
		}
	}
	async recover(guild) {
		if (guild) await recoverRooms(guild, this.current?.room?.id);
	}
	handles(socket, call) {
		return (
			this.socket === socket &&
			this.manager &&
			eligible() &&
			!call.isGroup &&
			!call.isVoiceChat &&
			!call.offline &&
			direct(utils.whatsapp.formatJid(call.from || call.chatId))
		);
	}
	valid(s) {
		return this.current === s && this.routable(s);
	}
	routable(s) {
		return (
			eligible() &&
			allowed(s.jid, s.alt) &&
			s.target.guild.id === state.settings.GuildID &&
			getChatTargetChannelId(state.chats[s.jid]) === s.target.id
		);
	}
	async incoming(offer, manager) {
		if (
			!this.connected ||
			manager !== this.manager ||
			offer.isGroup ||
			offer.isVoiceChat ||
			!eligible()
		)
			return;
		if (
			this.unanswered.has(offer.id) ||
			this.resolving.has(offer.id) ||
			this.current?.offer?.id === offer.id
		)
			return;
		const pending = { received: Date.now(), manager };
		this.resolving.set(offer.id, pending);
		try {
			await this.resolveOffer(offer, manager, pending);
		} finally {
			if (this.resolving.get(offer.id) === pending)
				this.resolving.delete(offer.id);
		}
	}
	async resolveOffer(offer, manager, pending) {
		const sender = directUser(offer.from);
		if (!sender) return;
		const alias = await localAlias(this.socket, sender);
		const jid = utils.whatsapp.resolveKnownJid(sender, alias);
		const alt = jid === sender ? alias : sender;
		if (
			!allowed(jid, alt) ||
			!eligible() ||
			this.manager !== manager ||
			this.resolving.get(offer.id) !== pending
		)
			return;
		await utils.discord.getOrCreateChannel(jid);
		const target = await utils.discord.getChannel(
			getChatTargetChannelId(state.chats[jid]),
		);
		if (
			!target ||
			target.guild.id !== state.settings.GuildID ||
			!eligible() ||
			this.manager !== manager ||
			this.resolving.get(offer.id) !== pending ||
			!allowed(jid, alt)
		)
			return;
		if (this.current?.offer?.id === offer.id) return;
		const s = sessionFor(jid, target, offer);
		s.alt = alt;
		s.received = pending.received;
		if (pending.notice) {
			s.phase = "done";
			s.status = pending.notice.status;
			if (pending.notice.reply) this.reply(s);
			await this.display(s);
			return;
		}
		if (!manager.ringing.has(offer.id)) return;
		if (this.current) {
			this.watchMissed(s);
			await target.send(
				"Incoming WhatsApp call while the bridge is busy. Answer on your phone.",
			);
			return;
		}

		this.current = s;
		this.schedule(s);
		await this.display(s);
	}
	schedule(s) {
		clearTimeout(s.timer);
		s.deadline =
			s.received +
			(s.offer ? (config().receptionist ? config().ringSeconds : 75) : 45) *
				1000;
		s.timer = setTimeout(
			() => safe(this.expire(s)),
			Math.max(0, s.deadline - Date.now()),
		);
	}
	async expire(s) {
		if (this.current !== s || !["waiting", "ringing"].includes(s.phase)) return;
		if (
			s.offer &&
			config().receptionist &&
			this.valid(s) &&
			this.manager?.ringing.has(s.offer.id)
		)
			return this.voicemail(s);
		await this.finish(s, s.offer ? "No answer in Discord" : "Cancelled");
	}
	reply(s) {
		if (!s.offer || !this.routable(s) || config().reply === "off") return;
		if (s.voicemailFailed && !config().receptionist) return;
		const sending = sendMissedReply(this.socket, s, config());
		if (!s.voicemailFailed) return safe(sending);
		safe(
			sending.then(
				(sent) =>
					logCall(
						s,
						sent ? "voicemailFallbackSent" : "voicemailFallbackSkipped",
					),
				() => logCall(s, "voicemailFallbackFailed"),
			),
		);
	}
	watchMissed(s) {
		if (!this.validOffer(s) || config().reply === "off") return;
		const id = s.offer.id;
		this.unanswered.set(id, s);
		s.missedTimer = setTimeout(() => {
			if (this.unanswered.get(id) === s) this.unanswered.delete(id);
		}, 75000).unref();
	}
	validOffer(s) {
		return s.offer && this.manager?.ringing.has(s.offer.id) && this.routable(s);
	}
	notice(manager, id, status, reply = false) {
		if (!this.connected || manager !== this.manager) return;
		const waiting = this.unanswered.get(id);
		if (waiting) {
			clearTimeout(waiting.missedTimer);
			this.unanswered.delete(id);
			if (reply) this.reply(waiting);
			return;
		}
		const pending = this.resolving.get(id);
		if (pending?.manager === manager) pending.notice = { status, reply };
		const s = this.current;
		if (
			this.manager === manager &&
			s?.offer?.id === id &&
			s.phase === "voicemail" &&
			!s.call
		) {
			if (reply) this.reply(s);
			safe(this.finish(s, status));
			return;
		}
		if (
			this.manager !== manager ||
			s?.offer?.id !== id ||
			!["ringing", "waiting", "declining", "connecting"].includes(s.phase)
		)
			return;
		if (reply && s.phase !== "connecting") this.reply(s);
		safe(this.finish(s, status));
	}
	display(s) {
		const update = async () => {
			if (s.target.id !== getChatTargetChannelId(state.chats[s.jid])) return;
			const payload = card(s, config());
			if (s.message) await s.message.edit(payload);
			else s.message = await s.target.send(payload);
		};
		s.updates = s.updates.then(update).catch(warn);
		return s.updates;
	}
	async dial(interaction, key) {
		const target = interaction.channel;
		const candidates = utils.discord.channelIdToJids(target.id);
		const jid = candidates[0];
		if (!permitted() || !config().enabled || !this.connected)
			return "Calling is off or WhatsApp is disconnected.";
		if (!this.manager)
			return "The call engine is unavailable. Check /calls status in the control channel.";
		if (
			candidates.length !== 1 ||
			!allowed(jid) ||
			target.guild.id !== state.settings.GuildID ||
			(key && key !== linkKey(jid))
		)
			return "Use a linked WhatsApp direct chat.";
		const member = interaction.member;
		if (!canRead(target, member) || !canControl(config(), member))
			return "You don’t have permission to place calls here.";
		if (this.current) return "Another call is in progress.";
		const s = sessionFor(jid, target);
		this.current = s;
		this.schedule(s);
		return this.claim(s, member);
	}
	async action(interaction, action, token) {
		if (action === "callback")
			return this.dial(interaction, token.split(".")[1]);
		const s = this.current;
		if (
			!s ||
			s.token !== token ||
			interaction.channelId !== s.target.id ||
			!this.valid(s)
		)
			return "This call is no longer available.";
		const member = interaction.member;
		if (!canRead(s.target, member))
			return "You no longer have access to this conversation.";
		if (action === "join" && s.phase === "active") {
			await invite(s.room, member);
			if (!this.valid(s) || s.phase !== "active" || !canRead(s.target, member))
				return "Call unavailable.";
			s.invited.add(member.id);
			return moveOrLink(s.room, member);
		}
		if (!canControl(config(), member))
			return "Only configured operators can manage calls.";
		if (action === "hangup" && s.controller === member.id) {
			const cancel = s.phase === "waiting" && s.offer;
			if (cancel) {
				s.phase = "ringing";
				s.controller = null;
				await this.closeRoom(s);
				await this.display(s);
				return "Released the call. WhatsApp is still ringing.";
			}
			await this.finish(s, "Call ended");
			return "Call ended.";
		}
		if (s.phase !== "ringing" || !this.manager.ringing.has(s.offer.id))
			return "This action is no longer available.";
		if (action === "mail" && config().receptionist) {
			safe(this.voicemail(s));
			return "Sending to voicemail.";
		}
		if (!config().enabled) return "Live calling is disabled.";
		if (action === "decline") return confirmDecline(token);
		if (action === "confirm") {
			s.phase = "declining";
			try {
				await s.offer.reject();
				if (this.current === s) this.reply(s);
				await this.finish(s, "Declined");
				return "Declined on all devices.";
			} catch {
				await this.finish(s, "Couldn’t decline");
				return "Couldn’t decline. Check WhatsApp.";
			}
		}
		if (action === "answer") return this.claim(s, member);
		return "This action is no longer available.";
	}
	async voicemailFailed(s, reason) {
		if (this.current !== s) return;
		if (!this.routable(s) || !config().receptionist)
			return this.finish(s, "Voicemail stopped");
		// Only use our own fixed reasons. Engine errors can contain relay credentials.
		s.failure = reason;
		s.voicemailFailed = true;
		logCall(s, "voicemailFailed");
		if (!s.pickupStarted) this.watchMissed(s);
		else this.reply(s);
		return this.finish(s, `Voicemail unavailable. ${reason}`);
	}
	async voicemail(s) {
		if (
			!this.valid(s) ||
			!config().receptionist ||
			!["waiting", "ringing"].includes(s.phase)
		)
			return;
		s.phase = "voicemail";
		clearTimeout(s.timer);
		s.controller = null;
		s.status = "Connecting to voicemail…";
		s.abort = new AbortController();
		const { signal } = s.abort;
		let failure = "Couldn’t prepare the Discord channel";
		let activation;
		try {
			await this.closeRoom(s);
			await this.display(s);
			const bot = s.target.guild.members.me;
			if (
				!s.message ||
				!bot ||
				!s.target
					.permissionsFor(bot)
					?.has([
						P.ViewChannel,
						P.AttachFiles,
						s.target.isThread?.() ? P.SendMessagesInThreads : P.SendMessages,
					]) ||
				state.settings.DiscordFileSizeLimit < 32044
			) {
				return this.voicemailFailed(
					s,
					"Check Discord attachment permissions and the file size limit.",
				);
			}
			if (
				!this.valid(s) ||
				!config().receptionist ||
				!this.manager?.ringing.has(s.offer.id)
			)
				return this.finish(s, "Missed call");
			failure = "Couldn’t answer the WhatsApp call";
			s.pickupStarted = true;
			s.timer = setTimeout(() => {
				safe(
					this.voicemailFailed(s, s.failure ?? "WhatsApp call setup timed out"),
				);
			}, 30000);
			const call = await s.offer.accept({ video: false });
			clearTimeout(s.timer);
			if (this.current !== s) return call.hangup();
			s.call = call;
			if (!this.valid(s) || !config().receptionist)
				return this.finish(s, "Voicemail stopped");
			observeCall(s, call);
			call.once("ended", (_, final) => {
				if (final?.endReason?.by === "media")
					s.failure ??= "WhatsApp media connection lost";
				s.abort.abort();
			});
			if (call.state?.status === "ended") {
				if (s.failure || call.state.endReason?.by === "media")
					return this.voicemailFailed(
						s,
						s.failure ?? "WhatsApp media connection lost",
					);
				return this.finish(s, "Call ended");
			}
			failure = "WhatsApp audio failed to connect";
			activation = AbortSignal.timeout(30000);
			const { voip } = this.media;
			await voip.entersState(
				call,
				voip.CallStatus.Active,
				AbortSignal.any([signal, activation]),
			);
			activation = null;
			if (signal.aborted && s.failure)
				return this.voicemailFailed(s, s.failure);
			if (signal.aborted || !this.valid(s)) return this.finish(s, "Call ended");
			failure = "The greeting could not play";
			s.status = "Playing the voicemail greeting";
			safe(this.display(s));
			await this.greet(voip, call, signal);
			if (signal.aborted && s.failure)
				return this.voicemailFailed(s, s.failure);
			if (signal.aborted || !this.valid(s) || !config().receptionist)
				return this.finish(s, "No message left");
			failure = "Recording failed";
			s.status = "Recording voicemail";
			safe(this.display(s));
			const file = await recordMessage(
				call.receiver.subscribe(),
				config().recordSeconds,
				state.settings.DiscordFileSizeLimit,
				signal,
			);
			if (!this.valid(s)) return this.finish(s, "Voicemail stopped");
			await call.hangup().catch(warn);
			s.call = null;
			if (!file && s.failure) return this.voicemailFailed(s, s.failure);
			if (!file) return this.finish(s, "No message left");
			const payload = {
				content: "📬 New WhatsApp voicemail",
				files: [{ attachment: file, name: "voicemail.wav" }],
				nonce: s.token.slice(0, 24),
				enforceNonce: true,
				allowedMentions: { parse: [] },
			};
			for (let i = 0; i < 2; i++) {
				if (!this.valid(s)) return this.finish(s, "Voicemail stopped");
				try {
					await s.target.send(payload);
					return this.finish(s, "Voicemail received");
				} catch {
					if (i === 1)
						return this.voicemailFailed(
							s,
							"Couldn’t upload voicemail. The recording was discarded.",
						);
				}
			}
		} catch {
			if (signal.aborted && !s.failure)
				return this.finish(s, "No message left");
			return this.voicemailFailed(
				s,
				s.failure ??
					(activation?.aborted
						? "WhatsApp audio connection timed out"
						: failure),
			);
		}
	}
	async claim(s, member) {
		s.phase = "waiting";
		s.controller = member.id;
		const claim = Symbol();
		s.claim = claim;
		s.invited.add(member.id);
		safe(this.display(s));
		try {
			const room = await this.openRoom(s.target, member, s.name);
			if (
				s.claim !== claim ||
				!this.valid(s) ||
				s.phase !== "waiting" ||
				!config().enabled
			) {
				await this.removeRoom(room);
				return "Call expired.";
			}
			s.room = room;
			// GuildMembers is a privileged intent. Recheck roles over REST even
			// when Discord sends no member update for a revoked operator.
			s.review = setInterval(() => safe(this.review(s, room)), 15000);
			const { voice } = this.media;
			const connection = voice.joinVoiceChannel({
				guildId: room.guild.id,
				channelId: room.id,
				adapterCreator: room.guild.voiceAdapterCreator,
				selfDeaf: false,
				selfMute: false,
				daveEncryption: true,
			});
			s.connection = connection;
			const fail = () => {
				if (s.connection === connection) safe(this.unavailable(s));
			};
			connection.on("error", fail);
			connection.on(voice.VoiceConnectionStatus.Disconnected, fail);
			voice
				.entersState(connection, voice.VoiceConnectionStatus.Ready, 12000)
				.then(() => {
					if (s.connection === connection) {
						s.ready = true;
						this.reconcile();
					}
				})
				.catch(fail);
			return await moveOrLink(room, member);
		} catch {
			if (s.claim === claim) await this.unavailable(s);
			return "Couldn’t prepare a private voice channel. Check /calls status.";
		}
	}
	async unavailable(s) {
		if (this.current !== s) return;
		if (
			s.offer &&
			s.phase === "waiting" &&
			this.manager?.ringing.has(s.offer.id)
		) {
			s.phase = "ringing";
			s.controller = null;
			await this.closeRoom(s);
			await this.display(s);
		} else await this.finish(s, "Voice unavailable");
	}
	async review(s, room) {
		if (this.current !== s || s.room !== room || s.checking) return;
		s.checking = true;
		try {
			await Promise.all(
				[...s.participants].map((user) =>
					room.guild.members.fetch({ user, force: true }),
				),
			);
			if (this.current === s && s.room === room) this.reconcile();
		} catch {
			if (s.room === room) await this.finish(s, "Couldn’t verify room access");
		} finally {
			s.checking = false;
		}
	}
	reconcile() {
		const s = this.current;
		if (!s) return;
		if (!this.valid(s) || (!config().enabled && s.controller)) {
			safe(this.finish(s, "Calling disabled"));
			return;
		}
		if (!s.room) return;
		const bot = s.room.guild.members.me;
		if (s.ready && bot && bot.voice.channelId !== s.room.id) {
			safe(this.finish(s, "Bot left the call room"));
			return;
		}
		const members = [...s.room.members.values()].filter(
			(m) => m.id !== s.room.guild.client.user.id,
		);
		if (members.some((m) => !s.invited.has(m.id) || !canRead(s.target, m))) {
			safe(this.finish(s, "Call closed because room access changed"));
			return;
		}
		const present = new Map(members.map((m) => [m.id, m]));
		for (const id of s.participants)
			if (!present.has(id)) s.participants.delete(id);
		for (const id of present.keys()) s.participants.add(id);
		const owner = present.get(s.controller);
		if (s.phase === "waiting") {
			if (owner && s.ready && canControl(config(), owner))
				safe(this.connect(s));
			return;
		}
		if (!owner || !canControl(config(), owner)) {
			const next = [...s.participants].find((id) =>
				canControl(config(), present.get(id)),
			);
			if (!next || s.phase !== "active") {
				safe(this.finish(s, "Call ended"));
				return;
			}
			s.controller = next;
			safe(this.display(s));
		}
		try {
			s.audio?.sync([...s.participants]);
		} catch {
			safe(this.finish(s, "Audio unavailable"));
		}
	}
	async connect(s) {
		s.phase = "connecting";
		clearTimeout(s.timer);
		safe(this.display(s));
		// The engine can dial the relay before it returns the call handle.
		// Bound that wait separately from ringing and the later media wait.
		s.abort = new AbortController();
		logCall(s, s.offer ? "acceptStarted" : "placeStarted");
		s.timer = setTimeout(
			() => {
				if (this.current === s && !s.call)
					safe(this.finish(s, s.failure ?? "WhatsApp call setup timed out"));
			},
			s.offer ? 30000 : 45000,
		);
		try {
			const call = s.offer
				? await s.offer.accept({ video: false })
				: await this.manager.place(s.jid, { video: false });
			clearTimeout(s.timer);
			if (this.current !== s) {
				await call.hangup();
				return;
			}
			s.call = call;
			if (!this.valid(s)) return this.finish(s, "Disconnected");
			logCall(s, s.offer ? "acceptReturned" : "placeReturned");
			const { voip } = this.media;
			observeCall(s, call);
			call.once("ended", (_, final) =>
				safe(this.finish(s, callEnded(s, final?.endReason))),
			);
			if (call.state?.status === "ended")
				return this.finish(s, callEnded(s, call.state.endReason));
			await voip.entersState(
				call,
				voip.CallStatus.Active,
				AbortSignal.any([
					s.abort.signal,
					AbortSignal.timeout(s.offer ? 30000 : 45000),
				]),
			);
			if (!this.valid(s) || s.phase !== "connecting" || !s.room)
				return this.finish(s, "Disconnected");
			s.phase = "active";
			s.started = Date.now();
			s.audio = this.connectAudio(this.media, s.connection, call, () =>
				safe(this.finish(s, "Audio unavailable")),
			);
			this.reconcile();
			if (!this.valid(s)) return;
			logCall(s, "bridgeStarted");
			s.progress = setInterval(() => logCall(s, "audioProgress"), 10000);
			s.progress.unref();
			await this.display(s);
		} catch (error) {
			if (this.current !== s) return;
			if (!s.call) logCall(s, s.offer ? "acceptFailed" : "placeFailed");
			const timeout =
				error.name === "AbortError" || error.name === "TimeoutError";
			await this.finish(
				s,
				s.failure ??
					(s.phase === "active"
						? "Audio bridge failed to start"
						: timeout
							? "Timed out waiting for WhatsApp audio"
							: "Call didn’t connect"),
			);
		}
	}
	async closeRoom(s) {
		const { room, connection, audio } = s;
		clearInterval(s.review);
		s.claim = null;
		s.room = null;
		s.connection = null;
		s.audio = null;
		s.ready = false;
		s.participants.clear();
		s.invited.clear();
		audio?.close();
		if (connection && connection.state.status !== "destroyed")
			connection.destroy();
		if (room) await this.removeRoom(room).catch(warn);
	}
	async finish(s, status, { waitForDiscord = true } = {}) {
		if (!s || this.current !== s) return;
		this.current = null;
		clearInterval(s.progress);
		if (s.call && s.phase !== "voicemail") logCall(s, status);
		s.phase = "done";
		s.status = status;
		clearTimeout(s.timer);
		// Ask WhatsApp to hang up before closing the live transport. Cleanup
		// continues independently if a Discord request is slow.
		const hangup = Promise.allSettled([s.call?.hangup()]);
		s.abort?.abort();
		const cleanup = Promise.allSettled([this.closeRoom(s), this.display(s)]);
		if (waitForDiscord) await Promise.all([hangup, cleanup]);
		else {
			let timer;
			try {
				await Promise.race([
					hangup,
					new Promise((resolve) => {
						timer = setTimeout(resolve, 750);
					}),
				]);
			} finally {
				clearTimeout(timer);
			}
		}
	}
}
export const calls = new CallBridge();
