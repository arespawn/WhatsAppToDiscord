import { Readable } from "node:stream";
import {
	generateWAMessageFromContent,
	prepareWAMessageMedia,
	proto,
} from "baileys";
import { generateMessageIDV2 } from "baileys/lib/Utils/generics.js";
import { normalizeBridgeMessageId } from "../newsletterBridge.js";
import state from "../state.js";
import { saveSentMessage } from "./messageStore.js";
import { mapDiscordMessageToWhatsAppMessage } from "./newsletterMapping.js";
import { canFallbackAfterSend } from "./reconnect.js";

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

// Baileys encrypts each chunk into a new buffer. Feed it slices of large
// in-memory items so a pair of conversions does not need two full-size copies.
function* slices(buffer, size) {
	for (let offset = 0; offset < buffer.length; offset += size) {
		yield buffer.subarray(offset, offset + size);
	}
}

const streamLargeItem = (content, kind) => {
	const buffer = content[kind];
	const size = 256 * 1024;
	if (!Buffer.isBuffer(buffer) || buffer.length <= size) return content;
	return {
		...content,
		[kind]: { stream: Readable.from(slices(buffer, size)) },
	};
};

// Two uploads per album. Finish any in-flight work before the caller can
// retry a failed batch, and relay only after all items are ready in order.
const prepareAlbumMedia = async (contents, options) => {
	const media = new Array(contents.length);
	let next = 0;
	let failure;
	const worker = async () => {
		while (next < contents.length && !failure) {
			const index = next++;
			const content = contents[index];
			const kind = getAlbumEligibleMediaKind(content);
			const messageType = kind === "image" ? "imageMessage" : "videoMessage";
			const prepared = await prepareWAMessageMedia(
				streamLargeItem(content, kind),
				options,
			);
			const payload = prepared?.[messageType];
			if (!payload) throw new Error("Missing prepared album item");
			media[index] = { messageType, payload: { ...payload } };
		}
	};
	const stop = (err) => {
		failure ??= err || new Error("Unable to prepare album item");
	};
	await Promise.all([worker().catch(stop), worker().catch(stop)]);
	if (failure) throw failure;
	return media;
};

const sendMediaAlbumToWhatsApp = async ({
	client,
	jid,
	discordMessageId,
	reserve,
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
	if (
		!relayBaseOptions ||
		!Array.isArray(contents) ||
		contents.length < 2 ||
		!contents.every(getAlbumEligibleMediaKind)
	) {
		return null;
	}

	let startedRelay = false;
	let sentChildren = 0;
	try {
		const preparedMedia = await prepareAlbumMedia(contents, relayBaseOptions);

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

		reserve?.(parentMessage.key.id);
		try {
			await client.relayMessage(jid, parentMessage.message, {
				messageId: parentMessage.key.id,
			});
		} catch (error) {
			return {
				error,
				startedRelay: !canFallbackAfterSend(error),
				sentChildren,
			};
		}
		startedRelay = true;
		mapDiscordMessageToWhatsAppMessage({
			discordMessageId,
			sentMessage: parentMessage,
			isNewsletter: false,
		});
		saveSentMessage(parentMessage);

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
			reserve?.(childMessage.key.id);
			await client.relayMessage(jid, childMessage.message, {
				messageId: childMessage.key.id,
			});
			saveSentMessage(childMessage);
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
