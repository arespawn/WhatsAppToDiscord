import { ApplicationCommandOptionType } from "discord.js";
import state from "../../state.js";
import utils from "../../utils.js";
import {
	formatNewsletterJidForReply,
	requireNewsletterMethod,
	resolveNewsletterJidFromCommand,
	resolveUserJidOption,
} from "../newsletters.js";
import { discardWebhook } from "../webhookClients.js";

const newsletterAdminCommands = {
	newsletterchangeowner: {
		description: "Change newsletter owner.",
		options: [
			{
				name: "user",
				description: "New owner WhatsApp JID/number.",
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
			const changeOwner = await requireNewsletterMethod(
				ctx,
				"newsletterChangeOwner",
			);
			if (!changeOwner) {
				return;
			}
			const jid = await resolveNewsletterJidFromCommand(ctx);
			if (!jid) {
				return;
			}
			const newOwnerJid = await resolveUserJidOption(ctx, {
				optionName: "user",
				description: "the new owner",
			});
			if (!newOwnerJid) {
				return;
			}

			try {
				await changeOwner(jid, newOwnerJid);
			} catch (err) {
				state.logger?.error(
					{ err, jid, newOwnerJid },
					"Failed to change newsletter owner",
				);
				await ctx.reply(
					`Failed to change owner for \`${formatNewsletterJidForReply(jid)}\`.`,
				);
				return;
			}
			await ctx.reply(
				`Changed owner for \`${formatNewsletterJidForReply(jid)}\` to \`${formatNewsletterJidForReply(newOwnerJid)}\`.`,
			);
		},
	},
	newsletterdemote: {
		description: "Demote a newsletter admin.",
		options: [
			{
				name: "user",
				description: "Admin WhatsApp JID/number to demote.",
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
			const demoteUser = await requireNewsletterMethod(ctx, "newsletterDemote");
			if (!demoteUser) {
				return;
			}
			const jid = await resolveNewsletterJidFromCommand(ctx);
			if (!jid) {
				return;
			}
			const userJid = await resolveUserJidOption(ctx, {
				optionName: "user",
				description: "the user to demote",
			});
			if (!userJid) {
				return;
			}

			try {
				await demoteUser(jid, userJid);
			} catch (err) {
				state.logger?.error(
					{ err, jid, userJid },
					"Failed to demote newsletter user",
				);
				await ctx.reply(
					`Failed to demote \`${formatNewsletterJidForReply(userJid)}\` for \`${formatNewsletterJidForReply(jid)}\`.`,
				);
				return;
			}
			await ctx.reply(
				`Demoted \`${formatNewsletterJidForReply(userJid)}\` for \`${formatNewsletterJidForReply(jid)}\`.`,
			);
		},
	},
	newsletterdelete: {
		description: "Delete a newsletter (irreversible).",
		options: [
			{
				name: "confirm",
				description: "Set to true to confirm deletion.",
				type: ApplicationCommandOptionType.Boolean,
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
			const deleteNewsletter = await requireNewsletterMethod(
				ctx,
				"newsletterDelete",
			);
			if (!deleteNewsletter) {
				return;
			}
			const confirmed = Boolean(ctx.getBooleanOption("confirm"));
			if (!confirmed) {
				await ctx.reply(
					"Deletion aborted. Re-run with `confirm:true` to delete the newsletter.",
				);
				return;
			}

			const jid = await resolveNewsletterJidFromCommand(ctx);
			if (!jid) {
				return;
			}

			try {
				await deleteNewsletter(jid);
			} catch (err) {
				state.logger?.error({ err, jid }, "Failed to delete newsletter");
				await ctx.reply(
					`Failed to delete \`${formatNewsletterJidForReply(jid)}\`.`,
				);
				return;
			}

			state.settings.Whitelist = state.settings.Whitelist.filter(
				(entry) => utils.whatsapp.formatJid(entry) !== jid,
			);
			delete state.chats[jid];
			discardWebhook(jid);
			await ctx.reply(
				`Deleted newsletter \`${formatNewsletterJidForReply(jid)}\` and removed local bridge mapping.`,
			);
		},
	},
};

export { newsletterAdminCommands };
