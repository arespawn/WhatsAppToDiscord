import dns from "node:dns";
import net from "node:net";
import { prepareWAMessageMedia } from "baileys";
import { parse } from "parse5";
import { Agent } from "undici";
import { getImageSharp } from "../imageLibs.js";
import state from "../state.js";

const LINK_PREVIEW_FETCH_TIMEOUT_MS = 3000;
const LINK_PREVIEW_MAX_REDIRECTS = 5;
const LINK_PREVIEW_FETCH_OPTS = { timeout: LINK_PREVIEW_FETCH_TIMEOUT_MS };
const LINK_PREVIEW_MAX_BYTES = 1024 * 1024;
const LINK_PREVIEW_THUMB_MAX_BYTES = 8 * 1024 * 1024;
const EXPLICIT_URL_REGEX = /<?https?:\/\/[^\s>]+>?/i;
const BARE_URL_REGEX =
	/(?:^|[\s<])((?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[\w\-./?%&=+#]*)?)(?=$|[\s>)\],.;!?])/i;
const TRAILING_PUNCTUATION_REGEX = /[)\],.;!?]+$/;
const normalizeHostname = (hostname = "") =>
	hostname.replace(/\.$/, "").toLowerCase();

const isHostnameEqualOrSubdomain = (hostname = "", domain = "") => {
	const normalizedHost = normalizeHostname(hostname);
	const normalizedDomain = normalizeHostname(domain);
	if (!normalizedHost || !normalizedDomain) return false;
	return (
		normalizedHost === normalizedDomain ||
		normalizedHost.endsWith(`.${normalizedDomain}`)
	);
};

const ipv4ToInt = (addr) => {
	const parts = String(addr).split(".");
	if (parts.length !== 4) return null;
	const bytes = parts.map((part) => Number(part));
	if (bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255))
		return null;
	return (bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3];
};

const isPrivateIPv4Int = (value) => {
	if (!Number.isInteger(value)) return true;
	const unsigned = value >>> 0;
	const first = unsigned >>> 24;
	const second = (unsigned >>> 16) & 0xff;

	if (first === 10) return true;
	if (first === 127) return true;
	if (first === 169 && second === 254) return true;
	if (first === 172 && second >= 16 && second <= 31) return true;
	if (first === 192 && second === 168) return true;
	if (first === 0) return true;
	return false;
};

const isBlockedIp = (address = "") => {
	const ipVersion = net.isIP(address);
	if (ipVersion === 4) {
		const asInt = ipv4ToInt(address);
		return isPrivateIPv4Int(asInt);
	}
	if (ipVersion === 6) {
		const normalized = address.toLowerCase();
		if (normalized === "::" || normalized === "::1") return true;
		if (normalized.startsWith("::ffff:")) {
			const tail = normalized.slice("::ffff:".length);
			if (net.isIP(tail) === 4) return isBlockedIp(tail);
		}

		if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true;

		if (
			normalized.startsWith("fe8") ||
			normalized.startsWith("fe9") ||
			normalized.startsWith("fea") ||
			normalized.startsWith("feb")
		)
			return true;

		if (normalized.startsWith("ff")) return true;
		return false;
	}
	return false;
};

const isBlockedHostname = (hostname = "") => {
	const normalized = normalizeHostname(hostname);
	if (!normalized) return true;
	if (normalized === "localhost" || normalized.endsWith(".localhost"))
		return true;
	return false;
};

const pickSafeLookupResult = (results = [], familyPreference) => {
	const filtered = results
		.filter((entry) => entry?.address && !isBlockedIp(entry.address))
		.filter((entry) =>
			familyPreference ? entry.family === familyPreference : true,
		);
	if (!filtered.length) return null;
	const ipv4 = filtered.find((entry) => entry.family === 4);
	return ipv4 || filtered[0];
};

