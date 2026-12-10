import { loadAttachmentBuffer } from "../internal/attachmentBuffer.js";
import sqliteStore from "../persistence/sqliteStore.js";
import { builtin } from "./greetingFiles.js";

export function wave(pcm) {
	const header = Buffer.alloc(44);
	header.write("RIFF");
	header.writeUInt32LE(36 + pcm.length, 4);
	header.write("WAVEfmt ", 8);
	header.writeUInt32LE(16, 16);
	header.writeUInt16LE(1, 20);
	header.writeUInt16LE(1, 22);
	header.writeUInt32LE(16000, 24);
	header.writeUInt32LE(32000, 28);
	header.writeUInt16LE(2, 32);
	header.writeUInt16LE(16, 34);
	header.write("data", 36);
	header.writeUInt32LE(pcm.length, 40);
	return Buffer.concat([header, pcm]);
}

export function readWave(file) {
	if (
		file.toString("ascii", 0, 4) !== "RIFF" ||
		file.toString("ascii", 8, 12) !== "WAVE"
	)
		return null;
	let valid = false;
	for (let pos = 12; pos + 8 <= file.length; ) {
		const type = file.toString("ascii", pos, pos + 4);
		const len = file.readUInt32LE(pos + 4);
		pos += 8;
		if (pos + len > file.length) return null;
		if (type === "fmt ")
			valid =
				len >= 16 &&
				file.readUInt16LE(pos) === 1 &&
				file.readUInt16LE(pos + 2) === 1 &&
				file.readUInt32LE(pos + 4) === 16000 &&
				file.readUInt16LE(pos + 14) === 16;
		if (
			type === "data" &&
			valid &&
			len >= 16000 &&
			len <= 32000 * 90 &&
			len % 2 === 0
		)
			return file.subarray(pos, pos + len);
		pos += len + (len % 2);
	}
	return null;
}

export function isVoiceNote(file) {
	let pos = 0,
		serial,
		ended = false;
	while (pos + 27 <= file.length && !ended) {
		if (file.toString("ascii", pos, pos + 4) !== "OggS" || file[pos + 4] !== 0)
			return false;
		const start = pos + 27 + file[pos + 26];
		if (start > file.length) return false;
		const size = file
			.subarray(pos + 27, start)
			.reduce((total, b) => total + b, 0);
		if (!pos) {
			serial = file.readUInt32LE(14);
			if (
				size !== 19 ||
				file.toString("ascii", start, start + 8) !== "OpusHead" ||
				file[start + 9] !== 1
			)
				return false;
		}
		if (file.readUInt32LE(pos + 14) !== serial) return false;
		const samples = file.readBigInt64LE(pos + 6);
		if (samples > 48000n * 90n) return false;
		ended = Boolean(file[pos + 5] & 4) && samples > 24000n;
		pos = start + size;
	}
	return ended && pos === file.length;
}

export function greeting(kind) {
	const saved = sqliteStore.getAppState(`callGreeting.${kind}`);
	return saved ? Buffer.from(saved, "base64") : builtin(kind);
}

export async function changeGreeting(kind, attachment, reset) {
	if (
		!["live", "reply"].includes(kind) ||
		Boolean(attachment) === Boolean(reset)
	)
		return "Choose one file or reset the greeting.";
	const key = `callGreeting.${kind}`;
	if (reset) {
		sqliteStore.setAppState(key, "");
		return "Restored the bilingual greeting.";
	}
	try {
		const url = new URL(attachment.url);
		if (
			!["https://cdn.discordapp.com", "https://media.discordapp.net"].includes(
				url.origin,
			)
		)
			return "Use a Discord attachment.";
		const data = await loadAttachmentBuffer(attachment, {
			maxBytes: 3 * 1024 * 1024,
		});
		const pcm = kind === "live" && readWave(data);
		if (kind === "live" ? !pcm : !isVoiceNote(data))
			return "Use a mono 16 kHz 16-bit PCM WAV for calls or a mono Ogg Opus voice note for replies, up to 90 seconds.";
		sqliteStore.setAppState(key, (pcm ? wave(pcm) : data).toString("base64"));
		return "Greeting saved. Check /voicemailpreview before enabling it.";
	} catch {
		return "Couldn’t save this greeting. Check the format and 3 MiB file limit.";
	}
}
