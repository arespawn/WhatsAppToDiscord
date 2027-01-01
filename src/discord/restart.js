import fs from "node:fs";
import { resolveRestartFlagPath } from "../runnerLogic.js";
import { RUNTIME_CLEANUP_TIMEOUT_MS, settleWithin } from "../shutdown.js";
import state from "../state.js";
import storage from "../storage.js";
import utils from "../utils.js";

let restartInProgress = false;
const requestSafeRestart = async (
	ctx,
	{
		message = "Restarting...",
		exitCode = 0,
		reason = "manual",
		targetVersion = null,
	} = {},
) => {
	if (restartInProgress) {
		await ctx.reply("Restart already in progress.");
		return;
	}
	restartInProgress = true;
	state.shutdownRequested = true;

	try {
		await storage.save();
	} catch (err) {
		restartInProgress = false;
		state.shutdownRequested = false;
		state.logger?.error({ err }, "Failed to save state before restart");
		await ctx.reply("Failed to save state; restart aborted. Check logs.");
		return;
	}

	const flagPath = resolveRestartFlagPath(
		process.env.WA2DC_RESTART_FLAG_PATH,
		process.cwd(),
	);
	let flagWritten = true;
	let resolvedExitCode = exitCode;
	const restartPayload = JSON.stringify({
		reason,
		requestedAt: Date.now(),
		...(targetVersion ? { targetVersion } : {}),
	});
	try {
		await fs.promises.writeFile(flagPath, restartPayload, "utf8");
	} catch (err) {
		flagWritten = false;
		resolvedExitCode = resolvedExitCode === 0 ? 1 : resolvedExitCode;
		state.logger?.error(
			{ err, flagPath },
			"Failed to write restart flag; falling back to crash restart",
		);
	}

	const suffix = flagWritten
		? ""
		: " (restart flag write failed; falling back to crash restart)";
	try {
		await ctx.reply(`${message}${suffix}`);
	} catch (err) {
		state.logger?.warn?.(
			{ err },
			"Failed to send restart confirmation message",
		);
	}

	try {
		utils.stopDownloadServer();
	} catch (err) {
		void err;
	}
	try {
		await settleWithin(
			() => state.waClient?.end?.(new Error("Restart requested")),
			RUNTIME_CLEANUP_TIMEOUT_MS,
		);
	} catch (err) {
		void err;
	}
	try {
		state.waClient?.ws?.close?.();
	} catch (err) {
		void err;
	}
	const flush = await settleWithin(
		() => storage.closeAuth(),
		RUNTIME_CLEANUP_TIMEOUT_MS,
	);
	if (flush.status !== "fulfilled") {
		state.logger?.error("Could not flush WhatsApp storage before restarting.");
	}
	try {
		state.dcClient?.destroy?.();
	} catch (err) {
		void err;
	}

	setTimeout(() => process.exit(resolvedExitCode), 250);
};

export { requestSafeRestart };
