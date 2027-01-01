import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { extensionToMime } from "../discord/media.js";
import state from "../state.js";
import storage from "../storage.js";
import { downloadWhatsAppMedia } from "../whatsapp/attachments.js";
import { sanitizePathSegment } from "./filenames.js";

const DOWNLOAD_TOKEN_VERSION = 1;
const coercePositiveInt = (value) => {
	const number = Number(value);
	if (!Number.isFinite(number) || number <= 0) return null;
	return Math.floor(number);
};

const safeTimingEqual = (a, b) => {
	if (typeof a !== "string" || typeof b !== "string") return false;
	const aBuf = Buffer.from(a, "utf8");
	const bBuf = Buffer.from(b, "utf8");
	if (aBuf.length !== bBuf.length) return false;
	return crypto.timingSafeEqual(aBuf, bBuf);
};

const getDownloadServerSecretKey = () => {
	const secret = state.settings?.LocalDownloadServerSecret;
	if (typeof secret !== "string" || !secret) return null;
	try {
		return Buffer.from(secret, "base64url");
	} catch {
		return null;
	}
};

const ensureDownloadServerSecret = () => {
	const existing = getDownloadServerSecretKey();
	if (existing) return existing;
	const secret = crypto.randomBytes(32).toString("base64url");
	state.settings.LocalDownloadServerSecret = secret;
	storage.saveSettings?.().catch(() => {});
	return Buffer.from(secret, "base64url");
};

const signDownloadTokenPayload = (payloadBase64) => {
	const secretKey = getDownloadServerSecretKey();
	if (!secretKey) return null;
	return crypto
		.createHmac("sha256", secretKey)
		.update(payloadBase64)
		.digest("base64url");
};

const buildDownloadToken = (fileName) => {
	const secretKey = ensureDownloadServerSecret();
	const ttl = coercePositiveInt(state.settings?.LocalDownloadLinkTTLSeconds);
	const now = Math.floor(Date.now() / 1000);
	const payload = { v: DOWNLOAD_TOKEN_VERSION, f: fileName };
	if (ttl) {
		payload.e = now + ttl;
	}
	const payloadBase64 = Buffer.from(JSON.stringify(payload), "utf8").toString(
		"base64url",
	);
	const signature = crypto
		.createHmac("sha256", secretKey)
		.update(payloadBase64)
		.digest("base64url");
	return `${payloadBase64}.${signature}`;
};

const verifyDownloadToken = (token) => {
	if (typeof token !== "string" || !token) return null;
	const parts = token.split(".");
	if (parts.length !== 2) return null;
	const [payloadBase64, signature] = parts;
	if (!payloadBase64 || !signature) return null;
	const expected = signDownloadTokenPayload(payloadBase64);
	if (!expected || !safeTimingEqual(expected, signature)) return null;
	let payload;
	try {
		payload = JSON.parse(
			Buffer.from(payloadBase64, "base64url").toString("utf8"),
		);
	} catch {
		return null;
	}
	if (!payload || payload.v !== DOWNLOAD_TOKEN_VERSION) return null;
	if (typeof payload.f !== "string" || !payload.f) return null;
	const now = Math.floor(Date.now() / 1000);
	if (payload.e != null) {
		const exp = Number(payload.e);
		if (!Number.isFinite(exp)) return null;
		if (now > exp) return { ...payload, expired: true };
	}
	return payload;
};

