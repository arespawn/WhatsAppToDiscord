const asLower = (value) => String(value || "").toLowerCase();
const includesHint = (text, hints) =>
	hints.some((hint) => text.includes(asLower(hint)));
const escapeRegex = (value) =>
	String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export { asLower, escapeRegex, includesHint };
