import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import runCommand from "./helpers/runCommand.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");

test("Smoke boots successfully via watchdog runner (WA2DC_SMOKE_TEST)", async () => {
	const tempDir = await fs.mkdtemp(
		path.join(os.tmpdir(), "wa2dc-runner-smoke-"),
	);
	try {
		const result = await runCommand(
			process.execPath,
			[path.join(ROOT, "src", "runner.js")],
			{
				cwd: tempDir,
				env: {
					...process.env,
					WA2DC_SMOKE_TEST: "1",
				},
				timeoutMs: 120_000,
			},
		);

		assert.equal(result.code, 0, result.stderr);
		const combined = `${result.stdout}\n${result.stderr}`;
		assert.ok(
			combined.includes("Smoke test completed successfully."),
			combined,
		);
		await fs.stat(path.join(tempDir, "storage", "baileys.sqlite"));
	} finally {
		await fs.rm(tempDir, { recursive: true, force: true });
	}
});

test("watchdog startup loads .env before configuring its loggers", async () => {
	const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "wa2dc-runner-env-"));
	try {
		await fs.writeFile(path.join(tempDir, ".env"), "WA2DC_LOG_LEVEL=silent\n", {
			mode: 0o600,
		});
		const env = { ...process.env, WA2DC_SMOKE_TEST: "1" };
		delete env.WA2DC_LOG_LEVEL;
		const result = await runCommand(
			process.execPath,
			[path.join(ROOT, "src", "runner.js")],
			{
				cwd: tempDir,
				env,
				timeoutMs: 120_000,
			},
		);

		assert.equal(result.code, 0, result.stderr);
		const combined = `${result.stdout}\n${result.stderr}`;
		assert.ok(
			!combined.includes("Smoke test completed successfully."),
			combined,
		);
		await fs.stat(path.join(tempDir, "storage", "baileys.sqlite"));
	} finally {
		await fs.rm(tempDir, { recursive: true, force: true });
	}
});

test("an older watchdog cannot start a worker or change storage", async (t) => {
	const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "wa2dc-worker-"));
	t.after(() => fs.rm(cwd, { recursive: true, force: true }));
	const env = { ...process.env, WA2DC_WORKER: "1", WA2DC_SMOKE_TEST: "1" };
	delete env.WA2DC_SUPERVISOR_STORAGE;
	const result = await runCommand(
		process.execPath,
		[path.join(ROOT, "src", "runner.js")],
		{ cwd, env },
	);
	assert.equal(result.code, 0);
	assert.match(result.stderr, /full restart/);
	await assert.rejects(fs.stat(path.join(cwd, "storage")), { code: "ENOENT" });
});
