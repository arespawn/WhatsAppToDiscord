import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { packaged } from "./packaging.js";

let active;

export function localRuntimeRequire(directory) {
	const root = fs.realpathSync(directory);
	const load = createRequire(path.join(root, "package.json"));
	function resolve(name) {
		const file = load.resolve(name);
		if (!file.startsWith(path.join(root, "node_modules") + path.sep))
			throw new Error("Package outside the verified WA2DC runtime");
		return file;
	}
	return Object.assign((name) => load(resolve(name)), { resolve });
}

export function activateRuntime(directory) {
	active = localRuntimeRequire(directory);
}

export function runtimeRequire() {
	if (!packaged) return createRequire(import.meta.url);
	if (!active) throw new Error("The packaged WA2DC runtime is unavailable");
	return active;
}
