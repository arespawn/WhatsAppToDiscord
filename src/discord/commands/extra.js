import { interactiveCommands } from "./interactive.js";
import { moderationCommands } from "./moderation.js";
import { pollActions } from "./pollActions.js";

// Full command paths also identify handlers that always need private replies.
export const extraCommands = {
	...interactiveCommands,
	...moderationCommands,
	...pollActions,
};
