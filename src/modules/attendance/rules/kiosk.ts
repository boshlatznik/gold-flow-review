/**
 * The files the admin downloads for the entrance computer (ניהול → שעון נוכחות; contract CTO 8.12): kiosk.txt for the XP corner program
 * (public/attendance-kiosk/GoldFlowKiosk.exe, the same build for every kiosk) and the offline page public/attendance-kiosk/kiosk.html
 * with this kiosk's block filled. Both carry the kiosk's secret. Pure.
 */
export type KioskConfig = { id: string; secret: string; url: string; plant: string };

/** printable ASCII only (the XP program reads the file as ASCII); anything else is dropped */
export const asciiOnly = (s: string) => s.replace(/[^ -~]/g, "").trim();

/** kiosk.txt: ASCII, CRLF after every line */
export function kioskTxt(c: KioskConfig): string {
  return [`id=${c.id}`, `secret=${c.secret}`, `url=${c.url}`, `plant=${asciiOnly(c.plant)}`].map((l) => `${l}\r\n`).join("");
}

const BLOCK = /\/\*KIOSK_CONFIG\*\/[\s\S]*?\/\*END\*\//;

/** kiosk.html with its config block replaced. Values are JSON strings with every non-ASCII character escaped (ES3 reads them) */
export function fillKioskHtml(html: string, c: KioskConfig): string {
  if (!BLOCK.test(html)) throw new Error("kiosk.html has no config block");
  const q = (v: string) => JSON.stringify(v).replace(/[^ -~]|[<>&]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const body = `/*KIOSK_CONFIG*/ var KIOSK = {id:${q(c.id)},secret:${q(c.secret)},url:${q(c.url)},plant:${q(asciiOnly(c.plant))}}; /*END*/`;
  return html.replace(BLOCK, () => body);
}

/** where the other builder's files are served (static, same origin) */
export const KIOSK_HTML_PATH = "/attendance-kiosk/kiosk.html";
export const KIOSK_EXE_PATH = "/attendance-kiosk/GoldFlowKiosk.exe";

/**
 * The entrance clock served by GOLD FLOW Server (role "kiosk", the owner 13.12.2026; gold-flow-server/app/src/kiosk-page.mjs): its LAN port and
 * links. `start` is what the entrance computer opens (it falls back from GOLD SERVER to the standby by itself); `page` is the clock itself
 * on one server, with no script (Internet Explorer 8 on XP shows it as is).
 */
export const KIOSK_LAN_PORT = 8788;
/**
 * `host` = the server's LAN address when its last hello gave one (15.12: the XP could not find MAIN SERVER by name), else its name.
 * `setup` is the entrance computer's one-time setup file (time from this server, the start page at logon; app/src/entrance-setup.mjs).
 */
export const kioskLanLinks = (host: string, deviceId: string) => ({
  start: `http://${host}:${KIOSK_LAN_PORT}/start/${encodeURIComponent(deviceId)}`,
  page: `http://${host}:${KIOSK_LAN_PORT}/kiosk/${encodeURIComponent(deviceId)}`,
  setup: `http://${host}:${KIOSK_LAN_PORT}/setup/${encodeURIComponent(deviceId)}.cmd`,
});
/** the address the entrance computer should use for a clock server: its LAN IP when known, else its computer name */
export const kioskHost = (s: { computer: string; ip?: string }) => s.ip || s.computer;
