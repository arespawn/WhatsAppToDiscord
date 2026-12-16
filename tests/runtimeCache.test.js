import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
	assertRuntimeFilename,
	createPayloadWriter,
} from "../scripts/embeddedRuntime.js";
import {
	digest,
	prepareRuntimeCache,
	runtimeCacheRoot,
} from "../src/runtimeCache.js";
import { localRuntimeRequire } from "../src/runtimeModules.js";

function fixture(t) {
	const source = fs.mkdtempSync(path.join(os.tmpdir(), "wa2dc-cache-"));
	t.after(() => fs.rmSync(source, { recursive: true, force: true }));
	const root = path.join(source, "private");
	const version = "v1.0.0";
	const wa2dc = { version, platform: process.platform, arch: process.arch };
	const { files, add, flush } = createPayloadWriter(source);
	for (const [file, content] of [
		["package.json", JSON.stringify({ wa2dc })],
		["node_modules/sample/index.js", "module.exports=1"],
		["node_modules/sample/big", Buffer.alloc(300 * 1024, 1)],
		["node_modules/sample/empty", ""],
	]) {
		add(file, Buffer.from(content));
	}
	flush();
	const update = () =>
		fs.writeFileSync(
			path.join(source, "payload.json"),
			JSON.stringify({ wa2dc, files }),
		);
	update();
	return { source, version, root, files, update };
}

test("fresh and warm caches verify content, rebuild damaged files and reject ambient modules", (t) => {
	const options = fixture(t);
	const dir = prepareRuntimeCache(options);
	const target = path.join(dir, "node_modules", "sample", "index.js");
	const before = fs.statSync(target);
	if (process.platform !== "win32") {
		assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
		assert.equal(before.mode & 0o777, 0o600);
	}
	assert.equal(prepareRuntimeCache(options), dir);
	assert.equal(fs.statSync(target).ino, before.ino);
	fs.writeFileSync(target, "module.exports=2");
	prepareRuntimeCache(options);
	assert.equal(fs.readFileSync(target, "utf8"), "module.exports=1");
	const big = path.join(dir, "node_modules", "sample", "big");
	const corrupted = fs.readFileSync(big);
	corrupted[corrupted.length - 1] = 2;
	fs.writeFileSync(big, corrupted);
	prepareRuntimeCache(options);
	assert.equal(fs.readFileSync(big).at(-1), 1);
	const extra = path.join(dir, "node_modules", "sample.js");
	fs.writeFileSync(extra, "throw new Error()");
	prepareRuntimeCache(options);
	assert.equal(fs.existsSync(extra), false);
	const ambient = path.join(options.source, "node_modules", "ambient");
	fs.mkdirSync(ambient, { recursive: true });
	fs.writeFileSync(path.join(ambient, "index.js"), "module.exports=2");
	assert.throws(() => localRuntimeRequire(dir)("ambient"), /outside/);
});

test("bad payloads, paths and versions fail without publishing a partial runtime", (t) => {
	const opts = fixture(t);
	assert.throws(
		() => prepareRuntimeCache({ ...opts, version: "v0.1.0" }),
		/does not match/,
	);
	fs.unlinkSync(path.join(opts.source, "payload", String(opts.files[1].part)));
	assert.throws(() => prepareRuntimeCache(opts), /ENOENT/);
	assert.deepEqual(fs.readdirSync(opts.root), []);
	for (const file of [
		"node_modules/../escape",
		"node_modules/a\\b",
		"node_modules/C:/x",
		"/unsafe",
		"package.json",
	]) {
		opts.files[1].file = file;
		opts.update();
		assert.throws(() => prepareRuntimeCache(opts), /inventory/);
	}
	assert.throws(
		() => runtimeCacheRoot({ WA2DC_CACHE_DIR: "relative" }),
		/absolute/,
	);
});

