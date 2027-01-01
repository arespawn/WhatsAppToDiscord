# Setup

WA2DC needs a Discord application, a private Discord server area, and one supported runtime. The written instructions below follow the current interfaces. The preserved screenshots at the end show the 2022 interface and are illustrative only.

## 1. Create the Discord application

1. Open the [Discord Developer Portal](https://discord.com/developers/applications/) and select **New Application**.
2. Give the application a name and create it. New Discord applications already include a bot user; the old **Add Bot** step is no longer required.
3. Open the application's **Bot** page.
4. Under **Token**, select **Reset Token** if necessary, then copy the token. Store it like a password and never paste it into an issue, screenshot, or chat.
5. Under **Privileged Gateway Intents**, enable **Message Content Intent**. WA2DC needs message content, embeds, attachments, and polls to bridge Discord messages.

Discord's [application quick start](https://docs.discord.com/developers/quick-start/getting-started) and [Gateway intent reference](https://docs.discord.com/developers/events/gateway) describe the current portal flow.

## 2. Choose how to run WA2DC

Create a dedicated WA2DC directory so the database, logs, and runtime files stay together.

### Packaged binary

1. Download the executable for your operating system and CPU from [GitHub Releases](https://github.com/arespawn/WhatsAppToDiscord/releases/latest).
2. Move it into the dedicated directory.
3. On Linux or macOS, make it executable and run it from a terminal:

   ```bash
   chmod +x ./WA2DC-Linux
   ./WA2DC-Linux
   ```

   Substitute the downloaded filename as needed.
4. Start the executable. It unpacks and checks its own media and calling libraries in a private [cache](configuration.md#media-tooling). This works offline. You need internet access to connect to Discord and WhatsApp.
5. Keep `storage/` and your configuration when upgrading. The `.runtime.tar.gz` asset is for older automatic updaters only. If you see a startup warning, see [runtime recovery](faq.md#how-do-i-refresh-the-packaged-runtime).

Windows SmartScreen or antivirus tools may warn about an unfamiliar unsigned publisher. Verify that the file came from the project's release page and compare the published checksum before running it. See [Troubleshooting & FAQ](faq.md#why-is-the-binary-flagged-as-unknown-or-suspicious).

### Docker Compose

1. Clone or download the repository.
2. Copy `.env.example` to `.env` and set the Discord token:

   ```dotenv
   WA2DC_TOKEN=your-discord-bot-token
   ```

3. Start the service:

   ```bash
   docker compose up -d
   ```

The compose file mounts `./storage` for persistence and restarts the container unless it is stopped. Update Docker deployments with:

```bash
docker compose pull wa2dc
docker compose up -d wa2dc
```

### Node.js source

Node.js 26.15.1 or later in the 26.x line is required.

```bash
git clone https://github.com/arespawn/WhatsAppToDiscord.git
cd WhatsAppToDiscord
npm ci
npm start
```

`npm start` uses the watchdog runner. Running `node src/index.js` directly skips watchdog restarts and packaged rollback handling. The [installer scripts](install-scripts.md) can automate the source installation on supported platforms.

### Runtime security updates

Keep the runtime used by your installation on a current security release:

- **Node.js source:** update the Node.js executable used by the service and restart WA2DC.
- **Packaged binary:** install a release containing a patched embedded runtime. Updating the host's `node` does not update an existing executable.
- **Docker Compose:** pull or rebuild an image containing a patched runtime and recreate the container using the update commands above.

If patched packaged artifacts are unavailable, use the source procedure below with a patched Node.js release. See the [runtime security notes](dev/security-and-privacy.md#runtime-and-certificate-security) for incident references and certificate-validation requirements.

WA2DC also temporarily distrusts the known compromised eMudhra certificate paths at startup. This applies to newly built releases; existing binaries need to be updated. Some sites relying exclusively on the removed roots may stop working for previews or downloads. Keep the runtime patched even when this protection is present.

#### Move a packaged installation to source

To move an existing packaged installation to source while preserving its session:

1. Prepare the same stable release tag in a separate source directory and run `npm ci` with the patched Node.js runtime. Keep the release's lockfile.
2. From an empty temporary working directory, run `WA2DC_SMOKE_TEST=1 /path/to/node /path/to/source/src/runner.js`. Smoke mode skips both external transports; never start a second normal process against the live session.
3. Stop the existing service normally and back up the complete original `storage/` directory. Preserve its configuration and any database passphrase securely.
4. Keep the service's original working directory, runtime account, environment, and restrictive permissions. Change its startup command to `/path/to/node /path/to/source/src/runner.js`, using absolute paths. Source mode reads `.env` and persistent state from the working directory.
5. Start the service and check that both transports reconnect without fresh pairing, that stored mappings remain present, and that the process stays healthy. Keep the previous executable and any legacy `runtime/` together for recovery.

Source installations use source updates; packaged `/update apply` and `/update rollback` are no longer available. Return to packaged deployment only with an executable containing a patched embedded runtime.

## 3. Start WA2DC and invite the bot

1. Provide the Discord token through `WA2DC_TOKEN` in `.env`, or paste it into the first-run terminal prompt.
2. WA2DC logs a generated Discord authorization URL containing the required `bot` and `applications.commands` scopes and permissions.
3. Open that URL, choose the target Discord server, and authorize the bot. You need permission to manage that server.
4. WA2DC creates a `whatsapp` category and `#control-room` channel.
5. Restrict access to the control channel and any bridged channels with Discord channel and role permissions. WA2DC deliberately relies on Discord permissions rather than maintaining a separate command-authorization system.

The invite requests access for all bridge features, including optional calls. It includes Manage Roles for private voice rooms, Move Members for automatic moves, and group mentions for real WhatsApp group mentions and configured role notifications. It does not request Administrator. Calling and voicemail stay off until you enable them.

On startup WA2DC checks the bot role and access to the control channel, linked text channels, and forum hosts. For existing installs, check the control channel or `logs.txt` for missing permissions. An admin can grant them to the bot role or open the suggested invite for the same server. Review channel and category overrides separately. Run `/bot permissions` in the control channel to verify access.

If slash commands do not appear, use the newly generated authorization URL to re-invite the bot with both required scopes.

## 4. Pair WhatsApp

WA2DC posts a WhatsApp QR code in `#control-room`. On your phone, open WhatsApp's linked-device screen and scan it. WhatsApp's [linked-device help](https://faq.whatsapp.com/539218963354346/) explains the phone-side steps.

If QR pairing is unavailable, run `/bot pair phone:<E.164 phone number>` while a fresh pairing prompt is active. Pairing codes may trigger a browser-profile restart and are less reliable than QR scanning; see [WhatsApp pairing and sessions](faq.md#whatsapp-pairing-and-sessions).

After pairing, use `/chat start`, `/chat link`, or `/chat default` to create and manage bridged targets.

## 5. Protect and back up the install

- Stop WA2DC before copying the complete `storage/` directory for backup.
- If `WA2DC_DB_PASSPHRASE` was set when the database was created, preserve that exact passphrase separately; the encrypted data cannot be recovered without it.
- Treat `.env`, `storage/wa2dc.sqlite`, `storage/baileys.sqlite`, `logs.txt`, `terminal.log`, downloads, and packaged `.oldVersion` files as sensitive.
- Keep the host patched and restrict remote access. WA2DC has access to both the configured Discord server and the paired WhatsApp account.

Continue with [Configuration](configuration.md) and the [Slash Command Reference](commands.md).

## Historical interface examples (2022)

> [!WARNING]
> These screenshots are preserved for historical context. Discord, GitHub Releases, and WA2DC have changed since 2022. Follow the written instructions above when a screenshot disagrees. Any credential-like text has been redacted, and the QR code is expired.

<details>
  <summary>1. Old GitHub release assets</summary>
  <p>The filenames and release version shown are historical; choose a current asset matching your platform.</p>
  <img src="_media/1.jpg" alt="Historical 2022 GitHub release assets" />
</details>

<details>
  <summary>2. Dedicated WA2DC folder</summary>
  <img src="_media/2.jpg" alt="Historical example of a dedicated WA2DC folder" />
</details>

<details>
  <summary>3. Discord Developer Portal applications page</summary>
  <img src="_media/3.jpg" alt="Historical 2022 Discord Developer Portal applications page" />
</details>

<details>
  <summary>4. New Application button</summary>
  <img src="_media/4.jpg" alt="Historical 2022 New Application button" />
</details>

<details>
  <summary>5. Application name dialog</summary>
  <img src="_media/5.jpg" alt="Historical 2022 Discord application name dialog" />
</details>

<details>
  <summary>6. Obsolete Add Bot screen</summary>
  <p>Current Discord applications already include a bot user. Do not look for this old Add Bot control.</p>
  <img src="_media/6.jpg" alt="Obsolete 2022 Discord Add Bot screen" />
</details>

<details>
  <summary>7. Obsolete Add Bot confirmation</summary>
  <p>This confirmation is also obsolete for newly created applications.</p>
  <img src="_media/6.1.jpg" alt="Obsolete 2022 Discord Add Bot confirmation" />
</details>

<details>
  <summary>8. Historical Bot token page (credential redacted)</summary>
  <img src="_media/7.jpg" alt="Historical Discord Bot page with the credential redacted" />
</details>

<details>
  <summary>9. Message Content Intent</summary>
  <p>The layout may have changed, but Message Content Intent is still required.</p>
  <img src="_media/7.1.jpg" alt="Historical Discord Message Content Intent toggle" />
</details>

<details>
  <summary>10. Historical WA2DC console</summary>
  <img src="_media/8.jpg" alt="Historical WA2DC console window" />
</details>

<details>
  <summary>11. Historical token prompt</summary>
  <img src="_media/9.jpg" alt="Historical WA2DC Discord token prompt" />
</details>

<details>
  <summary>12. Historical generated authorization URL</summary>
  <img src="_media/10.jpg" alt="Historical WA2DC generated Discord authorization URL" />
</details>

<details>
  <summary>13. Historical Discord authorization screen</summary>
  <img src="_media/10.1.jpg" alt="Historical Discord server authorization screen" />
</details>

<details>
  <summary>14. Historical control channel and QR code</summary>
  <img src="_media/11.jpg" alt="Historical Discord control channel with an expired WhatsApp QR code" />
</details>

## Optional calling beta

Voice calling starts disabled. Follow [voice call setup](configuration.md#voice-calls) to verify bot permissions and set the operator list. For packaged installs, check that `/calls status` shows **Call engine loaded** once WhatsApp connects and calling is enabled.

## Upgrading to the Baileys SQLite store

WA2DC uses one live database, `storage/baileys.sqlite`. **WhatsApp session keys remain unencrypted.** Optional `WA2DC_DB_PASSPHRASE` protection covers application payloads only. Restrict access to the entire directory and use encrypted disks and backups.

1. Stop all instances, including the watchdog. Back up the entire stopped `storage/` directory and mount it as a directory in Docker. Allow about four times the current database size in free space plus at least 4 MiB. Start one instance of the new version. Fully restart the executable if the previous watchdog prompts you.
2. Keep the original passphrase for an encrypted installation. To remove application encryption **during this upgrade only**, also set `WA2DC_REMOVE_DB_PASSPHRASE=1` before first start. This exposes Discord and webhook tokens, contacts, private greetings and messages to anyone who can read the file. Without this explicit choice encryption stays on.
3. The bridge checks the existing [Baileys account](https://baileys.wiki/authentication/sql-auth-store) or imports an older SQLite login offline. It verifies a private `storage/recovery-…/` snapshot and the staged database before switching. Keep the tiny `wa2dc.sqlite` marker. It prevents older versions from starting with empty settings.
4. After the upgrade, check the linked account and Discord channels. If you chose removal, stop WA2DC, unset both variables and verify that it starts without the passphrase. Keep the original passphrase separately while any encrypted backups exist. The recovery copy can contain subsequently deleted messages and stays until you remove it.

### Interrupted upgrades and recovery

Restart the same version with the same options and all files in place. If verification fails, stop and check permissions, disk space and the original passphrase. Never mix snapshots, remove markers or delete files to force pairing. Before the new login has ever connected, you can restore a matching complete stopped backup into an empty directory with its matching version. Preserve the failed directory separately for diagnosis.

Once connected, keep the current database and use compatible versions only. Never reconnect a stale session. If the current keys are lost, pair again. Recover only missing settings and channel links from an offline copy, checking for newer values first. Never restore old message caches. Protect the backup like a password.
