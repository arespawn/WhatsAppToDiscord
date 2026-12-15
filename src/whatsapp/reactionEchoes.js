import { directUser } from "../internal/directUser.js";
import messageStore from "../messageStore.js";

// Channel post IDs can repeat across newsletters. Each send can come back
// through both the typed reaction event and the raw live update, even before ACK.
const createReactionEchoes = () => {
	const entries = new Map();
	const keyFor = (jid, id, text) => JSON.stringify([jid, id, text]);
	return {
		begin(jid, id, text) {
			const key = keyFor(jid, id, text);
			const entry = { expires: Date.now() + 30_000, sources: new Set() };
			entries.delete(key);
			entries.set(key, entry);
			if (entries.size > 256) entries.delete(entries.keys().next().value);
			return () => {
				if (entries.get(key) === entry) entries.delete(key);
			};
		},
		consume(jid, id, text, source) {
			const key = keyFor(jid, id, text);
			const entry = entries.get(key);
			if (!entry || entry.expires <= Date.now() || entry.sources.has(source))
				return false;
			entry.sources.add(source);
			if (source === "status" || entry.sources.size === 2) entries.delete(key);
			return true;
		},
	};
};

const getStatusReactionKey = (id) => {
	const remoteJid = "status@broadcast";
	const stored = messageStore.get({ remoteJid, id })?.key;
	if (stored?.remoteJid !== remoteJid || stored.id !== id) return null;
	// Never infer ownership from a Discord display name. With no participant,
	// Baileys routes a self-authored status to our own devices only.
	if (stored.fromMe === true) return { remoteJid, id, fromMe: true };
	const participant = directUser(stored.participant);
	return participant && stored.fromMe === false
		? { remoteJid, id, fromMe: false, participant }
		: null;
};

export { createReactionEchoes, getStatusReactionKey };
