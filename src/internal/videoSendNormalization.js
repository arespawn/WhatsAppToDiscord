import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { loadAttachmentBuffer } from "./attachmentBuffer.js";

const run = promisify(execFile);
const MAX_BYTES = 25 * 1024 * 1024;

// Keep both files seekable. Phone recordings can put the index after the media.
async function remuxQuickTime(input) {
	const dir = await mkdtemp(join(tmpdir(), "wa2dc-mov-"));
	try {
		const source = join(dir, "source.mov");
		const output = join(dir, "video.mp4");
		await writeFile(source, input, { mode: 0o600, flag: "wx" });
		const options = {
			timeout: 30000,
			killSignal: "SIGKILL",
			windowsHide: true,
		};
		if (process.platform === "darwin") {
			await run(
				"/usr/bin/avconvert",
				[
					"--preset",
					"PresetPassthrough",
					"--source",
					source,
					"--output",
					output,
				],
				options,
			);
		} else {
			await run(
				"ffmpeg",
				[
					"-nostdin",
					"-loglevel",
					"error",
					"-protocol_whitelist",
					"file",
					"-f",
					"mov",
					"-i",
					source,
					"-map",
					"0:v:0",
					"-map",
					"0:a:0?",
					"-map_metadata",
					"-1",
					"-c",
					"copy",
					"-movflags",
					"+faststart",
					output,
				],
				options,
			);
		}
		if ((await stat(output)).size > MAX_BYTES) return null;
		return await readFile(output);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

// A successful remux can still contain HEVC. Check the sample description
// instead of mistaking an MP4 compatibility brand for the actual video codec.
function isAvcMp4(data) {
	if (
		data?.toString("latin1", 4, 8) !== "ftyp" ||
		data.toString("latin1", 8, 12) === "qt  "
	)
		return false;
	const end = data.indexOf("mdat");
	const header = end < 0 ? data : data.subarray(0, end);
	for (
		let pos = header.indexOf("stsd");
		pos >= 0;
		pos = header.indexOf("stsd", pos + 4)
	) {
		if (header.toString("latin1", pos + 16, pos + 20) === "avc1") return true;
	}
	return false;
}

export async function normalizeQuickTimeVideo({
	attachment,
	content,
	fetchBuffer,
	logger,
	remux = remuxQuickTime,
}) {
	if (
		!content.video ||
		content.mimetype !== "video/quicktime" ||
		content.gifPlayback
	)
		return content;
	const asDocument = (document) => ({
		document,
		fileName: attachment.name,
		mimetype: content.mimetype,
	});
	if (attachment.size > MAX_BYTES) return asDocument(content.video);
	let bytes;
	let reason = "download";
	try {
		bytes = await loadAttachmentBuffer(attachment, {
			maxBytes: MAX_BYTES,
			accept: "video/*",
			// Share one media deadline across redirects. Public URL validation
			// and the byte limit still apply to every response.
			fetchBuffer: (url, options) =>
				fetchBuffer(url, {
					...options,
					signal: AbortSignal.timeout(60000),
				}),
		});
		reason = "input format";
		if (bytes?.toString("latin1", 4, 8) === "ftyp") {
			reason = "converter";
			const mp4 = await remux(bytes);
			reason = "output format";
			if (isAvcMp4(mp4))
				return { ...content, video: mp4, mimetype: "video/mp4" };
		}
	} catch (error) {
		if (error?.message === "Request timeout") reason = "download timeout";
		if (error?.code === "ENOENT") reason = "converter missing";
	}
	logger?.warn?.({ reason }, "Sending QuickTime video as a document.");
	return asDocument(bytes?.length ? bytes : content.video);
}
