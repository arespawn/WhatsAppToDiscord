import { createChannels } from "./discord/channels.js";
import { media } from "./discord/media.js";
import { updatePrompts } from "./discord/updatePrompts.js";
import { createWebhooks } from "./discord/webhooks.js";
import {
	downloads,
	ensureDownloadServer,
	stopDownloadServer,
} from "./internal/downloads.js";
import { requests } from "./internal/http.js";
import { updater } from "./updater.js";
import { attachments } from "./whatsapp/attachments.js";
import { identity } from "./whatsapp/identity.js";
import { mentions } from "./whatsapp/mentions.js";
import { createMessages } from "./whatsapp/messages.js";

const discord = {};
const whatsapp = {
	...identity,
	...mentions,
	...attachments,
	...createMessages(discord),
};
Object.assign(
	discord,
	createChannels(whatsapp),
	createWebhooks(whatsapp),
	media,
	downloads,
	updatePrompts,
);
const utils = {
	updater,
	discord,
	requests,
	whatsapp,
	ensureDownloadServer,
	stopDownloadServer,
};

export default utils;
