import { normalizeContactAvatarUrl } from "../contracts.js";
import state from "../state.js";
import storage from "../storage.js";
import utils from "../utils.js";
import { resolveUserJidOption } from "./newsletters.js";

const updateContactAvatar = async (ctx, reset = false) => {
	const jid = await resolveUserJidOption(ctx, {
		optionName: "contact",
		description: "a contact",
	});
	if (!jid) return;
	if (!/^\d+@(s\.whatsapp\.net|lid)$/.test(jid)) {
		await ctx.reply("Please choose an individual WhatsApp contact.");
		return;
	}
	const url = reset
		? null
		: normalizeContactAvatarUrl(ctx.getStringOption("url"));
	if (!reset && !url) {
		await ctx.reply(
			"Please provide an HTTPS image URL without a username or password.",
		);
		return;
	}
	const [primary] = await utils.whatsapp.hydrateJidPair(jid);
	const contactJid = primary || jid;
	const previous = state.settings.CustomContactAvatars;
	const avatars = { ...previous };
	if (reset) delete avatars[contactJid];
	else avatars[contactJid] = url;
	state.settings.CustomContactAvatars = avatars;
	try {
		await storage.saveSettings();
	} catch (err) {
		state.settings.CustomContactAvatars = previous;
		state.logger?.error?.({ err }, "Failed to save custom contact avatar");
		await ctx.reply("Could not save the avatar. Please try again.");
		return;
	}
	await ctx.reply(
		reset
			? "Custom avatar removed. Future messages will use the WhatsApp picture."
			: "Custom avatar saved for this contact's future Discord messages.",
	);
};

export { updateContactAvatar };
