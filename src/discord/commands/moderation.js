import { ApplicationCommandOptionType as Type } from "discord.js";

import state from "../../state.js";
import storage from "../../storage.js";
import { allowsWhatsAppToDiscord } from "../../whatsapp/routing.js";
import {
	actionMessage,
	actionTarget,
	administrator,
	groupMembership,
	sendAction,
} from "../actionAccess.js";

const message = {
	name: "message",
	type: Type.String,
	description: "Discord message link or ID in this chat.",
	required: true,
};
const enabled = {
	name: "enabled",
	type: Type.Boolean,
	description: "Enable or disable this setting.",
	required: true,
};
const confirm = (description) => ({
	name: "confirm",
	type: Type.Boolean,
	description,
	required: true,
});

function control(description, options, edit) {
	return {
		description,
		options,
		async execute(ctx) {
			if (!ctx.isControlChannel || !administrator(ctx.interaction))
				return ctx.reply(
					"Only administrators in the control channel can change this setting.",
				);
			const result = edit(ctx);
			if (typeof result === "string") return ctx.reply(result);
			const { key, value, text } = result;
			const previous = state.settings[key];
			state.settings[key] = value;
			try {
				await storage.saveSettings();
			} catch {
				if (state.settings[key] === value) state.settings[key] = previous;
				return ctx.reply("Couldn't save that setting.");
			}
			return ctx.reply(text);
		},
	};
}

function linked(description, options, execute) {
	return {
		description,
		options,
		async execute(ctx) {
			const jid = await actionTarget(ctx.interaction);
			if (!jid)
				return ctx.reply(
					"This action requires an administrator or operator in a permitted, linked chat.",
				);
			if (
				options.some((o) => o.name === "confirm") &&
				ctx.getBooleanOption("confirm") !== true
			)
				return ctx.reply("No change made. Set confirm to true to proceed.");
			try {
				return await execute(ctx, jid, state.waClient);
			} catch {
				return ctx.reply(
					"Couldn't confirm this action. Check WhatsApp before trying again.",
				);
			}
		},
	};
}

function keep(undo) {
	const action = undo ? "unkeep" : "keep";
	return linked(
		undo
			? "Stop keeping a disappearing WhatsApp message."
			: "Keep a disappearing message in WhatsApp.",
		[
			message,
			confirm(
				undo
					? "Allow this message to disappear for everyone."
					: "Keep this message for everyone in WhatsApp.",
			),
		],
		async (ctx, jid, socket) => {
			if (jid.endsWith("@g.us") && !(await activeGroup(socket, jid)))
				return ctx.reply(
					"Check the linked account's group membership and suspension status.",
				);
			const row = await actionMessage(
				ctx.interaction,
				jid,
				ctx.getStringOption("message"),
			);
			if (!row || state.waClient !== socket)
				return ctx.reply("Choose an available message from this chat.");
			if (undo && row.key.fromMe)
				return ctx.reply(
					"Unkeeping your own message may revoke it. Use WhatsApp to review it.",
				);
			const content = row.message;
			const parts = Object.values(content.ephemeralMessage?.message ?? content);
			const seconds = Number(
				row.ephemeralDuration ||
					parts.find((part) => part?.contextInfo?.expiration > 0)?.contextInfo
						.expiration,
			);
			const disappearing = content.ephemeralMessage || seconds > 0;
			if (
				!undo &&
				seconds > 0 &&
				Number(row.messageTimestamp) > 0 &&
				Number(row.messageTimestamp) + seconds <= Date.now() / 1000
			)
				return ctx.reply(
					"This message's disappearing timer has already elapsed.",
				);
			if (!disappearing)
				return ctx.reply(
					"This message has no disappearing timer that WA2DC can verify.",
				);
			await sendAction(jid, { [action]: row.key });
			return ctx.reply(
				undo
					? "Asked WhatsApp to stop keeping this message."
					: "Asked WhatsApp to keep this message.",
			);
		},
	);
}

async function activeGroup(socket, jid) {
	const metadata = await socket.groupMetadata(jid);
	if (
		metadata.id !== jid ||
		metadata.suspended ||
		socket !== state.waClient ||
		!groupMembership(metadata, socket.user)
	)
		return null;
	return metadata;
}

