# Configuration

WA2DC combines startup environment variables with settings persisted by slash commands. Environment variables configure secrets and process-level behavior; slash commands configure bridge behavior and are stored in SQLite.

## `.env` loading

- Source runs load `.env` from the current working directory.
- Packaged executables load `.env` from the executable's directory.
- Docker Compose passes the repository's `.env` through `env_file`.
- Existing operating-system environment variables take precedence over values in `.env`.
- A missing file is ignored. Other read errors stop startup.

WA2DC does not change `.env` permissions. Restrict it to the runtime account, for example with `chmod 600 .env` on Unix-like systems.

## Supported operator variables

| Variable | Purpose | Default / important behavior |
| --- | --- | --- |
| `WA2DC_TOKEN` | Supplies the Discord token during first-run setup | Prompted interactively when absent; the resulting token is persisted in SQLite |
| `WA2DC_REMOVE_DB_PASSPHRASE` | Set to `1` with the original passphrase only during the [one-time upgrade](setup.md#upgrading-to-the-baileys-sqlite-store) to remove application encryption | Off |
| `WA2DC_DB_PASSPHRASE` | Encrypts app data only. WhatsApp credentials in `baileys.sqlite` stay unencrypted | Must be set before first database creation; setting it later does not convert an existing unencrypted database |
| `WA2DC_UPDATE_CHANNEL` | Chooses release notifications | `stable`; use `unstable` for prereleases |
| `WA2DC_CACHE_DIR` | Sets the parent directory for the packaged [runtime cache](#media-tooling) | Absolute path, optional |
| `WA2DC_KEEP_OLD_BINARY` | Forces retention of the previous packaged executable for rollback | Set to `1`; packaged installs normally retain rollback data through the persisted default |
| `WA2DC_LOG_LEVEL` | Sets watchdog and worker Pino verbosity | `info`; valid values are `trace`, `debug`, `info`, `warn`, `error`, `fatal`, and `silent` |
| `WA2DC_TLS_TRUST_CHECK` | Runs anonymous certificate-rejection and HTTPS positive-control checks, then exits before opening storage or starting the bridge | Unset; set to `1` when launching the watchdog entry point or packaged executable. See [TLS validation](dev/security-and-privacy.md#temporary-application-distrust) for the contacted hosts and output |
| `WA2DC_WHATSAPP_BROWSER` | Advanced WhatsApp browser-profile override | `android`; supported values are `android`, `macos-chrome`, `windows-chrome`, `ubuntu-chrome`, and `baileys` |

`WA2DC_WHATSAPP_BROWSER` is mainly a pairing or startup diagnostic. Changing profiles for an existing registered session can clear WhatsApp authentication and require pairing again.

An encrypted database exits at startup if its passphrase is missing or wrong. Back up the passphrase separately from the database.

## Important bridge defaults

- New WhatsApp chats create regular Discord channels. `/chat default` can switch to managed forum threads.
- Bridging is bidirectional. `/bridge direction` can restrict it to WhatsApp → Discord or Discord → WhatsApp.
- An empty whitelist permits every linked chat. Adding entries restricts bridging to those chats.
- Discord attachments upload to WhatsApp by default; Discord embeds do not. Newsletter image/video attachments also upload as media; `/newsletter links enabled:true` switches them to plain links.
- WhatsApp audio stays in its original format unless `/media mp3 enabled:true` is selected.
- WhatsApp media uploads to Discord use batches of 10 attachments. WA2DC stages them sequentially in a private operating-system temporary directory so retries can replay the same files, then removes the batch after delivery or fallback.
- Mirrored deletions and public read-receipt notifications are enabled.
- Contact avatars come from WhatsApp by default. `/contacts avatar set` stores a custom HTTPS image URL for a contact; `/contacts avatar reset` removes it.
- Local downloads, the local download server, HTTPS, and download pruning are disabled.
- The local download server defaults to `127.0.0.1:8080` and generates `localhost` URLs.
- Update notifications follow the stable channel.

The [Slash Command Reference](commands.md) documents every persisted setting and accepted option.

## Storage and backups

WA2DC uses one live database, `storage/baileys.sqlite`. **WhatsApp session keys remain unencrypted.** Optional `WA2DC_DB_PASSPHRASE` protection covers application payloads only. Restrict access to the entire directory and use encrypted disks and backups. There are no editable `storage/settings`, `storage/contacts`, or other legacy flat files.

For a consistent backup:

1. Stop WA2DC.
2. Copy the complete `storage/` directory.
3. Preserve the matching database passphrase if encryption is enabled.
4. Restart WA2DC.

Do not edit SQLite rows while WA2DC is running. Use slash commands to change supported settings.

## Media tooling

`ffmpeg` is optional and is not installed by WA2DC. Mono Ogg Opus voice notes from Discord pass through directly. FFmpeg enables conversion of other voice formats, WhatsApp GIF-to-GIF conversion, and opt-in WhatsApp audio-to-MP3 conversion. Each flow falls back to a compatible original payload when possible.

The executable includes native media and voice libraries. At startup WA2DC verifies the installed files and recreates missing or damaged copies from the executable. It can do this offline. Keep the cache on a local volume where the service account can write and load native libraries.

| Platform | Default cache location |
| --- | --- |
| Linux | `$XDG_CACHE_HOME/wa2dc` or `$HOME/.cache/wa2dc` |
| macOS | `$HOME/Library/Caches/WA2DC` |
| Windows | `%LOCALAPPDATA%\WA2DC\Cache` |

To relocate the cache, set `WA2DC_CACHE_DIR` to an absolute parent directory. WA2DC creates its own `wa2dc` subdirectory. Keep `storage/` separate. The cache holds code and native libraries and can be rebuilt without pairing again.

QuickTime video remuxing uses the built-in avconvert tool on macOS and FFmpeg on other platforms. Without a converter, MOV clips are sent as documents.

The official Docker image contains the native image/sticker libraries but does not currently include optional `ffmpeg`. Build a custom image if those conversions are required in Docker.

## Local download server safety

The built-in server is local-only by default. To expose it to other devices, configure both the bind address and generated URL host, then secure the listening port with a firewall, reverse proxy, or TLS. Signed links prevent path guessing but do not replace network access controls. Set a nonzero link TTL when URLs should expire.

## Update behavior by installation type

| Installation | Notification | Self-update | Rollback |
| --- | --- | --- | --- |
| Linux x64 packaged binary | Yes | Yes | `/update rollback` and automatic startup rollback when backups exist |
| Linux ARM64 packaged binary | Yes | Yes | `/update rollback` and automatic startup rollback when backups exist |
| macOS Intel packaged binary | Yes | Yes | `/update rollback` and automatic startup rollback when backups exist |
| Windows x64 packaged binary | Yes | Yes | `/update rollback` and automatic startup rollback when backups exist |
| Other packaged platform, including macOS/Windows ARM | Yes | No update button; install manually | Manual replacement |
| Docker | Yes | No | Pull a previous image tag and recreate the service |
| Node.js source | Yes | No | Check out the previous source revision and run `npm ci` |

Official container releases publish immutable version tags plus the moving `latest` tag for stable releases and `unstable` for prereleases. Docker Compose uses `latest` by default. Use `unstable` only when deliberately following prereleases, and pin an immutable version tag when predictable rollback is important.

After two nonzero startup exits inside the 120-second update validation window, the packaged watchdog restores the previous executable and any matching legacy runtime backup.

Stable checks use GitHub's latest stable-release endpoint and never select a prerelease. The `unstable` channel follows beta releases only and scans enough release history to handle long beta cycles. WA2DC never offers an older release when the installed version is newer. Releases from `v2.5.0-beta.1` onward require the signed update manifest as well as the individual asset signatures; earlier releases retain the fixed legacy signature flow for compatibility.

## Voice calls

In the 2.7 beta, a server administrator can run these commands in the control channel.

1. Run `/bot permissions` to check the bot’s access. The invite requests View Channel, Read Message History, Send Messages, Send Messages in Threads, Manage Channels, Manage Roles, Connect, Speak and Use Voice Activity. Move Members lets it move someone who is already in voice on this server. Allow outbound UDP for Discord and WhatsApp.
2. Run `/calls operator action:add role:@Team` or choose `/calls access mode:everyone`. Operators start, answer and decline calls. Both modes require access to the conversation. Initially the operator list is empty.
3. Run `/calls enable enabled:true` and check `/calls status`. If voice room permissions are missing, grant them and repeat the enable command. Use `/calls enable enabled:false` to stop live calls.

Only bidirectional, whitelisted direct chats are eligible. One call can run at a time. Use **Answer** or `/calls start` in the linked chat. If you are outside voice, click the private room link and join before the offer expires. **Decline** asks for confirmation because it stops ringing on all WhatsApp devices. Video offers can be answered with audio only.

For incoming calls, WA2DC checks the sender’s WhatsApp ID and any phone number already linked to it. A number reported by the call alone cannot grant access or move a chat. If you have a whitelist and WA2DC cannot match a caller to a listed number, the caller’s WhatsApp ID must itself be allowed. The same check applies to voicemail and missed-call replies.

Anyone who can view and read the linked channel or forum thread can click **Join call** and talk to the WhatsApp contact. The bot grants access individually. Discord administrators can bypass channel permissions. If someone enters outside this flow the bridge stops. When the controller leaves, the longest-connected eligible member takes over. Without a successor the call ends. Use **Hang up** or `/calls hangup` in the linked conversation to end it for everyone.

Voice reception depends on Discord behavior that can change. Test both directions in a private chat before relying on it. Group calls retain normal notifications. With all three call features disabled, direct calls do too.

## Voicemail and missed calls

Live calling, automatic pickup and missed-call replies are independent. All three start off. A server administrator can configure them in the control channel. Give the bot **Attach Files** and permission to post in each linked conversation. Check who can read those channels before collecting messages.

1. Run `/voicemail preview` to hear the Greek and English recordings and read the default reply. The preview appears in the control channel.
2. Run `/voicemail enable enabled:true` to answer after 20 seconds. The caller hears the greeting and a tone, then can leave up to 60 seconds of audio. **Send to voicemail** lets an operator skip the wait. Joining voice and connecting first cancels pickup. A video offer uses audio only.
3. Run `/voicemail settings reply:text` to ask callers who hang up early or get declined to send a text or voice message on WhatsApp. Use `reply:voice` for a voice note or `reply:off` for no follow-up. Replies from callers arrive in Discord like any other WhatsApp message.
4. To change the timing, try `/voicemail settings ring_seconds:15 record_seconds:90 cooldown_minutes:60`. WA2DC sends at most one automatic follow-up per caller during the cooldown. Answering elsewhere, offline call history and completed voicemail sessions do not trigger a reply.

If a temporary connection error prevents voicemail from starting, the bot retries once on the same call. If voicemail fails, the Discord card shows which step failed. With either text or voice replies enabled, the bot sends a separate Greek and English text asking for a WhatsApp voice note. It shares the missed-call cooldown. If the bot cannot accept the call because Discord attachments are unavailable, it waits for a missed or declined call first. Silence and a normal hangup during the greeting do not trigger this text.

Use `/voicemail text` to write your own text. Use `/voicemail greeting` to replace either recording. Ask the caller to leave a recorded message after the tone in your live greeting. WA2DC adds the tone. Audio plays locally without a speech service or API key.

The bot posts a WAV file to the linked Discord chat or thread. It stops after five seconds of quiet following speech, ten seconds without speech, hangup or the configured limit, whichever comes first. Silence is discarded. The Discord upload limit can shorten recordings. WA2DC keeps no local copy after delivery or upload failure. Deleting a voicemail in Discord follows Discord's retention policy. Make sure you have permission to collect and share voicemail where you operate.

Use `/voicemail enable enabled:false` to stop automatic pickup. Also set `/voicemail settings reply:off` to stop automatic follow-ups. The same bidirectional routing, direct-chat and whitelist checks apply to all three options.

## WhatsApp actions and group alerts

Only Discord administrators can use new shared-account actions until an administrator assigns a role with `/bot operator` in the control channel. Call operators remain separate. Use `/group alerts` to disable or enable suspension and restoration notices independently. These group notices default to on. See the [command guide](commands.md#whatsapp-actions) for limits and privacy details.

Android logins use UDP for WhatsApp calls and voicemail. Other profiles continue to use WebRTC. Keep the existing login profile when upgrading. A connected relay alone cannot confirm working two-way audio.
