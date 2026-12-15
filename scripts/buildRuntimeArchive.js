import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as tar from "tar";
import packageInfo from "../package.json" with { type: "json" };
import { legacyMarker } from "../src/legacyRuntime.js";

export async function buildRuntimeArchive(outputPath) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "wa2dc-marker-"));
	try {
		fs.mkdirSync(path.join(root, "runtime"), { mode: 0o700 });
		fs.writeFileSync(
			path.join(root, "runtime", "package.json"),
			legacyMarker(`v${packageInfo.version}`),
			{ mode: 0o600 },
		);
		await tar.create(
			{
				cwd: root,
				file: outputPath,
				gzip: true,
				portable: true,
				noMtime: true,
			},
			["runtime/package.json"],
		);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
}

if (
	process.argv[1] &&
	path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	if (
		process.argv[2] !== "--output" ||
		!process.argv[3] ||
		process.argv.length !== 4
	)
		throw new Error("Expected --output <filename>");
	await buildRuntimeArchive(path.resolve(process.argv[3]));
}
