import { createRequire } from "node:module";
import path from "node:path";
import { PassThrough } from "node:stream";
import { loadRelayTransport } from "./relayTransport.js";

// Load the native relay, DAVE library and VoIP WASM only for opted-in users.
export function loadVoiceRuntime(
	runtime = createRequire(
		process.pkg
			? path.join(path.dirname(process.execPath), "runtime", "package.json")
			: import.meta.url,
	),
) {
	const load = (name) => {
		try {
			return runtime(name);
		} catch (cause) {
			throw Object.assign(new Error(`Cannot load ${name}`, { cause }), {
				runtimePackage: name,
			});
		}
	};
	const native = load("node-datachannel");
	const voip = load("baileys-voip");
	return {
		voice: load("@discordjs/voice"),
		voip,
		transport: loadRelayTransport(runtime, native),
		Opus: load("opusscript"),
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
	// These are live streams. Timer jitter must not permanently stop Discord
	// playback after five missed packets, or queue old speech while reconnecting.
	const dcPlayer = voice.createAudioPlayer({
		behaviors: { maxMissedFrames: Infinity },
	});
	const frames = {
		discordIn: 0,
		whatsappIn: 0,
		toWhatsapp: 0,
		toDiscord: 0,
		discordPadding: 0,
		whatsappPadding: 0,
		decodeErrors: 0,
	};
	const waPlayer = voip.createAudioPlayer({
		behaviors: { noSubscriber: "play" },
	});
	const dcSub = connection.subscribe(dcPlayer);
	const waSub = call.subscribe(waPlayer);
	let closed = false;
	const fail = () => {
		if (!closed) onError();
	};
	for (const source of [dcPlayer, waPlayer, receiver, waStream, dcStream])
		source.on("error", fail);
	receiver.on("data", (chunk) => {
		frames.whatsappIn += chunk.length / FRAME;
		incoming.push(chunk);
	});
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
					const pcm = decoder.decode(packet);
					frames.discordIn += pcm.length / FRAME;
					queue.push(pcm);
				} catch {
					// Drop a damaged Opus packet without hanging up both sides.
					frames.decodeErrors++;
				}
			});
		}
	}
	function tick() {
		try {
			const fromDiscord = Array.from(listeners.values(), (item) =>
				item.queue.read(),
			).filter(Boolean);
			if (!waStream.writableNeedDrain) {
				waStream.write(mixFrame(fromDiscord));
				if (fromDiscord.length) frames.toWhatsapp++;
				else frames.whatsappPadding++;
			}
			const pcm = incoming.read();
			if (!dcStream.writableNeedDrain) {
				dcStream.write(encoder.encode(pcm ?? Buffer.alloc(FRAME), 320));
				if (pcm) frames.toDiscord++;
				else frames.discordPadding++;
			}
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
	return {
		sync,
		close,
		stats: () => ({
			...frames,
			discordPlayer: dcPlayer.state.status,
			whatsappPlayer: waPlayer.state.status,
		}),
	};
}
