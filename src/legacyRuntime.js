import fs from "node:fs";
import path from "node:path";

// Older updaters require a signed archive containing runtime/package.json.
export const legacyMarker = (version) =>
	`${JSON.stringify({
		private: true,
		wa2dc: {
			runtimeMode: "embedded",
			version,
			platform: process.platform,
			arch: process.arch,
		},
	})}\n`;

export function removeLegacyMarker(version, execPath = process.execPath) {
	const directory = path.join(path.dirname(execPath), "runtime");
	const file = path.join(directory, "package.json");
	if (
		!fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory() ||
		fs.readdirSync(directory).length !== 1 ||
		!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() ||
		fs.readFileSync(file, "utf8") !== legacyMarker(version)
	)
		return false;
	fs.unlinkSync(file);
	fs.rmdirSync(directory);
	return true;
}
