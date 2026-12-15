import {
	generateWAMessageFromContent,
	prepareWAMessageMedia,
	proto,
} from "baileys";
import { generateMessageIDV2 } from "baileys/lib/Utils/generics.js";
import { normalizeBridgeMessageId } from "../newsletterBridge.js";
import state from "../state.js";
import { storeMessage } from "./messageStore.js";
import { mapDiscordMessageToWhatsAppMessage } from "./newsletterMapping.js";

const getAlbumEligibleMediaKind = (content = {}) => {
	if (content?.image && !content?.document && !content?.audio) {
		return "image";
	}
	if (content?.video && !content?.document && !content?.audio) {
		return "video";
	}
	return "";
};

const buildAttachmentCaptionText = ({
	text,
	hasOnlyCustomEmoji,
	isForwardedFromDiscord,
} = {}) => {
	let captionText = hasOnlyCustomEmoji ? "" : text;
	if (isForwardedFromDiscord) {
		captionText = captionText ? `Forwarded\n${captionText}` : "Forwarded";
	}
	return captionText;
};

const buildAlbumRelayOptions = ({ client, jid, messageId } = {}) => {
	if (
		!client ||
		typeof client.relayMessage !== "function" ||
		typeof client.waUploadToServer !== "function"
	) {
		return null;
	}
	const userJid =
		client.user?.id ||
		client?.authState?.creds?.me?.id ||
		state.waClient?.user?.id ||
		null;
	if (!userJid) {
		return null;
	}
	return {
		jid,
		userJid,
		messageId,
		logger: state.logger,
		upload: client.waUploadToServer,
		options: undefined,
	};
};

const sendMediaAlbumToWhatsApp = async ({
	client,
	jid,
	discordMessageId,
	contents,
	captionText = "",
	mentionJids = [],
	mentionAll = false,
	quoted = null,
} = {}) => {
	const relayBaseOptions = buildAlbumRelayOptions({
		client,
		jid,
		messageId: discordMessageId,
	});
	if (!relayBaseOptions || !Array.isArray(contents) || contents.length < 2) {
		return null;
	}

	let startedRelay = false;
	let sentChildren = 0;
	try {
		const preparedMedia = [];
		for (const content of contents) {
			const mediaKind = getAlbumEligibleMediaKind(content);
			if (!mediaKind) {
				return null;
			}
			const prepared = await prepareWAMessageMedia(content, relayBaseOptions);
			const messageType =
				mediaKind === "image" ? "imageMessage" : "videoMessage";
			const payload = prepared?.[messageType];
			if (!payload) {
				return null;
			}
			preparedMedia.push({ messageType, payload: { ...payload } });
		}

		const parentMessage = generateWAMessageFromContent(
			jid,
			proto.Message.fromObject({
				albumMessage: {
					expectedImageCount: preparedMedia.filter(
						(entry) => entry.messageType === "imageMessage",
					).length,
					expectedVideoCount: preparedMedia.filter(
						(entry) => entry.messageType === "videoMessage",
					).length,
				},
			}),
			{
				userJid: relayBaseOptions.userJid,
				messageId: generateMessageIDV2(relayBaseOptions.userJid),
			},
		);

		await client.relayMessage(jid, parentMessage.message, {
			messageId: parentMessage.key.id,
		});
		startedRelay = true;
		mapDiscordMessageToWhatsAppMessage({
			discordMessageId,
			sentMessage: parentMessage,
			isNewsletter: false,
		});
		storeMessage(parentMessage);

		for (const [index, entry] of preparedMedia.entries()) {
			const payload = {
				...entry.payload,
				contextInfo: { ...(entry.payload.contextInfo || {}) },
			};
			if (index === 0) {
				if (captionText) {
					payload.caption = captionText;
				}
				if (mentionJids.length) {
					payload.contextInfo.mentionedJid = mentionJids;
				}
				if (mentionAll) {
					payload.contextInfo.nonJidMentions = 1;
				}
			}
			const childMessage = generateWAMessageFromContent(
				jid,
				proto.Message.fromObject({
					[entry.messageType]: payload,
					messageContextInfo: {
						messageAssociation: {
							associationType:
								proto.MessageAssociation.AssociationType.MEDIA_ALBUM,
							parentMessageKey: parentMessage.key,
							messageIndex: index,
						},
					},
				}),
				{
					userJid: relayBaseOptions.userJid,
					messageId: generateMessageIDV2(relayBaseOptions.userJid),
					quoted: index === 0 ? quoted : undefined,
				},
			);
			await client.relayMessage(jid, childMessage.message, {
				messageId: childMessage.key.id,
			});
			storeMessage(childMessage);
			const childId = normalizeBridgeMessageId(childMessage?.key?.id);
			if (childId) {
				state.lastMessages[childId] = discordMessageId;
				state.sentMessages.add(childId);
			}
			sentChildren += 1;
		}

		return {
			parentMessage,
			sentChildren,
			startedRelay: true,
		};
	} catch (err) {
		return {
			error: err,
			sentChildren,
			startedRelay,
		};
	}
};

const chunkList = (list = [], size = 1) => {
	const chunkSize = Number.isInteger(size) && size > 0 ? size : 1;
	const chunks = [];
	for (let index = 0; index < list.length; index += chunkSize) {
		chunks.push(list.slice(index, index + chunkSize));
	}
	return chunks;
};

export {
	buildAttachmentCaptionText,
	chunkList,
	getAlbumEligibleMediaKind,
	sendMediaAlbumToWhatsApp,
};
