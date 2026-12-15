import fs from "node:fs";
import path from "node:path";

const retentionMs = 30 * 24 * 60 * 60 * 1000;

function inUse(dir) {
	const parent = path.dirname(dir);
	const prefix = `${path.basename(dir)}.pid-`;
	for (const file of fs.readdirSync(parent)) {
		if (!file.startsWith(prefix)) continue;
		const pid = Number(file.slice(prefix.length));
		if (!Number.isSafeInteger(pid) || pid <= 0) continue;
		try {
			process.kill(pid, 0);
			return true;
		} catch (error) {
			if (error.code !== "ESRCH") return true;
			fs.unlinkSync(path.join(parent, file));
		}
	}
	return false;
}

export function pruneRuntimeCaches(active, now = Date.now()) {
	const root = path.dirname(active);
	const prefix = `${process.platform}-${process.arch}-`;
	const candidates = [];
	for (const name of fs.readdirSync(root)) {
		if (
			!name.startsWith(prefix) ||
			!/^\d+-[a-f0-9]{64}$/u.test(name.slice(prefix.length))
		)
			continue;
		const dir = path.join(root, name);
		if (dir === active) continue;
		const stats = fs.lstatSync(dir);
		if (!stats.isDirectory()) continue;
		const file = path.join(dir, "package.json");
		if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
		const stamp = JSON.parse(fs.readFileSync(file, "utf8")).wa2dc;
		if (
			stamp?.platform === process.platform &&
			stamp.arch === process.arch &&
			stamp.packages
		)
			candidates.push({ dir, mtime: stats.mtimeMs });
	}
	// Retain the most recently used alternative even on rarely restarted hosts.
	candidates.sort((a, b) => b.mtime - a.mtime);
	for (const { dir, mtime } of candidates.slice(1)) {
		if (mtime < now - retentionMs && !inUse(dir))
			fs.rmSync(dir, { recursive: true, force: true });
	}
}

export function retainRuntime(directory) {
	const marker = `${directory}.pid-${process.pid}`;
	fs.writeFileSync(marker, "", { flag: "wx", mode: 0o600 });
	process.once("exit", () => {
		try {
			fs.unlinkSync(marker);
		} catch {}
	});
	const now = new Date();
	fs.utimesSync(directory, now, now);
	pruneRuntimeCaches(directory);
}
