import {
	getNewsletterAckError,
	isLikelyNewsletterServerId,
	isNewsletterJid,
	normalizeBridgeMessageId,
	noteNewsletterAckError,
} from "../newsletterBridge.js";
import state from "../state.js";
import utils from "../utils.js";
import { mapPendingNewsletterServerId } from "./newsletterMapping.js";
import { allowsWhatsAppToDiscord, normalizeSendJid } from "./routing.js";
import { toBufferIfPresent, toIntegerOrNull } from "./values.js";

const getNodeChildren = (node = {}) =>
	Array.isArray(node?.content) ? node.content : [];

const getNodeChildrenByTag = (node = {}, tag) =>
	getNodeChildren(node).filter((entry) => entry?.tag === tag);

const parseNewsletterLiveUpdateEntries = (node = {}) => {
	const results = [];
	for (const liveUpdatesNode of getNodeChildrenByTag(node, "live_updates")) {
		for (const messagesNode of getNodeChildrenByTag(
			liveUpdatesNode,
			"messages",
		)) {
			const timestamp = toIntegerOrNull(messagesNode?.attrs?.t);
			for (const messageNode of getNodeChildrenByTag(messagesNode, "message")) {
				const serverId = normalizeBridgeMessageId(
					messageNode?.attrs?.server_id ||
						messageNode?.attrs?.message_id ||
						messageNode?.attrs?.id,
				);
				if (!isLikelyNewsletterServerId(serverId)) continue;
				const reactionsNode = getNodeChildrenByTag(messageNode, "reactions")[0];
				const hasReactionsNode = Boolean(reactionsNode);
				const reactions = getNodeChildrenByTag(reactionsNode, "reaction")
					.map((reactionNode) => ({
						code:
							typeof reactionNode?.attrs?.code === "string"
								? reactionNode.attrs.code.trim()
								: "",
						count: toIntegerOrNull(reactionNode?.attrs?.count),
					}))
					.filter((entry) => entry.code);
				results.push({
					serverId,
					timestamp,
					reactions,
					hasReactionsNode,
				});
			}
		}
	}
	return results;
};

const emitNewsletterReactionsFromLiveUpdate = ({
	jid,
	update = {},
	echoes,
} = {}) => {
	const normalizedJid = normalizeSendJid(jid);
	if (!isNewsletterJid(normalizedJid)) {
		return 0;
	}
	const serverId = normalizeBridgeMessageId(update?.serverId);
	if (!isLikelyNewsletterServerId(serverId)) {
		return 0;
	}
	if (!allowsWhatsAppToDiscord()) {
		return 0;
	}
	if (!utils.whatsapp.inWhitelist({ key: { remoteJid: normalizedJid } })) {
		return 0;
	}
	const reactions = Array.isArray(update?.reactions) ? update.reactions : [];
	let emittedCount = 0;

	for (const reaction of reactions) {
		const reactionCode =
			typeof reaction?.code === "string" ? reaction.code.trim() : "";
		if (!reactionCode) continue;
		const reactionCount = toIntegerOrNull(reaction?.count);
		const removed = reactionCount != null && reactionCount <= 0;
		if (
			echoes.consume(
				normalizedJid,
				serverId,
				removed ? "" : reactionCode,
				"live",
			)
		)
			continue;
		state.dcClient.emit("whatsappReaction", {
			id: serverId,
			jid: normalizedJid,
			text: removed ? "" : reactionCode,
			author: `newsletter:${serverId}:${reactionCode}`,
		});
		emittedCount += 1;
	}

	if (
		!reactions.length &&
		update?.hasReactionsNode &&
		!echoes.consume(normalizedJid, serverId, "", "live")
	) {
		// When live_updates includes <reactions/> with no child reactions,
		// treat it as a clear signal for tracked newsletter reactions.
		state.dcClient.emit("whatsappReaction", {
			id: serverId,
			jid: normalizedJid,
			text: "",
			author: `newsletter:${serverId}`,
		});
		emittedCount += 1;
	}

	return emittedCount;
};

