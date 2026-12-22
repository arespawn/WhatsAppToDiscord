import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import test from "node:test";
import { ApplicationCommandOptionType as Type } from "discord.js";
import { calls } from "../src/calls/bridge.js";
import {
	commandHandlers,
	slashCommands,
} from "../src/discord/commands/registry.js";
import { registerInteractions } from "../src/discord/interactions.js";
import state from "../src/state.js";
import utils from "../src/utils.js";
import { slashPath } from "./helpers/slashPath.js";

function fixture() {
	const client = new EventEmitter();
	client.user = { id: "app" };
	const warnings = [];
	const register = registerInteractions(client, () => ({
		send: async (text) => {
			warnings.push(text.content ?? text);
		},
	}));
	async function invoke(path, query) {
		const interaction = slashPath(path);
		interaction.options.getString = () => query;
		let reply;
		await client.listeners("interactionCreate")[0]({
			...interaction,
			isButton: () => false,
			isChatInputCommand: () => true,
			channelId: "test",
			channel: { id: "test" },
			deferReply: async () => {},
			editReply: async (payload) => {
				reply = payload.content;
			},
		});
		return reply;
	}
	return { register, warnings, invoke };
}

test("all documented migrations dispatch exactly the original action, including nested groups", async (t) => {
	const { invoke } = fixture();
	const guide = fs.readFileSync(
		new URL("../docs/commands.md", import.meta.url),
		"utf8",
	);
	const table = [
		...guide.matchAll(/^\| `\/([a-z0-9]+)` \| `\/([a-z0-9 -]+)` \|$/gmu),
	];
	assert.equal(new Set(table.map((row) => row[1])).size, 99);
	const executed = [];
	for (const [name, handler] of Object.entries(commandHandlers)) {
		t.mock.method(handler, "execute", async () => {
			executed.push(name);
		});
	}
	t.mock.method(calls, "refresh", async () => {});
	for (const [, name, path] of table) {
		await invoke(path);
		assert.deepEqual(executed.splice(0), [name], path);
	}
});
test("no fallback to stale shortcuts or an action with a missing group", async () => {
	const { invoke } = fixture();
	for (const path of [
		"update",
		"poll",
		"calls",
		"voicemail",
		"permissions",
		"bot",
		"contacts set",
		"chat unknown start",
		"update unknown",
	]) {
		assert.match(await invoke(path), /unknown|out of date/i, path);
	}
});
test("help searches a former command name with slash and mixed case", async () => {
	const { invoke } = fixture();
	assert.match(
		await invoke("bot help", " /ThreadTargets "),
		/\/chat threads targets/,
	);
	assert.match(await invoke("bot help"), /https:\/\/arespawn.github.io/);
});
test("Discord command schema contains only groups and valid, unique sibling names", () => {
	function check(options, level) {
		assert.ok(options.length <= 25);
		assert.equal(new Set(options.map(({ name }) => name)).size, options.length);
		for (const option of options) {
			assert.match(option.name, /^[a-z0-9_-]{1,32}$/u);
			assert.ok(
				option.description.length > 0 && option.description.length <= 100,
				option.name,
			);
			if (level === 0) assert.ok(option.options.length > 0);
			if (level === 1)
				assert.ok(
					[Type.SubcommandGroup, Type.Subcommand].includes(option.type),
				);
			if (option.type === Type.SubcommandGroup)
				assert.ok(
					option.options.every((child) => child.type === Type.Subcommand),
				);
			if (option.options) check(option.options, level + 1);
		}
	}
	check(slashCommands, 0);
	assert.equal(slashCommands.length, 19);
	assert.ok(slashCommands.some(({ name }) => name === "bot"));
});

