// The entrance clock's LAN pages (the owner 13.12.2026: the kiosk QR moves into GOLD FLOW Server; plan items 1, 5 and 8C). Logic only: the module
// (modules/kiosk.mjs) gives it the plant's devices and the synced clock, and owns the listener.
//
//   GET /kiosk/<device id>   the clock itself: the plant's name, the time, the QR and "scan to clock in" in he / en / th / hi. NO SCRIPT
//                            at all (8C): the QR is a table drawn here by the server's synced clock, and <meta http-equiv="refresh"> loads
//                            the next one just after the next 15-second step. Internet Explorer 8 on Windows XP shows it as is.
//                            ?px=<4..30> is the size of one square in pixels (default 10: a 1024×768 screen).
//   GET /start/<device id>   the page the entrance computer opens: it shows /kiosk/<id> of the first server that answers, in the order the
//                            site gives (the first-ring server, GOLD SERVER, then the standby, MAIN SERVER), checks every 15 s, and moves
//                            back to the first one when it answers again. Its small script (ES3, for IE8) only picks a server: it has no
//                            secret and draws nothing.
//   GET /alive.gif?k=<id>    a 1×1 GIF, 200 when this server can draw that clock now, else 404: how the start page tells which server answers.
//   GET /                    the entrance computer's page (the owner 15.12.2026): per clock, a link to the start page and to the one-time setup
//   GET /setup/<id>.cmd      file (../entrance-setup.mjs): the XP takes its time from this server (then the plant's others) and opens
//   GET /undo/<id>.cmd       the start page at logon instead of GoldFlowKiosk.exe; the undo puts back what the setup saved. No secret.
//
// The surface is as small as the offline page's: LAN peers only (isLanAddress; the firewall rule is scoped to the local subnet too), GET and
// HEAD only, nothing changes anywhere, every value HTML-escaped. The device's secret never leaves this computer: the page shows only the
// code that is anyway on the screen at the entrance.
import { isLanAddress, esc } from "./offline-page.mjs";
import { isDeviceId, msToNextStep, qrTextAt, stepOf } from "./kiosk-code.mjs";
import { qrRows } from "./qr.mjs";
import { setupCmd, undoCmd } from "./entrance-setup.mjs";

export const KIOSK_PORT = 8788;
export const DEFAULT_PX = 10;
const QUIET = 4;
/** ms after the step's start at which the page asks for the next one (the browser's timer is relative: the XP clock plays no part) */
const AFTER_STEP_MS = 400;

export const SCAN = [
  ["he", "סרקו להחתמה"],
  ["en", "Scan to clock in"],
  ["th", "สแกนเพื่อลงเวลา"],
  ["hi", "स्कैन करके हाज़िरी लगाएँ"],
];
const WAITING = [
  ["he", "ממתין לנתונים מהאתר. השעון יופיע כשיהיה חיבור."],
  ["en", "Waiting for the site. The clock shows once it is reached."],
  ["th", "กำลังรอข้อมูลจากเว็บไซต์ นาฬิกาจะแสดงเมื่อเชื่อมต่อได้"],
  ["hi", "साइट का इंतज़ार है। कनेक्शन मिलते ही घड़ी दिखेगी।"],
];
const UNKNOWN = [
  ["he", "השעון הזה לא מוכר בשרת. בודקים את הקישור במסך שעון הנוכחות באתר."],
  ["en", "This clock is not known on this server. Check the link on the site's attendance clock screen."],
  ["th", "เซิร์ฟเวอร์นี้ไม่รู้จักนาฬิกานี้ ตรวจสอบลิงก์ในหน้าจอนาฬิกาลงเวลาบนเว็บไซต์"],
  ["hi", "यह घड़ी इस सर्वर पर नहीं है। साइट की हाज़िरी घड़ी स्क्रीन पर लिंक जाँचें।"],
];
const SETUP_HELP = [
  ["he", "הגדרה חד-פעמית של מחשב הכניסה: לוחצים על \"הגדרה\" ובוחרים \"הפעל\" (Run). השעה תגיע מהשרת הזה, ודף השעון ייפתח במסך מלא בכל הפעלה. מה שהשתנה נשמר קודם, ו\"ביטול\" מחזיר אותו."],
  ["en", "One-time setup of the entrance computer: click \"Setup\" and choose Run. The time then comes from this server and the clock page opens full screen at every logon. What changes is saved first; \"Undo\" puts it back."],
];
const LINKS = { start: "שעון / Clock", setup: "הגדרה / Setup", undo: "ביטול / Undo" };
const NO_SERVER = [
  ["he", "אין שרת שעונה. מנסים שוב כל 15 שניות."],
  ["en", "No server answers. Trying again every 15 seconds."],
  ["th", "ไม่มีเซิร์ฟเวอร์ตอบ ลองใหม่ทุก 15 วินาที"],
  ["hi", "कोई सर्वर जवाब नहीं दे रहा। हर 15 सेकंड में फिर कोशिश।"],
];

