import {
	addresses,
	decodeRow,
	direction,
	encodeRow,
	expiration,
	lookup,
	putRow,
	week,
} from "./persistence/messageCodec.js";
import db from "./persistence/sqliteStore.js";

const maxEntries = 10000;
const stamp = () => Math.floor(Date.now() / 1000);
const valid = (key) => key?.remoteJid && key.id;
function toKey({ chat, id, direction }) {
	return {
		remoteJid: chat,
		id,
		fromMe: direction < 0 ? undefined : !!direction,
	};
}
function indexes() {
	if (db._messageState?.connection === db._db) return db._messageState;
	const state = {
		connection: db._db,
		rows: new Map(),
		aliases: new Map(),
		removed: new Map(),
		sent: new Map(),
	};
	for (const item of db
		._prepare(
			"SELECT a.*,m.expires_at FROM wa2dc_message_aliases a JOIN wa2dc_messages m USING(cache_key) WHERE m.expires_at>? ORDER BY m.updated_at,m.rowid",
		)
		.iterate(Date.now())) {
		let row = state.rows.get(item.cache_key);
		if (!row) {
			row = {
				id: item.cache_key,
				keys: [],
				timestamp: item.stamp,
				starred: !!item.starred,
				expiry: item.expires_at,
			};
			state.rows.set(row.id, row);
		}
		const key = toKey(item);
		row.keys.push(key);
		state.aliases.set(lookup(key), row);
	}
	for (const item of db
		._prepare("SELECT * FROM wa2dc_deletions WHERE expires>?")
		.iterate(Date.now()))
		state.removed.set(lookup(toKey(item)), item);
	db._messageState = state;
	return state;
}
function unlink(index, row) {
	index.rows.delete(row.id);
	for (const key of row.keys) index.aliases.delete(lookup(key));
	row.pending = null;
}
function matches(index, key) {
	const options =
		direction(key) === -1 ? [true, false, undefined] : [key.fromMe];
	return options
		.map((fromMe) => index.aliases.get(lookup({ ...key, fromMe })))
		.filter(Boolean);
}
function denied(index, key, timestamp, starred) {
	const tombstone = (k) => {
		const item = index.removed.get(lookup(k));
		return item?.expires > Date.now() ? item.cutoff : 0;
	};
	if (tombstone(key) || tombstone({ ...key, fromMe: undefined })) return true;
	if (!timestamp) return false;
	const cutoff = (keep) =>
		tombstone({ remoteJid: key.remoteJid, id: "", fromMe: keep });
	return timestamp <= cutoff(false) || (!starred && timestamp <= cutoff(true));
}
function removeRows(ids) {
	const stmt = db._prepare("DELETE FROM wa2dc_messages WHERE cache_key=?");
	for (const id of ids) stmt.run(id);
}
function prune(index) {
	const now = Date.now();
	for (const [id, item] of index.removed)
		if (item.expires <= now) index.removed.delete(id);
	for (const [id, item] of index.sent)
		if (item.timestamp * 1000 + week <= now) index.sent.delete(id);
	for (const row of index.rows.values())
		if (row.expiry <= now) unlink(index, row);
	db.write(() =>
		db.transaction(() => {
			db._prepare("DELETE FROM wa2dc_deletions WHERE expires<=?").run(now);
			db.pruneMessageStore(maxEntries);
		}),
	);
}
function purge(index, rows, keys, range) {
	const ids = [];
	const markers = [];
	const remember = (key, until) => {
		const id = lookup(key);
		const item = {
			key,
			cutoff: Math.max(index.removed.get(id)?.cutoff ?? 0, until),
			expires: Date.now() + week,
		};
		index.removed.set(id, item);
		markers.push(item);
	};
	const all = new Map();
	for (const row of rows) {
		ids.push(row.id);
		keys.push(...row.keys);
		unlink(index, row);
	}
	for (const key of keys) {
		const id = lookup(key);
		index.sent.delete(id);
		all.set(id, key);
	}
	for (const key of all.values()) remember(key, stamp());
	if (range) remember(range.key, range.cutoff);
	db.write(() =>
		db.transaction(() => {
			removeRows(ids);
			const statement = db._prepare(
				"INSERT OR REPLACE INTO wa2dc_deletions(chat,id,direction,cutoff,expires) VALUES(?,?,?,?,?)",
			);
			for (const { key, cutoff, expires } of markers)
				statement.run(
					key.remoteJid,
					String(key.id),
					direction(key),
					cutoff,
					expires,
				);
		}),
	);
	return [...all.values()];
}

