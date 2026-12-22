import assert from "node:assert/strict";
import test from "node:test";
import { generateWAMessageContent, proto } from "baileys";
import * as interactive from "../src/whatsapp/interactive.js";

async function wire(content) {
	const generated = await generateWAMessageContent(content, {});
	return proto.Message.decode(proto.Message.encode(generated).finish());
}

test("a shared pin preserves exact zero and fractional coordinates, while missing live coordinates stay missing", async () => {
	const { locationMessage } = await wire({
		location: {
			degreesLatitude: 0,
			degreesLongitude: -12.123456789,
			name: "Gate",
		},
	});
	assert.ok(interactive.interactiveMessageTypes.includes("locationMessage"));
	assert.match(
		interactive.formatInteractiveMessage("locationMessage", locationMessage),
		/Gate[\s\S]*0,-12\.123456789/,
	);
	assert.match(interactive.formatLocation({}, true), /live/i);
	assert.doesNotMatch(interactive.formatLocation({}, true), /https|0,0/i);
	assert.doesNotMatch(
		interactive.formatLocation({ degreesLatitude: 91, degreesLongitude: 90 }),
		/https/,
	);
	assert.equal(interactive.formatInteractiveMessage("conversation", "x"), null);
});

test("location requests and live shares show the initial pin without implying continued tracking", async () => {
	const { requestLocationMessage } = await wire({ requestLocation: true });
	assert.match(
		interactive.formatInteractiveMessage(
			"requestLocationMessage",
			requestLocationMessage,
		),
		/request.*location/i,
	);
	const text = interactive.formatInteractiveMessage("liveLocationMessage", {
		degreesLatitude: 45.123,
		degreesLongitude: 0,
	});
	assert.match(text, /initial/i);
	assert.match(text, /45.123,0/);
});

test("offer and copy codes and links remain readable without turning mentions into pings", async () => {
	const { interactiveMessage } = await wire({
		interactive: {
			body: "Hello @everyone <@123>",
			nativeFlow: {
				buttons: [{ type: "cta_copy", code: "WIN", text: "Copy" }],
				limitedTimeOffer: {
					text: "Today",
					url: "https://example.org/coupon",
					expirationTime: Date.UTC(2032, 3, 1),
				},
			},
		},
	});
	const text = interactive.formatInteractiveMessage(
		"interactiveMessage",
		interactiveMessage,
	);
	assert.match(text, /WIN/);
	assert.match(text, /https:\/\/example\.org\/coupon/);
	assert.match(text, /2032-04-01/);
	assert.doesNotMatch(text, /@everyone|<@123>/);
	assert.deepEqual(interactive.replyOptions({ interactiveMessage }), []);
});

for (const [kind, content, expected] of [
	[
		"buttons",
		{
			replyButtons: {
				body: "Time?",
				buttons: [
					{ id: "A", text: "Dawn" },
					{ id: "B", text: "Noon" },
				],
			},
		},
		"templateButtonReplyMessage",
	],
	[
		"template",
		{
			template: {
				body: "Time?",
				buttons: [{ type: "quick_reply", id: "B", text: "Noon" }],
			},
		},
		"templateButtonReplyMessage",
	],
	[
		"list",
		{
			list: {
				body: "Time?",
				buttonText: "Pick",
				sections: [{ rows: [{ id: "B", title: "Noon" }] }],
			},
		},
		"listResponseMessage",
	],
	[
		"single select",
		{
			interactive: {
				body: "Time?",
				nativeFlow: {
					buttons: [
						{
							type: "single_select",
							title: "Pick",
							sections: [{ rows: [{ id: "B", title: "Noon" }] }],
						},
					],
				},
			},
		},
		"interactiveResponseMessage",
	],
]) {
	test(
		kind +
			" offers only original choices, and selections round-trip in their own wire format",
		async () => {
			const original = await wire(content);
			const type = Object.keys(original).find(
				(key) => key !== "messageContextInfo",
			);
			assert.match(
				interactive.formatInteractiveMessage(type, original[type]),
				/Time\?[\s\S]*Noon/,
			);
			const choice = interactive.replyOptions(original).at(-1);
			assert.deepEqual(
				interactive.replyOptions(JSON.parse(JSON.stringify(original))).at(-1),
				choice,
			);
			assert.equal(choice.label, "Noon");
			const response = await wire(choice.content);
			assert.ok(response[expected]);
			assert.match(
				interactive.formatInteractiveMessage(expected, response[expected]),
				/Selected.*Noon/,
			);
			if (kind === "buttons") assert.equal(response[expected].selectedIndex, 1);
			if (kind === "list")
				assert.equal(response[expected].singleSelectReply.selectedRowId, "B");
			if (kind === "single select")
				assert.deepEqual(
					JSON.parse(response[expected].nativeFlowResponseMessage.paramsJson),
					{ id: "B" },
				);
			else if (kind !== "list")
				assert.equal(response[expected].selectedId, "B");
		},
	);
}

