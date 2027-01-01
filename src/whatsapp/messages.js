import { normalizeMessageContent } from "baileys";
import { getFutureProofMessage } from "baileys/lib/Utils/future-proof-message.js";
import { AttachmentBuilder } from "discord.js";
import QRCode from "qrcode";
import { localAlias } from "../internal/directUser.js";
import { isWhatsAppViewOnceMessageType } from "../internal/filenames.js";
import messageStore from "../messageStore.js";
import { formatEvent } from "../pollUtils.js";
import state from "../state.js";
import {
	isUnknownOrSelfDisplayName,
	normalizeDiscordUserId,
	UNKNOWN_DISPLAY_NAME,
} from "./identity.js";
import {
	formatInteractiveMessage,
	interactiveMessageTypes,
} from "./interactive.js";
import {
	buildWordBoundaryMentionRegex,
	WHATSAPP_MENTION_ALL_REGEX,
} from "./mentions.js";
import { profilePicture } from "./profilePictures.js";

const supported = [
	"conversation",
	"extendedTextMessage",
	"imageMessage",
	"videoMessage",
	"audioMessage",
	"documentMessage",
	"stickerMessage",
	"pollCreationMessage",
	"pollCreationMessageV2",
	"pollCreationMessageV3",
	"pollCreationMessageV4",
	"pollCreationMessageV5",
	"pollCreationMessageV6",
	"eventMessage",
	...interactiveMessageTypes,
	"pollUpdateMessage",
	"pollResultSnapshotMessage",
	"pinInChatMessage",
];

// Inspect wrappers before normalization removes the edit or view-once marker.
// Match Baileys' five-wrapper bound, including malformed and empty envelopes.
export function messageParts(message) {
	let cursor = message;
	let viewOnce;
	let edit;
	for (let depth = 0; depth < 5; depth++) {
		const wrapper = getFutureProofMessage(cursor);
		if (!wrapper) break;
		if (cursor.pollCreationOptionImageMessage) return {};
		if (cursor.editedMessage) edit = cursor.editedMessage;
		viewOnce ??= Object.keys(cursor).find(isWhatsAppViewOnceMessageType);
		if (!wrapper.message) break;
		cursor = wrapper.message;
	}
	const protocol = edit?.message?.protocolMessage;
	const body =
		normalizeMessageContent(protocol?.editedMessage ?? message) ??
		(message?.pollCreationMessageV4?.options ? message : undefined);
	const inner = supported.find(
		(field) => body?.[field] != null && Object.hasOwn(body, field),
	);
	const value = inner ? body[inner] : undefined;
	if (value?.viewOnce) viewOnce ??= "viewOnceMessage";
	return {
		type: edit ? "editedMessage" : inner && (viewOnce ?? inner),
		inner,
		value,
		edit,
		protocol,
	};
}

const restrictedQuote = (type) =>
	type === "eventMessage" || interactiveMessageTypes.includes(type);

