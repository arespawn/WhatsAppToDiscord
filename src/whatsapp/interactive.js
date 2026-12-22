import {
	getInteractiveResponse,
	normalizeMessageContent,
	proto,
} from "baileys";

export const interactiveMessageTypes = [
	"locationMessage",
	"liveLocationMessage",
	"requestLocationMessage",
	"buttonsMessage",
	"templateMessage",
	"listMessage",
	"interactiveMessage",
	"buttonsResponseMessage",
	"templateButtonReplyMessage",
	"listResponseMessage",
	"interactiveResponseMessage",
];

function text(value) {
	return typeof value === "string"
		? value.trim().replace(/@(?=everyone|here|[!&]?\d+>)/gi, "@\u200b")
		: "";
}

function parseParams(value) {
	if (typeof value !== "string" || value.length > 65536) return null;
	try {
		return JSON.parse(value);
	} catch {
		return null;
	}
}

export function webLink(value) {
	if (
		typeof value !== "string" ||
		/[\s<>\\]/.test(value) ||
		!/^https?:\/\//i.test(value) ||
		!URL.canParse(value)
	)
		return null;
	const parsed = new URL(value);
	return parsed.username || parsed.password ? null : value;
}

export function formatLocation(location, live = false) {
	const { degreesLatitude: lat, degreesLongitude: lon } = location ?? {};
	const valid =
		Number.isFinite(lat) &&
		Math.abs(lat) <= 90 &&
		Number.isFinite(lon) &&
		Math.abs(lon) <= 180;
	const lines = [
		live || location?.isLive
			? "Live location shared. Only the initial pin is shown."
			: "Shared location",
		text(location?.name),
		text(location?.address),
		text(location?.caption),
	];
	if (valid) lines.push(`<https://maps.google.com/?q=${lat},${lon}>`);
	else lines.push("No pin available.");
	return lines.filter(Boolean).join("\n");
}

function rowsOf(sections, native) {
	if (!Array.isArray(sections) || sections.length > 25) return [];
	const rows = [];
	for (const section of sections) {
		if (!Array.isArray(section?.rows) || rows.length + section.rows.length > 25)
			return [];
		for (const row of section.rows)
			rows.push({
				id: native ? row?.id : row?.rowId,
				label: row?.title,
				description: row?.description ?? undefined,
			});
	}
	return rows;
}

// Only emit typed replies to a complete, unambiguous set of ordinary choices.
// Never copy a sender's raw native-flow parameters into an outgoing action.
function choices(message) {
	const { buttonsMessage, templateMessage, interactiveMessage, listMessage } =
		message;
	if (
		listMessage?.listType === "SINGLE_SELECT" ||
		listMessage?.listType === proto.Message.ListMessage.ListType.SINGLE_SELECT
	) {
		return { kind: "list", items: rowsOf(listMessage.sections, false) };
	}
	if (buttonsMessage) {
		const buttons = buttonsMessage.buttons;
		if (
			Array.isArray(buttons) &&
			buttons.length <= 10 &&
			buttons.every(
				(b) =>
					(b?.type === "RESPONSE" ||
						b?.type === proto.Message.ButtonsMessage.Button.Type.RESPONSE) &&
					!b.nativeFlowInfo,
			)
		) {
			return {
				kind: "plain",
				items: buttons.map((b) => ({
					id: b.buttonId,
					label: b.buttonText?.displayText,
				})),
			};
		}
	}
	if (templateMessage) {
		const template =
			templateMessage.hydratedTemplate ??
			templateMessage.hydratedFourRowTemplate;
		const buttons = template?.hydratedButtons;
		if (
			Array.isArray(buttons) &&
			buttons.length <= 10 &&
			buttons.every((b) => b?.quickReplyButton && !b.urlButton && !b.callButton)
		) {
			return {
				kind: "template",
				items: buttons.map((b) => ({
					id: b.quickReplyButton.id,
					label: b.quickReplyButton.displayText,
					index: b.index,
				})),
			};
		}
	}
	const flow = interactiveMessage?.nativeFlowMessage;
	const buttons = flow?.buttons;
	if (
		!Array.isArray(buttons) ||
		flow.messageVersion > 1 ||
		interactiveMessage?.carouselMessage
	)
		return null;
	if (buttons.length === 1 && buttons[0]?.name === "single_select") {
		return {
			kind: "single_select",
			items: rowsOf(parseParams(buttons[0].buttonParamsJson)?.sections, true),
		};
	}
	if (buttons.length <= 10 && buttons.every((b) => b?.name === "quick_reply")) {
		return {
			kind: "template",
			items: buttons.map((b) => {
				const params = parseParams(b.buttonParamsJson);
				return { id: params?.id, label: params?.display_text };
			}),
		};
	}
	return null;
}