test("registration preserves application rules and refuses to discard individual overrides or default restrictions", async (t) => {
	const { register, warnings } = fixture();
	const writes = [];
	const current = new Map([["old", { name: "update", id: "old" }]]);
	const rules = new Map([
		["app", [{ id: "role", type: 1, permission: false }]],
	]);
	const commands = {
		fetch: async () => current,
		permissions: { fetch: async () => rules },
		set: async (data) => {
			writes.push(data);
		},
	};
	t.mock.method(utils.discord, "getGuild", async () => ({ commands }));
	rules.set("old", [{ id: "user", type: 2, permission: false }]);
	await register();
	assert.equal(writes.length, 0);
	assert.match(warnings.join(" "), /\/update/);
	rules.delete("old");
	current.get("old").defaultMemberPermissions = { bitfield: 0n };
	await register();
	assert.equal(writes.length, 0);
	current.get("old").defaultMemberPermissions = null;
	await register();
	assert.deepEqual(writes, [slashCommands]);
	assert.equal(rules.size, 1);
	commands.permissions.fetch = async () => {
		throw new Error("offline");
	};
	await register();
	assert.equal(writes.length, 1);
});

test("updater buttons keep their stable action when the old shortcut becomes a group", async (t) => {
	const client = new EventEmitter();
	registerInteractions(client, () => null);
	const actions = [];
	for (const [customId, name] of [
		[utils.discord.updateButtonIds.APPLY, "update"],
		[utils.discord.updateButtonIds.SKIP, "skipupdate"],
		[utils.discord.rollbackButtonId, "rollback"],
	]) {
		t.mock.method(commandHandlers[name], "execute", async () => {
			actions.push(name);
		});
		await client.listeners("interactionCreate")[0]({
			customId,
			isButton: () => true,
			deferReply: async () => {},
		});
		assert.deepEqual(actions.splice(0), [name]);
	}
});

test("registration skips unchanged restricted groups, including when adding another group", async (t) => {
	const { register, warnings } = fixture();
	const current = new Map(
		slashCommands.map((command) => [
			command.name,
			{
				name: command.name,
				id: command.name,
				equals: (next) => next === command,
			},
		]),
	);
	const writes = [];
	const commands = {
		fetch: async () => current,
		permissions: {
			fetch: async () =>
				new Map([["bot", [{ type: 1, id: "everyone", permission: false }]]]),
		},
		set: async (payload) => {
			writes.push(payload);
		},
	};
	t.mock.method(utils.discord, "getGuild", async () => ({ commands }));
	await register();
	assert.equal(writes.length, 0);
	current.delete("chat");
	await register();
	assert.deepEqual(writes, [slashCommands]);
	assert.equal(warnings.length, 0);
});

test("failed callbacks omit Discord request bodies and provide a private failure reply", async (t) => {
	const client = new EventEmitter();
	registerInteractions(client, () => null);
	const logs = [];
	const original = state.logger;
	state.logger = { error: (entry) => logs.push(entry) };
	t.after(() => {
		state.logger = original;
	});
	const interaction = slashPath("bot ping");
	let reply;
	await client.listeners("interactionCreate")[0]({
		...interaction,
		isButton: () => false,
		isChatInputCommand: () => true,
		channelId: state.settings.ControlChannelID,
		deferReply: async () => {
			throw Object.assign(new Error("network"), {
				requestBody: { json: { content: "private-data" } },
			});
		},
		reply: async (payload) => {
			reply = payload;
		},
	});
	assert.equal(logs.length, 1);
	assert.doesNotMatch(JSON.stringify(logs), /private-data/u);
	assert.equal(reply.ephemeral, true);
});

test("registration recognizes Discord's omitted empty subcommand options", async (t) => {
	const { ApplicationCommand, ApplicationCommandManager } = await import(
		"discord.js"
	);
	const { register, warnings } = fixture();
	const current = new Map(
		slashCommands.map((command) => {
			const data = JSON.parse(
				JSON.stringify(
					ApplicationCommandManager.transformCommand(command),
					(k, v) => (k === "options" && !v?.length ? undefined : v),
				),
			);
			return [
				command.name,
				new ApplicationCommand(
					{},
					{ ...data, id: command.name, type: 1, guild_id: "1" },
				),
			];
		}),
	);
	const writes = [];
	const commands = {
		fetch: async () => current,
		permissions: { fetch: async () => new Map() },
		set: async () => writes.push(true),
	};
	t.mock.method(utils.discord, "getGuild", async () => ({ commands }));
	await register();
	assert.deepEqual(writes, []);
	assert.deepEqual(warnings, []);
});
