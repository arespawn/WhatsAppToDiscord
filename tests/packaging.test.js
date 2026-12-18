import assert from "node:assert/strict";
import test from "node:test";
import { assertIntelRuntime, packagerFor } from "../scripts/packaging.js";
import { getReleaseTarget } from "../src/updateManifest.js";

test("the four signed updater targets keep their names and use the native packager", () => {
	for (const [platform, arch, kind, name] of [
		["linux", "x64", "sea", "WA2DC-Linux"],
		["linux", "arm64", "sea", "WA2DC-Linux-arm64"],
		["win32", "x64", "sea", "WA2DC.exe"],
		["darwin", "x64", "yao", "WA2DC-macOS"],
	]) {
		assert.equal(packagerFor(platform, arch), kind);
		assert.equal(getReleaseTarget(platform, arch).executableName, name);
	}
	assert.throws(() => packagerFor("win32", "ia32"), /Unsupported/);
});
test("Intel packaging cannot silently downgrade the embedded Node runtime", () => {
	for (const patches of [
		{},
		{ "v24.24.0": [] },
		{ "v26.15.0": [] },
		{ "v26.14.0": [], "v26.15.1-rc.1": [] },
	]) {
		assert.throws(() => assertIntelRuntime(patches), /Intel/);
	}
	assert.doesNotThrow(() => assertIntelRuntime({ "v26.15.1": [] }));
});
