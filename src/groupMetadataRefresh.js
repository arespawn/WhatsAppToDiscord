// One timer per socket. Remember changes during a query or cooldown instead
// of throwing them away and leaving an invalidated roster cold.
export function createGroupRefreshScheduler({
	refreshFn,
	delayMs = 750,
	minGapMs = 30_000,
}) {
	const pending = new Map();
	const cooldown = new Map();
	let timer;
	let due = Infinity;
	let running = false;
	let generation = 0;
	let blockedUntil = 0;

	function arm() {
		if (running || !pending.size) return;
		const now = Date.now();
		let next = Infinity;
		for (const id of pending.keys()) {
			next = Math.min(next, cooldown.get(id) ?? 0);
			if (next <= now) break;
		}
		next = Math.max(now + delayMs, next, blockedUntil);
		if (next >= due) return;
		clearTimeout(timer);
		due = next;
		timer = setTimeout(flush, next - now);
		timer.unref?.();
	}

	async function flush() {
		due = Infinity;
		const now = Date.now();
		for (const [id, until] of cooldown) {
			if (until <= now) cooldown.delete(id);
		}
		const ids = [];
		let retrying = false;
		for (const [id, retry] of pending) {
			if (cooldown.has(id)) continue;
			// A truncated batch needs an individual query. Pace these too.
			if (ids.length && retry) continue;
			pending.delete(id);
			cooldown.set(id, now + minGapMs);
			ids.push(id);
			retrying = retry;
			if (retry || ids.length === 100) break;
		}
		if (!ids.length) return arm();
		const current = generation;
		running = true;
		try {
			const result = await refreshFn(ids, () => generation === current);
			if (generation !== current) return;
			if (result?.rateLimited) blockedUntil = Date.now() + 2 * minGapMs;
			if (!retrying) {
				for (const id of result?.retry ?? []) {
					if (!pending.has(id)) pending.set(id, true);
				}
			}
		} finally {
			running = false;
			arm();
		}
	}

	return {
		schedule(id) {
			if (!id) return;
			pending.set(id, false);
			arm();
		},
		clearAll() {
			generation++;
			clearTimeout(timer);
			due = Infinity;
			pending.clear();
			cooldown.clear();
			blockedUntil = 0;
		},
		_size: () => pending.size,
	};
}
