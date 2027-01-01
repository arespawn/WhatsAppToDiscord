import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { prepareReleaseAssets } from "../scripts/prepareReleaseAssets.js";
import {
	AUTH_STORE_MARKER,
	revertPackagedArtifactsToBackupSync,
} from "../src/runnerLogic.js";
import state from "../src/state.js";
import {
	RELEASE_TARGETS,
	validateUpdateManifest,
} from "../src/updateManifest.js";
import { updater } from "../src/updater.js";

test("signed embedded updates fetch one binary and both rollback paths ignore unrelated legacy folders", async (t) => {
	t.mock.method(os, "platform", () => "linux");
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "wa2dc-update-"));
	const keep = state.settings.KeepOldBinary;
	t.after(async () => {
		state.settings.KeepOldBinary = keep;
		await fs.rm(root, { recursive: true, force: true });
	});
	state.settings.KeepOldBinary = true;
	const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", {
		modulusLength: 2048,
	});
	const directory = path.join(root, "release");
	await fs.mkdir(directory);
	for (const { executableName } of Object.values(RELEASE_TARGETS)) {
		await fs.writeFile(path.join(directory, executableName), "new");
		await fs.writeFile(
			path.join(directory, `${executableName}.runtime.tar.gz`),
			"compatibility",
		);
	}
	const version = "v99.1.0";
	const manifest = await prepareReleaseAssets({
		directory,
		version,
		channel: "stable",
		commit: "a".repeat(40),
		privateKey,
	});
	const target = {
		version,
		channel: "stable",
		platform: "linux",
		arch: process.arch,
	};
	const selected = validateUpdateManifest(manifest, target);
	assert.throws(
		() =>
			validateUpdateManifest({ ...manifest, runtimeMode: "unknown" }, target),
		/runtime mode/,
	);
	const legacy = { ...manifest };
	delete legacy.runtimeMode;
	assert.equal(validateUpdateManifest(legacy, target).runtimeMode, undefined);
	const exe = path.join(root, "bridge");
	await fs.writeFile(exe, "old");
	for (const name of ["runtime", "runtime.oldVersion"]) {
		await fs.mkdir(path.join(root, name));
		await fs.writeFile(path.join(root, name, "keep"), name);
	}
	const requested = [];
	const client = Object.assign(Object.create(updater), {
		publicKey,
		isNode: false,
		getCurrentExecutablePath: () => exe,
		fetchReleaseAsset: async (name) => ({
			result: await fs.readFile(path.join(directory, name)),
		}),
		downloadReleaseAsset: async (name, out) => {
			requested.push(name);
			await fs.copyFile(path.join(directory, name), out);
			return true;
		},
	});
	for (const manual of [true, false]) {
		assert.equal(await client.update(version), true);
		assert.deepEqual(requested.splice(0), [selected.executable.name]);
		assert.equal(await fs.readFile(exe, "utf8"), "new");
		const result = manual
			? await client.rollback()
			: revertPackagedArtifactsToBackupSync({ execPath: exe });
		assert.equal(result.success, true);
		assert.equal(await fs.readFile(exe, "utf8"), "old");
		for (const name of ["runtime", "runtime.oldVersion"])
			assert.equal(
				await fs.readFile(path.join(root, name, "keep"), "utf8"),
				name,
			);
	}
	await fs.writeFile(path.join(directory, selected.executable.name), "bad");
	assert.equal(await client.update(version), false);
	assert.equal(await fs.readFile(exe, "utf8"), "old");
});

test("legacy rollback restores the paired runtime after the compatibility marker has been removed", async (t) => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "wa2dc-migration-"));
	t.after(() => fs.rm(root, { recursive: true, force: true }));
	const exe = path.join(root, "bridge");
	await fs.writeFile(exe, "new");
	await fs.writeFile(`${exe}.oldVersion`, "legacy");
	await fs.mkdir(path.join(root, "runtime.oldVersion"));
	await fs.writeFile(
		path.join(root, "runtime.oldVersion", "package.json"),
		"paired",
	);
	assert.equal(
		revertPackagedArtifactsToBackupSync({ execPath: exe }).success,
		true,
	);
	assert.equal(await fs.readFile(exe, "utf8"), "legacy");
	assert.equal(
		await fs.readFile(path.join(root, "runtime", "package.json"), "utf8"),
		"paired",
	);
});

test("an incompatible backup cannot replace the executable after auth migration", async (t) => {
	const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "wa2dc-rollback-"));
	t.after(() => fs.rm(cwd, { recursive: true, force: true }));
	const execPath = path.join(cwd, "bridge");
	await fs.mkdir(path.join(cwd, "storage"));
	await fs.writeFile(path.join(cwd, "storage", "baileys.sqlite"), "");
	await fs.writeFile(execPath, "current");
	await fs.writeFile(`${execPath}.oldVersion`, "backup");
	await fs.writeFile(
		`${execPath}.oldVersion.embedded`,
		"embedded-sqlite-auth-v1\n",
	);
	assert.equal(
		revertPackagedArtifactsToBackupSync({ execPath, cwd }).reason,
		"incompatible-storage",
	);
	assert.equal(await fs.readFile(execPath, "utf8"), "current");
	await fs.writeFile(`${execPath}.oldVersion.embedded`, AUTH_STORE_MARKER);
	assert.equal(
		revertPackagedArtifactsToBackupSync({ execPath, cwd }).success,
		true,
	);
});
