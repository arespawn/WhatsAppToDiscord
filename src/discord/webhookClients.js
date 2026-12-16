import {
	createDiscordRestOptions,
	createDiscordWebhookClient,
} from "../clientFactories.js";
import state from "../state.js";

// Only standalone clients own REST sweep timers. Guild webhooks borrow the bot.
const standalone = new WeakSet();
export function storedWebhookClient({ id, token }) {
	const webhook = createDiscordWebhookClient(
		{ id, token },
		{ rest: createDiscordRestOptions() },
	);
	standalone.add(webhook);
	return webhook;
}

export function releaseWebhookRun(run) {
	if (!run) return;
	void Promise.resolve(run)
		.then((webhook) => {
			if (standalone.delete(webhook)) webhook.destroy?.();
		})
		.catch(() => {
			/* Failed channel creation has no client to release. */
		});
}

export function discardWebhook(jid) {
	const run = state.goccRuns[jid];
	delete state.goccRuns[jid];
	releaseWebhookRun(run);
}
