import fs from "node:fs";
import path from "node:path";
import { downloadMediaMessage } from "baileys";
import { isThreadChatLink } from "../chatLinks.js";
import { ensureDiscordSpoilerFileName } from "../internal/filenames.js";
import { asLower, includesHint } from "../internal/strings.js";
import {
	isLazyWhatsAppDiscordAttachment,
	stageWhatsAppDiscordAttachments,
} from "../internal/whatsappDiscordMediaStaging.js";
import state from "../state.js";
import {
	attachWebhookChatMetadata,
	buildStoredChatLink,
	normalizeDiscordId,
} from "./channels.js";
import { discardWebhook } from "./webhookClients.js";

const DISCORD_MAX_FILES_PER_MESSAGE = 10;
const RETRYABLE_WEBHOOK_MESSAGE_HINTS = [
	"aborted",
	"fetch failed",
	"terminated",
	"other side closed",
	"stream closed with error code",
	"nghttp2_protocol_error",
	"protocol error",
	"socket",
	"timed out",
	"timeout",
	"econnreset",
	"etimedout",
	"ehostunreach",
	"enotfound",
	"eai_again",
];
const RETRYABLE_WEBHOOK_CODE_HINTS = [
	"ABORT_ERR",
	"UND_ERR",
	"ERR_HTTP2_STREAM_ERROR",
	"ECONNRESET",
	"ETIMEDOUT",
	"EHOSTUNREACH",
	"ENOTFOUND",
	"EAI_AGAIN",
];
const isRetryableWebhookTransportError = (err) => {
	const messageText = asLower(
		[err?.message, err?.cause?.message].filter(Boolean).join(" | "),
	);
	const codeText = asLower(
		[err?.code, err?.cause?.code].filter(Boolean).join(" | "),
	);
	const stackText = asLower(
		[err?.stack, err?.cause?.stack].filter(Boolean).join("\n"),
	);
	return (
		includesHint(messageText, RETRYABLE_WEBHOOK_MESSAGE_HINTS) ||
		includesHint(codeText, RETRYABLE_WEBHOOK_CODE_HINTS) ||
		stackText.includes("node:internal/deps/undici/undici") ||
		stackText.includes("/undici/")
	);
};

const resolveWhatsAppDiscordMediaBurstSize = (value) => {
	const parsed = Number(value);
	if (!Number.isFinite(parsed) || parsed < 1) {
		return DISCORD_MAX_FILES_PER_MESSAGE;
	}
	return Math.min(Math.floor(parsed), DISCORD_MAX_FILES_PER_MESSAGE);
};

const chunkDiscordWebhookFilesForSend = (files = []) => {
	const normalizedFiles = Array.isArray(files) ? files.filter(Boolean) : [];
	if (!normalizedFiles.length) {
		return [];
	}
	const chunkSize = normalizedFiles.some(isLazyWhatsAppDiscordAttachment)
		? resolveWhatsAppDiscordMediaBurstSize(
				state.settings?.WhatsAppDiscordMediaBurstSize,
			)
		: DISCORD_MAX_FILES_PER_MESSAGE;
	const chunks = [];
	for (let i = 0; i < normalizedFiles.length; i += chunkSize) {
		chunks.push(normalizedFiles.slice(i, i + chunkSize));
	}
	return chunks;
};