function ensureDownloadServer() {
	if (!state.settings.LocalDownloadServer || ensureDownloadServer.server)
		return;

	const bindHost = state.settings.LocalDownloadServerBindHost || "0.0.0.0";

	const handler = (req, res) => {
		void (async () => {
			res.setHeader("Cache-Control", "private, no-store, max-age=0");
			res.setHeader("X-Content-Type-Options", "nosniff");

			if (req.method !== "GET" && req.method !== "HEAD") {
				res.writeHead(405, { Allow: "GET, HEAD" });
				res.end("Method not allowed");
				return;
			}

			const requestUrl = new URL(req.url, "http://localhost");
			const segments = requestUrl.pathname.split("/").filter(Boolean);
			const token = segments[0] || "";
			const verification = verifyDownloadToken(token);
			if (!verification || verification.expired) {
				res.writeHead(404);
				res.end("Not found");
				return;
			}
			const resolvedDownloadDir = path.resolve(state.settings.DownloadDir);
			const fileName = sanitizePathSegment(verification.f, "file");
			const filePath = path.resolve(resolvedDownloadDir, fileName);
			const relative = path.relative(resolvedDownloadDir, filePath);
			if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
				res.writeHead(404);
				res.end("Not found");
				return;
			}
			let stat;
			try {
				stat = await fs.promises.stat(filePath);
			} catch {
				res.writeHead(404);
				res.end("Not found");
				return;
			}
			if (!stat.isFile()) {
				res.writeHead(404);
				res.end("Not found");
				return;
			}

			const ext = path.extname(fileName).replace(/^\./, "").toLowerCase();
			const mime = extensionToMime(ext);
			res.setHeader("Content-Type", mime);
			res.setHeader(
				"Content-Disposition",
				`attachment; filename="${fileName}"`,
			);
			res.setHeader("Accept-Ranges", "bytes");

			const totalSize = stat.size;
			const rangeHeader =
				typeof req.headers.range === "string" ? req.headers.range : "";
			const rangeMatch = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
			const wantsRange = Boolean(rangeHeader);
			if (wantsRange && !rangeMatch) {
				res.writeHead(416, { "Content-Range": `bytes */${totalSize}` });
				res.end();
				return;
			}

			let start = 0;
			let end = totalSize - 1;
			let status = 200;

			if (rangeMatch) {
				const startRaw = rangeMatch[1];
				const endRaw = rangeMatch[2];
				const startNum = startRaw ? Number.parseInt(startRaw, 10) : null;
				const endNum = endRaw ? Number.parseInt(endRaw, 10) : null;

				if (startNum == null && endNum == null) {
					res.writeHead(416, { "Content-Range": `bytes */${totalSize}` });
					res.end();
					return;
				}

				if (startNum == null) {
					const suffixLength = endNum;
					if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
						res.writeHead(416, { "Content-Range": `bytes */${totalSize}` });
						res.end();
						return;
					}
					start = Math.max(totalSize - suffixLength, 0);
					end = totalSize - 1;
				} else {
					start = startNum;
					end = endNum == null ? totalSize - 1 : endNum;
					if (end >= totalSize) {
						end = totalSize - 1;
					}
				}

				if (
					!Number.isFinite(start) ||
					!Number.isFinite(end) ||
					start < 0 ||
					start >= totalSize ||
					end < start
				) {
					res.writeHead(416, { "Content-Range": `bytes */${totalSize}` });
					res.end();
					return;
				}

				status = 206;
				res.setHeader("Content-Range", `bytes ${start}-${end}/${totalSize}`);
			}

			const contentLength = end - start + 1;
			res.setHeader("Content-Length", String(contentLength));
			res.writeHead(status);
			if (req.method === "HEAD") {
				res.end();
				return;
			}

			const stream = fs.createReadStream(
				filePath,
				status === 206 ? { start, end } : undefined,
			);
			stream.on("error", () => {
				res.destroy();
			});
			stream.pipe(res);
		})().catch(() => {
			res.writeHead(500);
			res.end("Error");
		});
	};

	const handleServerError = (err) => {
		state.logger?.error(err);
		ensureDownloadServer.server = null;
	};

	try {
		const shouldUseHttps =
			state.settings.UseHttps &&
			state.settings.HttpsKeyPath &&
			state.settings.HttpsCertPath &&
			fs.existsSync(state.settings.HttpsKeyPath) &&
			fs.existsSync(state.settings.HttpsCertPath);

		if (shouldUseHttps) {
			const options = {
				key: fs.readFileSync(state.settings.HttpsKeyPath),
				cert: fs.readFileSync(state.settings.HttpsCertPath),
			};
			ensureDownloadServer.server = https.createServer(options, handler);
			ensureDownloadServer.protocol = "https";
		} else {
			ensureDownloadServer.server = http.createServer(handler);
			ensureDownloadServer.protocol = "http";
		}

		ensureDownloadServer.server.on("error", handleServerError);
		ensureDownloadServer.server.listen(
			state.settings.LocalDownloadServerPort,
			bindHost,
		);
	} catch (err) {
		handleServerError(err);
	}
}

function stopDownloadServer() {
	if (ensureDownloadServer.server) {
		ensureDownloadServer.server.close();
		ensureDownloadServer.server = null;
		ensureDownloadServer.protocol = null;
	}
}

