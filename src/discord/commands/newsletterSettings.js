import { ApplicationCommandOptionType } from "discord.js";
import state from "../../state.js";
import utils from "../../utils.js";
import {
	createNewsletterCompat,
	extractNewsletterJid,
	fetchTypedNewsletterMetadata,
	formatJsonForReply,
	formatNewsletterJidForReply,
	requireNewsletterMethod,
	resolveNewsletterJidFromCommand,
	resolveNewsletterJidFromInviteOption,
	subscriberCount,
} from "../newsletters.js";
import { getDiscordTargetMentionForJid } from "../targets.js";

const newsletterSettingsCommands = {
	newslettercreate: {
		description:
			"Create a WhatsApp newsletter and link it to a Discord channel.",
		options: [
			{
				name: "name",
				description: "Newsletter name/title.",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
			{
				name: "description",
				description: "Newsletter description.",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
		],
		async execute(ctx) {
			const createNewsletter = await requireNewsletterMethod(
				ctx,
				"newsletterCreate",
			);
			if (!createNewsletter) {
				return;
			}

			const name = ctx.getStringOption("name")?.trim();
			const description = (ctx.getStringOption("description") || "").trim();
			if (!name) {
				await ctx.reply("Please provide a newsletter name.");
				return;
			}

			let result;
			try {
				result = await createNewsletterCompat(
					createNewsletter,
					name,
					description,
				);
			} catch (err) {
				state.logger?.error({ err }, "Failed to create newsletter");
				await ctx.reply(
					"Failed to create the newsletter. Please check logs and try again.",
				);
				return;
			}

			const newsletterJid = extractNewsletterJid(result);
			if (!newsletterJid) {
				await ctx.replyPartitioned(
					`Newsletter was created, but WA2DC could not detect the JID from the API response:\n\`\`\`json\n${formatJsonForReply(result)}\n\`\`\``,
				);
				return;
			}
			const newsletterName =
				result?.name ||
				result?.threadMetadata?.name ||
				result?.thread_metadata?.name ||
				name;
			if (newsletterName) {
				state.contacts[newsletterJid] = newsletterName;
				if (state.waClient?.contacts) {
					state.waClient.contacts[newsletterJid] = newsletterName;
				}
			}

			const webhook = await utils.discord.getOrCreateChannel(newsletterJid);
			if (!webhook) {
				await ctx.reply(
					`Newsletter created as \`${formatNewsletterJidForReply(newsletterJid)}\`, but channel linking failed.`,
				);
				return;
			}

			if (
				state.settings.Whitelist.length &&
				!state.settings.Whitelist.includes(newsletterJid)
			) {
				state.settings.Whitelist = [...state.settings.Whitelist, newsletterJid];
			}

			const channelMention =
				getDiscordTargetMentionForJid(newsletterJid) ||
				(webhook?.wa2dcTargetChannelId
					? `<#${webhook.wa2dcTargetChannelId}>`
					: webhook?.channelId
						? `<#${webhook.channelId}>`
						: "the linked channel");
			await ctx.reply(
				`Created newsletter \`${formatNewsletterJidForReply(newsletterJid)}\` and linked it to ${channelMention}.`,
			);
		},
	},
	newsletterupdate: {
		description: "Update newsletter name/description.",
		options: [
			{
				name: "jid",
				description:
					"Target newsletter JID (optional if this channel is linked).",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
			{
				name: "name",
				description: "New newsletter name.",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
			{
				name: "description",
				description: "New newsletter description.",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
		],
		async execute(ctx) {
			const updateNewsletter = await requireNewsletterMethod(
				ctx,
				"newsletterUpdate",
			);
			if (!updateNewsletter) {
				return;
			}
			const jid = await resolveNewsletterJidFromCommand(ctx);
			if (!jid) {
				return;
			}

			const name = ctx.getStringOption("name")?.trim();
			const description = ctx.getStringOption("description");
			const payload = {};
			if (name) {
				payload.name = name;
			}
			if (typeof description === "string") {
				payload.description = description.trim();
			}
			if (!Object.keys(payload).length) {
				await ctx.reply(
					"Provide at least one field to update: `name` and/or `description`.",
				);
				return;
			}

			try {
				await updateNewsletter(jid, payload);
			} catch (err) {
				state.logger?.error(
					{ err, jid, payload },
					"Failed to update newsletter",
				);
				await ctx.reply(
					`Failed to update newsletter \`${formatNewsletterJidForReply(jid)}\`.`,
				);
				return;
			}
			if (payload.name) {
				state.contacts[jid] = payload.name;
				if (state.waClient?.contacts) {
					state.waClient.contacts[jid] = payload.name;
				}
			}
			await ctx.reply(
				`Updated newsletter \`${formatNewsletterJidForReply(jid)}\`.`,
			);
		},
	},
	newsletterpicture: {
		description: "Set or remove a newsletter picture.",
		options: [
			{
				name: "mode",
				description: "Set a new picture or remove the current one.",
				type: ApplicationCommandOptionType.String,
				required: true,
				choices: [
					{ name: "set", value: "set" },
					{ name: "remove", value: "remove" },
				],
			},
			{
				name: "url",
				description: "Image URL (required for mode:set).",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
			{
				name: "jid",
				description:
					"Target newsletter JID (optional if this channel is linked).",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
		],
		async execute(ctx) {
			const jid = await resolveNewsletterJidFromCommand(ctx);
			if (!jid) {
				return;
			}
			const mode = ctx.getStringOption("mode");
			if (mode === "set") {
				const setPicture = await requireNewsletterMethod(
					ctx,
					"newsletterUpdatePicture",
				);
				if (!setPicture) {
					return;
				}
				const url = ctx.getStringOption("url")?.trim();
				if (!url) {
					await ctx.reply("`url` is required when `mode` is `set`.");
					return;
				}
				try {
					await setPicture(jid, { url });
				} catch (err) {
					state.logger?.error(
						{ err, jid },
						"Failed to update newsletter picture",
					);
					await ctx.reply(
						`Failed to update picture for \`${formatNewsletterJidForReply(jid)}\`.`,
					);
					return;
				}
				await ctx.reply(
					`Updated picture for \`${formatNewsletterJidForReply(jid)}\`.`,
				);
				return;
			}

			const removePicture = await requireNewsletterMethod(
				ctx,
				"newsletterRemovePicture",
			);
			if (!removePicture) {
				return;
			}
			try {
				await removePicture(jid);
			} catch (err) {
				state.logger?.error(
					{ err, jid },
					"Failed to remove newsletter picture",
				);
				await ctx.reply(
					`Failed to remove picture for \`${formatNewsletterJidForReply(jid)}\`.`,
				);
				return;
			}
			await ctx.reply(
				`Removed picture for \`${formatNewsletterJidForReply(jid)}\`.`,
			);
		},
	},
	newsletteradmincount: {
		description: "Get the admin count for a newsletter.",
		options: [
			{
				name: "jid",
				description:
					"Target newsletter JID (optional if this channel is linked).",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
		],
		async execute(ctx) {
			const getAdminCount = await requireNewsletterMethod(
				ctx,
				"newsletterAdminCount",
			);
			if (!getAdminCount) {
				return;
			}
			const jid = await resolveNewsletterJidFromCommand(ctx);
			if (!jid) {
				return;
			}
			let result;
			try {
				result = await getAdminCount(jid);
			} catch (err) {
				state.logger?.error(
					{ err, jid },
					"Failed to fetch newsletter admin count",
				);
				await ctx.reply(
					`Failed to fetch admin count for \`${formatNewsletterJidForReply(jid)}\`.`,
				);
				return;
			}
			const count = Number(
				result?.count ?? result?.adminCount ?? result?.admins ?? result,
			);
			if (Number.isFinite(count)) {
				await ctx.reply(
					`Admin count for \`${formatNewsletterJidForReply(jid)}\`: ${count}`,
				);
				return;
			}
			await ctx.replyPartitioned(
				`Admin count response for \`${formatNewsletterJidForReply(jid)}\`:\n\`\`\`json\n${formatJsonForReply(result)}\n\`\`\``,
			);
		},
	},
	newslettersubscribers: {
		description: "Get subscriber count for a newsletter.",
		options: [
			{
				name: "jid",
				description:
					"Target newsletter JID (optional if this channel is linked).",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
		],
		async execute(ctx) {
			const getSubscribers = await requireNewsletterMethod(
				ctx,
				"newsletterSubscribers",
			);
			if (!getSubscribers) {
				return;
			}
			const jid = await resolveNewsletterJidFromCommand(ctx);
			if (!jid) {
				return;
			}

			let count;
			try {
				let result;
				try {
					result = await getSubscribers(jid);
				} catch (err) {
					if (!(err instanceof SyntaxError)) throw err;
				}
				count = subscriberCount(result);
				if (count === null) {
					const metadata = await fetchTypedNewsletterMetadata(
						state.waClient,
						"jid",
						jid,
					);
					count = subscriberCount(
						metadata.thread_metadata?.subscribers_count ??
							metadata.thread_metadata?.followers_count,
					);
				}
			} catch (err) {
				state.logger?.error(
					{ err, jid },
					"Failed to fetch newsletter subscriber count",
				);
				await ctx.reply(
					`Failed to fetch subscribers for \`${formatNewsletterJidForReply(jid)}\`.`,
				);
				return;
			}
			await ctx.reply(
				count === null
					? "WhatsApp did not return a subscriber count."
					: `Subscribers for \`${formatNewsletterJidForReply(jid)}\`: ${count}`,
			);
		},
	},
	newsletterfollow: {
		description: "Follow a newsletter.",
		options: [
			{
				name: "jid",
				description:
					"Target newsletter JID (optional if this channel is linked).",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
			{
				name: "invite",
				description:
					"Newsletter invite code or link (optional alternative to jid).",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
		],
		async execute(ctx) {
			const followNewsletter = await requireNewsletterMethod(
				ctx,
				"newsletterFollow",
			);
			if (!followNewsletter) {
				return;
			}

			const rawJidOption = ctx.getStringOption("jid");
			const rawInviteOption = ctx.getStringOption("invite");
			const jid =
				rawJidOption || !rawInviteOption
					? await resolveNewsletterJidFromCommand(ctx)
					: await resolveNewsletterJidFromInviteOption(ctx);
			if (!jid) {
				return;
			}

			try {
				await followNewsletter(jid);
			} catch (err) {
				state.logger?.error({ err, jid }, "Failed to follow newsletter");
				await ctx.reply(
					`Failed to follow \`${formatNewsletterJidForReply(jid)}\`.`,
				);
				return;
			}
			await ctx.reply(`Followed \`${formatNewsletterJidForReply(jid)}\`.`);
		},
	},
	newsletterunfollow: {
		description: "Unfollow a newsletter.",
		options: [
			{
				name: "jid",
				description:
					"Target newsletter JID (optional if this channel is linked).",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
		],
		async execute(ctx) {
			const unfollowNewsletter = await requireNewsletterMethod(
				ctx,
				"newsletterUnfollow",
			);
			if (!unfollowNewsletter) {
				return;
			}
			const jid = await resolveNewsletterJidFromCommand(ctx);
			if (!jid) {
				return;
			}

			try {
				await unfollowNewsletter(jid);
			} catch (err) {
				state.logger?.error({ err, jid }, "Failed to unfollow newsletter");
				await ctx.reply(
					`Failed to unfollow \`${formatNewsletterJidForReply(jid)}\`.`,
				);
				return;
			}
			await ctx.reply(`Unfollowed \`${formatNewsletterJidForReply(jid)}\`.`);
		},
	},
	newslettermute: {
		description: "Mute a newsletter.",
		options: [
			{
				name: "jid",
				description:
					"Target newsletter JID (optional if this channel is linked).",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
		],
		async execute(ctx) {
			const muteNewsletter = await requireNewsletterMethod(
				ctx,
				"newsletterMute",
			);
			if (!muteNewsletter) {
				return;
			}
			const jid = await resolveNewsletterJidFromCommand(ctx);
			if (!jid) {
				return;
			}
			try {
				await muteNewsletter(jid);
			} catch (err) {
				state.logger?.error({ err, jid }, "Failed to mute newsletter");
				await ctx.reply(
					`Failed to mute \`${formatNewsletterJidForReply(jid)}\`.`,
				);
				return;
			}
			await ctx.reply(`Muted \`${formatNewsletterJidForReply(jid)}\`.`);
		},
	},
	newsletterunmute: {
		description: "Unmute a newsletter.",
		options: [
			{
				name: "jid",
				description:
					"Target newsletter JID (optional if this channel is linked).",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
		],
		async execute(ctx) {
			const unmuteNewsletter = await requireNewsletterMethod(
				ctx,
				"newsletterUnmute",
			);
			if (!unmuteNewsletter) {
				return;
			}
			const jid = await resolveNewsletterJidFromCommand(ctx);
			if (!jid) {
				return;
			}
			try {
				await unmuteNewsletter(jid);
			} catch (err) {
				state.logger?.error({ err, jid }, "Failed to unmute newsletter");
				await ctx.reply(
					`Failed to unmute \`${formatNewsletterJidForReply(jid)}\`.`,
				);
				return;
			}
			await ctx.reply(`Unmuted \`${formatNewsletterJidForReply(jid)}\`.`);
		},
	},
	newsletterupdatename: {
		description: "Update newsletter name.",
		options: [
			{
				name: "name",
				description: "New newsletter name.",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
			{
				name: "jid",
				description:
					"Target newsletter JID (optional if this channel is linked).",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
		],
		async execute(ctx) {
			const updateName = await requireNewsletterMethod(
				ctx,
				"newsletterUpdateName",
			);
			if (!updateName) {
				return;
			}
			const jid = await resolveNewsletterJidFromCommand(ctx);
			if (!jid) {
				return;
			}

			const name = ctx.getStringOption("name")?.trim();
			if (!name) {
				await ctx.reply("Please provide a newsletter name.");
				return;
			}

			try {
				await updateName(jid, name);
			} catch (err) {
				state.logger?.error({ err, jid }, "Failed to update newsletter name");
				await ctx.reply(
					`Failed to update name for \`${formatNewsletterJidForReply(jid)}\`.`,
				);
				return;
			}
			state.contacts[jid] = name;
			if (state.waClient?.contacts) {
				state.waClient.contacts[jid] = name;
			}
			await ctx.reply(
				`Updated name for \`${formatNewsletterJidForReply(jid)}\`.`,
			);
		},
	},
	newsletterupdatedescription: {
		description: "Update newsletter description.",
		options: [
			{
				name: "description",
				description: "New newsletter description.",
				type: ApplicationCommandOptionType.String,
				required: true,
			},
			{
				name: "jid",
				description:
					"Target newsletter JID (optional if this channel is linked).",
				type: ApplicationCommandOptionType.String,
				required: false,
			},
		],
		async execute(ctx) {
			const updateDescription = await requireNewsletterMethod(
				ctx,
				"newsletterUpdateDescription",
			);
			if (!updateDescription) {
				return;
			}
			const jid = await resolveNewsletterJidFromCommand(ctx);
			if (!jid) {
				return;
			}

			const description = ctx.getStringOption("description");
			if (typeof description !== "string") {
				await ctx.reply("Please provide a newsletter description.");
				return;
			}

			try {
				await updateDescription(jid, description.trim());
			} catch (err) {
				state.logger?.error(
					{ err, jid },
					"Failed to update newsletter description",
				);
				await ctx.reply(
					`Failed to update description for \`${formatNewsletterJidForReply(jid)}\`.`,
				);
				return;
			}
			await ctx.reply(
				`Updated description for \`${formatNewsletterJidForReply(jid)}\`.`,
			);
		},
	},
};

export { newsletterSettingsCommands };
