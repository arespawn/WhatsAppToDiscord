import discordJs, { ChannelType, ThreadAutoArchiveDuration } from "discord.js";
import {
	chatTargetsChannelId,
	chatUsesHostChannelId,
	getChatHostChannelId,
	getChatTargetChannelId,
	isThreadChatLink,
} from "../chatLinks.js";
import {
	createDiscordRestOptions,
	createDiscordWebhookClient,
} from "../clientFactories.js";
import { warnMissingPermissions } from "../discordPermissions.js";
import { escapeRegex } from "../internal/strings.js";
import state from "../state.js";

function ensureWebhookReplySupport(webhook) {
	if (!webhook) return webhook;
	if (webhook.messages && typeof webhook.messages.resolveId === "function") {
		return webhook;
	}

	const cloneArray = (value) => (Array.isArray(value) ? [...value] : value);
	webhook.messages = {
		resolveId(reference) {
			if (!reference) return null;
			if (typeof reference === "string" || typeof reference === "number") {
				return String(reference);
			}
			if (typeof reference === "object") {
				if ("id" in reference && reference.id) {
					return String(reference.id);
				}
				if ("message_id" in reference && reference.message_id) {
					return String(reference.message_id);
				}
				if ("messageId" in reference && reference.messageId) {
					return String(reference.messageId);
				}
				if ("message" in reference && reference.message?.id) {
					return String(reference.message.id);
				}
			}
			return null;
		},
	};

	if (webhook.client?.options) {
		const { allowedMentions } = webhook.client.options;
		if (allowedMentions) {
			webhook._wa2dcAllowedMentions = {
				...allowedMentions,
				parse: cloneArray(allowedMentions.parse),
				roles: cloneArray(allowedMentions.roles),
				users: cloneArray(allowedMentions.users),
			};
		}
	}

	return webhook;
}

const FORUM_CHANNEL_TYPES = [ChannelType.GuildForum];
const MANAGED_THREAD_HOST_BASE_NAME = "whatsapp-threads";
const MANAGED_THREAD_HOST_OWNER_PREFIX = "WA2DC managed thread host for bot ";
const MANAGED_THREAD_HOST_SOFT_LIMIT = 500;
const MANAGED_THREAD_HOST_NAME_MAX_LENGTH = 80;
const isForumChannelType = (type) => FORUM_CHANNEL_TYPES.includes(type);
const normalizeDiscordId = (value) => {
	if (value == null) return null;
	const trimmed = String(value).trim();
	return trimmed ? trimmed : null;
};
const uniqueDiscordIds = (value = []) => [
	...new Set(
		(Array.isArray(value) ? value : []).map(normalizeDiscordId).filter(Boolean),
	),
];
const normalizeManagedThreadHostBaseName = (value) => {
	const normalized = String(value || "")
		.trim()
		.toLowerCase()
		.replace(/\s+/gu, "-")
		.replace(/[^a-z0-9_-]+/gu, "")
		.replace(/-+/gu, "-")
		.replace(/^[-_]+|[-_]+$/gu, "")
		.slice(0, MANAGED_THREAD_HOST_NAME_MAX_LENGTH);
	return normalized || MANAGED_THREAD_HOST_BASE_NAME;
};
const getManagedThreadHostBaseName = () =>
	normalizeManagedThreadHostBaseName(state.settings?.DefaultThreadHostName);
const getManagedThreadHostName = (
	index = 0,
	baseName = getManagedThreadHostBaseName(),
) => (index <= 0 ? baseName : `${baseName}-${index + 1}`);
const managedThreadHostNamePattern = (baseName) =>
	new RegExp(`^${escapeRegex(baseName)}-(\\d+)$`, "iu");
const getManagedThreadHostNameBase = (name = "") => {
	const normalizedName = String(name || "").toLowerCase();
	const configuredBase = getManagedThreadHostBaseName();
	if (normalizedName === configuredBase) return configuredBase;
	if (normalizedName === MANAGED_THREAD_HOST_BASE_NAME) {
		return MANAGED_THREAD_HOST_BASE_NAME;
	}
	if (managedThreadHostNamePattern(configuredBase).test(normalizedName)) {
		return configuredBase;
	}
	if (
		managedThreadHostNamePattern(MANAGED_THREAD_HOST_BASE_NAME).test(
			normalizedName,
		)
	) {
		return MANAGED_THREAD_HOST_BASE_NAME;
	}
	return null;
};
const isManagedThreadHostName = (name = "") =>
	typeof name === "string" && Boolean(getManagedThreadHostNameBase(name));
