import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { requests } from "./internal/http.js";
import { packaged } from "./packaging.js";
import {
	AUTH_STORE_MARKER,
	revertPackagedArtifactsToBackupSync,
	supportsAuthRollback,
} from "./runnerLogic.js";

import state from "./state.js";
import {
	compareVersionTags,
	getReleasePlatformKey,
	getReleaseTarget,
	parseVersionTag,
	RELEASE_VERSION_PATTERN,
	requiresUpdateManifest,
	sha256File,
	UPDATE_MANIFEST_NAME,
	UPDATE_MANIFEST_SIGNATURE_NAME,
	validateUpdateManifest,
} from "./updateManifest.js";

const releaseSortTimestamp = (release = {}) => {
	const published = Date.parse(release.published_at || "");
	if (Number.isFinite(published)) return published;
	const created = Date.parse(release.created_at || "");
	return Number.isFinite(created) ? created : 0;
};

const compareReleases = (leftRelease = {}, rightRelease = {}) => {
	const versionOrder = compareVersionTags(
		leftRelease.tag_name,
		rightRelease.tag_name,
	);
	if (versionOrder !== 0) return versionOrder;
	return releaseSortTimestamp(leftRelease) - releaseSortTimestamp(rightRelease);
};

const movePathWithCrossDeviceFallback = async (from, to) => {
	try {
		await fs.promises.rename(from, to);
		return;
	} catch (err) {
		if (err?.code !== "EXDEV") {
			throw err;
		}
	}

	await fs.promises.cp(from, to, {
		recursive: true,
		verbatimSymlinks: true,
	});
	await fs.promises.rm(from, { recursive: true, force: true });
};

