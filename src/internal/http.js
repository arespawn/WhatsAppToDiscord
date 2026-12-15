import fs from "node:fs";
import { pipeline } from "node:stream/promises";
import state from "../state.js";
import { fetchPreviewBuffer } from "./preview.js";

const requests = {
	async fetchJson(url, options) {
		return fetch(url, options)
			.then((resp) => {
				if (!resp.ok) {
					throw Object.assign(
						new Error(`Request failed with HTTP ${resp.status}: ${url}`),
						{ status: resp.status },
					);
				}
				return resp.json();
			})
			.then((result) => ({ result }))
			.catch((error) => {
				state.logger?.error(error);
				return { error };
			});
	},

	async fetchBuffer(url, options) {
		return fetch(url, options)
			.then((resp) => {
				if (!resp.ok) {
					throw Object.assign(
						new Error(`Request failed with HTTP ${resp.status}: ${url}`),
						{ status: resp.status },
					);
				}
				return resp.arrayBuffer();
			})
			.then((buffer) => Buffer.from(buffer))
			.then((result) => ({ result }))
			.catch((error) => {
				state.logger?.error(error);
				return { error };
			});
	},

	async fetchPublicBuffer(url, options) {
		return fetchPreviewBuffer(url, options);
	},

	async downloadFile(path, url, options) {
		const readable = await fetch(url, options)
			.then((resp) => {
				if (!resp.ok) {
					throw Object.assign(
						new Error(`Request failed with HTTP ${resp.status}: ${url}`),
						{ status: resp.status },
					);
				}
				return resp.body;
			})
			.catch((error) => {
				state.logger?.error(error);
				return null;
			});
		if (readable == null) return false;

		return pipeline(readable, fs.createWriteStream(path))
			.then(() => true)
			.catch((error) => {
				state.logger?.error(error);
				return false;
			});
	},
};

export { requests };
