# Troubleshooting & FAQ

Start with `logs.txt` and, when using the watchdog runner, `terminal.log`. Increase structured log detail with `WA2DC_LOG_LEVEL=debug`, but treat diagnostic logs as sensitive because they can contain WhatsApp JIDs and Discord identifiers.

## WhatsApp pairing and sessions

### Pairing ends with `restartRequired (515)`

WhatsApp can request a new connection immediately after successful pairing. WA2DC saves credentials and reconnects promptly on the first request. Repeated failures back off. Wait for the next control-channel status before retrying.

Linked sessions retry temporary disconnects automatically. A dropped connection ends any active call or voicemail. Place a new call after reconnection. For 403, 411 or 440, check access, linked devices and competing clients before restarting. If a local save fails, stop and check storage before restarting. Keep the current session files intact.

### Pairing times out with `QR refs attempts ended (408)`

Scan the next fresh QR code or rerun `/bot pair` only after WA2DC posts a new pairing prompt. A connecting status alone is too early for a pairing code. Linked devices use the bundled version. For fresh pairing, WA2DC prefers WhatsApp's current Web revision and falls back to Baileys' published revision when the live lookup is unavailable. This works around the upstream [Baileys pairing-version issue](https://github.com/WhiskeySockets/Baileys/issues/2679).

When WhatsApp refreshes a pending registration, WA2DC posts a replacement QR with a fresh registration secret. Scan the newest QR in the control channel. Existing linked sessions are unaffected.

### `/bot pair` causes a restart

Fresh sessions use the Android browser profile for view-once support. Pairing codes can be more reliable under a Chrome profile, so WA2DC may store a temporary pairing profile, clear only the unregistered auth stub, and restart. Run `/bot pair` again after the new prompt.

### Pairing reports `failed to ack notification` or `Invalid buffer`

The pinned Baileys release can receive incomplete or pre-auth pairing notifications. WA2DC applies bounded patches that safely acknowledge and skip incomplete payloads without logging cryptographic data. The incomplete-link-code case is tracked upstream in [Baileys issue #2600](https://github.com/WhiskeySockets/Baileys/issues/2600).

### The updated build rolls back after startup crashes

Packaged updates are validated for 120 seconds. Two nonzero exits in that window trigger automatic restoration of the previous executable and any matching legacy runtime. Inspect the WhatsApp startup memory probes in `terminal.log`. As a temporary diagnostic, try `WA2DC_WHATSAPP_BROWSER=macos-chrome` or `baileys`, understanding that a profile change may require fresh pairing.

### WhatsApp repeatedly disconnects

If you see `error in decoding frame` with `passStringToWasm0` and `__wbg_level` after updating to v2.7.0-beta.2, update to v2.7.0-beta.3 or later. Keep your existing `storage/` folder. This logger error can cause repeated connection timeouts even with a valid session.

If the log shows `Stream Errored (ack)` with `class="status"`, update to 2.6.1 or later. WA2DC acknowledges WhatsApp status updates and reuses the saved session if this disconnect recurs. If an older version already cleared your session, pair once using the new QR or `/bot pair`.

Transient connection loss is retried with backoff. If the session never recovers, restart once and pair again only after ordinary network, DNS, clock, and firewall problems have been ruled out.

## Discord setup and routing

### Slash commands are missing

Use WA2DC's generated authorization URL to invite the bot again. The authorization must include both `bot` and `applications.commands` scopes. Also confirm the bot can access the configured server and channel.

### Messages are empty or do not bridge from Discord

Enable **Message Content Intent** on the Discord application's Bot page, then restart WA2DC. Also check `/bridge direction`, the whitelist, and the `/bridge redirect bots` and `/bridge redirect webhooks` settings.

### Does deleting a Discord message still work after restarting?

With delete mirroring enabled, deleting a message in a linked chat can also remove its WhatsApp copies, including photos in an album. After a restart the bridge needs the saved mapping and outgoing message records. WhatsApp can still refuse a deletion. Deletes missed while the bridge was offline are not replayed.

### Where can commands be used?

Slash commands can be invoked in any channel shared with the bot; replies are ephemeral outside `#control-room`. `/bot restart` is deliberately limited to the control channel. Use Discord role, channel, and command permissions to restrict access.

### `/bot ping` reports negative or unexpectedly high latency

`/bot ping` compares Discord's interaction timestamp with the WA2DC host's system clock. An incorrect or drifting host clock can therefore produce a negative or unusually large value. Enable automatic time synchronization on the host, then try the command again.

### LID migration created a duplicate Discord channel

Relink the WhatsApp chat to the original target with `/chat link contact:<contact> channel:<#old-channel> force:true`. To reuse the webhook from the duplicate target, use `/chat move from:<#duplicate-channel> to:<#old-channel> force:true`. Do not edit SQLite manually.

### A forum thread cannot be linked

WA2DC accepts forum threads and regular text/news channels. Threads created under ordinary text channels are not supported because webhook routing and recovery depend on the forum host relationship.

## Storage and startup

### Startup cannot find existing state

Confirm that the complete stopped `storage/` directory, including the downgrade marker `wa2dc.sqlite` and the live database `baileys.sqlite` after migration, was copied together and is writable by the runtime account. If the files are missing or mismatched, stop the bridge and [check the migration instructions](setup.md#upgrading-to-the-baileys-sqlite-store). Legacy flat files are not migrated or loaded.

### Startup fails with a passphrase error

WhatsApp authentication in `baileys.sqlite` uses standard SQLite without a passphrase. For the app database, use the exact `WA2DC_DB_PASSPHRASE` present when the encrypted database was created. A missing or wrong passphrase cannot be repaired; restore a matching backup and passphrase. Setting a passphrase after an unencrypted database already exists does not encrypt that database.

### Docker reports `unable to open database file`

The mounted `./storage` directory is not writable by the container runtime. The official entrypoint repairs its ownership when it starts as root, then runs WA2DC as the unprivileged `node` user. Custom non-root deployments must set compatible host ownership before startup.

### The standalone executable does not read `.env`

Place `.env` beside the packaged executable. Source runs use `.env` from the current working directory. Operating-system environment variables override the file; unreadable files stop startup. See [Configuration](configuration.md).

## Media

### Discord voice messages fail on WhatsApp

WA2DC sends mono Ogg Opus voice notes directly. Install `ffmpeg` for other formats that need conversion. Without it, WA2DC tries the original audio, which some WhatsApp clients may reject.

### WhatsApp audio does not play on an older Discord client

Run `/media mp3 enabled:true` and install `ffmpeg`. If conversion is unavailable or fails, WA2DC preserves the original attachment.

### A Discord video arrives as a file

For QuickTime (.mov) clips up to 25 MiB, WA2DC tries to put the video and sound into an MP4 without re-encoding them. This uses the built-in converter on macOS or FFmpeg on other systems. If the clip is larger, conversion fails or the resulting video is not H.264, the original is sent as a document. To send a video inline, try an H.264 MP4 with AAC audio.

### A WhatsApp GIF arrives as a video

WhatsApp represents GIF playback as a video payload. WA2DC uses `ffmpeg` to create a real Discord GIF when available and otherwise sends the original video.

If the converted GIF exceeds Discord's upload limit, WA2DC also keeps the original video. Conversion downloads use the same size limit and 60-second deadline as other WhatsApp attachments; oversized input follows your local-download settings.

### Discord photo and video albums take time to appear

The bridge uploads up to two items at a time and sends the album once all its files are ready. Large videos can take a while on a slow upload connection. Sending the same post again can create a second album.

### A Discord image arrives as a file

WA2DC uses `sharp` to normalize unsupported static images. If the library is unavailable or the image cannot be decoded safely, it falls back to a document rather than dropping it.

### A Discord sticker is not converted

Static and animated sticker conversion uses `sharp`, `canvas`, `jsdom` and `lottie-web`. For packaged builds, check the [runtime cache](#how-do-i-refresh-the-packaged-runtime) and the startup log.

Discord Lottie animations keep the full loop up to 10 seconds. WA2DC targets up to 60 fps and combines identical frames. Complex animations may show a small transparent border or fewer frames to fit WhatsApp’s sticker size limit.

### Why did a WhatsApp attachment fail to download?

For an expired attachment, WA2DC can ask WhatsApp to restore it once. Channels do not support this request. WA2DC skips channel files that lack the information needed to verify them or fail verification. Open the original message in WhatsApp if this happens.

For local downloads, WA2DC shares a link only after the full file passes its checks. An interrupted or incorrectly sized download produces no new link.

### Some WhatsApp stickers fail to download for Discord

Older releases can fail on stickers sent from WhatsApp Web/Desktop because their download metadata uses an obsolete WhatsApp host. Upgrade to a release containing the [sticker download fix](https://github.com/arespawn/WhatsAppToDiscord/issues/321). If downloads still fail, check the staging warning in `logs.txt`; `causeErrorCode` can identify a network failure without exposing the media URL. An attachment that uploads but displays “Image failed to load” may have a separate format problem.

### View-once media behavior

WA2DC mirrors supported WhatsApp view-once media to Discord as spoiler attachments. Availability depends on the active WhatsApp browser profile and upstream protocol behavior.

### How are multiple Discord photos posted to a WhatsApp channel?

WA2DC publishes the photos in order, with the caption on the first item. It checks acknowledgments for the batch together so each photo can follow the previous upload immediately. WhatsApp controls whether followers see those posts grouped as an album.

### A WhatsApp media album does not reach Discord

WA2DC downloads album attachments sequentially into private temporary files and retries Discord from those files. If one download fails, the remaining attachments are sent with a notice; if all fail, the original text is preserved with a prompt to check WhatsApp. Check the privacy-safe staging/upload outcomes in `logs.txt`. On unusually slow links, lower `/media burst count:<1-10>` so each Discord request contains fewer files.

## Operations and releases

### `/update apply` fails with `TAR_ENTRY_INFO` while installing v2.5.0 or v2.5.1

The Linux and macOS runtime sidecar archives published with v2.5.0 and v2.5.1 contain absolute build-host symbolic links. The packaged updater intentionally rejects those links and restores the previous executable and runtime together. Do not bypass verification or keep retrying the affected release. Keep the working installation and upgrade directly to the first stable release newer than v2.5.1 when it is published.

### Why is the binary flagged as unknown or suspicious?

WA2DC releases may not carry platform publisher notarization, so reputation-based tools can warn about them. Download only from the official [release page](https://github.com/arespawn/WhatsAppToDiscord/releases), verify the published SHA-256 checksum, and run from source if you require independent inspection. Never bypass a warning for a file obtained elsewhere.

### Can WA2DC run continuously on a server?

Yes, but it uses unofficial WhatsApp Web integration and could be affected by account restrictions or protocol changes. Secure the host, control Discord access, keep backups, and use the software at your own risk.

### Can WhatsApp calls be bridged to Discord?

Yes, in the 2.7 beta. Enable [voice calls](configuration.md#voice-calls) to answer or place a WhatsApp call in Discord. You can answer video offers with audio. To see or send video, use WhatsApp. If the bot cannot move you, join the room from its private reply. Discord audio reception is experimental.

### How do I refresh the packaged runtime?

Restart WA2DC. It verifies the [cache](configuration.md#media-tooling) and rebuilds missing or damaged files from the executable without downloading anything. If a warning persists, check disk space, permissions and whether the volume allows loading native libraries. Stop all WA2DC processes before clearing the cache, or point `WA2DC_CACHE_DIR` to another writable location and restart. If necessary, replace the executable with a verified copy.

Keep `storage/`, your configuration and rollback backups intact. Older releases that still use a separate `runtime/` need their original files for rollback. The tiny compatibility archive on new releases only lets those older updaters complete the upgrade. With calls enabled, check for **Call engine loaded** in `/calls status`.

### Why did someone answer but hear nothing?

An answered phone can still be waiting for the audio relay. For Android logins, WA2DC now uses UDP for calls and voicemail. For other login profiles, WA2DC checks the port WhatsApp supplies and the WhatsApp Web port on the same relay if they differ. These checks happen within one call. WA2DC can retry setup once without ringing the phone again. If both attempts time out, the outgoing bridge requests a hangup. If the phone remains connected, end the call there.

Find **WhatsApp call progress** in the log. Match entries by `sequence` and `direction` within one run. Each live call or voicemail relay attempt ends with a `relaySummary` entry. Look at its `transport` fields.

- **Android login.** When `selectedPath` is `udp`, check the received packet count, then look for active media. The WebRTC candidate and ICE fields below apply only to other profiles.
- **No path selected.** If `answerApplied` is true, `ice` stays at `checking` and `selected` is false, the bridge hasn't found a working network path. A timeout alone cannot identify the cause. Check that the host allows outbound UDP and replies. You normally do not need router port forwarding.
- **Which path worked?** `remoteCandidates` counts the offered paths. When available, `selectedPath` shows `advertised` for the supplied port or `web` for the alternate port.
- **Path selected, channel closed during setup.** If `selected` is true but `open` is false, the network checks progressed further. Keep the peer state and last step for troubleshooting. A null selection means the native library could not report it.
- **Channel opened.** Check for `relayOpened` and then `bridgeStarted`. If audio started, compare `discordIn` with `toWhatsapp` and `whatsappIn` with `toDiscord` in `audioProgress` while each person speaks. These counts exclude padding added by WA2DC. Only the listeners can confirm that speech was audible.

For support, share only the relevant call progress entries after checking them for sensitive information. Keep full logs, pairing codes and storage private.

### Does an MLow frame warning mean my call failed?

A warning about a 10 ms frame means the WhatsApp audio decoder skipped a frame it cannot play safely. If you both hear clear speech and the call stays connected, no action is needed. The decoder reports the first skip and then every hundredth, so the warning count is not a count of lost frames.

If you hear dropouts, note which side heard them and when. Check the nearby `audioProgress` entries for changes in the input and output counts. A relay timeout happens earlier, before audio starts.

### How are packaged updates rolled back?

`/update apply` verifies the signed manifest, platform, file size, SHA-256 digest and executable signature in a private staging directory before replacing the program. Older releases also require a signed runtime archive. `/update rollback` restores the previous executable and any matching legacy runtime backup. After auth migration, packaged rollback requires a backup that supports the new store. Docker users can pin a compatible image tag. Source users can check out an earlier revision and run `npm ci`.

### Why can I see an update but no Update button?

In-app self-update is supported for Linux x64, Linux ARM64, macOS Intel, and Windows x64 packaged binaries. Docker, source installs, macOS ARM, Windows ARM, and other targets still receive release notifications but must update through their installation method. Stable users never receive a beta through the stable channel, and WA2DC will not offer a downgrade.

### What is the difference between stable and unstable updates?

`stable` follows published `vX.Y.Z` releases through GitHub's latest stable-release endpoint. `unstable` follows `vX.Y.Z-beta.N` releases from the `next` branch. Beta is the only prerelease phase. Every published release completes native smoke tests, signing, checksums, update-manifest generation, and container publication before its draft is made visible.

### How do I build a binary?

Install Node.js 26.15.1 or later in the 26.x line, run `npm ci`, then `npm run build:bin`. Linux and Windows use Node SEA. Intel Mac builds wait for a patched Node 26 runtime from Yao. Copy the executable from `build/`. `npm run build:bin:smoke` tests a standalone copy. See [Testing and Release](dev/testing-and-release.md).

### Can callers leave a message?

Yes. Enable [voicemail](configuration.md#voicemail-and-missed-calls) for a Greek and English greeting and a recording in the linked Discord conversation. If the caller hangs up early or you decline, an optional WhatsApp text or voice note can ask them to reply in chat.

### Why does the call card say “Voicemail unavailable”?

Read the reason after the alert. For example, a relay timeout means WhatsApp audio could not connect. The bot retries a temporary relay failure once. For a technical failure, check the same call sequence in **WhatsApp call progress** for `voicemailFailed` and its `failure` field. With replies enabled, look for `voicemailFallbackSent`, `voicemailFallbackSkipped` or `voicemailFallbackFailed`. A successful send means WhatsApp accepted the request for a voice note. It does not confirm the caller read it.

## When does a scheduled WhatsApp message appear in Discord?

The bridge forwards it when WhatsApp releases the content and the chat allows forwarding. Keep the bridge connected. A disconnect before the scheduled time can discard the pending message or key. History sync does not recover pending scheduled messages.

### Why did the bot react with ⚠️ on Discord?

WhatsApp explicitly rejected the message or at least one part of an album in a direct chat or group. Check WhatsApp before resending. Other parts may already have arrived. WA2DC won’t repost the album automatically.

The warning works with read receipts turned off. It needs access to the original Discord post and permission to add reactions. A timeout, a group membership change or a local save error won’t trigger it. A missing warning doesn’t guarantee delivery. WA2DC can lose the match after a restart or after an hour.

### How long can WhatsApp request a resend?

WA2DC keeps eligible originals for up to seven days. Disappearing messages expire sooner if their timer runs out. Status updates expire within 24 hours and require a verified audience for a resend. A retry never resets these timers.

### What happens to deleted WhatsApp messages?

The bridge drops deleted originals and edits from its active cache and evicts recent send retries. Chat clears honor the selected range and retained stars. A local chat clear does not bulk-delete Discord history. Deletion markers prevent late updates from restoring content during the seven-day cache window. Old backups may still contain messages. This is not forensic disk erasure.
