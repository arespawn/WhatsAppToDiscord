import * as baileys from "baileys";
import {
	NEWSLETTER_ACK_WAIT_WITH_SERVER_ID_MS,
	NEWSLETTER_ACK_WAIT_WITHOUT_SERVER_ID_MS,
} from "../contracts.js";
import {
	decodeNewsletterMetadata,
	NEWSLETTER_METADATA_QUERY_ID,
} from "../internal/newsletterMetadata.js";
import {
	getNewsletterServerIdFromMessage,
	normalizeBridgeMessageId,
} from "../newsletterBridge.js";
import state from "../state.js";
import utils from "../utils.js";

const newsletterAckWaitMsForSentMessage = (sentMessage) =>
	getNewsletterServerIdFromMessage(sentMessage)
		? NEWSLETTER_ACK_WAIT_WITH_SERVER_ID_MS
		: NEWSLETTER_ACK_WAIT_WITHOUT_SERVER_ID_MS;
const isNewsletterJid = (jid = "") =>
	typeof jid === "string" && jid.endsWith("@newsletter");
const NEWSLETTER_CREATE_QUERY_ID =
	baileys.QueryIds?.CREATE || "8823471724422422";
const NEWSLETTER_CREATE_DATA_PATH =
	baileys.XWAPaths?.xwa2_newsletter_create || "xwa2_newsletter_create";
const WMEX_SERVER_JID = baileys.S_WHATSAPP_NET || "s.whatsapp.net";

const parseNewsletterTextValue = (value) => {
	if (typeof value === "string") {
		return value;
	}
	if (value && typeof value === "object" && typeof value.text === "string") {
		return value.text;
	}
	return undefined;
};

const toFiniteInteger = (value) => {
	const parsed = Number.parseInt(value, 10);
	return Number.isFinite(parsed) ? parsed : undefined;
};

const normalizeNewsletterCreateResult = (
	rawResult,
	{ fallbackName = "", fallbackDescription = "" } = {},
) => {
	const result =
		rawResult && typeof rawResult === "object"
			? rawResult.result && typeof rawResult.result === "object"
				? rawResult.result
				: rawResult
			: {};
	const thread =
		result.thread_metadata && typeof result.thread_metadata === "object"
			? result.thread_metadata
			: {};
	const viewer =
		result.viewer_metadata && typeof result.viewer_metadata === "object"
			? result.viewer_metadata
			: {};
	const name =
		parseNewsletterTextValue(thread.name) ||
		parseNewsletterTextValue(result.name) ||
		fallbackName;
	const description =
		parseNewsletterTextValue(thread.description) ??
		parseNewsletterTextValue(result.description) ??
		(fallbackDescription || undefined);
	const pictureRaw =
		thread.picture && typeof thread.picture === "object"
			? thread.picture
			: null;
	const picture = pictureRaw
		? {
				...(typeof pictureRaw.id === "string" ? { id: pictureRaw.id } : {}),
				...(typeof pictureRaw.direct_path === "string"
					? { directPath: pictureRaw.direct_path }
					: {}),
			}
		: undefined;

	return {
		...result,
		...(name ? { name } : {}),
		...(typeof description === "string" ? { description } : {}),
		...(typeof thread.creation_time !== "undefined"
			? { creation_time: toFiniteInteger(thread.creation_time) }
			: {}),
		...(typeof thread.subscribers_count !== "undefined"
			? { subscribers: toFiniteInteger(thread.subscribers_count) }
			: {}),
		...(typeof thread.invite === "string" ? { invite: thread.invite } : {}),
		...(typeof thread.verification === "string"
			? { verification: thread.verification }
			: {}),
		...(picture && Object.keys(picture).length ? { picture } : {}),
		...(typeof viewer.mute === "string" ? { mute_state: viewer.mute } : {}),
		...(Object.keys(thread).length
			? { thread_metadata: thread, threadMetadata: thread }
			: {}),
		...(Object.keys(viewer).length
			? { viewer_metadata: viewer, viewerMetadata: viewer }
			: {}),
	};
};

