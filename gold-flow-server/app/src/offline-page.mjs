// The offline LAN page, stage 18 (offline 7a; docs/specs/gold-flow-server.md §9, §12; gold-server-host.md §8). Workers open it from a
// bookmark (http://<server>:8787) when the plant's internet is down. Logic only: the module (modules/offline.mjs) gives it the newest
// snapshot and the sign-in code's hash, and decides whether it listens at all.
//
// The new surface is kept as small as it can be:
//   • OFF unless settings.offline.lan is true (the setup's tick, the owner's own yes) AND the code's hash has arrived from the host;
//   • only a LAN peer: loopback, 10/8, 172.16/12, 192.168/16, 169.254/16, fc00::/7, fe80::/10 — any other address gets 403 (the
//     firewall rule is scoped to the local subnet too, host/src/Setup/OfflineFirewall.cs);
//   • READ ONLY: GET and HEAD of the pages, and only two POSTs, sign-in and sign-out. Nothing on the page changes anything anywhere;
//   • sign-in with the plant's offline code (never the site password), checked against a PBKDF2-SHA256 hash; 5 wrong codes from one
//     address lock it for 15 minutes, 30 from all addresses lock the page for 15 minutes; a session is a random cookie, 12 hours,
//     HttpOnly, SameSite=Strict, memory only (a restart signs everyone out);
//   • every value is HTML-escaped; no script at all; a Content-Security-Policy with default-src 'none'.
// Every page shows the snapshot's time, on screen and on paper (7a's risk: the copy can be up to 5 minutes old).
import { pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { LANGS, LANG_NAMES, RTL, t } from "./offline-text.mjs";

export const DEFAULT_PORT = 8787;
export const SESSION_MS = 12 * 3600_000;
export const LOCK_MS = 15 * 60_000;
export const FAILS_PER_ADDRESS = 5;
export const FAILS_ALL = 30;
export const STALE_MIN = 15;
const MAX_BODY = 2048;

// ── the LAN check ──
const v4 = (ip) => ip.split(".").map(Number);
/** true for a peer on the plant's own network (or this computer). Anything else is refused before any page is made */
export function isLanAddress(ip) {
  if (typeof ip !== "string") return false;
  let a = ip.trim().toLowerCase();
  if (a.startsWith("::ffff:") && isIP(a.slice(7)) === 4) a = a.slice(7);
  if (isIP(a) === 4) {
    const [p, q] = v4(a);
    return p === 10 || p === 127 || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168) || (p === 169 && q === 254);
  }
  if (isIP(a) === 6) {
    if (a === "::1") return true;
    const head = parseInt(a.split(":")[0] || "0", 16);
    return (head & 0xfe00) === 0xfc00 || (head & 0xffc0) === 0xfe80;
  }
  return false;
}

// ── the code ──
/** PBKDF2-SHA256, 32 bytes. The host makes the same hash at the setup (OfflineAccess.cs); a test holds the two equal on one vector */
export function hashCode(code, saltB64, iter) {
  return pbkdf2Sync(String(code), Buffer.from(saltB64, "base64"), iter, 32, "sha256").toString("base64");
}

/** the host's sealed value: { alg: "pbkdf2-sha256", iter, salt, hash }. null when it is not one */
export function checkAccess(v) {
  if (!v || typeof v !== "object" || v.alg !== "pbkdf2-sha256") return null;
  if (!Number.isInteger(v.iter) || v.iter < 100_000 || v.iter > 5_000_000) return null;
  if (typeof v.salt !== "string" || Buffer.from(v.salt, "base64").length < 16) return null;
  if (typeof v.hash !== "string" || Buffer.from(v.hash, "base64").length !== 32) return null;
  return { alg: v.alg, iter: v.iter, salt: v.salt, hash: v.hash };
}

export function codeMatches(code, access) {
  if (typeof code !== "string" || !/^\d{6,12}$/.test(code) || !access) return false;
  const a = Buffer.from(hashCode(code, access.salt, access.iter), "base64");
  const b = Buffer.from(access.hash, "base64");
  return a.length === b.length && timingSafeEqual(a, b);
}

