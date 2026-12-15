import {
	oneWayAllowsDiscordToWhatsApp,
	oneWayAllowsWhatsAppToDiscord,
} from "../contracts.js";
import state from "../state.js";
import utils from "../utils.js";

const allowsDiscordToWhatsApp = () =>
	oneWayAllowsDiscordToWhatsApp(state.settings.oneWay);
const allowsWhatsAppToDiscord = () =>
	oneWayAllowsWhatsAppToDiscord(state.settings.oneWay);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isBroadcastJid = (jid = "") =>
	typeof jid === "string" && jid.endsWith("@broadcast");
const normalizeSendJid = (jid) => utils.whatsapp.formatJid(jid) || jid;
const buildSendOptionsForJid = (jid) => {
	const normalizedJid = normalizeSendJid(jid);
	return isBroadcastJid(normalizedJid) ? { broadcast: true } : {};
};

export {
	allowsDiscordToWhatsApp,
	allowsWhatsAppToDiscord,
	buildSendOptionsForJid,
	isBroadcastJid,
	normalizeSendJid,
	sleep,
};
