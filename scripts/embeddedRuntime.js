import fs from "node:fs";
import path from "node:path";
import packageInfo from "../package.json" with { type: "json" };
import lock from "../package-lock.json" with { type: "json" };
import { digest } from "../src/runtimeCache.js";
import { runtimePackages } from "../src/runtimeHealth.js";

// Follow the installed lockfile tree, including nested versions and platform
// optional dependencies. Preserve the exact layout Node will resolve at boot.
export function runtimeClosure(root) {
	const selected = new Map();
	function visit(parent, name, optional = false) {
		let location = parent;
		while (true) {
			const key = path.posix.join(location, "node_modules", name);
			const full = path.join(root, key);
			if (fs.existsSync(full)) {
				if (selected.has(key)) return;
				const entry = lock.packages[key];
				if (!entry || entry.link || fs.lstatSync(full).isSymbolicLink())
					throw new Error(`Untracked runtime dependency ${key}`);
				if (entry.dev && optional) return;
				const pkg = JSON.parse(
					fs.readFileSync(path.join(full, "package.json"), "utf8"),
				);
				if (
					entry.dev ||
					pkg.version !== entry.version ||
					pkg.name !== (entry.name ?? name)
				)
					throw new Error(`Runtime lock mismatch ${key}`);
				selected.set(key, pkg);
				const peers = entry.peerDependencies ?? {};
				const optionalDeps = entry.optionalDependencies ?? {};
				for (const child of Object.keys({
					...peers,
					...entry.dependencies,
					...optionalDeps,
				}).sort()) {
					// These two dependencies are only used by the canvas install script.
					if (
						name === "canvas" &&
						["node-addon-api", "prebuild-install"].includes(child)
					)
						continue;
					visit(
						key,
						child,
						Object.hasOwn(optionalDeps, child) ||
							Boolean(entry.peerDependenciesMeta?.[child]?.optional),
					);
				}
				return;
			}
			if (!location) break;
			location = location.slice(
				0,
				Math.max(0, location.lastIndexOf("/node_modules/")),
			);
		}
		if (!optional)
			throw new Error(`Missing runtime dependency ${name} from ${parent}`);
	}
	for (const name of runtimePackages) visit("", name);
	return selected;
}

function included(name, file) {
	if (
		file === "package.json" ||
		/^(?:license|licence|notice|copying)/iu.test(file)
	)
		return true;
	if (name === "lottie-web") return file === "build/player/lottie.js";
	if (name === "canvas" && file.startsWith("build/"))
		return /^build\/Release\/[^/]+\.(?:node|dll|dylib|so(?:\.\d+)*)$/iu.test(
			file,
		);
	if (name === "baileys-voip" && file.startsWith("dist/tester")) return false;
	return !/(^|\/)(?:__tests__|tests?|docs?|examples?|benchmarks?|\.github)(?:\/|$)|(?:\.map|\.d\.[cm]?ts|\.md|\.cc|\.cpp|\.h|\.gyp)$/iu.test(
		file,
	);
}

// Both packagers compress each asset independently. Pack small neighbours together,
// leaving large native libraries alone and storing identical bytes only once.
export function createPayloadWriter(destination) {
	const assets = path.join(destination, "payload");
	fs.mkdirSync(assets);
	const files = [];
	const locations = new Map();
	const chunks = [];
	let part = 0;
	let offset = 0;
	function flush() {
		if (!chunks.length) return;
		fs.writeFileSync(
			path.join(assets, String(part)),
			chunks.length === 1 ? chunks[0] : Buffer.concat(chunks),
		);
		part++;
		chunks.length = 0;
		offset = 0;
	}
	function add(file, data) {
		const sha256 = digest(data);
		let location = locations.get(sha256);
		if (!location) {
			if (offset + data.length > 256 * 1024) flush();
			location = { part, offset };
			locations.set(sha256, location);
			chunks.push(data);
			offset += data.length;
		}
		files.push({ file, size: data.length, sha256, ...location });
	}
	return { add, flush, files };
}

export function assertRuntimeFilename(dir, name) {
	const original = name.replace(/ (?:[2-9]|[1-9]\d+)(?=\.|$)/u, "");
	if (original !== name && fs.existsSync(path.join(dir, original))) {
		throw new Error(
			"Numbered dependency copy found in runtime. Run npm ci in a clean checkout before packaging.",
		);
	}
}

export function prepareEmbeddedRuntime(destination, root = process.cwd()) {
	const packages = runtimeClosure(root);
	const { add, flush, files } = createPayloadWriter(destination);
	function walk(key, name, relative = "") {
		const dir = path.join(root, key, relative);
		for (const entry of fs
			.readdirSync(dir, { withFileTypes: true })
			.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
			if (entry.name === "node_modules" || entry.name === ".bin") continue;
			const file = path.posix.join(relative, entry.name);
			if (!included(name, file) && !entry.isDirectory()) continue;
			assertRuntimeFilename(dir, entry.name);
			if (entry.isDirectory()) walk(key, name, file);
			else if (entry.isFile())
				add(
					path.posix.join(key, file),
					fs.readFileSync(path.join(dir, entry.name)),
				);
			else
				throw new Error(`Unexpected link or special file in runtime ${file}`);
		}
	}
	for (const [key, pkg] of packages) walk(key, pkg.name);
	const wa2dc = {
		version: `v${packageInfo.version}`,
		platform: process.platform,
		arch: process.arch,
		packages: Object.fromEntries(
			runtimePackages.map((name) => [
				name,
				packages.get(`node_modules/${name}`).version,
			]),
		),
	};
	add("package.json", Buffer.from(JSON.stringify({ private: true, wa2dc })));
	flush();
	fs.writeFileSync(
		path.join(destination, "payload.json"),
		JSON.stringify({ wa2dc, files }),
	);
	return files;
}
