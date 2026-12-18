import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getRawAsset } from "node:sea";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { sea } from "./packaging.js";
import { runtimeIssue } from "./runtimeHealth.js";
import { activateRuntime } from "./runtimeModules.js";
import { retainRuntime } from "./runtimeRetention.js";

export const digest = (data) => createHash("sha256").update(data).digest("hex");

export function runtimeCacheRoot(
	env = process.env,
	platform = process.platform,
	home = os.homedir(),
) {
	const override = env.WA2DC_CACHE_DIR;
	if (override && !path.isAbsolute(override))
		throw new Error("WA2DC_CACHE_DIR must be absolute");
	if (override) return path.join(override, "wa2dc");
	if (platform === "win32")
		return path.join(
			env.LOCALAPPDATA || path.join(home, "AppData", "Local"),
			"WA2DC",
			"Cache",
		);
	if (platform === "darwin")
		return path.join(home, "Library", "Caches", "WA2DC");
	return path.join(
		path.isAbsolute(env.XDG_CACHE_HOME || "")
			? env.XDG_CACHE_HOME
			: path.join(home, ".cache"),
		"wa2dc",
	);
}

function privateEntry(stats, dir) {
	return (
		(dir ? stats.isDirectory() : stats.isFile() && stats.nlink === 1) &&
		(process.platform === "win32" ||
			(stats.uid === process.getuid() &&
				(stats.mode & 0o777) === (dir ? 0o700 : 0o600)))
	);
}

function inventory(files) {
	const entries = new Map();
	for (const entry of files) {
		const { file, size, sha256, part, offset } = entry;
		if (
			!/^[a-f0-9]{64}$/u.test(sha256) ||
			!Number.isSafeInteger(part) ||
			part < 0 ||
			!Number.isSafeInteger(offset) ||
			offset < 0 ||
			!Number.isSafeInteger(offset + size) ||
			!Number.isSafeInteger(size) ||
			size < 0 ||
			(file !== "package.json" && !file.startsWith("node_modules/")) ||
			file
				.split("/")
				.some(
					(part) =>
						!part || part === "." || part === ".." || /[\\:\0]/u.test(part),
				) ||
			entries.has(file)
		)
			throw new Error("Invalid embedded runtime inventory");
		entries.set(file, entry);
		for (
			let parent = path.posix.dirname(file);
			parent !== ".";
			parent = path.posix.dirname(parent)
		) {
			if (entries.get(parent)) throw new Error("Invalid embedded directory");
			entries.set(parent, null);
		}
	}
	if (!entries.get("package.json")) throw new Error("Missing runtime stamp");
	return entries;
}

// Share one buffer across the tree, including large native libraries.
function fileDigest(file, buffer) {
	const hash = createHash("sha256");
	const fd = fs.openSync(file, "r");
	try {
		for (;;) {
			const bytes = fs.readSync(fd, buffer);
			if (!bytes) return hash.digest("hex");
			hash.update(buffer.subarray(0, bytes));
		}
	} finally {
		fs.closeSync(fd);
	}
}

// Check every path, including unexpected files that could shadow a dependency.
// Never follow a symlink, including at the root of a cached installation.
function matches(directory, entries) {
	const buffer = Buffer.allocUnsafe(256 * 1024);
	let count = 0;
	function visit(relative) {
		const absolute = path.join(directory, relative);
		if (!privateEntry(fs.lstatSync(absolute), true)) return false;
		for (const name of fs.readdirSync(absolute)) {
			const key = path.posix.join(relative, name);
			const item = entries.get(key);
			if (item === undefined) return false;
			count++;
			if (item === null) {
				if (!visit(key)) return false;
			} else {
				const file = path.join(absolute, name);
				const stats = fs.lstatSync(file);
				if (
					!privateEntry(stats, false) ||
					stats.size !== item.size ||
					fileDigest(file, buffer) !== item.sha256
				)
					return false;
			}
		}
		return true;
	}
	try {
		return visit("") && count === entries.size;
	} catch {
		return false;
	}
}

export function prepareRuntimeCache({
	root = runtimeCacheRoot(),
	source = path.dirname(fileURLToPath(import.meta.url)),
	version,
}) {
	const bytes = sea
		? Buffer.from(getRawAsset("payload.json"))
		: fs.readFileSync(path.join(source, "payload.json"));
	const { files, wa2dc } = JSON.parse(bytes);
	if (
		wa2dc.version !== version ||
		wa2dc.platform !== process.platform ||
		wa2dc.arch !== process.arch
	)
		throw new Error("Embedded runtime does not match this executable");
	const entries = inventory(files);
	fs.mkdirSync(root, { recursive: true, mode: 0o700 });
	if (!privateEntry(fs.lstatSync(root), true))
		throw new Error("WA2DC requires a private cache directory");
	const key = [
		process.platform,
		process.arch,
		process.versions.modules,
		digest(bytes),
	].join("-");
	const directory = path.join(root, key);
	if (matches(directory, entries)) return directory;
	const staging = fs.mkdtempSync(path.join(root, ".install-"));
	try {
		const directories = new Set([staging]);
		for (const [part, items] of Map.groupBy(files, (item) => item.part)) {
			const block = sea
				? gunzipSync(getRawAsset(`payload/${part}`))
				: fs.readFileSync(path.join(source, "payload", String(part)));
			let end = 0;
			for (const { file, sha256, offset, size } of items) {
				const data = block.subarray(offset, offset + size);
				if (offset > end || data.length !== size || digest(data) !== sha256)
					throw new Error("Damaged embedded runtime file");
				end = Math.max(end, offset + size);
				const target = path.join(staging, file);
				const directory = path.dirname(target);
				if (!directories.has(directory)) {
					fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
					directories.add(directory);
				}
				fs.writeFileSync(target, data, { flag: "wx", mode: 0o600 });
			}
			if (end !== block.length)
				throw new Error("Damaged embedded runtime block");
		}
		if (!matches(staging, entries))
			throw new Error("Runtime verification failed");
		// A concurrent first boot may have already installed this exact inventory.
		if (matches(directory, entries)) return directory;
		let previous;
		if (fs.lstatSync(directory, { throwIfNoEntry: false })) {
			previous = path.join(root, `.damaged-${randomUUID()}`);
			fs.renameSync(directory, previous);
		}
		try {
			fs.renameSync(staging, directory);
		} catch (error) {
			if (!matches(directory, entries)) {
				if (previous && !fs.existsSync(directory))
					fs.renameSync(previous, directory);
				throw error;
			}
		}
		if (previous) fs.rmSync(previous, { recursive: true, force: true });
		return directory;
	} finally {
		fs.rmSync(staging, { recursive: true, force: true });
	}
}

export function initializeRuntime(version) {
	const directory = prepareRuntimeCache({ version });
	try {
		retainRuntime(directory);
	} catch {
		/* Cache maintenance must not interrupt startup. */
	}
	// A native library can fail independently of a verified file tree.
	// Keep other optional features available in that case.
	const issue = runtimeIssue(directory, version);
	activateRuntime(directory);
	if (issue) throw new Error(issue);
}