test("repairs do not follow links or accept a shared cache root", {
	skip: process.platform === "win32",
}, (t) => {
	const opts = fixture(t);
	const dir = prepareRuntimeCache(opts);
	const target = path.join(dir, "node_modules", "sample", "index.js");
	const outside = path.join(opts.source, "outside");
	fs.writeFileSync(outside, "keep");
	fs.unlinkSync(target);
	fs.symlinkSync(outside, target);
	prepareRuntimeCache(opts);
	assert.equal(fs.readFileSync(outside, "utf8"), "keep");
	assert.ok(fs.lstatSync(target).isFile());
	fs.chmodSync(opts.root, 0o755);
	assert.throws(() => prepareRuntimeCache(opts), /private/);
});

test("pruning keeps the current and previous builds, active workers and unrelated paths", async (t) => {
	const { pruneRuntimeCaches } = await import("../src/runtimeRetention.js");
	const opts = fixture(t);
	const active = prepareRuntimeCache(opts);
	const dirs = [];
	for (const [index, name] of [
		"old",
		"in-use",
		"previous",
		"unrelated",
	].entries()) {
		const directory = path.join(
			opts.root,
			`${process.platform}-${process.arch}-137-${digest(name)}`,
		);
		fs.mkdirSync(directory);
		fs.writeFileSync(
			path.join(directory, "package.json"),
			JSON.stringify(
				name === "unrelated"
					? {}
					: {
							wa2dc: {
								platform: process.platform,
								arch: process.arch,
								packages: {},
							},
						},
			),
		);
		fs.utimesSync(directory, 1000 + index, 1000 + index);
		dirs.push(directory);
	}
	fs.writeFileSync(`${dirs[1]}.pid-${process.pid}`, "");
	pruneRuntimeCaches(active);
	assert.deepEqual(
		[active, ...dirs].map((dir) => fs.existsSync(dir)),
		[true, false, true, true, true],
	);
});

test("packed runtime reuses identical bytes, isolates large files and rejects numbered copies", (t) => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wa2dc-payload-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const { add, flush, files } = createPayloadWriter(dir);
	add("a", Buffer.from("one"));
	add("b", Buffer.from("two"));
	add("c", Buffer.alloc(300 * 1024));
	add("d", Buffer.from("two"));
	add("e", Buffer.from("three"));
	flush();
	assert.deepEqual(
		files.map((f) => [f.part, f.offset]),
		[
			[0, 0],
			[0, 3],
			[1, 0],
			[0, 3],
			[2, 0],
		],
	);
	assert.equal(
		fs.readFileSync(path.join(dir, "payload", "0"), "utf8"),
		"onetwo",
	);
	assertRuntimeFilename(dir, "chapter 2.js");
	fs.writeFileSync(path.join(dir, "chapter.js"), "");
	for (const n of [2, 3, 10, 12])
		assert.throws(
			() => assertRuntimeFilename(dir, `chapter ${n}.js`),
			/npm ci/,
		);
});

test("bad offsets, excess bytes and corruption cannot publish a packed runtime", (t) => {
	const opts = fixture(t);
	const file = path.join(opts.source, "payload", "0");
	const original = fs.readFileSync(file);
	for (const bytes of [
		original.subarray(0, -1),
		Buffer.concat([original, Buffer.alloc(1)]),
		Buffer.alloc(original.length),
	]) {
		fs.writeFileSync(file, bytes);
		assert.throws(() => prepareRuntimeCache(opts), /Damaged/);
		assert.deepEqual(fs.readdirSync(opts.root), []);
	}
	fs.writeFileSync(file, original);
	for (const fields of [
		{ part: "../escape" },
		{ part: -1 },
		{ part: 0, offset: -1 },
		{ offset: 0.25 },
		{ offset: Number.MAX_SAFE_INTEGER },
	]) {
		Object.assign(opts.files[1], fields);
		opts.update();
		assert.throws(() => prepareRuntimeCache(opts), /inventory/);
	}
});
