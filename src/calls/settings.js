export const callDefaults = () => ({
	enabled: false,
	access: "operators",
	users: [],
	roles: [],
});
const ids = (list) =>
	Array.isArray(list)
		? [
				...new Set(
					list.filter((id) => typeof id === "string" && /^\d{1,20}$/.test(id)),
				),
			]
		: [];
export function normalizeCalls(raw) {
	const c = raw ?? {};
	return {
		enabled: c.enabled === true,
		access: c.access === "everyone" ? "everyone" : "operators",
		users: ids(c.users),
		roles: ids(c.roles),
	};
}
