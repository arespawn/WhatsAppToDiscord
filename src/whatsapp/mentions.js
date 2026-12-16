import { escapeRegex } from "../internal/strings.js";
import state from "../state.js";
import { isUnknownDisplayName, normalizeDiscordUserId } from "./identity.js";

const buildUnicodeMentionRegex = (token) =>
	new RegExp(`@${escapeRegex(token)}(?=$|\\s|[\\p{P}\\p{S}])`, "giu");
const buildWordBoundaryMentionRegex = (token) =>
	new RegExp(`@${escapeRegex(token)}(?=\\W|$)`, "g");
const WHATSAPP_MENTION_ALL_REGEX = /@all(?=$|\s|[\p{P}\p{S}])/giu;
const mentions = {
	convertDiscordFormatting(text = "") {
		if (!text) return text;
		let converted = text;
		converted = converted.replace(/```(\w+)\n/g, "```\n");
		converted = converted.replace(
			/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g,
			"_$1_",
		);
		converted = converted.replace(/\*\*\*(.+?)\*\*\*/g, "_*$1*_");
		converted = converted.replace(/\*\*(.+?)\*\*/g, "*$1*");
		converted = converted.replace(/~~(.+?)~~/g, "~$1~");
		return converted;
	},
	getMentionedJids(text) {
		if (!text?.includes("@")) return [];

		const cleaned = text.replace(/<@!?\d+>|<@&\d+>/g, "");
		if (!cleaned.includes("@")) return [];
		const mentions = new Set();
		const lower = cleaned.toLowerCase();
		const contactStore = state.waClient?.contacts || state.contacts || {};

		for (const [jid, name] of Object.entries(contactStore)) {
			if (!name) continue;
			if (lower.includes(`@${String(name).toLowerCase()}`)) {
				const formatted = this.formatJid(jid);
				if (formatted) mentions.add(formatted);
			}
		}
		const phoneMentionRegex = /@(\+?\d{7,15})(?=\W|$)/g;
		for (const match of cleaned.matchAll(phoneMentionRegex)) {
			const digits = String(match[1] || "").replace(/\D/g, "");
			if (!digits) continue;
			const jid = this.formatJid(`${digits}@s.whatsapp.net`);
			if (jid) mentions.add(jid);
		}

		return [...mentions];
	},
	getLinkedJidsForDiscordUserId(discordUserId) {
		const links = state.settings?.WhatsAppDiscordMentionLinks;
		if (!links || typeof links !== "object" || Array.isArray(links)) return [];
		const normalizedId = normalizeDiscordUserId(discordUserId, {
			coerce: true,
		});
		if (!normalizedId) return [];

		const results = new Set();
		for (const [jidRaw, discordIdRaw] of Object.entries(links)) {
			const storedId =
				typeof discordIdRaw === "string" ? discordIdRaw.trim() : "";
			if (storedId !== normalizedId) continue;
			const formatted = this.formatJid(jidRaw);
			if (formatted) results.add(formatted);
		}
		return [...results];
	},
	async preferMentionJidForChat(mentionJid, chatJid = null) {
		void chatJid;
		const formatted = this.formatJid(mentionJid);
		if (!formatted) return null;

		const store = state.waClient?.signalRepository?.lidMapping;
		if (this.isPhoneJid(formatted)) return formatted;
		if (
			this.isLidJid(formatted) &&
			store &&
			typeof store.getPNForLID === "function"
		) {
			try {
				const pn = this.formatJid(await store.getPNForLID(formatted));
				if (pn) return pn;
			} catch (err) {
				state.logger?.debug?.({ err }, "Failed to resolve PN JID for mention");
			}
		}
		return formatted;
	},
	async applyDiscordMentionLinks(
		text,
		mentionDescriptors = [],
		{ appendTrailing = false, chatJid = null } = {},
	) {
		if (!text) return { text, mentionJids: [] };
		if (!Array.isArray(mentionDescriptors) || mentionDescriptors.length === 0) {
			return { text, mentionJids: [] };
		}

		const mentionJids = new Set();
		let nextText = text;
		const appended = new Set();

		for (const descriptor of mentionDescriptors) {
			const discordUserId = descriptor?.discordUserId;
			const displayTokens = Array.isArray(descriptor?.displayTokens)
				? descriptor.displayTokens
				: [];
			const rawTokens = Array.isArray(descriptor?.rawTokens)
				? descriptor.rawTokens
				: [];
			if (!discordUserId) continue;

			const linked = this.getLinkedJidsForDiscordUserId(discordUserId);
			if (!linked.length) continue;

			const preferred = linked.find((jid) => this.isPhoneJid(jid)) || linked[0];

			const mentionJid = await this.preferMentionJidForChat(preferred, chatJid);
			if (!mentionJid) continue;

			const normalizedDisplayTokens = [
				...new Set(
					displayTokens
						.map((token) => (typeof token === "string" ? token.trim() : ""))
						.filter(Boolean),
				),
			];
			const linkedContactName = this.jidToName(mentionJid);
			const preferredDisplayName =
				linkedContactName &&
				!isUnknownDisplayName(linkedContactName) &&
				!this.isPhoneLike(linkedContactName)
					? linkedContactName
					: normalizedDisplayTokens[0] || null;
			const replacementLabel = this.isPhoneJid(mentionJid)
				? this.jidToPhone(mentionJid)
				: preferredDisplayName || this.jidToName(mentionJid);
			const replacementToken = `@${String(replacementLabel || "").replace(/^@+/, "")}`;

			let replaced = false;
			const candidates = normalizedDisplayTokens;

			const rawCandidates = [
				...new Set(
					rawTokens
						.map((t) => (typeof t === "string" ? t.trim() : ""))
						.filter(Boolean),
				),
			];
			for (const token of rawCandidates) {
				const regex = new RegExp(escapeRegex(token), "g");
				const updated = nextText.replace(regex, replacementToken);
				if (updated === nextText) continue;
				nextText = updated;
				replaced = true;
			}

			for (const token of candidates) {
				const regex = buildUnicodeMentionRegex(token);
				const updated = nextText.replace(regex, replacementToken);
				if (updated === nextText) continue;
				nextText = updated;
				replaced = true;
			}

			if (replaced) {
				mentionJids.add(mentionJid);
			} else if (appendTrailing && !appended.has(mentionJid)) {
				nextText = nextText
					? `${nextText} ${replacementToken}`
					: replacementToken;
				appended.add(mentionJid);
				mentionJids.add(mentionJid);
			}
		}

		return { text: nextText, mentionJids: [...mentionJids] };
	},
};

export { buildWordBoundaryMentionRegex, mentions, WHATSAPP_MENTION_ALL_REGEX };
