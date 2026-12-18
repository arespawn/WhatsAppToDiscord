import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { supportsNode } from "../src/requireNode.js";
import { getReleaseTarget } from "../src/updateManifest.js";
import { prepareEmbeddedRuntime } from "./embeddedRuntime.js";
import { assertIntelRuntime, packagerFor } from "./packaging.js";
import { smokeBinary } from "./smokeBinary.js";

function run(command, args, options = {}) {
	const result = spawnSync(command, args, { stdio: "inherit", ...options });
	if (result.error) throw result.error;
	if (result.status !== 0)
		throw new Error(
			`Build command failed: ${command} (${result.status ?? result.signal})`,
		);
	return result.stdout;
}

function buildSea(staging, output) {
	const assets = { "payload.json": path.join(staging, "payload.json") };
	for (const part of fs.readdirSync(path.join(staging, "payload"))) {
		const file = path.join(staging, "payload", part);
		fs.writeFileSync(file, gzipSync(fs.readFileSync(file)));
		assets[`payload/${part}`] = file;
	}
	const config = path.join(staging, "sea.json");
	fs.writeFileSync(
		config,
		JSON.stringify({
			main: path.resolve("out.cjs"),
			mainFormat: "commonjs",
			output,
			assets,
			disableExperimentalSEAWarning: true,
			execArgvExtension: "none",
			useSnapshot: false,
			useCodeCache: false,
		}),
	);
	run(process.execPath, ["--build-sea", config]);
	if (process.platform === "darwin")
		run("codesign", ["--force", "--sign", "-", output]);
}

function buildIntel(staging, output) {
	fs.copyFileSync("out.cjs", path.join(staging, "out.cjs"));
	const manifest = path.join(staging, "package.json");
	fs.writeFileSync(
		manifest,
		JSON.stringify({
			name: "wa2dc",
			bin: "out.cjs",
			pkg: { assets: ["payload.json", "payload/*"] },
		}),
	);
	run(process.execPath, [
		"node_modules/@yao-pkg/pkg/lib-es5/bin.js",
		manifest,
		"--compress",
		"GZip",
		"-t",
		"node26-macos-x64",
		"--options",
		"no-warnings",
		"-o",
		output,
		"--no-bytecode",
		"--public",
		"--public-packages",
		"*",
	]);
}

const kind = packagerFor(process.platform, process.arch);
if (kind === "yao") {
	const { default: patches } = await import(
		"@yao-pkg/pkg-fetch/patches/patches.json",
		{ with: { type: "json" } }
	);
	assertIntelRuntime(patches);
}
const name =
	getReleaseTarget(process.platform, process.arch)?.executableName ??
	"WA2DC-macOS-arm64";
run(process.execPath, ["scripts/buildPkgBundle.js"]);
const staging = fs.mkdtempSync(path.join(os.tmpdir(), "wa2dc-binary-"));
try {
	const output = path.join(staging, name);
	prepareEmbeddedRuntime(staging);
	if (kind === "yao") buildIntel(staging, output);
	else buildSea(staging, output);
	const version = run(output, [], {
		cwd: staging,
		env: { ...process.env, WA2DC_RUNTIME_VERSION: "1" },
		stdio: ["ignore", "pipe", "inherit"],
		encoding: "utf8",
		timeout: 30000,
	}).trim();
	if (
		!supportsNode(version) ||
		(kind === "sea" && version !== process.versions.node)
	)
		throw new Error(`Unexpected embedded Node.js runtime: ${version}`);
	console.log(`Verified ${name} with ${kind} and Node.js ${version}`);
	if (process.argv.includes("--smoke")) await smokeBinary(output);
	fs.mkdirSync("build", { recursive: true });
	fs.copyFileSync(output, path.join("build", name));
} finally {
	fs.rmSync(staging, { recursive: true, force: true });
}
