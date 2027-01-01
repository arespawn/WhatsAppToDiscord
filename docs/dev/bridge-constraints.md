# Bridge Constraints

> Owner: WA2DC maintainers
> Last reviewed: 2026-08-30
> Scope: Routing, identity, anti-loop, thread/newsletter, and transport constraints that prevent regressions.

## Echo-loop and message tracking

Mirrored events must not bounce indefinitely between transports. Preserve and extend the relevant trackers when adding event types:

- `state.sentMessages`
- `state.sentReactions`
- `state.sentPins`
- bounded bidirectional recent-message mappings in `state.lastMessages`; repeated writes refresh existing keys without consuming additional capacity, and album mappings may retain several WhatsApp IDs pointing to one Discord message
- TTL message payloads in `src/messageStore.js`

For a single Discord delete after restart or cache eviction, use the gateway event only on a cache miss. Require a live linked channel, normal direction and whitelist checks, a reciprocal mapping, and a stored outgoing key in the same chat for each target. Include mapped album children. Skip newsletters and broadcasts. Do not fetch a deleted message or infer deletes from missing history.

For Baileys retries, return a stored payload only when the requested and stored keys both identify an outgoing message. Look it up in the requested chat or its mapped PN/LID alias. Baileys gates resend on fromMe. Outbound Status retries also need a verified audience. Its shared lookup also serves incoming message secrets, so require an explicit direction matching the stored key for either direction.

Enable Baileys’ distribution mismatch detection. Invalidate the affected group and any pending metadata read. Let Baileys bypass membership and device caches on its next eligible send, paced per group. Never repost the triggering message or start a second refresh from the mismatch event.

Reserve WhatsApp IDs before submission, including the album parent and each child. Only an explicit outgoing `WAMessageStatus.ERROR` can trigger ⚠️ on a direct or group source post. Check the socket, account, chat or verified alias, direction, whitelist and unique live channel or thread link. Fetch the exact source again and deduplicate by post before waiting for Discord. Ignore the bot’s own reaction events. Missing permissions remain a private diagnostic.

Keep local storage, ACK tracking and Discord replies outside the transport failure path. Only use attachment or newsletter poll fallbacks for a definite preparation failure or refusal. Treat unknown outcomes as potentially sent. Save missed-call text and voice originals even when a self-upsert never arrives.

Newsletter pending-send/server-ID correlation has separate bounded state in `src/newsletterBridge.js`; do not substitute ordinary Baileys outbound IDs where WhatsApp requires a newsletter `server_id`.

Baileys can deliver an edit inside a protocol message, directly inside a buffered upsert, or as a separate update for a mapped message. Use the original target ID and the same routing and echo checks. Skip incomplete edits without interrupting the rest of the batch. Keep the original stored payload for retries and message secrets when applying a mapped edit.

## WhatsApp identity

WhatsApp contacts may be represented by PN JIDs, LIDs, or discovered PN↔LID pairs. Use shared helpers such as:

- `utils.whatsapp.formatJid(...)`
- `utils.whatsapp.hydrateJidPair(...)`
- `utils.whatsapp.migrateLegacyJid(...)`

Do not hardcode a contact as exclusively `@s.whatsapp.net` or `@lid`. Identity-aware behavior includes chat links, whitelists, mention links, sender tracking, contact naming, and quoted-message attribution.

Display “You” only for an exact match against the linked account’s phone JID or LID after validating and normalizing both with `directUser`. Never infer an alias from a shared digit prefix or from matching digits on different servers.

Group changes, participant events and `groups.dirty` invalidate rosters immediately. One queue per socket combines changed IDs for 750 ms and uses `groupMetadataBatch` for bursts. Retry incomplete groups individually once after the 30-second cooldown. Rate limits pause background queries for 60 seconds. Only complete rosters from current requests populate the five-minute cache. Permission checks still fetch fresh metadata, and lightweight resync only updates names.

## Routing gates

Every new message/event flow must preserve:

