import { ButtonStyle, ComponentType, escapeMarkdown } from "discord.js";

const button = (token, action, label, style = ButtonStyle.Secondary) => ({
	type: ComponentType.Button,
	custom_id: `wa-call:${token}:${action}`,
	label,
	style,
});
export const row = (...buttons) => [
	{ type: ComponentType.ActionRow, components: buttons },
];
export const confirmDecline = (token) => ({
	content: "Decline on every WhatsApp device, including your phone?",
	components: row(
		button(token, "confirm", "Decline everywhere", ButtonStyle.Danger),
	),
});
export function card(session, config) {
	const { token, offer, phase, controller, status, name } = session;
	const buttons = [];
	const controls = (action, label, style) =>
		buttons.push(button(token, action, label, style));
	let detail = status;
	if (phase === "ringing") {
		detail = offer.isVideo
			? "Incoming video call · Answer on your phone for video."
			: "Incoming voice call";
		if (config.enabled)
			controls(
				"answer",
				offer.isVideo ? "Answer with audio" : "Answer",
				ButtonStyle.Success,
			);
		if (config.enabled) controls("decline", "Decline", ButtonStyle.Danger);
		if (config.receptionist) {
			controls("mail", "Send to voicemail");
			detail += `\nVoicemail <t:${Math.ceil(session.deadline / 1000)}:R>.`;
		}
	} else if (phase === "active") {
		detail = `Connected <t:${Math.floor(session.started / 1000)}:R> · Managed by <@${controller}>\nJoining shares your microphone with WhatsApp.`;
		controls("join", "Join call", ButtonStyle.Success);
		controls("hangup", "Hang up", ButtonStyle.Danger);
	} else if (phase === "waiting" || phase === "connecting") {
		detail =
			phase === "waiting"
				? `Waiting for <@${controller}> to join voice…`
				: offer
					? "Connecting…"
					: "Calling…";
		controls("hangup", "Cancel", ButtonStyle.Danger);
	} else if (phase === "done" && config.enabled)
		controls("callback", "Call back");
	return {
		content: `📞 **${escapeMarkdown(name.slice(0, 100))}** · ${detail}`,
		allowedMentions: { parse: [] },
		components: buttons.length ? row(...buttons) : [],
	};
}
