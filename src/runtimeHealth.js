import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { loadVoiceRuntime } from "./calls/audio.js";
import { sea } from "./packaging.js";
import { localRuntimeRequire } from "./runtimeModules.js";

export const runtimePackages = [
	"sharp",
	"canvas",
	"jsdom",
	"lottie-web",
	"baileys",
	"baileys-voip",
	"@discordjs/voice",
	"opusscript",
	"node-datachannel",
];

export const runtimeProbeFlag = "--wa2dc-runtime-probe";

// Never resolve missing runtime packages from a checkout above the cache.
export function runtimeIssue(dir, version, probe = probeRuntime) {
	let stamp;
	try {
		stamp = JSON.parse(
			fs.readFileSync(path.join(dir, "package.json"), "utf8"),
		).wa2dc;
	} catch {
		return "Missing or unreadable runtime";
	}
	if (
		!stamp ||
		stamp.version !== version ||
		stamp.platform !== process.platform ||
		stamp.arch !== process.arch
	)
		return "Outdated runtime or wrong platform";
	const runtime = localRuntimeRequire(dir);
	for (const name of runtimePackages) {
		const root = path.join(dir, "node_modules", name);
		try {
			const pkg = JSON.parse(
				fs.readFileSync(path.join(root, "package.json"), "utf8"),
			);
			if (
				pkg.name !== name ||
				!pkg.version ||
				pkg.version !== stamp.packages?.[name] ||
				!runtime.resolve(name).startsWith(fs.realpathSync(root) + path.sep)
			)
				return `Incompatible runtime package: ${name}`;
		} catch {
			return `Missing runtime package: ${name}`;
		}
	}
	return probe(dir);
}

// An isolated loader releases native handles when the probe exits. The child
// independently verifies its embedded inventory and accepts no module path.
function probeRuntime() {
	const result = spawnSync(process.execPath, [runtimeProbeFlag], {
		// pkg otherwise treats the first argument as an external JS entrypoint.
		env: sea ? process.env : { ...process.env, PKG_EXECPATH: "" },
		encoding: "utf8",
		timeout: 60000,
		windowsHide: true,
		stdio: ["ignore", "pipe", "ignore"],
	});
	if (result.status === 0 && result.stdout?.trim() === "ready") return null;
	const name = runtimePackages.find((pkg) => pkg === result.stdout?.trim());
	return name
		? `Cannot load runtime package: ${name}`
		: "Runtime self-test failed";
}

export async function checkRuntimeModules(dir) {
	const runtime = localRuntimeRequire(dir);
	let testing = "sharp";
	try {
		if (typeof runtime("sharp") !== "function") return testing;
		testing = "canvas";
		runtime("canvas").createCanvas(1, 1);
		testing = "jsdom";
		if (typeof runtime("jsdom").JSDOM !== "function") return testing;
		testing = "lottie-web";
		fs.accessSync(runtime.resolve("lottie-web/build/player/lottie.js"));
		const { voice, voip, Opus } = loadVoiceRuntime(runtime);
		testing = "@discordjs/voice";
		if (typeof voice.joinVoiceChannel !== "function") return testing;
		testing = "opusscript";
		const codec = new Opus(16000, 1, Opus.Application.VOIP);
		try {
			if (codec.decode(codec.encode(Buffer.alloc(640), 320)).length !== 640)
				return testing;
		} finally {
			codec.delete();
		}
		testing = "baileys-voip";
		// The pinned manager initializes WASM asynchronously. No network or credentials.
		const manager = voip.createCallManager({
			ev: new EventEmitter(),
			signalRepository: {},
			setCallStanzaHandler() {},
		});
		manager.on("error", () => {});
		try {
			if (!(await manager.ready)) return testing;
		} finally {
			await manager.destroy();
		}
		return null;
	} catch (error) {
		return error.runtimePackage ?? testing;
	}
}
