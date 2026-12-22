# Slash Command Reference

WA2DC controls are Discord slash commands. Type `/` in a server shared with the bot, then search for the command name. Select a group and an action. Most commands work in linked channels. Replies outside the control channel are private. `/bot restart` is restricted to the control channel.

Required options use angle brackets. Optional options use square brackets. Discord also shows each command's live option descriptions and allowed values.

## Moving to grouped commands

The old standalone commands have moved into groups. Search with `/bot help query:pairwithcode` or see the [migration table](#former-command-names). If Discord still offers the old command, reopen the command menu.

Before upgrading, administrators should review **Server Settings → Integrations**. Existing app-wide rules stay in place. Discord applies command permissions to a whole group. If an affected command has a custom restriction, WA2DC leaves the registration intact and warns in the control channel. Old shortcuts cannot run on the new bot. Protect the affected actions with equally restrictive app-wide rules before clearing the old overrides and restarting. If that would grant unwanted access or block needed access, stay on the previous version until the restrictions can be reconciled.

## Conversations and threads

### `/bot pair`

Request a WhatsApp pairing code for a phone number. QR pairing is generally more reliable. The number may contain a leading `+`, spaces, dashes, dots, or parentheses; WA2DC normalizes it before sending the request. See [Troubleshooting & FAQ](faq.md) for browser-profile restarts and pairing failures.

Usage: `/bot pair phone:<E.164 phone number>`

### `/chat info`

Show the WhatsApp JID, chat type, and Discord channel/thread mode linked to the current target.

Usage: `/chat info`

### `/chat start`

Start a conversation with a saved contact or phone number. WA2DC creates a Discord channel or forum thread according to `/chat default`.

Usage: `/chat start contact:<name or phone number>`

### `/chat default`

Choose whether newly discovered WhatsApp chats become regular Discord channels or forum threads. In thread mode, `host_name` selects the managed forum name; otherwise WA2DC uses `whatsapp-threads`, adding a numeric suffix when needed.

Usage: `/chat default mode:<channel|thread> host_name:[forum name]`

### `/chat threads notifications`

Toggle the one-time notification sent when WA2DC creates a new WhatsApp forum thread. Notifications are not repeated for every mirrored message.

Usage: `/chat threads notifications enabled:<true|false>`

### `/chat threads targets`

Add, remove, or list the Discord users and roles notified when a new WhatsApp thread is created. For `add` and `remove`, provide exactly one user or role.

Usage: `/chat threads targets action:<add|remove|list> user:[@user] role:[@role]`

### `/chat link`

Link an existing WhatsApp chat to an existing Discord text/news channel or forum thread. Raw threads under text channels are unsupported. Set `force` only when intentionally replacing another chat's link.

Usage: `/chat link contact:<name or phone number> channel:<#channel or forum thread> force:[true|false]`

### `/chat move`

Move an existing WhatsApp link and its webhook to another Discord target. Set `force` only when intentionally replacing the destination's current link.

Usage: `/chat move from:<#current target> to:<#new target> force:[true|false]`

### `/contacts list`

List known WhatsApp contacts and groups, optionally filtered by text. Use `/bot resync` if expected entries are missing.

Usage: `/contacts list query:[search text]`

### `/poll create`

Create a WhatsApp poll from a linked Discord target. Supply at least two comma-separated options; `select` defaults to one. Use zero to allow any number of choices. Two-way chats get a shared Discord post with live totals and voting controls for authorized users. Newsletter polls fall back to a text summary when WhatsApp rejects the interactive payload.

Usage: `/poll create question:<text> options:<comma-separated choices> select:[count] announcement:[true|false]`

### `/message pin duration`

Set the default expiry for WhatsApp pins created from Discord.

Usage: `/message pin duration duration:<24h|7d|30d>`

## WhatsApp actions

Use these actions in the linked channel or forum thread. Discord administrators and the role set with `/bot operator` can act as the shared WhatsApp account. The actions respect the whitelist and direction settings. Call operators have separate access.

When an action asks for a message, paste its Discord link or ID from the same chat. A post may still be visible after its mapping or WhatsApp payload has expired. Use WhatsApp if the bot cannot verify it. If delivery is uncertain, check the chat before sending again.

### `/bot operator`

In the control channel, administrators can set, check or clear one Discord role for WhatsApp actions. Choose a regular role. Clearing it restores administrator-only access.

Usage: `/bot operator action:<set|show|clear> role:[@role]`

### `/poll vote`

Select options on a mirrored poll. WhatsApp records one shared response for the linked account. Replacing a vote changes that account's previous choice. Use WhatsApp for polls with more than 25 options or unverified choices.

Usage: `/poll vote message:<ID or link>`

### `/poll clear`

Confirm removal of the shared account's vote.

Usage: `/poll clear message:<ID or link>`

### `/poll add`

Add a distinct choice of up to 255 characters to a group poll that allows new options.

Usage: `/poll add message:<ID or link> option:<new choice>`

### `/event respond`

Respond on behalf of the linked account. The event post shows the schedule and response totals. Check WhatsApp for the full attendee list.

Usage: `/event respond message:<ID or link> response:<going|maybe|notGoing>`

### `/message keep`

Ask WhatsApp to keep an eligible disappearing message in the chat for everyone. This leaves local storage limits and Discord pins unchanged.

Usage: `/message keep message:<ID or link> confirm:<true>`

### `/message unkeep`

Allow a disappearing message to expire again. Review the linked account's own messages in WhatsApp because undoing a keep can revoke them.

Usage: `/message unkeep message:<ID or link> confirm:<true>`

### `/location request`

Ask a direct contact to share a location. They choose whether to reply. Shared pins and event locations are visible in the linked channel's history. A live share shows only its initial pin when available.

Usage: `/location request`

### `/send offer`

Send an offer with a code, a link or both. An optional expiry takes a future ISO timestamp with a time zone. The fallback text includes the details. Some WhatsApp for Mac clients hide messages with copy buttons. Choose plain text for broad compatibility. Everyone with linked-channel access can read mirrored offers.

Usage: `/send offer text:<message> format:<interactive|plain> code:[code] link:[URL] expires:[ISO timestamp]`

### `/send copy`

Send text with a copy button or use plain text for Mac compatibility. Avoid posting private codes to shared chats.

Usage: `/send copy text:<message> code:<text to copy> format:<interactive|plain>`

### `/send buttons`

Send 2–10 distinct quick replies, each up to 20 characters. The contact's choice appears in the linked channel.

Usage: `/send buttons text:<message> options:<comma-separated choices>`

### `/send list`

Send a list of 2–10 distinct choices, each up to 20 characters.

Usage: `/send list text:<message> options:<comma-separated choices>`

### `/message reply`

Select a supported quick reply or list choice within 60 seconds. The menu is private. The answer is sent as the linked account. Use WhatsApp for unsupported actions.

Usage: `/message reply message:<ID or link>`

### `/group alerts`

Administrators can switch suspension and restoration notices on or off from the control channel. Alerts default to on for permitted linked groups. Profile and Status settings stay unchanged.

Usage: `/group alerts enabled:<true|false>`

### `/group report`

Report another member's message to the WhatsApp group admins as the linked account. The group must allow member reports.

Usage: `/group report message:<ID or link> confirm:<true>`

### `/group reports`

Privately show counts, dates and available post links for up to 20 reported messages. Reporter identities stay hidden. Requires a Discord administrator and a WhatsApp account that administers this group.

Usage: `/group reports`

### `/group reporting`

Allow or disable member reports for the entire group. Requires the same admin rights as `/group reports`.

Usage: `/group reporting enabled:<true|false> confirm:<true>`

## Newsletters

Newsletter commands accept a `jid` when shown. If it is omitted, the current Discord target must already be linked to a newsletter. Edit and delete newsletter posts in WhatsApp on your phone.

Links can appear as preview cards. If a preview is unavailable, the text still goes through. Reply to a post in the same newsletter to quote it. Image and video links sent by `/newsletter links` stay plain.

Reactions need the post ID from WhatsApp. If it hasn’t arrived yet, wait a moment and try again. If WhatsApp rejects the post or reaction, WA2DC lets you know in Discord.

### `/newsletter create`

Create a WhatsApp newsletter and link it to a new Discord channel.

Usage: `/newsletter create name:<title> description:[text]`

### `/newsletter edit`

Update a newsletter's name, description, or both.

Usage: `/newsletter edit jid:[...@newsletter] name:[new title] description:[new text]`

### `/newsletter picture`

Set or remove the newsletter picture. `url` is required when `mode` is `set`.

Usage: `/newsletter picture mode:<set|remove> url:[image URL] jid:[...@newsletter]`

### `/newsletter admin count`

Fetch the newsletter administrator count.

Usage: `/newsletter admin count jid:[...@newsletter]`

### `/newsletter subscribers`

Fetch the current newsletter subscriber count. If WhatsApp returns binary channel data, WA2DC reads the total from the channel metadata.

Usage: `/newsletter subscribers jid:[...@newsletter]`

### `/newsletter follow`

Follow a newsletter. An invite code or link can be used instead of a JID.

Usage: `/newsletter follow jid:[...@newsletter] invite:[invite code or link]`

### `/newsletter unfollow`

Unfollow a newsletter.

Usage: `/newsletter unfollow jid:[...@newsletter]`

### `/newsletter mute`

Mute a newsletter.

Usage: `/newsletter mute jid:[...@newsletter]`

### `/newsletter unmute`

Unmute a newsletter.

Usage: `/newsletter unmute jid:[...@newsletter]`

### `/newsletter name`

Update only the newsletter name.

Usage: `/newsletter name name:<new title> jid:[...@newsletter]`

### `/newsletter description`

Update only the newsletter description.

Usage: `/newsletter description description:<new text> jid:[...@newsletter]`

### `/newsletter messages`

Fetch recent newsletter messages. `count` accepts 1–50 and defaults to 10; `before` and `after` are Unix timestamps in seconds.

Usage: `/newsletter messages jid:[...@newsletter] count:[1-50] before:[Unix seconds] after:[Unix seconds]`

### `/newsletter debug`

Inspect WA2DC's mapping, `server_id`, acknowledgement, pending-correlation, and recent operation data for a newsletter-backed Discord message.

Usage: `/newsletter debug messageid:<Discord message ID> jid:[...@newsletter]`

### `/newsletter subscribe`

Request newsletter live-update subscription metadata.

Usage: `/newsletter subscribe jid:[...@newsletter]`

### `/newsletter metadata`

Fetch newsletter metadata, including the viewer role when WhatsApp exposes it.

Usage: `/newsletter metadata jid:[...@newsletter]`

### `/newsletter invite`

Show the invite link or code exposed by newsletter metadata.

Usage: `/newsletter invite jid:[...@newsletter]`

### `/newsletter admin transfer`

Transfer newsletter ownership to another WhatsApp user. Verify the destination carefully before running this command.

Usage: `/newsletter admin transfer user:<WhatsApp JID or number> jid:[...@newsletter]`

### `/newsletter admin demote`

Demote a newsletter administrator.

Usage: `/newsletter admin demote user:<WhatsApp JID or number> jid:[...@newsletter]`

### `/newsletter delete`

Permanently delete a newsletter and remove its local bridge mapping. This action is irreversible and requires explicit confirmation.

Usage: `/newsletter delete confirm:<true> jid:[...@newsletter]`

### `/newsletter links`

Send newsletter image/video attachments as plain links instead of uploading them. Disabled by default, so images and videos upload as media. Other attachment types are skipped with an explanation.

Usage: `/newsletter links enabled:<true|false>`

## Whitelist

An empty whitelist allows every linked chat. Once entries are added, only listed chats bridge.

### `/whitelist add`

Add the WhatsApp chat linked to a Discord channel or thread to the whitelist.

Usage: `/whitelist add channel:<#linked target>`

### `/whitelist remove`

Remove the WhatsApp chat linked to a Discord channel or thread from the whitelist.

Usage: `/whitelist remove channel:<#linked target>`

### `/whitelist list`

List the chats currently in the whitelist.

Usage: `/whitelist list`

## Formatting, privacy, and mentions

Mention translation only uses real platform metadata: select a WhatsApp contact from the mention picker or a Discord user from autocomplete. Plain typed `@name` text is left unchanged. In WhatsApp groups, a real `@all` mention becomes Discord `@everyone`; real Discord `@everyone` or `@here` becomes WhatsApp `@all`. Plain typed versions are never promoted to group-wide mentions.

### `/appearance prefix text`

Set a static prefix for Discord-to-WhatsApp messages. Omit `prefix` to return to sender usernames.

Usage: `/appearance prefix text prefix:[text]`

### `/appearance prefix discord`

Toggle Discord sender prefixes on messages sent to WhatsApp.

Usage: `/appearance prefix discord enabled:<true|false>`

### `/appearance prefix whatsapp`

Toggle WhatsApp sender-name prefixes on messages mirrored to Discord.

Usage: `/appearance prefix whatsapp enabled:<true|false>`

### `/appearance platform`

Toggle the Android/iOS/Desktop/Web sender-platform suffix on WhatsApp messages mirrored to Discord.

Usage: `/appearance platform enabled:<true|false>`

### `/appearance phone masking`

Hide WhatsApp phone numbers on Discord, using stable pseudonyms when a real contact name is unavailable.

Usage: `/appearance phone masking enabled:<true|false>`

### `/contacts avatar set`

Use a custom image for a WhatsApp contact's future Discord messages, including in groups and forum threads. Accepts a contact name, number with country code, or PN/LID JID. The override survives restarts and does not change the contact's WhatsApp picture or previously sent messages.

Provide a direct HTTPS image URL that stays accessible. Temporary Discord attachment links can expire; WA2DC stores the URL and does not host or copy the image.

Usage: `/contacts avatar set contact:<name, number, or JID> url:<HTTPS image URL>`

### `/contacts avatar reset`

Remove a contact's custom Discord avatar and use their WhatsApp profile picture again for future messages, or the default avatar when no picture is available.

Usage: `/contacts avatar reset contact:<name, number, or JID>`

### `/contacts mention link`

Link a WhatsApp contact to a Discord user so real WhatsApp mentions can ping that user. WA2DC also translates real Discord mentions back to WhatsApp when possible. PN and LID identifiers are both supported.

Usage: `/contacts mention link contact:<name, number, or JID> user:<@user>`

### `/contacts mention unlink`

Remove a WhatsApp-to-Discord mention link.

Usage: `/contacts mention unlink contact:<name, number, or JID>`

### `/contacts mention list`

List configured WhatsApp-to-Discord mention links.

Usage: `/contacts mention list`

### `/contacts jid`

Show known PN (`@s.whatsapp.net`) and LID (`@lid`) variants for a contact and whether they are linked for mentions. Use this command instead of inspecting the SQLite database manually.

Usage: `/contacts jid contact:<name, number, or JID>`

## Media and downloads

Defaults: WhatsApp-to-Discord media batches contain up to 10 attachments; WhatsApp audio remains in its original format; local downloads and the download server are disabled; pruning and link expiry are disabled; the server binds to `127.0.0.1:8080` and generates `localhost` URLs when enabled.

### `/media mp3`

Toggle MP3 conversion for WhatsApp audio uploaded to Discord. Conversion requires `ffmpeg`; WA2DC falls back to the original file when conversion is unavailable or fails.

Usage: `/media mp3 enabled:<true|false>`

### `/media upload`

Toggle whether Discord attachments are uploaded to WhatsApp instead of sent as links.

Usage: `/media upload enabled:<true|false>`

### `/media embeds`

Toggle mirroring supported Discord embed text and media to WhatsApp. Disabled by default.

Usage: `/media embeds enabled:<true|false>`

### `/downloads enable`

Toggle downloading WhatsApp attachments locally when they exceed Discord's configured upload limit.

Usage: `/downloads enable enabled:<true|false>`

### `/downloads message show`

Show the current local-download notification template.

Usage: `/downloads message show`

### `/downloads message set`

Set the local-download notification template. Supported placeholders are `{abs}`, `{resolvedDownloadDir}`, `{downloadDir}`, `{fileName}`, and `{url}`.

Usage: `/downloads message set message:<template text>`

### `/downloads directory show`

Show the configured download directory.

Usage: `/downloads directory show`

### `/downloads directory set`

Set the download directory. Ensure the WA2DC runtime account can create and protect files there.

Usage: `/downloads directory set path:<directory>`

### `/downloads limit`

Set the maximum download-directory size in gigabytes. `0` disables size-based pruning.

Usage: `/downloads limit size:<gigabytes>`

### `/media file limit`

Override the Discord upload-size threshold, in bytes, used to decide when local download handling is needed.

Usage: `/media file limit bytes:<positive integer>`

### `/media burst`

Set the number of WhatsApp attachments uploaded to Discord per batch. Valid values are 1–10; lower values can help slow or unreliable hosts.

Usage: `/media burst count:<1-10>`

### `/downloads server enable`

Start or stop the built-in server for locally downloaded attachments. Exposing it beyond localhost requires deliberate bind, host, firewall, and TLS configuration.

Usage: `/downloads server enable enabled:<true|false>`

### `/downloads server port`

Set the local download server port. Valid values are 1–65535.

Usage: `/downloads server port port:<1-65535>`

### `/downloads server host`

Set the hostname or IP inserted into generated download URLs. This does not control the listening interface.

Usage: `/downloads server host host:<hostname or IP>`

### `/downloads server bind`

Set the interface on which the local download server listens. `127.0.0.1` is local-only; `0.0.0.0` listens on all IPv4 interfaces.

Usage: `/downloads server bind host:<bind address>`

### `/downloads expiry`

Set signed download-link lifetime in seconds. `0` means links do not expire.

Usage: `/downloads expiry seconds:<zero or positive integer>`

### `/downloads retention`

Delete downloaded files older than the configured number of days. `0` disables age-based pruning.

Usage: `/downloads retention days:<zero or positive number>`

### `/downloads reserve`

Prune old downloads to keep at least the configured free disk space in gigabytes. `0` disables free-space pruning.

Usage: `/downloads reserve gb:<zero or positive number>`

### `/downloads https`

Toggle HTTPS for the local download server. Configure a key and certificate before enabling it.

Usage: `/downloads https enabled:<true|false>`

### `/downloads certificates`

Set the TLS private-key and certificate paths used by the local download server.

Usage: `/downloads certificates key_path:<key file> cert_path:<certificate file>`

## Messaging behavior

### `/bridge deletes`

Toggle mirrored message deletions between Discord and WhatsApp.

Usage: `/bridge deletes enabled:<true|false>`

### `/receipts enable`

Enable or disable bridge read-receipt notifications.

Usage: `/receipts enable enabled:<true|false>`

### `/receipts direct`

Deliver enabled read receipts by direct message.

Usage: `/receipts direct`

### `/receipts public`

Deliver enabled read receipts as short channel replies. This is the default mode.

Usage: `/receipts public`

### `/receipts reactions`

Deliver enabled read receipts as ☑️ reactions.

Usage: `/receipts reactions`

### `/bridge publishing`

Toggle automatic cross-posting for messages sent into Discord announcement channels.

Usage: `/bridge publishing enabled:<true|false>`

### `/bridge change notifications`

Toggle profile/status change alerts and WhatsApp Status mirroring into the linked `status@broadcast` target.

When mirroring is enabled and the chat allows sending to WhatsApp, you can add or remove a Discord reaction on a mirrored Status. If WA2DC can no longer verify who posted it, react in WhatsApp instead.

Usage: `/bridge change notifications enabled:<true|false>`

### `/bridge direction`

Set the bridge direction. `discord` sends only WhatsApp → Discord, `whatsapp` sends only Discord → WhatsApp, and `disabled` restores bidirectional bridging.

Usage: `/bridge direction direction:<discord|whatsapp|disabled>`

### `/bridge redirect bots`

Toggle forwarding messages from other Discord bots to WhatsApp. Enabled by default.

Usage: `/bridge redirect bots enabled:<true|false>`

### `/bridge redirect webhooks`

Toggle forwarding Discord webhook messages to WhatsApp. Disabled by default.

Usage: `/bridge redirect webhooks enabled:<true|false>`

### `/bridge redirect announcements`

Toggle forwarding Discord announcement/crosspost webhook messages to WhatsApp. Disabled by default.

Usage: `/bridge redirect announcements enabled:<true|false>`

Discord typing indicators are automatic when Discord-to-WhatsApp bridging is enabled. WhatsApp shows that the bridge account is typing, not which Discord user is typing.

## Maintenance

### `/bot permissions`

Administrators can check the bot’s server permissions and channel overrides in the control channel. The report lists missing permissions, links to the server invite when needed, and shows up to four affected channels at a time. Fix those and run the command again.

Usage: `/bot permissions`

### `/bot ping`

Show the current Discord bot latency.

Usage: `/bot ping`

### `/bot help`

Show the WA2DC documentation link or find a command by part of its current or former name. For example, `/bot help query:threadtargets` finds `/chat threads targets`.

Usage: `/bot help query:[name]`

### `/bot resync`

Refresh WhatsApp contacts and participating groups. Set `rename` to update linked Discord target names. The group refresh avoids downloading every participant roster.

Usage: `/bot resync rename:[true|false]`

### `/bot autosave`

Set how often WA2DC persists app state, in seconds. The default is 300 seconds.

Usage: `/bot autosave seconds:<positive integer>`

### `/bot storage`

Set how many recent message mappings remain available for edits, deletions, quotes, pins, and reactions. The default is 500.

Usage: `/bot storage size:<positive integer>`

### `/bot restart`

Persist state and request a safe restart. This command works only in the control channel and requires the watchdog runner; Docker relies on its container restart policy instead.

Usage: `/bot restart`

## Updates

The control channel contains persistent update, skip, and rollback controls. Source and Docker deployments receive notifications but update through their normal deployment workflow.

### `/update channel`

Switch between stable releases and prereleases.

Usage: `/update channel channel:<stable|unstable>`

### `/update apply`

Install the available signed update on a supported packaged binary. New releases include media and calling libraries inside the executable. Unsupported source and Docker installs receive manual-update guidance.

Usage: `/update apply`

### `/update check`

Check the active release channel immediately and refresh the persistent update card.

Usage: `/update check`

### `/update skip`

Dismiss the current update notification without installing it.

Usage: `/update skip`

### `/update rollback`

Restore the previous packaged executable and any matching legacy runtime when a backup is available. Docker and source deployments must roll back using their normal deployment tools.

Usage: `/update rollback`

## WhatsApp calls

### `/calls start`

Call the WhatsApp contact linked to this channel or forum thread. Join the private voice room to start dialing.

Usage: `/calls start`

### `/calls hangup`

End the call you control from its linked chat.

Usage: `/calls hangup`

### `/calls enable`

Allow or disable live voice calls. Call settings require a server administrator in the control channel.

Usage: `/calls enable enabled:<true|false>`

### `/calls access`

Choose who can start, answer or decline calls. Everyone who can read the conversation can join a connected call and speak.

Usage: `/calls access mode:<operators|everyone>`

### `/calls operator`

Add or remove one member or role, or list the configured operators.

Usage: `/calls operator action:<add|remove|list> user:[user] role:[role]`

### `/calls status`

Check settings, connection state and required server permissions from the control channel. If the voice engine cannot load, check the runtime warning and follow [runtime recovery](faq.md#how-do-i-refresh-the-packaged-runtime).

Usage: `/calls status`

### `/voicemail enable`

Turn the automatic receptionist on or off. It can answer even when Discord voice calling is disabled.

Usage: `/voicemail enable enabled:<true|false>`

### `/voicemail settings`

Choose how long to ring (5–45 seconds), how much audio to keep (10–180 seconds), the missed-call reply, and the minimum time between replies to one caller (1–1440 minutes).

Both `text` and `voice` also enable a fixed Greek and English text requesting a voice note if voicemail fails. It shares the caller cooldown. Use `off` to disable both kinds of follow-up.

Usage: `/voicemail settings ring_seconds:[seconds] record_seconds:[seconds] reply:[off|text|voice] cooldown_minutes:[minutes]`

### `/voicemail text`

Set the WhatsApp text sent after a missed or declined call, up to 1,500 characters. Reset restores the Greek and English message. Changing the text leaves the recordings alone.

Usage: `/voicemail text text:[message] reset:[true]`

### `/voicemail preview`

Post the current text and both audio files in the control channel for review. No call or WhatsApp message is sent.

Usage: `/voicemail preview`

### `/voicemail greeting`

Upload a live greeting (mono 16 kHz 16-bit PCM WAV) or missed-call voice note (mono Ogg Opus), up to 90 seconds and 3 MiB. Use reset to restore the original.

Usage: `/voicemail greeting kind:<live|reply> file:[attachment] reset:[true]`

## Former command names

| Former command | Current command |
| --- | --- |
| `/addtowhitelist` | `/whitelist add` |
| `/autosaveinterval` | `/bot autosave` |
| `/call` | `/calls start` |
| `/callaccess` | `/calls access` |
| `/calloperator` | `/calls operator` |
| `/calls` | `/calls enable` |
| `/callstatus` | `/calls status` |
| `/changenotifications` | `/bridge change notifications` |
| `/chatinfo` | `/chat info` |
| `/checkupdate` | `/update check` |
| `/dcprefix` | `/appearance prefix discord` |
| `/defaultchat` | `/chat default` |
| `/deletes` | `/bridge deletes` |
| `/dmreadreceipts` | `/receipts direct` |
| `/getdownloaddir` | `/downloads directory show` |
| `/getdownloadmessage` | `/downloads message show` |
| `/hangup` | `/calls hangup` |
| `/help` | `/bot help` |
| `/hidephonenumbers` | `/appearance phone masking` |
| `/httpsdownloadserver` | `/downloads https` |
| `/jidinfo` | `/contacts jid` |
| `/lastmessagestorage` | `/bot storage` |
| `/link` | `/chat link` |
| `/linkmention` | `/contacts mention link` |
| `/list` | `/contacts list` |
| `/listwhitelist` | `/whitelist list` |
| `/localdownloads` | `/downloads enable` |
| `/localdownloadserver` | `/downloads server enable` |
| `/mentionlinks` | `/contacts mention list` |
| `/missedtext` | `/voicemail text` |
| `/move` | `/chat move` |
| `/newsletteradmincount` | `/newsletter admin count` |
| `/newsletterchangeowner` | `/newsletter admin transfer` |
| `/newslettercreate` | `/newsletter create` |
| `/newsletterdelete` | `/newsletter delete` |
| `/newsletterdemote` | `/newsletter admin demote` |
| `/newsletterfollow` | `/newsletter follow` |
| `/newsletterinviteinfo` | `/newsletter invite` |
| `/newslettermessagedebug` | `/newsletter debug` |
| `/newslettermessages` | `/newsletter messages` |
| `/newslettermetadata` | `/newsletter metadata` |
| `/newslettermute` | `/newsletter mute` |
| `/newsletterpicture` | `/newsletter picture` |
| `/newslettersubscribers` | `/newsletter subscribers` |
| `/newslettersubscribeupdates` | `/newsletter subscribe` |
| `/newsletterunfollow` | `/newsletter unfollow` |
| `/newsletterunmute` | `/newsletter unmute` |
| `/newsletterupdate` | `/newsletter edit` |
| `/newsletterupdatedescription` | `/newsletter description` |
| `/newsletterupdatename` | `/newsletter name` |
| `/newsletterurlfallback` | `/newsletter links` |
| `/oneway` | `/bridge direction` |
| `/pairwithcode` | `/bot pair` |
| `/permissions` | `/bot permissions` |
| `/ping` | `/bot ping` |
| `/poll` | `/poll create` |
| `/publicreadreceipts` | `/receipts public` |
| `/publishing` | `/bridge publishing` |
| `/reactionreadreceipts` | `/receipts reactions` |
| `/readreceipts` | `/receipts enable` |
| `/redirectannouncements` | `/bridge redirect announcements` |
| `/redirectbots` | `/bridge redirect bots` |
| `/redirectwebhooks` | `/bridge redirect webhooks` |
| `/removefromwhitelist` | `/whitelist remove` |
| `/resetavatar` | `/contacts avatar reset` |
| `/restart` | `/bot restart` |
| `/resync` | `/bot resync` |
| `/rollback` | `/update rollback` |
| `/setavatar` | `/contacts avatar set` |
| `/setdcprefix` | `/appearance prefix text` |
| `/setdownloaddir` | `/downloads directory set` |
| `/setdownloadlimit` | `/downloads limit` |
| `/setdownloadlinkttl` | `/downloads expiry` |
| `/setdownloadmaxage` | `/downloads retention` |
| `/setdownloadmessage` | `/downloads message set` |
| `/setdownloadminfree` | `/downloads reserve` |
| `/setfilesizelimit` | `/media file limit` |
| `/sethttpscert` | `/downloads certificates` |
| `/setlocaldownloadserverbindhost` | `/downloads server bind` |
| `/setlocaldownloadserverhost` | `/downloads server host` |
| `/setlocaldownloadserverport` | `/downloads server port` |
| `/setpinduration` | `/message pin duration` |
| `/setwamediaburstsize` | `/media burst` |
| `/skipupdate` | `/update skip` |
| `/start` | `/chat start` |
| `/threadnotifications` | `/chat threads notifications` |
| `/threadtargets` | `/chat threads targets` |
| `/unlinkmention` | `/contacts mention unlink` |
| `/update` | `/update apply` |
| `/updatechannel` | `/update channel` |
| `/voicemail` | `/voicemail enable` |
| `/voicemailgreeting` | `/voicemail greeting` |
| `/voicemailpreview` | `/voicemail preview` |
| `/voicemailsettings` | `/voicemail settings` |
| `/waaudiomp3` | `/media mp3` |
| `/waembeds` | `/media embeds` |
| `/waplatformsuffix` | `/appearance platform` |
| `/waprefix` | `/appearance prefix whatsapp` |
| `/waupload` | `/media upload` |
