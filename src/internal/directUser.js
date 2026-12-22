import { jidNormalizedUser } from "baileys";

// Validate before normalization so malformed IDs cannot become allowed users.
export const directUser = (value) =>
	typeof value === "string" &&
	/^\d+(?:_\d+)?(?::\d+)?@(?:s\.whatsapp\.net|lid)$/u.test(value)
		? jidNormalizedUser(value)
		: null;

// Resolve only from the linked session, without a network lookup or a chat migration.
export async function localAlias(socket, jid) {
	const sender = directUser(jid);
	if (!sender) return null;
	const store = socket?.signalRepository?.lidMapping;
	try {
		if (sender.endsWith("@lid")) {
			const pn = directUser(await store?.getPNForLID?.(sender));
			return pn?.endsWith("@s.whatsapp.net") ? pn : null;
		}
		const lid = directUser(
			await store?.getLIDForPN?.(sender, { useUSync: false }),
		);
		return lid?.endsWith("@lid") ? lid : null;
	} catch {
		return null;
	}
}