export const CSS = `html,body{margin:0;padding:0;height:100%;background:#fff;color:#111;font-family:Tahoma,Arial,sans-serif;text-align:center;overflow:hidden}
#plant{font-size:34px;font-weight:bold;padding-top:10px}#clock{font-size:30px;padding-top:2px}
#qr{margin:6px auto 0 auto;border-collapse:collapse;border:0;background:#fff}#qr td{padding:0;border:0;font-size:1px;line-height:1px}
#qr td.d{background:#000}#qr td.l{background:#fff}.msg{font-size:26px;font-weight:bold;padding-top:2px}
.err{color:#c00;font-size:28px;font-weight:bold;padding-top:40px}iframe{border:0;width:100%;height:100%;display:block}`;

// a 1×1 transparent GIF
const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

const pad = (n) => String(n).padStart(2, "0");
const lines = (list, cls = "msg") => list.map(([l, s]) => `<div class="${cls}" lang="${l}"${l === "he" ? ' dir="rtl"' : ""}>${esc(s)}</div>`).join("");

/**
 * The QR as table rows, one square = px pixels, with the quiet zone. Neighbouring squares of one colour share a cell (colspan), so a
 * version-5 code is a few hundred cells instead of two thousand: light for IE8.
 */
export function qrTable(rows, px) {
  const n = rows.length + 2 * QUIET;
  const quiet = "0".repeat(QUIET);
  const all = [...Array(QUIET).fill("0".repeat(n)), ...rows.map((r) => quiet + r + quiet), ...Array(QUIET).fill("0".repeat(n))];
  const out = all.map((r) => {
    let html = "";
    for (let i = 0; i < r.length; ) {
      let j = i;
      while (j < r.length && r[j] === r[i]) j++;
      const span = j - i;
      html += `<td class="${r[i] === "1" ? "d" : "l"}"${span > 1 ? ` colspan="${span}"` : ""} width="${span * px}" height="${px}"></td>`;
      i = j;
    }
    return `<tr>${html}</tr>`;
  });
  return `<table id="qr" cellspacing="0" cellpadding="0" border="0" width="${n * px}">${out.join("")}</table>`;
}

const doc = (title, head, body, lang = "he") =>
  `<!DOCTYPE html>\n<html lang="${lang}"><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"><meta http-equiv="X-UA-Compatible" content="IE=edge">${head}<title>${esc(title)}</title><link rel="stylesheet" type="text/css" href="/kiosk.css"></head><body>${body}</body></html>`;

/** the start page's script: ES3 only (IE8), no secret, it only chooses which server's /kiosk page the frame shows */
export function startScript(bases, id) {
  return `(function(){var S=${JSON.stringify(bases)},K=${JSON.stringify(id)},cur=-1,busy=false;
function frame(){return document.getElementById("f");}
function show(i){var f=frame(),m=document.getElementById("none");if(i<0){f.style.display="none";m.style.display="block";cur=-1;return;}
m.style.display="none";f.style.display="block";if(i!==cur){cur=i;f.src=S[i]+"/kiosk/"+K+location.search;}}
function probe(i){if(i>=S.length){busy=false;show(-1);return;}var img=new Image(),done=false;
var t=setTimeout(function(){if(!done){done=true;probe(i+1);}},4000);
img.onload=function(){if(!done){done=true;clearTimeout(t);busy=false;show(i);}};
img.onerror=function(){if(!done){done=true;clearTimeout(t);probe(i+1);}};
img.src=S[i]+"/alive.gif?k="+K+"&r="+(new Date()).getTime();}
function tick(){if(!busy){busy=true;probe(0);}}
tick();setInterval(tick,15000);})();`;
}

/**
 * @param {{ data: () => ({ plant: string, url: string, devices: { id: string, name: string, secret: string }[], servers: string[], hosts?: string[] } | null),
 *           now: () => number, port?: number }} deps  now() is the synced clock (the site's time); servers are LAN base URLs in order
 */