const createMessages = (discord) => {
	return {
		async generateLinkPreview(text, { uploadImage, logger } = {}) {
			return discord.generateLinkPreview(text, { uploadImage, logger });
		},
		async sendQR(qrString) {
			await (await discord.getControlChannel()).send({
				files: [
					new AttachmentBuilder(await QRCode.toBuffer(qrString), {
						name: "qrcode.png",
					}),
				],
			});
		},
		isForwarded(msg, explicitContextInfo = null) {
			const context =
				explicitContextInfo ||
				msg?.contextInfo ||
				msg?.messageContextInfo ||
				msg?.message?.messageContextInfo;
			if (context?.isForwarded) return true;
			if (!msg || typeof msg !== "object") return false;
			const nested = Object.values(msg).find(
				(value) => value?.contextInfo?.isForwarded,
			);
			return Boolean(nested);
		},
		async getQuote(rawMsg, channelJid) {
			const msgType = this.getMessageType(rawMsg);
			const [, msg] = this.getMessage(rawMsg, msgType);

			if (!msgType || !msg) return null;

			const context = msg?.contextInfo || rawMsg?.message?.messageContextInfo;
			if (!context) return null;

			const qMsg = context.quotedMessage;
			const quoteId =
				context?.stanzaId ||
				context?.placeholderKey?.id ||
				context?.questionReplyQuotedMessage?.stanzaId ||
				null;
			const quoteSourceJid = this.formatJid(
				context?.remoteJid || context?.placeholderKey?.remoteJid,
			);
			const quoteParticipant = this.formatJid(
				context?.participant || context?.placeholderKey?.participant,
			);
			const quoteParticipantAlt = this.formatJid(context?.participantAlt);

			if (!qMsg && !quoteId) return null;
			// A participant or quoted chat is never a fallback for the current chat.
			// Only the paired account's local identity map may widen the lookup.
			const rawRemote = this.formatJid(rawMsg?.key?.remoteJid);
			const chats = [
				rawRemote,
				await localAlias(state.waClient, rawRemote),
			].filter(Boolean);
			const sameChat =
				chats.length > 0 &&
				[
					channelJid,
					quoteSourceJid,
					this.formatJid(context?.placeholderKey?.remoteJid),
				]
					.filter(Boolean)
					.every((jid) => chats.includes(jid));
			const getStoredQuoteMessage = () => {
				if (!quoteId || !sameChat) return null;
				for (const remoteJid of chats) {
					const stored = messageStore.get({ remoteJid, id: quoteId });
					if (stored?.key?.remoteJid === remoteJid) return stored;
				}
				return null;
			};

			const quoteNameFromParticipant = async () => {
				const [primary, alternate] = await this.hydrateJidPair(
					quoteParticipant,
					quoteParticipantAlt,
				);
				const resolved =
					this.resolveKnownJid(
						primary,
						alternate,
						quoteParticipant,
						quoteParticipantAlt,
					) ||
					primary ||
					alternate ||
					quoteParticipant ||
					quoteParticipantAlt ||
					"";
				return this.jidToName(resolved);
			};

			const stored = getStoredQuoteMessage();
			const quoteNameFromStore = async () => {
				if (stored) {
					return this.getSenderName(stored);
				}
				return null;
			};

			if (!qMsg || stored?.wa2dcEdit) {
				let content = "";
				let suppressEmbeds = false;
				if (stored) {
					const storedType = this.getMessageType(stored);
					if (storedType) {
						const [storedInnerType, storedMessage] = this.getMessage(
							stored,
							storedType,
						);
						const parsed = await this.getContent(
							storedMessage,
							storedInnerType,
							storedType,
							{ mentionTarget: "name" },
						);
						content = parsed?.content || "";
						suppressEmbeds = restrictedQuote(storedInnerType);
					}
				}
				const quote = {
					name:
						(await quoteNameFromStore()) || (await quoteNameFromParticipant()),
					content,
					file: null,
				};
				if (suppressEmbeds) quote.suppressEmbeds = true;
				if (quoteId) quote.id = quoteId;
				if (quoteSourceJid) quote.sourceJid = quoteSourceJid;
				return quote;
			}

			const qMsgType = this.getMessageType({ message: qMsg });
			const [nMsgType, message] = this.getMessage({ message: qMsg }, qMsgType);
			if (restrictedQuote(nMsgType) && !sameChat) return null;
			const { content } = await this.getContent(message, nMsgType, qMsgType, {
				mentionTarget: "name",
			});

			const quoteName =
				(await quoteNameFromStore()) || (await quoteNameFromParticipant());
			let file = null;
			if (qMsgType && quoteId) {
				const quoteDownloadParticipant = this.formatJid(
					context?.participant ||
						context?.participantAlt ||
						context?.placeholderKey?.participant,
				);
				if (context?.participant && context?.participantAlt) {
					this.migrateLegacyJid(context.participantAlt, context.participant);
				}
				const downloadCtx = {
					key: {
						remoteJid:
							quoteSourceJid ||
							channelJid ||
							(await this.getChannelJid(rawMsg)) ||
							rawMsg.key.remoteJid,
						id: quoteId,
						fromMe: rawMsg.key.fromMe,
						participant: quoteDownloadParticipant,
					},
					message: qMsg,
				};
				file = await this.getFile(downloadCtx, qMsgType);
			}

			const quote = {
				name: quoteName,
				...(restrictedQuote(nMsgType) ? { suppressEmbeds: true } : {}),
				content,
				file,
			};

			if (quoteId) quote.id = quoteId;
			if (quoteSourceJid) quote.sourceJid = quoteSourceJid;

			return quote;
		},
		getMessage(rawMsg) {
			const { inner, value } = messageParts(
				rawMsg?.wa2dcEdit ?? rawMsg?.message,
			);
			return [inner, value];
		},
		getFilename(msg, msgType) {
			if (msgType === "audioMessage") {
				return "audio.ogg";
			} else if ("documentMessage" === msgType) {
				return msg.fileName;
			}
			const ext = msg.mimetype?.split("/")?.[1] || "bin";
			return `${msgType}.${ext}`;
		},
		inWhitelist(rawMsg) {
			const whitelist = state.settings.Whitelist || [];
			if (!whitelist.length) return true;
			const normalized = this.whitelistMembers(whitelist);
			const candidates = this.getChatJidCandidates(rawMsg);
			return candidates.some((jid) => normalized.has(jid));
		},
		getTimestamp(rawMsg) {
			if (rawMsg?.messageTimestamp) return rawMsg.messageTimestamp;
			if (rawMsg?.reaction?.senderTimestampMs)
				return Math.round(rawMsg.reaction.senderTimestampMs / 1000);
			if (rawMsg?.date) return Math.round(rawMsg.date.getTime() / 1000);
			return 0;
		},
		sentAfterStart(rawMsg) {
			const ts = this.getTimestamp(rawMsg);
			const id = this.getId(rawMsg);
			return (
				ts > state.startTime ||
				id == null ||
				!Object.hasOwn(state.lastMessages, id)
			);
		},
		getMessageType(rawMsg) {
			return messageParts(rawMsg?.wa2dcEdit ?? rawMsg?.message).type;
		},
		async getProfilePic(rawMsg, senderJid, client = state.waClient) {
			const jid =
				senderJid ?? (await this.getSenderJid(rawMsg, rawMsg?.key?.fromMe));
			return (
				state.settings.CustomContactAvatars?.[jid] ||
				profilePicture(client, jid)
			);
		},
		getId(rawMsg) {
			return (
				messageParts(rawMsg?.message).protocol?.key?.id ||
				rawMsg?.key?.server_id ||
				rawMsg?.key?.serverId ||
				rawMsg?.key?.newsletterServerId ||
				rawMsg?.key?.newsletter_server_id ||
				rawMsg?.messageServerID ||
				rawMsg?.server_id ||
				rawMsg?.serverId ||
				rawMsg?.newsletterServerId ||
				rawMsg?.newsletter_server_id ||
				rawMsg?.message?.newsletterServerId ||
				rawMsg?.message?.newsletter_server_id ||
				rawMsg?.key?.id ||
				rawMsg?.id
			);
		},
		async getContent(msg, nMsgType, msgType, { mentionTarget = "name" } = {}) {
			let content = "";
			const discordMentions = new Set();
			let discordMentionEveryone = false;
			if (isWhatsAppViewOnceMessageType(msgType)) {
				content += "View once message:\n";
			}
			if (msg == null) {
				return { content, discordMentions: [], discordMentionEveryone };
			}
			if (restrictedQuote(nMsgType)) {
				const text =
					nMsgType === "eventMessage"
						? formatEvent(msg)
						: formatInteractiveMessage(nMsgType, msg);
				return {
					content:
						content +
						(text || "Unsupported interactive message. Check WhatsApp."),
					discordMentions: [],
					discordMentionEveryone: false,
				};
			}
			switch (nMsgType) {
				case "conversation":
					content += msg;
					break;
				case "extendedTextMessage":
					content += msg.text;
					break;
				case "imageMessage":
				case "videoMessage":
				case "audioMessage":
				case "documentMessage":
				case "documentWithCaptionMessage":
				case "stickerMessage":
					content += msg.caption || "";
					break;
				case "pollCreationMessage":
				case "pollCreationMessageV2":
				case "pollCreationMessageV3":
				case "pollCreationMessageV4":
				case "pollCreationMessageV5":
				case "pollCreationMessageV6": {
					const options = Array.isArray(msg.options) ? msg.options : [];
					const optionText = options
						.map((opt, idx) => `${idx + 1}. ${opt.optionName || "Option"}`)
						.join("\n");
					const selectable = msg.selectableOptionsCount ?? msg.selectableCount;
					content += `Poll: ${msg.name || "Untitled poll"}`;
					if (selectable && selectable > 1) {
						content += ` (select up to ${selectable})`;
					}
					if (optionText) {
						content += `\n${optionText}`;
					}
					break;
				}
				case "pinInChatMessage":
					content += "Pinned a message";
					break;
			}
			const contextInfo =
				typeof msg === "object" && msg !== null ? msg.contextInfo : undefined;
			const mentions = contextInfo?.mentionedJid || [];
			const links = state.settings?.WhatsAppDiscordMentionLinks;
			const hasLinks = links && typeof links === "object";
			const nonJidMentionCount = Number(contextInfo?.nonJidMentions || 0);
			const hasWhatsAppMentionAll =
				Number.isFinite(nonJidMentionCount) && nonJidMentionCount > 0;

			if (mentionTarget === "discord" && hasWhatsAppMentionAll) {
				const nextContent = content.replace(
					WHATSAPP_MENTION_ALL_REGEX,
					"@everyone",
				);
				if (nextContent !== content) {
					content = nextContent;
					discordMentionEveryone = true;
				}
			}

			const resolveLinkedDiscordUserId = async (jid) => {
				if (!hasLinks) return null;
				const formatted = this.formatJid(jid);
				if (!formatted) return null;

				const normalizeNameForMatch = (value) => {
					if (typeof value !== "string") return null;
					const trimmed = value.trim();
					if (!trimmed) return null;
					return trimmed.normalize("NFKC").toLowerCase().replace(/\s+/g, " ");
				};

				const getStoredContactName = (candidateJid) => {
					const normalized = this.formatJid(candidateJid);
					if (!normalized) return null;
					const stored =
						state.contacts?.[normalized] ||
						state.waClient?.contacts?.[normalized];
					const normalizedName = normalizeNameForMatch(stored);
					if (!normalizedName) return null;
					if (isUnknownOrSelfDisplayName(normalizedName)) return null;
					if (/^\d+$/.test(normalizedName)) return null;
					return normalizedName;
				};

				const lookup = (candidate) => {
					if (!candidate) return null;
					return normalizeDiscordUserId(links[candidate]);
				};

				const lookupCandidates = (candidate) => {
					const normalized = this.formatJid(candidate);
					if (!normalized) return [];
					const [userPart, serverPart] = normalized.split("@");
					const candidates = [normalized];
					if (
						(serverPart === "s.whatsapp.net" || serverPart === "lid") &&
						/^\d+$/.test(userPart)
					) {
						candidates.push(`+${userPart}@${serverPart}`);
					}
					return [...new Set(candidates)];
				};

				const tryLookup = (candidate) => {
					for (const key of lookupCandidates(candidate)) {
						const found = lookup(key);
						if (found)
							return {
								discordUserId: found,
								keys: lookupCandidates(candidate),
							};
					}
					return null;
				};

				const direct = tryLookup(formatted);
				if (direct)
					return {
						discordUserId: direct.discordUserId,
						jids: [formatted, ...direct.keys],
					};

				const [primary, alternate] = await this.hydrateJidPair(formatted, null);
				const resolved = this.resolveKnownJid(primary, alternate);
				const resolvedCandidate = resolved || primary || alternate;
				const found =
					tryLookup(resolvedCandidate) ||
					tryLookup(primary) ||
					tryLookup(alternate);
				const jids = [formatted, primary, alternate, resolved].filter(Boolean);
				if (found)
					return {
						discordUserId: found.discordUserId,
						jids: [...jids, ...found.keys],
					};
				const mentionName =
					getStoredContactName(formatted) ||
					getStoredContactName(resolvedCandidate) ||
					getStoredContactName(primary) ||
					getStoredContactName(alternate);
				if (!mentionName) return null;

				const matchingKeys = [];
				const candidateDiscordIds = new Set();
				for (const [linkJid, discordIdRaw] of Object.entries(links)) {
					const discordUserId = normalizeDiscordUserId(discordIdRaw);
					if (!discordUserId) continue;
					const linkName = getStoredContactName(linkJid);
					if (!linkName) continue;
					if (linkName !== mentionName) continue;
					matchingKeys.push(linkJid);
					candidateDiscordIds.add(discordUserId);
				}
				if (candidateDiscordIds.size !== 1) return null;

				return {
					discordUserId: [...candidateDiscordIds][0],
					jids: [...new Set([...jids, ...matchingKeys].filter(Boolean))],
				};
			};

			const normalizeMentionName = (value, { allowPhone = true } = {}) => {
				if (typeof value !== "string") return null;
				const trimmed = value.trim();
				if (!trimmed || isUnknownOrSelfDisplayName(trimmed)) return null;
				if (!allowPhone && this.isPhoneLike(trimmed)) return null;
				return trimmed;
			};

			const getDiscordNameForUserId = (discordUserId) => {
				const normalized = normalizeDiscordUserId(discordUserId);
				if (!normalized) return null;
				const guildId =
					typeof state.settings?.GuildID === "string"
						? state.settings.GuildID.trim()
						: "";
				const guild = guildId
					? state.dcClient?.guilds?.cache?.get(guildId)
					: null;
				const member = guild?.members?.cache?.get(normalized);
				const memberName = normalizeMentionName(member?.displayName, {
					allowPhone: false,
				});
				if (memberName) return memberName;
				const user =
					member?.user || state.dcClient?.users?.cache?.get(normalized);
				return (
					normalizeMentionName(user?.globalName, { allowPhone: false }) ||
					normalizeMentionName(user?.username, { allowPhone: false }) ||
					null
				);
			};

			const resolveBestMentionName = (
				jidCandidates,
				linkedDiscordUserId = null,
			) => {
				const normalizedCandidates = [
					...new Set(
						(Array.isArray(jidCandidates) ? jidCandidates : [jidCandidates])
							.map((candidate) => this.formatJid(candidate))
							.filter(Boolean),
					),
				];

				if (linkedDiscordUserId) {
					const discordName = getDiscordNameForUserId(linkedDiscordUserId);
					if (discordName) return discordName;
				}

				for (const candidate of normalizedCandidates) {
					const display = normalizeMentionName(this.jidToName(candidate), {
						allowPhone: false,
					});
					if (display) return display;
				}

				for (const candidate of normalizedCandidates) {
					const fallback = normalizeMentionName(this.jidToName(candidate));
					if (fallback) return fallback;
				}

				const phoneFallback = normalizedCandidates
					.map((candidate) => this.jidToPhone(candidate))
					.find(Boolean);
				return phoneFallback || UNKNOWN_DISPLAY_NAME;
			};

			const trailingMentions = new Set();

			for (const jid of mentions) {
				const formattedMentionJid = this.formatJid(jid);
				if (!formattedMentionJid) continue;

				const linked = await resolveLinkedDiscordUserId(formattedMentionJid);
				const [primary, alternate] = await this.hydrateJidPair(
					formattedMentionJid,
					null,
				);
				const resolved =
					this.resolveKnownJid(primary, alternate) ||
					primary ||
					alternate ||
					formattedMentionJid;
				const tokenCandidates = [
					...new Set(
						[
							formattedMentionJid,
							primary,
							alternate,
							resolved,
							...(Array.isArray(linked?.jids) ? linked.jids : []),
						].filter(Boolean),
					),
				];

				let replacement = `@${resolveBestMentionName(
					tokenCandidates,
					mentionTarget === "name" ? linked?.discordUserId : null,
				)}`;
				const nameToken = resolveBestMentionName(tokenCandidates);
				let shouldAppendIfNotFound = false;

				if (mentionTarget === "discord" && linked?.discordUserId) {
					discordMentions.add(linked.discordUserId);
					replacement = `<@${linked.discordUserId}>`;
					shouldAppendIfNotFound = true;
				}

				const mentionTokens = [
					...new Set(
						tokenCandidates
							.map((candidate) => this.jidToPhone(candidate))
							.filter(Boolean),
					),
				];
				const mentionTextCandidates = new Set();
				for (const token of mentionTokens) {
					if (!token) continue;
					mentionTextCandidates.add(token);
					if (/^\d+$/.test(token)) mentionTextCandidates.add(`+${token}`);
				}
				if (typeof nameToken === "string") {
					const trimmed = nameToken.trim();
					if (trimmed && !isUnknownOrSelfDisplayName(trimmed))
						mentionTextCandidates.add(trimmed);
				}

				let replaced = false;
				for (const token of mentionTextCandidates) {
					const regex = buildWordBoundaryMentionRegex(token);
					const next = content.replace(regex, replacement);
					if (next === content) continue;
					content = next;
					replaced = true;
				}
				if (!replaced && shouldAppendIfNotFound) {
					trailingMentions.add(replacement);
				}
			}

			if (mentionTarget === "discord" && trailingMentions.size) {
				const suffix = [...trailingMentions].join(" ");
				content = content ? `${content} ${suffix}` : suffix;
			}

			return {
				content,
				discordMentions: [...discordMentions],
				discordMentionEveryone,
			};
		},
		createDocumentContent(attachment) {
			const mimetype =
				attachment.contentType?.split(";")?.[0] || "application/octet-stream";
			let contentType = mimetype.split("/")?.[0] || "application";
			contentType = ["image", "video", "audio"].includes(contentType)
				? contentType
				: "document";
			const documentContent = {};
			documentContent.mimetype = mimetype;
			documentContent[contentType] = { url: attachment.url };
			if (contentType === "document") {
				documentContent.fileName = attachment.name;
			}
			if (contentType === "video" && attachment.gifPlayback) {
				documentContent.gifPlayback = true;
			}
			if (attachment.name.toLowerCase().endsWith(".ogg")) {
				documentContent.ptt = true;
			}
			return documentContent;
		},
		async createQuoteMessage(message, jid) {
			const { channelId, messageId } = message.reference || {};
			if (!channelId || !messageId) return null;
			const normalizedChatJid = this.formatJid(jid);
			if (!normalizedChatJid) return null;
			// The fallback quote below synthesizes a key from the destination.
			// Verify the reference first so a different chat cannot appear local.
			if (
				normalizedChatJid.endsWith("@newsletter") &&
				!discord.channelIdToJids(channelId).includes(normalizedChatJid)
			)
				return null;

			try {
				const channel = await message.client.channels.fetch(channelId);
				const refMessage = await channel.messages.fetch(messageId);
				const mappedWaId = state.lastMessages[refMessage.id];

				if (typeof mappedWaId !== "string" || !mappedWaId) return null;

				const candidates = [
					normalizedChatJid,
					await localAlias(state.waClient, normalizedChatJid),
				].filter(Boolean);
				let storedMessage = null;
				for (const remoteJid of candidates) {
					storedMessage = messageStore.get({ remoteJid, id: mappedWaId });
					if (storedMessage) break;
				}

				const storedKey = storedMessage?.key || {};
				const remoteJid =
					this.formatJid(storedKey.remoteJid) || normalizedChatJid;
				if (!remoteJid) return null;

				const fromMe =
					typeof storedKey.fromMe === "boolean"
						? storedKey.fromMe
						: !(refMessage.webhookId && refMessage.author?.username !== "You");
				const key = {
					remoteJid,
					id: mappedWaId,
					fromMe,
				};

				if (remoteJid.endsWith("@g.us")) {
					const participantFromStore = this.formatJid(
						storedKey.participant || storedKey.participantAlt,
					);
					if (participantFromStore) {
						key.participant = participantFromStore;
					} else {
						const participantFallback =
							refMessage.webhookId && refMessage.author?.username !== "You"
								? this.toJid(refMessage.author.username)
								: this.formatJid(state.waClient?.user?.id);
						if (participantFallback) {
							key.participant = participantFallback;
						}
					}
				}

				return {
					key,
					message: {
						conversation: this.convertDiscordFormatting(
							refMessage.content ?? refMessage.cleanContent ?? "",
						),
					},
				};
			} catch (err) {
				state.logger?.error(err);
				return null;
			}
		},
	};
};

export { createMessages };