const store = {
	cache: { clear: () => store.clear() },
	isDeleted(key) {
		if (!db.isReady() || !valid(key)) return false;
		const index = indexes();
		const row = matches(index, key)[0];
		return denied(
			index,
			key,
			Number(key.messageTimestamp) || row?.timestamp,
			row?.starred,
		);
	},
	get(key) {
		if (!valid(key) || !db.isReady()) return null;
		const index = indexes();
		const rows = matches(index, key).filter((row) => row.expiry > Date.now());
		if (rows.length !== 1) return null;
		const row = rows[0];
		if (denied(index, key, row.timestamp, row.starred)) return null;
		try {
			const raw = row.pending ?? db.getMessageStore(row.id)?.value;
			if (!raw) return null;
			const msg = decodeRow(raw);
			if (
				lookup(msg.key) !== row.id ||
				expiration(msg, row.expiry) <= Date.now()
			)
				return null;
			return msg;
		} catch {
			return null;
		}
	},
	set(msg, { preserveExpiry = false, deadline = Infinity } = {}) {
		const key = msg?.key;
		if (!valid(key)) return null;
		const index = indexes();
		const keys = addresses(msg);
		const id = lookup(key);
		const previous = index.aliases.get(id);
		if (preserveExpiry && !previous) return null;
		const now = Date.now();
		const timestamp =
			Number(msg.messageTimestamp) || previous?.timestamp || stamp();
		const starred = !!msg.starred;
		const sent = index.sent.get(id);
		const expiry = expiration(
			msg,
			Math.min(
				deadline,
				previous?.expiry ?? now + week,
				sent?.expiry ?? Infinity,
			),
		);
		if (sent) sent.expiry = expiry;
		if (expiry <= now && previous) {
			unlink(index, previous);
			db.write(() => removeRows([previous.id]));
		}
		if (expiry <= now || keys.some((k) => denied(index, k, timestamp, starred)))
			return null;
		if (
			keys.some((k) => {
				const row = index.aliases.get(lookup(k));
				return row && row !== previous;
			})
		)
			return null;
		let value;
		try {
			value = encodeRow(msg);
		} catch {
			return null;
		}
		const row = { id, keys, timestamp, starred, expiry, pending: value };
		if (previous) unlink(index, previous);
		index.rows.set(id, row);
		for (const address of keys) index.aliases.set(lookup(address), row);
		const overflow = [];
		while (index.rows.size > maxEntries) {
			const first = index.rows.values().next().value;
			overflow.push(first.id);
			unlink(index, first);
		}
		// Only a busy writer needs an in-memory payload. Deleting a queued
		// message also drops that payload before SQLite can acquire the lock.
		db.write(() =>
			db.transaction(() => {
				if (previous) removeRows([previous.id]);
				removeRows(overflow);
				if (!row.pending) return;
				putRow(
					db,
					{
						key: row.keys[0],
						messageTimestamp: timestamp,
						starred,
						server_id: row.keys[1]?.id,
					},
					row.pending,
					expiry,
					now,
				);
				row.pending = null;
			}),
		);
		index.writes = (index.writes ?? 0) + 1;
		if (index.writes % 128 === 0) prune(index);
		return msg;
	},
	retryExpiry(key) {
		if (!db.isReady()) return Infinity;
		const { sent, aliases } = indexes();
		const id = lookup(key);
		return Math.min(
			sent.get(id)?.expiry ?? Infinity,
			aliases.get(id)?.expiry ?? Infinity,
		);
	},
	trackSent(key, timestamp, expiry = timestamp * 1000 + week) {
		if (!db.isReady() || !valid(key)) return;
		const { sent, aliases } = indexes();
		const id = lookup(key);
		const previous = sent.get(id);
		sent.set(id, {
			key,
			timestamp: Math.min(timestamp, previous?.timestamp ?? Infinity),
			expiry: Math.min(expiry, previous?.expiry ?? Infinity),
		});
		// A retry-only insert can supply a shorter deadline than a prior upsert.
		const row = aliases.get(id);
		if (row && expiry < row.expiry) {
			row.expiry = expiry;
			db.write(() => {
				db._prepare(
					"UPDATE wa2dc_messages SET expires_at = MIN(expires_at, ?) WHERE cache_key=?",
				).run(expiry, row.id);
			});
		}
		if (sent.size > maxEntries) sent.delete(sent.keys().next().value);
	},
	delete(key) {
		if (!db.isReady() || !valid(key)) return [];
		const index = indexes();
		const rows = matches(index, key);
		const keys = [key];
		if (direction(key) === -1) keys.push({ ...key, fromMe: true });
		return purge(index, rows, keys);
	},
	clearChat({ id, keepStarred = false, messageRange }) {
		if (!db.isReady() || !id) return [];
		const index = indexes();
		const end =
			Number(messageRange?.lastMessageTimestamp) ||
			Number(messageRange?.lastSystemMessageTimestamp) ||
			Math.max(
				0,
				...(messageRange?.messages ?? []).map(
					(item) => Number(item.timestamp) || 0,
				),
			);
		if (messageRange && !end) return [];
		const cutoff = end || stamp();
		const rows = [...index.rows.values()].filter(
			(row) =>
				row.keys[0].remoteJid === id &&
				(!end || row.timestamp <= end) &&
				!(keepStarred && row.starred),
		);
		const sent = [...index.sent.values()]
			.filter(
				({ key, timestamp }) =>
					key.remoteJid === id &&
					(!end || timestamp <= end) &&
					!(keepStarred && index.aliases.get(lookup(key))?.starred),
			)
			.map((item) => item.key);
		return purge(index, rows, sent, {
			key: { remoteJid: id, id: "", fromMe: keepStarred },
			cutoff,
		});
	},
	prune() {
		if (db.isReady()) prune(indexes());
	},
	clear() {
		if (!db.isReady()) return;
		db._messageState = null;
		db.write(() => db.clearMessageStore());
	},
};
export default store;
