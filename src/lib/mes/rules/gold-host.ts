/**
 * The GOLD FLOW host on GOLD-SERVER (the owner 30.11.2026: "תתקין תוכנה ב GOLD SERVER שמסוגלת בתוכנה אחת ליהיות הגיבויים + הוואטסאפ +
 * DATABASE לתמונות ומידע נדרש + אם צריך CACHE"; public/gold-host, docs/specs/gold-server-host.md).
 *
 * GOLD_HOST_VERSION = the version the site offers. public/gold-host/version.mjs (VERSION), host-agent.ps1 ($Version) and this
 * say the same (scripts/gold-host/host.test.mjs). A host module gets it as `latest` and exits with 3 when it differs from its own;
 * the agent then downloads and swaps the whole folder.
 */
export const GOLD_HOST_VERSION = "1.3.1";
