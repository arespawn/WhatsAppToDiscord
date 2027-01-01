# Runtime and Layout

> Owner: WA2DC maintainers
> Last reviewed: 2026-08-29
> Scope: Process lifecycle, startup invariants, module ownership, and packaged runtime behavior.

## Process model

`src/loadRuntimeEnvironment.js` is imported before runtime modules inspect `process.env`. Source runs load `.env` from the working directory; packaged runs load it beside the executable. Existing environment values win, missing files are ignored, and other read failures stop startup.

Normal source and packaged startup uses the watchdog:

1. `src/runner.js` configures supervisor logging and starts the worker.
2. `src/index.js` initializes SQLite-backed app/auth state, handlers, autosave, and crash reporting.
3. `src/discordHandler.js` and `src/whatsappHandler.js` connect the transports and register bridge events.
4. The runner handles explicit restart flags, bounded crash restarts, exponential backoff, and packaged post-update rollback validation.

`SIGINT` and `SIGTERM` use a bounded graceful-shutdown path. The watchdog requests shutdown over a validated internal IPC message, including on Windows where forwarding these POSIX signal names to a child can terminate it abruptly. The worker first blocks reconnect work, independently quiesces the download server and WhatsApp ingress, and, once startup hydration is complete, saves local state. It then makes a time-limited report attempt while Discord remains available, destroys Discord, saves again, and closes SQLite last. Each stage is bounded so a stuck transport cannot prevent the final persistence stages. A matching OS-signal/IPC copy delivered to the worker is coalesced briefly; two direct OS signals still force an immediate exit. The watchdog waits for the real worker exit event after graceful shutdown and after `SIGKILL`, using a short final deadline only if the child exit event never arrives.

Queued crash-report delivery runs in the background after Discord startup so a slow Discord request cannot delay WhatsApp startup or QR generation. New fatal reports are atomically written directly to unique private `crash-report.pending-*.txt` spool files, so consecutive failures cannot overwrite one another or a legacy canonical `crash-report.txt`. Startup atomically claims any canonical report into the same spool. Success removes only the owned pending file, while failure leaves it for the next startup.

The official Docker entrypoint starts `src/index.js` directly and relies on the container restart policy rather than nesting the watchdog inside the container.

`WA2DC_LOG_LEVEL` configures the Pino threshold for watchdog and worker loggers. Accepted levels are `trace`, `debug`, `info`, `warn`, `error`, `fatal`, and `silent`; the default is `info`. Structured entries go to `logs.txt`, while watchdog-captured stdout/stderr also goes to `terminal.log`. Raw dependency/process output can bypass structured filtering, and debug logs can contain WhatsApp JIDs or Discord IDs.

## WhatsApp startup invariants

