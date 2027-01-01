# Changelog

## [2.7.0-beta.6](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.7.0-beta.5...v2.7.0-beta.6) (2027-01-01)


### Features

* keep edits and polls in sync and forget deleted messages ([#434](https://github.com/arespawn/WhatsAppToDiscord/issues/434)) ([@arespawn](https://github.com/arespawn)) ([336edf6](https://github.com/arespawn/WhatsAppToDiscord/commit/336edf68f23b28cac7a4cca4196d7d510bd37158))
* manage WhatsApp reconnects and call cleanup on one Baileys socket ([#435](https://github.com/arespawn/WhatsAppToDiscord/issues/435)) ([@arespawn](https://github.com/arespawn)) ([498d37a](https://github.com/arespawn/WhatsAppToDiscord/commit/498d37a516bef97f7f18214656bb114a5bb4ed7e))
* share the Baileys database and verify the upgrade offline ([#431](https://github.com/arespawn/WhatsAppToDiscord/issues/431)) ([@arespawn](https://github.com/arespawn)) ([b1e3e97](https://github.com/arespawn/WhatsAppToDiscord/commit/b1e3e97418f65a64913d0ec1039b93cbd0e66a9d))


### Bug Fixes

* guard SQLite recovery and exercise upgrades on a persistent Docker volume ([#436](https://github.com/arespawn/WhatsAppToDiscord/issues/436)) ([@arespawn](https://github.com/arespawn)) ([b816697](https://github.com/arespawn/WhatsAppToDiscord/commit/b816697919f2dfb758b1d11117455b33a587a74b))
* keep linked WhatsApp sessions on temporary errors ([#429](https://github.com/arespawn/WhatsAppToDiscord/issues/429)) ([@arespawn](https://github.com/arespawn)) ([7689a6a](https://github.com/arespawn/WhatsAppToDiscord/commit/7689a6afbb1777a72b353e1e706353a91dd0b827))
* make WhatsApp retries safer and flag rejected sends on Discord ([#437](https://github.com/arespawn/WhatsAppToDiscord/issues/437)) ([@arespawn](https://github.com/arespawn)) ([5913b2f](https://github.com/arespawn/WhatsAppToDiscord/commit/5913b2fb10b8adad01687759abd276798cfcbb1e))
* use bundled versions for linked devices and require a current QR for phone pairing ([#432](https://github.com/arespawn/WhatsAppToDiscord/issues/432)) ([@arespawn](https://github.com/arespawn)) ([c4c73b0](https://github.com/arespawn/WhatsAppToDiscord/commit/c4c73b070a3f2c383b858ded6026dcc48375d740))
* verify WhatsApp media, batch group refreshes and match exact account IDs ([#433](https://github.com/arespawn/WhatsAppToDiscord/issues/433)) ([@arespawn](https://github.com/arespawn)) ([8f8e076](https://github.com/arespawn/WhatsAppToDiscord/commit/8f8e07689d2688e0fa05c739c528dfe4e329681e))

## [2.7.0-beta.5](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.7.0-beta.4...v2.7.0-beta.5) (2027-01-01)


### Features

* group Discord commands and bring Baileys 7.3.0 to the bridge ([#424](https://github.com/arespawn/WhatsAppToDiscord/issues/424)) ([@arespawn](https://github.com/arespawn)) ([674b5dd](https://github.com/arespawn/WhatsAppToDiscord/commit/674b5dd34f248b72251662f87a74ab239c8c60c7))
* ship media and call support inside the executable ([#409](https://github.com/arespawn/WhatsAppToDiscord/issues/409)) ([@arespawn](https://github.com/arespawn)) ([32dc931](https://github.com/arespawn/WhatsAppToDiscord/commit/32dc931dc4fd649ef711669645751952e30bd834))
* upgrade Baileys and voice calls and migrate WhatsApp sessions to official SQLite ([#428](https://github.com/arespawn/WhatsAppToDiscord/issues/428)) ([@arespawn](https://github.com/arespawn)) ([4939a87](https://github.com/arespawn/WhatsAppToDiscord/commit/4939a87c195134244abf2bd4d0354941343fc70e))


### Bug Fixes

* **deps:** bump the actions-minor-patch group with 2 updates ([#427](https://github.com/arespawn/WhatsAppToDiscord/issues/427)) ([@dependabot](https://github.com/dependabot)[bot]) ([69dabc7](https://github.com/arespawn/WhatsAppToDiscord/commit/69dabc72e3760124748de203aa9abbe439ea030c))
* **deps:** bump the npm-minor-patch group with 3 updates ([#426](https://github.com/arespawn/WhatsAppToDiscord/issues/426)) ([@dependabot](https://github.com/dependabot)[bot]) ([f63b1c1](https://github.com/arespawn/WhatsAppToDiscord/commit/f63b1c137744015bbfc4af37029affd92c530953))
* **deps:** refresh dependencies and clean up old overrides ([#403](https://github.com/arespawn/WhatsAppToDiscord/issues/403)) ([@arespawn](https://github.com/arespawn)) ([a213329](https://github.com/arespawn/WhatsAppToDiscord/commit/a21332948f33651663a162211e0a8fb641dddf13))
* **deps:** update canvas, jsdom, tar and undici ([#398](https://github.com/arespawn/WhatsAppToDiscord/issues/398)) ([@dependabot](https://github.com/dependabot)[bot]) ([60cc988](https://github.com/arespawn/WhatsAppToDiscord/commit/60cc988cce55986e81a8b50349c15ceffa6f5a38))
* **deps:** update Discord and keep uploads working ([#404](https://github.com/arespawn/WhatsAppToDiscord/issues/404)) ([@arespawn](https://github.com/arespawn)) ([3785eb5](https://github.com/arespawn/WhatsAppToDiscord/commit/3785eb56fa1e19317f9f72449e311358df5920f0))
* **deps:** update release-please-action to 5.0.2 ([#399](https://github.com/arespawn/WhatsAppToDiscord/issues/399)) ([@dependabot](https://github.com/dependabot)[bot]) ([9b4270b](https://github.com/arespawn/WhatsAppToDiscord/commit/9b4270b755018879c2651ab7a8307144d73ac325))
* **deps:** upgrade Baileys to 7.2.2 and protect incoming call identities ([#400](https://github.com/arespawn/WhatsAppToDiscord/issues/400)) ([@arespawn](https://github.com/arespawn)) ([b4c096a](https://github.com/arespawn/WhatsAppToDiscord/commit/b4c096a498c609ea4dba3c5333d384682e0dd906))
* **deps:** upgrade Baileys to 7.2.3 and fix newsletter and Status reactions ([#402](https://github.com/arespawn/WhatsAppToDiscord/issues/402)) ([@arespawn](https://github.com/arespawn)) ([8f4d3f8](https://github.com/arespawn/WhatsAppToDiscord/commit/8f4d3f8e79b89dd317d30495054f222f7b5b3c59))
* handle direct WhatsApp edits without interrupting queued messages ([#416](https://github.com/arespawn/WhatsAppToDiscord/issues/416)) ([@arespawn](https://github.com/arespawn)) ([9736f36](https://github.com/arespawn/WhatsAppToDiscord/commit/9736f36daeaf1fd7f8eceae500674b4da0ad752f))
* keep Discord stickers visible and preserve the full animation ([#418](https://github.com/arespawn/WhatsAppToDiscord/issues/418)) ([@arespawn](https://github.com/arespawn)) ([a13ed99](https://github.com/arespawn/WhatsAppToDiscord/commit/a13ed99801557cdd36ee50effe1d60a65ecbfb38))
* mirror verified Discord deletes after a restart ([#419](https://github.com/arespawn/WhatsAppToDiscord/issues/419)) ([@arespawn](https://github.com/arespawn)) ([2820cb1](https://github.com/arespawn/WhatsAppToDiscord/commit/2820cb147a18cbbaf90700c06872811d7b0314ae))
* repackage Discord QuickTime clips for WhatsApp ([#420](https://github.com/arespawn/WhatsAppToDiscord/issues/420)) ([@arespawn](https://github.com/arespawn)) ([37d9e0d](https://github.com/arespawn/WhatsAppToDiscord/commit/37d9e0dfdc43e941979b0757d0a0e0ba039bc9c1))
* retry voicemail connections and request a voice note on failure ([#423](https://github.com/arespawn/WhatsAppToDiscord/issues/423)) ([@arespawn](https://github.com/arespawn)) ([791a2ce](https://github.com/arespawn/WhatsAppToDiscord/commit/791a2ce4ac6179a251bb877a0e17a7c2a324867c))
* secure Node 26 builds and upgrade Baileys to 7.2.4 ([@arespawn](https://github.com/arespawn)) ([67f0c1f](https://github.com/arespawn/WhatsAppToDiscord/commit/67f0c1f6bc3f708638c9ec82a37e4d4cf652f523))
* send native Discord voice notes with WhatsApp Opus metadata ([#417](https://github.com/arespawn/WhatsAppToDiscord/issues/417)) ([@arespawn](https://github.com/arespawn)) ([9b609eb](https://github.com/arespawn/WhatsAppToDiscord/commit/9b609ebc76b82e7dd175b15b7c6367a6cc467b36))
* upgrade Baileys to 7.3.1 and simplify link previews ([#425](https://github.com/arespawn/WhatsAppToDiscord/issues/425)) ([@arespawn](https://github.com/arespawn)) ([ce768fc](https://github.com/arespawn/WhatsAppToDiscord/commit/ce768fc56c8ca5dbe88abdceadae5d36c88362d5))


### Performance

* commit message writes and pruning together ([#412](https://github.com/arespawn/WhatsAppToDiscord/issues/412)) ([@arespawn](https://github.com/arespawn)) ([452d1dc](https://github.com/arespawn/WhatsAppToDiscord/commit/452d1dc42b08acb79d9df74415021d3a87df4a8a))
* overlap two album uploads and stream large buffers ([#421](https://github.com/arespawn/WhatsAppToDiscord/issues/421)) ([@arespawn](https://github.com/arespawn)) ([e2e7ceb](https://github.com/arespawn/WhatsAppToDiscord/commit/e2e7cebdd9564bcc1af3bbdce24a2445b1fbd849))
* pack small runtime files together and trim the standalone build ([#413](https://github.com/arespawn/WhatsAppToDiscord/issues/413)) ([@arespawn](https://github.com/arespawn)) ([257a6aa](https://github.com/arespawn/WhatsAppToDiscord/commit/257a6aa287ac9f6fc90231a02b5c97df0b5c1a94))
* reuse contact and channel checks during startup ([#414](https://github.com/arespawn/WhatsAppToDiscord/issues/414)) ([@arespawn](https://github.com/arespawn)) ([2556329](https://github.com/arespawn/WhatsAppToDiscord/commit/2556329c242a85ee6a416d137d9335c741804df0))
* share avatar requests and release unused Discord clients ([#415](https://github.com/arespawn/WhatsAppToDiscord/issues/415)) ([@arespawn](https://github.com/arespawn)) ([1ad2e52](https://github.com/arespawn/WhatsAppToDiscord/commit/1ad2e520999381beec0704d666936baa6b3d9b34))
* skip redundant contact and message lookups ([#411](https://github.com/arespawn/WhatsAppToDiscord/issues/411)) ([@arespawn](https://github.com/arespawn)) ([4be7247](https://github.com/arespawn/WhatsAppToDiscord/commit/4be72472d706a2d44e0fb4e3288d4525d2f88dcb))


### Refactoring

* isolate WhatsApp socket events and media handling ([#408](https://github.com/arespawn/WhatsAppToDiscord/issues/408)) ([@arespawn](https://github.com/arespawn)) ([03b61fb](https://github.com/arespawn/WhatsAppToDiscord/commit/03b61fbc53e8a2af447be37daeede639eb488622))
* organize Discord commands and bridge events ([#407](https://github.com/arespawn/WhatsAppToDiscord/issues/407)) ([@arespawn](https://github.com/arespawn)) ([40960c0](https://github.com/arespawn/WhatsAppToDiscord/commit/40960c093516346e3cbc4c2601e04fd316330282))
* split up the shared utilities and updater ([#406](https://github.com/arespawn/WhatsAppToDiscord/issues/406)) ([@arespawn](https://github.com/arespawn)) ([a0f663d](https://github.com/arespawn/WhatsAppToDiscord/commit/a0f663d97648680ce7c39d9d21bc8c35da7db774))
* tidy up the Baileys compatibility patches ([#405](https://github.com/arespawn/WhatsAppToDiscord/issues/405)) ([@arespawn](https://github.com/arespawn)) ([654b981](https://github.com/arespawn/WhatsAppToDiscord/commit/654b981811034cc82c1233512225b42d2c235fc3))

## [2.7.0-beta.4](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.7.0-beta.3...v2.7.0-beta.4) (2026-12-11)


### Bug Fixes

* request Discord permissions for all features and check existing installs ([#395](https://github.com/arespawn/WhatsAppToDiscord/issues/395)) ([882ae98](https://github.com/arespawn/WhatsAppToDiscord/commit/882ae980d154ac319f4201db9b15c0ded991deb9))
* restore two-way audio for WhatsApp calls in Discord ([#397](https://github.com/arespawn/WhatsAppToDiscord/issues/397)) ([d807fb2](https://github.com/arespawn/WhatsAppToDiscord/commit/d807fb2dcf149033c262022e18f8a109789f7654))

## [2.7.0-beta.3](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.7.0-beta.2...v2.7.0-beta.3) (2026-12-11)


### Bug Fixes

* stop WhatsApp reconnecting when the first frame arrives ([#393](https://github.com/arespawn/WhatsAppToDiscord/issues/393)) ([5bae6dd](https://github.com/arespawn/WhatsAppToDiscord/commit/5bae6dd5338e138f8d35de270d0f419eb9c8a0de))

## [2.7.0-beta.2](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.7.0-beta.1...v2.7.0-beta.2) (2026-12-10)


### Features

* add optional voicemail and missed-call replies ([#391](https://github.com/arespawn/WhatsAppToDiscord/issues/391)) ([a1cdc07](https://github.com/arespawn/WhatsAppToDiscord/commit/a1cdc0744908ab2ebe77fd9573716f8925dea829))

## [2.7.0-beta.1](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.6.5-beta.1...v2.7.0-beta.1) (2026-12-10)


### Features

* take WhatsApp voice calls in Discord ([#389](https://github.com/arespawn/WhatsAppToDiscord/issues/389)) ([dfe419b](https://github.com/arespawn/WhatsAppToDiscord/commit/dfe419bd5745f0dc1d45b84419e3e625092d8954))

## [2.6.5-beta.1](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.6.4...v2.6.5-beta.1) (2026-12-10)


### Bug Fixes

* **deps:** bump actions/setup-node ([#386](https://github.com/arespawn/WhatsAppToDiscord/issues/386)) ([d9dfd97](https://github.com/arespawn/WhatsAppToDiscord/commit/d9dfd97762559e157e3c6c31954933d1d60181b0))
* **deps:** bump the npm-minor-patch group with 4 updates ([#385](https://github.com/arespawn/WhatsAppToDiscord/issues/385)) ([093a82f](https://github.com/arespawn/WhatsAppToDiscord/commit/093a82fd030f0e36890ab7d289fd92068d3d3f00))
* **deps:** move the bridge to Baileys 7.2.0 ([#388](https://github.com/arespawn/WhatsAppToDiscord/issues/388)) ([6c663ea](https://github.com/arespawn/WhatsAppToDiscord/commit/6c663eac91cdd20f96e99ce74ec23a4cabd72283))

## [2.6.4](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.6.3...v2.6.4) (2026-12-04)

### Bug Fixes

* **deps:** pick up the Baileys 7.0.2 security fixes ([#380](https://github.com/arespawn/WhatsAppToDiscord/issues/380)) ([783a8a4](https://github.com/arespawn/WhatsAppToDiscord/commit/783a8a499f61d07f5a37ac78a2169b325c74608d))

## [2.6.4-beta.1](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.6.3...v2.6.4-beta.1) (2026-12-04)


### Bug Fixes

* **deps:** pick up the Baileys 7.0.2 security fixes ([#380](https://github.com/arespawn/WhatsAppToDiscord/issues/380)) ([783a8a4](https://github.com/arespawn/WhatsAppToDiscord/commit/783a8a499f61d07f5a37ac78a2169b325c74608d))

## [2.6.3](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.6.2...v2.6.3) (2026-12-03)

### Bug Fixes

* **deps:** bump jsdom from 30.1.3 to 31.0.1 ([#368](https://github.com/arespawn/WhatsAppToDiscord/issues/368)) ([7fbf786](https://github.com/arespawn/WhatsAppToDiscord/commit/7fbf7867f04173a18c82cdbf9a5d821c2cd25076))
* **deps:** bump link-preview-js from 5.0.1 to 6.0.0 ([#367](https://github.com/arespawn/WhatsAppToDiscord/issues/367)) ([c8117fe](https://github.com/arespawn/WhatsAppToDiscord/commit/c8117fefc1e45e09336915558e08d6a30deb2d5a))
* **deps:** bump the npm-minor-patch group across 1 directory with 2 updates ([#371](https://github.com/arespawn/WhatsAppToDiscord/issues/371)) ([16eecba](https://github.com/arespawn/WhatsAppToDiscord/commit/16eecba13a5026b2dea4055ab4bb4893d75af32e))
* **deps:** update Baileys and patch tar and ws advisories ([#376](https://github.com/arespawn/WhatsAppToDiscord/issues/376)) ([fa118b8](https://github.com/arespawn/WhatsAppToDiscord/commit/fa118b86b403ac4f23e8e53dfb0ae389bb91d35a))

## [2.6.3-beta.1](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.6.2...v2.6.3-beta.1) (2026-12-03)


### Bug Fixes

* **deps:** bump jsdom from 30.1.3 to 31.0.1 ([#368](https://github.com/arespawn/WhatsAppToDiscord/issues/368)) ([7fbf786](https://github.com/arespawn/WhatsAppToDiscord/commit/7fbf7867f04173a18c82cdbf9a5d821c2cd25076))
* **deps:** bump link-preview-js from 5.0.1 to 6.0.0 ([#367](https://github.com/arespawn/WhatsAppToDiscord/issues/367)) ([c8117fe](https://github.com/arespawn/WhatsAppToDiscord/commit/c8117fefc1e45e09336915558e08d6a30deb2d5a))
* **deps:** bump the npm-minor-patch group across 1 directory with 2 updates ([#371](https://github.com/arespawn/WhatsAppToDiscord/issues/371)) ([16eecba](https://github.com/arespawn/WhatsAppToDiscord/commit/16eecba13a5026b2dea4055ab4bb4893d75af32e))
* **deps:** update Baileys and patch tar and ws advisories ([#376](https://github.com/arespawn/WhatsAppToDiscord/issues/376)) ([fa118b8](https://github.com/arespawn/WhatsAppToDiscord/commit/fa118b86b403ac4f23e8e53dfb0ae389bb91d35a))

## [2.6.2](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.6.1...v2.6.2) (2026-12-02)

### Bug Fixes

* **deps:** upgrade WhatsApp transport to Baileys 7.0.0 ([#369](https://github.com/arespawn/WhatsAppToDiscord/issues/369)) ([857977e](https://github.com/arespawn/WhatsAppToDiscord/commit/857977ed707d8258ab38fc4d71ad397551335895))

## [2.6.2-beta.1](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.6.1...v2.6.2-beta.1) (2026-12-02)


### Bug Fixes

* **deps:** upgrade WhatsApp transport to Baileys 7.0.0 ([#369](https://github.com/arespawn/WhatsAppToDiscord/issues/369)) ([857977e](https://github.com/arespawn/WhatsAppToDiscord/commit/857977ed707d8258ab38fc4d71ad397551335895))

## [2.6.1](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.6.0...v2.6.1) (2026-11-27)

### Bug Fixes

* **deps:** bump docker/login-action from 4.6.0 to 4.7.0 ([#350](https://github.com/arespawn/WhatsAppToDiscord/issues/350)) ([dd5d8c2](https://github.com/arespawn/WhatsAppToDiscord/commit/dd5d8c2565ec602386a6fd9e03ed005ed30959b9))
* **deps:** bump the actions-minor-patch group across 1 directory with 2 updates ([#359](https://github.com/arespawn/WhatsAppToDiscord/issues/359)) ([70de8f3](https://github.com/arespawn/WhatsAppToDiscord/commit/70de8f3a52d131a1f7bad32fe25147d9bb7b9665))
* **deps:** bump the npm-minor-patch group across 1 directory with 3 updates ([#357](https://github.com/arespawn/WhatsAppToDiscord/issues/357)) ([225189d](https://github.com/arespawn/WhatsAppToDiscord/commit/225189d385fc36772c87b4400b2621c0f5e249b7))
* **deps:** update Biome to 2.6.2 and align its configuration schema ([#347](https://github.com/arespawn/WhatsAppToDiscord/issues/347)) ([cba924f](https://github.com/arespawn/WhatsAppToDiscord/commit/cba924fd3394d5d20ff9623ded1e2b2ab144ccd7))
* read newsletter details and send photos back to back ([#361](https://github.com/arespawn/WhatsAppToDiscord/issues/361)) ([ed11dcf](https://github.com/arespawn/WhatsAppToDiscord/commit/ed11dcfec126443efdbe87a909afec4f07047d74))
* stop repeated WhatsApp QR scans ([#360](https://github.com/arespawn/WhatsAppToDiscord/issues/360)) ([3956384](https://github.com/arespawn/WhatsAppToDiscord/commit/39563843b831a79859eacf5e8942e6991be4bb27))

## [2.6.1-beta.1](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.6.0...v2.6.1-beta.1) (2026-11-27)


### Bug Fixes

* **deps:** bump docker/login-action from 4.6.0 to 4.7.0 ([#350](https://github.com/arespawn/WhatsAppToDiscord/issues/350)) ([dd5d8c2](https://github.com/arespawn/WhatsAppToDiscord/commit/dd5d8c2565ec602386a6fd9e03ed005ed30959b9))
* **deps:** bump the actions-minor-patch group across 1 directory with 2 updates ([#359](https://github.com/arespawn/WhatsAppToDiscord/issues/359)) ([70de8f3](https://github.com/arespawn/WhatsAppToDiscord/commit/70de8f3a52d131a1f7bad32fe25147d9bb7b9665))
* **deps:** bump the npm-minor-patch group across 1 directory with 3 updates ([#357](https://github.com/arespawn/WhatsAppToDiscord/issues/357)) ([225189d](https://github.com/arespawn/WhatsAppToDiscord/commit/225189d385fc36772c87b4400b2621c0f5e249b7))
* **deps:** update Biome to 2.6.2 and align its configuration schema ([#347](https://github.com/arespawn/WhatsAppToDiscord/issues/347)) ([cba924f](https://github.com/arespawn/WhatsAppToDiscord/commit/cba924fd3394d5d20ff9623ded1e2b2ab144ccd7))
* read newsletter details and send photos back to back ([#361](https://github.com/arespawn/WhatsAppToDiscord/issues/361)) ([ed11dcf](https://github.com/arespawn/WhatsAppToDiscord/commit/ed11dcfec126443efdbe87a909afec4f07047d74))
* stop repeated WhatsApp QR scans ([#360](https://github.com/arespawn/WhatsAppToDiscord/issues/360)) ([3956384](https://github.com/arespawn/WhatsAppToDiscord/commit/39563843b831a79859eacf5e8942e6991be4bb27))

## [2.6.0](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.5.6...v2.6.0) (2026-10-25)

### Features

* customize Discord avatars for WhatsApp contacts ([#333](https://github.com/arespawn/WhatsAppToDiscord/issues/333)) ([39b616c](https://github.com/arespawn/WhatsAppToDiscord/commit/39b616c3030295d3a41453fe59e558ecdad47978))

### Bug Fixes

* log failed text-only Discord webhook sends ([#342](https://github.com/arespawn/WhatsAppToDiscord/issues/342)) ([9975939](https://github.com/arespawn/WhatsAppToDiscord/commit/9975939df4ab2bcb684125696a3ea3b2d26883f6))
* **deps:** bump actions/create-github-app-token ([#335](https://github.com/arespawn/WhatsAppToDiscord/issues/335)) ([1279d91](https://github.com/arespawn/WhatsAppToDiscord/commit/1279d91b60614178fe77b67a86bb6e7a992b95a1))
* **deps:** bump the npm-minor-patch group with 2 updates ([#334](https://github.com/arespawn/WhatsAppToDiscord/issues/334)) ([ae75ac8](https://github.com/arespawn/WhatsAppToDiscord/commit/ae75ac875a720fc6216f9e122563a959ce4013b5))
* **deps:** update vulnerable transport and media dependencies ([#341](https://github.com/arespawn/WhatsAppToDiscord/issues/341)) ([5bf4c7e](https://github.com/arespawn/WhatsAppToDiscord/commit/5bf4c7efb5aa61271b7f90ca9d35cd42e5d7694c))
* distrust compromised eMudhra certificate authorities on startup ([#340](https://github.com/arespawn/WhatsAppToDiscord/issues/340)) ([9d6b775](https://github.com/arespawn/WhatsAppToDiscord/commit/9d6b775ef9b80a67adf0a76815c453690f4309bd))
* require patched Node releases and update pkg ([#339](https://github.com/arespawn/WhatsAppToDiscord/issues/339)) ([39fb034](https://github.com/arespawn/WhatsAppToDiscord/commit/39fb034ab28799e6989189ea62c0a1464f8d7dbb))
* **deps:** bump @biomejs/biome from 2.5.10 to 2.5.11 in the npm-minor-patch group ([#318](https://github.com/arespawn/WhatsAppToDiscord/issues/318)) ([a018775](https://github.com/arespawn/WhatsAppToDiscord/commit/a018775681741c8fb010621d760d6c86989e58d6))
* **deps:** bump @biomejs/biome in the npm-minor-patch group ([553d205](https://github.com/arespawn/WhatsAppToDiscord/commit/553d2054044d6c2e82af4b81459f5afdb7fc7376))
* **deps:** bump the actions-minor-patch group across 1 directory with 5 updates ([#328](https://github.com/arespawn/WhatsAppToDiscord/issues/328)) ([b52812b](https://github.com/arespawn/WhatsAppToDiscord/commit/b52812bc8b531947fe81cd6eea7a1ec9293d5ec7))
* **deps:** bump the npm-minor-patch group across 1 directory with 5 updates ([#327](https://github.com/arespawn/WhatsAppToDiscord/issues/327)) ([25fe4dd](https://github.com/arespawn/WhatsAppToDiscord/commit/25fe4dd4c2f825a8618b2dd219f325fe47e62bf4))
* download stickers with obsolete WhatsApp hosts ([#330](https://github.com/arespawn/WhatsAppToDiscord/issues/330)) ([f5631d6](https://github.com/arespawn/WhatsAppToDiscord/commit/f5631d6a5a193eeab9c86aec76ef9742b58320ed))
* refresh pending WhatsApp QR registrations ([#331](https://github.com/arespawn/WhatsAppToDiscord/issues/331)) ([61df35d](https://github.com/arespawn/WhatsAppToDiscord/commit/61df35ddf7dfbc827863dd70e343cbb7b212458d))
* **storage:** close SQLite handle when init fails ([#329](https://github.com/arespawn/WhatsAppToDiscord/issues/329)) ([5cc91e4](https://github.com/arespawn/WhatsAppToDiscord/commit/5cc91e4e8432025a12907a275612a23fe7866a70))
* upload newsletter images and videos ([#332](https://github.com/arespawn/WhatsAppToDiscord/issues/332)) ([84d7a6d](https://github.com/arespawn/WhatsAppToDiscord/commit/84d7a6da345e9182d5cc0b8cbe04d8f8916d0b1c))

### Performance

* reduce runtime overhead and clean up media handling ([#344](https://github.com/arespawn/WhatsAppToDiscord/issues/344)) ([5f53f6a](https://github.com/arespawn/WhatsAppToDiscord/commit/5f53f6a3b98887f48f682d9f866923b1d6625336))

### Documentation

* explain runtime security updates for all installation methods ([#336](https://github.com/arespawn/WhatsAppToDiscord/issues/336)) ([af2425c](https://github.com/arespawn/WhatsAppToDiscord/commit/af2425cf2e0eb1b6b0b961976e2ab3191f58f3a2))

## [2.6.0-beta.3](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.6.0-beta.2...v2.6.0-beta.3) (2026-10-25)


### Bug Fixes

* log failed text-only Discord webhook sends ([#342](https://github.com/arespawn/WhatsAppToDiscord/issues/342)) ([9975939](https://github.com/arespawn/WhatsAppToDiscord/commit/9975939df4ab2bcb684125696a3ea3b2d26883f6))


### Performance

* reduce runtime overhead and clean up media handling ([#344](https://github.com/arespawn/WhatsAppToDiscord/issues/344)) ([5f53f6a](https://github.com/arespawn/WhatsAppToDiscord/commit/5f53f6a3b98887f48f682d9f866923b1d6625336))

## [2.6.0-beta.2](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.6.0-beta.1...v2.6.0-beta.2) (2026-10-22)


### Bug Fixes

* **deps:** bump actions/create-github-app-token ([#335](https://github.com/arespawn/WhatsAppToDiscord/issues/335)) ([1279d91](https://github.com/arespawn/WhatsAppToDiscord/commit/1279d91b60614178fe77b67a86bb6e7a992b95a1))
* **deps:** bump the npm-minor-patch group with 2 updates ([#334](https://github.com/arespawn/WhatsAppToDiscord/issues/334)) ([ae75ac8](https://github.com/arespawn/WhatsAppToDiscord/commit/ae75ac875a720fc6216f9e122563a959ce4013b5))
* **deps:** update vulnerable transport and media dependencies ([#341](https://github.com/arespawn/WhatsAppToDiscord/issues/341)) ([5bf4c7e](https://github.com/arespawn/WhatsAppToDiscord/commit/5bf4c7efb5aa61271b7f90ca9d35cd42e5d7694c))
* distrust compromised eMudhra certificate authorities on startup ([#340](https://github.com/arespawn/WhatsAppToDiscord/issues/340)) ([9d6b775](https://github.com/arespawn/WhatsAppToDiscord/commit/9d6b775ef9b80a67adf0a76815c453690f4309bd))
* require patched Node releases and update pkg ([#339](https://github.com/arespawn/WhatsAppToDiscord/issues/339)) ([39fb034](https://github.com/arespawn/WhatsAppToDiscord/commit/39fb034ab28799e6989189ea62c0a1464f8d7dbb))


### Documentation

* explain runtime security updates for all installation methods ([#336](https://github.com/arespawn/WhatsAppToDiscord/issues/336)) ([af2425c](https://github.com/arespawn/WhatsAppToDiscord/commit/af2425cf2e0eb1b6b0b961976e2ab3191f58f3a2))

## [2.6.0-beta.1](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.5.6...v2.6.0-beta.1) (2026-10-17)


### Features

* customize Discord avatars for WhatsApp contacts ([#333](https://github.com/arespawn/WhatsAppToDiscord/issues/333)) ([39b616c](https://github.com/arespawn/WhatsAppToDiscord/commit/39b616c3030295d3a41453fe59e558ecdad47978))


### Bug Fixes

* **deps:** bump @biomejs/biome from 2.5.10 to 2.5.11 in the npm-minor-patch group ([#318](https://github.com/arespawn/WhatsAppToDiscord/issues/318)) ([a018775](https://github.com/arespawn/WhatsAppToDiscord/commit/a018775681741c8fb010621d760d6c86989e58d6))
* **deps:** bump @biomejs/biome in the npm-minor-patch group ([553d205](https://github.com/arespawn/WhatsAppToDiscord/commit/553d2054044d6c2e82af4b81459f5afdb7fc7376))
* **deps:** bump the actions-minor-patch group across 1 directory with 5 updates ([#328](https://github.com/arespawn/WhatsAppToDiscord/issues/328)) ([b52812b](https://github.com/arespawn/WhatsAppToDiscord/commit/b52812bc8b531947fe81cd6eea7a1ec9293d5ec7))
* **deps:** bump the npm-minor-patch group across 1 directory with 5 updates ([#327](https://github.com/arespawn/WhatsAppToDiscord/issues/327)) ([25fe4dd](https://github.com/arespawn/WhatsAppToDiscord/commit/25fe4dd4c2f825a8618b2dd219f325fe47e62bf4))
* download stickers with obsolete WhatsApp hosts ([#330](https://github.com/arespawn/WhatsAppToDiscord/issues/330)) ([f5631d6](https://github.com/arespawn/WhatsAppToDiscord/commit/f5631d6a5a193eeab9c86aec76ef9742b58320ed))
* refresh pending WhatsApp QR registrations ([#331](https://github.com/arespawn/WhatsAppToDiscord/issues/331)) ([61df35d](https://github.com/arespawn/WhatsAppToDiscord/commit/61df35ddf7dfbc827863dd70e343cbb7b212458d))
* **storage:** close SQLite handle when init fails ([#329](https://github.com/arespawn/WhatsAppToDiscord/issues/329)) ([5cc91e4](https://github.com/arespawn/WhatsAppToDiscord/commit/5cc91e4e8432025a12907a275612a23fe7866a70))
* upload newsletter images and videos ([#332](https://github.com/arespawn/WhatsAppToDiscord/issues/332)) ([84d7a6d](https://github.com/arespawn/WhatsAppToDiscord/commit/84d7a6da345e9182d5cc0b8cbe04d8f8916d0b1c))

## [2.5.6](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.5.5...v2.5.6) (2026-08-30)

### Bug Fixes

* prevent recent message mapping loss ([#315](https://github.com/arespawn/WhatsAppToDiscord/issues/315)) ([f91cc33](https://github.com/arespawn/WhatsAppToDiscord/commit/f91cc337e937886aaaa08ccc2edd478500571589))

## [2.5.5](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.5.4...v2.5.5) (2026-08-30)

### Bug Fixes

* prevent Discord REST stalls from blocking mappings ([#312](https://github.com/arespawn/WhatsAppToDiscord/issues/312)) ([502ccd6](https://github.com/arespawn/WhatsAppToDiscord/commit/502ccd66a0f87d4d43d6aa3d130a9b1f8122a4bd))

## [2.5.4](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.5.3...v2.5.4) (2026-08-30)

### Bug Fixes

* use compatible Discord multipart transport ([#310](https://github.com/arespawn/WhatsAppToDiscord/issues/310)) ([a582058](https://github.com/arespawn/WhatsAppToDiscord/commit/a58205873ac31c06b9779e7ac0952797e38be840))

## [2.5.3](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.5.2...v2.5.3) (2026-08-30)

### Bug Fixes

* stage WhatsApp media before Discord uploads ([#307](https://github.com/arespawn/WhatsAppToDiscord/issues/307)) ([47c0e9e](https://github.com/arespawn/WhatsAppToDiscord/commit/47c0e9e95cdb1544734e65464259af2797d49722))

## [2.5.2](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.5.1...v2.5.2) (2026-08-30)

### Bug Fixes

* avoid regex injection in release normalization ([#303](https://github.com/arespawn/WhatsAppToDiscord/issues/303)) ([79ec76f](https://github.com/arespawn/WhatsAppToDiscord/commit/79ec76f0a27787c1eafacfbf5f40956dbfad6999))
* publish portable runtime archives and stable notes ([#300](https://github.com/arespawn/WhatsAppToDiscord/issues/300)) ([42b820c](https://github.com/arespawn/WhatsAppToDiscord/commit/42b820ccaf33e9cbc4b8675d3ffb9339da4a33ef))

## [2.5.2-beta.2](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.5.2-beta.1...v2.5.2-beta.2) (2026-08-30)


### Bug Fixes

* avoid regex injection in release normalization ([#303](https://github.com/arespawn/WhatsAppToDiscord/issues/303)) ([79ec76f](https://github.com/arespawn/WhatsAppToDiscord/commit/79ec76f0a27787c1eafacfbf5f40956dbfad6999))

## [2.5.2-beta.1](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.5.1...v2.5.2-beta.1) (2026-08-30)


### Bug Fixes

* publish portable runtime archives and stable notes ([#300](https://github.com/arespawn/WhatsAppToDiscord/issues/300)) ([42b820c](https://github.com/arespawn/WhatsAppToDiscord/commit/42b820ccaf33e9cbc4b8675d3ffb9339da4a33ef))

## [2.5.1](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.5.0...v2.5.1) (2026-08-29)

### Bug Fixes

* bound graceful shutdown and watchdog exit ([#291](https://github.com/arespawn/WhatsAppToDiscord/issues/291)) ([c3c1d92](https://github.com/arespawn/WhatsAppToDiscord/commit/c3c1d92898cdba1b45cf0e19e8de4d6c9b63f6c0))
* **deps:** bump actions/download-artifact from 7.0.0 to 8.0.1 ([#275](https://github.com/arespawn/WhatsAppToDiscord/issues/275)) ([6380fbf](https://github.com/arespawn/WhatsAppToDiscord/commit/6380fbf18c5c47459bfb11f3889e1d9f4c4463f0))
* **deps:** bump actions/upload-artifact from 6.0.0 to 7.0.1 ([#274](https://github.com/arespawn/WhatsAppToDiscord/issues/274)) ([d844144](https://github.com/arespawn/WhatsAppToDiscord/commit/d844144a452086385c66dd138b6964a89df9a476))
* **deps:** refresh Biome and Sharp packages ([#288](https://github.com/arespawn/WhatsAppToDiscord/issues/288)) ([54d740a](https://github.com/arespawn/WhatsAppToDiscord/commit/54d740a753b8b37ed0acf86cf681433a1c727990))

## [2.5.1-beta.4](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.5.1-beta.3...v2.5.1-beta.4) (2026-08-29)


### Miscellaneous

* checkpoint v2.5.1-beta.4 for stable promotion ([#294](https://github.com/arespawn/WhatsAppToDiscord/issues/294)) ([c932761](https://github.com/arespawn/WhatsAppToDiscord/commit/c932761b5bfdfb9a9e392b4459215cbe02382237))

## [2.5.1-beta.3](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.5.1-beta.2...v2.5.1-beta.3) (2026-08-29)


### Bug Fixes

* bound graceful shutdown and watchdog exit ([#291](https://github.com/arespawn/WhatsAppToDiscord/issues/291)) ([c3c1d92](https://github.com/arespawn/WhatsAppToDiscord/commit/c3c1d92898cdba1b45cf0e19e8de4d6c9b63f6c0))

## [2.5.1-beta.2](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.5.1-beta.1...v2.5.1-beta.2) (2026-08-29)


### Bug Fixes

* **deps:** bump actions/download-artifact from 7.0.0 to 8.0.1 ([#275](https://github.com/arespawn/WhatsAppToDiscord/issues/275)) ([6380fbf](https://github.com/arespawn/WhatsAppToDiscord/commit/6380fbf18c5c47459bfb11f3889e1d9f4c4463f0))
* **deps:** bump actions/upload-artifact from 6.0.0 to 7.0.1 ([#274](https://github.com/arespawn/WhatsAppToDiscord/issues/274)) ([d844144](https://github.com/arespawn/WhatsAppToDiscord/commit/d844144a452086385c66dd138b6964a89df9a476))

## [2.5.1-beta.1](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.5.0...v2.5.1-beta.1) (2026-08-29)


### Bug Fixes

* **deps:** refresh Biome and Sharp packages ([#288](https://github.com/arespawn/WhatsAppToDiscord/issues/288)) ([54d740a](https://github.com/arespawn/WhatsAppToDiscord/commit/54d740a753b8b37ed0acf86cf681433a1c727990))

## [2.5.0](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.4.0...v2.5.0) (2026-08-29)

### Features

* automate stable and beta releases ([#270](https://github.com/arespawn/WhatsAppToDiscord/issues/270)) ([662316e](https://github.com/arespawn/WhatsAppToDiscord/commit/662316e6b7edaffebe25589ad04b6e0f4b8cac0f))

### Bug Fixes

* harden stable promotion automation ([#286](https://github.com/arespawn/WhatsAppToDiscord/issues/286)) ([793db34](https://github.com/arespawn/WhatsAppToDiscord/commit/793db342f0782f184696fdc763d15da10db78818))
* allow validation of draft releases ([#276](https://github.com/arespawn/WhatsAppToDiscord/issues/276)) ([cde2b5e](https://github.com/arespawn/WhatsAppToDiscord/commit/cde2b5e76d493d752414a8d8dd9776b7dfbdd77a))
* **deps:** target automated updates at next ([#280](https://github.com/arespawn/WhatsAppToDiscord/issues/280)) ([d2b2786](https://github.com/arespawn/WhatsAppToDiscord/commit/d2b27869471fb3aba459abeb35f579df889f167a))
* run recovered release jobs ([#278](https://github.com/arespawn/WhatsAppToDiscord/issues/278)) ([9fbcabf](https://github.com/arespawn/WhatsAppToDiscord/commit/9fbcabf52f368b230a8bc83fff49609db94ca79e))
* align Node support with jsdom 30 ([b49d0ae](https://github.com/arespawn/WhatsAppToDiscord/commit/b49d0aecfaba09ecbb89df7e336dfc0e4241b5a2))

### Dependencies

* bump @biomejs/biome in the npm-minor-patch group ([5913908](https://github.com/arespawn/WhatsAppToDiscord/commit/59139087905183e164f8e45c438d1cd69b52211f))
* bump jsdom from 29.1.1 to 30.0.1 ([8a5c73c](https://github.com/arespawn/WhatsAppToDiscord/commit/8a5c73c4a908ffd736db76515759e576c0e1ccfd))
* bump link-preview-js from 3.2.0 to 5.0.0 ([#265](https://github.com/arespawn/WhatsAppToDiscord/issues/265)) ([7ab176e](https://github.com/arespawn/WhatsAppToDiscord/commit/7ab176e8bfdf736129e224b3b17088f954e30ef7))
* bump the npm-minor-patch group across 1 directory with 2 updates ([244e1dc](https://github.com/arespawn/WhatsAppToDiscord/commit/244e1dcc8321a31b8ea619f5d3fd5bb4e700cb56))

### Documentation

* clarify final beta synchronization order ([#283](https://github.com/arespawn/WhatsAppToDiscord/issues/283)) ([210f38e](https://github.com/arespawn/WhatsAppToDiscord/commit/210f38e828f4f95bdd6113be852184994898da59))

## [2.5.0-beta.3](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.5.0-beta.2...v2.5.0-beta.3) (2026-08-29)


### Documentation

* clarify final beta synchronization order ([#283](https://github.com/arespawn/WhatsAppToDiscord/issues/283)) ([210f38e](https://github.com/arespawn/WhatsAppToDiscord/commit/210f38e828f4f95bdd6113be852184994898da59))

## [2.5.0-beta.2](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.5.0-beta.1...v2.5.0-beta.2) (2026-08-29)


### Bug Fixes

* allow validation of draft releases ([#276](https://github.com/arespawn/WhatsAppToDiscord/issues/276)) ([cde2b5e](https://github.com/arespawn/WhatsAppToDiscord/commit/cde2b5e76d493d752414a8d8dd9776b7dfbdd77a))
* **deps:** target automated updates at next ([#280](https://github.com/arespawn/WhatsAppToDiscord/issues/280)) ([d2b2786](https://github.com/arespawn/WhatsAppToDiscord/commit/d2b27869471fb3aba459abeb35f579df889f167a))
* run recovered release jobs ([#278](https://github.com/arespawn/WhatsAppToDiscord/issues/278)) ([9fbcabf](https://github.com/arespawn/WhatsAppToDiscord/commit/9fbcabf52f368b230a8bc83fff49609db94ca79e))

## [2.5.0-beta.1](https://github.com/arespawn/WhatsAppToDiscord/compare/v2.4.0...v2.5.0-beta.1) (2026-08-29)


### Features

* automate stable and beta releases ([#270](https://github.com/arespawn/WhatsAppToDiscord/issues/270)) ([662316e](https://github.com/arespawn/WhatsAppToDiscord/commit/662316e6b7edaffebe25589ad04b6e0f4b8cac0f))


### Bug Fixes

* align Node support with jsdom 30 ([b49d0ae](https://github.com/arespawn/WhatsAppToDiscord/commit/b49d0aecfaba09ecbb89df7e336dfc0e4241b5a2))


### Dependencies

* bump @biomejs/biome in the npm-minor-patch group ([5913908](https://github.com/arespawn/WhatsAppToDiscord/commit/59139087905183e164f8e45c438d1cd69b52211f))
* bump jsdom from 29.1.1 to 30.0.1 ([8a5c73c](https://github.com/arespawn/WhatsAppToDiscord/commit/8a5c73c4a908ffd736db76515759e576c0e1ccfd))
* bump link-preview-js from 3.2.0 to 5.0.0 ([#265](https://github.com/arespawn/WhatsAppToDiscord/issues/265)) ([7ab176e](https://github.com/arespawn/WhatsAppToDiscord/commit/7ab176e8bfdf736129e224b3b17088f954e30ef7))
* bump the npm-minor-patch group across 1 directory with 2 updates ([244e1dc](https://github.com/arespawn/WhatsAppToDiscord/commit/244e1dcc8321a31b8ea619f5d3fd5bb4e700cb56))
