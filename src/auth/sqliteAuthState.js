import { BufferJSON, initAuthCreds, proto } from "baileys";

import storage from "../storage.js";

const fixFileName = (file) => file?.replace(/\//g, "__")?.replace(/:/g, "-");
const toAuthFileKey = (type, id) => fixFileName(`${type}-${id}.json`);

const parseAuthJson = (raw) => JSON.parse(raw, BufferJSON.reviver);
const stringifyAuthJson = (value) => JSON.stringify(value, BufferJSON.replacer);

const useSQLiteAuthState = async () => {
	await storage.ensureInitialized();

	const credsRaw = await storage.getAuthCredsRaw();
	const creds = credsRaw ? parseAuthJson(credsRaw) : initAuthCreds();

	return {
		state: {
			creds,
			keys: {
				async *listIds(type) {
					const prefix = type + "-";
					for (const fileKey of await storage.listAuthFileKeys(prefix)) {
						if (
							!fileKey.endsWith(".json") ||
							(type === "sender-key" &&
								fileKey.startsWith("sender-key-memory-"))
						)
							continue;
						const id = fileKey.slice(prefix.length, -5);
						if (type === "sender-key") yield id.replaceAll("--", "::");
						else if (type === "app-state-sync-key")
							yield id.replaceAll("__", "/");
						else yield id;
					}
				},
				get: async (type, ids) => {
					const data = {};
					if (!Array.isArray(ids) || !ids.length) {
						return data;
					}

					const fileKeys = ids.map((id) => toAuthFileKey(type, id));
					const rows = await storage.getAuthKeysRaw(fileKeys);

					ids.forEach((id, idx) => {
						const fileKey = fileKeys[idx];
						const raw = rows[fileKey];
						let value = raw ? parseAuthJson(raw) : null;
						if (type === "app-state-sync-key" && value) {
							value = proto.Message.AppStateSyncKeyData.fromObject(value);
						}
						data[id] = value;
					});

					return data;
				},
				set: async (data) => {
					const toWrite = {};
					const toDelete = [];

					for (const category in data) {
						for (const id in data[category]) {
							const value = data[category][id];
							const fileKey = toAuthFileKey(category, id);
							if (value) {
								toWrite[fileKey] = stringifyAuthJson(value);
							} else {
								toDelete.push(fileKey);
							}
						}
					}

					await storage.updateAuthKeysRaw(toWrite, toDelete);
				},
			},
		},
		saveCreds: async () => {
			await storage.setAuthCredsRaw(stringifyAuthJson(creds));
		},
	};
};

export default useSQLiteAuthState;
