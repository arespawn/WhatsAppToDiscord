# Testing and Release

> Owner: WA2DC maintainers
> Last reviewed: 2026-08-30
> Scope: Validation commands, documentation checks, CI, bundling, and packaged release constraints.

## Validation matrix

Preferred checks before handoff:

- `npm run docs:check` for commands, usage options, relative links, and historical setup assets
- `npm run check` for Biome lint/format validation of source, tests, and scripts
- `npm test` for the full Node test suite
- `npm run bundle` for runtime bundle compatibility
- `WA2DC_SMOKE_TEST=1 node src/index.js` for startup-sensitive changes
- `npm run build:bin:smoke` when packaging or runtime cache behavior changes

`npm test` explicitly selects `tests/*.test.js`. This prevents Node's recursive discovery from running ignored local testing installations or duplicate snapshots. Add maintained test files directly under `tests/` with the `.test.js` suffix.

The packaged smoke check runs two concurrent first starts of a standalone copy with separate working directories and one cache. It verifies a warm restart, corrupts a file without changing its size, then checks offline repair, legacy marker removal and backup preservation. Each launch exercises the native voice manager, a loopback offer, a Baileys thumbnail and an animated Lottie to WebP conversion. It uses no credentials. The check removes its temporary files on success and failure.

After a dependency change, run `npm ls --all`, `npm audit` and `npm audit --omit=dev`. In a separate clean checkout, check `npm ci --omit=dev` followed by a source smoke boot. The packaged dependency graph comes from the same lockfile. Check nested packages and platform-specific optional packages on the corresponding native runner.

For reproducible local performance comparisons, run `node scripts/benchmark.js` after both bundle commands, using the same supported Node version, dependencies, and host load for the baseline and candidate. The script uses synthetic temporary SQLite state, records five timing samples per workload, and measures source and ESM smoke startup. Database timings and process RSS are synthetic measurements, not live bridge throughput or end-to-end latency claims.

The normal smoke mode skips external transports and exits itself, so it does not exercise signal handling. Process-lifecycle changes also require the focused shutdown tests, which inject stuck ingress, saves, reporters, and spawned/cluster workers to verify ordered persistence, validated supervisor IPC, source-aware duplicate coalescing, deliberate second-signal behavior, actual-child exit tracking, and watchdog `SIGKILL` escalation without using live credentials. Run source and packaged signal smoke with `WA2DC_SMOKE_TEST=1 WA2DC_SMOKE_WAIT_FOR_SIGNAL=1`, wait for the ready message, and send Ctrl-C; both watchdog and worker must exit. Crash-report queue tests verify bounded log-tail reads, private atomic writes, identical-content replacement safety, and failed-delivery recovery from claimed spool files.

The `CI` workflow runs for pull requests and pushes to `main` and `next`. It validates Conventional Commit pull-request titles, runs Biome and documentation checks, and runs tests, the ESM bundle smoke test, and (when supported) packaged smoke tests on Ubuntu x64 and arm64, macOS Intel, and Windows. Superseded runs for the same pull request are cancelled. Use stable Node.js 26.x from 26.15.1 onward. CI smoke-tests the patched Yao executable on Intel and checks auth migration in the production Docker image on Linux. Release jobs require every executable to pass.

## Branch and version policy

