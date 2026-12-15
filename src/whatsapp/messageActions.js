import {
	NEWSLETTER_SERVER_ID_WAIT_POLL_MS,
	NEWSLETTER_SERVER_ID_WAIT_TIMEOUT_MS,
} from "../contracts.js";
import {
	getNewsletterAckError,
	getPendingNewsletterSend,
	isLikelyNewsletterServerId,
	isNewsletterJid,
	normalizeBridgeMessageId,
	noteNewsletterMessageDebug,
	waitForNewsletterServerId,
} from "../newsletterBridge.js";
import state from "../state.js";
import utils from "../utils.js";
import { resolveNewsletterServerIdFromFetch } from "./newsletterFetch.js";
import { getStatusReactionKey } from "./reactionEchoes.js";
import { getBaileysStatusCode } from "./reconnect.js";
import {
	allowsDiscordToWhatsApp,
	buildSendOptionsForJid,
	normalizeSendJid,
} from "./routing.js";
import { ensureNewsletterLiveUpdatesSubscription } from "./subscriptions.js";
import {
	DISCORD_REPLY_PREFIX_REGEX,
	notifyLinkedDiscordChannel,
	resolveDiscordTextMentionsForWhatsApp,
} from "./textMentions.js";

const NEWSLETTER_SERVER_ID_WAIT_WITHOUT_PENDING_MS = 300;

