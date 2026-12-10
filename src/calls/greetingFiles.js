import { readFileSync } from "node:fs";

// The bundle replaces this module with the same files embedded as base64.
export function builtin(kind) {
	return readFileSync(
		new URL(
			kind === "live" ? "./greetings/live.wav" : "./greetings/reply.ogg",
			import.meta.url,
		),
	);
}