export function replyOptions(raw) {
	const message = normalizeMessageContent(raw);
	if (
		!message ||
		Object.keys(message).filter(
			(key) => key !== "messageContextInfo" && message[key] != null,
		).length !== 1
	)
		return [];
	const { kind, items = [] } = choices(message) ?? {};
	const ids = new Set();
	const labels = new Set();
	const options = [];
	for (const { id, label, index, description } of items) {
		if (
			typeof id !== "string" ||
			!id.trim() ||
			id.length > 256 ||
			ids.has(id) ||
			typeof label !== "string" ||
			!label.trim() ||
			label.length > 100 ||
			/\p{Cc}/u.test(label)
		)
			return [];
		const normalized = label.normalize("NFKC").trim().toLowerCase();
		if (labels.has(normalized)) return [];
		labels.add(normalized);
		ids.add(id);
		let content;
		if (kind === "list")
			content = {
				listReply: {
					title: label,
					description,
					listType: proto.Message.ListResponseMessage.ListType.SINGLE_SELECT,
					singleSelectReply: { selectedRowId: id },
				},
			};
		else if (kind === "single_select")
			content = {
				nativeFlowResponse: { name: kind, body: label, params: { id } },
			};
		else
			content = {
				type: kind,
				buttonReply: { displayText: label, id, index: index ?? options.length },
			};
		options.push({ label, content });
	}
	return options;
}

function offerDetails(flow) {
	const lines = [];
	const offer = parseParams(flow?.messageParamsJson)?.limited_time_offer;
	if (offer) {
		lines.push(text(offer.text), text(offer.copy_code), webLink(offer.url));
		const expiration = offer.expiration_time;
		if (
			Number.isSafeInteger(expiration) &&
			expiration > 0 &&
			expiration <= 8640000000000000
		)
			lines.push(`Expires ${new Date(expiration).toISOString()}`);
	}
	if (Array.isArray(flow?.buttons)) {
		for (const button of flow.buttons.slice(0, 10)) {
			if (button?.name !== "cta_copy" && button?.name !== "cta_url") continue;
			const params = parseParams(button.buttonParamsJson);
			lines.push(
				button.name === "cta_copy"
					? text(params?.copy_code)
					: webLink(params?.url),
			);
		}
	}
	return [...new Set(lines.filter(Boolean))];
}

export function formatInteractiveMessage(type, msg) {
	if (!interactiveMessageTypes.includes(type)) return null;
	if (type === "requestLocationMessage")
		return "Requested a location. Sharing is optional.";
	if (type === "locationMessage" || type === "liveLocationMessage")
		return formatLocation(msg, type === "liveLocationMessage");
	const message = { [type]: msg };
	const selection = getInteractiveResponse(message);
	if (selection) {
		const label = text(selection.title) || text(selection.text);
		if (
			selection.type === "native_flow" &&
			!["single_select", "quick_reply"].includes(selection.name)
		)
			return label || "Interactive response. Check WhatsApp for details.";
		const choice =
			label ||
			text(selection.params?.title) ||
			text(selection.params?.display_text);
		return choice
			? `Selected: ${choice}`
			: "Selection received. Check WhatsApp for details.";
	}
	const template = msg?.hydratedTemplate ?? msg?.hydratedFourRowTemplate;
	const lines = [
		msg?.header?.title,
		msg?.title,
		template?.hydratedTitleText,
		msg?.body?.text,
		msg?.contentText,
		msg?.description,
		template?.hydratedContentText,
		msg?.footer?.text,
		msg?.footerText,
		template?.hydratedFooterText,
	]
		.map(text)
		.filter(Boolean);
	const location =
		msg?.header?.locationMessage ??
		template?.locationMessage ??
		msg?.locationMessage;
	if (location) lines.push(formatLocation(location));
	const details = offerDetails(msg?.nativeFlowMessage);
	const shown = new Set(lines.join("\n").split("\n"));
	lines.push(...details.filter((detail) => !shown.has(detail)));
	const options = replyOptions(message);
	if (options.length)
		lines.push(
			...options.map(({ label }, index) => `${index + 1}. ${text(label)}`),
		);
	else if (!details.length)
		lines.push("Interactive message. Open WhatsApp for details.");
	return lines.join("\n");
}