export function createKioskPage({ data, now, port = KIOSK_PORT, computer = () => "" }) {
  const headers = (type, extra = {}) => ({
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    ...extra,
  });
  const send = (res, method, status, body, type = "text/html; charset=utf-8", extra = {}) => {
    res.writeHead(status, headers(type, extra));
    res.end(method === "HEAD" ? "" : body);
  };
  // the clock page may be framed by the start page of the other server; it has no action, so framing it does nothing harmful
  const CSP_KIOSK = "default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'";
  const deviceOf = (id) => (data()?.devices ?? []).find((d) => d.id === id) ?? null;

  function clockPage(method, res, id, px) {
    const d = data();
    if (!d) return send(res, method, 503, doc("GOLD FLOW", '<meta http-equiv="refresh" content="15">', lines(WAITING, "err")), undefined, { "content-security-policy": CSP_KIOSK });
    const dev = deviceOf(id);
    if (!dev) return send(res, method, 404, doc("GOLD FLOW", '<meta http-equiv="refresh" content="60">', lines(UNKNOWN, "err")), undefined, { "content-security-policy": CSP_KIOSK });
    const ms = now();
    const rows = qrRows(qrTextAt(d.url, dev, ms));
    const refresh = Math.ceil((msToNextStep(ms) + AFTER_STEP_MS) / 1000);
    const at = new Date(ms);
    const body = `<div id="plant">${esc(d.plant)}</div><div id="clock">${pad(at.getHours())}:${pad(at.getMinutes())}</div>${qrTable(rows, px)}${lines(SCAN)}`;
    return send(res, method, 200, doc(`GOLD FLOW - ${dev.name}`, `<meta http-equiv="refresh" content="${refresh}">`, body), undefined, {
      "content-security-policy": CSP_KIOSK,
      "x-gf-step": String(stepOf(ms)),
    });
  }

  function startPage(method, res, id, host) {
    const d = data();
    const own = host ? `http://${host}` : `http://localhost:${port}`;
    const bases = [...new Set([...(d?.servers ?? []), own])];
    const body = `<iframe id="f" src="${esc(`${bases[0]}/kiosk/${id}`)}" frameborder="0" scrolling="no" title="GOLD FLOW"></iframe><div id="none" style="display:none">${lines(NO_SERVER, "err")}</div><script type="text/javascript">${startScript(bases, id)}</script>`;
    // its own small script only (a hash would be stricter, but IE8 ignores CSP anyway; the page holds no secret)
    return send(res, method, 200, doc("GOLD FLOW", "", body), undefined, {
      "content-security-policy": `default-src 'none'; style-src 'self'; script-src 'unsafe-inline'; img-src http:; frame-src http:; base-uri 'none'; form-action 'none'`,
      "x-frame-options": "DENY",
    });
  }

  /** the address the entrance computer reached this server by (an IPv4 on the LAN), else the Host header's name */
  const ownAddress = (req) => {
    const local = String(req.socket?.localAddress ?? "").replace(/^::ffff:/, "");
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(local) && local !== "127.0.0.1") return local;
    const host = String(req.headers?.host ?? "").replace(/:\d+$/, "");
    return /^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/.test(host) ? host : "";
  };

  function indexPage(method, res) {
    const d = data();
    if (!d) return send(res, method, 503, doc("GOLD FLOW", '<meta http-equiv="refresh" content="15">', lines(WAITING, "err")));
    const rows = d.devices
      .map((dev) => `<div class="msg">${esc(dev.name)}: <a href="/start/${dev.id}">${esc(LINKS.start)}</a> · <a href="/setup/${dev.id}.cmd">${esc(LINKS.setup)}</a> · <a href="/undo/${dev.id}.cmd">${esc(LINKS.undo)}</a></div>`)
      .join("");
    return send(res, method, 200, doc("GOLD FLOW", "", `<div id="plant">${esc(d.plant)}</div>${rows}<div style="font-size:18px;padding:20px">${lines(SETUP_HELP)}</div>`), undefined, {
      "content-security-policy": CSP_KIOSK,
    });
  }

  function setupFile(method, res, kind, id, req) {
    const d = data();
    const server = ownAddress(req);
    if (!d || !deviceOf(id) || !server) return send(res, method, 404, "unknown clock", "text/plain; charset=utf-8");
    const body = kind === "setup" ? setupCmd({ id, server, port, peers: d.hosts ?? [], computer: computer() }) : undoCmd({ id, server, port });
    return send(res, method, 200, body, "application/octet-stream", { "content-disposition": `attachment; filename="goldflow-entrance-${kind}.cmd"` });
  }

  return async function handle(req, res) {
    const ip = req.socket?.remoteAddress ?? "";
    if (!isLanAddress(ip)) return send(res, "GET", 403, "forbidden", "text/plain; charset=utf-8");
    const method = String(req.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") return send(res, method, 405, "method", "text/plain; charset=utf-8", { allow: "GET, HEAD" });
    let url;
    try {
      url = new URL(req.url ?? "/", "http://kiosk.local");
    } catch {
      return send(res, method, 400, "bad request", "text/plain; charset=utf-8");
    }
    const path = url.pathname.replace(/\/+$/, "");
    if (path === "/kiosk.css") return send(res, method, 200, CSS, "text/css; charset=utf-8");
    if (path === "") return indexPage(method, res);
    const f = /^\/(setup|undo)\/([a-z0-9]{10})\.cmd$/.exec(path);
    if (f) return setupFile(method, res, f[1], f[2], req);
    if (path === "/alive.gif") {
      const k = url.searchParams.get("k") ?? "";
      return isDeviceId(k) && deviceOf(k) ? send(res, method, 200, GIF, "image/gif") : send(res, method, 404, "", "text/plain; charset=utf-8");
    }
    const m = /^\/(kiosk|start)\/([a-z0-9]{10})$/.exec(path);
    if (!m) return send(res, method, 404, doc("GOLD FLOW", "", lines(UNKNOWN, "err")));
    if (m[1] === "start") {
      const host = /^[A-Za-z0-9.-]{1,80}(?::\d{1,5})?$/.test(String(req.headers?.host ?? "")) ? String(req.headers.host) : "";
      return startPage(method, res, m[2], host);
    }
    const px = Number(url.searchParams.get("px"));
    return clockPage(method, res, m[2], Number.isInteger(px) && px >= 4 && px <= 30 ? px : DEFAULT_PX);
  };
}
