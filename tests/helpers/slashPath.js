// Mirror Discord's already-resolved command options, including the nullable group.
export function slashPath(path) {
	const parts = path.split(" ");
	return {
		commandName: parts[0],
		options: {
			getSubcommandGroup: () => (parts.length === 3 ? parts[1] : null),
			getSubcommand: () => (parts.length > 1 ? parts.at(-1) : null),
		},
	};
}

export function emptyGuildCommands(set = async () => {}) {
	return {
		fetch: async () => new Map(),
		permissions: { fetch: async () => new Map() },
		set,
	};
}
