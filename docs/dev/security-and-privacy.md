# Security and Privacy

> Owner: WA2DC maintainers
> Last reviewed: 2026-08-29
> Scope: Secret handling, logging, network access, local file serving, updates, and authorization boundaries.

WA2DC processes Discord tokens, WhatsApp authentication material, contact identifiers, mirrored content, attachments, message mappings, logs, and operator configuration.

## Secrets and persisted data

- Never log or expose Discord tokens, QR/pairing codes, passphrases, raw credentials, Signal keys, auth blobs, or unredacted pairing nodes.
- Protect the shared SQLite database, journal files, migration staging files and recovery copies like credentials. Even with application encryption, session keys and lookup metadata remain readable. Passphrase removal requires an explicit migration choice and the original passphrase.
- Tests and issue reports must use synthetic data and isolated temporary SQLite storage.
- Preserve `0700` storage/download directory and `0600` database/download file enforcement where implemented.
- Treat logs, SQLite sidecars, crash reports, restart flags, `.env`, runtime sidecars, backups, and rollback files as sensitive even when code does not enforce their mode.
- Encryption at rest covers encoded SQLite payload values, not live memory, network traffic, metadata required to open the store, or unrelated runtime artifacts.

## Logging and failure reporting

- Bound error serialization, nested causes, Baileys payloads, data URLs, and memory diagnostics.
- Review success, retry, fallback, shutdown, and crash paths for identifier/content leakage.
- Crash reports should contain actionable bounded errors and logs, never entire runtime state.
- Debug logging may include JIDs and Discord IDs; public docs must warn operators before requesting logs.

## Network boundaries

- Link-preview fetching must continue to block loopback, private, link-local, and unsafe redirect targets and enforce size/time limits for pages and thumbnails.
- `parse5` reads preview metadata from the bounded response body. Keep Baileys’ optional preview fetcher disabled and preserve WA2DC's URL, DNS/IP, redirect, timeout, and size checks.
- Signed packaged updates from `v2.5.0-beta.1` onward must verify the release manifest signature before parsing it, then validate the exact tag, channel, platform mapping, safe filenames, sizes, SHA-256 hashes, and per-asset signatures. Releases older than `2.5.0` use only the fixed legacy filename/signature contract.
- Stage and verify the executable before installation. Only a signed manifest with `runtimeMode` set to `embedded` permits skipping the legacy archive download. Reject incomplete manifests, mismatches and invalid signatures. Restore matching backups on installation failure.
- The executable contains the cache inventory. Reject links, unlisted files, path traversal, wrong permissions and digest mismatches. Never resolve a missing packaged dependency from the working directory. Keep cache directories private to the service account.
- The local download server defaults to loopback. Binding publicly requires explicit operator configuration; path-safe signed URLs do not replace authentication, firewalling, TLS, expiry, or reverse-proxy controls.
- Do not introduce new outbound services, analytics, or telemetry without explicit documentation and operator control.

## Runtime and certificate security

Treat the Node.js runtime and its certificate trust store as part of each WA2DC distribution:

- Source installations use the Node.js executable that launches the watchdog and worker. Updating another Node.js installation on the host does not update the service's runtime.
- Packaged executables embed Node.js independently of the build host and operator's installed Node.js. Host certificate-store updates and `NODE_OPTIONS` overrides must not be assumed to change a packaged executable's effective trust.
- Containers include their own runtime and trust store. Operators must pull or rebuild a patched image and recreate the container.

Both entry points import `requireNode.js` before configuration. Require a stable Node 26.x runtime from 26.15.1 onward to address the [JSON.parse vulnerability](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability). Check the running executable after restart.

