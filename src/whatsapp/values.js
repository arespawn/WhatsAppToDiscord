const toIntegerOrNull = (value) => {
	if (typeof value === "number" && Number.isFinite(value)) {
		return Math.trunc(value);
	}
	if (typeof value === "bigint") {
		return Number(value);
	}
	if (typeof value === "string" && value.trim()) {
		const parsed = Number.parseInt(value, 10);
		if (Number.isFinite(parsed)) {
			return parsed;
		}
	}
	if (value && typeof value === "object") {
		if (typeof value.toNumber === "function") {
			try {
				const parsed = value.toNumber();
				if (Number.isFinite(parsed)) {
					return Math.trunc(parsed);
				}
			} catch {
				return null;
			}
		}
		if (typeof value.low === "number" && Number.isFinite(value.low)) {
			return Math.trunc(value.low);
		}
	}
	return null;
};

const getByteLength = (value) => {
	if (!value) return 0;
	if (Buffer.isBuffer(value)) return value.length;
	if (value instanceof Uint8Array) return value.length;
	if (typeof value === "string") return value.length;
	if (
		typeof value === "object" &&
		value?.type === "Buffer" &&
		Array.isArray(value?.data)
	) {
		return value.data.length;
	}
	return 0;
};

const toBufferIfPresent = (value) => {
	if (!value) return null;
	if (Buffer.isBuffer(value)) return value;
	if (value instanceof Uint8Array) return Buffer.from(value);
	if (
		typeof value === "object" &&
		value?.type === "Buffer" &&
		Array.isArray(value?.data)
	) {
		return Buffer.from(value.data);
	}
	if (typeof value === "string") return Buffer.from(value, "binary");
	return null;
};

export { getByteLength, toBufferIfPresent, toIntegerOrNull };