const updater = {
	isNode: !packaged,

	currentExeName: process.argv0.split(/[/\\]/).pop(),

	get supportsSignedSelfUpdate() {
		return Boolean(getReleaseTarget(os.platform(), process.arch));
	},

	getCurrentExecutablePath() {
		if (typeof process.execPath === "string" && process.execPath) {
			return process.execPath;
		}
		return path.resolve(this.currentExeName);
	},

	getRuntimeSidecarPath() {
		return path.join(path.dirname(this.getCurrentExecutablePath()), "runtime");
	},

	getRuntimeArchiveName(defaultExeName) {
		return `${defaultExeName}.runtime.tar.gz`;
	},

	get channel() {
		const envChannel = process.env.WA2DC_UPDATE_CHANNEL?.toLowerCase();
		const configuredChannel = (
			state.settings?.UpdateChannel || ""
		).toLowerCase();
		const channel = configuredChannel || envChannel;
		return channel === "unstable" ? "unstable" : "stable";
	},

	async renameOldVersion() {
		const currentPath = this.getCurrentExecutablePath();
		const backupPath = `${currentPath}.oldVersion`;

		try {
			await fs.promises.access(currentPath, fs.constants.F_OK);
		} catch (err) {
			if (err.code === "ENOENT") {
				return false;
			}
			throw err;
		}

		try {
			await fs.promises.rm(backupPath, { force: true });
		} catch (err) {
			if (err.code !== "ENOENT") {
				state.logger?.warn(
					{ err },
					"Failed to remove previous backup before update.",
				);
			}
		}

		await fs.promises.rm(`${backupPath}.embedded`, { force: true });
		await fs.promises.rename(currentPath, backupPath);
		return true;
	},

	async backupRuntimeSidecar() {
		const runtimePath = this.getRuntimeSidecarPath();
		const backupPath = `${runtimePath}.oldVersion`;

		try {
			await fs.promises.access(runtimePath, fs.constants.F_OK);
		} catch (err) {
			if (err.code === "ENOENT") {
				return false;
			}
			throw err;
		}

		try {
			await fs.promises.rm(backupPath, { recursive: true, force: true });
		} catch (err) {
			if (err.code !== "ENOENT") {
				state.logger?.warn(
					{ err },
					"Failed to remove previous runtime backup before update.",
				);
			}
		}

		await fs.promises.rename(runtimePath, backupPath);
		return true;
	},

	cleanOldVersion(legacy) {
		if (
			process.env.WA2DC_KEEP_OLD_BINARY === "1" ||
			state.settings?.KeepOldBinary
		) {
			return;
		}
		const backup = `${this.getCurrentExecutablePath()}.oldVersion`;
		fs.rm(backup, { force: true }, (error) => {
			if (!error) fs.rm(`${backup}.embedded`, { force: true }, () => {});
		});
		if (legacy)
			fs.rm(
				`${this.getRuntimeSidecarPath()}.oldVersion`,
				{ recursive: true, force: true },
				() => {},
			);
	},
	async revertChanges(restoreRuntime) {
		const result = revertPackagedArtifactsToBackupSync({
			execPath: this.getCurrentExecutablePath(),
			restoreRuntime,
		});
		if (!result.success) throw result.err ?? new Error(result.reason);
	},

	async fetchLatestVersion(channel = this.channel) {
		const endpoint =
			channel === "unstable"
				? "https://api.github.com/repos/arespawn/WhatsAppToDiscord/releases?per_page=100"
				: "https://api.github.com/repos/arespawn/WhatsAppToDiscord/releases/latest";
		const response = await requests.fetchJson(endpoint);
		if ("error" in response) {
			state.logger?.error(response.error);
			return null;
		}

		const releases =
			channel === "unstable"
				? Array.isArray(response.result)
					? response.result.filter((release) => !release.draft)
					: []
				: response.result &&
						!response.result.draft &&
						!response.result.prerelease
					? [response.result]
					: [];

		if (!releases.length) {
			state.logger?.error("No releases found when checking for updates.");
			return null;
		}

		const release =
			channel === "unstable"
				? [...releases]
						.filter(
							(entry) =>
								entry.prerelease &&
								/^v\d+\.\d+\.\d+-beta\.\d+$/u.test(entry.tag_name || ""),
						)
						.sort((left, right) => compareReleases(right, left))[0] ||
					[...releases]
						.sort((left, right) => compareReleases(right, left))
						.find((entry) => !entry.prerelease)
				: releases[0];

		if (!release?.tag_name || !RELEASE_VERSION_PATTERN.test(release.tag_name)) {
			state.logger?.error("Tag name wasn't in result");
			return null;
		}

		return {
			version: release.tag_name,
			changes: release.body || "No changelog provided.",
			url: release.html_url,
			prerelease: Boolean(release.prerelease),
			channel: release.prerelease ? "unstable" : "stable",
		};
	},

	get defaultExeName() {
		return getReleaseTarget(os.platform(), process.arch)?.executableName || "";
	},

	buildDownloadUrl(versionTag, name) {
		if (!versionTag || versionTag === "latest") {
			return `https://github.com/arespawn/WhatsAppToDiscord/releases/latest/download/${name}`;
		}
		return `https://github.com/arespawn/WhatsAppToDiscord/releases/download/${versionTag}/${name}`;
	},

	getChannelForVersion(versionTag) {
		return parseVersionTag(versionTag)?.prerelease.length
			? "unstable"
			: "stable";
	},

	async downloadReleaseAsset(name, targetPath, versionTag) {
		return requests.downloadFile(
			targetPath,
			this.buildDownloadUrl(versionTag, name),
		);
	},

	async fetchReleaseAsset(name, versionTag) {
		return requests.fetchBuffer(this.buildDownloadUrl(versionTag, name));
	},

	validateBufferSignature(signature, payload) {
		return crypto.verify("RSA-SHA256", payload, this.publicKey, signature);
	},

	async fetchVerifiedUpdateManifest(versionTag, channel) {
		const manifestResponse = await this.fetchReleaseAsset(
			UPDATE_MANIFEST_NAME,
			versionTag,
		);
		if ("error" in manifestResponse) {
			throw new Error("update_manifest_download_failed", {
				cause: manifestResponse.error,
			});
		}
		const signatureResponse = await this.fetchReleaseAsset(
			UPDATE_MANIFEST_SIGNATURE_NAME,
			versionTag,
		);
		if ("error" in signatureResponse) {
			throw new Error("update_manifest_signature_missing", {
				cause: signatureResponse.error,
			});
		}
		if (
			!this.validateBufferSignature(
				signatureResponse.result,
				manifestResponse.result,
			)
		) {
			throw new Error("update_manifest_signature_invalid");
		}

		let manifest;
		try {
			manifest = JSON.parse(manifestResponse.result.toString("utf8"));
		} catch (err) {
			throw new Error("update_manifest_json_invalid", { cause: err });
		}
		const selected = validateUpdateManifest(manifest, {
			version: versionTag,
			channel,
			platform: os.platform(),
			arch: process.arch,
		});
		return { manifest, selected };
	},

	async resolveReleaseAssetPlan(versionTag, channel) {
		const target = getReleaseTarget(os.platform(), process.arch);
		if (!target) {
			throw new Error(
				`unsupported_update_platform:${getReleasePlatformKey(os.platform(), process.arch)}`,
			);
		}
		if (requiresUpdateManifest(versionTag)) {
			const { selected } = await this.fetchVerifiedUpdateManifest(
				versionTag,
				channel,
			);
			return selected;
		}

		const executableName = target.executableName;
		const runtimeName = this.getRuntimeArchiveName(executableName);
		return {
			executable: {
				name: executableName,
				signature: `${executableName}.sig`,
			},
			runtime: {
				name: runtimeName,
				signature: `${runtimeName}.sig`,
			},
		};
	},

	async validateStagedAsset(filePath, descriptor, versionTag) {
		const stats = await fs.promises.stat(filePath);
		if (!stats.isFile() || stats.size <= 0) {
			throw new Error(`release_asset_empty:${descriptor.name}`);
		}
		if (descriptor.size != null && stats.size !== descriptor.size) {
			throw new Error(`release_asset_size_mismatch:${descriptor.name}`);
		}
		if (
			descriptor.sha256 &&
			(await sha256File(filePath)) !== descriptor.sha256
		) {
			throw new Error(`release_asset_hash_mismatch:${descriptor.name}`);
		}
		const signature = await this.fetchReleaseAsset(
			descriptor.signature,
			versionTag,
		);
		if ("error" in signature) {
			throw new Error(`release_asset_signature_missing:${descriptor.name}`, {
				cause: signature.error,
			});
		}
		if (!this.validateSignature(signature.result, filePath)) {
			throw new Error(`release_asset_signature_invalid:${descriptor.name}`);
		}
	},

	async stageReleaseArtifacts(
		versionTag,
		{ channel = this.getChannelForVersion(versionTag) } = {},
	) {
		const plan = await this.resolveReleaseAssetPlan(versionTag, channel);
		const directory = await fs.promises.mkdtemp(
			path.join(os.tmpdir(), "wa2dc-update-stage-"),
		);
		await fs.promises.chmod(directory, 0o700);
		const staged = {
			directory,
			executablePath: null,
			runtimeArchivePath: null,
		};
		try {
			const descriptors =
				plan.runtimeMode === "embedded"
					? [plan.executable]
					: [plan.executable, plan.runtime];
			for (const descriptor of descriptors) {
				const filePath = path.join(directory, descriptor.name);
				const downloaded = await this.downloadReleaseAsset(
					descriptor.name,
					filePath,
					versionTag,
				);
				if (!downloaded) {
					throw new Error(`release_asset_download_failed:${descriptor.name}`);
				}
				await this.validateStagedAsset(filePath, descriptor, versionTag);
				if (descriptor === plan.executable) staged.executablePath = filePath;
				if (descriptor === plan.runtime) staged.runtimeArchivePath = filePath;
			}
			return staged;
		} catch (err) {
			await fs.promises.rm(directory, { recursive: true, force: true });
			throw err;
		}
	},

	async installRuntimeArchive(
		archivePath,
		runtimePath = this.getRuntimeSidecarPath(),
	) {
		const tempRoot = await fs.promises.mkdtemp(
			path.join(os.tmpdir(), "wa2dc-runtime-install-"),
		);
		try {
			const tar = await import("tar");
			await tar.extract({
				cwd: tempRoot,
				file: archivePath,
				strict: true,
			});
			const extractedRuntimePath = path.join(tempRoot, "runtime");
			await fs.promises.access(
				path.join(extractedRuntimePath, "package.json"),
				fs.constants.F_OK,
			);
			await fs.promises.mkdir(path.dirname(runtimePath), { recursive: true });
			await fs.promises.rm(runtimePath, { recursive: true, force: true });
			await movePathWithCrossDeviceFallback(extractedRuntimePath, runtimePath);
		} finally {
			await fs.promises.rm(tempRoot, { recursive: true, force: true });
		}
	},

	validateSignature(signature, name) {
		return crypto.verify(
			"RSA-SHA256",
			fs.readFileSync(name),
			this.publicKey,
			signature,
		);
	},

	async update(
		targetVersion = state.updateInfo?.version,
		{
			channel = state.updateInfo?.channel ||
				this.getChannelForVersion(targetVersion),
		} = {},
	) {
		if (this.isNode) {
			state.logger?.info(
				"Self-update is only available for packaged binaries.",
			);
			return false;
		}
		if (!this.supportsSignedSelfUpdate) {
			state.logger?.info(
				"Self-update is disabled on this platform (missing signed release artifacts).",
			);
			return false;
		}

		if (!RELEASE_VERSION_PATTERN.test(targetVersion || "")) {
			state.logger?.error("The requested update version is invalid.");
			return false;
		}
		if (channel !== this.getChannelForVersion(targetVersion)) {
			state.logger?.error(
				"The requested update channel does not match its version.",
			);
			return false;
		}
		if (
			parseVersionTag(state.version) &&
			compareVersionTags(targetVersion, state.version) <= 0
		) {
			state.logger?.info(
				"The requested update is not newer than this installation.",
			);
			return false;
		}

		let staged;
		try {
			staged = await this.stageReleaseArtifacts(targetVersion, { channel });
		} catch (err) {
			state.logger?.error(
				{ err },
				"Failed to download and verify the requested update.",
			);
			return false;
		}

		const currExePath = this.getCurrentExecutablePath();
		let executableBackedUp = false;
		let restoreRuntime = false;
		const legacy = Boolean(staged.runtimeArchivePath);
		try {
			executableBackedUp = await this.renameOldVersion();
			if (!executableBackedUp) {
				throw new Error("current_executable_missing");
			}
			const marker = `${currExePath}.oldVersion.embedded`;
			if (legacy) {
				restoreRuntime = await this.backupRuntimeSidecar();
			} else {
				await fs.promises.writeFile(marker, AUTH_STORE_MARKER, {
					flag: "wx",
					mode: 0o600,
				});
			}
			await movePathWithCrossDeviceFallback(staged.executablePath, currExePath);
			if (os.platform() !== "win32") {
				await fs.promises.chmod(currExePath, 0o755);
			}
			if (legacy) await this.installRuntimeArchive(staged.runtimeArchivePath);
		} catch (err) {
			state.logger?.error(
				{ err },
				"Failed to install the verified update. Reverting back.",
			);
			if (executableBackedUp) {
				await this.revertChanges(restoreRuntime).catch((revertErr) =>
					state.logger?.error({ err: revertErr }, "Update rollback failed."),
				);
			}
			return false;
		} finally {
			await fs.promises
				.rm(staged.directory, { recursive: true, force: true })
				.catch(() => {});
		}
		this.cleanOldVersion(restoreRuntime);
		return true;
	},

	async hasBackup() {
		const candidates = [`${this.getCurrentExecutablePath()}.oldVersion`];
		for (const backupPath of candidates) {
			try {
				await fs.promises.access(backupPath, fs.constants.F_OK);
				return supportsAuthRollback(backupPath);
			} catch (err) {
				void err;
			}
		}
		return false;
	},

	async rollback() {
		if (this.isNode) {
			return { success: false, reason: "node" };
		}

		const hasBackup = await this.hasBackup();
		if (!hasBackup) {
			return { success: false, reason: "no-backup" };
		}

		try {
			await this.revertChanges();
			return { success: true };
		} catch (err) {
			state.logger?.error({ err }, "Rollback failed.");
			return { success: false, reason: "error" };
		}
	},

	async run(currVer, { prompt = process.stdin.isTTY } = {}) {
		if (
			process.argv.some((arg) => ["--skip-update", "-su"].includes(arg)) ||
			process.env.WA2DC_SKIP_UPDATE === "1"
		) {
			state.logger?.info("Skipping update due to configuration.");
			state.updateInfo = null;
			return;
		}

		const channel = this.channel;
		const canSelfUpdate = !this.isNode && this.supportsSignedSelfUpdate;

		if (canSelfUpdate) this.cleanOldVersion();
		const newVer = await this.fetchLatestVersion(channel);
		if (newVer === null) {
			state.logger?.error("Something went wrong with auto-update.");
			state.updateInfo = null;
			return;
		}

		if (compareVersionTags(newVer.version, currVer) <= 0) {
			state.updateInfo = null;
			return;
		}

		state.updateInfo = { currVer, ...newVer, canSelfUpdate };

		if (!prompt || !canSelfUpdate) {
			return;
		}

		const answer = (
			await ui.input(
				`A new ${channel} version is available ${currVer} -> ${newVer.version}. Changelog: ${newVer.changes}\nDo you want to update? (Y/N) `,
			)
		).toLowerCase();
		if (answer !== "y") {
			state.logger?.info("Skipping update.");
			return;
		}

		state.logger?.info("Please wait as the bot downloads the new version.");
		const exeName = await updater.update(newVer.version);
		if (exeName) {
			await ui.input(
				`Updated WA2DC. Hit enter to exit and run ${this.currentExeName}.`,
			);
			process.exit();
		}
	},

	formatUpdateMessage(updateInfo) {
		if (!updateInfo) {
			return "";
		}

		const maxLength = 2000;
		const channel = updateInfo.channel || "stable";
		const header = `A new ${channel} version is available ${updateInfo.currVer} -> ${updateInfo.version}.`;
		const urlLine = updateInfo.url ? `See ${updateInfo.url}` : null;
		const footer = updateInfo.canSelfUpdate
			? "Use /update apply or the buttons below to install, or /update skip to ignore."
			: "This installation or platform cannot self-update. Pull the new image or install a supported release binary manually, then restart. Use Skip Update to dismiss this reminder.";

		const rawChanges =
			typeof updateInfo.changes === "string"
				? updateInfo.changes
				: String(updateInfo.changes ?? "");
		const changes =
			(rawChanges || "No changelog provided.")
				.replace(/\r\n/g, "\n")
				.replace(/\r/g, "")
				.trim() || "No changelog provided.";

		const prefixLines = [header, urlLine].filter(Boolean);
		const prefix = `${prefixLines.join("\n")}\nChangelog: `;
		const suffix = `\n${footer}`;
		const available = maxLength - prefix.length - suffix.length;

		if (available <= 0) {
			return prefixLines.concat(footer).join("\n").slice(0, maxLength);
		}

		let snippet = changes;
		if (snippet.length > available) {
			const ellipsis = "...";
			if (available <= ellipsis.length) {
				snippet = snippet.slice(0, available);
			} else {
				const sliceLength = available - ellipsis.length;
				snippet = `${snippet.slice(0, sliceLength)}${ellipsis}`;
			}
		}

		return `${prefix}${snippet}${suffix}`;
	},

	publicKey:
		"-----BEGIN PUBLIC KEY-----\n" +
		"MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEA9Vu9wa838q/QI6WDxroy\n" +
		"HEGDaZelRrI1GUxxLAoBcU0RTIxqIWTI7DC04DIYbuukpEokBhHZTQMknY7mjONk\n" +
		"M1GftYPdZGoKMOUL4F0K7jV4axS8dNze81IbS8hkG4UwQTn8z0bQQF6/v+qd/tbG\n" +
		"ECH2OVpbU9jKBOSr3YviN8f1RNpJVmcgOPd5W8SFhN4ImVUtWtRXN6Nwv6EbYvKV\n" +
		"nZAbREwYV7wvgZlJZka9onMtER0Ac1tYLK1Syf29Lp+zMWOAjMOHBzmT/MhePmtS\n" +
		"TqZVOpMo2OQzO9LuHv3sh06L6qCSOCEqImnq1/hHnklnmn/HMVCXnF537Ejggtlt\n" +
		"BVdXGz+qNh88p0NfGqRP2d4JZ+doGA4pxLE9cJp6/429d4osrAisGywF1Z1R1Tt7\n" +
		"SAYeeFyn8glp1+9lcb5f+S2HglGafrnxIwyujH269FrZ8d2oYIhfspkZjtB5is99\n" +
		"aR9HnXMbXuZw+uGJUsDQoDzxJN0tvvnJ5HcuK8NAxBfczY2q93mW2i1x+CHS+x+g\n" +
		"T9+NOegwshfnYnHBkiz/cqEgMQNZnhacOnTi29zLxHRsREWi143ZPogZJ3uS8GX7\n" +
		"PYgM2agSkkVbEkSwij2n56fRA1jo+l5833mtKU1HWGufptC3bErKvfH22JwE1q4q\n" +
		"CDO3JpgAt8wj2RU7n2MOPMkCAwEAAQ==\n" +
		"-----END PUBLIC KEY-----",
};

const ui = {
	async input(query) {
		return new Promise((resolve) => {
			const rl = readline.createInterface({
				input: process.stdin,
				output: process.stdout,
			});
			rl.question(query, (answer) => {
				resolve(answer);
				rl.close();
			});
		});
	},
};

export { updater };