For the October 2026 eMudhra certificate compromise, Node.js 24.22.1 includes the upstream certificate-blocking fix. Use a current security release on a supported Node.js line. When patched packaged artifacts are unavailable, operators can retain their stable application tag and lockfile while using a patched source runtime. Follow the [source conversion procedure](../setup.md#move-a-packaged-installation-to-source).

Validate the actual distribution and launch environment with anonymous HTTPS requests to the incident's diagnostic hosts and normal HTTPS positive controls. Require certificate verification to fail for the affected chains across native HTTPS, built-in fetch, Undici, and the Discord REST agent; never disable TLS verification or attach credentials to a diagnostic request. A successful smoke boot alone does not prove certificate rejection or live transport reconnection. Keep operator logs, backups, and deployment evidence private.

References: [incident advisory](https://emudhra.we-have-a-problem.com/) and [Node.js 24.22.1 release](https://github.com/nodejs/node/releases/tag/v24.22.1).

### Temporary application distrust

`loadTlsTrust.js` follows the version check in both `runner.js` and `index.js`, including spawned packaged workers. Node.js 24.22.1, 26.12.1, and later supported releases use their native compromised-key blocklist, preserving existing trust configuration. Older runtimes are rejected before this point. The legacy fallback remains covered pending verification of all packaged targets. It uses Node's supported TLS API to replace the default CA list after removing the eight compromised intermediate public keys and all four affected trust-anchor keys. Matching SHA-256 fingerprints of DER SPKIs also removes alternate/cross-signed certificates with the same keys. Normal startup makes no blocklist network request.

The fallback retains unrelated bundled, system, and extra CAs returned by `tls.getCACertificates("default")`. A missing filtering API, malformed CA, empty resulting trust store, or failed verification of the installed CA list stops startup on older runtimes. OpenSSL's implicit CA mode is not fully enumerable through this API; on those older runtimes use bundled/system CA mode and `NODE_EXTRA_CA_CERTS` for additional roots. Explicit per-connection `ca` / `secureContext` options bypass the fallback default store and must not be introduced without applying the same policy. Worker threads performing TLS on older runtimes would also need this initialization. Patched source runtimes retain their native protection with OpenSSL and per-connection trust options.

`WA2DC_TLS_TRUST_CHECK=1 node src/runner.js` runs anonymous checks and exits before starting the watchdog or opening persistent state. For a packaged executable, set the same variable and run that executable. The check contacts the two advisory diagnostic hosts plus Discord and WhatsApp HTTPS positive controls through native HTTPS, built-in fetch, Undici, and the actual Discord REST agent. Only certificate-validation rejection counts as a negative-test success; DNS failures and timeouts fail the check. It sends no application credentials or message content and prints only runtime details, public hostnames, status/error codes, and pass/fail results. Keep these online checks separate from the network-free test suite.

This mitigation covers the known certificate paths and may reject legitimate sites that rely exclusively on the removed roots. It does not replace runtime security updates. Remove it only after verifying that every supported packaged runtime rejects the compromised keys itself.

## Authorization

WA2DC uses Discord's guild, channel, role and application command permissions. Keep the control channel private. Protect existing rules before replacing flat commands with grouped commands. New shared WhatsApp actions require Discord administrator permission or the configured action role. Report listings and report settings also require both Discord and WhatsApp group admin rights. Always return listings privately without reporter identities. Recheck access for each button and selection. Never log Discord request bodies or raw interactive parameters.

Use the same BigInt permission flags for first setup, reauthorization, startup checks, and `/bot permissions`. Serialize the invite mask as a decimal string. Never request Administrator. Check the bot’s effective server permissions and cached control, linked text, and forum host overrides. Keep the report in the control channel and local logs. An administrator must approve permission changes in Discord.

Manage Roles supports private voice room overrides. Move Members enables automatic moves only. Keep group mentions disabled by default on the client and allow them only for explicit bridge metadata or configured thread targets. [Discord permissions](https://docs.discord.com/developers/topics/permissions) and [forum creation](https://docs.discord.com/developers/resources/channel#start-thread-in-forum-or-media-channel) define the required flags.

Command changes must consider whether they reveal stored data, change routing, delete remote resources, expose files, restart the process, or update binaries. Destructive operations require explicit options/confirmation and clear user-facing scope.

## Public statements

Do not claim that self-hosting means data never leaves the host. Mirroring transmits data through WhatsApp and Discord, link previews contact destination hosts, and update checks contact GitHub. Keep `docs/privacypolicy.txt`, public configuration, and this page aligned with actual code.

## Release credentials

The Release workflow uses separate trust boundaries:

- The repository-scoped GitHub App may write Contents, Pull requests, and Issues so Release Please and synchronization PRs can trigger normal CI. Its ID/private key must remain repository variables/secrets and the App must not be installed organization-wide without a separate review.
- `SIGN_KEY` belongs only in the restricted `release-signing` environment. Native build jobs upload unsigned artifacts and never receive it. One signing job validates the full expected asset set before using the key.
- GitHub's per-run token receives only each job's declared permissions. Third-party actions remain pinned to immutable commits.

Rotate either credential immediately if exposed. Rotating `SIGN_KEY` also requires shipping the matching public key through a reviewed compatibility plan; replacing only the private key makes all new in-app updates unverifiable.
