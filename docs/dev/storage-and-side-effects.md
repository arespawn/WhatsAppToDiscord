# Storage and Side Effects

> Owner: WA2DC maintainers
> Last reviewed: 2026-08-30
> Scope: SQLite contracts, runtime artifacts, lifetimes, and explicit filesystem-permission enforcement.

## SQLite persistence contract

Persistent application state lives in `storage/baileys.sqlite`, opened through Node's embedded SQLite API in WAL mode. Legacy flat-file storage is not loaded or migrated, and files such as `storage/settings` or `storage/contacts` do not exist in the current contract.

Fixed SQL statements are prepared lazily and reused only for the lifetime of that database connection. Closing the store, including after failed encryption setup, releases the statement cache before another initialization. Statement reuse changes no tables, payload formats, encryption envelopes, or pruning rules.

Each Baileys auth-key batch commits its writes and deletions in one SQLite transaction; failure rolls back the whole batch. The official Baileys store owns these writes. Preserve the claimed socket key store for live operations. Each message cache write and its pruning run in a single transaction. A pruning failure rolls back the write. Message-store capacity pruning calculates overflow inside the deletion statement, preserving oldest-first ordering and exact capacity without materializing a count result in JavaScript.

Keep credentials on WhatsApp server errors, including 500. Stop and notify the operator for 403, 411 or 440. Only confirmed logout (401) or an expired, incomplete pairing should clear credentials during disconnect recovery. A linked device can have both an account and a device ID while registered is false.

Table responsibilities:

- `wa2dc_meta` holds the account marker, unified format ID and application encryption metadata
- `wa2dc_app_state` holds settings, chat links, contacts, recent message mappings, call data and last timestamp
- Baileys owns its schema unchanged. Only the offline importer reads legacy `auth_creds` and `auth_keys`.
- `wa2dc_messages`: TTL-cached message payloads used by edits, polls, pins, original Status key lookups and newsletter sends (also indexed by server ID when resolved)
- `wa2dc_message_aliases` maps chat, ID and direction to one original and optional current edit. Bodies are protobuf bytes in a base64 envelope with binary-aware metadata. Encryption covers the envelope. Addresses, timestamps and star flags are readable.
- `wa2dc_deletions` retains only deletion keys and range cutoffs for seven days to reject late replays. A logout clears the account cache, deletion markers and recent mappings. The protected pre-upgrade backup remains unchanged.

The 256-entry Baileys retry cache and SQLite use the earliest applicable deadline. Cap ordinary messages at seven days from the original timestamp, Status at 24 hours and disappearing messages at their configured expiration. Remember shorter deadlines across duplicate inserts and evict expired entries on lookup. The memory API has no requester argument, so route outgoing Status lookups through the audience check in `getMessage`.

Delivery warnings use memory only. Keep at most 10,000 outgoing IDs and 10,000 Discord sources for one hour per managed socket. Reconnects retain the index. Logout, replacement and process restart discard it. It holds identifiers and warning state without message bodies.

`CustomContactAvatars` is a settings map from normalized individual-contact PN/LID JIDs to HTTPS image URLs. It is saved immediately by `/contacts avatar set` and `/contacts avatar reset`, follows identity migrations, and is included in SQLite backups/encryption. Images are not downloaded or persisted locally.

`src/contracts.js` owns settings defaults and normalization. `src/chatLinks.js` accepts object records with webhook `channelId` and optional `threadId`; unsupported legacy channel-string records are ignored. `src/messageStore.js` bounds cached entries and prunes expired/old records.

During startup, a Discord access error leaves the saved chat link in place. Channel repair removes a link when its host or target is missing or Discord returns Unknown Channel (10003).

Recent WhatsApp↔Discord message mappings remain JSON-compatible but are managed by a unique-key bounded map. Refreshing an existing pair must not consume additional capacity or evict unrelated mappings. Saves are serialized, include privacy-safe cardinality diagnostics, and recover from the previous in-memory snapshot instead of persisting an unexplained drop of more than half of a non-trivial mapping set.

## WhatsApp session migration

