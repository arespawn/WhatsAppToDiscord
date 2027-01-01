import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export function legacyFixture(store, dir) {
	const file = path.join(dir, "wa2dc.sqlite");
	const db = new DatabaseSync(file);
	db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS app_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS auth_creds (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS auth_keys (
        file_key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS message_store (
        cache_key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_message_store_expires_at ON message_store(expires_at);
      CREATE INDEX IF NOT EXISTS idx_message_store_updated_at ON message_store(updated_at);
`);
	db.close();
	store.openFile(file, { legacy: true, create: true });
}