const getManagedThreadHostIndex = (channel = {}) => {
	const name = String(channel?.name || "").toLowerCase();
	const baseName = getManagedThreadHostNameBase(name);
	if (!baseName) return null;
	if (name === baseName) return 0;
	const match = name.match(managedThreadHostNamePattern(baseName));
	if (!match) return null;
	const parsed = Number.parseInt(match[1], 10);
	return Number.isFinite(parsed) && parsed >= 2 ? parsed - 1 : null;
};
const getManagedThreadHostTopic = (botId = state.dcClient?.user?.id) =>
	botId ? `${MANAGED_THREAD_HOST_OWNER_PREFIX}${botId}` : "";
const getManagedThreadHostOwnerId = (channel = {}) => {
	const topic = typeof channel?.topic === "string" ? channel.topic : "";
	const markerIndex = topic.indexOf(MANAGED_THREAD_HOST_OWNER_PREFIX);
	if (markerIndex < 0) return null;
	const ownerId = topic
		.slice(markerIndex + MANAGED_THREAD_HOST_OWNER_PREFIX.length)
		.trim()
		.split(/\s+/u)[0];
	return normalizeDiscordId(ownerId);
};
const isManagedThreadHostOwnedByCurrentBot = (channel = {}) => {
	const ownerId = getManagedThreadHostOwnerId(channel);
	const currentBotId = normalizeDiscordId(state.dcClient?.user?.id);
	return !ownerId || !currentBotId || ownerId === currentBotId;
};
const buildStoredChatLink = (webhook, existingChat = {}, overrides = {}) => {
	const threadId = normalizeDiscordId(
		overrides.threadId ?? existingChat?.threadId ?? null,
	);
	return {
		...existingChat,
		id: webhook.id,
		type: webhook.type,
		token: webhook.token,
		channelId: webhook.channelId,
		...(threadId ? { threadId } : {}),
	};
};
const attachWebhookChatMetadata = (webhook, chatLink = {}) => {
	if (!webhook) return webhook;
	webhook.wa2dcThreadId = normalizeDiscordId(chatLink?.threadId);
	webhook.wa2dcTargetChannelId =
		getChatTargetChannelId(chatLink) ||
		webhook.wa2dcThreadId ||
		webhook.channelId;
	return webhook;
};
const createChannels = (whatsapp) => {
	return {
		channelIdToJids(channelId) {
			return Object.keys(state.chats).filter((key) =>
				chatTargetsChannelId(state.chats[key], channelId),
			);
		},
		channelIdToJid(channelId) {
			return this.channelIdToJids(channelId)[0] || null;
		},
		hostChannelIdToJids(channelId) {
			return Object.keys(state.chats).filter(
				(key) =>
					isThreadChatLink(state.chats[key]) &&
					chatUsesHostChannelId(state.chats[key], channelId),
			);
		},
		getChatLink(jid) {
			const normalizedJid = whatsapp.formatJid(jid) || jid;
			return normalizedJid ? state.chats?.[normalizedJid] || null : null;
		},
		getChatTargetChannelId(jid) {
			return getChatTargetChannelId(this.getChatLink(jid));
		},
		isManagedThreadHostChannel(channel = {}) {
			return (
				isForumChannelType(channel?.type) &&
				isManagedThreadHostName(channel?.name)
			);
		},
		isOwnedManagedThreadHostChannel(channel = {}) {
			return (
				this.isManagedThreadHostChannel(channel) &&
				isManagedThreadHostOwnedByCurrentBot(channel)
			);
		},
		async ensureManagedThreadHostOwnership(channel) {
			if (!this.isOwnedManagedThreadHostChannel(channel)) return channel;
			const ownerTopic = getManagedThreadHostTopic();
			if (!ownerTopic || getManagedThreadHostOwnerId(channel)) return channel;

			if (typeof channel.setTopic === "function") {
				try {
					await channel.setTopic(ownerTopic);
					channel.topic = ownerTopic;
				} catch (err) {
					state.logger?.warn(
						{
							err,
							channelId: channel.id,
							botId: state.dcClient?.user?.id,
						},
						"Could not mark managed thread host ownership",
					);
				}
			}
			return channel;
		},
		async getGuild() {
			if (!state.dcClient) return null;
			if (!state.settings?.GuildID) return null;
			return state.dcClient.guilds
				.fetch(state.settings.GuildID)
				.catch((err) => {
					state.logger?.error(err);
				});
		},
		async getChannel(channelID) {
			const guild = await this.getGuild();
			if (!guild) return null;
			return guild.channels.fetch(channelID).catch((err) => {
				state.logger?.error(err);
			});
		},
		async getCategory(nthChannel) {
			const guild = await this.getGuild();
			await guild.channels.fetch();

			if (!Array.isArray(state.settings.Categories)) {
				state.settings.Categories = [];
			}

			let nthCategory = Math.floor((nthChannel + 1) / 50);

			for (;;) {
				if (state.settings.Categories[nthCategory] == null) {
					const categoryName = `whatsapp ${nthCategory + 1}`;
					const category = await guild.channels.create({
						name: categoryName,
						type: ChannelType.GuildCategory,
					});
					state.settings.Categories[nthCategory] = category.id;
					continue;
				}

				const categoryId = state.settings.Categories[nthCategory];
				const category = guild.channels.cache.get(categoryId);

				if (!category) {
					state.settings.Categories.splice(nthCategory, 1);
					continue;
				}

				const childCount = guild.channels.cache.filter(
					(channel) => channel.parentId === categoryId,
				).size;

				if (childCount >= 50) {
					nthCategory += 1;
					continue;
				}

				return categoryId;
			}
		},
		async createChannel(name) {
			const guild = await this.getGuild();
			if (!guild) return null;
			return guild.channels.create({
				name,
				type: ChannelType.GuildText,
				parent: await this.getCategory(
					Object.keys(state.chats).length + this._unfinishedGoccCalls,
				),
			});
		},
		async getOrCreateOwnedWebhook(channel) {
			if (!channel) return null;
			const webhooks = await channel.fetchWebhooks();
			const existing = webhooks.find(
				(hook) => hook.token && hook.owner?.id === state.dcClient?.user?.id,
			);
			if (existing) {
				return ensureWebhookReplySupport(existing);
			}
			return ensureWebhookReplySupport(
				await channel.createWebhook({ name: "WA2DC" }),
			);
		},
		buildManagedThreadStarterPayload(
			jid,
			{
				restored = false,
				notifyTargets = state.settings.ThreadNotificationsEnabled,
			} = {},
		) {
			const name = whatsapp.jidToName(jid);
			const roleIds = uniqueDiscordIds(state.settings?.ThreadNotificationRoles);
			const userIds = uniqueDiscordIds(state.settings?.ThreadNotificationUsers);
			const mentionTokens = [
				...roleIds.map((id) => `<@&${id}>`),
				...userIds.map((id) => `<@${id}>`),
			];

			const lines = [];
			if (notifyTargets && mentionTokens.length) {
				lines.push(mentionTokens.join(" "));
			}
			lines.push(
				restored
					? `WA2DC restored the WhatsApp chat thread for **${name}**.`
					: `New WhatsApp chat: **${name}**`,
			);
			lines.push("Open or join this thread to follow the conversation.");

			const allowedMentions =
				mentionTokens.length && notifyTargets
					? { parse: [], roles: roleIds, users: userIds }
					: undefined;

			return {
				content: lines.join("\n"),
				...(allowedMentions ? { allowedMentions } : {}),
			};
		},
		async getOrCreateManagedThreadHostChannel({
			preferredHostChannelId = null,
		} = {}) {
			const guild = await this.getGuild();
			if (!guild) return null;
			await guild.channels.fetch();

			const preferredHost = preferredHostChannelId
				? guild.channels.cache.get(preferredHostChannelId) || null
				: null;
			if (
				preferredHost &&
				this.isOwnedManagedThreadHostChannel(preferredHost)
			) {
				return this.ensureManagedThreadHostOwnership(preferredHost);
			}

			const threadCounts = new Map();
			Object.values(state.chats || {}).forEach((chatLink) => {
				if (!isThreadChatLink(chatLink)) return;
				const hostChannelId = getChatHostChannelId(chatLink);
				if (!hostChannelId) return;
				threadCounts.set(
					hostChannelId,
					(threadCounts.get(hostChannelId) || 0) + 1,
				);
			});

			const allManagedHosts = [...guild.channels.cache.values()]
				.filter((channel) => this.isManagedThreadHostChannel(channel))
				.sort(
					(a, b) =>
						(getManagedThreadHostIndex(a) ?? Number.MAX_SAFE_INTEGER) -
						(getManagedThreadHostIndex(b) ?? Number.MAX_SAFE_INTEGER),
				);
			const managedHosts = allManagedHosts.filter((channel) =>
				isManagedThreadHostOwnedByCurrentBot(channel),
			);
			const availableHost = managedHosts.find(
				(channel) =>
					(threadCounts.get(channel.id) || 0) < MANAGED_THREAD_HOST_SOFT_LIMIT,
			);
			if (availableHost) {
				return this.ensureManagedThreadHostOwnership(availableHost);
			}

			const nextIndex =
				allManagedHosts.reduce(
					(maxIndex, channel) =>
						Math.max(maxIndex, getManagedThreadHostIndex(channel) ?? -1),
					-1,
				) + 1;
			return guild.channels.create({
				name: getManagedThreadHostName(nextIndex),
				type: ChannelType.GuildForum,
				topic: getManagedThreadHostTopic() || undefined,
				parent: await this.getCategory(0),
			});
		},
		async createManagedThreadLink(
			jid,
			{
				restored = false,
				notifyTargets = state.settings.ThreadNotificationsEnabled,
				preferredHostChannelId = null,
			} = {},
		) {
			const hostChannel = await this.getOrCreateManagedThreadHostChannel({
				preferredHostChannelId,
			});
			if (!hostChannel) return null;

			const starterPayload = this.buildManagedThreadStarterPayload(jid, {
				restored,
				notifyTargets,
			});
			const desiredName = whatsapp.jidToChannelName(jid);
			let thread;
			try {
				thread = await hostChannel.threads.create({
					name: desiredName,
					autoArchiveDuration: ThreadAutoArchiveDuration.OneWeek,
					message: starterPayload,
				});
			} catch (err) {
				if (err?.code !== 50035) {
					throw err;
				}
				thread = await hostChannel.threads.create({
					name: "invalid-name",
					autoArchiveDuration: ThreadAutoArchiveDuration.OneWeek,
					message: starterPayload,
				});
			}

			const webhook = await this.getOrCreateOwnedWebhook(hostChannel);
			const chatLink = buildStoredChatLink(
				webhook,
				{},
				{ threadId: thread.id },
			);
			return {
				webhook: attachWebhookChatMetadata(webhook, chatLink),
				chatLink,
				thread,
				hostChannel,
			};
		},
		async recreateManagedThreadLink(jid) {
			const normalizedJid = whatsapp.formatJid(jid);
			if (!normalizedJid) return null;
			const existingChat = state.chats?.[normalizedJid] || {};
			const created = await this.createManagedThreadLink(normalizedJid, {
				restored: true,
				notifyTargets: false,
				preferredHostChannelId: existingChat.channelId || null,
			});
			if (!created) return null;
			state.chats[normalizedJid] = {
				...existingChat,
				...created.chatLink,
			};
			delete state.goccRuns[normalizedJid];
			return attachWebhookChatMetadata(
				created.webhook,
				state.chats[normalizedJid],
			);
		},
		_unfinishedGoccCalls: 0,
		async getOrCreateChannel(jid) {
			const normalizedJid = whatsapp.formatJid(jid);
			if (!normalizedJid) return null;
			if (state.goccRuns[normalizedJid]) {
				return state.goccRuns[normalizedJid];
			}
			const inFlight = (async () => {
				const existingChat = state.chats[normalizedJid];
				if (existingChat) {
					let webhook;
					if (existingChat.id && existingChat.token) {
						webhook = ensureWebhookReplySupport(
							createDiscordWebhookClient(
								{
									id: existingChat.id,
									token: existingChat.token,
								},
								{ rest: createDiscordRestOptions() },
							),
						);
					} else if (existingChat.channelId) {
						const channel = await this.getChannel(existingChat.channelId);
						webhook = await this.getOrCreateOwnedWebhook(channel);
						state.chats[normalizedJid] = buildStoredChatLink(
							webhook,
							existingChat,
						);
					}
					if (!webhook) {
						return null;
					}
					return attachWebhookChatMetadata(
						webhook,
						state.chats[normalizedJid] || existingChat,
					);
				}

				this._unfinishedGoccCalls++;
				try {
					if (state.settings.DefaultChatType === "thread") {
						const created = await this.createManagedThreadLink(normalizedJid);
						if (!created?.webhook || !created?.chatLink) {
							return null;
						}
						state.chats[normalizedJid] = created.chatLink;
						return attachWebhookChatMetadata(
							created.webhook,
							state.chats[normalizedJid],
						);
					}

					const name = whatsapp.jidToChannelName(normalizedJid);
					const channel = await this.createChannel(name).catch((err) => {
						if (err?.code === 50035) {
							return this.createChannel("invalid-name");
						}
						throw err;
					});
					const webhook = await this.getOrCreateOwnedWebhook(channel);
					state.chats[normalizedJid] = buildStoredChatLink(webhook);
					return attachWebhookChatMetadata(webhook, state.chats[normalizedJid]);
				} finally {
					this._unfinishedGoccCalls--;
				}
			})();

			state.goccRuns[normalizedJid] = inFlight;
			try {
				return await inFlight;
			} catch (err) {
				delete state.goccRuns[normalizedJid];
				throw err;
			}
		},
		async repairChannels() {
			const guild = await this.getGuild();
			await guild.channels.fetch();

			// Check the populated cache before any edits that require Manage Channels.
			await warnMissingPermissions(
				guild,
				state.settings,
				state.chats,
				state.logger,
			);

			const categoryExists = await guild.channels
				.fetch(state.settings.Categories?.[0])
				.catch(() => null);
			const controlExists = await guild.channels
				.fetch(state.settings.ControlChannelID)
				.catch(() => null);

			if (!categoryExists) {
				state.settings.Categories[0] = (
					await guild.channels.create({
						name: "whatsapp",
						type: ChannelType.GuildCategory,
					})
				).id;
			}

			if (!controlExists) {
				state.settings.ControlChannelID = (
					await this.createChannel("control-room")
				).id;
			}

			const control = await guild.channels.fetch(
				state.settings.ControlChannelID,
			);
			if (
				control
					.permissionsFor(guild.members.me)
					?.has(discordJs.PermissionFlagsBits.ManageChannels)
			) {
				await control.edit({
					position: 0,
					parent: state.settings.Categories[0],
				});
			}
			// A temporary permission loss must not erase a saved bridge link.
			const isDeleted = async (id) => {
				if (!id) return true;
				try {
					return !(await guild.channels.fetch(id));
				} catch (error) {
					return error.code === 10003;
				}
			};
			// A regular chat has the same host and target. Forum threads share a host.
			const checks = new Map();
			const checkDeleted = (id) => {
				if (!checks.has(id)) checks.set(id, isDeleted(id));
				return checks.get(id);
			};
			for (const [jid, chatLink] of Object.entries(state.chats)) {
				const hostChannelId = getChatHostChannelId(chatLink);
				const targetChannelId = getChatTargetChannelId(chatLink);
				const deleted = await Promise.all([
					checkDeleted(hostChannelId),
					checkDeleted(targetChannelId),
				]);
				if (deleted.some(Boolean) && state.chats[jid] === chatLink) {
					delete state.chats[jid];
				}
			}

			for await (const categoryId of state.settings.Categories) {
				const category = await guild.channels
					.fetch(categoryId)
					.catch(() => null);
				if (category == null) {
					state.settings.Categories = state.settings.Categories.filter(
						(id) => categoryId !== id,
					);
				}
			}

			const linked = new Set();
			for (const link of Object.values(state.chats)) {
				linked.add(getChatHostChannelId(link));
				linked.add(getChatTargetChannelId(link));
			}
			for (const [, channel] of guild.channels.cache) {
				if (
					channel.id !== state.settings.ControlChannelID &&
					state.settings.Categories.includes(channel.parentId) &&
					!linked.has(channel.id) &&
					!this.isManagedThreadHostChannel(channel) &&
					channel
						.permissionsFor(guild.members.me)
						?.has(discordJs.PermissionFlagsBits.ManageChannels)
				) {
					// A link may have been added during an earlier Discord edit.
					if (
						!this.channelIdToJid(channel.id) &&
						!this.hostChannelIdToJids(channel.id).length
					)
						await channel.edit({ parent: null });
				}
			}
		},
		async renameChannels() {
			const guild = await this.getGuild();

			for (const [jid, chatLink] of Object.entries(state.chats)) {
				try {
					const channel = await guild.channels.fetch(
						getChatTargetChannelId(chatLink),
					);
					await channel.edit({
						name: whatsapp.jidToName(jid),
					});
				} catch (err) {
					state.logger?.error(err);
				}
			}
		},
		async getControlChannel() {
			let channel = await this.getChannel(state.settings.ControlChannelID);
			if (!channel) {
				channel = await this.createChannel("control-room");
				if (!channel) return null;
				state.settings.ControlChannelID = channel.id;
				await channel.edit({
					position: 0,
					parent: await this.getCategory(0),
				});
			}
			return channel;
		},
	};
};

export {
	attachWebhookChatMetadata,
	buildStoredChatLink,
	createChannels,
	normalizeDiscordId,
};