`storage/baileys.sqlite` is the [Baileys SQL store](https://baileys.wiki/authentication/sql-auth-store) opened with `node:sqlite` and full synchronous writes. It holds a single named account. A SQLite exclusive transaction on `storage/baileys.lock` protects the directory from before settings load until shutdown. Leave the lock file in place. The OS releases the lock on exit.

The two connections share WAL with full synchronous durability. WA2DC uses a zero busy timeout, ordered asynchronous retries for busy writes and read-through for pending values. Keep transactions synchronous. Drain writes before releasing the process lock.

The migration journal `.wa2dc-upgrade` records source hashes and the verified staged hash. Checkpoint stopped files first, verify the private `recovery-<id>/` copies, then import on private copies in `.stage-<id>/`. The ID in the text guard at `wa2dc.sqlite` must match `unified-v2` in the active database. After guard installation only the verified staged file may replace the old target. Restart completes an interrupted switch before any clients start. Never load a recovery copy as a fallback. A packaged worker requires `WA2DC_SUPERVISOR_STORAGE=2` from its parent.

The app database keeps a `baileys-store-v1` metadata record. Pending imports bind a unique account ID to a fingerprint of the original auth rows. Before socket startup, import the linked device offline, reopen and verify its identity, pre-keys and sync keys. Baileys normalizes address mappings and regenerates the device’s own sender keys. Atomically mark the account active and retire the original rows. A retry can verify a completed copy. Reject mismatched or missing state. An explicit reset reserves a new account ID, retires the old login and clears message mappings and call cooldowns in step with autosaves before starting pairing again.

The shared database may have `-wal` and `-shm` sidecars. Stop WA2DC before filesystem-level backup so the copied database is consistent; copy the complete `storage/` directory rather than selecting individual files.

On `SIGINT` or `SIGTERM`, WA2DC blocks reconnect work, independently quiesces download and WhatsApp ingress, and saves current app state before attempting its bounded Discord shutdown report. It then destroys Discord, saves once more, and closes SQLite last. Every stage has a deadline, so a stuck transport cannot prevent the final save/close attempt; operators should continue to stop WA2DC normally before copying storage.

## Encryption behavior

`WA2DC_DB_PASSPHRASE` enables encryption of app database payload values only. WhatsApp auth in `baileys.sqlite` is unencrypted. App encryption is enabled when present at first database creation. The metadata needed to identify/derive the encrypted format remains readable. Setting a passphrase for an existing unencrypted database is ignored rather than silently converting it.

Explicit `WA2DC_REMOVE_DB_PASSPHRASE=1` during migration rewrites verified application payloads without encryption. Preserve the original protected snapshot. An encrypted database fails startup when the passphrase is missing or wrong. The store closes its handle on that failure, so a later `init()` in the same process fails the same way instead of reusing the open database with encryption disabled. There is no recovery path without the original passphrase and a valid database backup.

## Runtime artifacts

QuickTime remuxing uses a private, randomly named directory under the OS temporary directory. The source is created with mode 0600. Both files stay inside the 0700 directory. Remove it in a finally block after the converter exits, including timeout and error paths. A forced process termination can leave a temporary directory behind.

Working-directory artifacts:

- `.env`: optional source configuration; packaged binaries instead load it beside the executable
- `storage/`: SQLite database and transient SQLite sidecars
- `downloads/`: optional large-media destination and pruning target
- `logs.txt`: structured Pino logs from worker and/or watchdog. Live call diagnostics use a process-local sequence, direction, timing, named states and counters. Never include contact IDs, relay addresses, raw candidates, session descriptions, credentials, packet contents or audio in these events.
- `terminal.log`: watchdog tee of worker stdout/stderr; absent when no watchdog is used
- `crash-report.txt`: legacy/interrupted fallback report atomically claimed into the pending spool at startup without being replaced by a newer fatal report
- `crash-report.pending-*.txt`: private, uniquely written or atomically claimed crash reports; consecutive failures remain separate, successful delivery removes only its owned spool file, and failed delivery retains it for startup recovery
- `restart.flag`: JSON restart request consumed and removed by `src/runner.js`

Packaged installations store disposable, versioned dependency trees in the [platform cache](../configuration.md#media-tooling). The executable groups small files into blocks up to 256 KiB and keeps larger files separate. SEA builds decompress individual blocks from the executable. Intel Mac builds use Yao’s asset reader. Both load native libraries from the same private cache layout. Extraction checks every file against its original SHA-256 digest and size before publishing the verified tree. Each directory key includes the platform, CPU, Node module ABI and inventory digest. On Unix, directories must be owned by the account and private (`0700`), with regular files at `0600`. Windows uses the account’s filesystem permissions. No user state belongs in the cache. Installation and repair use private `.install-*` directories and move damaged trees aside locally before replacement.

A temporary PID file per running worker protects active cache directories. On startup, WA2DC can remove inactive copies for the same platform and architecture after 30 days. It keeps the most recently used alternative for rollback.

Beside the executable, `.oldVersion` retains the previous binary and `.oldVersion.embedded` identifies backups that carry their own libraries. After the auth store is created, rollback requires the `embedded-sqlite-auth-v2` marker written by a compatible updater. These backups ignore stale `runtime.oldVersion/` folders. Older installations can retain a paired `runtime.oldVersion/` for rollback. After verification, startup removes an adjacent `runtime/` only when its sole file is the exact compatibility marker for that release and platform. User folders and full legacy installations are left alone.

Update archives and extraction directories are created under the operating-system temporary directory and cleaned on success/failure paths.
WhatsApp attachments bound for Discord are also staged under the operating-system temporary directory before upload. Each upload batch gets a private directory; files remain only through Discord retries and are removed on success, fallback, failure, or graceful shutdown.
Outbound newsletter media uses temporary raw upload files, removed after upload success or failure. Baileys keeps upload handles in memory in a weak map keyed by the uploaded payload. Reuse requires matching upload paths. Handles are never persisted.

Changing the location, lifecycle, format, or meaning of any artifact requires updates here and in public configuration/troubleshooting docs.

Local downloads stream into a private `.wa2dc-*` directory inside the configured download directory. WhatsApp files must match the validated declared byte length. After verification, a hard link publishes the complete file without replacing an existing name. Filesystems without hard links use an exclusive copy of the verified file. Cleanup removes the temporary directory on success or error. Forced termination can leave a private partial file there. Never serve or advertise those staging paths.

## Explicit permission enforcement

On non-Windows platforms, code explicitly enforces:

- `storage/`: `0700`
- `storage/wa2dc.sqlite`, `storage/baileys.sqlite` and `storage/baileys.lock` use `0600`
- crash-report canonical, temporary, and pending spool files: `0600`
- directories created for local downloads: `0700`
- downloaded media files: `0600`
- temporary WhatsApp-to-Discord upload directories: `0700`
- temporary WhatsApp-to-Discord upload files: `0600`

Do not generalize those guarantees to `.env`, SQLite WAL/SHM sidecars, logs, restart flags, legacy runtime backups, or rollback files. Those artifacts follow their creation API and process umask unless separately protected. Treat them as sensitive and recommend restrictive host permissions without claiming WA2DC enforces them.

WA2DC does not create or chmod `.env`. Operators should restrict it to the runtime account, for example `chmod 600 .env` on Unix-like systems.

## Docker side effects

The official entrypoint may create the configured storage directory, recursively change its ownership to `node:node` when starting as root, and then execute WA2DC as the unprivileged `node` user. This preserves access to mounted storage upgraded from older root-running images. Custom non-root images must arrange compatible ownership externally.

## Secret and backup hygiene

Never commit or attach real `.env` values, Discord tokens, database passphrases, WhatsApp QR/pairing codes, auth/session blobs, production databases, contact exports, message payloads, logs, downloads, or `.oldVersion` artifacts. Tests must use isolated temporary storage and synthetic credentials.

Call settings live under `Calls` in settings. The `callRooms` app-state record maps temporary voice channel IDs to the creating bot ID. Delete only tracked voice rooms with the matching bot overwrite after an interrupted session. Human voice traffic is processed in memory.

The SQLite app-state keys `callGreeting.live` and `callGreeting.reply` hold optional base64 audio overrides. Empty values restore built-ins. `callReplies` holds SHA-256 digests of account and caller identifiers with expiry timestamps. Missed calls and failed voicemail attempts share this cooldown. Expired entries are pruned on the next reply attempt. All use the existing app-state encryption settings. Voicemail PCM is bounded in RAM and sent directly to Discord as a WAV. No local recording, download entry or public download link is created.

## Shared actions

Settings store one optional Discord role ID in `ActionOperatorRole` and an independent `GroupSuspensionAlerts` boolean, enabled by default. Poll and event state, including recent responses and the Discord post type, shares the existing bounded SQLite message store. Message actions can expire before a Discord post disappears. WhatsApp keep and unkeep do not extend local retention. App-state key versions use Baileys' suffixed key IDs in the Baileys store.