const executeWMexQueryCompat = async (
	waClient,
	variables,
	queryId,
	dataPath,
) => {
	if (
		typeof waClient?.query !== "function" ||
		typeof waClient?.generateMessageTag !== "function"
	) {
		throw new Error("Raw w:mex query is unavailable on this WhatsApp client.");
	}
	const resultNode = await waClient.query({
		tag: "iq",
		attrs: {
			id: waClient.generateMessageTag(),
			type: "get",
			to: WMEX_SERVER_JID,
			xmlns: "w:mex",
		},
		content: [
			{
				tag: "query",
				attrs: { query_id: queryId },
				content: Buffer.from(JSON.stringify({ variables }), "utf-8"),
			},
		],
	});
	const child =
		typeof baileys.getBinaryNodeChild === "function"
			? baileys.getBinaryNodeChild(resultNode, "result")
			: Array.isArray(resultNode?.content)
				? resultNode.content.find((entry) => entry?.tag === "result")
				: null;
	const rawPayload = child?.content;
	if (typeof rawPayload === "undefined") {
		throw new Error("Failed to run newsletter query: missing result payload.");
	}
	const payloadBuffer = Buffer.isBuffer(rawPayload)
		? rawPayload
		: rawPayload instanceof Uint8Array
			? Buffer.from(rawPayload)
			: Buffer.from(String(rawPayload), "utf-8");
	let payload;
	try {
		payload =
			child?.attrs?.format === "argo" &&
			queryId === NEWSLETTER_METADATA_QUERY_ID
				? decodeNewsletterMetadata(payloadBuffer)
				: JSON.parse(payloadBuffer.toString());
	} catch (err) {
		throw new Error("Failed to parse newsletter query payload.", {
			cause: err,
		});
	}

	const errors = Array.isArray(payload?.errors) ? payload.errors : [];
	if (errors.length > 0) {
		const errorMessages = errors
			.map((entry) => entry?.message || "Unknown error")
			.join(", ");
		throw new Error(
			`GraphQL server error: ${errorMessages || "Unknown error"}`,
		);
	}

	const response = dataPath ? payload?.data?.[dataPath] : payload?.data;
	if (typeof response === "undefined") {
		throw new Error(
			"Failed to run newsletter query: unexpected response structure.",
		);
	}
	return response;
};

const createNewsletterCompat = async (createNewsletter, name, description) => {
	const hasRawQuerySupport =
		typeof state.waClient?.query === "function" &&
		typeof state.waClient?.generateMessageTag === "function";
	if (!hasRawQuerySupport) {
		return createNewsletter(name, description);
	}
	const rawResponse = await executeWMexQueryCompat(
		state.waClient,
		{
			input: {
				name,
				description: description || null,
			},
		},
		NEWSLETTER_CREATE_QUERY_ID,
		NEWSLETTER_CREATE_DATA_PATH,
	);
	return normalizeNewsletterCreateResult(rawResponse, {
		fallbackName: name,
		fallbackDescription: description,
	});
};

const formatJsonForReply = (value) => {
	try {
		return JSON.stringify(value, null, 2);
	} catch {
		return String(value);
	}
};

const formatNewsletterJidForReply = (jid) =>
	utils.whatsapp.formatJidForDisplay(jid) || jid;

const parseNewsletterInvite = (value) => {
	const trimmed = typeof value === "string" ? value.trim() : "";
	if (!trimmed) return null;

	const tryParseUrl = (raw) => {
		try {
			return new URL(raw);
		} catch {
			return null;
		}
	};

	const parsed = tryParseUrl(trimmed);
	if (parsed) {
		const rawPath = parsed.pathname || "";
		const parts = rawPath.split("/").filter(Boolean);
		const channelIdx = parts.findIndex(
			(part) => part.toLowerCase() === "channel",
		);
		const codeFromPath = channelIdx >= 0 ? parts[channelIdx + 1] || "" : "";
		const code = (parsed.searchParams.get("code") || codeFromPath || "").trim();
		return {
			code: code || null,
			link: trimmed,
			raw: trimmed,
		};
	}

	return {
		code: trimmed,
		link: `https://whatsapp.com/channel/${encodeURIComponent(trimmed)}`,
		raw: trimmed,
	};
};

