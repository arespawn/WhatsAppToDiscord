import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { discardWebhook } from "../discord/webhookClients.js";
import { directUser } from "../internal/directUser.js";
import state from "../state.js";
import storage from "../storage.js";

const UNKNOWN_DISPLAY_NAME = "Unknown";
const SELF_DISPLAY_NAME = "You";
const isUnknownDisplayName = (value = "") =>
	String(value).trim().toLowerCase() === UNKNOWN_DISPLAY_NAME.toLowerCase();
const isUnknownOrSelfDisplayName = (value = "") => {
	const normalized = String(value).trim().toLowerCase();
	return (
		normalized === UNKNOWN_DISPLAY_NAME.toLowerCase() ||
		normalized === SELF_DISPLAY_NAME.toLowerCase()
	);
};
const normalizeDiscordUserId = (value, { coerce = false } = {}) => {
	const rawValue =
		typeof value === "string" ? value : coerce ? String(value || "") : "";
	const trimmed = rawValue.trim();
	if (!trimmed) return null;
	return /^\d+$/.test(trimmed) ? trimmed : null;
};
const getPrivacySaltKey = () => {
	const secret = state.settings?.PrivacySalt;
	if (typeof secret !== "string" || !secret) return null;
	try {
		return Buffer.from(secret, "base64url");
	} catch {
		return null;
	}
};

const ensurePrivacySaltKey = () => {
	const existing = getPrivacySaltKey();
	if (existing) return existing;
	const secret = crypto.randomBytes(32).toString("base64url");
	state.settings.PrivacySalt = secret;
	storage.saveSettings?.().catch(() => {});
	return Buffer.from(secret, "base64url");
};

