import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import cache from "../src/groupMetadataCache.js";
import { createGroupRefreshScheduler } from "../src/groupMetadataRefresh.js";
import state from "../src/state.js";
import { registerContacts } from "../src/whatsapp/contacts.js";
import { createGroupRefresh } from "../src/whatsapp/groups.js";

const a = "111@g.us";
const b = "222@g.us";
const roster = (id) => ({
	id,
	subject: "Group",
	participants: [{ id: "123@lid" }],
});

function fixture(t, overrides = {}) {
	t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
	const previous = { waClient: state.waClient, contacts: state.contacts };
	const events = {};
	const singles = [];
	const batches = [];
	state.contacts = {};
	const client = {
		contacts: state.contacts,
		ws: { isOpen: true },
		async groupMetadata(id) {
			singles.push(id);
			return roster(id);
		},
		async groupMetadataBatch(ids) {
			batches.push(ids);
			return { groups: Object.fromEntries(ids.map((id) => [id, roster(id)])) };
		},
		...overrides,
	};
	state.waClient = client;
	const scheduler = createGroupRefreshScheduler({
		refreshFn: createGroupRefresh(client),
	});
	registerContacts({
		client,
		onEvent(name, fn) {
			assert.ok(!events[name]);
			events[name] = fn;
		},
		groupRefreshScheduler: scheduler,
	});
	t.after(() => {
		scheduler.clearAll();
		cache.clear();
		Object.assign(state, previous);
	});
	const advance = async (ms) => {
		t.mock.timers.tick(ms);
		await setImmediate();
	};
	return { events, scheduler, singles, batches, advance, client };
}

test("dirty groups, renames and membership changes invalidate immediately and batch once", async (t) => {
	const { events, advance, batches, client, singles } = fixture(t);
	assert.equal(events["contacts.set"], undefined);
	assert.equal(events["chats.set"], undefined);
	cache.set(a, roster(a));
	cache.set(b, roster(b));
	events["groups.update"]([{ id: a, subject: "New name" }]);
	assert.equal(state.contacts[a], "New name");
	assert.equal(cache.get(a), undefined);
	events["group-participants.update"]({ id: b });
	assert.equal(cache.get(b), undefined);
	events["groups.dirty"]([a, b, a, "123@lid"]);
	await advance(750);
	assert.deepEqual(batches, [[a, b]]);
	assert.deepEqual(cache.get(b), roster(b));
	await client.groupMetadata(b);
	assert.deepEqual(singles, [b]);
});

test("incomplete responses retry only affected groups, paced after the rate limit", async (t) => {
	const c = "333@g.us",
		d = "444@g.us",
		e = "555@g.us",
		f = "666@g.us";
	const { events, advance, singles } = fixture(t, {
		async groupMetadataBatch() {
			return {
				groups: { [a]: roster(a), [b]: { ...roster(b), size: 2 } },
				truncated: [{ jid: c, size: 20 }],
				missing: [d],
				errors: [
					{ jid: e, status: "403" },
					{ jid: f, status: "429" },
				],
			};
		},
	});
	events["groups.dirty"]([a, b, c, d, e, f]);
	await advance(750);
	assert.ok(cache.get(a));
	assert.equal(cache.get(b), undefined);
	await advance(59_999);
	assert.deepEqual(singles, []);
	await advance(1);
	for (let i = 0; i < 4; i++) await advance(750);
	assert.deepEqual(singles, [b, c, d, f]);
	assert.ok(cache.get(b));
	assert.equal(cache.get(e), undefined);
});

test("a rename during a batch supersedes that reply and queues a fresh read after cooldown", async (t) => {
	const pending = Promise.withResolvers();
	const { events, advance, singles } = fixture(t, {
		groupMetadataBatch: () => pending.promise,
	});
	events["groups.dirty"]([a, b]);
	await advance(750);
	events["groups.update"]([{ id: a, subject: "Renamed" }]);
	pending.resolve({ groups: { [a]: roster(a), [b]: roster(b) } });
	await advance(0);
	assert.equal(state.contacts[a], "Renamed");
	assert.equal(cache.get(a), undefined);
	assert.ok(cache.get(b));
	await advance(29_999);
	assert.deepEqual(singles, []);
	await advance(1);
	assert.deepEqual(singles, [a]);
});

test("disposal drops scheduled work and ignores a pending single reply", async (t) => {
	const pending = Promise.withResolvers();
	const { events, scheduler, advance } = fixture(t, {
		groupMetadata: () => pending.promise,
	});
	events["groups.dirty"]([a]);
	await advance(750);
	events["groups.dirty"]([b]);
	scheduler.clearAll();
	pending.resolve(roster(a));
	await advance(31_000);
	assert.equal(cache.get(a), undefined);
	assert.equal(scheduler._size(), 0);
});

test("disconnected or replaced sockets cannot refresh or cache a late permission read", async (t) => {
	const { events, client, advance, batches } = fixture(t);
	client.ws.isOpen = false;
	events["groups.dirty"]([a, b]);
	await advance(750);
	assert.deepEqual(batches, []);
	client.ws.isOpen = true;
	const request = client.groupMetadata(a);
	state.waClient = {};
	await request;
	assert.equal(cache.get(a), undefined);
});

test("a distribution mismatch invalidates only this group and supersedes an in-flight read without scheduling a fetch", async (t) => {
	const pending = Promise.withResolvers();
	let reads = 0;
	const { client, events, advance, batches } = fixture(t, {
		groupMetadata: async () => (++reads === 1 ? pending.promise : roster(a)),
	});
	const mismatch = (id) =>
		events["messages.distribution-mismatch"]({
			key: { id: "sent", remoteJid: id, fromMe: true },
		});
	cache.set(a, roster(a));
	cache.set(b, roster(b));
	events["groups.dirty"]([a]);
	await advance(750);
	cache.set(a, roster(a));
	mismatch(a);
	mismatch(a);
	pending.resolve(roster(a));
	await advance(0);
	await advance(61000);
	assert.equal(cache.get(a), undefined);
	assert.ok(cache.get(b));
	assert.equal(reads, 1);
	assert.deepEqual(batches, []);
	await client.groupMetadata(a);
	assert.ok(cache.get(a));
	state.waClient = {};
	mismatch(a);
	assert.ok(cache.get(a));
});
