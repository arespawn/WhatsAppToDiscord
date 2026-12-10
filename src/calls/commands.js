import {
	PermissionFlagsBits as P,
	ApplicationCommandOptionType as Type,
} from "discord.js";
import state from "../state.js";
import storage from "../storage.js";
import { calls } from "./bridge.js";
import { requiredPermissions } from "./room.js";
import { normalizeCalls } from "./settings.js";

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
export const callCommands = {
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
	calls: admin("Allow live Discord voice calls.", [toggle], (c, o) => {
		c.enabled = o.getBoolean("enabled");
		return c.enabled
			? "Voice calls enabled. Check /callstatus for permissions and access."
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
						"Choose one person or one role. Use /callaccess for everyone.",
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
			const permissions = i.guild.members.me.permissions;
			const missing = Object.entries(P)
				.filter(
					([, flag]) =>
						requiredPermissions.includes(flag) && !permissions.has(flag),
				)
				.map(([key]) => key);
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
						(calls.socket ? "connected" : "disconnected") +
						" · Call engine " +
						(calls.manager ? "loaded" : "inactive") +
						" · " +
						(calls.current?.phase ?? "idle"),
					`Routing ${state.settings.oneWay}`,
					missing.length
						? `Missing guild permissions — ${missing.join(", ")}`
						: "Voice room permissions ready.",
					permissions.has(P.MoveMembers)
						? "Automatic voice moves enabled."
						: "Members will need to join manually.",
				].join("\n"),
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
		await i.editReply("Call control failed. Check /callstatus.");
	}
}