const extractNewsletterInviteFromMetadata = (metadata = {}) => {
	const candidates = [
		metadata?.invite,
		metadata?.inviteLink,
		metadata?.invite_link,
		metadata?.threadMetadata?.invite,
		metadata?.threadMetadata?.inviteLink,
		metadata?.threadMetadata?.invite_link,
		metadata?.thread_metadata?.invite,
		metadata?.thread_metadata?.inviteLink,
		metadata?.thread_metadata?.invite_link,
	];
	for (const candidate of candidates) {
		const parsed = parseNewsletterInvite(candidate);
		if (parsed) return parsed;
	}
	return null;
};

const extractNewsletterJid = (result) => {
	const candidates = [
		result?.jid,
		result?.id,
		result?.newsletterJid,
		result?.newsletter_jid,
		result?.newsletterId,
		result?.newsletter?.jid,
		result?.newsletter?.id,
		result?.newsletterMetadata?.id,
		result?.newsletter_metadata?.id,
		result?.threadMetadata?.id,
		result?.thread_metadata?.id,
	];
	for (const candidate of candidates) {
		const normalized = utils.whatsapp.formatJid(candidate);
		if (isNewsletterJid(normalized)) {
			return normalized;
		}
	}
	return null;
};

const resolveNewsletterJidFromCommand = async (
	ctx,
	{ optionName = "jid" } = {},
) => {
	const rawOption = ctx.getStringOption(optionName);
	let jid = null;
	if (rawOption) {
		jid = utils.whatsapp.formatJid(
			utils.whatsapp.toJid(rawOption) || rawOption,
		);
	} else {
		jid = utils.whatsapp.formatJid(
			utils.discord.channelIdToJid(ctx.channel?.id),
		);
	}

	if (!jid) {
		await ctx.reply(
			"This command must run in a channel linked to a newsletter, or include `jid:<...@newsletter>`.",
		);
		return null;
	}
	if (!isNewsletterJid(jid)) {
		await ctx.reply(
			`\`${formatNewsletterJidForReply(jid)}\` is not a WhatsApp newsletter JID.`,
		);
		return null;
	}
	return jid;
};

const resolveNewsletterJidFromInviteOption = async (
	ctx,
	{ optionName = "invite" } = {},
) => {
	const rawOption = ctx.getStringOption(optionName);
	if (!rawOption) {
		return null;
	}

	const invite = parseNewsletterInvite(rawOption);
	const inviteCode = invite?.code?.trim();
	if (!inviteCode) {
		await ctx.reply("Could not parse a newsletter invite code from `invite`.");
		return null;
	}

	const fetchMetadata = await requireNewsletterMethod(
		ctx,
		"newsletterMetadata",
	);
	if (!fetchMetadata) {
		return null;
	}

	let metadata;
	try {
		metadata = await fetchMetadata("invite", inviteCode);
	} catch (err) {
		state.logger?.error(
			{ err, inviteCode },
			"Failed to resolve newsletter invite metadata",
		);
		await ctx.reply(
			"Failed to resolve newsletter metadata from the provided invite.",
		);
		return null;
	}

	const jid = extractNewsletterJid(metadata || {});
	if (!jid) {
		await ctx.replyPartitioned(
			`Could not resolve a newsletter JID from invite \`${invite?.link || inviteCode}\`.\n\`\`\`json\n${formatJsonForReply(metadata)}\n\`\`\``,
		);
		return null;
	}
	return jid;
};

const resolveNewsletterJidForDebug = (ctx, { optionName = "jid" } = {}) => {
	const rawOption = ctx.getStringOption(optionName);
	if (rawOption) {
		const normalized = utils.whatsapp.formatJid(
			utils.whatsapp.toJid(rawOption) || rawOption,
		);
		return isNewsletterJid(normalized) ? normalized : null;
	}
	const channelLinkedJid = utils.whatsapp.formatJid(
		utils.discord.channelIdToJid(ctx.channel?.id),
	);
	return isNewsletterJid(channelLinkedJid) ? channelLinkedJid : null;
};

