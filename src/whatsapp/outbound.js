import { getImageSharp } from "../imageLibs.js";
import { createAudioSendContentNormalizer } from "../internal/audioSendNormalization.js";
import { createStickerSendContentNormalizer } from "../internal/stickerSendNormalization.js";
import { normalizeQuickTimeVideo } from "../internal/videoSendNormalization.js";
import {
	getNewsletterServerIdFromMessage,
	isNewsletterJid,
	newsletterAckWaitMsForSentMessage,
	normalizeBridgeMessageId,
	noteNewsletterMessageDebug,
	notePendingNewsletterSend,
	waitForNewsletterAckError,
} from "../newsletterBridge.js";
import state from "../state.js";
import utils from "../utils.js";
import {
	buildAttachmentCaptionText,
	chunkList,
	getAlbumEligibleMediaKind,
	sendMediaAlbumToWhatsApp,
} from "./albums.js";
import {
	ensureImageThumbForWhatsAppSend,
	isNewsletterSupportedMediaAttachment,
	normalizeAttachmentForWhatsAppSend,
	normalizeNewsletterImageSendContent,
	normalizeRegularImageSendContentForWhatsApp,
	WHATSAPP_MEDIA_ALBUM_MAX_ITEMS,
} from "./images.js";
import { saveSentMessage } from "./messageStore.js";
import {
	clearFailedNewsletterMapping,
	mapDiscordMessageToWhatsAppMessage,
	summarizeNewsletterContentForDebug,
	summarizeNewsletterMediaMessageForDebug,
} from "./newsletterMapping.js";
import { canFallbackAfterSend } from "./reconnect.js";
import {
	allowsDiscordToWhatsApp,
	buildSendOptionsForJid,
	isBroadcastJid,
	normalizeSendJid,
} from "./routing.js";
import { ensureNewsletterLiveUpdatesSubscription } from "./subscriptions.js";
import {
	DISCORD_REPLY_PREFIX_REGEX,
	isDiscordReplyReference,
	resolveDiscordTextMentionsForWhatsApp,
} from "./textMentions.js";

const normalizeAudioSendContentForWhatsApp = createAudioSendContentNormalizer({
	getLogger: () => state.logger,
	normalizeBridgeMessageId,
});
const normalizeStickerSendContentForWhatsApp =
	createStickerSendContentNormalizer({
		getLogger: () => state.logger,
		normalizeBridgeMessageId,
		getImageSharp,
		fetchBuffer: (...args) => utils.requests.fetchPublicBuffer(...args),
	});

