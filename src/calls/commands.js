import {
	PermissionFlagsBits as P,
	ApplicationCommandOptionType as Type,
} from "discord.js";
import {
	missingServerPermissions,
	voicePermissions,
} from "../discordPermissions.js";
import state from "../state.js";
import storage from "../storage.js";
import { calls } from "./bridge.js";
import { changeGreeting, greeting } from "./greetings.js";
import { defaultMissedText, normalizeCalls } from "./settings.js";

const option = (type, name, description, required = false, extra = {}) => ({
	type,
	name,
	description,
	required,
	...extra,
});
const choices = (...values) => ({
	choices: values.map((value) => ({ name: value, value })),
});
const toggle = option(
	Type.Boolean,
	"enabled",
	"Turn this feature on or off",
	true,
);
function admin(description, options, execute) {
	return {
		description,
		options,
		async execute(ctx) {
			const i = ctx.interaction;
			if (
				!ctx.isControlChannel ||
				i.guildId !== state.settings.GuildID ||
				!i.memberPermissions?.has(P.Administrator)
			)
				return ctx.reply(
					"Only administrators can manage calls in the control channel.",
				);
			const c = normalizeCalls(state.settings.Calls);
			const result = await execute(c, i.options, i);
			if (typeof result !== "string") return ctx.reply(result);
			state.settings.Calls = normalizeCalls(c);
			await storage.saveSettings();
			await calls.refresh();
			return ctx.replyPartitioned(result);
		},
	};
}
const mailStatus = (c) =>
	`Voicemail ${c.receptionist ? "on" : "off"} · Pick up after ${c.ringSeconds}s · Record up to ${c.recordSeconds}s · Missed-call reply ${c.reply} · Cooldown ${c.cooldownMinutes} min`;
