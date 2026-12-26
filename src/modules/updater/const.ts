import { contentUrl } from "#config/config.ts";

/** Файл, у якому форк тримає номер своєї найновішої версії. */
export const REMOTE_VERSION_URL = `${contentUrl}/master/src/headers.json`;

// 6 hours in milliseconds
export const UPDATE_CHECK_INTERVAL = 6 * 60 * 60 * 1000;
