import assert from "node:assert/strict";
import { once } from "node:events";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const voice = createRequire(require.resolve("@discordjs/voice"));
const prism = createRequire(voice.resolve("prism-media"));

for (const [rate, channels] of [
	[16000, 1],
	[48000, 2],
]) {
	test(`Discord's Prism encoder and decoder use the bridge codec at ${rate} Hz`, async (t) => {
		assert.equal(prism.resolve("opusscript"), require.resolve("opusscript"));
		const { opus } = voice("prism-media");
		const frameSize = rate / 50;
		const options = { rate, channels, frameSize, application: "VOIP" };
		const encoder = new opus.Encoder({ ...options });
		const decoder = new opus.Decoder({ ...options });
		t.after(() => {
			encoder.destroy();
			decoder.destroy();
		});
		const result = once(decoder, "data");
		encoder.pipe(decoder);
		const pcm = Buffer.alloc(frameSize * channels * 2);
		encoder.end(pcm);
		assert.equal((await result)[0].length, pcm.length);
	});
}