async function publishDownload(pending, destination) {
	try {
		await fs.promises.link(pending, destination);
	} catch (error) {
		// Some removable drives and network shares cannot create hard links.
		if (!["ENOTSUP", "EOPNOTSUPP", "EPERM", "ENOSYS"].includes(error.code))
			throw error;
		await fs.promises.copyFile(
			pending,
			destination,
			fs.constants.COPYFILE_EXCL,
		);
	}
}

const downloads = {
	async findAvailableName(dir, fileName) {
		const safeName = sanitizePathSegment(fileName, "file");
		const parsed = path.parse(safeName);
		const baseName = parsed.name || "file";
		const ext = parsed.ext || "";

		let counter = 0;
		for (;;) {
			const suffix = counter === 0 ? "" : `-${counter}`;
			const candidate = `${baseName}${suffix}${ext}`;
			const absPath = path.resolve(dir, candidate);
			try {
				await fs.promises.lstat(absPath);
				counter += 1;
			} catch (err) {
				if (err?.code === "ENOENT") {
					return [absPath, candidate];
				}
				throw err;
			}
		}
	},
	async pruneDownloadsDir(ignorePath) {
		const limitGB = Number(state.settings.DownloadDirLimitGB) || 0;
		const maxAgeDays = Number(state.settings.DownloadDirMaxAgeDays) || 0;
		const minFreeGB = Number(state.settings.DownloadDirMinFreeGB) || 0;

		const limitBytes = limitGB > 0 ? limitGB * 1024 * 1024 * 1024 : null;
		const maxAgeMs = maxAgeDays > 0 ? maxAgeDays * 24 * 60 * 60 * 1000 : null;
		const minFreeBytes = minFreeGB > 0 ? minFreeGB * 1024 * 1024 * 1024 : null;

		if (!limitBytes && !maxAgeMs && !minFreeBytes) return;

		const resolvedDownloadDir = path.resolve(state.settings.DownloadDir);
		const resolvedIgnorePath = ignorePath ? path.resolve(ignorePath) : null;
		let entries;
		try {
			entries = await fs.promises.readdir(state.settings.DownloadDir);
		} catch {
			return;
		}
		const files = [];
		for (let offset = 0; offset < entries.length; offset += 32) {
			const batch = await Promise.all(
				entries.slice(offset, offset + 32).map(async (name) => {
					const filePath = path.resolve(resolvedDownloadDir, name);
					try {
						const stat = await fs.promises.stat(filePath);
						if (!stat.isFile()) return null;
						return { filePath, mtime: stat.mtimeMs, size: stat.size };
					} catch {
						return null;
					}
				}),
			);
			files.push(...batch);
		}
		let validFiles = files.filter(Boolean).sort((a, b) => a.mtime - b.mtime);

		const deleteFile = async (file) => {
			if (!file?.filePath) return false;
			if (resolvedIgnorePath && file.filePath === resolvedIgnorePath)
				return false;
			try {
				await fs.promises.unlink(file.filePath);
				return true;
			} catch {
				return false;
			}
		};

		if (maxAgeMs) {
			const cutoff = Date.now() - maxAgeMs;
			const remaining = [];
			for (const file of validFiles) {
				if (file.mtime >= cutoff) {
					remaining.push(file);
					continue;
				}

				const deleted = await deleteFile(file);
				if (!deleted) {
					remaining.push(file);
				}
			}
			validFiles = remaining;
		}

		if (limitBytes) {
			let total = validFiles.reduce((sum, f) => sum + f.size, 0);
			const remaining = [];
			for (const file of validFiles) {
				if (total <= limitBytes) {
					remaining.push(file);
					continue;
				}

				const deleted = await deleteFile(file);
				if (deleted) {
					total -= file.size;
				} else {
					remaining.push(file);
				}
			}
			validFiles = remaining;
		}

		if (minFreeBytes) {
			let freeBytes = null;
			try {
				const statfs = await fs.promises.statfs(resolvedDownloadDir);
				const bavail = Number(statfs?.bavail);
				const bsize = Number(statfs?.bsize);
				if (Number.isFinite(bavail) && Number.isFinite(bsize)) {
					freeBytes = bavail * bsize;
				}
			} catch {
				freeBytes = null;
			}

			if (freeBytes != null && freeBytes < minFreeBytes) {
				const remaining = [];
				for (const file of validFiles) {
					if (freeBytes >= minFreeBytes) {
						remaining.push(file);
						continue;
					}

					const deleted = await deleteFile(file);
					if (deleted) {
						freeBytes += file.size;
					} else {
						remaining.push(file);
					}
				}
				validFiles = remaining;
			}
		}
	},
	async downloadLargeFile(file) {
		await fs.promises.mkdir(state.settings.DownloadDir, {
			recursive: true,
			mode: 0o700,
		});
		// Publish only after the stream has flushed (including the newsletter
		// digest check). A private subdirectory also keeps pruning away.
		const dir = state.settings.DownloadDir;
		const staging = await fs.promises.mkdtemp(path.join(dir, ".wa2dc-"));
		const pending = path.join(staging, "pending");
		let absPath, fileName;
		try {
			const output = () =>
				fs.createWriteStream(pending, { flags: "wx", mode: 0o600 });
			if (file.downloadCtx) {
				const limit = file.declaredSize;
				if (!Number.isSafeInteger(limit) || limit <= 0)
					throw new Error("Invalid WhatsApp media length");
				const signal = AbortSignal.timeout(60_000);
				const source = await downloadWhatsAppMedia(file, { signal });
				await pipeline(
					source,
					async function* checkSize(chunks) {
						let bytes = 0;
						for await (const chunk of chunks) {
							bytes += chunk.byteLength;
							if (bytes > limit)
								throw new Error("WhatsApp media exceeds declared size");
							yield chunk;
						}
						if (bytes !== limit) throw new Error("Incomplete WhatsApp media");
					},
					output(),
					{ signal },
				);
			} else if (typeof file.attachment?.pipe === "function") {
				await pipeline(file.attachment, output());
			} else {
				await fs.promises.writeFile(pending, file.attachment, {
					flag: "wx",
					mode: 0o600,
				});
			}
			for (;;) {
				[absPath, fileName] = await this.findAvailableName(dir, file.name);
				try {
					await publishDownload(pending, absPath);
					break;
				} catch (error) {
					if (error.code !== "EEXIST") throw error;
				}
			}
		} catch (error) {
			state.logger?.error?.(
				{ code: error?.code },
				"Failed to download WhatsApp media",
			);
			return "\nWA2DC Attention: Failed to download attachment from WhatsApp. Please check WhatsApp or try again.";
		} finally {
			await fs.promises.rm(staging, { recursive: true, force: true });
		}
		await this.pruneDownloadsDir(absPath);
		let url;
		if (state.settings.LocalDownloadServer) {
			ensureDownloadServer();
			const server = ensureDownloadServer.server;
			if (!server) {
				url = pathToFileURL(absPath).href;
			} else {
				const token = buildDownloadToken(fileName);
				const configuredHost =
					typeof state.settings.LocalDownloadServerHost === "string"
						? state.settings.LocalDownloadServerHost.trim()
						: "";
				const publicHost =
					configuredHost && !["0.0.0.0", "::"].includes(configuredHost)
						? configuredHost
						: "localhost";
				const hostForUrl =
					publicHost.includes(":") && !publicHost.startsWith("[")
						? `[${publicHost}]`
						: publicHost;
				const address = server.listening ? server.address() : null;
				const port =
					state.settings.LocalDownloadServerPort === 0 &&
					address &&
					typeof address === "object"
						? address.port
						: state.settings.LocalDownloadServerPort;
				const protocol = ensureDownloadServer.protocol || "http";
				url = `${protocol}://${hostForUrl}:${port}/${token}/${encodeURIComponent(fileName)}`;
			}
		} else {
			url = pathToFileURL(absPath).href;
		}
		return this.formatDownloadMessage(
			absPath,
			path.resolve(state.settings.DownloadDir),
			fileName,
			url,
		);
	},
	formatDownloadMessage(absPath, resolvedDownloadDir, fileName, url) {
		return state.settings.LocalDownloadMessage.replaceAll("{abs}", absPath)
			.replaceAll("{resolvedDownloadDir}", resolvedDownloadDir)
			.replaceAll("{downloadDir}", state.settings.DownloadDir)
			.replaceAll("{fileName}", fileName)
			.replaceAll("{url}", url);
	},
};

export { downloads, ensureDownloadServer, stopDownloadServer };
