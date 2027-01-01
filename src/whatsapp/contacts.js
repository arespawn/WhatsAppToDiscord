import { getChatTargetChannelId } from "../chatLinks.js";
import groupMetadataCache from "../groupMetadataCache.js";
import { directUser, localAlias } from "../internal/directUser.js";
import state from "../state.js";
import utils from "../utils.js";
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
	onEvent("chats.upsert", contactUpdater);
	onEvent("chats.update", contactUpdater);

	// Baileys folds a removal into an upsert if both arrived in the same batch.
	const pendingRemovals = new Set();
	const updateNames = async (contacts = []) => {
		for (const contact of contacts) {
			const id = directUser(contact?.id);
			if (
				!id ||
				!Object.hasOwn(contact, "name") ||
				!Object.hasOwn(contact, "notify") ||
				contact.name !== undefined ||
				contact.notify !== undefined
			) {
				for (const changed of pendingRemovals) changed.add(id);
				contactUpdater([contact]);
				continue;
			}
			delete state.contacts[id];
			const changed = new Set();
			pendingRemovals.add(changed);
			try {
				const alias = await localAlias(client, id);
				if (
					alias &&
					state.waClient === client &&
					!changed.has(alias) &&
					!changed.has(id)
				)
					delete state.contacts[alias];
			} finally {
				pendingRemovals.delete(changed);
			}
		}
	};
	onEvent("contacts.update", updateNames);
	onEvent("contacts.upsert", updateNames);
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
	function changed(id) {
		if (
			state.waClient !== client ||
			typeof id !== "string" ||
			!id.endsWith("@g.us")
		)
			return;
		groupMetadataCache.invalidate(id);
		groupRefreshScheduler.schedule(id);
	}
	function updateGroups(updates, notify) {
		if (state.waClient !== client) return;
		for (const group of Array.isArray(updates) ? updates : [updates]) {
			if (typeof group?.id !== "string" || !group.id.endsWith("@g.us"))
				continue;
			changed(group.id);
			contactUpdater([group]);
			if (notify) notifySuspension(group);
		}
	}
	onEvent("groups.upsert", (groups) => updateGroups(groups, false));
	onEvent("groups.update", (groups) => updateGroups(groups, true));
	onEvent("groups.dirty", (ids) => {
		for (const id of ids) changed(id);
	});
	// Baileys paces the member/device refresh on the next eligible send.
	onEvent("messages.distribution-mismatch", ({ key } = {}) => {
		const id = key?.remoteJid;
		if (
			state.waClient === client &&
			key?.fromMe === true &&
			typeof id === "string" &&
			id.endsWith("@g.us")
		)
			groupMetadataCache.invalidate(id);
	});
	onEvent("group-participants.update", (event) => changed(event?.id));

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
