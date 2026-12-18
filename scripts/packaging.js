import { supportsNode } from "../src/requireNode.js";
import { getReleaseTarget } from "../src/updateManifest.js";

export function packagerFor(platform, arch) {
	// Keep Apple Silicon available for local smoke tests only.
	if (
		!getReleaseTarget(platform, arch) &&
		!(platform === "darwin" && arch === "arm64")
	)
		throw new Error(`Unsupported build target: ${platform}-${arch}`);
	return platform === "darwin" && arch === "x64" ? "yao" : "sea";
}

export function assertIntelRuntime(patches) {
	if (
		!Object.keys(patches).some(
			(tag) => tag.startsWith("v") && supportsNode(tag.slice(1)),
		)
	)
		throw new Error(
			"Intel macOS packaging is blocked until Yao ships patched Node 26.15.1 or later in 26.x.",
		);
}
