import { callCommands } from "../../calls/commands.js";
import { bridgeCommands } from "./bridge.js";
import { channelsCommands } from "./channels.js";
import { contactsCommands } from "./contacts.js";
import { downloadsCommands } from "./downloads.js";
import { maintenanceCommands } from "./maintenance.js";
import { newsletterAdminCommands } from "./newsletterAdmin.js";
import { newsletterMessagesCommands } from "./newsletterMessages.js";
import { newsletterSettingsCommands } from "./newsletterSettings.js";
import { pollsCommands } from "./polls.js";
import { settingsCommands } from "./settings.js";
import { setupCommands } from "./setup.js";

const commandHandlers = {
	...callCommands,
	...setupCommands,
	...newsletterSettingsCommands,
	...newsletterMessagesCommands,
	...newsletterAdminCommands,
	...pollsCommands,
	...channelsCommands,
	...contactsCommands,
	...settingsCommands,
	...downloadsCommands,
	...bridgeCommands,
	...maintenanceCommands,
	unknown: {
		register: false,
		async execute(ctx) {
			await ctx.reply("Unknown command.");
		},
	},
};

export const slashCommands = Object.entries(commandHandlers)
	.filter(([, def]) => def.register !== false)
	.map(([name, def]) => ({
		name,
		description: def.description || "No description provided.",
		options: def.options || [],
	}));

export { commandHandlers };