const createWebhooks = (whatsapp) => {
	const withThreadIdForChat = (payload, jid) => {
		const normalizedJid = whatsapp.formatJid(jid) || jid;
		const chatLink = state.chats?.[normalizedJid];
		const threadId = normalizeDiscordId(chatLink?.threadId);
		if (!threadId || !payload || typeof payload !== "object") {
			return payload;
		}
		if (Object.hasOwn(payload, "threadId") && payload.threadId) {
			return payload;
		}
		return { ...payload, threadId };
	};

	return {
		partitionText(text) {
			return text.match(/(.|[\r\n]){1,2000}/g) || [];
		},
		isRetryableWebhookTransportError,
		chunkWebhookFilesForSend(files) {
			return chunkDiscordWebhookFilesForSend(files);
		},
		ensureSpoilerFileName(file) {
			return ensureDiscordSpoilerFileName(file);
		},
		async sendPartitioned(channel, text) {
			if (!channel || !text) return;
			const parts = this.partitionText(text);
			for (const part of parts) {
				await channel.send(part);
			}
		},
		async safeWebhookSend(webhook, args, jid, internalOptions = {}) {
			const normalizedJid = whatsapp.formatJid(jid) || jid;
			const normalizeWebhookUsername = (value) => {
				if (typeof value !== "string") return null;
				const trimmed = value
					.replace(/discord/giu, "Disc")
					.replace(/clyde/giu, "Cly")
					.trim();
				if (!trimmed) return null;
				return trimmed.length > 80 ? trimmed.slice(0, 80) : trimmed;
			};

			if (args && typeof args === "object" && Object.hasOwn(args, "username")) {
				const normalized = normalizeWebhookUsername(args.username);
				if (normalized == null) {
					args = { ...args };
					delete args.username;
				} else if (normalized !== args.username) {
					args = { ...args, username: normalized };
				}
			}
			args = withThreadIdForChat(args, normalizedJid);

			const configuredRetriesRaw = state.settings?.DiscordUploadRetryAttempts;
			const configuredRetries = Number(configuredRetriesRaw);
			const maxAbortRetries =
				Number.isFinite(configuredRetries) && configuredRetries >= 1
					? Math.floor(configuredRetries)
					: 3;

			const isAbortError = (err) =>
				err?.name === "AbortError" ||
				err?.name === "AbortError2" ||
				err?.code === "ABORT_ERR" ||
				/aborted/i.test(err?.message || "") ||
				isRetryableWebhookTransportError(err);
			const isUnknownWebhookError = (err) =>
				err?.code === 10015 && /Unknown Webhook/i.test(err?.message || "");
			const isUnknownChannelError = (err) =>
				err?.code === 10003 ||
				err?.rawError?.code === 10003 ||
				/Unknown Channel/i.test(err?.message || "");
			const refreshWebhookForChat = async () => {
				discardWebhook(normalizedJid);
				const chatInfo = state.chats[normalizedJid];
				if (!chatInfo?.channelId) {
					return null;
				}
				const channel = await this.getChannel(chatInfo.channelId);
				if (!channel) {
					return null;
				}
				const refreshedWebhook = await this.getOrCreateOwnedWebhook(channel);
				state.chats[normalizedJid] = buildStoredChatLink(
					refreshedWebhook,
					chatInfo,
				);
				return attachWebhookChatMetadata(
					refreshedWebhook,
					state.chats[normalizedJid],
				);
			};
			const recreateMissingThread = async () => {
				const chatInfo = state.chats[normalizedJid];
				if (!isThreadChatLink(chatInfo)) {
					return null;
				}
				return this.recreateManagedThreadLink(normalizedJid);
			};
			const incomingFiles = Array.isArray(args?.files)
				? args.files.filter(Boolean)
				: [];
			const initialAttachmentCount = incomingFiles.length;
			let stagedAttachmentCount = 0;
			let declaredBytes = 0;
			let stagedBytes = 0;
			let cleanupStagedAttachments = async () => {};
			try {
				if (incomingFiles.some(isLazyWhatsAppDiscordAttachment)) {
					const staged = await stageWhatsAppDiscordAttachments(incomingFiles, {
						download:
							internalOptions.downloadWhatsAppMedia ||
							((file, { signal }) =>
								downloadMediaMessage(
									file.downloadCtx,
									"stream",
									{ options: { signal } },
									{
										logger: state.logger,
										reuploadRequest: state.waClient?.updateMediaMessage,
									},
								)),
						maxBytes: state.settings.DiscordFileSizeLimit,
						timeoutMs: internalOptions.mediaDownloadTimeoutMs,
						logger: state.logger,
						temporaryDirectory: internalOptions.temporaryDirectory,
					});
					cleanupStagedAttachments = staged.cleanup;
					stagedAttachmentCount =
						staged.attachmentCount - staged.failures.length;
					declaredBytes = staged.declaredBytes;
					stagedBytes = staged.stagedBytes;
					args = { ...args, files: staged.files };

					if (staged.failures.length) {
						const failedCount = staged.failures.length;
						const remainingCount = staged.files.length;
						const notice = remainingCount
							? `WA2DC Attention: ${failedCount} of ${initialAttachmentCount} WhatsApp attachment${initialAttachmentCount === 1 ? "" : "s"} could not be downloaded for Discord. The remaining attachment${remainingCount === 1 ? " is" : "s are"} included; please check WhatsApp for the missing media.`
							: "WA2DC Attention: Discord could not download the attached WhatsApp media. Please check WhatsApp for the original message.";
						const originalContent =
							typeof args.content === "string" ? args.content.trim() : "";
						args = {
							...args,
							content: [originalContent, notice].filter(Boolean).join("\n\n"),
						};
					}
				}

				const extractFileNames = (files) => {
					if (!Array.isArray(files)) return [];
					return files
						.map((file, index) => {
							if (!file) return null;
							if (typeof file === "string") return file;
							if (Buffer.isBuffer(file)) return `Attachment ${index + 1}`;
							return (
								file.name ||
								file.attachment?.name ||
								file.attachment?.filename ||
								(typeof file.attachment?.path === "string"
									? path.basename(file.attachment.path)
									: null) ||
								`Attachment ${index + 1}`
							);
						})
						.filter(Boolean);
				};

				const snapshotFileForRetry = (file) => {
					if (file == null || typeof file === "number") {
						return { type: "raw", data: file, retryable: true };
					}
					if (typeof file === "string" || Buffer.isBuffer(file)) {
						return { type: "raw", data: file, retryable: true };
					}

					const { attachment, file: fileProp, ...rest } = file;
					const snapshotBase = {
						rest,
						includeFileProperty: typeof fileProp !== "undefined",
					};

					if (attachment == null) {
						return { ...snapshotBase, type: "object", retryable: true };
					}
					if (typeof attachment === "string" || Buffer.isBuffer(attachment)) {
						return {
							...snapshotBase,
							type: "buffer",
							data: attachment,
							retryable: true,
						};
					}
					if (attachment && typeof attachment.path === "string") {
						return {
							...snapshotBase,
							type: "path",
							path: attachment.path,
							retryable: true,
						};
					}
					if (typeof attachment.pipe === "function") {
						return { ...snapshotBase, type: "stream", retryable: false };
					}
					return {
						...snapshotBase,
						type: "unknown",
						data: attachment,
						retryable: false,
					};
				};

				const recreateFileFromSnapshot = async (snapshot) => {
					switch (snapshot.type) {
						case "raw":
							return snapshot.data;
						case "object": {
							const base = { ...snapshot.rest };
							if (snapshot.includeFileProperty) {
								base.file = base.attachment;
							}
							return base;
						}
						case "buffer": {
							const base = { ...snapshot.rest, attachment: snapshot.data };
							if (snapshot.includeFileProperty) {
								base.file = base.attachment;
							}
							return base;
						}
						case "path": {
							try {
								const attachment = fs.createReadStream(snapshot.path);
								const base = { ...snapshot.rest, attachment };
								if (snapshot.includeFileProperty) {
									base.file = attachment;
								}
								return base;
							} catch (error) {
								const retryError = new Error(
									`Failed to recreate attachment from path: ${snapshot.path}`,
								);
								retryError.cause = error;
								retryError.wa2dcAttachmentRebuildFailed = true;
								throw retryError;
							}
						}
						case "stream":
						case "unknown": {
							const retryError = new Error(
								"Attachment cannot be retried because the original stream cannot be reconstructed",
							);
							retryError.wa2dcAttachmentRebuildFailed = true;
							throw retryError;
						}
						default:
							return snapshot.data ?? null;
					}
				};

				const { files: originalFiles, ...restArgs } = args;
				const baseArgsWithoutFiles = { ...restArgs };
				const hasFilesArray = Array.isArray(originalFiles);
				const fileSnapshots = hasFilesArray
					? originalFiles.map(snapshotFileForRetry)
					: null;
				const attachmentsRetryable =
					!fileSnapshots ||
					fileSnapshots.every((snapshot) => snapshot.retryable !== false);

				const buildArgsFromSnapshots = async () => {
					const builtArgs = { ...baseArgsWithoutFiles };
					if (hasFilesArray) {
						const rebuiltFiles = await Promise.all(
							fileSnapshots.map(recreateFileFromSnapshot),
						);
						if (rebuiltFiles.some((file) => file == null)) {
							const retryError = new Error(
								"Failed to rebuild one or more attachments for retry",
							);
							retryError.wa2dcAttachmentRebuildFailed = true;
							throw retryError;
						}
						builtArgs.files = rebuiltFiles;
					}
					return builtArgs;
				};

				let attempt = 0;
				let attemptsMade = 0;
				let useOriginalFiles = true;
				let lastAbortError = null;
				const logUploadOutcome = (
					level,
					{ attemptNumber, durationMs, outcome, error },
				) => {
					// Text-only successes are routine; their failures and fallbacks are not.
					if (!initialAttachmentCount && outcome === "success") return;
					const rawErrorCode = String(error?.code || error?.name || "");
					const errorCode = rawErrorCode
						.replace(/[^a-zA-Z0-9_-]/gu, "")
						.slice(0, 64);
					state.logger?.[level]?.(
						{
							attachmentCount: initialAttachmentCount,
							stagedAttachmentCount,
							declaredBytes,
							stagedBytes,
							durationMs,
							attempt: attemptNumber,
							outcome,
							...(errorCode ? { errorCode } : {}),
						},
						initialAttachmentCount
							? "Discord webhook attachment upload attempt completed."
							: "Discord webhook send attempt completed.",
					);
				};

				while (attempt < maxAbortRetries) {
					let sendArgs;
					try {
						sendArgs = useOriginalFiles ? args : await buildArgsFromSnapshots();
					} catch (prepErr) {
						attemptsMade = attempt + 1;
						if (prepErr.wa2dcAttachmentRebuildFailed) {
							lastAbortError = prepErr;
							break;
						}
						throw prepErr;
					}
					useOriginalFiles = false;
					const attemptNumber = attempt + 1;
					const uploadStartedAt = Date.now();

					try {
						const sentMessage = await webhook.send(sendArgs);
						logUploadOutcome("info", {
							attemptNumber,
							durationMs: Math.max(0, Date.now() - uploadStartedAt),
							outcome: "success",
						});
						return sentMessage;
					} catch (err) {
						attemptsMade = attempt + 1;
						if (isUnknownWebhookError(err)) {
							logUploadOutcome("warn", {
								attemptNumber,
								durationMs: Math.max(0, Date.now() - uploadStartedAt),
								outcome: "refresh-webhook",
								error: err,
							});
							webhook = await refreshWebhookForChat();
							if (!webhook) {
								throw err;
							}
							attempt += 1;
							continue;
						}
						if (isUnknownChannelError(err)) {
							logUploadOutcome("warn", {
								attemptNumber,
								durationMs: Math.max(0, Date.now() - uploadStartedAt),
								outcome: "recreate-channel",
								error: err,
							});
							webhook = await recreateMissingThread();
							if (!webhook) {
								throw err;
							}
							attempt += 1;
							continue;
						}
						if (err.code === 40005 || err.httpStatus === 413) {
							logUploadOutcome("warn", {
								attemptNumber,
								durationMs: Math.max(0, Date.now() - uploadStartedAt),
								outcome: "discord-size-rejected",
								error: err,
							});
							const content = `WA2DC Attention: Received a file, but it's over Discord's upload limit. Check WhatsApp on your phone${state.settings.LocalDownloads ? "" : " or enable local downloads."}`;
							const fallbackArgs = {
								...withThreadIdForChat(baseArgsWithoutFiles, normalizedJid),
								content,
							};
							if (hasFilesArray) {
								fallbackArgs.files = [];
							}
							return await webhook.send(fallbackArgs);
						}
						if (err.wa2dcAttachmentRebuildFailed) {
							logUploadOutcome("warn", {
								attemptNumber,
								durationMs: Math.max(0, Date.now() - uploadStartedAt),
								outcome: "retry-preparation-failed",
								error: err,
							});
							lastAbortError = err;
							break;
						}
						if (isAbortError(err)) {
							lastAbortError = err;
							logUploadOutcome("warn", {
								attemptNumber,
								durationMs: Math.max(0, Date.now() - uploadStartedAt),
								outcome: "retryable-failure",
								error: err,
							});
							if (!attachmentsRetryable) {
								state.logger?.warn(
									"Attachments cannot be retried because their sources are not reproducible. Sending fallback message.",
								);
								break;
							}
							attempt += 1;
							if (attempt >= maxAbortRetries) {
								break;
							}
							continue;
						}
						logUploadOutcome("error", {
							attemptNumber,
							durationMs: Math.max(0, Date.now() - uploadStartedAt),
							outcome: "failed",
							error: err,
						});
						throw err;
					}
				}

				const attemptsForMessage =
					Math.max(attemptsMade, lastAbortError ? 1 : 0) || 1;
				const fileNames = extractFileNames(originalFiles);
				const attemptText = ` after ${attemptsForMessage} attempt${attemptsForMessage === 1 ? "" : "s"}`;
				const attachmentNotice = fileNames.length
					? ` Discord failed to upload${attemptText} for: ${fileNames.join(", ")}.`
					: ` Discord failed to upload${attemptText}.`;
				const originalContent =
					typeof args.content === "string" ? args.content.trim() : "";
				const fallbackParts = [];
				if (originalContent) {
					fallbackParts.push(originalContent);
				}
				fallbackParts.push(
					`WA2DC Attention:${attachmentNotice} Please check WhatsApp for the original message.`,
				);
				const fallbackContent = fallbackParts.join("\n\n");
				const fallbackArgs = {
					...withThreadIdForChat(baseArgsWithoutFiles, normalizedJid),
					content: fallbackContent,
				};
				if (hasFilesArray) {
					fallbackArgs.files = [];
				}
				logUploadOutcome("error", {
					attemptNumber: attemptsForMessage,
					durationMs: 0,
					outcome: "fallback",
					error: lastAbortError,
				});
				return await webhook.send(fallbackArgs);
			} finally {
				await cleanupStagedAttachments();
			}
		},
		async safeWebhookEdit(webhook, messageId, args, jid) {
			const normalizedJid = whatsapp.formatJid(jid);
			const chatInfo = state.chats[normalizedJid];
			try {
				return await webhook.editMessage(
					messageId,
					withThreadIdForChat(args, normalizedJid),
				);
			} catch (err) {
				if (err.code === 10008 && err.message.includes("Unknown Message")) {
					return null;
				}
				if (err.code === 10015 && err.message.includes("Unknown Webhook")) {
					if (normalizedJid) {
						discardWebhook(normalizedJid);
					}
					const channel = await this.getChannel(chatInfo?.channelId);
					webhook = await this.getOrCreateOwnedWebhook(channel);
					if (normalizedJid) {
						state.chats[normalizedJid] = buildStoredChatLink(webhook, chatInfo);
					}
					return await webhook.editMessage(
						messageId,
						withThreadIdForChat(args, normalizedJid),
					);
				}
				throw err;
			}
		},
		async safeWebhookDelete(webhook, messageId, jid) {
			const normalizedJid = whatsapp.formatJid(jid);
			const chatInfo = state.chats[normalizedJid];
			const threadId = normalizeDiscordId(chatInfo?.threadId);
			try {
				return await webhook.deleteMessage(messageId, threadId || undefined);
			} catch (err) {
				if (err.code === 10008 && err.message.includes("Unknown Message")) {
					return null;
				}
				if (threadId && err?.code === 10003) {
					return null;
				}
				if (err.code === 10015 && err.message.includes("Unknown Webhook")) {
					if (normalizedJid) {
						discardWebhook(normalizedJid);
					}
					const channel = await this.getChannel(chatInfo?.channelId);
					webhook = await this.getOrCreateOwnedWebhook(channel);
					if (normalizedJid) {
						state.chats[normalizedJid] = buildStoredChatLink(webhook, chatInfo);
					}
					return await webhook.deleteMessage(messageId, threadId || undefined);
				}
				throw err;
			}
		},
	};
};

export { createWebhooks };