test("legacy reply buttons require response type and cannot carry native actions", async () => {
	const original = {
		buttonsMessage: {
			contentText: "Hi",
			buttons: [
				{ type: 1, buttonId: "B", buttonText: { displayText: "Noon" } },
			],
		},
	};
	const decoded = proto.Message.decode(proto.Message.encode(original).finish());
	const response = await wire(
		interactive.replyOptions(JSON.parse(JSON.stringify(decoded)))[0].content,
	);
	assert.equal(response.buttonsResponseMessage.selectedButtonId, "B");
	assert.match(
		interactive.formatInteractiveMessage(
			"buttonsResponseMessage",
			response.buttonsResponseMessage,
		),
		/Noon/,
	);
	original.buttonsMessage.buttons[0].nativeFlowInfo = {
		name: "payment_request",
	};
	assert.deepEqual(interactive.replyOptions(original), []);
});

test("malformed, duplicate, payment, URL and unknown actions are text-only; raw parameters stay private", async () => {
	const quick = {
		name: "quick_reply",
		buttonParamsJson: JSON.stringify({ id: "a", display_text: "OK" }),
	};
	for (const buttons of [
		[quick, quick],
		[{ ...quick, buttonParamsJson: "{" }],
		[
			quick,
			{ name: "payment_request", buttonParamsJson: '{"secret":"private"}' },
		],
		[{ name: "cta_url", buttonParamsJson: '{"url":"javascript:private"}' }],
		[{ name: "unknown", buttonParamsJson: '{"foo":"private"}' }],
	]) {
		const interactiveMessage = {
			body: { text: "Question" },
			nativeFlowMessage: { buttons },
		};
		assert.deepEqual(interactive.replyOptions({ interactiveMessage }), []);
		const text = interactive.formatInteractiveMessage(
			"interactiveMessage",
			interactiveMessage,
		);
		assert.match(text, /Question/);
		assert.doesNotMatch(text, /private/);
	}
});

test("selection captions may be in the native response, but unrelated fields are never exposed", async () => {
	const { interactiveResponseMessage } = await wire({
		nativeFlowResponse: {
			name: "single_select",
			params: { title: "Afternoon", id: "private" },
		},
	});
	const rendered = interactive.formatInteractiveMessage(
		"interactiveResponseMessage",
		interactiveResponseMessage,
	);
	assert.match(rendered, /Selected.*Afternoon/);
	assert.doesNotMatch(rendered, /private/);
});

test("ambiguous messages do not offer interactive replies", async () => {
	const original = await wire({
		replyButtons: { body: "Hi", buttons: [{ id: "A", text: "Choose" }] },
	});
	assert.deepEqual(
		interactive.replyOptions({ ...original, conversation: "Other message" }),
		[],
	);
});

test("offer fallback lines already present in the body appear only once", async () => {
	const { interactiveMessage } = await wire({
		interactive: {
			body: "Hi\nWIN",
			nativeFlow: {
				buttons: [],
				limitedTimeOffer: { text: "Hi", copyCode: "WIN" },
			},
		},
	});
	const text = interactive.formatInteractiveMessage(
		"interactiveMessage",
		interactiveMessage,
	);
	assert.equal(text.match(/WIN/g).length, 1);
});
