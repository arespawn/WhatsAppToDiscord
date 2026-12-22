import {
	ComponentType,
	ApplicationCommandOptionType as Type,
} from "discord.js";
import { directUser } from "../../internal/directUser.js";
import { replyOptions, webLink } from "../../whatsapp/interactive.js";
import {
	actionMessage,
	actionTarget,
	canPostToGroup,
	sendAction,
} from "../actionAccess.js";

const unavailable =
	"This action needs an administrator or operator in an eligible linked chat.";
const stale =
	"The message, its choices or your access changed. Open the picker again.";

const field = (name, description, required = true) => ({
	name,
	description,
	required,
	type: Type.String,
});
const textOption = field("text", "Message shown above the action.");
const formatOption = {
	...field(
		"format",
		"Some Macs hide the whole copy-button message. Choose plain text for compatibility.",
	),
	choices: [
		{ name: "Plain text (works on Mac)", value: "plain" },
		{
			name: "Interactive (some Macs hide copy-button messages)",
			value: "interactive",
		},
	],
};

async function deliver(i, jid, content, options) {
	try {
		if (jid.endsWith("@g.us") && !(await canPostToGroup(i, jid)))
			return "The linked account cannot post to this group.";
		const sent = await sendAction(jid, content, options);
		if (sent?.key?.id) return "Sent to WhatsApp.";
	} catch {
		// Transport errors may contain offer codes, links or quoted messages.
	}
	return "Could not confirm delivery. Check WhatsApp before trying again.";
}

function offerCommand(copy) {
	return {
		description: copy
			? "Send a copy button or plain text. Some Macs hide copy buttons."
			: "Send a WhatsApp offer with a code or link and optional expiry.",
		options: copy
			? [textOption, field("code", "Text to copy."), formatOption]
			: [
					textOption,
					formatOption,
					field("code", "Code to copy on tap.", false),
					field("link", "HTTP or HTTPS offer link.", false),
					field(
						"expires",
						"Future ISO date and time with a zone, e.g. 2030-05-01T10:00Z.",
						false,
					),
				],
		async execute(ctx) {
			const jid = await actionTarget(ctx.interaction);
			if (!jid) return ctx.reply(unavailable);
			const title = ctx.getStringOption("text")?.trim();
			const format = ctx.getStringOption("format");
			const code = ctx.getStringOption("code")?.trim();
			const link = !copy && ctx.getStringOption("link")?.trim();
			const expires = !copy && ctx.getStringOption("expires")?.trim();
			if (!["plain", "interactive"].includes(format))
				return ctx.reply(
					"Some Macs hide copy-button messages. Choose plain text or interactive.",
				);
			if (!title || (!code && !link) || (link && !webLink(link)))
				return ctx.reply(
					copy
						? "Provide text and a code."
						: "Provide text and a code or an HTTP(S) link without credentials.",
				);
			const lines = [title];
			if (code) lines.push(code);
			if (link) lines.push(link);
			const offer = { text: title };
			if (code) offer.copyCode = code;
			if (link) offer.url = link;
			if (expires) {
				try {
					offer.expirationTime =
						globalThis.Temporal.Instant.from(expires).epochMilliseconds;
				} catch {}
				if (!(offer.expirationTime > Date.now()))
					return ctx.reply(
						"Use a future date and time with a time zone, e.g. 2030-05-01T10:00Z.",
					);
				lines.push(`Expires ${new Date(offer.expirationTime).toISOString()}`);
			}
			const body = lines.join("\n");
			if (body.length > 1024)
				return ctx.reply("Keep the full message within 1,024 characters.");
			const nativeFlow = copy
				? { buttons: [{ type: "cta_copy", text: "Copy", code }] }
				: { buttons: [], limitedTimeOffer: offer };
			const content =
				format === "plain"
					? { text: body, linkPreview: null }
					: { interactive: { body, nativeFlow } };
			return ctx.reply(await deliver(ctx.interaction, jid, content));
		},
	};
}

