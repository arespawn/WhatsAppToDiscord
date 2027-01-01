# WhatsApp To Discord

<p align="center">
  <img src="docs/_media/logo.png" alt="WA2DC logo" width="180" />
</p>

[![Latest release](https://img.shields.io/github/v/release/arespawn/WhatsAppToDiscord?display_name=tag&sort=semver&logo=github)](https://github.com/arespawn/WhatsAppToDiscord/releases/latest) [![Total downloads](https://img.shields.io/github/downloads/arespawn/WhatsAppToDiscord/total?logo=github)](https://github.com/arespawn/WhatsAppToDiscord/releases) [![License](https://img.shields.io/github/license/arespawn/WhatsAppToDiscord)](LICENSE.txt) [![CI](https://img.shields.io/github/actions/workflow/status/arespawn/WhatsAppToDiscord/ci.yml?label=CI&logo=github)](https://github.com/arespawn/WhatsAppToDiscord/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/actions/workflow/status/arespawn/WhatsAppToDiscord/release.yml?label=release&logo=github)](https://github.com/arespawn/WhatsAppToDiscord/actions/workflows/release.yml) [![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen?logo=github)](https://github.com/arespawn/WhatsAppToDiscord/pulls)

WhatsAppToDiscord (WA2DC) is a self-hosted bridge that mirrors WhatsApp chats into Discord through [Baileys](https://github.com/WhiskeySockets/Baileys) and [discord.js](https://github.com/discordjs/discord.js).

Originally created by [Fatih Kilic](https://github.com/FKLC), the project is now maintained by [arespawn](https://github.com/arespawn) with the blessing of the previous author.

Start with the documentation at [arespawn.com](https://arespawn.com/):

- [Setup](https://arespawn.com/#/setup)
- [Configuration](https://arespawn.com/#/configuration)
- [Slash commands](https://arespawn.com/#/commands)
- [Troubleshooting](https://arespawn.com/#/faq)

## Highlights

- Bidirectional message, media, reaction, edit, delete, poll, and pin bridging
- Whitelist and one-way routing controls
- Discord channels or forum threads for WhatsApp conversations
- PN/LID-aware WhatsApp identity handling
- Newsletter and broadcast support
- Packaged binaries, Docker images, and Node.js source installs

## Installation choices

- **Packaged binary:** download a signed release asset from [GitHub Releases](https://github.com/arespawn/WhatsAppToDiscord/releases/latest).
- **Docker:** copy `.env.example` to `.env`, set `WA2DC_TOKEN`, then run `docker compose up -d`.
- **Source:** install Node.js 26.15.1 or later in the 26.x line, run `npm ci`, then `npm start`. The [installer scripts](docs/install-scripts.md) can automate this path.

## Data and security

WA2DC runs on your host, but bridging necessarily sends messages and media through WhatsApp and Discord. App data stays in `storage/wa2dc.sqlite`. WhatsApp credentials and session keys move automatically to `storage/baileys.sqlite`. **This file is unencrypted, even when `WA2DC_DB_PASSPHRASE` is set.** Keep the original passphrase for an encrypted `storage/wa2dc.sqlite`. Restrict access to the whole directory and use encrypted disks and backups. See the [upgrade instructions](docs/setup.md#upgrading-to-the-baileys-sqlite-store).

Keep the Discord control channel private, restrict bridged channels with Discord permissions, protect `.env` and `storage/`, and never share tokens, QR codes, session data, logs, or database copies. See [Privacy and Data Handling](docs/privacypolicy.txt) and [Security Policy](SECURITY.md).

## Development

```bash
npm ci
npm run check
npm test
WA2DC_SMOKE_TEST=1 node src/index.js
```

Contributor guidance starts in [CONTRIBUTING.md](CONTRIBUTING.md), [AGENTS.md](AGENTS.md), and [docs/dev/](docs/dev/README.md).

## Disclaimer

> [!CAUTION]
> WA2DC is not affiliated with or endorsed by WhatsApp or Discord. WhatsApp and related names, marks, emblems, and images are trademarks of their respective owners. WA2DC uses unofficial WhatsApp Web integration and may be affected by upstream protocol changes or account restrictions. Use it responsibly; do not use it for spam, stalkerware, bulk messaging, or activity that violates platform terms.