function group(description, options, adminOnly, execute) {
	return linked(description, options, async (ctx, jid, socket) => {
		const i = ctx.interaction;
		if (!jid.endsWith("@g.us"))
			return ctx.reply("Use a linked WhatsApp group.");
		if (adminOnly && !administrator(i))
			return ctx.reply("Only Discord administrators can manage reports.");
		const metadata = await activeGroup(socket, jid);
		if (!metadata || (await actionTarget(i)) !== jid)
			return ctx.reply("Check the group link and try again.");
		if (adminOnly && groupMembership(metadata, socket.user) !== "admin")
			return ctx.reply("The linked WhatsApp account must be a group admin.");
		return execute(ctx, jid, socket, metadata);
	});
}

async function listReports(ctx, jid, socket) {
	if (!allowsWhatsAppToDiscord())
		return ctx.reply("WhatsApp to Discord delivery is disabled.");
	const reports = await socket.groupFetchAdminReports(jid);
	if (!reports.length) return ctx.reply("No reported messages.");
	const i = ctx.interaction;
	const lines = [`Reported messages: ${reports.length}`];
	for (const report of reports.slice(0, 20)) {
		const id = state.lastMessages?.[report.messageId];
		const dates = report.reporters
			.map((r) => r.timestamp)
			.filter((v) => Number.isSafeInteger(v) && v > 0);
		const last = dates.length ? ` · <t:${Math.max(...dates)}:f>` : "";
		const count = report.reporters.length;
		const target = id && (await actionMessage(i, jid, id));
		const link =
			target?.key.id === report.messageId
				? `[Open message](https://discord.com/channels/${i.guildId}/${i.channelId}/${id})`
				: "Message unavailable";
		lines.push(`${link} — ${count} report${count === 1 ? "" : "s"}${last}`);
	}
	if (reports.length > 20)
		lines.push("Showing the first 20. See WhatsApp for the rest.");
	if (
		socket !== state.waClient ||
		!allowsWhatsAppToDiscord() ||
		!administrator(i) ||
		(await actionTarget(i)) !== jid
	)
		return ctx.reply("The chat or its permissions changed.");
	return ctx.replyPartitioned(lines.join("\n"));
}

export const moderationCommands = {
	"bot operator": control(
		"Set, clear or check the role for new WhatsApp actions.",
		[
			{
				name: "action",
				type: Type.String,
				required: true,
				description: "Choose what to do.",
				choices: ["set", "clear", "show"].map((name) => ({
					name,
					value: name,
				})),
			},
			{
				name: "role",
				type: Type.Role,
				description: "Role allowed to act as the linked account.",
			},
		],
		(ctx) => {
			const action = ctx.getStringOption("action");
			if (action === "show")
				return state.settings.ActionOperatorRole
					? `Operator role ID: ${state.settings.ActionOperatorRole}`
					: "Only administrators can use these actions.";
			const role = ctx.getRoleOption("role");
			if (
				action !== "clear" &&
				(action !== "set" ||
					!role ||
					role.managed ||
					role.id === ctx.interaction.guildId)
			)
				return "Choose a regular role other than @everyone.";
			return {
				key: "ActionOperatorRole",
				value: action === "set" ? role.id : null,
				text:
					action === "set"
						? "Updated the WhatsApp operator role."
						: "Only administrators can use these actions.",
			};
		},
	),
	"group alerts": control(
		"Notify linked chats when WhatsApp suspends or restores a group.",
		[enabled],
		(ctx) => ({
			key: "GroupSuspensionAlerts",
			value: ctx.getBooleanOption("enabled"),
			text: "Updated group alerts. Status settings are unchanged.",
		}),
	),
	"message keep": keep(false),
	"message unkeep": keep(true),
	"group report": group(
		"Report a message to this WhatsApp group's admins.",
		[
			message,
			confirm("Report this message using the linked WhatsApp account."),
		],
		false,
		async (ctx, jid, socket, metadata) => {
			if (!metadata.allowAdminReports)
				return ctx.reply("This group does not accept admin reports.");
			const row = await actionMessage(
				ctx.interaction,
				jid,
				ctx.getStringOption("message"),
			);
			if (!row || row.key.fromMe || state.waClient !== socket)
				return ctx.reply(
					"Choose another member's available message in this chat.",
				);
			await socket.groupReportMessageToAdmins(jid, row.key.id);
			return ctx.reply("Reported the message to the WhatsApp group admins.");
		},
	),
	"group reports": group(
		"Privately list reports for this WhatsApp group.",
		[],
		true,
		listReports,
	),
	"group reporting": group(
		"Allow or disable reports to WhatsApp group admins.",
		[enabled, confirm("Change this setting for the whole WhatsApp group.")],
		true,
		async (ctx, jid, socket) => {
			await socket.groupAllowAdminReports(jid, ctx.getBooleanOption("enabled"));
			return ctx.reply("Updated admin reporting for this WhatsApp group.");
		},
	),
};
