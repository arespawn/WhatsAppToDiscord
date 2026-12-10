import { once } from "node:events";
import { Readable } from "node:stream";
import { greeting, readWave, wave } from "./greetings.js";

function tone() {
	const data = Buffer.alloc(9600);
	for (let i = 0; i < 4000; i++) {
		const fade = Math.min(1, i / 160, (4000 - i) / 160);
		data.writeInt16LE(
			Math.round(7000 * fade * Math.sin((2 * Math.PI * 880 * i) / 16000)),
			i * 2,
		);
	}
	return data;
}
export async function playGreeting(
	voip,
	call,
	signal,
	source = greeting("live"),
) {
	const pcm = readWave(source);
	if (!pcm) throw new Error("Invalid call greeting");
	const data = Buffer.concat([pcm, Buffer.alloc(6400), tone()]);
	const resource = voip.createAudioResource(Readable.from([data]), {
		inputType: voip.StreamType.Raw,
	});
	const player = voip.createAudioPlayer({
		behaviors: { noSubscriber: "stop" },
	});
	const sub = call.subscribe(player);
	try {
		const abort = AbortSignal.any([
			signal,
			AbortSignal.timeout(Math.ceil(data.length / 32) + 10000),
		]);
		const done = once(player, "idle", { signal: abort });
		player.play(resource);
		await done;
		// A disconnected player can also go idle. Never start recording in that case.
		if (resource.error || resource.playbackDuration * 32 < data.length)
			throw new Error("Greeting interrupted");
	} finally {
		player.stop();
		sub?.unsubscribe();
	}
}

export function recordMessage(stream, seconds, limit, signal) {
	const max = Math.min(seconds * 32000, Math.floor((limit - 44) / 2) * 2);
	if (max < 32000) throw new Error("Discord upload limit too small");
	return new Promise((resolve, reject) => {
		const frames = [];
		let length = 0,
			loud = 0,
			lastVoice = 0,
			done = false;
		const finish = () => {
			if (done) return;
			done = true;
			clearTimeout(hard);
			clearTimeout(quiet);
			signal.removeEventListener("abort", finish);
			stream.destroy();
			resolve(
				loud >= 5
					? wave(Buffer.concat(frames, length).subarray(0, lastVoice + 16000))
					: null,
			);
		};
		const hard = setTimeout(finish, max / 32);
		let quiet = setTimeout(finish, 10000);
		signal.addEventListener("abort", finish, { once: true });
		stream.once("end", finish);
		stream.once("close", finish);
		stream.once("error", (err) => {
			reject(err);
			finish();
		});
		stream.on("data", (chunk) => {
			if (done) return;
			const data = chunk.subarray(0, Math.min(chunk.length, max - length));
			frames.push(data);
			length += data.length;
			let power = 0;
			for (let i = 0; i + 1 < data.length; i += 2)
				power += data.readInt16LE(i) ** 2;
			if (power > (330 ** 2 * data.length) / 2) {
				loud++;
				lastVoice = length;
				if (loud >= 5) {
					clearTimeout(quiet);
					quiet = setTimeout(finish, 5000);
				}
			}
			if (length >= max) finish();
		});
		if (signal.aborted) finish();
	});
}
