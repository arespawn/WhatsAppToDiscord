import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

for (const version of [
	"24.24.0",
	"26.14.0",
	"26.15.0",
	"26.15.1-rc.1",
	"27.0.0",
	"26.15.1",
	"26.16.0",
]) {
	test(`startup checks Node ${version} before opening storage`, () => {
		const result = spawnSync(
			process.execPath,
			[
				"--input-type=module",
				"-e",
				`
 Object.defineProperty(process.versions, "node", {value:${JSON.stringify(version)}});
 await import("./src/requireNode.js");
 `,
			],
			{ encoding: "utf8" },
		);
		if (["26.15.1", "26.16.0"].includes(version))
			assert.equal(result.status, 0, result.stderr);
		else {
			assert.notEqual(result.status, 0);
			assert.match(result.stderr, /requires Node.js 26.15.1/);
		}
	});
}