- `next` is the integration and beta branch. Normal feature and dependency pull requests target `next` and use squash merge.
- `main` is the stable branch. Promote a tested `next` beta through a `next` to `main` pull request using a merge commit.
- Release Please uses `.release-please-manifest.json`, initialized at `2.4.0`, with the repository bootstrap commit `00e2c9fe55067e2b8e1c842b1a1da972999a0b63`.
- `next` seeds prerelease numbering at `beta.1` and produces only `vX.Y.Z-beta.N` prereleases. `main` uses the same prerelease-aware versioning strategy with prerelease output disabled, which removes the tested beta suffix instead of applying a second feature/breaking bump; it produces `vX.Y.Z` stable releases.
- Release Please PRs own `package.json`, `package-lock.json`, `CHANGELOG.md`, and the release manifest version. Stable release PRs also run `scripts/normalizeStableChangelog.js`, which folds user-facing entries from every matching beta section into both the stable changelog section and the release PR body while excluding `Miscellaneous` release/checkpoint entries. Release Please then uses that normalized PR body for the GitHub Release page. Do not hand-edit versions during an ordinary release.
- `feat` is minor; `fix`, `fix(deps)`, `perf`, and `revert` are patch; `!` or `BREAKING CHANGE` is major. Maintenance-only `docs`, `test`, `ci`, `build`, and `chore` commits do not independently release.

Promotion CI requires the published beta tag to resolve to `next` HEAD and requires its signed update-manifest assets. The gate waits up to 10 minutes for the fail-closed release pipeline to publish the beta, avoiding a race between the release and promotion workflows. The promotion pull-request body must contain an exact `Release-As: X.Y.Z` line matching the beta version without its suffix; GitHub must use the pull-request title and body as the merge-commit title and message so Release Please prepares that stable version. Together these checks prove there are no commits after the tested beta and make the stable transition deterministic. If `main` changed independently, synchronize it into `next` before publishing the final beta; a reconciliation after beta publication requires a new beta, forced with a `Release-As: X.Y.Z-beta.N` commit footer when it has no independently releasable changes. After stable publication, the GitHub App opens a `main` to `next` synchronization PR. If `next` is unexpectedly missing, the job recreates it at the exact stable release commit and exits successfully because no synchronization diff remains.

## Automated release pipeline

`Release` runs on pushes to `main` and `next`. A repository-scoped GitHub App token allows Release Please PRs to trigger normal required CI. When a release PR is merged, Release Please creates the tag and a draft release; the draft remains invisible until all subsequent work succeeds.

The pipeline then:

1. Resolves the tag to `main` or `next`, checks its channel/version, and rejects non-draft or unrelated manual recovery tags.
2. Re-runs Biome, documentation checks, tests, bundling, and startup smoke against the tag.
3. Builds and smoke-tests Linux x64, Linux ARM64, macOS Intel, and Windows x64 on native runners.
4. Collects the unsigned executable/runtime pairs in the protected `release-signing` environment. One job checks the exact asset set, writes deterministic SHA-256 files, signs every executable and runtime archive, and creates and signs `update-manifest.json`.
5. Produces binary provenance and container SBOM/provenance attestations, then uploads assets to the draft.
6. Publishes the GHCR image from the same tag as immutable `vX.Y.Z[-beta.N]` plus `unstable`, or `stable` and `latest`.
7. Removes draft status only after signing, upload, and container publication succeed.

Before publishing a stable release, `scripts/addReleaseContributors.js` appends a **Contributors** thank-you and, when applicable, a **New Contributors** welcome to the GitHub Release body. It uses GitHub's generated release notes and first-contribution detection, explicitly comparing against the highest earlier published stable version so contributions throughout the beta cycle are included. Credits recognize pull-request authors reported by GitHub, deduplicate handles, and exclude `[bot]` accounts and maintainer `arespawn` (listed in `MAINTAINER_LOGINS`). Each person appears once: first-time contributors appear only in the welcome section, returning contributors in the general thank-you. Empty sections are omitted. Existing normalized release notes are preserved; beta release bodies and the committed changelog are unchanged. The credits step finds the draft in the authenticated release list. It runs the notes script from the protected workflow commit so recovery can use a publishing fix while builds still use the original tag. Recovery replaces the marked credits block instead of duplicating it. Credit generation errors (including a missing previous stable release) leave the release unpublished for retry.

A failed release remains a draft and cannot become the latest GitHub release. To retry an idempotent failed build, dispatch `Release` with the existing draft tag. Recovery revalidates the tag, package version, channel, branch ancestry, and draft/prerelease flags before rebuilding or replacing assets.

