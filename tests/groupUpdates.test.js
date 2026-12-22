import assert from "node:assert/strict";
import test from "node:test";
import { createDefaultSettings } from "../src/contracts.js";
import state from "../src/state.js";
import { registerContacts } from "../src/whatsapp/contacts.js";

function fixture() {
	const events = {};
	const notices = [];
	state.settings = createDefaultSettings();
	state.contacts = {};
	const client = {
		contacts: state.contacts,
		signalRepository: {
			lidMapping: { getPNForLID: async () => "456@s.whatsapp.net" },
		},
	};
	state.waClient = client;
	state.dcClient = { emit: (type, msg) => notices.push([type, msg.content]) };
	registerContacts({
		client,
		onEvent: (name, cb) => {
			events[name] = cb;
		},
		groupRefreshScheduler: { schedule() {} },
	});
	return { events, notices };
}
test("explicit removal clears cached aliases without destroying a link or later rename", async () => {
	const { events } = fixture();
	const id = "123@lid",
		pn = "456@s.whatsapp.net";
	state.contacts[id] = state.contacts[pn] = "Jane";
	state.chats = { [pn]: { channelId: "12" } };
	await events["contacts.update"]([{ id, name: undefined }]);
	assert.equal(state.contacts[id], "Jane");
	await events["contacts.update"]([{ id, name: undefined, notify: undefined }]);
	assert.equal(state.contacts[id], undefined);
	assert.equal(state.contacts[pn], undefined);
	assert.equal(state.chats[pn].channelId, "12");
	state.contacts[id] = "New";
	const removal = events["contacts.update"]([
		{ id, name: undefined, notify: undefined },
	]);
	await events["contacts.update"]([{ id, name: "Renamed" }]);
	await removal;
	assert.equal(state.contacts[id], "Renamed");
});
test("group alerts mirror transitions once and independently honor direction, link and whitelist", async () => {
	const { events, notices } = fixture();
	const id = "123@g.us";
	state.chats = { [id]: { channelId: "12" } };
	const update = (suspended) => events["groups.update"]([{ id, suspended }]);
	await update(true);
	await update(true);
	await update(false);
	assert.deepEqual(
		notices.map((x) => x[0]),
		["whatsappMessage", "whatsappMessage"],
	);
	assert.match(notices[0][1], /suspended/i);
	assert.match(notices[1][1], /restored/i);
	state.settings.Whitelist = ["999@g.us"];
	await update(true);
	state.settings.Whitelist = [];
	state.settings.oneWay = "to-whatsapp";
	await update(false);
	state.settings.oneWay = "bidirectional";
	state.settings.GroupSuspensionAlerts = false;
	await update(true);
	state.chats = {};
	state.settings.GroupSuspensionAlerts = true;
	await update(false);
	assert.equal(notices.length, 2);
});

test("buffered contact upserts clear both confirmed aliases even if old names differed", async () => {
	const { events } = fixture();
	const id = "123@lid",
		pn = "456@s.whatsapp.net";
	state.contacts[id] = "Jane";
	state.contacts[pn] = "Jane Work";
	await events["contacts.upsert"]([{ id, name: undefined, notify: undefined }]);
	assert.equal(state.contacts[id], undefined);
	assert.equal(state.contacts[pn], undefined);
});