function choiceCommand(list) {
	return {
		description: list
			? "Send a single-select WhatsApp list."
			: "Send WhatsApp quick reply buttons.",
		options: [
			textOption,
			field(
				"options",
				"2–10 distinct comma-separated options, up to 20 characters each.",
			),
		],
		async execute(ctx) {
			const jid = await actionTarget(ctx.interaction);
			if (!jid) return ctx.reply(unavailable);
			const body = ctx.getStringOption("text")?.trim();
			const labels = (ctx.getStringOption("options") ?? "")
				.split(",")
				.map((label) => label.trim());
			if (
				!body ||
				body.length > 1024 ||
				labels.length < 2 ||
				labels.length > 10 ||
				labels.some(
					(label) => !label || label.length > 20 || /\p{Cc}/u.test(label),
				) ||
				new Set(labels.map((label) => label.normalize("NFKC").toLowerCase()))
					.size !== labels.length
			)
				return ctx.reply(
					"Provide text up to 1,024 characters and 2–10 distinct options up to 20 characters each.",
				);
			const content = list
				? {
						list: {
							body,
							buttonText: "Choose",
							sections: [
								{
									rows: labels.map((title, index) => ({
										id: String(index + 1),
										title,
									})),
								},
							],
						},
					}
				: {
						replyButtons: {
							body,
							buttons: labels.map((text, index) => ({
								id: String(index + 1),
								text,
							})),
						},
					};
			return ctx.reply(await deliver(ctx.interaction, jid, content));
		},
	};
}

async function reply(ctx) {
	const { interaction } = ctx;
	const jid = await actionTarget(interaction);
	if (!jid) return ctx.reply(unavailable);
	const input = ctx.getStringOption("message");
	const original = await actionMessage(interaction, jid, input);
	const options = replyOptions(original?.message);
	if (!original || original.key.fromMe || !options.length)
		return ctx.reply(
			"Choose an available incoming quick reply or list in this chat. Other actions must be handled in WhatsApp.",
		);
	// A changed question can reuse the same option IDs and labels.
	const snapshot = JSON.stringify([original.key, original.message]);
	const customId = `wa-reply:${interaction.id}`;
	const menu = await ctx.reply({
		content: "Choose one option to reply from the linked WhatsApp account.",
		components: [
			{
				type: ComponentType.ActionRow,
				components: [
					{
						type: ComponentType.StringSelect,
						custom_id: customId,
						options: options.map(({ label }, index) => ({
							label,
							value: String(index),
						})),
					},
				],
			},
		],
		allowedMentions: { parse: [] },
	});
	const finish = (content) =>
		interaction.editReply({ content, components: [] });
	const click = await menu
		.awaitMessageComponent({
			componentType: ComponentType.StringSelect,
			time: 60000,
			filter: (i) =>
				i.customId === customId && i.user.id === interaction.user.id,
		})
		.catch(() => null);
	if (!click) return finish("The picker expired. No reply was sent.");
	await click.deferUpdate();
	const selected = options.find(
		(_, index) =>
			click.values?.length === 1 && String(index) === click.values[0],
	);
	if (
		!selected ||
		click.channelId !== interaction.channelId ||
		(await actionTarget(click)) !== jid
	)
		return finish(stale);
	const current = await actionMessage(click, jid, input);
	if (!current || JSON.stringify([current.key, current.message]) !== snapshot)
		return finish(stale);
	return finish(
		await deliver(click, jid, selected.content, { quoted: current }),
	);
}

export const interactiveCommands = {
	"send offer": offerCommand(false),
	"send copy": offerCommand(true),
	"send buttons": choiceCommand(false),
	"send list": choiceCommand(true),
	"location request": {
		description:
			"Ask the linked WhatsApp contact to share their location voluntarily.",
		options: [],
		async execute(ctx) {
			const jid = await actionTarget(ctx.interaction);
			if (!jid) return ctx.reply(unavailable);
			if (!directUser(jid))
				return ctx.reply(
					"Location requests are available only in direct chats.",
				);
			return ctx.reply(
				await deliver(ctx.interaction, jid, { requestLocation: true }),
			);
		},
	},
	"message reply": {
		description: "Choose a reply to an incoming WhatsApp button or list.",
		options: [field("message", "Discord message ID or link in this chat.")],
		execute: reply,
	},
};