// Commands replace the array on edits. Keep membership tied to that exact snapshot.
const whitelistIndex = new WeakMap();
const identity = {
	whitelistMembers(list) {
		let members = whitelistIndex.get(list);
		if (!members) {
			Object.freeze(list);
			members = new Set(list.map(this.formatJid).filter(Boolean));
			whitelistIndex.set(list, members);
		}
		return members;
	},
	jidToPhone(jid = "") {
		if (!jid) return "";
		return String(jid).split(":")[0].split("@")[0];
	},
	ensurePrivacySalt() {
		return ensurePrivacySaltKey();
	},
	isPhoneLike(value) {
		if (typeof value !== "string") return false;
		const trimmed = value.trim();
		if (!trimmed) return false;
		if (/[a-z]/i.test(trimmed)) return false;
		const digits = trimmed.replace(/\D/g, "");
		return digits.length >= 7 && digits.length <= 15;
	},
	privacyTagForJid(jid) {
		const key = ensurePrivacySaltKey();
		const normalized = this.formatJid(jid) || String(jid || "");
		if (!normalized) return "unknown";
		const digest = crypto
			.createHmac("sha256", key)
			.update(normalized, "utf8")
			.digest("base64url");
		return digest.slice(0, 10);
	},
	anonymousName(jid) {
		const tag = this.privacyTagForJid(jid);
		return `WA User ${tag}`;
	},
	anonymousChannelName(jid) {
		const normalized = this.formatJid(jid) || String(jid || "");
		const tag = this.privacyTagForJid(normalized);
		if (normalized === "status@broadcast") return "status";
		if (typeof normalized === "string" && normalized.endsWith("@g.us"))
			return `wa-group-${tag}`;
		return `wa-user-${tag}`;
	},
	formatJidForDisplay(jid) {
		const formatted = this.formatJid(jid) || String(jid || "");
		if (!formatted) return "";
		if (!state.settings?.HidePhoneNumbers) return formatted;
		if (!this.isPhoneJid(formatted)) return formatted;
		return `pn:redacted:${this.privacyTagForJid(formatted)}`;
	},
	formatJid(jid) {
		if (!jid) return null;
		const [userPart, serverPart] = String(jid).split("@");
		if (!serverPart) return String(jid);
		const cleanUser = userPart.split(":")[0];
		const normalizedUser = (() => {
			const server = String(serverPart).trim();
			if (server !== "s.whatsapp.net" && server !== "lid") return cleanUser;
			const digitsOnly = String(cleanUser).replace(/\D/g, "");
			return digitsOnly || cleanUser;
		})();
		return `${normalizedUser}@${serverPart}`;
	},
	isPhoneJid(jid = "") {
		return typeof jid === "string" && jid.endsWith("@s.whatsapp.net");
	},
	isLidJid(jid = "") {
		return typeof jid === "string" && jid.endsWith("@lid");
	},
	normalizeMentionLinks() {
		const links = state.settings?.WhatsAppDiscordMentionLinks;
		if (!links || typeof links !== "object" || Array.isArray(links))
			return false;

		let changed = false;
		for (const [jidRaw, discordId] of Object.entries({ ...links })) {
			const normalized = this.formatJid(jidRaw);
			if (!normalized || normalized === jidRaw) continue;

			if (!Object.hasOwn(links, normalized)) {
				links[normalized] = discordId;
			} else if (links[normalized] !== discordId) {
				state.logger?.warn?.(
					{ from: jidRaw, to: normalized },
					"Conflicting mention link keys; keeping normalized entry",
				);
			}

			delete links[jidRaw];
			changed = true;
		}
		return changed;
	},
	migrateLegacyJid(oldJid, newJid) {
		const legacy = this.formatJid(oldJid);
		const fresh = this.formatJid(newJid);
		if (!legacy || !fresh || legacy === fresh) return;
		const migrateKey = (container) => {
			if (!container || !Object.hasOwn(container, legacy)) return;
			if (!Object.hasOwn(container, fresh)) {
				container[fresh] = container[legacy];
			}
			delete container[legacy];
		};
		// If the destination already has its own link, don't move a different
		// webhook there just because it hasn't received a message yet.
		if (
			state.goccRuns[legacy] &&
			(state.chats[fresh] || state.goccRuns[fresh]) &&
			state.goccRuns[legacy] !== state.goccRuns[fresh]
		) {
			discardWebhook(legacy);
		} else {
			migrateKey(state.goccRuns);
		}
		migrateKey(state.chats);
		migrateKey(state.contacts);
		migrateKey(state.settings?.WhatsAppDiscordMentionLinks);
		migrateKey(state.settings?.CustomContactAvatars);
		const whitelist = state.settings?.Whitelist;
		if (Array.isArray(whitelist) && whitelist.length) {
			const members = this.whitelistMembers(whitelist);
			if (members.has(legacy)) {
				state.settings.Whitelist = [
					...new Set(
						Array.from(members, (jid) => (jid === legacy ? fresh : jid)),
					),
				];
			}
		}
	},
	resolveKnownJid(...candidates) {
		const flat = candidates.flat().filter(Boolean);
		for (const jid of flat) {
			if (state.chats[jid]) return jid;
		}
		for (const jid of flat) {
			if (state.contacts[jid]) return jid;
		}
		return flat.find(Boolean) || null;
	},
	getChatJidCandidates(rawMsg = {}) {
		const { key = {} } = rawMsg;
		const remoteJid = this.formatJid(
			key.remoteJid ||
				rawMsg.chatId ||
				rawMsg.attrs?.from ||
				rawMsg.from ||
				rawMsg.jid,
		);
		const remoteJidAlt = this.formatJid(
			key.remoteJidAlt || rawMsg.remoteJidAlt,
		);
		const candidates = [];
		if (remoteJid) candidates.push(remoteJid);
		if (remoteJidAlt && !candidates.includes(remoteJidAlt))
			candidates.push(remoteJidAlt);
		return candidates;
	},
	isStatusBroadcast(rawMsg = {}) {
		const [candidatePrimary] = this.getChatJidCandidates(rawMsg);
		return candidatePrimary === "status@broadcast";
	},
	isMe(myJID, jid, myLid) {
		const sender = directUser(jid);
		return Boolean(
			sender &&
				(sender === directUser(myJID) ||
					(sender.endsWith("@lid") && sender === directUser(myLid))),
		);
	},
	jidToName(jid, pushName) {
		const formatted = this.formatJid(jid) || String(jid || "");
		const me = state.waClient?.user;
		if (this.isMe(me?.id, jid, me?.lid)) {
			return "You";
		}
		const contactName =
			(formatted &&
				(state.waClient?.contacts?.[formatted] ??
					state.contacts?.[formatted])) ||
			null;
		const hidePhones = Boolean(state.settings?.HidePhoneNumbers);
		const candidates = [contactName, pushName];
		for (const candidate of candidates) {
			if (typeof candidate !== "string") continue;
			const trimmed = candidate.trim();
			if (!trimmed) continue;
			if (hidePhones && this.isPhoneLike(trimmed)) continue;
			return trimmed;
		}
		if (!hidePhones) {
			const fallback = this.jidToPhone(formatted);
			return fallback ? fallback : "Unknown";
		}
		return formatted ? this.anonymousName(formatted) : "Unknown";
	},
	toJid(name) {
		if (!name) return null;
		const trimmed = String(name).trim();
		const isPhoneLike = /^\+?[\d\s().-]+$/.test(trimmed);
		if (isPhoneLike) {
			const digits = trimmed.replace(/\D/g, "");
			if (digits) return this.formatJid(`${digits}@s.whatsapp.net`);
		}

		if (/^\d+$/.test(trimmed)) {
			return this.formatJid(`${trimmed}@s.whatsapp.net`);
		}
		if (trimmed.includes("@")) {
			return this.formatJid(trimmed);
		}
		if (state.settings?.HidePhoneNumbers) {
			const match =
				trimmed.match(/^wa-(?:user|group)-([a-z0-9_-]{6,})$/i) ||
				trimmed.match(/^wa\s+(?:user|group)\s+([a-z0-9_-]{6,})$/i);
			const tag = match?.[1];
			if (tag) {
				const jidCandidates = new Set([
					...Object.keys(state.waClient?.contacts || {}),
					...Object.keys(state.contacts || {}),
					...Object.keys(state.chats || {}),
				]);
				for (const jidCandidate of jidCandidates) {
					if (!jidCandidate) continue;
					if (this.privacyTagForJid(jidCandidate) === tag) {
						return this.formatJid(jidCandidate);
					}
				}
			}
		}
		const normalized = trimmed.toLowerCase();
		const contactStore = state.waClient?.contacts || state.contacts || {};
		const matches = Object.keys(contactStore).filter(
			(key) =>
				contactStore[key] &&
				contactStore[key].toLowerCase().trim() === normalized,
		);
		const preferred = matches.find((jid) => this.isPhoneJid(jid)) || matches[0];
		return this.formatJid(preferred);
	},
	jidToChannelName(jid, pushName) {
		const hidePhones = Boolean(state.settings?.HidePhoneNumbers);
		if (!hidePhones) return this.jidToName(jid, pushName);
		const formatted = this.formatJid(jid) || String(jid || "");
		const name = this.jidToName(formatted, pushName);
		if (!name || name === "Unknown")
			return this.anonymousChannelName(formatted);
		if (formatted && name === this.anonymousName(formatted))
			return this.anonymousChannelName(formatted);
		if (this.isPhoneLike(name)) return this.anonymousChannelName(formatted);
		return name;
	},
	contacts() {
		return Object.values(state.waClient?.contacts || {});
	},
	async hydrateJidPair(primary, alternate) {
		let preferred = this.formatJid(primary);
		let fallback = this.formatJid(alternate);
		if (preferred && fallback) {
			const phone = this.isPhoneJid(preferred)
				? preferred
				: this.isPhoneJid(fallback)
					? fallback
					: null;
			const lid = this.isLidJid(preferred)
				? preferred
				: this.isLidJid(fallback)
					? fallback
					: null;
			if (phone && lid) {
				this.migrateLegacyJid(lid, phone);
				return [phone, lid];
			}
			return [preferred, fallback];
		}

		const store = state.waClient?.signalRepository?.lidMapping;
		if (!store || !preferred) {
			return [preferred, fallback];
		}

		try {
			if (
				!fallback &&
				this.isLidJid(preferred) &&
				typeof store.getPNForLID === "function"
			) {
				const pnJid = this.formatJid(await store.getPNForLID(preferred));
				if (pnJid) {
					fallback = preferred;
					preferred = pnJid;
					this.migrateLegacyJid(fallback, preferred);
				}
			} else if (
				!fallback &&
				this.isPhoneJid(preferred) &&
				typeof store.getLIDForPN === "function"
			) {
				const lidJid = this.formatJid(await store.getLIDForPN(preferred));
				if (lidJid) {
					fallback = lidJid;
					this.migrateLegacyJid(lidJid, preferred);
				}
			}
		} catch (err) {
			state.logger?.warn(
				{ err },
				"Failed to hydrate JID pair from LID mapping store",
			);
		}

		return [preferred, fallback];
	},
	async getChannelJid(rawMsg) {
		if (this.isStatusBroadcast(rawMsg)) {
			return "status@broadcast";
		}
		const [candidatePrimary, candidateAlternate] =
			this.getChatJidCandidates(rawMsg);
		const [primary, alternate] = await this.hydrateJidPair(
			candidatePrimary,
			candidateAlternate,
		);
		return this.resolveKnownJid(primary, alternate);
	},
	async getSenderJid(rawMsg, fromMe, channelJid) {
		if (fromMe) {
			return this.formatJid(state.waClient.user.id);
		}
		const { key = {} } = rawMsg || {};
		const participant = this.formatJid(key.participant || rawMsg?.participant);
		const participantAlt = this.formatJid(
			key.participantAlt || rawMsg?.participantAlt || key.remoteJidAlt,
		);
		const [primary, alternate] = await this.hydrateJidPair(
			participant,
			participantAlt,
		);
		const resolved = this.resolveKnownJid(primary, alternate);
		if (resolved) return resolved;
		if (channelJid) return channelJid;
		const [chatCandidatePrimary, chatCandidateAlternate] =
			this.getChatJidCandidates(rawMsg);
		const [chatPrimary, chatAlternate] = await this.hydrateJidPair(
			chatCandidatePrimary,
			chatCandidateAlternate,
		);
		return (
			this.resolveKnownJid(chatPrimary, chatAlternate) ||
			chatPrimary ||
			chatAlternate
		);
	},
	async getSenderName(rawMsg, senderJid) {
		return this.jidToName(
			senderJid ?? (await this.getSenderJid(rawMsg, rawMsg.key.fromMe)),
			rawMsg.pushName,
		);
	},
	isGroup(rawMsg) {
		if (this.isStatusBroadcast(rawMsg)) return false;
		return rawMsg?.key?.participant != null;
	},
	updateContacts(rawContacts) {
		const contacts = rawContacts.chats || rawContacts.contacts || rawContacts;
		for (const contact of contacts) {
			const nameCandidates = [
				{ value: contact?.subject, rank: 0 },
				{ value: contact?.name, rank: 0 },
				{ value: contact?.verifiedName, rank: 1 },
				{ value: contact?.notify, rank: 2 },
				{ value: contact?.pushName, rank: 3 },
			];
			const normalizeCandidateName = (value) => {
				if (typeof value !== "string") return null;
				const trimmed = value.trim();
				return trimmed ? trimmed : null;
			};
			const selectedName = nameCandidates
				.map((entry) => ({
					...entry,
					normalized: normalizeCandidateName(entry.value),
				}))
				.find((entry) => entry.normalized);
			if (!selectedName) continue;
			const name = selectedName.normalized;
			const id = this.formatJid(contact?.id);
			const pnFromField = contact?.phoneNumber
				? this.formatJid(`${contact.phoneNumber}@s.whatsapp.net`)
				: null;
			const pnFromId = id && this.isPhoneJid(id) ? id : null;
			const lidFromField = contact?.lid ? this.formatJid(contact.lid) : null;
			const lidFromId = id && this.isLidJid(id) ? id : null;

			const pnJid = pnFromField || pnFromId;
			const lidJid = lidFromField || lidFromId;

			const preferredId = pnJid || id || lidJid;
			const alternateId =
				preferredId === pnJid
					? lidJid && lidJid !== preferredId
						? lidJid
						: id && id !== preferredId
							? id
							: null
					: pnJid && pnJid !== preferredId
						? pnJid
						: lidJid && lidJid !== preferredId
							? lidJid
							: null;

			if (
				preferredId &&
				alternateId &&
				this.isPhoneJid(preferredId) &&
				this.isLidJid(alternateId)
			) {
				this.migrateLegacyJid(alternateId, preferredId);
			}

			const targetId = preferredId || alternateId;
			if (!targetId) continue;

			const applyNameUpdate = (jid) => {
				if (!jid) return;
				const existingName = state.contacts[jid];
				const existingFallback =
					typeof existingName === "string" && /^\d+$/.test(existingName.trim());
				const shouldOverwrite =
					!existingName || existingFallback || selectedName.rank <= 1;
				if (!shouldOverwrite) return;
				state.contacts[jid] = name;
				if (state.waClient?.contacts) {
					state.waClient.contacts[jid] = name;
				}
			};

			applyNameUpdate(targetId);
			if (alternateId && alternateId !== targetId) {
				applyNameUpdate(alternateId);
			}
		}
	},
	async deleteSession() {
		await storage.clearAuthState();
		const dir = "./storage/baileys";
		const files = await fs.promises.readdir(dir).catch(() => []);
		for (const file of files) {
			const fullPath = path.join(dir, file);

			await fs.promises
				.rm(fullPath, { recursive: true, force: true })
				.catch(() => {});
		}
	},
};

export {
	identity,
	isUnknownDisplayName,
	isUnknownOrSelfDisplayName,
	normalizeDiscordUserId,
	UNKNOWN_DISPLAY_NAME,
};
