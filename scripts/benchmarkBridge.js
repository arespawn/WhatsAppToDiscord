// Run from any checkout. An optional path selects the comparison revision.

import { EventEmitter } from "node:events";
import path from "node:path";
import { pathToFileURL } from "node:url";

const src = (file) =>
	import(pathToFileURL(path.resolve(process.argv[2] || ".", "src", file)));
const { default: state } = await src("state.js");
const { default: utils } = await src("utils.js");
const { registerForwarding } = await src("discord/forwarding.js");
const { createMessageContext } = await src("discord/messageContext.js");
const { createRecentMessageMap } = await src("internal/recentMessageMap.js");
const { resolveDiscordTextMentionsForWhatsApp } = await src(
	"whatsapp/textMentions.js",
);
const results = {
	node: process.version,
	platform: process.platform,
	arch: process.arch,
};
const median = (values) => +values.sort((a, b) => a - b)[2].toFixed(3);
async function measure(name, iterations, work) {
	const time = [],
		cpu = [];
	for (let sample = 0; sample < 6; sample++) {
		const t = performance.now(),
			start = process.cpuUsage();
		for (let i = 0; i < iterations; i++) await work();
		const elapsed = process.cpuUsage(start);
		if (sample) {
			time.push(performance.now() - t);
			cpu.push((elapsed.user + elapsed.system) / 1000);
		}
	}
	results[name] = {
		iterations,
		medianMs: median(time),
		medianCpuMs: median(cpu),
	};
}
state.dcClient = new EventEmitter();
state.dcClient.user = { id: "bot" };
state.waClient = { ev: new EventEmitter() };
state.contacts = Object.fromEntries(
	Array.from({ length: 5000 }, (_, i) => [
		`${1000000 + i}@s.whatsapp.net`,
		`Person ${i}`,
	]),
);
const jid = "1@g.us";
state.chats = { [jid]: { channelId: "1" } };
await measure("plainText5000Contacts", 100, () =>
	resolveDiscordTextMentionsForWhatsApp({
		message: {},
		text: "Plain text message",
		jid,
	}),
);
state.settings.Whitelist = Object.keys(state.contacts).slice(0, 1000);
await measure("whitelist1000", 500, () =>
	utils.whatsapp.inWhitelist({ chatId: jid }),
);
state.lastMessages = createRecentMessageMap(10000);
for (let i = 0; i < 5000; i++) state.lastMessages[`wa${i}`] = `dc${i}`;
registerForwarding(state.dcClient, createMessageContext());
const react = state.dcClient.listeners("messageReactionAdd")[0];
await measure("reaction5000Pairs", 100, () =>
	react({ message: { id: "dc1", channel: { id: "1" } } }, { id: "person" }),
);
results.peakRssKiB = process.resourceUsage().maxRSS;
console.log(JSON.stringify(results, null, 2));