- `state.settings.oneWay`: `bidirectional`, `to-discord`, or `to-whatsapp`
- whitelist checks through `state.settings.Whitelist` and `utils.whatsapp.inWhitelist(...)`
- sent-event tracking before mirrored events can be observed on the opposite transport
- `broadcast: true` for Discord-to-WhatsApp `@broadcast` sends
- the resolved Discord thread target ID while retaining the parent webhook host channel ID

Managed forum hosts are selected by configured name and a bot-owner marker in the forum topic. Separate WA2DC bot users must not silently share a managed host. Only forum threads are supported bridge thread targets; raw threads under text channels are rejected.

## Discord startup

Register commands, cache the control channel and recover tracked voice rooms on Discord.js clientReady. Subscribe once, as v14 also emits the deprecated ready event. The client and stored webhooks use the same explicit REST agent.

## Mentions and Discord limits

- Partition long Discord output with `utils.discord.partitionText(...)`; Discord messages are limited to 2,000 characters.
- Enable Discord `@everyone` parsing for WhatsApp `@all` only when WhatsApp includes mention-all metadata.
- Send WhatsApp `mentionAll` for Discord `@everyone`/`@here` only when Discord includes real everyone-mention metadata and the target is a WhatsApp group.
- Translate individual mentions only from real platform mention metadata; do not interpret arbitrary typed `@name` text.
- Respect `DiscordFileSizeLimit` and local-download fallback behavior.

Custom Discord avatars resolve from the sender JID, including group participants, before the WhatsApp profile-picture cache. Keep overrides separate from that cache so removing an override restores normal WhatsApp lookup. PN/LID migrations must carry avatar settings with the other contact state.

## Media delivery

- When a WhatsApp media message has a `directPath`, the pinned-Baileys patch replaces obsolete `a.whatsapp.net` / `web.whatsapp.net` URL hosts with Baileys' default media host. Preserve explicit host overrides, other URL hosts, and URL-only downloads. See [upstream PR #2778](https://github.com/WhiskeySockets/Baileys/pull/2778).
- Bound WhatsApp-to-Discord attachment batches with `WhatsAppDiscordMediaBurstSize`; never exceed Discord's 10-file upload limit.
- Keep ordinary WhatsApp media lazy until Discord send time. Stage attachments sequentially into private temporary files, enforce `DiscordFileSizeLimit` against actual bytes, and retry from those replayable files instead of reopening WhatsApp streams.
- Apply a 60-second timeout to each WhatsApp media download and to Discord REST requests. A failed attachment must not discard successful siblings: upload the remainder with a notice, or preserve the message text and emit the check-WhatsApp fallback when none can be staged.
- Use the active socket’s `downloadMediaMessage` with the original message and cancellation signal for staging, conversion and local downloads. Let Baileys request re-upload once for eligible 404/410 responses. Never retry stream failures or channel downloads. For keyless channel files require an original newsletter envelope, full media path and 32-byte SHA-256 digest. Consume the entire stream before publishing so late digest failures discard the file.
- Propagate download cancellation to the HTTP request and destroy the HTTP source when its decrypt stream closes or fails. The pinned Baileys patch owns that stream lifecycle and cancels unused error-response bodies.
- GIF and opted-in MP3 conversions enforce the configured upload limit while reading input and collecting converted output. Oversized converted output falls back to the original media; oversized input follows the normal local-download/size-notice policy. Discord audio and sticker HTTP reads enforce their existing 25 MiB and 8 MiB limits while streaming and cancel unused bodies.
- Keep `@discordjs/rest` on its native request/response strategy and give both the main client and standalone stored-webhook clients a shared, explicit Undici 6 agent. The process also loads newer Undici majors through link preview handling; allowing those packages to replace the global dispatcher underneath Discord REST can leave multipart bodies unsent. Record WhatsApp↔Discord mappings before attempting announcement-channel crossposts, and run crossposts as error-contained follow-up work so publication delays cannot suppress mappings or block later bridge messages.
- Retry transient Discord upload failures from Undici and Node HTTP/2 streams, then emit a fallback notice instead of silently dropping media. Upload diagnostics may include counts, byte totals, durations, attempts, outcomes, and bounded error/cause codes, but never message content, sender IDs, or webhook tokens. Log retries and fallbacks for text-only sends too; only their routine successes are omitted.
- Normalize unsupported static Discord images when possible, fall back to WhatsApp document delivery on failure, and precompute outbound JPEG thumbnails when tooling is available.
- Before album selection, remux Discord QuickTime videos up to 25 MiB in ordinary chats. Use a single 60-second fetch deadline across guarded redirects and log only the fallback category. Only use inline MP4 for successful AVC output. Keep unsupported MOV files as documents. Skip newsletters, GIF playback and native MP4.
- Send album-eligible image/video sets to ordinary WhatsApp chats as media albums; keep mixed or unsupported sets on the sequential fallback path. For newsletters, publish consecutive media in Discord order and collect their acknowledgments together. Track each upload by its outbound ID so a late acknowledgment affects only that attachment.
- Prepare up to two media uploads per album concurrently. Stream large in-memory inputs in 256 KiB slices for encryption. Wait for in-flight work to finish before fallback, then relay successful albums in source order. Never retry an entire album once relay has started.
- Mirror WhatsApp view-once media as Discord spoiler attachments.
- Deduplicate Discord animated uploads/provider embeds and prefer the true animated candidate over static previews.
- Convert WhatsApp `gifPlayback` video to a Discord GIF when `ffmpeg` is available; preserve the original video on failure.
- For mono Ogg Opus voice notes, keep the original bytes, declare the Opus codec and adapt Discord's waveform to 64 samples when available. Keep the FFmpeg path for other audio that needs conversion. Greeting upload duration limits are separate.
- Preserve WhatsApp audio by default. Convert to MP3 only when configured and fall back to the original attachment.
- Prefer Discord's sticker asset URL. Convert static and animated stickers through the dedicated renderer when available. Keep zero-scale Lottie layers invisible without passing a singular transform to the native canvas. The packaged smoke test exercises that case.

