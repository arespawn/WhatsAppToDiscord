import { createHash } from "node:crypto";
import { generateMessageIDV2 } from "baileys";
import sqliteStore from "../persistence/sqliteStore.js";
import state from "../state.js";
import { saveSentMessage } from "../whatsapp/messageStore.js";
import { greeting } from "./greetings.js";

const voicemailFallback =
	"Λυπούμαστε, δεν καταφέραμε να λάβουμε το μήνυμά σας. Μπορείτε να μας στείλετε ένα φωνητικό μήνυμα εδώ στο WhatsApp; Ευχαριστούμε!\n\nSorry, we couldn’t take your message. Could you send us a voice note here on WhatsApp? Thank you!";

export async function sendMissedReply(socket, s, c) {
	if (!socket?.user?.id || c.reply === "off") return;
	const now = Date.now();
	const key = "callReplies";
	const entries = JSON.parse(sqliteStore.getAppState(key) ?? "{}");
	for (const [hash, expires] of Object.entries(entries))
		if (expires <= now) delete entries[hash];
	const ids = [s.jid, s.alt]
		.filter(Boolean)
		.map((jid) =>
			createHash("sha256").update(`${socket.user.id}|${jid}`).digest("hex"),
		);
	if (ids.some((id) => entries[id] > now)) return;
	const payload = s.voicemailFailed
		? { text: voicemailFallback }
		: c.reply === "text"
			? { text: c.text }
			: {
					audio: greeting("reply"),
					mimetype: "audio/ogg; codecs=opus",
					ptt: true,
				};
	const messageId = generateMessageIDV2(socket.user.id);
	// Reserve before the first await, so duplicate events and rapid redials cannot race.
	for (const id of ids) entries[id] = now + c.cooldownMinutes * 60000;
	const pending = sqliteStore.setAppState(key, JSON.stringify(entries));
	if (pending) await pending;
	state.sentMessages.add(messageId);
	setTimeout(() => state.sentMessages.delete(messageId), 300000).unref();
	try {
		const sent = await socket.sendMessage(s.jid, payload, { messageId });
		if (socket === state.waClient) saveSentMessage(sent);
		return true;
	} catch (error) {
		state.sentMessages.delete(messageId);
		throw error;
	}
}