All third-party actions are pinned to full commit SHAs. Dependabot maintains their version comments and proposed updates, which remain review-required.

## Repository rollout and protection

Before enabling the workflow in GitHub:

1. Create a repository-scoped GitHub App with Contents, Pull requests, and Issues read/write access, install it only on this repository, set its Client ID as the `RELEASE_APP_CLIENT_ID` repository variable, and store its private key as the `RELEASE_APP_PRIVATE_KEY` repository secret.
2. Create the protected `release-signing` environment and store the existing RSA private key as its `SIGN_KEY` secret. Restrict environment deployment to `main` and `next`; require maintainer approval if the repository's threat model needs it.
3. Merge the automation to `main`, create `next` from that exact commit, and protect both branches. Require `CI` checks, one or more reviews, resolved conversations, and block ordinary direct pushes. Allow the installed release App only where automation needs it.
4. Enable squash merge for normal work into `next` and merge commits for the `next` to `main` promotion PR. Configure merge-commit titles from the pull-request title and merge-commit messages from the pull-request body so the validated stable `Release-As` footer reaches Release Please. Disable automatic head-branch deletion: `next` is the long-lived promotion head, and deleting it can retarget its open pull requests to `main` before the post-release job runs.
5. Publish and exercise `v2.5.0-beta.1`, including `/update apply` and rollback on each packaged target. Promote only after those checks pass.

## Documentation checks

`tests/docs.test.js` imports the named `slashCommands` registration metadata and verifies that:

- every registered command appears exactly once in `docs/commands.md`
- every section has one normalized usage line
- documented option names/order match registration
- relative Markdown links and image targets resolve
- all historical setup JPGs remain embedded

Keep these checks dependency-free and network-free. External links are verified manually against authoritative sources to avoid flaky CI.

## Packaging model

- `npm run bundle` bundles `src/runner.js` to ESM `out.js` for Node smoke checks.
- `npm run bundle:pkg` bundles the same entry to standalone CJS `out.cjs`; avoid base64 data-URL bootstraps that inflate packaged stacks and startup heap.
- Both bundles minify whitespace and syntax while preserving identifier names. Generated artifacts remain disposable. Packaging rejects numbered copies alongside their original dependencies. Reinstall with `npm ci` in an unsynced checkout if this happens.
- Linux x64, Linux ARM64 and Windows x64 use the built-in `node --build-sea` with `out.cjs` and compressed payload blocks. Only Intel macOS uses the pinned Yao CLI with `--no-bytecode`. Apple Silicon can build a local SEA for smoke tests and has no signed release target.
- Build on each native target after `npm ci`. The embedded payload includes the patched Baileys copy, VoIP and Signal WASM, Opus, DAVE, data channels and media libraries. Validate a standalone executable copied out of the checkout with a fresh cache.
- Signed schema-1 manifests retain the complete four-target map, tag, commit, channel, sizes, SHA-256 digests and signature filenames. The signed `runtimeMode` field selects `embedded`. Unknown modes fail validation.
- Each `.runtime.tar.gz` contains only a compatibility `runtime/package.json` for older updaters. Sign it as before. New clients fetch and verify only the executable for embedded releases. Absent mode means the legacy pair, with both signatures required. Test manual and watchdog rollback across the migration.

- `src/packaging.js` combines `node:sea` detection with the Intel `process.pkg` flag. Keep the four target names unchanged for older signed updaters.

### Runtime security validation

SEA uses the build host runtime. Yao downloads a separate runtime. Every native build executes its staged binary with `WA2DC_RUNTIME_VERSION=1` before copying it to the build directory. Before publishing a runtime security fix, check the generated executable's actual runtime and certificate behavior; a successful build or `--smoke` run does not establish that pkg fetched a patched runtime. Updating `actions/setup-node` alone does not establish that the embedded executable is patched. Apply the same checks to the final container image.

