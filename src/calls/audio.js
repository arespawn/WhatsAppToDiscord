import { createRequire } from "node:module";
import path from "node:path";
import { PassThrough } from "node:stream";

// Load the native relay, DAVE library and VoIP WASM only for opted-in users.
export function loadVoiceRuntime() {
	const runtime = createRequire(
		process.pkg
			? path.join(path.dirname(process.execPath), "runtime", "package.json")
			: import.meta.url,
	);
	runtime("node-datachannel");
	return {
		voice: runtime("@discordjs/voice"),
		voip: runtime("baileys-voip"),
		Opus: runtime("opusscript"),
	};
}

// Discord's packet clock is 20 ms. libopus can decode directly into
// 16 kHz mono and encode it back, including the required low-pass filter.
const FRAME = 640;
export function mixFrame(inputs) {
	const mixed = Buffer.alloc(FRAME);
	for (let offset = 0; offset < FRAME; offset += 2) {
		let sample = 0;
		for (const buf of inputs) sample += buf.readInt16LE(offset);
		mixed.writeInt16LE(Math.max(-32768, Math.min(32767, sample)), offset);
	}
	return mixed;
}
class Playout {
	data = Buffer.alloc(0);
	push(chunk) {
		const all = Buffer.concat([this.data, chunk]);
		this.data = all.subarray(Math.max(0, all.length - 12 * FRAME));
	}
	read() {
		if (this.data.length < FRAME) return null;
		const result = this.data.subarray(0, FRAME);
		this.data = this.data.subarray(FRAME);
		return result;
	}
}

export function bridgeAudio({ voice, voip, Opus }, connection, call, onError) {
	const codec = () => new Opus(16000, 1, Opus.Application.VOIP);
	const encoder = codec();
	const listeners = new Map();
	const incoming = new Playout();
	const receiver = call.receiver.subscribe();
	const waStream = new PassThrough({ highWaterMark: FRAME * 6 });
	const dcStream = new PassThrough({ objectMode: true, highWaterMark: 6 });
	const dcPlayer = voice.createAudioPlayer();
	const waPlayer = voip.createAudioPlayer({
		behaviors: { noSubscriber: "stop" },
	});
	const dcSub = connection.subscribe(dcPlayer);
	const waSub = call.subscribe(waPlayer);
	let closed = false;
	const fail = () => {
		if (!closed) onError();
	};
	for (const source of [dcPlayer, waPlayer, receiver, waStream, dcStream])
		source.on("error", fail);
	receiver.on("data", (chunk) => incoming.push(chunk));
	function remove(id) {
		const item = listeners.get(id);
		if (!item) return;
		listeners.delete(id);
		item.stream.destroy();
		item.decoder.delete();
	}
	function sync(ids) {
		if (closed) return;
		for (const id of listeners.keys()) if (!ids.includes(id)) remove(id);
		for (const id of ids) {
			if (listeners.has(id)) continue;
			const stream = connection.receiver.subscribe(id, {
				end: { behavior: voice.EndBehaviorType.Manual },
			});
			const decoder = codec();
			const queue = new Playout();
			listeners.set(id, { stream, decoder, queue });
			stream.on("error", fail);
			stream.on("data", (packet) => {
				if (closed || listeners.get(id)?.stream !== stream) return;
				try {
					queue.push(decoder.decode(packet));
				} catch {
					fail();
				}
			});
		}
	}
	function tick() {
		try {
			const fromDiscord = Array.from(listeners.values(), (item) =>
				item.queue.read(),
			).filter(Boolean);
			if (!waStream.writableNeedDrain) waStream.write(mixFrame(fromDiscord));
			const pcm = incoming.read() ?? Buffer.alloc(FRAME);
			if (!dcStream.writableNeedDrain) dcStream.write(encoder.encode(pcm, 320));
		} catch {
			fail();
		}
	}
	const timer = setInterval(tick, 20);
	const close = () => {
		if (closed) return;
		closed = true;
		clearInterval(timer);
		for (const id of listeners.keys()) remove(id);
		receiver.destroy();
		dcSub?.unsubscribe();
		waSub?.unsubscribe();
		dcPlayer.stop(true);
		waPlayer.stop();
		waStream.destroy();
		dcStream.destroy();
		encoder.delete();
	};
	try {
		dcPlayer.play(
			voice.createAudioResource(dcStream, { inputType: voice.StreamType.Opus }),
		);
		waPlayer.play(
			voip.createAudioResource(waStream, { inputType: voip.StreamType.Raw }),
		);
	} catch (error) {
		close();
		throw error;
	}
	return { sync, close };
}
