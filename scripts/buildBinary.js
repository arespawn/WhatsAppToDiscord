import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { prepareEmbeddedRuntime } from "./embeddedRuntime.js";

function run(command, args, options = {}) {
	const result = spawnSync(command, args, { stdio: "inherit", ...options });
	if (result.error) throw result.error;
	if (result.status !== 0)
		throw new Error(
			"Command failed (" +
				String(result.status ?? result.signal) +
				") " +
				command,
		);
}

const customPkg = process.env.WA2DC_PKG_PACKAGE;

function platformToPkgOs(platform) {
	if (platform === "win32") return "win";
	if (platform === "darwin") return "macos";
	if (platform === "linux") return "linux";
	return null;
}

function archToPkgArch(arch) {
	if (arch === "x64") return "x64";
	if (arch === "arm64") return "arm64";
	return null;
}

function buildOutputPath(pkgOs, pkgArch) {
	fs.mkdirSync("build", { recursive: true });

	if (pkgOs === "win") {
		return pkgArch === "x64"
			? path.join("build", "WA2DC.exe")
			: path.join("build", `WA2DC-${pkgArch}.exe`);
	}

	if (pkgOs === "linux") {
		return pkgArch === "x64"
			? path.join("build", "WA2DC-Linux")
			: path.join("build", `WA2DC-Linux-${pkgArch}`);
	}

	if (pkgOs === "macos") {
		return pkgArch === "x64"
			? path.join("build", "WA2DC-macOS")
			: path.join("build", `WA2DC-macOS-${pkgArch}`);
	}

	throw new Error(`Unsupported pkg OS: ${pkgOs}`);
}

const args = new Set(process.argv.slice(2));
const shouldSmokeTest = args.has("--smoke");
const nodeMajor = process.env.WA2DC_PKG_NODE_MAJOR || "24";
const pkgEntrypoint = "out.cjs";

const pkgOs = platformToPkgOs(process.platform);
const pkgArch = archToPkgArch(process.arch);

if (!pkgOs) throw new Error(`Unsupported platform: ${process.platform}`);
if (!pkgArch) throw new Error(`Unsupported architecture: ${process.arch}`);

const target = `node${nodeMajor}-${pkgOs}-${pkgArch}`;
const outputPath = buildOutputPath(pkgOs, pkgArch);
const resolvedOutputPath = path.resolve(outputPath);
run(process.execPath, ["scripts/buildPkgBundle.js"]);
const staging = fs.mkdtempSync(path.join(os.tmpdir(), "wa2dc-binary-"));
try {
	fs.copyFileSync(pkgEntrypoint, path.join(staging, pkgEntrypoint));
	prepareEmbeddedRuntime(staging);
	const manifest = path.join(staging, "package.json");
	fs.writeFileSync(
		manifest,
		JSON.stringify({
			name: "wa2dc",
			bin: pkgEntrypoint,
			pkg: { assets: ["payload.json", "payload/*"] },
		}),
	);
	const pkgArgs = [
		manifest,
		"--compress",
		"GZip",
		"-t",
		target,
		"--options",
		"no-warnings",
		"-o",
		outputPath,
		"--no-bytecode",
		"--public",
		"--public-packages",
		"*",
	];

	if (customPkg) {
		run(
			process.platform === "win32" ? "npx.cmd" : "npx",
			["-y", customPkg, ...pkgArgs],
			{ shell: process.platform === "win32" },
		);
	} else {
		run(process.execPath, [
			"node_modules/@yao-pkg/pkg/lib-es5/bin.js",
			...pkgArgs,
		]);
	}
} finally {
	fs.rmSync(staging, { recursive: true, force: true });
}

if (shouldSmokeTest) {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wa2dc-pkg-smoke-"));
	try {
		const standalone = path.join(tmp, path.basename(resolvedOutputPath));
		fs.copyFileSync(resolvedOutputPath, standalone);
		const env = {
			...process.env,
			WA2DC_SMOKE_TEST: "1",
			WA2DC_CACHE_DIR: path.join(tmp, "cache"),
		};
		run(standalone, [], { cwd: tmp, env });
		if (fs.existsSync(path.join(tmp, "runtime")))
			throw new Error("Unexpected adjacent runtime");
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
}
