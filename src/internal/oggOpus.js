// Read the final Ogg granule position without decoding audio. Opus counts at 48 kHz.
export function monoOpusSamples(file) {
	let pos = 0;
	let serial;
	while (pos + 27 <= file.length) {
		if (file.toString("latin1", pos, pos + 4) !== "OggS" || file[pos + 4] !== 0)
			return null;
		const start = pos + 27 + file[pos + 26];
		if (start > file.length) return null;
		const size = file
			.subarray(pos + 27, start)
			.reduce((total, b) => total + b, 0);
		if (start + size > file.length) return null;
		if (!pos) {
			serial = file.readUInt32LE(14);
			if (
				file[5] !== 2 ||
				file[26] !== 1 ||
				size !== 19 ||
				file.toString("latin1", start, start + 8) !== "OpusHead" ||
				file[start + 8] !== 1 ||
				file[start + 9] !== 1 ||
				file[start + 18] !== 0
			)
				return null;
		}
		if (file.readUInt32LE(pos + 14) !== serial) return null;
		if (file[pos + 5] & 4) {
			const samples = file.readBigInt64LE(pos + 6);
			return start + size === file.length &&
				samples > 0n &&
				samples <= 48000n * 0xffffffffn
				? samples
				: null;
		}
		pos = start + size;
	}
	return null;
}