If patched packaged artifacts are unavailable, the operator fallback is the documented [source installation conversion](../setup.md#move-a-packaged-installation-to-source) with a verified patched Node.js release and the same stable application tag. Describe this as a deployment workaround; a documentation update does not patch previously published executables or images.

## Packaged call checks

Run `node --test tests/callRelay.test.js tests/calls.test.js` for the native loopback, cancellation, retry, voice and room checks. The loopback test substitutes a local peer for the remote answer. Run `npm run build:bin:smoke` from the checkout. Verify the packaged voice engine and offline relay offer checks both pass. These checks do not contact WhatsApp.

For a relay change, check a loopback peer that advertises 3478 and responds only on 3480. Verify `remoteCandidates: 2`, `selectedPath: web` and encrypted data in both directions. Repeat with only 3478 responding, then with 3480 advertised and listening. Those cases should select `advertised`. The last case must have only one candidate. Do not send synthetic traffic to real WhatsApp relays.

Before publishing changes to the call stack, test the local macOS package. Use the existing linked session and a willing test partner.

1. Place an outgoing direct call from Discord. Answer an incoming direct call in Discord separately.
2. Keep each connected for at least 60 seconds after answer. Confirm both people can repeat distinct phrases, pause and resume. Check `bridgeStarted` and the input and output counters in both directions. Relay packets alone do not prove audibility.
3. End one call from the phone and one from Discord. Check that both ends disconnect, the private room closes, the card updates once and another call works.
4. For a failure, compare the last `relaySummary` per attempt, the media counters and the bridge status. Keep the previous executable and any legacy runtime for rollback. Repeat locally after correcting the failing step.

## Baileys compatibility

The repository pins `baileys@7.4.0` and `baileys-voip@0.1.4`. Verify both versions in the lockfile and the generated runtime. Run `npm ci` and repeat `npm run postinstall` to check that the Baileys patch applies only once. Release builds must run after the patch succeeds. Tests must cover each source replacement marker so an upstream package change fails installation visibly rather than producing a partially patched runtime.

The Baileys logger must expose a string `level` on both the parent and child loggers. The test in `tests/restartSafety.test.js` registers the socket logger through the Signal repository and decodes a synthetic Noise frame offline. Startup smoke alone skips this handshake.

The [7.4.0 release](https://baileys.wiki/release-notes/v7-4-0) keeps existing sessions. Test migration into `openSqliteAuthStore` from plain and encrypted app databases, interrupted imports, account reset, wrong passphrases and incompatible rollback. Smoke boots open the official store in memory. The optional Baileys driver import for `better-sqlite3` stays external to both bundles. Test a keep-alive timeout (408) through reconnect without clearing credentials. Check sender receipts for both PN and LID addresses, failed delivery receipts, recovered upserts and independent group retries for multiple recipients. Keep exercising [call routing](bridge-constraints.md#live-voice) with sender IDs, known aliases, conflicting claims and unavailable mappings.

The 9 named replacements in `scripts/patchBaileys.js` validate all expected sources before writing each changed file once. A duplicate or missing snippet stops installation. Baileys handles QR refresh, pre-auth acknowledgements, newsletter routes, thumbnails, per-payload upload handles and link and quote encoding. The bridge keeps its guarded preview lookup and the video transcode hint. Leave stanza construction to Baileys. Both bundles embed the two baileys-core WASM variants so startup works before cache initialization.

Compatibility coverage includes the following.

- newsletter image/video upload endpoints, thumbnail metadata, media attributes, and retry-safe per-payload upload handles (upstream PRs [#2434](https://github.com/WhiskeySockets/Baileys/pull/2434) and [#2836](https://github.com/WhiskeySockets/Baileys/pull/2836))
- direct-path download fallback for `web.whatsapp.net`, extending the upstream `a.whatsapp.net` placeholder check while preserving explicit host overrides and trusted WhatsApp media URLs
- cancellation of unused media HTTP error bodies (upstream handles abort signals, stream teardown, and full-download integrity verification)
- immediate delivery on first connection and reconnect with recent history disabled, and delivery receipts while unavailable
- pre-auth notification acknowledgements and companion registration QR refresh
- phone pairing stages, where Baileys ignores other stages and the patch skips incomplete `primary_hello` notifications without logging keys
- newsletter URL posts, plain attachment links, same-newsletter quotes, server acknowledgements, delayed IDs and rejected reactions
- newsletter `live_updates` handled once by the bridge socket listener
- reactions to mirrored statuses using the stored participant or confirmed self-authorship, including removals and echo suppression
- acknowledgement-only handling for live and queued top-level statuses, using the single listener added in [upstream PR #2958](https://github.com/WhiskeySockets/Baileys/pull/2958)
- upstream LID diagnostics without raw identifiers. The old logging and newsletter warning patches are retired
- bounded tctoken pruning with cancellation and server expiry rules

QR registration refresh follows [upstream PR #2765](https://github.com/WhiskeySockets/Baileys/pull/2765): rotate the advertisement secret only for an unpaired QR session, persist it through `creds.update`, and re-render the current reference without advancing refs or resetting the timer. Never log pairing secrets or raw notification nodes.

Baileys 7.2.0 includes Android browser-profile support. Keep the existing browser-profile tests when updating this dependency.

Linked sessions (including QR-linked devices with both a device ID and an account) use the bundled version and their saved browser profile. Phone-code requests require a fresh QR on the same socket, including after the request delay. Fresh pairing prefers `fetchLatestWaWebVersion()` and falls back to `fetchLatestBaileysVersion()`. Keep the associated pairing regression tests and upstream issue references current when the pinned Baileys version changes.

## Dependency and artifact rules

When changing dependencies, verify ESM bundle, pkg CJS bundle, native/dynamic assets, and offline install, updates and rollback. Packages with top-level `await`, runtime filesystem lookup, or native addons require explicit packaged verification.

Discord REST intentionally uses Undici 6 through the `undici6` alias and the matching `discord.js` / `@discordjs/rest` overrides. Keep those on the same patched 6.x version while updating the application's Undici 7 independently. Baileys 7.2.1 removed its `music-metadata` dependency, so both related overrides were removed. Audit every installed copy, including transitive dependencies and the embedded dependency graph.

Generated `out.js`, `out.cjs`, and `build/` artifacts must not be edited or committed manually.

The Docker build context is an allowlist of runtime source, package manifests, the license, entrypoint, and Baileys postinstall patch. Tests, local testing installations, logs, storage, generated bundles, and release tooling stay outside the context and final runtime layer.

### Dependency review

The lockfile pins the packaging CLI as a development tool. Intel builds target `node26-macos-x64` only. When updating the CLI, verify its fetched Node patch level and confirm the Intel smoke test runs in CI. The packaging CLI shares the application's tar 8 dependency to avoid the affected tar 7 extraction code.

Keep the Prism Media Opus peer aligned with the direct OpusScript pin. Its declared optional peer range predates the codec used by the bridge. Test both 16 kHz mono and 48 kHz stereo. Leave Baileys’ optional link-preview-js peer uninstalled and external in both bundles. WA2DC uses parse5 directly for preview metadata. Keep the protobuf, ws, lodash, tar-fs and parse5 overrides until all relevant parents resolve compatible patched versions. Check with `npm ls --all` and `npm audit`, including development tools.

### Unified storage release checks

The offline production-image test seeds an encrypted beta.5 layout, upgrades with explicit passphrase removal and reopens without environment secrets in three separate containers sharing one disposable volume. Keep the synthetic login separate from real devices. Test older source loaders against a temporary migrated directory and verify they reject its downgrade marker.

Before publishing, use a dedicated test account to verify an existing login, fresh QR and phone code, a network drop during a call, retry after reconnect and shutdown during backoff. Check for duplicate Discord posts and call cards. Retain the protected backup and never reconnect an obsolete account snapshot.