function registerMessageActions({ client, onEvent, echoes }) {
	onEvent("discordEdit", async ({ jid, message }) => {
		if (!allowsDiscordToWhatsApp()) {
			return;
		}

		const targetJid = normalizeSendJid(jid);
		const newsletterChat = isNewsletterJid(targetJid);
		if (newsletterChat) {
			noteNewsletterMessageDebug({
				discordMessageId: message?.id,
				jid: targetJid,
				operation: "Newsletter edit",
				phase: "unsupported",
				details: {
					reason: "baileys_newsletter_edit_unsupported",
				},
			});
			await message?.channel
				?.send(
					"Newsletter message editing isn't supported by Baileys yet. Please edit the message directly in WhatsApp on your phone.",
				)
				.catch(() => {});
			return;
		}
		const messageId = normalizeBridgeMessageId(state.lastMessages[message.id]);
		const key = {
			id: messageId,
			fromMe: message.webhookId == null || message.author.username === "You",
			remoteJid: targetJid,
		};
		if (targetJid.endsWith("@g.us")) {
			key.participant = utils.whatsapp.toJid(message.author.username);
		}

		const embedMirroringEnabled = Boolean(
			state.settings.DiscordEmbedsToWhatsApp,
		);
		const embedTextRaw =
			embedMirroringEnabled &&
			typeof utils.discord.extractEmbedText === "function"
				? utils.discord.extractEmbedText(message, { includeUrls: true })
				: "";

		let text = utils.whatsapp.convertDiscordFormatting(
			message.content ?? message.cleanContent,
		);
		const embedText = embedTextRaw
			? utils.whatsapp.convertDiscordFormatting(embedTextRaw)
			: "";
		if (embedText) {
			text = text ? `${text}\n${embedText}` : embedText;
		}
		if (message.reference) {
			text = text.replace(DISCORD_REPLY_PREFIX_REGEX, "");
		}
		if (text && typeof text.normalize === "function") {
			text = text.normalize("NFKC");
		}
		if (state.settings.DiscordPrefix) {
			const prefix =
				state.settings.DiscordPrefixText ||
				message.member?.nickname ||
				message.author.username;
			text = `*${prefix}*\n${text}`;
		}

		const replyMentionId = message.reference
			? message.mentions?.repliedUser?.id
			: null;
		const mentionTextCandidates = [
			message.content,
			message.cleanContent,
			embedTextRaw,
			embedText,
			text,
		];
		const mentionResolution = await resolveDiscordTextMentionsForWhatsApp({
			message,
			text,
			jid: targetJid,
			textCandidates: mentionTextCandidates,
			replyMentionId,
		});
		text = mentionResolution.text;
		const editMentions = mentionResolution.mentionJids;
		const editMentionAll = mentionResolution.mentionAll;
		const editOptions = buildSendOptionsForJid(targetJid);
		try {
			const editMsg = await client.sendMessage(
				targetJid,
				{
					text,
					edit: key,
					...(editMentions.length ? { mentions: editMentions } : {}),
					...(editMentionAll ? { mentionAll: true } : {}),
				},
				editOptions,
			);
			state.sentMessages.add(editMsg.key.id);
		} catch (err) {
			state.logger?.error(err);
			await message.channel.send("Couldn't edit the message on WhatsApp.");
		}
	});

	onEvent(
		"discordReaction",
		async ({ jid, reaction, removed, messageId: resolvedMessageId }) => {
			if (!allowsDiscordToWhatsApp()) {
				return;
			}

			const targetJid = normalizeSendJid(jid);
			const newsletterChat = isNewsletterJid(targetJid);
			const mappedMessageId =
				normalizeBridgeMessageId(resolvedMessageId) ||
				normalizeBridgeMessageId(state.lastMessages[reaction.message.id]);
			if (!mappedMessageId && !newsletterChat) {
				state.logger?.warn?.(
					{
						jid: targetJid,
						discordMessageId: reaction?.message?.id,
					},
					"Skipping Discord reaction because the linked WhatsApp message ID is unavailable",
				);
				return;
			}
			const status = targetJid === "status@broadcast";
			if (
				(status || newsletterChat) &&
				!utils.whatsapp.inWhitelist({ key: { remoteJid: targetJid } })
			)
				return;
			const text = removed ? "" : reaction.emoji.name;
			if (newsletterChat) {
				await ensureNewsletterLiveUpdatesSubscription(client, targetJid);
				const candidateId = mappedMessageId;
				const discordMessageId = reaction.message.id;
				const pending = getPendingNewsletterSend({
					jid: targetJid,
					outboundId: candidateId,
					discordMessageId,
				});
				let serverId = await waitForNewsletterServerId({
					discordMessageId,
					candidateId,
					timeoutMs: pending
						? NEWSLETTER_SERVER_ID_WAIT_TIMEOUT_MS
						: NEWSLETTER_SERVER_ID_WAIT_WITHOUT_PENDING_MS,
					pollMs: NEWSLETTER_SERVER_ID_WAIT_POLL_MS,
				});
				if (!serverId && !getNewsletterAckError(candidateId)) {
					serverId = await resolveNewsletterServerIdFromFetch({
						client,
						jid: targetJid,
						discordMessageId,
						candidateId,
					});
				}
				const sendError = getNewsletterAckError(candidateId);
				if (
					sendError ||
					!isLikelyNewsletterServerId(serverId) ||
					serverId === pending?.outboundId
				) {
					await reaction.message.channel
						?.send(
							sendError
								? "Couldn't react because WhatsApp rejected the original newsletter post."
								: "Couldn't send that reaction yet because the newsletter server message ID is still unavailable.",
						)
						.catch(() => {});
					return;
				}
				if (
					!allowsDiscordToWhatsApp() ||
					!utils.whatsapp.inWhitelist({ key: { remoteJid: targetJid } })
				)
					return;
				state.lastMessages[discordMessageId] = serverId;
				state.lastMessages[serverId] = discordMessageId;
				const rollback = echoes.begin(targetJid, serverId, text);
				try {
					await client.newsletterReactMessage(
						targetJid,
						serverId,
						removed ? undefined : text,
					);
				} catch (err) {
					rollback();
					const statusCode = getBaileysStatusCode(err);
					noteNewsletterMessageDebug({
						discordMessageId,
						jid: targetJid,
						operation: "Newsletter reaction",
						phase: "failed",
						details: { serverId, statusCode },
					});
					state.logger?.warn?.({ statusCode }, "Newsletter reaction failed");
					await reaction.message.channel
						?.send(
							"Couldn't apply that reaction on the WhatsApp newsletter message.",
						)
						.catch(() => {});
				}
				return;
			}

			if (
				status &&
				(!state.settings.MirrorWAStatuses ||
					(state.lastMessages[reaction.message.id] !== mappedMessageId &&
						state.lastMessages[mappedMessageId] !== reaction.message.id))
			)
				return;
			const key = status
				? getStatusReactionKey(mappedMessageId)
				: {
						id: mappedMessageId,
						fromMe:
							reaction.message.webhookId == null ||
							reaction.message.author.username === "You",
						remoteJid: targetJid,
					};
			if (!key) {
				await reaction.message.channel
					?.send(
						"Couldn't verify the original WhatsApp Status. Please react in WhatsApp.",
					)
					.catch(() => {});
				return;
			}
			if (targetJid.endsWith("@g.us")) {
				key.participant = utils.whatsapp.toJid(
					reaction.message.author.username,
				);
			}
			const rollback = status ? echoes.begin(targetJid, key.id, text) : null;
			const reactionOptions = buildSendOptionsForJid(targetJid);
			try {
				const reactionMsg = await client.sendMessage(
					targetJid,
					{
						react: {
							text,
							key,
						},
					},
					reactionOptions,
				);
				const messageId = reactionMsg.key.id;
				state.lastMessages[messageId] = true;
				state.sentMessages.add(messageId);
				if (!status) state.sentReactions.add(key.id);
			} catch (err) {
				rollback?.();
				state.logger?.error(err);
			}
		},
	);

	onEvent("discordDelete", async ({ jid, id, discordMessageId }) => {
		if (!allowsDiscordToWhatsApp()) {
			return;
		}

		const targetJid = normalizeSendJid(jid);
		const newsletterChat = isNewsletterJid(targetJid);
		if (newsletterChat) {
			noteNewsletterMessageDebug({
				discordMessageId,
				jid: targetJid,
				operation: "Newsletter delete",
				phase: "unsupported",
				details: {
					reason: "baileys_newsletter_delete_unsupported",
				},
			});
			await notifyLinkedDiscordChannel(
				targetJid,
				"Newsletter message deletion isn't supported by Baileys yet. Please delete the message directly in WhatsApp on your phone.",
			);
			return;
		}
		const rawDeleteId = normalizeBridgeMessageId(id);
		if (!targetJid || !rawDeleteId) return;
		const deleteOptions = buildSendOptionsForJid(targetJid);
		try {
			await client.sendMessage(
				targetJid,
				{ delete: { remoteJid: targetJid, id: rawDeleteId, fromMe: true } },
				deleteOptions,
			);
		} catch (err) {
			state.logger?.error(err);
		}
	});
}

export { registerMessageActions };
