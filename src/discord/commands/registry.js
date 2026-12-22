import { ApplicationCommandOptionType as Type } from "discord.js";
import { callCommands } from "../../calls/commands.js";
import { bridgeCommands } from "./bridge.js";
import { channelsCommands } from "./channels.js";
import { contactsCommands } from "./contacts.js";
import { downloadsCommands } from "./downloads.js";
import { extraCommands } from "./extra.js";
import { maintenanceCommands } from "./maintenance.js";
import { newsletterAdminCommands } from "./newsletterAdmin.js";
import { newsletterMessagesCommands } from "./newsletterMessages.js";
import { newsletterSettingsCommands } from "./newsletterSettings.js";
import { pollsCommands } from "./polls.js";
import { settingsCommands } from "./settings.js";
import { setupCommands } from "./setup.js";

const commandHandlers = {
	...callCommands,
	...setupCommands,
	...newsletterSettingsCommands,
	...newsletterMessagesCommands,
	...newsletterAdminCommands,
	...pollsCommands,
	...channelsCommands,
	...contactsCommands,
	...settingsCommands,
	...downloadsCommands,
	...bridgeCommands,
	...maintenanceCommands,
	...extraCommands,
	help: {
		description: "Find a command by its old or current name.",
		options: [
			{
				name: "query",
				type: Type.String,
				description: "Former command name or part of the current path.",
			},
		],
		async execute(ctx) {
			const query = ctx
				.getStringOption("query")
				?.trim()
				.toLowerCase()
				.replace(/^\//u, "");
			const link = "https://arespawn.github.io/WhatsAppToDiscord/#/commands";
			if (!query)
				return ctx.reply(
					`Search by name with \`/bot help query:pairwithcode\` or see all commands at ${link}`,
				);
			const matches = [];
			for (const [path, name] of routes) {
				if (name.includes(query) || path.includes(query)) {
					const former = path === name ? "" : ` (formerly \`/${name}\`)`;
					matches.push(`\`/${path}\`${former}`);
				}
			}
			if (!matches.length) return ctx.reply(`No matching command. See ${link}`);
			return ctx.replyPartitioned(matches.join("\n"));
		},
	},
	unknown: {
		register: false,
		async execute(ctx) {
			await ctx.reply(
				"Unknown command. Reopen the command menu or search with /bot help.",
			);
		},
	},
};

// Stable IDs also identify the old shortcuts in /bot help. Never dispatch an
// interaction directly by ID, since some old shortcuts are now group names.
const paths = {
	chatinfo: "chat info",
	start: "chat start",
	defaultchat: "chat default",
	threadnotifications: "chat threads notifications",
	threadtargets: "chat threads targets",
	link: "chat link",
	move: "chat move",
	list: "contacts list",
	setavatar: "contacts avatar set",
	resetavatar: "contacts avatar reset",
	linkmention: "contacts mention link",
	unlinkmention: "contacts mention unlink",
	mentionlinks: "contacts mention list",
	jidinfo: "contacts jid",
	addtowhitelist: "whitelist add",
	removefromwhitelist: "whitelist remove",
	listwhitelist: "whitelist list",
	newslettercreate: "newsletter create",
	newsletterupdate: "newsletter edit",
	newsletterpicture: "newsletter picture",
	newsletteradmincount: "newsletter admin count",
	newslettersubscribers: "newsletter subscribers",
	newsletterfollow: "newsletter follow",
	newsletterunfollow: "newsletter unfollow",
	newslettermute: "newsletter mute",
	newsletterunmute: "newsletter unmute",
	newsletterupdatename: "newsletter name",
	newsletterupdatedescription: "newsletter description",
	newslettermessages: "newsletter messages",
	newslettermessagedebug: "newsletter debug",
	newslettersubscribeupdates: "newsletter subscribe",
	newslettermetadata: "newsletter metadata",
	newsletterinviteinfo: "newsletter invite",
	newsletterchangeowner: "newsletter admin transfer",
	newsletterdemote: "newsletter admin demote",
	newsletterdelete: "newsletter delete",
	newsletterurlfallback: "newsletter links",
	setdcprefix: "appearance prefix text",
	dcprefix: "appearance prefix discord",
	waprefix: "appearance prefix whatsapp",
	waplatformsuffix: "appearance platform",
	hidephonenumbers: "appearance phone masking",
	deletes: "bridge deletes",
	publishing: "bridge publishing",
	changenotifications: "bridge change notifications",
	oneway: "bridge direction",
	redirectbots: "bridge redirect bots",
	redirectwebhooks: "bridge redirect webhooks",
	redirectannouncements: "bridge redirect announcements",
	readreceipts: "receipts enable",
	dmreadreceipts: "receipts direct",
	publicreadreceipts: "receipts public",
	reactionreadreceipts: "receipts reactions",
	waaudiomp3: "media mp3",
	waupload: "media upload",
	waembeds: "media embeds",
	setfilesizelimit: "media file limit",
	setwamediaburstsize: "media burst",
	localdownloads: "downloads enable",
	getdownloadmessage: "downloads message show",
	setdownloadmessage: "downloads message set",
	getdownloaddir: "downloads directory show",
	setdownloaddir: "downloads directory set",
	setdownloadlimit: "downloads limit",
	localdownloadserver: "downloads server enable",
	setlocaldownloadserverport: "downloads server port",
	setlocaldownloadserverhost: "downloads server host",
	setlocaldownloadserverbindhost: "downloads server bind",
	setdownloadlinkttl: "downloads expiry",
	setdownloadmaxage: "downloads retention",
	setdownloadminfree: "downloads reserve",
	httpsdownloadserver: "downloads https",
	sethttpscert: "downloads certificates",
	call: "calls start",
	hangup: "calls hangup",
	calls: "calls enable",
	callaccess: "calls access",
	calloperator: "calls operator",
	callstatus: "calls status",
	voicemail: "voicemail enable",
	voicemailsettings: "voicemail settings",
	missedtext: "voicemail text",
	voicemailpreview: "voicemail preview",
	voicemailgreeting: "voicemail greeting",
	permissions: "bot permissions",
	ping: "bot ping",
	help: "bot help",
	pairwithcode: "bot pair",
	resync: "bot resync",
	autosaveinterval: "bot autosave",
	lastmessagestorage: "bot storage",
	restart: "bot restart",
	updatechannel: "update channel",
	update: "update apply",
	checkupdate: "update check",
	skipupdate: "update skip",
	rollback: "update rollback",
	poll: "poll create",
	setpinduration: "message pin duration",
};

const descriptions = {
	chat: "Start conversations and manage linked channels and threads.",
	contacts: "Find contacts and manage avatars and mentions.",
	whitelist: "Choose which channels can bridge messages.",
	newsletter: "Manage WhatsApp newsletters and their posts.",
	appearance: "Configure names, prefixes and phone number masking.",
	bridge: "Configure the flow of messages and notifications.",
	receipts: "Manage read receipts.",
	media: "Control media uploads, previews and limits.",
	downloads: "Configure local attachments and the download server.",
	calls: "Place and manage WhatsApp voice calls.",
	voicemail: "Configure voicemail and missed-call replies.",
	bot: "Get help, pair WhatsApp and maintain the bot.",
	update: "Check for updates and manage the installed version.",
	poll: "Create and interact with WhatsApp polls.",
	message: "Manage WhatsApp messages.",
	event: "Respond to WhatsApp events.",
	send: "Send interactive WhatsApp messages.",
	location: "Request a location in a WhatsApp chat.",
	group: "Manage WhatsApp group alerts and reports.",
};

const routes = new Map();
const slashCommands = [];

for (const [name, def] of Object.entries(commandHandlers)) {
	if (def.register === false) continue;
	const path = Object.hasOwn(paths, name) ? paths[name] : name;
	const parts = path.split(" ");
	const top = parts[0];
	if (
		![2, 3].includes(parts.length) ||
		!Object.hasOwn(descriptions, top) ||
		routes.has(path)
	)
		throw new Error(`Invalid or duplicate command path: ${path}`);
	routes.set(path, name);
	let root = slashCommands.find((c) => c.name === top);
	if (!root) {
		root = { name: top, description: descriptions[top], options: [] };
		slashCommands.push(root);
	}
	let parent = root;
	if (parts.length === 3) {
		const group = parts[1];
		parent = root.options.find((o) => o.name === group);
		if (!parent) {
			parent = {
				name: group,
				description: `Manage ${top} ${group}.`,
				type: Type.SubcommandGroup,
				options: [],
			};
			root.options.push(parent);
		}
		if (parent.type !== Type.SubcommandGroup)
			throw new Error(`Conflicting subcommand: ${path}`);
	}
	const action = parts.at(-1);
	const options = def.options ?? [];
	if (parent.options.some((o) => o.name === action))
		throw new Error(`Duplicate subcommand: ${path}`);
	parent.options.push({
		name: action,
		type: Type.Subcommand,
		description: def.description,
		options,
	});
	if (
		root.options.length > 25 ||
		parent.options.length > 25 ||
		options.length > 25
	)
		throw new Error(`Too many command options: ${path}`);
}

function resolveCommand(interaction) {
	const sub = interaction.options?.getSubcommand?.(false);
	if (!sub) return "unknown";
	const group = interaction.options?.getSubcommandGroup?.(false);
	const path = [interaction.commandName, group, sub].filter(Boolean).join(" ");
	return routes.get(path) ?? "unknown";
}

export { commandHandlers, resolveCommand, slashCommands };
