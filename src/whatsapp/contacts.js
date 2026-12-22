import { getChatTargetChannelId } from "../chatLinks.js";
import { directUser, localAlias } from "../internal/directUser.js";
import state from "../state.js";
import utils from "../utils.js";
import { cacheGroupMetadata } from "./groups.js";
import { allowsWhatsAppToDiscord } from "./routing.js";

const migrateLegacyChats = async (client) => {
	const store = client.signalRepository?.lidMapping;
	if (!store) return;
	const lidJids = Object.keys(state.chats).filter((jid) =>
		jid.endsWith("@lid"),
	);
	if (!lidJids.length) return;
	// Baileys returns an array of pairs, not a dictionary indexed by LID.
	const byLid = new Map();
	try {
		const pairs = await store.getPNsForLIDs?.(lidJids);
		for (const { lid, pn } of pairs ?? []) {
			const phone = utils.whatsapp.formatJid(pn);
			if (phone && utils.whatsapp.isPhoneJid(phone)) byLid.set(lid, phone);
		}
	} catch (err) {
		state.logger?.warn(
			{ err },
			"Bulk LID lookup failed, checking saved chats individually",
		);
	}
	for (const lid of lidJids) {
		try {
			const phone =
				byLid.get(lid) ??
				utils.whatsapp.formatJid(await store.getPNForLID?.(lid));
			if (phone && utils.whatsapp.isPhoneJid(phone))
				utils.whatsapp.migrateLegacyJid(lid, phone);
		} catch (err) {
			state.logger?.warn({ err }, "Failed to migrate a saved LID chat");
		}
	}
};

function registerContacts({ client, onEvent, groupRefreshScheduler }) {
	const contactUpdater = utils.whatsapp.updateContacts.bind(utils.whatsapp);
	[
		"chats.set",
		"contacts.set",
		"chats.upsert",
		"chats.update",
		"contacts.upsert",
		"groups.upsert",
		"groups.update",
	].forEach((eventName) => {
		onEvent(eventName, contactUpdater);
	});

	// Only a contacts.update with both fields explicitly cleared means removal.
	onEvent("contacts.update", async (contacts = []) => {
		for (const contact of contacts) {
			const id = directUser(contact?.id);
			if (
				!id ||
				!Object.hasOwn(contact, "name") ||
				!Object.hasOwn(contact, "notify") ||
				contact.name !== undefined ||
				contact.notify !== undefined
			) {
				contactUpdater([contact]);
				continue;
			}
			const previous = state.contacts[id];
			delete state.contacts[id];
			const alias = await localAlias(client, id);
			// A rename may have arrived while resolving the local PN/LID mapping.
			if (
				alias &&
				state.waClient === client &&
				!state.contacts[id] &&
				(!previous || previous === state.contacts[alias])
			)
				delete state.contacts[alias];
		}
	});
	const suspensions = new Map();
	function notifySuspension({ id, suspended }) {
		if (
			typeof suspended !== "boolean" ||
			!id.endsWith("@g.us") ||
			state.waClient !== client ||
			!getChatTargetChannelId(state.chats[id])
		)
			return;
		if (suspensions.get(id) === suspended) return;
		suspensions.set(id, suspended);
		if (
			!state.settings.GroupSuspensionAlerts ||
			!allowsWhatsAppToDiscord() ||
			!utils.whatsapp.inWhitelist({ chatId: id })
		)
			return;
		state.dcClient?.emit("whatsappMessage", {
			id: null,
			name: "WA2DC",
			channelJid: id,
			isGroup: true,
			content: suspended
				? "WhatsApp suspended this group."
				: "WhatsApp restored this group.",
		});
	}
	onEvent("groups.upsert", async (groups) => {
		const list = Array.isArray(groups) ? groups : [groups];
		for (const group of list) {
			cacheGroupMetadata(group, client);
			groupRefreshScheduler.schedule(group.id);
		}
	});

	onEvent("groups.update", async (updates = []) => {
		const list = Array.isArray(updates) ? updates : [updates];
		for (const update of list) {
			if (!update?.id) continue;
			notifySuspension(update);
			if (update.subject) {
				cacheGroupMetadata({ id: update.id, subject: update.subject }, client);
			}
			groupRefreshScheduler.schedule(update.id);
		}
	});

	onEvent("group-participants.update", async (event) => {
		if (!event?.id) return;
		groupRefreshScheduler.schedule(event.id);
	});

	onEvent("lid-mapping.update", ({ lid, pn }) => {
		const normalizedLid = utils.whatsapp.formatJid(lid);
		const normalizedPn = utils.whatsapp.formatJid(pn);
		if (!normalizedLid || !normalizedPn) return;
		const lidJid = utils.whatsapp.isLidJid(normalizedLid)
			? normalizedLid
			: utils.whatsapp.isLidJid(normalizedPn)
				? normalizedPn
				: null;
		const pnJid = utils.whatsapp.isPhoneJid(normalizedLid)
			? normalizedLid
			: utils.whatsapp.isPhoneJid(normalizedPn)
				? normalizedPn
				: null;
		if (lidJid && pnJid) {
			utils.whatsapp.migrateLegacyJid(lidJid, pnJid);
		}
	});
}

export { migrateLegacyChats, registerContacts };