- Do not process history-sync batches beyond required push-name updates. WA2DC needs live/offline delivery, not decoded reconnect history.
- Do not call `groupFetchAllParticipating()` during reconnect or `/bot resync`. Use live group events and the lightweight participating-group query.
- Keep the bounded Baileys logger wrapper. Baileys errors can contain bundled data URLs, stack payloads, or binary structures that must be summarized.
- Preserve memory probes around socket creation, connection, genuine initial-buffer flushes, and LID migration. They diagnose packaged startup rollback/OOM failures.
- Fresh sessions default to the Android browser profile for view-once behavior. Pairing-code flows may temporarily select a Chrome profile; changing the profile of a registered session can require clearing WhatsApp auth and pairing again.
- Prefer `fetchLatestWaWebVersion()` for fresh pairing, falling back to `fetchLatestBaileysVersion()` only when the live lookup fails.
- Keep the Baileys install patches and [compatibility tests](testing-and-release.md#baileys-compatibility) in sync. WA2DC skips both startup buffers when recent history is disabled. Leave the upstream reconnect timing intact for sockets that request history.

On reconnect, consume the local Baileys LID batch as an array of LID and phone pairs. Only unresolved saved chats need an individual lookup. Discord startup checks each distinct linked host or target once per repair pass, retaining links on transient access failures.

## Module ownership

Runtime and configuration:

- `src/runner.js` / `src/runnerLogic.js`: supervision, restart/backoff, restart flags, and automatic packaged rollback
- `src/index.js`: worker bootstrap, autosave, crash reports, and platform lifecycle
- `src/runtimeEnvironment.js`: `.env` path and loading semantics
- `src/tlsTrust.js` / `src/loadTlsTrust.js`: startup certificate distrust policy; `src/tlsTrustCheck.js` provides the opt-in anonymous TLS diagnostic
- `src/contracts.js`: settings defaults/normalization, one-way modes, browser-profile values, and newsletter timing constants
- `src/discordPermissions.js` owns the Discord invite, bot permissions, and access checks.
- `src/state.js`: mutable in-memory runtime state

Persistence and routing:

- `src/storage.js` and `src/persistence/sqliteStore.js`: app data, legacy auth reads, SQLite permissions, app encryption and transactions
- `src/auth/sqliteAuthState.js`: official Baileys SQLite account, import and lifecycle
- `src/messageStore.js`: bounded TTL message cache stored in SQLite
- `src/chatLinks.js`: channel/thread link normalization and host/target resolution
- `src/newsletterBridge.js`: outbound/server ID correlation, ack tracking, and bounded newsletter diagnostics

Transports and normalization:

- `src/discordHandler.js`: Discord client and event wiring. `src/discord/` owns per-client message caches, delivery, forwarding, typing, interactions and grouped slash commands.
- `src/whatsappHandler.js`: Baileys socket and reconnect lifecycle. `src/whatsapp/` owns pairing profiles, incoming and outgoing messages, media, polls and newsletter events. Create a managed socket with auto-connect disabled, publish it for pairing and register handlers once before connecting. Baileys owns retry timing. Its event emitter and WebSocket wrapper survive new connections. On each disconnect, drain credential saves, save a new login before 515 recovery, clear group refresh work and expire newsletter subscriptions. Keep reaction echoes and bridge listeners until final destruction.

A storage failure stops the socket. For a confirmed logout, finish destroying the old socket and draining saves before resetting the account. Explicit restart and signal shutdown cancel native backoff and await destruction before closing storage. Only write the restart request after a successful flush.
- `src/clientFactories.js`: Discord/Baileys client construction, version selection, and injectable test overrides
- `src/whatsappResync.js`: lightweight contact/participating-group refresh
- `src/groupMetadataCache.js` / `src/groupMetadataRefresh.js`: bounded metadata caching and scheduled refresh
- `src/pollUtils.js`: WhatsApp poll option and encryption-key extraction
- `src/internal/`: sticker, image, GIF, and audio send/receive normalization
- `src/internal/ffmpeg.js`: shared FFmpeg pipe, timeout, error, and buffer cleanup for the three audio/GIF conversion paths; codec arguments and fallback decisions remain in their normalizers
- `src/internal/attachmentBuffer.js`: bounded attachment stream reads and shared Discord audio/sticker loading
- `src/internal/expiringCache.js`: fixed-TTL caches with one unreferenced expiry timer per cache, using a monotonic clock
- `src/utils.js` assembles the existing Discord and WhatsApp helper objects. Keep method calls on these objects so injected test clients and shared state remain consistent.
- `src/discord/` owns channel and webhook recovery, media preparation and update prompts. `src/whatsapp/` owns JID and contact identity, mentions, message formatting and attachment retrieval.
- `src/internal/preview.js` owns guarded preview requests and thumbnail limits. `src/internal/downloads.js` owns local file delivery, pruning and download tokens.
- `src/updater.js` owns release discovery, validation and installation. The same watchdog handles worker exits and restarts for spawned packaged processes and source cluster workers. Only packaged workers can roll back.
- `src/processErrors.js` / `src/processExitReporting.js` / `src/shutdown.js`: tightly identified Undici transport failures remain non-fatal across both process error events; other failures retain bounded exit/crash reporting, cleanup, and watchdog escalation

## Developer commands

- Install: `npm ci`
- Run watchdog: `npm start`
- Serve docs: `npm run docs`
- Check docs: `npm run docs:check`
- Static checks: `npm run check`
- Tests: `npm test`
- ESM bundle: `npm run bundle`
- standalone bundle: `npm run bundle:pkg`
- Local packaged build: `npm run build:bin`
- Packaged build and smoke: `npm run build:bin:smoke`
- Worker smoke: `WA2DC_SMOKE_TEST=1 node src/index.js`
- Signal smoke: `WA2DC_SMOKE_TEST=1 WA2DC_SMOKE_WAIT_FOR_SIGNAL=1 node src/runner.js`, then send `SIGINT`
- Synthetic optimization benchmark: `node scripts/benchmark.js` after building both bundles; runs use temporary SQLite databases and skip external transports

Newsletter pending sends, acknowledgement errors, and message diagnostics retain their existing TTLs. One lazy, unreferenced maintenance timer sweeps inactive keys every 30 seconds and stops when these maps are empty. Group metadata maintenance also removes expired refresh-throttle entries. Download-directory pruning scans at most 32 file stats concurrently before applying the existing age, size, and free-space rules.

Discord forward-context, message-location, quoted-location and lookup-miss caches retain their existing TTLs and keep one timer per cache rather than one per entry. Refreshes move entries to the end of expiry order without reducing quote retention. Receipt/reaction state and pin-expiry timers are released for deleted messages even when forwarding deletions is disabled. Sender/reaction echo trackers retain their event-consumption semantics so delayed WhatsApp echoes remain suppressed.

Lottie rendering reuses its compiled bootstrap but creates a fresh window and animation for each sticker. Player timers belong to that window and are cancelled when it closes, including setup failures. Animated PNG frames are resized and encoded directly into the final WebP with their existing frame order and timing, without an intermediate lossy WebP round trip.

## Packaged runtime model

`npm run build:bin` creates a single executable. `scripts/embeddedRuntime.js` follows the installed lockfile graph from the runtime roots, including platform packages, peers and nested versions. It embeds the patched files as compressed, content-addressed blocks. Node SEA exposes them via `node:sea`. Intel Mac executables read them from Yao’s virtual filesystem. No secondary install runs.

Before SQLite or transport startup, `src/runtimeCache.js` checks every cached path, file size and SHA-256 digest against the embedded inventory. It rebuilds a bad tree in a private staging directory on the same volume. `src/runtimeHealth.js` checks versions, native libraries, an Opus round trip and VoIP WASM in a separate process with a mock socket. `src/runtimeModules.js` resolves live modules from the verified tree. Source and Docker builds resolve from the project installation. Smoke mode fails on any probe error. Normal mode warns and keeps unaffected features available.

`src/calls/` owns the per-socket call manager, Discord room lifecycle, access controls and audio mixer. Source and Docker installs resolve dependencies locally. The binary loads baileys-voip, its Baileys peer, node-datachannel, opusscript and @discordjs/voice with DAVE from the verified cache when calling is enabled. Keep native bindings and VoIP WASM with those packages.

The audio bridge waits for Active. The pinned VoIP engine stops relay setup at 20 seconds and removes the outgoing call handle on failure. During live setup, WA2DC gives the first Node data channel 10 seconds and retries transient failures once on a fresh channel to the same endpoint for up to 8 seconds. The retry stays within the original offer. A rejected channel's close event must never reach the next channel. When setup exhausts its attempts, request hangup on the still-current outgoing call before rejecting the dial. The engine can no longer signal a hangup after discarding its handle.

Relay diagnostics record the attempt number and outcome. Keep raw error text, addresses, identifiers and ICE credentials out of the logs. A malformed Discord Opus packet is dropped. Live playback can resume after the WhatsApp sink becomes ready again. Call diagnostics allowlist engine events and numeric counters. The bridge logs transitions, progress every ten seconds and a final summary. Input and output counts measure 20 ms frames at the bridge boundary. Output counts represent frames passed to the players, not delivery receipts. Padding is counted separately. The Discord edit handler skips the bot's own edits after pin processing.
