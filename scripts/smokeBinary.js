import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import * as tar from "tar";
import { runtimeCacheRoot } from "../src/runtimeCache.js";
import { buildRuntimeArchive } from "./buildRuntimeArchive.js";

const execute = promisify(execFile);

// The executable and each worker's writable state live outside the checkout.
// Only the disposable cache is shared between workers.
export async function smokeBinary(executable) {
	const temp = await fs.mkdtemp(path.join(os.tmpdir(), "wa2dc-binary-check-"));
	try {
		const standalone = path.join(temp, path.basename(executable));
		await fs.copyFile(executable, standalone);
		const env = {
			...process.env,
			WA2DC_SMOKE_TEST: "1",
			WA2DC_SMOKE_WAIT_FOR_SIGNAL: "0",
			WA2DC_CACHE_DIR: path.join(temp, "cache"),
			WA2DC_MAX_RESTARTS: "1",
			WA2DC_LOG_LEVEL: "info",
		};
		const root = runtimeCacheRoot(env);
		async function boot(name) {
			const cwd = path.join(temp, name);
			await fs.mkdir(cwd);
			const started = performance.now();
			const { stdout, stderr } = await execute(standalone, [], {
				cwd,
				env,
				timeout: 240000,
				windowsHide: true,
			});
			const output = stdout + stderr;
			assert.match(output, /Packaged runtime and voice engine verified/u);
			assert.match(output, /Packaged relay offer verified offline/u);
			assert.match(output, /Packaged thumbnail and animated sticker verified/u);
			assert.match(output, /Baileys SQLite verified offline/u);
			assert.match(output, /Smoke test completed successfully/u);
			assert.doesNotMatch(output, /Bot exited unexpectedly/u);
			console.log(name, Math.round(performance.now() - started), "ms");
		}
		const starts = await Promise.allSettled([
			boot("first"),
			boot("concurrent"),
		]);
		for (const start of starts)
			if (start.status === "rejected") throw start.reason;
		const directories = (
			await fs.readdir(root, { withFileTypes: true })
		).filter((entry) => entry.isDirectory());
		assert.equal(directories.length, 1);
		const directory = path.join(root, directories[0].name);
		const probe = path.join(directory, "node_modules", "sharp", "package.json");
		const original = await fs.readFile(probe);
		const before = await fs.stat(probe);
		if (process.platform !== "win32") {
			assert.equal(before.mode & 0o777, 0o600);
			assert.equal((await fs.stat(directory)).mode & 0o777, 0o700);
		}
		const runtime = path.join(temp, "runtime");
		await assert.rejects(fs.lstat(runtime), { code: "ENOENT" });
		await boot("warm");
		assert.equal((await fs.stat(probe)).ino, before.ino);
		// A legacy updater has installed the tiny marker, with a paired rollback backup.
		const file = path.join(temp, "marker.tar.gz");
		await buildRuntimeArchive(file);
		await tar.extract({ file, cwd: temp });
		const backup = path.join(temp, "runtime.oldVersion");
		await fs.mkdir(backup);
		await fs.writeFile(path.join(backup, "keep"), "legacy");
		await fs.writeFile(probe, Buffer.alloc(original.length));
		await boot("repair");
		assert.deepEqual(await fs.readFile(probe), original);
		await assert.rejects(fs.lstat(runtime), { code: "ENOENT" });
		assert.equal(
			await fs.readFile(path.join(backup, "keep"), "utf8"),
			"legacy",
		);
	} finally {
		await fs.rm(temp, { recursive: true, force: true, maxRetries: 3 });
	}
}