const linkPreviewLookup = (hostname, options, callback) => {
	Promise.resolve()
		.then(async () => {
			const normalized = normalizeHostname(hostname);
			if (isBlockedHostname(normalized)) {
				throw new Error("Blocked hostname");
			}

			const ipVersion = net.isIP(normalized);
			const wantsAll = Boolean(options?.all);
			if (ipVersion) {
				if (isBlockedIp(normalized)) {
					throw new Error("Blocked IP address");
				}
				const entry = { address: normalized, family: ipVersion };
				return wantsAll ? [entry] : entry;
			}

			const family =
				options?.family === 4 || options?.family === 6
					? options.family
					: undefined;
			const results = await dns.promises.lookup(normalized, {
				all: true,
				verbatim: true,
			});
			const filtered = results
				.filter((entry) => entry?.address && !isBlockedIp(entry.address))
				.filter((entry) => (family ? entry.family === family : true));
			if (!filtered.length) {
				throw new Error("No public IPs resolved for host");
			}
			if (wantsAll) {
				return filtered;
			}
			const picked = pickSafeLookupResult(filtered);
			if (!picked) {
				throw new Error("No public IPs resolved for host");
			}
			return picked;
		})
		.then((picked) => {
			if (Array.isArray(picked)) {
				callback(null, picked);
				return;
			}
			callback(null, picked.address, picked.family);
		})
		.catch((err) => callback(err));
};

const linkPreviewDispatcher = new Agent({
	connect: { lookup: linkPreviewLookup },
});

const isSafeUrlForPreviewFetch = async (candidate) => {
	if (!candidate) return false;
	let url;
	try {
		url = new URL(candidate);
	} catch {
		return false;
	}
	if (!["http:", "https:"].includes(url.protocol)) return false;
	if (url.username || url.password) return false;
	const hostname = normalizeHostname(url.hostname);
	if (isBlockedHostname(hostname)) return false;

	const ipVersion = net.isIP(hostname);
	if (ipVersion) {
		return !isBlockedIp(hostname);
	}

	let results;
	try {
		results = await dns.promises.lookup(hostname, {
			all: true,
			verbatim: true,
		});
	} catch {
		return false;
	}
	if (!Array.isArray(results) || results.length === 0) return false;
	return results.every(
		(entry) => entry?.address && !isBlockedIp(entry.address),
	);
};

const readBodyWithLimit = async (body, maxBytes) => {
	if (!body || typeof body.getReader !== "function") {
		return Buffer.alloc(0);
	}
	const reader = body.getReader();
	const chunks = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength || value.length || 0;
			if (total > maxBytes) {
				const err = new Error("Response too large");
				err.code = "WA2DC_PREVIEW_TOO_LARGE";
				throw err;
			}
			chunks.push(Buffer.from(value));
		}
	} finally {
		try {
			await reader.cancel();
		} catch (err) {
			void err;
		}
	}
	return Buffer.concat(chunks, total);
};

const discardResponseBody = async (response) => {
	try {
		await response?.body?.cancel();
	} catch (err) {
		void err;
	}
};

const validatePreviewTargetUrl = (candidate = "") => {
	let url;
	try {
		url = new URL(candidate);
	} catch {
		throw new Error("Invalid URL");
	}
	if (!["http:", "https:"].includes(url.protocol)) {
		throw new Error("Unsupported URL protocol");
	}
	if (url.username || url.password) {
		throw new Error("Blocked URL credentials");
	}
	if (isBlockedHostname(url.hostname)) {
		throw new Error("Blocked hostname");
	}
	if (isBlockedIp(url.hostname)) {
		throw new Error("Blocked IP address");
	}
	return url;
};