const collectMappedWhatsAppIdsForDiscordMessage = (discordMessageId) => {
	const normalizedDiscordMessageId = normalizeBridgeMessageId(discordMessageId);
	if (!normalizedDiscordMessageId) {
		return [];
	}
	const mapped = [];
	const direct = normalizeBridgeMessageId(
		state.lastMessages?.[normalizedDiscordMessageId],
	);
	if (direct && direct !== normalizedDiscordMessageId) {
		mapped.push(direct);
	}
	for (const [waIdRaw, dcIdRaw] of Object.entries(state.lastMessages || {})) {
		if (normalizeBridgeMessageId(dcIdRaw) !== normalizedDiscordMessageId)
			continue;
		const waId = normalizeBridgeMessageId(waIdRaw);
		if (!waId || waId === normalizedDiscordMessageId) continue;
		mapped.push(waId);
	}
	return [...new Set(mapped)];
};

const resolveUserJidOption = async (
	ctx,
	{ optionName = "user", description = "user" } = {},
) => {
	const rawOption = ctx.getStringOption(optionName)?.trim();
	if (!rawOption) {
		await ctx.reply(
			`Please provide ${description} via \`${optionName}:<...>\`.`,
		);
		return null;
	}

	const jid = utils.whatsapp.formatJid(
		utils.whatsapp.toJid(rawOption) || rawOption,
	);
	if (!jid) {
		await ctx.reply(`Could not resolve \`${rawOption}\` to a WhatsApp JID.`);
		return null;
	}

	return jid;
};

const fetchTypedNewsletterMetadata = async (client, type, key) => {
	const metadata = await executeWMexQueryCompat(
		client,
		{
			fetch_creation_time: true,
			fetch_full_image: true,
			fetch_viewer_metadata: true,
			input: { type: type.toUpperCase(), key },
		},
		NEWSLETTER_METADATA_QUERY_ID,
		"xwa2_newsletter",
	);
	if (
		!isNewsletterJid(metadata?.id) ||
		(type === "jid" && metadata.id !== key)
	) {
		throw new Error("WhatsApp returned no matching newsletter metadata.");
	}
	return metadata;
};

const subscriberCount = (result) => {
	const value = result?.subscribers ?? result?.count ?? result;
	if (
		typeof value !== "number" &&
		!(typeof value === "string" && /^\d+$/.test(value))
	)
		return null;
	const count = Number(value);
	return Number.isSafeInteger(count) && count >= 0 ? count : null;
};

const requireNewsletterMethod = async (ctx, methodName) => {
	const method = state.waClient?.[methodName];
	if (typeof method !== "function") {
		await ctx.reply(
			`This WA2DC/Baileys build does not expose \`${methodName}()\` for newsletters.`,
		);
		return null;
	}
	const client = state.waClient;
	if (methodName === "newsletterMetadata") {
		return async (type, key) => {
			try {
				return await method.call(client, type, key);
			} catch (err) {
				if (!(err instanceof SyntaxError)) throw err;
				return fetchTypedNewsletterMetadata(client, type, key);
			}
		};
	}
	return method.bind(client);
};

export {
	collectMappedWhatsAppIdsForDiscordMessage,
	createNewsletterCompat,
	extractNewsletterInviteFromMetadata,
	extractNewsletterJid,
	fetchTypedNewsletterMetadata,
	formatJsonForReply,
	formatNewsletterJidForReply,
	isNewsletterJid,
	newsletterAckWaitMsForSentMessage,
	parseNewsletterTextValue,
	requireNewsletterMethod,
	resolveNewsletterJidForDebug,
	resolveNewsletterJidFromCommand,
	resolveNewsletterJidFromInviteOption,
	resolveUserJidOption,
	subscriberCount,
};