const parseMexNewsletterServerIdCandidates = (node = {}) => {
	const fromJid = normalizeSendJid(node?.attrs?.from || "");
	const candidates = [];
	const seen = new Set();

	const pushCandidate = ({ jid, serverId }) => {
		const normalizedJid = normalizeSendJid(jid || "");
		const normalizedServerId = normalizeBridgeMessageId(serverId);
		if (
			!isNewsletterJid(normalizedJid) ||
			!isLikelyNewsletterServerId(normalizedServerId)
		) {
			return;
		}
		const key = `${normalizedJid}|${normalizedServerId}`;
		if (seen.has(key)) {
			return;
		}
		seen.add(key);
		candidates.push({ jid: normalizedJid, serverId: normalizedServerId });
	};

	const visit = (value, fallbackJid = fromJid, depth = 0) => {
		if (depth > 8 || value == null) {
			return;
		}
		if (Array.isArray(value)) {
			value.forEach((entry) => {
				visit(entry, fallbackJid, depth + 1);
			});
			return;
		}
		if (typeof value !== "object") {
			return;
		}
		const nextFallbackJid = normalizeSendJid(
			value?.newsletter_id ||
				value?.newsletterId ||
				(isNewsletterJid(value?.id) ? value.id : fallbackJid),
		);
		pushCandidate({
			jid: nextFallbackJid || fallbackJid,
			serverId:
				value?.message_server_id ||
				value?.messageServerId ||
				value?.server_id ||
				value?.serverId ||
				value?.message_id ||
				value?.messageId,
		});
		Object.values(value).forEach((entry) => {
			visit(entry, nextFallbackJid || fallbackJid, depth + 1);
		});
	};

	const updateNodes = getNodeChildrenByTag(node, "update");
	updateNodes.forEach((updateNode) => {
		const payload = toBufferIfPresent(updateNode?.content);
		if (!payload?.length) {
			return;
		}
		try {
			const parsed = JSON.parse(payload.toString("utf8"));
			visit(parsed, fromJid, 0);
		} catch {
			return;
		}
	});
	return candidates;
};

function registerNewsletterEvents({ onSocket, echoes }) {
	onSocket("CB:notification,type:newsletter", (node = {}) => {
		const jid = normalizeSendJid(node?.attrs?.from || "");
		if (!isNewsletterJid(jid)) {
			return;
		}
		const liveUpdates = parseNewsletterLiveUpdateEntries(node);
		if (!liveUpdates.length) {
			return;
		}
		let mappedCount = 0;
		let mirroredReactionEvents = 0;
		for (const update of liveUpdates) {
			// A reaction summary can be for any older post in the channel.
			const mapped =
				!update.hasReactionsNode &&
				mapPendingNewsletterServerId({
					jid,
					serverId: update.serverId,
					source: "ws.newsletter.live_updates",
					updateTimestamp: update.timestamp,
				});
			if (mapped) {
				mappedCount += 1;
			}
			mirroredReactionEvents += emitNewsletterReactionsFromLiveUpdate({
				echoes,
				jid,
				update,
			});
		}
		state.logger?.debug?.(
			{
				jid,
				updates: liveUpdates.length,
				mappedCount,
				mirroredReactionEvents,
			},
			"Processed newsletter live_updates notification",
		);
	});

	onSocket("CB:notification,type:mex", (node = {}) => {
		const candidates = parseMexNewsletterServerIdCandidates(node);
		if (!candidates.length) {
			return;
		}
		let mappedCount = 0;
		for (const candidate of candidates) {
			const mapped = mapPendingNewsletterServerId({
				jid: candidate.jid,
				serverId: candidate.serverId,
				source: "ws.newsletter.mex",
			});
			if (mapped) {
				mappedCount += 1;
			}
		}
		state.logger?.debug?.(
			{
				from: normalizeSendJid(node?.attrs?.from || ""),
				candidates: candidates.length,
				mappedCount,
			},
			"Processed newsletter mex notification",
		);
	});

	onSocket("CB:ack,class:message", (node = {}) => {
		const attrs = node?.attrs || {};
		const errorCode = normalizeBridgeMessageId(attrs?.error);
		if (!errorCode) {
			return;
		}
		const messageId = normalizeBridgeMessageId(attrs?.id);
		if (!messageId) {
			return;
		}
		const fromJid = normalizeSendJid(attrs?.from || attrs?.to || "");
		if (!isNewsletterJid(fromJid)) {
			return;
		}
		if (getNewsletterAckError(messageId) === errorCode) {
			return;
		}
		noteNewsletterAckError({
			messageId,
			jid: fromJid,
			errorCode,
		});
		state.logger?.warn?.(
			{
				jid: fromJid,
				id: messageId,
				error: errorCode,
			},
			"Newsletter send failed with ack error",
		);
	});
}

export { registerNewsletterEvents };