const fetchPreviewResponse = async (
	url,
	{ maxBytes = LINK_PREVIEW_MAX_BYTES } = {},
) => {
	let currentUrl = url;
	let redirects = 0;
	const shouldFollowRedirect = createRedirectHandler();

	for (;;) {
		validatePreviewTargetUrl(currentUrl);
		const controller = new AbortController();
		const timeout = setTimeout(
			() => controller.abort(),
			LINK_PREVIEW_FETCH_TIMEOUT_MS,
		);
		try {
			const response = await fetch(currentUrl, {
				dispatcher: linkPreviewDispatcher,
				redirect: "manual",
				signal: controller.signal,
				headers: {
					"user-agent": "WA2DC-LinkPreview",
					accept:
						"text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
				},
			});

			const status = Number(response.status) || 0;
			if (status >= 300 && status < 400) {
				const locationHeader = response.headers.get("location") || "";
				await discardResponseBody(response);
				if (!locationHeader) {
					throw new Error("Redirect without location");
				}
				if (redirects >= LINK_PREVIEW_MAX_REDIRECTS) {
					throw new Error("Too many redirects");
				}
				const forwardedUrl = new URL(locationHeader, currentUrl).toString();
				if (!shouldFollowRedirect(currentUrl, forwardedUrl)) {
					throw new Error("Redirect blocked");
				}
				currentUrl = forwardedUrl;
				redirects += 1;
				continue;
			}

			if (status < 200 || status >= 300) {
				await discardResponseBody(response);
				throw new Error(`Unexpected status ${status}`);
			}

			const headers = {};
			response.headers.forEach((value, key) => {
				headers[String(key).toLowerCase()] = value;
			});

			const contentLength = Number(headers["content-length"]);
			if (Number.isFinite(contentLength) && contentLength > maxBytes) {
				await discardResponseBody(response);
				const err = new Error("Response too large");
				err.code = "WA2DC_PREVIEW_TOO_LARGE";
				throw err;
			}

			let data = "";
			const contentType = headers["content-type"] || "";
			const treatAsText =
				!contentType ||
				/^text\//i.test(contentType) ||
				/html|xml|json/i.test(contentType);
			if (treatAsText) {
				const buffer = await readBodyWithLimit(response.body, maxBytes);
				data = buffer.toString("utf8");
			} else {
				await discardResponseBody(response);
			}

			return {
				url: currentUrl,
				headers,
				data,
			};
		} catch (err) {
			if (err?.name === "AbortError" || err?.code === "ABORT_ERR") {
				throw new Error("Request timeout");
			}
			throw err;
		} finally {
			clearTimeout(timeout);
		}
	}
};

const fetchPreviewBuffer = async (
	url,
	{
		maxBytes = LINK_PREVIEW_THUMB_MAX_BYTES,
		accept = "image/*,*/*;q=0.8",
		signal,
	} = {},
) => {
	let currentUrl = url;
	let redirects = 0;

	for (;;) {
		validatePreviewTargetUrl(currentUrl);
		try {
			const response = await fetch(currentUrl, {
				dispatcher: linkPreviewDispatcher,
				redirect: "manual",
				signal: signal ?? AbortSignal.timeout(LINK_PREVIEW_FETCH_TIMEOUT_MS),
				headers: {
					"user-agent": "WA2DC-LinkPreview",
					accept,
				},
			});

			const status = Number(response.status) || 0;
			if (status >= 300 && status < 400) {
				const locationHeader = response.headers.get("location") || "";
				await discardResponseBody(response);
				if (!locationHeader) {
					throw new Error("Redirect without location");
				}
				if (redirects >= LINK_PREVIEW_MAX_REDIRECTS) {
					throw new Error("Too many redirects");
				}
				currentUrl = new URL(locationHeader, currentUrl).toString();
				redirects += 1;
				continue;
			}

			if (status < 200 || status >= 300) {
				await discardResponseBody(response);
				throw new Error(`Unexpected status ${status}`);
			}

			const headers = {};
			response.headers.forEach((value, key) => {
				headers[String(key).toLowerCase()] = value;
			});

			const contentLength = Number(headers["content-length"]);
			if (Number.isFinite(contentLength) && contentLength > maxBytes) {
				await discardResponseBody(response);
				const err = new Error("Response too large");
				err.code = "WA2DC_PREVIEW_TOO_LARGE";
				throw err;
			}

			const buffer = await readBodyWithLimit(response.body, maxBytes);
			return { url: currentUrl, headers, buffer };
		} catch (err) {
			if (
				err?.name === "TimeoutError" ||
				err?.name === "AbortError" ||
				err?.code === "ABORT_ERR"
			) {
				throw new Error("Request timeout");
			}
			throw err;
		}
	}
};

