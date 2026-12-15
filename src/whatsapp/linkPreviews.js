import { isNewsletterJid } from "../newsletterBridge.js";
import state from "../state.js";
import utils from "../utils.js";

const patchSendMessageForLinkPreviews = (client) => {
	if (
		!client ||
		client.__wa2dcLinkPreviewPatched ||
		typeof client.sendMessage !== "function"
	) {
		return;
	}
	const defaultGetUrlInfo = (text) =>
		utils.whatsapp.generateLinkPreview(text, {
			uploadImage:
				typeof client.waUploadToServer === "function"
					? client.waUploadToServer
					: undefined,
			logger: state.logger,
		});
	const baseSendMessage = client.sendMessage.bind(client);
	client.sendMessage = async (jid, content, options) => {
		let sendJid = jid;
		try {
			if (typeof utils.whatsapp.hydrateJidPair === "function") {
				const [resolvedJid] = await utils.whatsapp.hydrateJidPair(jid);
				sendJid = resolvedJid || jid;
			} else if (typeof utils.whatsapp.formatJid === "function") {
				sendJid = utils.whatsapp.formatJid(jid) || jid;
			}
		} catch (err) {
			state.logger?.debug?.(
				{ err, jid },
				"Failed to resolve preferred WhatsApp JID for sendMessage",
			);
		}
		const normalizedOptions = options ? { ...options } : {};
		if (!normalizedOptions.logger) {
			normalizedOptions.logger = state.logger;
		}
		// Never fall through to Baileys' network fetcher, including after a
		// failed preview. An explicit undefined also disables attachment previews.
		normalizedOptions.getUrlInfo =
			isNewsletterJid(sendJid) ||
			content?.linkPreview ||
			Object.hasOwn(normalizedOptions, "getUrlInfo")
				? undefined
				: defaultGetUrlInfo;
		return baseSendMessage(sendJid, content, normalizedOptions);
	};
	client.__wa2dcLinkPreviewPatched = true;
};

export { patchSendMessageForLinkPreviews };