export const callCommands = {
	voicemail: admin(
		"Turn automatic pickup and voicemail recording on or off.",
		[toggle],
		(c, o) => {
			c.receptionist = o.getBoolean("enabled");
			return c.receptionist
				? "Voicemail is on. Check /voicemail preview and /calls status."
				: "Voicemail is off. Missed-call replies have their own setting.";
		},
	),
	voicemailsettings: admin(
		"Configure voicemail timing and automatic missed-call replies.",
		[
			option(
				Type.Integer,
				"ring_seconds",
				"Seconds to wait before pickup",
				false,
				{ min_value: 5, max_value: 45 },
			),
			option(
				Type.Integer,
				"record_seconds",
				"Maximum voicemail length in seconds",
				false,
				{ min_value: 10, max_value: 180 },
			),
			option(
				Type.String,
				"reply",
				"WhatsApp follow-up after a missed or declined call",
				false,
				choices("off", "text", "voice"),
			),
			option(
				Type.Integer,
				"cooldown_minutes",
				"Minimum time between replies to the same caller",
				false,
				{ min_value: 1, max_value: 1440 },
			),
		],
		(c, o) => {
			c.ringSeconds = o.getInteger("ring_seconds") ?? c.ringSeconds;
			c.recordSeconds = o.getInteger("record_seconds") ?? c.recordSeconds;
			c.cooldownMinutes = o.getInteger("cooldown_minutes") ?? c.cooldownMinutes;
			c.reply = o.getString("reply") ?? c.reply;
			return mailStatus(c);
		},
	),
	missedtext: admin(
		"Customize the WhatsApp text sent after a missed or declined call.",
		[
			option(Type.String, "text", "Your message", false, {
				max_length: 1500,
				min_length: 1,
			}),
			option(Type.Boolean, "reset", "Restore the bilingual default"),
		],
		(c, o) => {
			const text = o.getString("text")?.trim();
			const reset = o.getBoolean("reset");
			if (Boolean(text) === Boolean(reset))
				return { content: "Provide a message or choose reset." };
			c.text = reset ? defaultMissedText : text;
			return "Text saved. Use /voicemail settings reply:text to send it.";
		},
	),
	voicemailpreview: admin(
		"Preview both greetings and the missed-call text without placing a call.",
		[],
		(c) => {
			const files = [
				{ attachment: greeting("live"), name: "greeting.wav" },
				{ attachment: greeting("reply"), name: "missed-call.ogg" },
			];
			if (
				files.some(
					(file) =>
						file.attachment.length > state.settings.DiscordFileSizeLimit,
				)
			)
				return { content: "The audio exceeds your Discord upload limit." };
			return {
				content: `${mailStatus(c)}\n\n${c.text}`,
				allowedMentions: { parse: [] },
				files,
			};
		},
	),
	voicemailgreeting: admin(
		"Replace a recording or restore the built-in voice.",
		[
			option(
				Type.String,
				"kind",
				"Greeting to change",
				true,
				choices("live", "reply"),
			),
			option(
				Type.Attachment,
				"file",
				"16 kHz mono PCM WAV for calls or mono Ogg Opus for replies",
			),
			option(Type.Boolean, "reset", "Restore the bilingual recording"),
		],
		async (_c, o) => ({
			content: await changeGreeting(
				o.getString("kind"),
				o.getAttachment("file"),
				o.getBoolean("reset"),
			),
		}),
	),

	call: {
		description: "Start a WhatsApp voice call in this linked direct chat.",
		async execute(ctx) {
			return ctx.reply(await calls.dial(ctx.interaction));
		},
	},
	hangup: {
		description: "End the WhatsApp call you control in this chat.",
		async execute(ctx) {
			return ctx.reply(
				await calls.action(ctx.interaction, "hangup", calls.current?.token),
			);
		},
	},
	calls: admin("Allow live Discord voice calls.", [toggle], (c, o, i) => {
		const enabled = o.getBoolean("enabled");
		if (enabled) {
			const missing = missingServerPermissions(i.guild, voicePermissions);
			if (missing)
				return {
					content: `${missing}\nRun /calls enable enabled:true again after granting access.`,
				};
		}
		c.enabled = enabled;
		return c.enabled
			? "Voice calls enabled. Check /calls status for permissions and access."
			: "Voice calls disabled.";
	}),
	callaccess: admin(
		"Choose who can place and answer calls.",
		[
			option(
				Type.String,
				"mode",
				"Call managers",
				true,
				choices("operators", "everyone"),
			),
		],
		(c, o) => {
			c.access = o.getString("mode");
			return c.access === "operators"
				? "Only the configured operators can manage calls."
				: "Everyone who can read the linked chat can manage calls.";
		},
	),
	calloperator: admin(
		"Add, remove or list call operators.",
		[
			option(
				Type.String,
				"action",
				"Operator list action",
				true,
				choices("add", "remove", "list"),
			),
			option(Type.User, "user", "Discord user"),
			option(Type.Role, "role", "Discord role"),
		],
		(c, o) => {
			const action = o.getString("action"),
				user = o.getUser("user"),
				role = o.getRole("role");
			if (action === "list")
				return [
					"Call operators",
					...c.users.map((id) => `User ${id}`),
					...c.roles.map((id) => `Role ${id}`),
				].join("\n");
			if (
				Boolean(user) === Boolean(role) ||
				user?.bot ||
				role?.id === state.settings.GuildID
			)
				return {
					content:
						"Choose one person or one role. Use /calls access for everyone.",
				};
			const field = user ? "users" : "roles",
				id = user?.id ?? role.id;
			c[field] =
				action === "add"
					? [...new Set([...c[field], id])]
					: c[field].filter((entry) => entry !== id);
			return "Updated the call operators.";
		},
	),
	callstatus: admin(
		"Check voice support and call settings.",
		[],
		(c, _o, i) => {
			const permissions = i.guild.members.me?.permissions;
			const missing = missingServerPermissions(i.guild, voicePermissions);
			return {
				content: [
					"Voice calls " +
						(c.enabled ? "on" : "off") +
						" · " +
						c.access +
						" · " +
						c.users.length +
						" users, " +
						c.roles.length +
						" roles",
					"WhatsApp " +
						(calls.connected ? "connected" : "disconnected") +
						" · Call engine " +
						(calls.manager ? "loaded" : "inactive") +
						" · " +
						(calls.current?.phase ?? "idle"),
					state.runtimeWarning,
					calls.engineIssue,
					`Routing ${state.settings.oneWay}`,
					mailStatus(c),
					missing || "Voice room permissions ready.",
					permissions?.has(P.MoveMembers)
						? "Automatic voice moves enabled."
						: "Members will need to join manually.",
				]
					.filter(Boolean)
					.join("\n"),
			};
		},
	),
};
export async function callButton(i) {
	await i.deferReply({ ephemeral: true });
	const [, token, action] = i.customId.split(":");
	try {
		await i.editReply(await calls.action(i, action, token));
	} catch {
		await i.editReply("Call control failed. Check /calls status.");
	}
}