const stripUrlDelimiters = (value = "") => value.replace(/^<+|>+$/g, "");
const stripTrailingPunctuation = (value = "") =>
	value.replace(TRAILING_PUNCTUATION_REGEX, "");

const extractUrlCandidate = (text = "") => {
	if (!text) {
		return null;
	}
	const explicitMatch = text.match(EXPLICIT_URL_REGEX);
	if (explicitMatch) {
		return stripTrailingPunctuation(stripUrlDelimiters(explicitMatch[0]));
	}
	const bareMatch = text.match(BARE_URL_REGEX);
	if (bareMatch) {
		return stripTrailingPunctuation(bareMatch[1] || "");
	}
	return null;
};

const replaceFirstInstance = (text, search, replacement) => {
	if (!text || !search) {
		return text;
	}
	const index = text.indexOf(search);
	if (index === -1) {
		return text;
	}
	return `${text.slice(0, index)}${replacement}${text.slice(index + search.length)}`;
};

const normalizePreviewUrl = (value = "") => {
	const trimmed = stripTrailingPunctuation(stripUrlDelimiters(value).trim());
	if (!trimmed) {
		return null;
	}
	const hasScheme = /^[a-z]+:/i.test(trimmed);
	const candidate = hasScheme ? trimmed : `https://${trimmed}`;
	try {
		const url = new URL(candidate);
		if (!["http:", "https:"].includes(url.protocol)) {
			return null;
		}
		return url.toString();
	} catch {
		return null;
	}
};

const hostWithoutWww = (hostname = "") => hostname.replace(/^www\./, "");

const createRedirectHandler = () => {
	let redirects = 0;
	return (baseURL, forwardedURL) => {
		if (redirects >= LINK_PREVIEW_MAX_REDIRECTS) {
			return false;
		}
		try {
			const baseHost = hostWithoutWww(new URL(baseURL).hostname || "");
			const forwardedHost = hostWithoutWww(
				new URL(forwardedURL).hostname || "",
			);
			if (baseHost && forwardedHost && baseHost === forwardedHost) {
				redirects += 1;
				return true;
			}
		} catch (err) {
			void err;
		}
		return false;
	};
};

const buildHighQualityThumbnail = async (
	imageUrl,
	uploadImage,
	fetchOpts = {},
) => {
	if (typeof uploadImage !== "function" || !imageUrl) {
		return {};
	}
	const safeToFetch = await isSafeUrlForPreviewFetch(imageUrl).catch(
		() => false,
	);
	if (!safeToFetch) {
		state.logger?.warn(
			{ imageUrl },
			"Blocked link preview thumbnail fetch (SSRF protection)",
		);
		return {};
	}
	try {
		const { buffer } = await fetchPreviewBuffer(imageUrl, {
			maxBytes: LINK_PREVIEW_THUMB_MAX_BYTES,
			accept: "image/*,*/*;q=0.8",
		});

		let jpegThumbnail;
		try {
			const sharp = await getImageSharp();
			if (sharp) {
				jpegThumbnail = await sharp(buffer, { animated: true })
					.resize({ width: 192, fit: "inside", withoutEnlargement: true })
					.jpeg({ quality: 50 })
					.toBuffer();
			}
		} catch (err) {
			state.logger?.debug?.(
				{ err },
				"Failed to generate link preview jpegThumbnail",
			);
		}

		const { imageMessage } = await prepareWAMessageMedia(
			{ image: buffer },
			{
				upload: uploadImage,
				mediaTypeOverride: "thumbnail-link",
				options: fetchOpts,
			},
		);
		if (!imageMessage) {
			return {};
		}
		if (!jpegThumbnail && imageMessage.jpegThumbnail) {
			jpegThumbnail = Buffer.from(imageMessage.jpegThumbnail);
		}
		return {
			jpegThumbnail,
			highQualityThumbnail: imageMessage,
		};
	} catch (err) {
		state.logger?.warn(
			{ err, imageUrl },
			"Failed to upload high quality thumbnail for preview",
		);
		return {};
	}
};