Discord Lottie stickers sample the full timeline at up to 60 fps, 180 frames and 10 seconds. Compute millisecond delays from frame boundaries. Merge identical frames and keep their duration. Render one animation at a time and keep at most six successful conversions by content hash. Dense clips use a 32-pixel inset on the 512-pixel canvas. Reduce the sample count if the lossless WebP exceeds the [WhatsApp sticker size guideline](https://github.com/WhatsApp/stickers/blob/main/Android/README.md).
- Keep Discord-to-WhatsApp bare-URL normalization narrow enough that email addresses remain unchanged.

## WhatsApp Status

Only send reactions to mirrored statuses when the whitelist, direction and `MirrorWAStatuses` allow it. Look up the mapped message in `wa2dc_messages` under `status@broadcast`. Use the original key with a valid PN or LID participant for someone else’s status. Omit the participant only for a confirmed self-authored status. Skip missing or ambiguous keys. Keep top-level status notifications acknowledgement-only.

## Newsletters

Use native Baileys newsletter encoding through `sendMessage(...)`. Do not rewrite outgoing stanzas.

- Run the guarded preview lookup once for a text link. Keep URL and redirect validation, size limits and timeouts. Disable Baileys’ default fetch even when lookup fails. Only quote messages from the same newsletter.
- Image/video attachments follow `NewsletterMediaUrlFallback`: send plain URLs when enabled; otherwise upload media through newsletter-specific endpoints, with server thumbnails and the upload handle as the message stanza `media_id`. Keep handle tracking bounded and retry-safe, and keep newsletter media out of ordinary encrypted-media caches. Failed uploads retain the text/link fallback.
- Other attachment types are skipped with a user-facing notice and the [WhatsApp newsletter-media guidance link](https://faq.whatsapp.com/549900560675125/).
- Discord-originated newsletter edit/delete is not dispatched; remind the user to perform it in the phone app.
- Prefer the returned `server_id` or match a successful `messages.update` acknowledgement to the exact pending outbound ID and newsletter. Retain upsert and live-update recovery. Fetch recovery requires a unique text or caption match.
- Send reactions with `newsletterReactMessage(jid, serverId, reaction?)` only after resolving the server ID. Report rejections to Discord and discard the failed reaction’s echo marker.
- Newsletter polls try the interactive payload first and fall back to text after send failure or acknowledgement rejection.
- Incoming reactions may arrive through `newsletter.reaction`, raw `live_updates`, or both; correlate by `server_id` and deduplicate.

Keep newsletter acknowledgement, pending-send and debug state bounded. Track outgoing newsletter and status reactions by socket, chat, post and emoji. Suppress echoes from each source separately and expire entries after 30 seconds.

Newsletter metadata reads support JSON and the typed desktop MEX document `9779843322044422` for Argo replies. Keep its ordered wire fields paired with that document ID. The subscriber command can read the aggregate count from the same document.

## Shared actions and message updates

Use the active guild, resolved thread or channel, direction and whitelist for every action. Resolve Discord targets from a live message and reciprocal mapping, then fetch the stored parent in that chat or its known phone/LID alias. A participant is never an alternate group ID. Reserve sent IDs before awaiting delivery. Do not retry an uncertain action.

For polls and events, merge fresh responses into the original payload, preserving keys for retries and keeping the last result for each voter or responder. Replays must not cause another post. Discord-created two-way polls use a bot post for controls. Webhook mirrors use slash actions. Hide raw interactive parameters, suppress unwanted mentions and avoid cross-posting structured locations and offers.

Contact removals require both name fields to be explicitly cleared. A partial update is insufficient. Process group suspension notices independently of Status mirroring.

## Live voice

For Android login profiles, use the UDP dialer in baileys-voip 0.1.4. A connected socket only means the local socket is ready. Wait for active media before starting audio or the voicemail greeting. Abort closes the socket and stale callbacks cannot feed the new session. Keep WebRTC for other profiles. Never choose by caller handset.

Ignore group offers and voice chats before assigning rooms, voicemail or replies. One manager owns the call stanza hook for each enabled socket. Keep it through transport reconnects, cancel pending offers, timers and voicemail, and release live audio and Discord rooms. Block dialing until the next open. Destroy the manager on final shutdown, account replacement or disabling all call features. Suppress duplicate direct call events from the legacy notification path. Validate the target, whitelist, direction and live member access on transitions. Issue room access per button click and close on unexpected membership. Operator authorization controls answering and handover, independently of listener access. Subscribe only to explicitly admitted members and exclude the bridge bot. Opus uses 20 ms packets decoded at 16 kHz mono, with bounded queues feeding 60 ms WhatsApp frames.

Route an incoming direct call by the device sender in `offer.from`. Validate the ID before removing the device suffix. Read the phone or LID alias from the receiving socket’s local mapping store. Skip network lookups and use the sender alone if the lookup fails. Check the whitelist before creating a channel. Keep the resolved identity for voicemail and missed replies.

The `caller` and `callerPn` fields cannot establish identity or grant access. Never pass that pair to `hydrateJidPair`, which can migrate chat, contact and whitelist entries. [Baileys 7.2.2](https://github.com/WhiskeySockets/Baileys/security/advisories/GHSA-gr39-hf76-ppfv) stops saving those claims in its own mapping store. The bridge must enforce this rule independently.

The VoIP adapter also exposes `learnIdentity` before the manager emits `incoming`. The manager gets a separate view of the socket that ignores the adapter’s mapping writes and Signal session migrations. Keep the original repository available to normal Baileys sync and encryption. Recheck this boundary when updating the voice package.

For live direct calls, attach the setup timer and cancellation signal before calling `place` or `accept`. A relay can start before either returns. Bound the wait for the handle separately from the wait for `Active` (30 seconds incoming, 45 outgoing). Hang up a late handle without touching its successor. A consumed offer must never be accepted again.

The WebRTC dialer in `src/calls/relayTransport.js` loads the pinned baileys-voip 0.1.4 answer builder and channel lifecycle from the same runtime as the manager. Check their paths and behavior when upgrading. Preserve fingerprint verification, negotiated unordered channel 0, zero retransmits and the 120,000-byte backlog ceiling. Voicemail uses the same instrumented transport as live calls. Log the address family, candidate counts, channel state and selected path for each attempt. Keep addresses and credentials out of logs. Only forward packets from an open channel owned by the current session and socket.

For WebRTC calls in both directions, offer the advertised UDP port first and WhatsApp Web's port 3480 at lower ICE priority on the same relay IP. Offer 3480 only once. The second candidate shares the verified fingerprint and credentials within one peer connection. The [upstream answer builder](https://github.com/WhiskeySockets/Baileys/pull/3079) supplies both candidates. Pass its answer through unchanged. Record the candidate count and a path label only.

Relay setup permits a 10-second attempt and one 8-second retry within the engine's roughly 20-second deadline. Keep the first attempt's close event out of the engine queue. If setup fails with an outgoing handle, request hangup before rejecting the dial and bound that wait. Room deletion and card edits proceed independently. A selected ICE pair or open channel alone cannot start the audio bridge. Wait for the engine's active state.

The receptionist owns the same session as a live answer. Claim it before awaiting Discord cleanup. Validate attachment permission and the offer before accepting. Only subscribe for recording after the entire greeting and beep play. Hangup may end the receiver before the stream emits end, so finalize partial audio exactly once. Never connect a Discord microphone in this phase. Recheck the chat mapping before uploading. Preserve terminal notices while resolving a new caller. Send ordinary follow-ups only for live unanswered or declined direct offers. Reserve the caller cooldown and track the outbound ID before sending.

Voicemail uses the same bounded relay retry as live calls. Retry the channel once on a transient error, never the incoming offer. Stop waiting for the call handle after 30 seconds and hang up a late handle. Wait up to 30 seconds for active media. Record only fixed failure descriptions in `voicemailFailed` and the Discord card. Never log the exception, relay address or credentials.

A technical failure after pickup starts can trigger a bilingual text requesting a WhatsApp voice note. Before pickup, wait for a missed or declined notice. Recheck routing, the receptionist and reply settings. Use the same SQLite cooldown and sender tracking as ordinary missed replies. Silence, normal hangups, pickup elsewhere, cancellation and successful delivery must not trigger this fallback.

The built-in prompts use stock female speech generated offline with Chatterbox Multilingual (Greek) and Kokoro-82M af_heart (English and voice reference). No caller recordings are used for generation. Check both languages, the tone and the voice note on a paired test phone before promotion. The ESM and packaged builds embed both files through scripts/buildPkgBundle.js.

## Reusing lookups

A message can reuse its resolved channel and sender during one upsert. Check self and participant identity first. Keep quote attribution separate. A reaction only scans alternate mappings on a direct miss. Album deletion still needs every matching ID.

Whitelist checks index each nonempty settings array once and freeze it. Replace the array on edits, including PN/LID migration. Run `node scripts/benchmarkBridge.js` against synthetic contacts and mappings. Pass another installed checkout as the first argument to measure that revision with the same workloads.

Each WhatsApp socket has its own cache of up to 1,024 recently used profile previews. Concurrent readers share a request. Contact changes replace pending previews, and a missing preview can be retried after one minute. Custom avatars always take priority.

Only clients constructed from stored webhook credentials own Discord REST timers. Release these clients when their link is permanently discarded. A command that can restore a link on failure must keep the original client until the save succeeds. Guild webhooks and the shared HTTP agent have separate owners.

## Scheduled messages

Baileys decrypts scheduled messages and emits their ordinary contents in a message upsert. Ignore encrypted placeholders. Apply the same whitelist, direction and sender checks whether the key arrives before or after the message. Pending reveal keys and payloads live in Baileys memory and may be lost on disconnect.

Discord delivery tracks non-edit messages by chat and WhatsApp ID while a send or album is pending. A successful mapping suppresses matching replays for 60 seconds. A failed send without a mapping can retry. Edits continue through the existing edit path.
