// Reject unpatched builds and previews before loading configuration or state.
export function supportsNode(version) {
	const match = /^26\.(\d+)\.(\d+)$/u.exec(version);
	return Boolean(
		match &&
			(Number(match[1]) > 15 ||
				(Number(match[1]) === 15 && Number(match[2]) >= 1)),
	);
}
if (!supportsNode(process.versions.node)) {
	throw new Error(
		`WA2DC requires Node.js 26.15.1 or later in the 26.x line. Found ${process.version}.`,
	);
}
