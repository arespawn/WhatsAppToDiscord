import { ApplicationCommandOptionType } from "discord.js";
import state from "../../state.js";
import storage from "../../storage.js";
import utils from "../../utils.js";

const contactsCommands = {
	linkmention: {
		description:
			"Link a WhatsApp contact to a Discord user so WhatsApp @mentions ping them in Discord.",
		options: [
			{
				name: "contact",
				description: "Number with country code or contact name.",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
			{
				name: "user",
				description: "Target Discord user to mention.",
				type: ApplicationCommandOptionType.User,
				required: true,
			},
		],
		async execute(ctx) {
			const contact = ctx.getStringOption("contact");
			const user = ctx.getUserOption("user");
			if (!contact || !user?.id) {
				await ctx.reply(
					"Usage: `/contacts mention link contact:<name or number> user:<@user>`.",
				);
				return;
			}

			const jid = utils.whatsapp.toJid(contact);
			if (!jid) {
				await ctx.reply(`Couldn't find \`${contact}\`.`);
				return;
			}

			const formatted = utils.whatsapp.formatJid(jid);

			if (
				!state.settings.WhatsAppDiscordMentionLinks ||
				typeof state.settings.WhatsAppDiscordMentionLinks !== "object"
			) {
				state.settings.WhatsAppDiscordMentionLinks = {};
			}
			state.settings.WhatsAppDiscordMentionLinks[formatted] = user.id;

			await storage.saveSettings().catch(() => {});

			const name = utils.whatsapp.jidToName(formatted);
			const displayJid = utils.whatsapp.formatJidForDisplay(formatted);
			await ctx.reply(
				`Linked WhatsApp contact **${name}** (${displayJid}) to <@${user.id}>.`,
			);
		},
	},
	unlinkmention: {
		description: "Remove a WhatsApp→Discord mention link for a contact.",
		options: [
			{
				name: "contact",
				description: "Number with country code or contact name.",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
		],
		async execute(ctx) {
			const contact = ctx.getStringOption("contact");
			if (!contact) {
				await ctx.reply(
					"Usage: `/contacts mention unlink contact:<name or number>`.",
				);
				return;
			}

			const jid = utils.whatsapp.toJid(contact);
			if (!jid) {
				await ctx.reply(`Couldn't find \`${contact}\`.`);
				return;
			}

			const formatted = utils.whatsapp.formatJid(jid);

			const links = state.settings?.WhatsAppDiscordMentionLinks;
			if (!links || typeof links !== "object") {
				await ctx.reply("No mention links are currently configured.");
				return;
			}

			let removed = 0;
			for (const key of Object.keys(links)) {
				if (utils.whatsapp.formatJid(key) !== formatted) continue;
				if (Object.hasOwn(links, key)) {
					delete links[key];
					removed += 1;
				}
			}

			await storage.saveSettings().catch(() => {});

			const name = utils.whatsapp.jidToName(formatted);
			const displayJid = utils.whatsapp.formatJidForDisplay(formatted);
			if (!removed) {
				await ctx.reply(
					`No mention link found for **${name}** (${displayJid}).`,
				);
				return;
			}
			await ctx.reply(`Removed mention link for **${name}** (${displayJid}).`);
		},
	},
	mentionlinks: {
		description: "List WhatsApp contacts linked to Discord mentions.",
		async execute(ctx) {
			const links = state.settings?.WhatsAppDiscordMentionLinks;
			if (!links || typeof links !== "object" || !Object.keys(links).length) {
				await ctx.reply("No mention links are currently configured.");
				return;
			}

			const byDiscordId = new Map();
			const isDiscordId = (value) =>
				typeof value === "string" && /^\d+$/.test(value.trim());

			for (const [jid, discordIdRaw] of Object.entries(links)) {
				const discordId =
					typeof discordIdRaw === "string" ? discordIdRaw.trim() : "";
				if (!jid || !isDiscordId(discordId)) continue;
				const normalizedJid = utils.whatsapp.formatJid(jid) || jid;
				const existing = byDiscordId.get(discordId) || new Set();
				existing.add(normalizedJid);
				byDiscordId.set(discordId, existing);
			}

			if (!byDiscordId.size) {
				await ctx.reply("No valid mention links are currently configured.");
				return;
			}

			const lines = [];
			for (const [discordId, jids] of byDiscordId.entries()) {
				const jidList = [...jids].filter(Boolean);
				const preferred = state.settings?.HidePhoneNumbers
					? jidList.find((jid) => !utils.whatsapp.isPhoneJid(jid)) || jidList[0]
					: jidList.find((jid) => utils.whatsapp.isPhoneJid(jid)) || jidList[0];
				const name = preferred
					? utils.whatsapp.jidToName(preferred)
					: "Unknown";
				const displayJid = preferred
					? utils.whatsapp.formatJidForDisplay(preferred)
					: "Unknown";
				const suffix =
					jidList.length > 1 ? ` (aliases: ${jidList.length})` : "";
				lines.push(`- **${name}** (${displayJid})${suffix} -> <@${discordId}>`);
			}

			await ctx.replyPartitioned(lines.join("\n"));
		},
	},
	jidinfo: {
		description:
			"Show known WhatsApp JID variants (PN/LID) for a contact and whether they are linked for mentions.",
		options: [
			{
				name: "contact",
				description: "Number with country code or contact name.",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
		],
		async execute(ctx) {
			const contact = ctx.getStringOption("contact");
			if (!contact) {
				await ctx.reply("Usage: `/contacts jid contact:<name or number>`.");
				return;
			}

			const jid = utils.whatsapp.toJid(contact);
			if (!jid) {
				await ctx.reply(`Couldn't find \`${contact}\`.`);
				return;
			}

			const formatted = utils.whatsapp.formatJid(jid);
			const name = utils.whatsapp.jidToName(formatted);
			const normalizedName = String(name || "")
				.trim()
				.normalize("NFKC")
				.toLowerCase()
				.replace(/\s+/g, " ");

			const isSameName = (value) => {
				if (typeof value !== "string") return false;
				const normalized = value
					.trim()
					.normalize("NFKC")
					.toLowerCase()
					.replace(/\s+/g, " ");
				return normalized && normalized === normalizedName;
			};

			const candidates = new Set([formatted]);
			const addIfMatch = (jidCandidate, storedName) => {
				if (!jidCandidate) return;
				if (!isSameName(storedName)) return;
				const normalized = utils.whatsapp.formatJid(jidCandidate);
				if (normalized) candidates.add(normalized);
			};

			for (const [jidCandidate, storedName] of Object.entries(
				state.contacts || {},
			)) {
				addIfMatch(jidCandidate, storedName);
			}
			for (const [jidCandidate, storedName] of Object.entries(
				state.waClient?.contacts || {},
			)) {
				addIfMatch(jidCandidate, storedName);
			}

			const links = state.settings?.WhatsAppDiscordMentionLinks;
			const linkEntries = [];
			if (links && typeof links === "object") {
				for (const [linkJid, discordIdRaw] of Object.entries(links)) {
					const normalizedLinkJid = utils.whatsapp.formatJid(linkJid);
					if (!normalizedLinkJid) continue;
					if (!candidates.has(normalizedLinkJid)) continue;
					linkEntries.push({
						key: linkJid,
						jid: normalizedLinkJid,
						discordId:
							typeof discordIdRaw === "string" ? discordIdRaw.trim() : "",
					});
				}
			}

			const classify = (jidValue) => {
				if (utils.whatsapp.isPhoneJid(jidValue)) return "PN";
				if (utils.whatsapp.isLidJid(jidValue)) return "LID";
				if (typeof jidValue === "string" && jidValue.endsWith("@g.us"))
					return "GROUP";
				return "OTHER";
			};

			const jidList = [...candidates]
				.filter(Boolean)
				.sort((a, b) => a.localeCompare(b));
			const lines = [];
			lines.push(`Contact: **${name}**`);
			lines.push(
				`Resolved: \`${utils.whatsapp.formatJidForDisplay(formatted)}\` (${classify(formatted)})`,
			);
			lines.push("Known JIDs:");
			for (const jidValue of jidList) {
				const linked = linkEntries.filter(
					(entry) => entry.jid === jidValue && /^\d+$/.test(entry.discordId),
				);
				const linkSuffix = linked.length
					? ` -> ${linked.map((entry) => `<@${entry.discordId}>`).join(", ")}`
					: "";
				lines.push(
					`- \`${utils.whatsapp.formatJidForDisplay(jidValue)}\` (${classify(jidValue)})${linkSuffix}`,
				);
			}
			if (linkEntries.length) {
				lines.push("Raw mention-link keys:");
				for (const entry of linkEntries) {
					const suffix = /^\d+$/.test(entry.discordId)
						? ` -> <@${entry.discordId}>`
						: "";
					lines.push(
						`- \`${utils.whatsapp.formatJidForDisplay(entry.key)}\`${suffix}`,
					);
				}
			}

			await ctx.replyPartitioned(lines.join("\n"));
		},
	},
	addtowhitelist: {
		description: "Add a channel to the whitelist.",
		options: [
			{
				name: "channel",
				description: "Channel linked to a WhatsApp chat.",
				type: ApplicationCommandOptionType.Channel,
				required: true,
			},
		],
		async execute(ctx) {
			const channel = ctx.getChannelOption("channel");
			if (!channel) {
				await ctx.reply(
					"Please enter a valid channel name. Usage: `addToWhitelist #<target channel>`.",
				);
				return;
			}

			const jid = utils.discord.channelIdToJid(channel.id);
			if (!jid) {
				await ctx.reply("Couldn't find a chat with the given channel.");
				return;
			}

			const normalized = utils.whatsapp.formatJid(jid);
			if (normalized && !state.settings.Whitelist.includes(normalized)) {
				state.settings.Whitelist = [...state.settings.Whitelist, normalized];
			}
			await ctx.reply("Added to the whitelist!");
		},
	},
	removefromwhitelist: {
		description: "Remove a channel from the whitelist.",
		options: [
			{
				name: "channel",
				description: "Channel linked to a WhatsApp chat.",
				type: ApplicationCommandOptionType.Channel,
				required: true,
			},
		],
		async execute(ctx) {
			const channel = ctx.getChannelOption("channel");
			if (!channel) {
				await ctx.reply(
					"Please enter a valid channel name. Usage: `removeFromWhitelist #<target channel>`.",
				);
				return;
			}

			const jid = utils.discord.channelIdToJid(channel.id);
			if (!jid) {
				await ctx.reply("Couldn't find a chat with the given channel.");
				return;
			}

			const normalized = utils.whatsapp.formatJid(jid);
			state.settings.Whitelist = state.settings.Whitelist.filter(
				(el) => el !== normalized,
			);
			await ctx.reply("Removed from the whitelist!");
		},
	},
	listwhitelist: {
		description: "List whitelisted channels.",
		async execute(ctx) {
			await ctx.reply(
				state.settings.Whitelist.length
					? `\`\`\`${state.settings.Whitelist.map((jid) => utils.whatsapp.jidToName(jid)).join("\n")}\`\`\``
					: "Whitelist is empty/inactive.",
			);
		},
	},
};

export { contactsCommands };
