import { jidNormalizedUser } from "baileys";

// Validate before normalization so malformed IDs cannot become allowed users.
export const directUser = (value) =>
	typeof value === "string" &&
	/^\d+(?:_\d+)?(?::\d+)?@(?:s\.whatsapp\.net|lid)$/u.test(value)
		? jidNormalizedUser(value)
		: null;