// Parse the bounded response locally. Walk iteratively so nested markup
// cannot exhaust the JS call stack. Only resolve a thumbnail we can use.
function readPreview({ url, data, headers }) {
	if (!data || /^application\/(?!xhtml)/i.test(headers["content-type"] ?? ""))
		return { url };
	const stack = [parse(data)];
	const meta = new Map();
	let title;
	const openGraph = [];
	const linked = [];
	const inline = [];
	while (stack.length) {
		const node = stack.pop();
		const children = node.childNodes ?? [];
		for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
		if (node.tagName === "title" && node.parentNode?.tagName === "head") {
			title ??= children
				.map((child) => child.value ?? "")
				.join("")
				.trim();
		}
		if (!["meta", "link", "img"].includes(node.tagName)) continue;
		const attr = Object.fromEntries(
			node.attrs.map(({ name, value }) => [name, value.trim()]),
		);
		if (node.tagName === "meta" && attr.content) {
			const key = (attr.property || attr.name)?.toLowerCase();
			if (key === "og:image") openGraph.push(attr.content);
			else if (
				["og:title", "og:description", "description"].includes(key) &&
				!meta.has(key)
			)
				meta.set(key, attr.content);
		} else if (node.tagName === "link" && attr.rel === "image_src" && attr.href)
			linked.push(attr.href);
		else if (node.tagName === "img" && attr.src) inline.push(attr.src);
	}
	return {
		url,
		title: meta.get("og:title") || title,
		description: meta.get("description") || meta.get("og:description"),
		images: [openGraph, linked, inline].find((group) => group.length),
	};
}

const buildLinkPreviewInfo = async (text, { uploadImage, logger } = {}) => {
	const matchedText = extractUrlCandidate(text);
	if (!matchedText) {
		return undefined;
	}
	const normalizedUrl = normalizePreviewUrl(matchedText);
	if (!normalizedUrl) {
		return undefined;
	}

	let preview;
	try {
		const response = await fetchPreviewResponse(normalizedUrl);
		preview = readPreview(response);
	} catch (err) {
		logger?.warn({ err, url: normalizedUrl }, "Failed to fetch link preview");
		return undefined;
	}

	const urlInfo = {
		"canonical-url": preview.url || normalizedUrl,
		"matched-text": matchedText,
	};

	if (preview.title) {
		urlInfo.title = preview.title;
	}
	if (preview.description) {
		urlInfo.description = preview.description;
	}

	let firstImage;
	for (const candidate of preview.images ?? []) {
		try {
			firstImage = validatePreviewTargetUrl(
				new URL(candidate, preview.url).href,
			).href;
			break;
		} catch {
			// A bad thumbnail must not discard the page title or later candidates.
		}
	}
	if (firstImage) {
		urlInfo.originalThumbnailUrl = firstImage;
		if (typeof uploadImage === "function") {
			const { jpegThumbnail, highQualityThumbnail } =
				await buildHighQualityThumbnail(
					firstImage,
					uploadImage,
					LINK_PREVIEW_FETCH_OPTS,
				);
			if (jpegThumbnail) {
				urlInfo.jpegThumbnail = jpegThumbnail;
			}
			if (highQualityThumbnail) {
				urlInfo.highQualityThumbnail = highQualityThumbnail;
			}
		}
	}

	return urlInfo;
};

export {
	buildLinkPreviewInfo,
	extractUrlCandidate,
	fetchPreviewBuffer,
	isHostnameEqualOrSubdomain,
	normalizeHostname,
	normalizePreviewUrl,
	replaceFirstInstance,
};
