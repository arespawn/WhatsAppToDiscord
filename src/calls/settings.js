export const defaultMissedText =
	"Σας ευχαριστούμε που μας καλέσατε! Λυπούμαστε που δεν προλάβαμε να απαντήσουμε. Στείλτε μας εδώ ένα γραπτό ή φωνητικό μήνυμα και θα επικοινωνήσουμε μαζί σας το συντομότερο δυνατό.\n\nThanks for calling! Sorry we missed your call. Please send us a text or voice message here and we’ll get back to you as soon as possible.";
export const callDefaults = () => ({
	enabled: false,
	access: "operators",
	users: [],
	roles: [],
	receptionist: false,
	ringSeconds: 20,
	recordSeconds: 60,
	reply: "off",
	text: defaultMissedText,
	cooldownMinutes: 60,
});
const ids = (list) =>
	Array.isArray(list)
		? [
				...new Set(
					list.filter((id) => typeof id === "string" && /^\d{1,20}$/.test(id)),
				),
			]
		: [];
const limited = (value, min, max, fallback) =>
	Number.isInteger(value) && value >= min && value <= max ? value : fallback;
export function normalizeCalls(raw) {
	const c = raw ?? {};
	return {
		enabled: c.enabled === true,
		access: c.access === "everyone" ? "everyone" : "operators",
		users: ids(c.users),
		roles: ids(c.roles),
		receptionist: c.receptionist === true,
		ringSeconds: limited(c.ringSeconds, 5, 45, 20),
		recordSeconds: limited(c.recordSeconds, 10, 180, 60),
		reply: ["text", "voice"].includes(c.reply) ? c.reply : "off",
		text:
			typeof c.text === "string" && c.text.trim() && c.text.length <= 1500
				? c.text.trim()
				: defaultMissedText,
		cooldownMinutes: limited(c.cooldownMinutes, 1, 1440, 60),
	};
}