function registerOutgoingMessages({ client, onEvent, deliveryWarnings }) {
	onEvent("discordMessage", async ({ jid, message, forwardContext }) => {
		if (!allowsDiscordToWhatsApp()) {
			return;
		}

		const targetJid = normalizeSendJid(jid);
		const newsletterChat = isNewsletterJid(targetJid);
		const reserve = deliveryWarnings?.forPost(message, targetJid);
		const isForwardedFromDiscord = Boolean(forwardContext?.isForwarded);
		const hasReplyReference =
			!isForwardedFromDiscord && isDiscordReplyReference(message);
		const options = buildSendOptionsForJid(targetJid);
		const forwardSnapshot =
			isForwardedFromDiscord && message?.wa2dcForwardSnapshot
				? message.wa2dcForwardSnapshot
				: null;
		const snapshotEmbeds = Array.isArray(forwardSnapshot?.embeds)
			? forwardSnapshot.embeds
			: [];

		if (hasReplyReference) {
			options.quoted = await utils.whatsapp.createQuoteMessage(
				message,
				targetJid,
			);
			if (options.quoted == null) {
				message.channel.send(
					`Couldn't find the message quoted. You can only reply to last ${state.settings.lastMessageStorage} messages. Sending the message without the quoted message.`,
				);
			}
		}

		const emojiData = utils.discord.extractCustomEmojiData(message);
		const hasOnlyCustomEmoji =
			emojiData.matches.length > 0 && emojiData.rawWithoutEmoji.trim() === "";
		const emojiFallbackText = emojiData.matches
			.map((entry) => `:${entry.name}:`)
			.join(" ");
		const embedMirroringEnabled = Boolean(
			state.settings.DiscordEmbedsToWhatsApp,
		);

		const baseText = message.content ?? message.cleanContent ?? "";
		let text = utils.whatsapp.convertDiscordFormatting(baseText);
		if (
			isForwardedFromDiscord &&
			!text &&
			typeof forwardSnapshot?.content === "string"
		) {
			text = utils.whatsapp.convertDiscordFormatting(forwardSnapshot.content);
		}
		const embedTextSegments = [];
		if (
			embedMirroringEnabled &&
			typeof utils.discord.extractEmbedText === "function"
		) {
			const messageEmbedTextRaw = utils.discord.extractEmbedText(message, {
				includeUrls: true,
			});
			if (messageEmbedTextRaw) {
				embedTextSegments.push(messageEmbedTextRaw);
			}
			if (snapshotEmbeds.length) {
				const snapshotEmbedTextRaw = utils.discord.extractEmbedText(
					snapshotEmbeds,
					{ includeUrls: true },
				);
				if (
					snapshotEmbedTextRaw &&
					!embedTextSegments.includes(snapshotEmbedTextRaw)
				) {
					embedTextSegments.push(snapshotEmbedTextRaw);
				}
			}
		}
		const embedTextRaw = embedTextSegments.join("\n\n");
		const embedText = embedTextRaw
			? utils.whatsapp.convertDiscordFormatting(embedTextRaw)
			: "";
		if (embedText) {
			text = text ? `${text}\n${embedText}` : embedText;
		}
		if (hasReplyReference) {
			text = text.replace(DISCORD_REPLY_PREFIX_REGEX, "");
		}
		if (text && typeof text.normalize === "function") {
			text = text.normalize("NFKC");
		}

		const stripped = utils.discord.stripCustomEmojiCodes(text).trim();
		let composedText = stripped;

		if (state.settings.DiscordPrefix) {
			const prefix =
				state.settings.DiscordPrefixText ||
				message.member?.displayName ||
				message.author.username;
			composedText = stripped ? `*${prefix}*\n${stripped}` : `*${prefix}*`;
		}

		const urlEnforcement = utils.discord.ensureExplicitUrlScheme(composedText);
		text = urlEnforcement.text;

		const media = utils.discord.collectMessageMedia(message, {
			includeEmojiAttachments: emojiData.matches.length > 0,
			emojiMatches: emojiData.matches,
			includeEmbedAttachments: embedMirroringEnabled,
		});
		const snapshotEmbedMedia =
			embedMirroringEnabled && snapshotEmbeds.length
				? utils.discord.collectMessageMedia(
						{ embeds: snapshotEmbeds },
						{ includeEmbedAttachments: true },
					)
				: { attachments: [], consumedUrls: [] };
		const snapshotAttachments = Array.isArray(forwardSnapshot?.attachments)
			? forwardSnapshot.attachments
			: [];
		const normalizedSnapshotAttachments = snapshotAttachments
			.map((snapshotAttachment) => {
				const url =
					typeof snapshotAttachment?.url === "string"
						? snapshotAttachment.url
						: "";
				if (!url) return null;
				return {
					url,
					name:
						typeof snapshotAttachment?.name === "string" &&
						snapshotAttachment.name.trim()
							? snapshotAttachment.name.trim()
							: "forwarded-attachment",
					contentType:
						typeof snapshotAttachment?.contentType === "string" &&
						snapshotAttachment.contentType
							? snapshotAttachment.contentType
							: "application/octet-stream",
				};
			})
			.filter(Boolean);
		const mergeCollectedAttachments =
			typeof utils.discord.mergeCollectedAttachments === "function"
				? utils.discord.mergeCollectedAttachments.bind(utils.discord)
				: (...attachmentLists) =>
						utils.discord.dedupeCollectedAttachments(attachmentLists.flat());
		const attachments = mergeCollectedAttachments(
			media.attachments || [],
			snapshotEmbedMedia.attachments || [],
			normalizedSnapshotAttachments,
		);
		const consumedUrls = [
			...(media.consumedUrls || []),
			...(snapshotEmbedMedia.consumedUrls || []),
		];
		const hasAttachments = attachments.length > 0;
		const shouldSendAttachments =
			state.settings.UploadAttachments && hasAttachments;
		const newsletterMediaUrlFallbackEnabled =
			newsletterChat && Boolean(state.settings.NewsletterMediaUrlFallback);
		let attachmentsToSend = attachments;
		let attachmentLinksForFallback = attachments
			.map((file) => file.url)
			.filter(Boolean);
		if (newsletterChat && hasAttachments) {
			const newsletterMediaAttachments = attachments.filter((file) =>
				isNewsletterSupportedMediaAttachment(file),
			);
			const newsletterUnsupportedAttachments = attachments.filter(
				(file) => !isNewsletterSupportedMediaAttachment(file),
			);
			if (newsletterUnsupportedAttachments.length) {
				await message.channel
					?.send(
						`WhatsApp newsletters currently allow only image/video posts. ` +
							`Skipping ${newsletterUnsupportedAttachments.length} unsupported attachment(s). ` +
							"See: https://faq.whatsapp.com/549900560675125",
					)
					.catch(() => {});
			}
			attachmentsToSend = newsletterMediaUrlFallbackEnabled
				? []
				: newsletterMediaAttachments;
			attachmentLinksForFallback = newsletterMediaAttachments
				.map((file) => file.url)
				.filter(Boolean);
			if (
				newsletterMediaUrlFallbackEnabled &&
				newsletterMediaAttachments.length
			) {
				await message.channel
					?.send(
						"Newsletter media URL fallback is enabled. Image/video attachments will be sent as plain links.",
					)
					.catch(() => {});
			}
		}

		if (shouldSendAttachments && consumedUrls.length && text) {
			for (const consumed of consumedUrls) {
				if (!consumed) continue;
				const variants = [consumed, `<${consumed}>`];
				for (const variant of variants) {
					text = text.split(variant).join(" ");
				}
			}
			text = text.replace(/\s{2,}/g, " ").trim();
		}

		const replyMentionId = hasReplyReference
			? message.mentions?.repliedUser?.id
			: null;
		const mentionTextCandidates = [
			message.content,
			message.cleanContent,
			forwardSnapshot?.content,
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
		const mentionJids = mentionResolution.mentionJids;
		const mentionAll = mentionResolution.mentionAll;
		const reportLocalFailure = () => {
			state.logger?.warn?.(
				"Could not finish tracking a submitted WhatsApp message",
			);
			return null;
		};
		const trackSubmission = async (
			content,
			sentMessage,
			{
				ackContext = "Newsletter send",
				notifyAckFailure = false,
				forceNewsletterAck = false,
				deferAck = false,
				watchNewsletterAck = false,
			} = {},
		) => {
			const outboundId = normalizeBridgeMessageId(sentMessage?.key?.id);
			const mediaDebug = newsletterChat
				? summarizeNewsletterMediaMessageForDebug(sentMessage?.message)
				: null;
			mapDiscordMessageToWhatsAppMessage({
				discordMessageId: message.id,
				sentMessage,
				isNewsletter: newsletterChat,
			});
			if (newsletterChat && !getNewsletterServerIdFromMessage(sentMessage)) {
				notePendingNewsletterSend({
					jid: targetJid,
					discordMessageId: message.id,
					outboundId: sentMessage?.key?.id,
					content,
				});
			}
			if (newsletterChat) {
				if (mediaDebug) {
					noteNewsletterMessageDebug({
						discordMessageId: message.id,
						jid: targetJid,
						operation: ackContext,
						phase: "media_sent",
						details: mediaDebug,
					});
				}
				noteNewsletterMessageDebug({
					discordMessageId: message.id,
					jid: targetJid,
					operation: ackContext,
					phase: "sent",
					details: {
						outboundId,
						serverId: normalizeBridgeMessageId(
							getNewsletterServerIdFromMessage(sentMessage),
						),
					},
				});
			}
			const shouldTrackNewsletterAck = newsletterChat && forceNewsletterAck;
			const notifyNewsletterAckFailure = async (ackErrorCode) => {
				clearFailedNewsletterMapping({
					discordMessageId: message.id,
					sentMessage,
				});
				state.logger?.warn?.(
					{
						jid: targetJid,
						discordMessageId: message.id,
						outboundId: sentMessage?.key?.id,
						serverId: getNewsletterServerIdFromMessage(sentMessage),
						error: ackErrorCode,
						media: mediaDebug || undefined,
					},
					`${ackContext} was rejected by WhatsApp ack`,
				);
				noteNewsletterMessageDebug({
					discordMessageId: message.id,
					jid: targetJid,
					operation: ackContext,
					phase: "ack_rejected",
					details: {
						outboundId: normalizeBridgeMessageId(sentMessage?.key?.id),
						serverId: normalizeBridgeMessageId(
							getNewsletterServerIdFromMessage(sentMessage),
						),
						error: normalizeBridgeMessageId(ackErrorCode),
						media: mediaDebug || undefined,
					},
				});
				if (notifyAckFailure) {
					await message.channel
						?.send(
							`Couldn't send this message to WhatsApp newsletter (ack ${ackErrorCode}).`,
						)
						.catch(() => {});
				}
			};
			if (!shouldTrackNewsletterAck) {
				if (newsletterChat && watchNewsletterAck) {
					const ackWaitMs = newsletterAckWaitMsForSentMessage(sentMessage);
					void (async () => {
						const ackErrorCode = await waitForNewsletterAckError(
							sentMessage?.key?.id,
							ackWaitMs,
						);
						if (!ackErrorCode) return;
						await notifyNewsletterAckFailure(ackErrorCode);
					})().catch(reportLocalFailure);
				}
				return { sentMessage, ackErrorCode: null };
			}

			const checkAck = async () => {
				const ackWaitMs = newsletterAckWaitMsForSentMessage(sentMessage);
				const ackErrorCode = await waitForNewsletterAckError(
					sentMessage?.key?.id,
					ackWaitMs,
				);
				if (!ackErrorCode) {
					noteNewsletterMessageDebug({
						discordMessageId: message.id,
						jid: targetJid,
						operation: ackContext,
						phase: getNewsletterServerIdFromMessage(sentMessage)
							? "ack_ok"
							: "ack_unconfirmed",
						details: {
							outboundId: normalizeBridgeMessageId(sentMessage?.key?.id),
							serverId: normalizeBridgeMessageId(
								getNewsletterServerIdFromMessage(sentMessage),
							),
							ackWaitMs,
						},
					});
					return null;
				}

				await notifyNewsletterAckFailure(ackErrorCode);
				return ackErrorCode;
			};
			const acknowledgment = checkAck().catch(reportLocalFailure);
			if (deferAck) return { sentMessage, acknowledgment };
			return { sentMessage, ackErrorCode: await acknowledgment };
		};
		const sendTrackedMessage = async (content, sendOptions, tracking = {}) => {
			if (newsletterChat) {
				noteNewsletterMessageDebug({
					discordMessageId: message.id,
					jid: targetJid,
					operation: tracking.ackContext ?? "Newsletter send",
					phase: "attempt",
					details: {
						...summarizeNewsletterContentForDebug(content),
						hasQuoted: Boolean(sendOptions?.quoted),
					},
				});
				await ensureNewsletterLiveUpdatesSubscription(client, targetJid);
			}
			const sentMessage = await client.sendMessage(
				targetJid,
				content,
				reserve ? { ...sendOptions, messageId: reserve() } : sendOptions,
			);
			if (state.waClient !== client) return { sentMessage };
			saveSentMessage(sentMessage);
			return trackSubmission(content, sentMessage, tracking).catch(() => {
				reportLocalFailure();
				return { sentMessage };
			});
		};

		if (state.settings.UploadAttachments && attachmentsToSend.length > 0) {
			const preparedAttachments = [];
			for (const file of attachmentsToSend) {
				const preparedFile = normalizeAttachmentForWhatsAppSend(file);
				let doc = await normalizeStickerSendContentForWhatsApp({
					attachment: preparedFile,
					jid: targetJid,
					discordMessageId: message?.id,
				});
				if (!doc) {
					doc = utils.whatsapp.createDocumentContent(preparedFile);
				}
				if (!doc) continue;
				if (!newsletterChat && doc.video) {
					doc = await normalizeQuickTimeVideo({
						logger: state.logger,
						attachment: preparedFile,
						content: doc,
						fetchBuffer: (...args) => utils.requests.fetchPublicBuffer(...args),
					});
				}
				if (!doc.sticker) {
					doc = await normalizeAudioSendContentForWhatsApp({
						attachment: preparedFile,
						content: doc,
						jid: targetJid,
						discordMessageId: message?.id,
					});
					doc = await normalizeRegularImageSendContentForWhatsApp({
						attachment: preparedFile,
						content: doc,
						jid: targetJid,
						discordMessageId: message?.id,
					});
					doc = await ensureImageThumbForWhatsAppSend({
						content: doc,
						jid: targetJid,
						discordMessageId: message?.id,
					});
					if (newsletterChat) {
						doc = await normalizeNewsletterImageSendContent({
							content: doc,
							jid: targetJid,
							discordMessageId: message?.id,
						});
					}
				}
				preparedAttachments.push({
					attachment: preparedFile,
					content: doc,
				});
			}

			const attachmentCaptionText = await buildAttachmentCaptionText({
				text,
				hasOnlyCustomEmoji,
				isForwardedFromDiscord,
			});

			const albumEligibleAttachments = preparedAttachments.filter(
				({ content }) => Boolean(getAlbumEligibleMediaKind(content)),
			);
			const hasViewOnceAttachment = preparedAttachments.some(({ content }) =>
				Boolean(content?.viewOnce),
			);
			const canUseMediaAlbum =
				!newsletterChat &&
				!isBroadcastJid(targetJid) &&
				!hasViewOnceAttachment &&
				preparedAttachments.length >= 2 &&
				albumEligibleAttachments.length === preparedAttachments.length;
			if (canUseMediaAlbum) {
				let sentAnyAlbum = false;
				for (const [batchIndex, batch] of chunkList(
					preparedAttachments,
					WHATSAPP_MEDIA_ALBUM_MAX_ITEMS,
				).entries()) {
					const albumResult = await sendMediaAlbumToWhatsApp({
						reserve,
						client,
						jid: targetJid,
						discordMessageId: message.id,
						contents: batch.map((entry) => entry.content),
						captionText: batchIndex === 0 ? attachmentCaptionText : "",
						mentionJids: batchIndex === 0 ? mentionJids : [],
						mentionAll: batchIndex === 0 ? mentionAll : false,
						quoted: batchIndex === 0 ? options?.quoted : undefined,
					});
					if (albumResult?.error) {
						state.logger?.error?.(
							{
								err: albumResult.error,
								jid: targetJid,
								discordMessageId: message?.id,
								attachments: batch.length,
							},
							albumResult.startedRelay
								? "Failed while relaying WhatsApp media album"
								: "Failed to prepare WhatsApp media album; falling back to sequential attachment sends",
						);
					}
					if (albumResult?.startedRelay) {
						sentAnyAlbum = true;
						if (albumResult.sentChildren === 0) {
							state.logger?.warn?.(
								{
									jid: targetJid,
									discordMessageId: message?.id,
								},
								"WhatsApp media album relay started but no children were confirmed sent; skipping sequential fallback to avoid duplicates",
							);
						}
						continue;
					}
					if (!albumResult?.sentChildren) {
						if (sentAnyAlbum) {
							return;
						}
						sentAnyAlbum = false;
						break;
					}
					sentAnyAlbum = true;
				}
				if (sentAnyAlbum) {
					return;
				}
			}

			const firstPreparedContent = preparedAttachments[0]?.content || null;
			const firstAttachmentIsSticker = Boolean(firstPreparedContent?.sticker);
			const sentStandaloneStickerText =
				firstAttachmentIsSticker && Boolean(attachmentCaptionText);
			if (sentStandaloneStickerText) {
				const standaloneTextPayload = { text: attachmentCaptionText };
				if (!newsletterChat && mentionJids.length) {
					standaloneTextPayload.mentions = mentionJids;
				}
				if (mentionAll) {
					standaloneTextPayload.mentionAll = true;
				}
				await sendTrackedMessage(standaloneTextPayload, options, {
					ackContext: "Sticker companion text send",
					forceNewsletterAck: newsletterChat,
				});
			}

			let sentAnyAttachment = false;
			let uncertain = false;
			let attemptedAttachmentSends = 0;
			const groupNewsletterMedia =
				newsletterChat &&
				!hasViewOnceAttachment &&
				preparedAttachments.length > 1 &&
				albumEligibleAttachments.length === preparedAttachments.length;
			const pendingAcks = [];
			for (const {
				attachment: preparedFile,
				content: doc,
			} of preparedAttachments) {
				const first = attemptedAttachmentSends++ === 0;
				if (first) {
					if (
						!sentStandaloneStickerText &&
						(attachmentCaptionText || mentionJids.length)
					) {
						doc.caption = attachmentCaptionText;
					}
					if (
						!sentStandaloneStickerText &&
						!newsletterChat &&
						mentionJids.length
					) {
						doc.mentions = mentionJids;
					}
					if (!sentStandaloneStickerText && mentionAll) {
						doc.mentionAll = true;
					}
				}
				try {
					const { acknowledgment, ackErrorCode } = await sendTrackedMessage(
						doc,
						first && !sentStandaloneStickerText ? options : undefined,
						{
							ackContext: "Newsletter attachment send",
							forceNewsletterAck: newsletterChat,
							deferAck: groupNewsletterMedia,
						},
					);
					if (acknowledgment) {
						pendingAcks.push(acknowledgment);
					} else if (!ackErrorCode) {
						sentAnyAttachment = true;
					}
				} catch (err) {
					if (!canFallbackAfterSend(err)) {
						uncertain = true;
						state.logger?.warn?.(
							"Attachment delivery is unknown. Skipping link fallback.",
						);
						continue;
					}
					state.logger?.error(err);
					noteNewsletterMessageDebug({
						discordMessageId: message.id,
						jid: targetJid,
						operation: "Newsletter attachment send",
						phase: "send_error",
						details: {
							attachmentName: preparedFile?.name || null,
							error: normalizeBridgeMessageId(
								err?.output?.statusCode ||
									err?.statusCode ||
									err?.code ||
									err?.message ||
									"send_error",
							),
						},
					});
				}
			}
			if (
				uncertain ||
				sentAnyAttachment ||
				(await Promise.all(pendingAcks)).some((code) => !code)
			) {
				return;
			}
			if (attemptedAttachmentSends > 0) {
				state.logger?.warn?.(
					{
						jid: targetJid,
						discordMessageId: message.id,
						attachments: attemptedAttachmentSends,
					},
					"All attachment sends failed; falling back to text/link send",
				);
				noteNewsletterMessageDebug({
					discordMessageId: message.id,
					jid: targetJid,
					operation: "Newsletter attachment send",
					phase: "all_variants_failed",
					details: {
						attachments: attemptedAttachmentSends,
					},
				});
			}
		}

		const fallbackParts = [];
		if (text) {
			fallbackParts.push(text);
		} else if (hasOnlyCustomEmoji && emojiFallbackText) {
			fallbackParts.push(emojiFallbackText);
		}
		const attachmentLinks = attachmentLinksForFallback;
		fallbackParts.push(...attachmentLinks);
		let finalText = fallbackParts.join(" ").trim();
		if (isForwardedFromDiscord) {
			finalText = finalText ? `Forwarded\n${finalText}` : "Forwarded";
		}
		if (!finalText) {
			return;
		}

		const content = { text: finalText };
		if (!newsletterChat && mentionJids.length) {
			content.mentions = mentionJids;
		}
		if (mentionAll) {
			content.mentionAll = true;
		}
		// Baileys uses matched-text to encode newsletter URL posts. Do the
		// guarded lookup once and keep generated attachment links as plain text.
		options.getUrlInfo = undefined;
		if (!newsletterChat || !attachmentLinks.length) {
			try {
				const preview = await utils.whatsapp.generateLinkPreview(finalText, {
					uploadImage: client.waUploadToServer,
					logger: state.logger,
				});
				if (preview) content.linkPreview = preview;
			} catch {
				state.logger?.warn(
					"Could not generate link preview. Sending plain text.",
				);
			}
		}

		try {
			const { ackErrorCode } = await sendTrackedMessage(content, options, {
				ackContext: "Newsletter text send",
				notifyAckFailure: newsletterChat,
				watchNewsletterAck: newsletterChat,
			});
			if (ackErrorCode) {
				return;
			}
		} catch (err) {
			state.logger?.error(err);
		}
	});
}

export { registerOutgoingMessages };
