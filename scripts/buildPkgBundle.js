import fs from "node:fs/promises";
import path from "node:path";
import esbuild from "esbuild";

const esm = process.argv.includes("--esm");

// Signal initializes before the embedded runtime cache. Include both WASM variants.
const coreAssets = {
	name: "baileys-core-assets",
	setup(build) {
		build.onLoad(
			{ filter: /[\\/]baileys-core[\\/]dist[\\/]index\.c?js$/ },
			async ({ path: file }) => {
				const source = await fs.readFile(file, "utf8");
				const variants = await Promise.all(
					["simd", "nosimd"].map(async (name) => [
						name,
						await fs.readFile(
							path.join(path.dirname(file), "wasm", `${name}.wasm`),
							"base64",
						),
					]),
				);
				const contents = source
					.replace(
						/var wasmLocations = \{[^}]+\};/,
						() =>
							`var wasmLocations = ${JSON.stringify(Object.fromEntries(variants))};`,
					)
					.replace(
						/return (?:\(0, import_node_fs\.readFileSync\)|readFileSync)\(location\);/,
						'return Buffer.from(location,"base64");',
					);
				if (
					!contents.includes('Buffer.from(location,"base64")') ||
					contents.includes("wasm/simd.wasm")
				)
					throw new Error("Check baileys-core WASM layout");
				return { contents };
			},
		);
	},
};
const greetings = {
	name: "call-greetings",
	setup(build) {
		build.onLoad(
			{ filter: /[\\/]calls[\\/]greetingFiles\.js$/ },
			async ({ path: file }) => {
				const [live, reply] = await Promise.all(
					["live.wav", "reply.ogg"].map((name) =>
						fs.readFile(
							path.join(path.dirname(file), "greetings", name),
							"base64",
						),
					),
				);
				return {
					contents: `const media=${JSON.stringify({ live, reply })}; export const builtin=kind=>Buffer.from(media[kind],"base64");`,
				};
			},
		);
	},
};
await esbuild.build({
	entryPoints: ["src/runner.js"],
	bundle: true,
	minifyWhitespace: true,
	minifySyntax: true,
	platform: "node",
	format: esm ? "esm" : "cjs",
	// The optional Baileys auth helper imports this driver. WA2DC owns its SQLite store.
	external: ["better-sqlite3", ...(esm ? ["sharp", "link-preview-js"] : [])],
	...(!esm && { alias: { sharp: "./src/internal/packagedSharp.js" } }),
	target: "node26",
	outfile: esm ? "out.js" : "out.cjs",
	plugins: [coreAssets, greetings],
	...(esm
		? {
				banner: {
					js: "import { createRequire as __esbuildCreateRequire } from 'module'; const require = __esbuildCreateRequire(import.meta.url);",
				},
			}
		: {
				define: { "import.meta.url": "__wa2dcModuleURL" },
				banner: {
					js: 'const __wa2dcModuleURL = require("node:url").pathToFileURL(__filename).href;',
				},
			}),
});