// ── HTML ──
export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const pad = (n) => String(n).padStart(2, "0");
/** 08.12.2026 10:05, the plant's clock (this computer's) */
const stamp = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const ymd = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s)) ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}` : esc(s));

export const CSS = `*{box-sizing:border-box}body{margin:0;font:16px/1.45 system-ui,Segoe UI,Arial,sans-serif;background:#f6f5f2;color:#1d1d1b}
header{background:#1d1d1b;color:#fff;padding:10px 16px;display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center}header a{color:#f3c75f}
header h1{font-size:18px;margin:0;flex:1 1 auto}main{padding:16px;max-width:1100px;margin:0 auto}
.banner{background:#fff4cf;border:1px solid #e6c24d;padding:8px 12px;border-radius:6px;margin:0 0 12px}.stale{background:#ffe1dc;border-color:#d9534f}
.muted{color:#5e5e58;font-size:14px}.card{background:#fff;border:1px solid #ddd9cf;border-radius:8px;padding:12px;margin:0 0 12px;overflow-x:auto}
table{border-collapse:collapse;width:100%}th,td{text-align:start;padding:6px 8px;border-bottom:1px solid #eee;vertical-align:top}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px}.grid a{display:block;background:#fff;border:1px solid #ddd9cf;border-radius:8px;padding:10px;color:inherit;text-decoration:none}
.n{font-size:22px;font-weight:600}input,button{font:inherit;padding:8px 10px}form.inline{display:inline}.err{color:#b02a1e}
.langs a{margin-inline-end:8px}.print-only{display:none}@media print{header form,.langs,.noprint{display:none}.print-only{display:block}}`;

const SECURITY_HEADERS = {
  "content-security-policy": "default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
};

/**
 * The page as a request handler: handler(req, res). Pure enough to test with a fake request: it needs only req.method, req.url,
 * req.headers, req.socket.remoteAddress and a readable body for the POSTs.
 * @param {{ snapshot: () => any, access: () => any, now?: () => number, staleMin?: number }} deps
 */
export function createOfflinePage({ snapshot, access, now = Date.now, staleMin = STALE_MIN }) {
  const sessions = new Map();
  const fails = new Map();
  let allFails = [];

  const send = (res, status, body, type = "text/html; charset=utf-8", extra = {}) => {
    res.writeHead(status, { ...SECURITY_HEADERS, "content-type": type, ...extra });
    res.end(body);
  };
  const cookies = (req) => Object.fromEntries(String(req.headers.cookie ?? "").split(";").map((c) => c.trim().split("=")).filter((p) => p.length === 2));
  const langOf = (req, url) => {
    const q = url.searchParams.get("lang");
    if (LANGS.includes(q)) return q;
    const c = cookies(req).gf_lang;
    return LANGS.includes(c) ? c : "he";
  };
  const session = (req) => {
    const id = cookies(req).gf_off;
    if (!id || !/^[A-Za-z0-9_-]{43}$/.test(id)) return null;
    const s = sessions.get(id);
    if (!s || s.exp < now()) {
      sessions.delete(id);
      return null;
    }
    return { id, ...s };
  };
  const recent = (list) => list.filter((at) => now() - at < LOCK_MS);
  const lockedFor = (ip) => {
    allFails = recent(allFails);
    const mine = recent(fails.get(ip) ?? []);
    fails.set(ip, mine);
    const until = (list) => (list.length ? list[0] + LOCK_MS : 0);
    if (allFails.length >= FAILS_ALL) return until(allFails.slice(-FAILS_ALL));
    if (mine.length >= FAILS_PER_ADDRESS) return until(mine.slice(-FAILS_PER_ADDRESS));
    return 0;
  };

  function frame(lang, body, { signedIn = false, snap = null, path = "/" } = {}) {
    const dir = RTL.has(lang) ? "rtl" : "ltr";
    let banner = "";
    if (snap) {
      const age = Math.max(0, Math.round((now() - Date.parse(snap.pulledAt ?? snap.at)) / 60_000));
      banner = `<p class="banner${age > staleMin ? " stale" : ""}">${esc(t(lang, "copyFrom", stamp(snap.at), age))}${age > staleMin ? ` — ${esc(t(lang, "stale", staleMin))}` : ""}</p><p class="print-only muted">${esc(t(lang, "printedFrom", stamp(snap.at)))}</p>`;
    }
    const langs = LANGS.map((l) => (l === lang ? `<b>${esc(LANG_NAMES[l])}</b>` : `<a href="${esc(path)}${path.includes("?") ? "&amp;" : "?"}lang=${l}" lang="${l}">${esc(LANG_NAMES[l])}</a>`)).join(" ");
    const out = signedIn ? `<form class="inline" method="post" action="/logout"><button type="submit">${esc(t(lang, "signOut"))}</button></form>` : "";
    return `<!doctype html><html lang="${lang}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(t(lang, "title"))}</title><link rel="stylesheet" href="/style.css"></head><body><header><h1><a href="/">${esc(t(lang, "title"))}</a></h1><span class="langs" aria-label="${esc(t(lang, "lang"))}">${langs}</span>${out}</header><main>${banner}${body}</main></body></html>`;
  }

  const readBody = (req) =>
    new Promise((resolve) => {
      let data = "";
      let over = false;
      req.on("data", (c) => {
        data += c;
        if (data.length > MAX_BODY) {
          over = true;
          data = "";
        }
      });
      req.on("end", () => resolve(over ? null : data));
      req.on("error", () => resolve(null));
    });

  function loginPage(lang, msg = "") {
    return frame(
      lang,
      `<div class="card"><form method="post" action="/login"><input type="hidden" name="lang" value="${esc(lang)}"><p><label for="code">${esc(t(lang, "code"))}</label><br><input id="code" name="code" type="password" inputmode="numeric" autocomplete="off" maxlength="12" required autofocus></p><p class="muted">${esc(t(lang, "codeHint"))}</p>${msg ? `<p class="err">${esc(msg)}</p>` : ""}<button type="submit">${esc(t(lang, "signIn"))}</button></form></div><p class="muted">${esc(t(lang, "readOnly"))}</p>`,
    );
  }

  const stageName = (snap, id) => snap.stages.find((s) => s.id === id)?.name ?? id;
  const word = (lang, prefix, v) => {
    const k = `${prefix}.${v}`;
    const s = t(lang, k);
    return s === k ? esc(v) : esc(s);
  };

  function home(lang, snap) {
    const stations = snap.stages
      .map((s) => `<a href="/station?id=${encodeURIComponent(s.id)}"><span class="n">${(snap.queues[s.id] ?? []).length}</span> ${esc(t(lang, "queue"))}<br>${esc(s.name)}</a>`)
      .join("");
    const trunc = snap.truncated?.jobs ? `<p class="muted">${esc(t(lang, "truncated", snap.jobs.length))}</p>` : "";
    return `<form class="card noprint" method="get" action="/job"><label for="wo">${esc(t(lang, "search"))}</label> <input id="wo" name="wo" maxlength="40" required> <button type="submit">${esc(t(lang, "searchBtn"))}</button></form>
<h2>${esc(t(lang, "stations"))}</h2><div class="grid">${stations}</div>${trunc}
<h2><a href="/notes">${esc(t(lang, "notes"))} (${snap.notes.length})</a></h2>
<p class="muted">${esc(t(lang, "readOnly"))}</p><p class="muted">${esc(t(lang, "onlineOnly"))}</p>`;
  }

  function station(lang, snap, id) {
    const wos = snap.queues[id] ?? [];
    const byWo = new Map(snap.jobs.map((j) => [j.wo, j]));
    const rows = wos
      .map((w) => byWo.get(w))
      .filter(Boolean)
      .map((j) => `<tr><td><a href="/job?wo=${encodeURIComponent(j.wo)}">${esc(j.wo)}</a></td><td>${esc(j.customer)}</td><td>${esc(j.description)}</td><td>${esc(j.qty)}</td><td>${ymd(j.dueDate)}</td></tr>`)
      .join("");
    const head = `<tr><th>${esc(t(lang, "wo"))}</th><th>${esc(t(lang, "customer"))}</th><th>${esc(t(lang, "description"))}</th><th>${esc(t(lang, "qty"))}</th><th>${esc(t(lang, "due"))}</th></tr>`;
    return `<p class="noprint"><a href="/">${esc(t(lang, "back"))}</a></p><h2>${esc(stageName(snap, id))}</h2><div class="card">${rows ? `<table>${head}${rows}</table>` : esc(t(lang, "emptyQueue"))}</div>`;
  }

  function jobCard(lang, snap, wo) {
    const j = snap.jobs.find((x) => x.wo === wo || x.jobNo === wo);
    if (!j) return `<p class="noprint"><a href="/">${esc(t(lang, "back"))}</a></p><p class="card">${esc(t(lang, "notFound", wo))}</p>`;
    const row = (k, v) => `<tr><th>${esc(t(lang, k))}</th><td>${v}</td></tr>`;
    const route = j.steps.map((s) => `<li>${esc(stageName(snap, s.center))} — ${word(lang, "step", s.status)}</li>`).join("");
    return `<p class="noprint"><a href="/">${esc(t(lang, "back"))}</a></p><h2>${esc(t(lang, "wo"))} ${esc(j.wo)}</h2><div class="card"><table>
${row("job", esc(j.jobNo))}${row("order", esc(j.orderNo))}${row("customer", esc(j.customer))}${row("item", esc(j.itemCode))}${row("description", esc(j.description))}${row("qty", esc(j.qty))}${row("due", ymd(j.dueDate))}${row("jobType", esc(j.jobType))}${row("status", word(lang, "wo", j.status))}${row("at", esc(j.at ? stageName(snap, j.at) : "—"))}${row("details", esc(j.details).replace(/\n/g, "<br>"))}
</table></div><h3>${esc(t(lang, "route"))}</h3><div class="card"><ol>${route}</ol></div>`;
  }

  function notesPage(lang, snap) {
    const cards = snap.notes
      .map((n) => {
        const lines = n.lines.map((l) => `<tr><td>${esc(l.jobNo)}</td><td>${esc(l.itemCode)}</td><td>${esc(l.description)}</td><td>${esc(l.qty)}</td></tr>`).join("");
        return `<div class="card"><h3>${esc(t(lang, "doc"))} ${esc(n.docNo)} · ${word(lang, "note", n.status)}</h3><p>${esc(t(lang, "customer"))}: ${esc(n.customer)}<br>${esc(t(lang, "address"))}: ${esc(n.address)}<br>${esc(t(lang, "method"))}: ${word(lang, "method", n.method)}</p><table><tr><th>${esc(t(lang, "job"))}</th><th>${esc(t(lang, "item"))}</th><th>${esc(t(lang, "description"))}</th><th>${esc(t(lang, "qty"))}</th></tr>${lines}</table></div>`;
      })
      .join("");
    return `<p class="noprint"><a href="/">${esc(t(lang, "back"))}</a></p><h2>${esc(t(lang, "notes"))}</h2>${cards || `<p class="card">${esc(t(lang, "noNotes"))}</p>`}`;
  }

  return async function handle(req, res) {
    const ip = req.socket?.remoteAddress ?? "";
    if (!isLanAddress(ip)) return send(res, 403, "forbidden", "text/plain; charset=utf-8");
    let url;
    try {
      url = new URL(req.url ?? "/", "http://offline.local");
    } catch {
      return send(res, 400, "bad request", "text/plain; charset=utf-8");
    }
    const method = String(req.method ?? "GET").toUpperCase();
    const lang = langOf(req, url);
    const langCookie = url.searchParams.has("lang") && LANGS.includes(url.searchParams.get("lang")) ? { "set-cookie": `gf_lang=${lang}; Path=/; SameSite=Strict; Max-Age=31536000` } : {};
    const path = url.pathname;

    if (path === "/style.css" && (method === "GET" || method === "HEAD")) return send(res, 200, method === "HEAD" ? "" : CSS, "text/css; charset=utf-8");

    if (path === "/login" && method === "POST") {
      const wait = lockedFor(ip);
      const raw = await readBody(req);
      const form = new URLSearchParams(raw ?? "");
      const l = LANGS.includes(form.get("lang")) ? form.get("lang") : lang;
      if (wait) return send(res, 429, loginPage(l, t(l, "locked", Math.max(1, Math.ceil((wait - now()) / 60_000)))));
      const a = checkAccess(access());
      if (raw !== null && codeMatches(String(form.get("code") ?? ""), a)) {
        const id = randomBytes(32).toString("base64url");
        sessions.set(id, { exp: now() + SESSION_MS });
        for (const [k, s] of sessions) if (s.exp < now()) sessions.delete(k);
        return send(res, 303, "", "text/plain; charset=utf-8", { location: "/", "set-cookie": [`gf_off=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}`, `gf_lang=${l}; Path=/; SameSite=Strict; Max-Age=31536000`] });
      }
      fails.set(ip, [...recent(fails.get(ip) ?? []), now()]);
      allFails.push(now());
      return send(res, 401, loginPage(l, t(l, "wrongCode")));
    }
    if (path === "/logout" && method === "POST") {
      const s = session(req);
      if (s) sessions.delete(s.id);
      return send(res, 303, "", "text/plain; charset=utf-8", { location: "/login", "set-cookie": "gf_off=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0" });
    }
    if (method !== "GET" && method !== "HEAD") return send(res, 405, frame(lang, `<p class="card">${esc(t(lang, "method405"))}</p>`), undefined, { allow: "GET, HEAD" });

    const s = session(req);
    if (path === "/login") return s ? send(res, 303, "", "text/plain", { location: "/", ...langCookie }) : send(res, 200, loginPage(lang), undefined, langCookie);
    if (!s) return send(res, 303, "", "text/plain; charset=utf-8", { location: "/login", ...langCookie });

    const snap = snapshot();
    const here = `${path}${url.searchParams.get("id") ? `?id=${encodeURIComponent(url.searchParams.get("id"))}` : url.searchParams.get("wo") ? `?wo=${encodeURIComponent(url.searchParams.get("wo"))}` : ""}`;
    const page = (status, body) => send(res, status, method === "HEAD" ? "" : frame(lang, body, { signedIn: true, snap, path: here }), undefined, langCookie);
    if (!snap) return page(200, `<p class="card">${esc(t(lang, "noCopy"))}</p><p class="muted">${esc(t(lang, "onlineOnly"))}</p>`);
    if (path === "/") return page(200, home(lang, snap));
    if (path === "/station") return page(200, station(lang, snap, String(url.searchParams.get("id") ?? "").slice(0, 60)));
    if (path === "/job") return page(200, jobCard(lang, snap, String(url.searchParams.get("wo") ?? "").trim().slice(0, 40)));
    if (path === "/notes") return page(200, notesPage(lang, snap));
    return page(404, `<p class="card">${esc(t(lang, "notFoundPage"))}</p>`);
  };
}
