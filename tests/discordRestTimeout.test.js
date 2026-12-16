import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import test from "node:test";

import {
	closeDiscordRestAgent,
	createDiscordRestOptions,
	createDiscordWebhookClient,
	getDiscordRestAgent,
	resetClientFactoryOverrides,
	setClientFactoryOverrides,
} from "../src/clientFactories.js";
import { DISCORD_REST_REQUEST_TIMEOUT_MS } from "../src/contracts.js";
import state from "../src/state.js";
import utils from "../src/utils.js";

const restoreObject = (target, snapshot) => {
	Object.keys(target).forEach((key) => {
		delete target[key];
	});
	Object.assign(target, snapshot);
};

test("the main Discord client receives the 60-second REST timeout", async () => {
	let capturedOptions;
	class FakeDiscordClient extends EventEmitter {}

	try {
		setClientFactoryOverrides({
			createDiscordClient(options) {
				capturedOptions = options;
				return new FakeDiscordClient();
			},
		});

		await import("../src/discordHandler.js?test=discord-rest-timeout");

		assert.equal(
			capturedOptions?.rest?.timeout,
			DISCORD_REST_REQUEST_TIMEOUT_MS,
		);
		assert.equal(capturedOptions?.rest?.agent, getDiscordRestAgent());
		assert.equal(capturedOptions?.rest?.makeRequest, undefined);
		assert.equal(DISCORD_REST_REQUEST_TIMEOUT_MS, 60_000);
	} finally {
		resetClientFactoryOverrides();
	}
});

test("stored standalone webhook clients receive the 60-second REST timeout", async () => {
	const originalChats = { ...state.chats };
	const originalRuns = { ...state.goccRuns };
	let capturedData;
	let capturedOptions;

	try {
		restoreObject(state.chats, {
			"123@s.whatsapp.net": {
				id: "webhook-id",
				token: "private-token",
				type: 1,
				channelId: "channel-id",
			},
		});
		restoreObject(state.goccRuns, {});
		setClientFactoryOverrides({
			createDiscordWebhookClient(data, options) {
				capturedData = data;
				capturedOptions = options;
				return {
					id: data.id,
					token: data.token,
					type: 1,
				};
			},
		});

		const webhook =
			await utils.discord.getOrCreateChannel("123@s.whatsapp.net");

		assert.equal(webhook.id, "webhook-id");
		assert.deepEqual(capturedData, {
			id: "webhook-id",
			token: "private-token",
		});
		assert.equal(
			capturedOptions?.rest?.timeout,
			DISCORD_REST_REQUEST_TIMEOUT_MS,
		);
		assert.equal(capturedOptions?.rest?.agent, getDiscordRestAgent());
		assert.equal(capturedOptions?.rest?.makeRequest, undefined);
	} finally {
		restoreObject(state.chats, originalChats);
		restoreObject(state.goccRuns, originalRuns);
		resetClientFactoryOverrides();
	}
});

test("the compatible agent sends multipart and JSON requests after newer Undici loads", async (t) => {
	const observations = [];
	const server = http.createServer((request, response) => {
		const chunks = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("aborted", () => {});
		request.on("error", () => {});
		request.on("end", () => {
			observations.push({
				body: Buffer.concat(chunks),
				contentType: request.headers["content-type"],
				url: request.url,
			});
			response.writeHead(200, { "content-type": "application/json" });
			response.end("{}");
		});
	});

	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	t.after(async () => {
		await closeDiscordRestAgent();
		await new Promise((resolve) => {
			server.closeAllConnections();
			server.close(resolve);
		});
	});

	const address = server.address();
	assert.equal(typeof address, "object");
	const webhook = createDiscordWebhookClient(
		{ id: "123456789012345678", token: "test-token" },
		{
			rest: {
				...createDiscordRestOptions(),
				api: `http://127.0.0.1:${address.port}`,
				retries: 0,
				timeout: 2_000,
				version: "10",
			},
		},
	);
	await webhook.send({
		content: "multipart regression probe",
		files: Array.from({ length: 10 }, (_, index) => ({
			attachment: Buffer.alloc(130_000 + index, index),
			name: "imageMessage.jpeg",
		})),
	});
	await webhook.client.rest.post(
		"/channels/123456789012345678/messages/234567890123456789/crosspost",
		{ auth: false, body: { probe: true } },
	);

	assert.equal(observations.length, 2);
	const [result, jsonResult] = observations;
	assert.match(result.contentType, /^multipart\/form-data; boundary=/u);
	assert.match(result.url, /^\/v10\/webhooks\//u);
	assert.equal(result.body.length > 1_300_000, true);
	assert.equal(
		[...result.body.toString("latin1").matchAll(/name="files\[\d+\]"/gu)]
			.length,
		10,
	);
	assert.equal(jsonResult.contentType, "application/json");
	assert.match(jsonResult.url, /\/crosspost$/u);
	assert.equal(jsonResult.body.toString("utf8"), '{"probe":true}');
});

test("discarded webhook clients stop both REST timers without closing the agent or guild webhooks", async (t) => {
	const { discardWebhook, releaseWebhookRun } = await import(
		"../src/discord/webhookClients.js"
	);
	const prev = { chats: state.chats, goccRuns: state.goccRuns };
	t.after(() => Object.assign(state, prev));
	const jid = "100@s.whatsapp.net";
	state.chats = {
		[jid]: { id: "123456789012345678", token: "test", channelId: "1" },
	};
	state.goccRuns = {};
	const hook = await utils.discord.getOrCreateChannel(jid);
	const agent = getDiscordRestAgent();
	const hashes = t.mock.method(hook.rest, "clearHashSweeper");
	const handlers = t.mock.method(hook.rest, "clearHandlerSweeper");
	const old = state.goccRuns[jid];
	discardWebhook(jid);
	releaseWebhookRun(old);
	const guild = { destroy: t.mock.fn() };
	releaseWebhookRun(Promise.resolve(guild));
	const current = await utils.discord.getOrCreateChannel(jid);
	assert.notEqual(current, hook);
	assert.equal(hashes.mock.callCount(), 1);
	assert.equal(handlers.mock.callCount(), 1);
	assert.equal(guild.destroy.mock.callCount(), 0);
	assert.equal(current.rest.agent, agent);
	assert.equal(agent.closed, false);
	discardWebhook(jid);
});

test("a PN with its own chat never inherits the old LID client", async (t) => {
	const prev = { chats: state.chats, goccRuns: state.goccRuns };
	t.after(() => Object.assign(state, prev));
	const lid = "777@lid",
		pn = "123456@s.whatsapp.net";
	state.chats = {
		[lid]: { id: "123456789012345678", token: "test", channelId: "1" },
		[pn]: { channelId: "2" },
	};
	state.goccRuns = {};
	const hook = await utils.discord.getOrCreateChannel(lid);
	const destroy = t.mock.method(hook, "destroy");
	utils.whatsapp.migrateLegacyJid(lid, pn);
	await Promise.resolve();
	assert.equal(destroy.mock.callCount(), 1);
	assert.deepEqual(state.goccRuns, {});
	assert.equal(state.chats[pn].channelId, "2");
});
