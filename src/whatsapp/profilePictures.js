// Weak ownership isolates reconnects. A newer contact update replaces even a
// pending entry, so a late reply can only change its own discarded entry.
const sockets = new WeakMap();
const limit = 1024;
const retryMs = 60_000;

export function cachedPicture(client, jid) {
	const entry = sockets.get(client)?.get(jid);
	return entry?.url;
}

export function profilePicture(client, jid, { refresh = false } = {}) {
	if (!client || !jid) return null;
	let pictures = sockets.get(client);
	if (!pictures) {
		pictures = new Map();
		sockets.set(client, pictures);
	}
	const previous = pictures.get(jid);
	pictures.delete(jid);
	if (!refresh && previous && previous.expires > Date.now()) {
		pictures.set(jid, previous);
		return previous.pending ?? previous.url;
	}
	const entry = { expires: Infinity };
	pictures.set(jid, entry);
	if (pictures.size > limit) pictures.delete(pictures.keys().next().value);
	entry.pending = Promise.resolve()
		.then(() => client.profilePictureUrl(jid, "preview"))
		.catch(() => null)
		.then((url) => {
			entry.pending = null;
			entry.url = url ?? null;
			if (!url) entry.expires = Date.now() + retryMs;
			return entry.url;
		});
	return entry.pending;
}
