import { calls } from "../calls/bridge.js";
import state from "../state.js";
import utils from "../utils.js";
import { cachedPicture, profilePicture } from "./profilePictures.js";

function registerNotifications({ client, onEvent, onSocket }) {
	onEvent("call", async (callEvents) => {
		for await (const call of callEvents) {
			if (calls.handles(client, call)) continue;
			if (
				!utils.whatsapp.inWhitelist(call) ||
				!utils.whatsapp.sentAfterStart(call)
			)
				continue;

			state.dcClient.emit("whatsappCall", {
				jid: await utils.whatsapp.getChannelJid(call),
				call,
			});
			const ts = utils.whatsapp.getTimestamp(call);
			if (ts > state.startTime) state.startTime = ts;
		}
	});

	onEvent("contacts.update", async (contacts) => {
		for await (const contact of contacts) {
			if (typeof contact.imgUrl === "undefined") continue;
			if (!utils.whatsapp.inWhitelist({ chatId: contact.id })) continue;

			const jid = utils.whatsapp.formatJid(contact.id);
			const picture = await profilePicture(client, jid, { refresh: true });
			if (client !== state.waClient || !state.settings.ChangeNotifications)
				continue;
			const removed = picture === null;
			state.dcClient.emit("whatsappMessage", {
				id: null,
				name: "WA2DC",
				content:
					"[BOT] " +
					(removed
						? "User removed their profile picture!"
						: "User changed their profile picture!"),
				profilePic: picture,
				channelJid: await utils.whatsapp.getChannelJid({ chatId: contact.id }),
				isGroup: contact.id.endsWith("@g.us"),
				isForwarded: false,
				file: removed
					? null
					: await client
							.profilePictureUrl(contact.id, "image")
							.catch(() => null),
			});
		}
	});

	onSocket(`CB:notification,type:status,set`, async (update) => {
		if (!utils.whatsapp.inWhitelist({ chatId: update.attrs.from })) return;

		if (!state.settings.ChangeNotifications) return;
		const status = update.content[0]?.content?.toString();
		if (!status) return;
		state.dcClient.emit("whatsappMessage", {
			id: null,
			name: "WA2DC",
			content: `[BOT] User changed their status to: ${status}`,
			profilePic: cachedPicture(
				client,
				utils.whatsapp.formatJid(update.attrs.from),
			),
			channelJid: await utils.whatsapp.getChannelJid({
				chatId: update.attrs.from,
			}),
			isGroup: update.attrs.from.endsWith("@g.us"),
			isForwarded: false,
		});
	});
}

export { registerNotifications };
