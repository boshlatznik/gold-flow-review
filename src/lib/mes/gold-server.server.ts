/**
 * GOLD FLOW Server, צד האתר (server-only). docs/specs/gold-flow-server.md §3, §5a, §7, §9. כתובות תחת /api/server/:
 *
 *   POST pair            { code, publicKey, computer, os, version, roles? }   בלי טוקן. קוד חד-פעמי מניהול ← שרתים (8 תווים, רבע שעה)
 *                        → { serverId, plantName, supplierName?, kind, profile, suggestedModules }
 *   POST token           { serverId }                                → { nonce }      (שלב א)
 *                        { serverId, nonce, signature }              → { token, expiresIn } (שלב ב: החתימה במפתח המכשיר)
 *   POST hello           { version, roles, modules, status, computer } → מודולים מותרים, latest, פקודות ממתינות. כל 15 דקות, ומיד בשינוי
 *   POST command-result  { id, ok, result }
 *   POST event           { kind, detail }   רק SERVER_REPORTED_EVENTS
 *   GET  files           ?cursor= | ?path= | ?export=<טבלה>&after=   קריאה בלבד: רשימת קבצי ה־Blob, קובץ אחד, שורות לייצוא (gold-server-files.server.ts)
 *   GET  offline         קריאה בלבד: תמונת הפקעות, התורים ותעודות היום לדף הלא מקוון (שלב 18, gold-server-offline.server.ts)
 *   GET  release/<v>     פרטי הגרסה (כתובת המניפסט וה־sha256 שלו). האמון הוא בחתימת המניפסט (שלב 4), לא בתשובה הזו
 *   POST releases        { manifestUrl, manifest, signature }  בלי טוקן: רק server-release.yml שולח. נרשם רק מניפסט שחתום במפתח השחרור
 *                        (rules/gold-server-release.ts RELEASE_PUBLIC_KEY), וכל עוד המפתח לא הוגדר ("none") — 503, שום שחרור
 *
 * • בלי GOLD_SERVER_TOKEN_SECRET (או קצר מ־32): כל הכתובות 503 ואי אפשר ליצור קוד. נכשל סגור.
 * • באתר נשמרים רק: HMAC של הקוד, המפתח הציבורי של המכשיר, וגיבוב של כתובת ה־IP. הטוקן לא נשמר בכלל (HMAC חתום, שעה).
 * • nonce חד-פעמי: הזמן שבו הוצא נשמר ב־servers.token_nonce_at בעדכון מותנה, כך שאותו nonce (או ישן ממנו) לא מתקבל פעמיים.
 * • ניתוק: revoked_at. כל בקשה קוראת את השורה, כך שהטוקן נדחה מיד (המפרט: תוך 60 שניות).
 * • אין כאן שום כתובת שגורמת לשרת להריץ קוד: הפקודות הן רשימה סגורה (rules/gold-server.ts SERVER_VERBS, וגם check במסד).
 */
import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify as cryptoVerify } from "node:crypto";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import {
  NONCE_TTL_S,
  PAIR_CODE_MINUTES,
  PAIR_FAILS_PER_HOUR,
  PAIR_TRIES_PER_CODE,
  PAIR_TRIES_PER_IP_HOUR,
  SERVER_POLL_SECONDS,
  SERVER_REPORTED_EVENTS,
  TOKEN_TTL_S,
  backupParity,
  checkCommand,
  cleanBackupReport,
  codeFromBytes,
  formatServerCode,
  isProfile,
  kindOfProfile,
  modulesFor,
  normalizeServerCode,
  releaseFor,
  rolesFor,
  serverMayCall,
  checkPrinterDiscovery,
  printerFindings,
  type PrinterFinding,
  statusSummary,
  suggestedModules,
  type ReleaseRow,
  type ServerKind,
  type ServerModule,
  type ServerProfile,
  type FirstRing,
  type ServerView,
} from "@/lib/mes/rules/gold-server";
import { paritySummary } from "@/lib/mes/rules/hash-parity";
import { handleServerFiles } from "@/lib/mes/gold-server-files.server";
import { handleServerOffline } from "@/lib/mes/gold-server-offline.server";
import { handleServerAdkanit } from "@/lib/mes/gold-server-adkanit.server";
import { handleServerLumen } from "@/lib/mes/gold-server-lumen.server";
import { handleServerKiosks } from "@/lib/mes/gold-server-kiosk.server";
import { RELEASE_PUBLIC_KEYS, checkManifestFields, checkManifestUrl, installerUrls, type ServerDownload } from "@/lib/mes/rules/gold-server-release";

export type { ServerView };

// ── הסוד ──
/** הסוד של האתר לטוקנים ולגיבוב הקודים. חסר או קצר: null, וכל המנגנון סגור */
export function tokenSecret(): string | null {
  const s = process.env.GOLD_SERVER_TOKEN_SECRET?.trim();
  return s && s.length >= 32 ? s : null;
}
export const serversConfigured = () => tokenSecret() !== null;

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const mac = (secret: string, label: string, data: string) => createHmac("sha256", secret).update(`${label}\n${data}`).digest();
const sameBytes = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

export const codeHash = (secret: string, code: string) => mac(secret, "gfs-pair", code).toString("hex");
const ipHashOf = (secret: string, ip: string) => (ip ? mac(secret, "gfs-ip", ip).toString("hex").slice(0, 32) : "");

// ── טוקן הגישה: gfs_<payload>.<mac> ──
export type ServerClaims = { sid: string; pid: string; prt: string; kind: ServerKind; exp: number };

export function signToken(secret: string, c: ServerClaims): string {
  const payload = b64u(JSON.stringify({ v: 1, sid: c.sid, pid: c.pid, prt: c.prt, kind: c.kind, exp: c.exp }));
  return `gfs_${payload}.${b64u(mac(secret, "gfs-token", payload))}`;
}

export function verifyToken(secret: string, token: string, now: Date): ServerClaims | null {
  const m = /^gfs_([A-Za-z0-9_-]{10,600})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!m) return null;
  if (!sameBytes(Buffer.from(m[2]!, "base64url"), mac(secret, "gfs-token", m[1]!))) return null;
  try {
    const p = JSON.parse(Buffer.from(m[1]!, "base64url").toString("utf8")) as Record<string, unknown>;
    if (p.v !== 1 || typeof p.sid !== "string" || typeof p.pid !== "string" || typeof p.prt !== "string" || (p.kind !== "plant" && p.kind !== "supplier") || typeof p.exp !== "number") return null;
    if (p.exp * 1000 <= now.getTime()) return null;
    // ספק בלי ספק, או מפעל עם ספק: לא תקין
    if ((p.kind === "supplier") !== (p.prt !== "")) return null;
    return { sid: p.sid, pid: p.pid, prt: p.prt, kind: p.kind, exp: p.exp };
  } catch {
    return null;
  }
}

// ── nonce: <serverId>.<issuedMs>.<random>.<mac>, בלי טבלה ──
export function makeNonce(secret: string, serverId: string, now: Date): string {
  const body = `${b64u(serverId)}.${now.getTime()}.${randomBytes(12).toString("hex")}`;
  return `${body}.${b64u(mac(secret, "gfs-nonce", body))}`;
}

function readNonce(secret: string, nonce: string, serverId: string, now: Date): Date | null {
  const m = /^([A-Za-z0-9_-]{1,200})\.(\d{10,15})\.([0-9a-f]{24})\.([A-Za-z0-9_-]{43})$/.exec(nonce);
  if (!m) return null;
  if (!sameBytes(Buffer.from(m[4]!, "base64url"), mac(secret, "gfs-nonce", `${m[1]}.${m[2]}.${m[3]}`))) return null;
  if (Buffer.from(m[1]!, "base64url").toString("utf8") !== serverId) return null;
  const issued = Number(m[2]);
  const age = now.getTime() - issued;
  if (age < -5_000 || age > NONCE_TTL_S * 1000) return null;
  return new Date(issued);
}

/** מה שהמכשיר חותם: תווית קבועה, מזהה השרת וה־nonce, UTF-8, ‏SHA-256 */
export const tokenMessage = (serverId: string, nonce: string) => Buffer.from(`gold-flow-server/token\n${serverId}\n${nonce}`, "utf8");

/** מפתח ציבורי ECDSA P-256 בפורמט SPKI (base64 או PEM). אחר: null */
export function parsePublicKey(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 2000) return null;
  const b64 = input.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]+=*$/.test(b64)) return null;
  try {
    const key = createPublicKey({ key: Buffer.from(b64, "base64"), format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return null;
    return key.export({ format: "der", type: "spki" }).toString("base64");
  } catch {
    return null;
  }
}

/** חתימת המכשיר: IEEE P1363 (r‖s, 64 בתים, כמו ש־CNG מחזיר) או DER */
export function verifyDeviceSignature(publicKeyB64: string, message: Buffer, signatureB64: unknown): boolean {
  if (typeof signatureB64 !== "string" || signatureB64.length > 200) return false;
  try {
    const key = createPublicKey({ key: Buffer.from(publicKeyB64, "base64"), format: "der", type: "spki" });
    const sig = Buffer.from(signatureB64, "base64");
    return cryptoVerify("sha256", message, { key, dsaEncoding: sig.length === 64 ? "ieee-p1363" : "der" }, sig);
  } catch {
    return false;
  }
}

// ── עזרים ──
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\p{Cc}/gu, " ").trim().slice(0, max) : "");
const bearer = (request: Request) => (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
const clientIp = (request: Request) => ((request.headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || request.headers.get("x-real-ip")?.trim() || "").slice(0, 60);
/** jsonb מהשרת: אובייקט בלבד, עד 8KB. גדול מזה — רק הסימון */
function boundedJson(v: unknown, max = 8000): string {
  if (!v || typeof v !== "object" || Array.isArray(v)) return "{}";
  const s = JSON.stringify(v);
  return s.length <= max ? s : JSON.stringify({ truncated: true, size: s.length });
}

async function event(sql: Sql, kind: string, o: { serverId?: string | null; plantId?: string | null; detail?: Record<string, unknown> }, now: Date) {
  await sql`
    insert into server_events (id, server_id, plant_id, at, kind, detail)
    values (${crypto.randomUUID()}, ${o.serverId ?? null}, ${o.plantId ?? null}, ${now.toISOString()}::timestamptz, ${kind}, ${JSON.stringify(o.detail ?? {}).slice(0, 4000)}::jsonb)
  `;
}

type ServerRow = {
  id: string;
  plant_id: string;
  partner_id: string;
  kind: ServerKind;
  name: string;
  public_key: string;
  revoked_at: string | null;
  ring: "first" | "main";
  pinned_version: string;
  version: string;
  modules: unknown;
  profile: string | null;
};
const serverRow = async (sql: Sql, id: string) =>
  (await sql<ServerRow>`select id, plant_id, partner_id, kind, name, public_key, to_json(revoked_at)#>>'{}' as revoked_at, ring, pinned_version, version, modules, profile from servers where id = ${id}`)[0];

// ── pair ──
async function pair(sql: Sql, secret: string, request: Request, input: Record<string, unknown>, now: Date): Promise<Response> {
  const ip = ipHashOf(secret, clientIp(request));
  const hourAgo = new Date(now.getTime() - 3600_000).toISOString();
  const [counts] = await sql<{ by_ip: number; fails: number }>`
    select
      count(*) filter (where ${ip}::text <> '' and detail->>'ip' = ${ip}::text)::int as by_ip,
      count(*) filter (where kind = 'pair_refused')::int as fails
    from server_events where kind in ('paired', 'pair_refused') and at > ${hourAgo}::timestamptz
  `;
  // מעבר למגבלה: לא נרשם עוד אירוע (ניסיונות חוזרים לא מנפחים את הטבלה)
  if ((counts?.by_ip ?? 0) >= PAIR_TRIES_PER_IP_HOUR || (counts?.fails ?? 0) >= PAIR_FAILS_PER_HOUR) return json({ ok: false, error: "too many attempts" }, 429);
  const refuse = async (reason: string, plantId: string | null = null) => {
    await event(sql, "pair_refused", { plantId, detail: { ip, reason } }, now);
    // אותה תשובה לקוד שלא קיים, שנוצל או שפג: לא מגלים איזה מהם
    return json({ ok: false, error: "invalid or expired code" }, 400);
  };
  const code = normalizeServerCode(input.code);
  if (!code) return refuse("format");
  const publicKey = parsePublicKey(input.publicKey);
  const out = await withTransaction(async (tx) => {
    const row = (
      await tx<{ id: string; plant_id: string; partner_id: string; profile: string; name: string; created_by: string; used: boolean; fresh: boolean; tries: number }>`
        select id, plant_id, partner_id, profile, name, created_by, used_at is not null as used, expires_at > ${now.toISOString()}::timestamptz as fresh, tries
        from server_pair_codes where code_hash = ${codeHash(secret, code)} for update
      `
    )[0];
    if (!row) return { refused: "code" as const, plantId: null as string | null };
    if (row.used || !row.fresh) return { refused: row.used ? ("used" as const) : ("expired" as const), plantId: row.plant_id };
    if (!publicKey || !isProfile(row.profile)) {
      // קוד נכון עם מפתח פגום: עוד ניסיון. בחמישי הקוד נשרף
      const tries = row.tries + 1;
      await tx`update server_pair_codes set tries = ${tries}, expires_at = case when ${tries >= PAIR_TRIES_PER_CODE}::boolean then ${now.toISOString()}::timestamptz else expires_at end where id = ${row.id}`;
      return { refused: "key" as const, plantId: row.plant_id };
    }
    const profile = row.profile as ServerProfile;
    const kind = kindOfProfile(profile);
    const plant = (await tx<{ name: string }>`select name from plants where id = ${row.plant_id}`)[0];
    let supplierName: string | undefined;
    if (kind === "supplier") {
      const partner = (await tx<{ name: string }>`select name from partners where id = ${row.partner_id} and plant_id = ${row.plant_id} and role in ('supplier', 'both')`)[0];
      if (!partner) return { refused: "partner" as const, plantId: row.plant_id };
      supplierName = partner.name;
    }
    const serverId = crypto.randomUUID();
    const roles = rolesFor(kind, input.roles);
    await tx`
      insert into servers (id, plant_id, partner_id, kind, name, computer, os, profile, roles, modules, public_key, key_alg, paired_at, paired_by, version, ring)
      values (${serverId}, ${row.plant_id}, ${kind === "supplier" ? row.partner_id : ""}, ${kind}, ${row.name || text(input.computer, 60)}, ${text(input.computer, 60)}, ${text(input.os, 80)},
              ${profile}, ${JSON.stringify(roles)}::jsonb, '[]'::jsonb, ${publicKey}, 'ecdsa-p256', ${now.toISOString()}::timestamptz, ${row.created_by}, ${text(input.version, 20)},
              ${profile === "gold-server" ? "first" : "main"})
    `;
    await tx`update server_pair_codes set used_at = ${now.toISOString()}::timestamptz, server_id = ${serverId} where id = ${row.id}`;
    await event(tx, "paired", { serverId, plantId: row.plant_id, detail: { ip, profile, kind } }, now);
    return { serverId, plantName: plant?.name ?? "", supplierName, kind, profile };
  });
  if ("refused" in out) return refuse(String(out.refused), out.plantId ?? null);
  return json({ ok: true, serverId: out.serverId, plantName: out.plantName, ...(out.supplierName ? { supplierName: out.supplierName } : {}), kind: out.kind, profile: out.profile, suggestedModules: suggestedModules(out.profile) });
}

// ── token ──
export const TOKEN_REFUSALS_LOGGED = 60;
async function token(sql: Sql, secret: string, input: Record<string, unknown>, now: Date): Promise<Response> {
  const serverId = text(input.serverId, 60);
  const server = serverId ? await serverRow(sql, serverId) : undefined;
  if (!server) return json({ ok: false, error: "unknown server" }, 401);
  const refused = async (reason: string) => {
    // anyone who knows a server id can send bad signatures: the audit keeps at most TOKEN_REFUSALS_LOGGED per server per hour
    const [logged] = await sql<{ n: number }>`select count(*)::int as n from server_events where server_id = ${serverId} and plant_id = ${server.plant_id} and kind = 'token_refused' and at > ${new Date(now.getTime() - 3600_000).toISOString()}::timestamptz`;
    if ((logged?.n ?? 0) < TOKEN_REFUSALS_LOGGED) await event(sql, "token_refused", { serverId, plantId: server.plant_id, detail: { reason } }, now);
    return json({ ok: false, error: reason === "revoked" ? "revoked" : "refused", ...(reason === "revoked" ? { revoked: true } : {}) }, 401);
  };
  if (server.revoked_at) return refused("revoked");
  if (input.nonce === undefined) return json({ ok: true, nonce: makeNonce(secret, serverId, now), expiresIn: NONCE_TTL_S });
  const nonce = text(input.nonce, 400);
  const issued = readNonce(secret, nonce, serverId, now);
  if (!issued) return refused("nonce");
  if (!verifyDeviceSignature(server.public_key, tokenMessage(serverId, nonce), input.signature)) return refused("signature");
  // ה־nonce נוצל: עדכון מותנה — nonce שהוצא לפני (או באותו רגע כמו) אחד שכבר נוצל נדחה
  const took = await sql`
    update servers set token_nonce_at = ${issued.toISOString()}::timestamptz, token_at = ${now.toISOString()}::timestamptz
    where id = ${serverId} and plant_id = ${server.plant_id} and revoked_at is null and (token_nonce_at is null or token_nonce_at < ${issued.toISOString()}::timestamptz)
    returning id
  `;
  if (!took.length) return refused("nonce-used");
  const exp = Math.floor(now.getTime() / 1000) + TOKEN_TTL_S;
  return json({ ok: true, token: signToken(secret, { sid: serverId, pid: server.plant_id, prt: server.partner_id, kind: server.kind, exp }), expiresIn: TOKEN_TTL_S });
}

// ── בקשה עם טוקן ──
type Authed = { claims: ServerClaims; server: ServerRow };
export type ServerAuthed = Authed;

/** a request with a server token for `path` (any endpoint outside /api/server/, e.g. /api/print-agent/*): the same checks as here */
export async function serverAuthed(sql: Sql, request: Request, path: string, now = new Date()): Promise<Authed | Response> {
  const secret = tokenSecret();
  if (!secret) return json({ ok: false, error: "server pairing not configured" }, 503);
  return authed(sql, secret, request, path, now);
}

/** a server_events row from another server endpoint (the print module's owner change is a "cutover" event: no new kind) */
export const serverEvent = event;

async function authed(sql: Sql, secret: string, request: Request, path: string, now: Date): Promise<Authed | Response> {
  const claims = verifyToken(secret, bearer(request), now);
  if (!claims) return json({ ok: false, error: "invalid token" }, 401);
  const server = await serverRow(sql, claims.sid);
  // הטוקן תואם את השורה: מפעל, ספק וסוג. אחרת — כאילו אין טוקן
  if (!server || server.plant_id !== claims.pid || server.partner_id !== claims.prt || server.kind !== claims.kind) return json({ ok: false, error: "invalid token" }, 401);
  if (server.revoked_at) {
    await event(sql, "token_refused", { serverId: server.id, plantId: server.plant_id, detail: { reason: "revoked", path } }, now);
    return json({ ok: false, error: "revoked", revoked: true }, 401);
  }
  const modules = modulesFor(server.kind, server.modules);
  if (!serverMayCall({ kind: server.kind, modules }, path)) {
    await event(sql, "token_refused", { serverId: server.id, plantId: server.plant_id, detail: { reason: "endpoint", path } }, now);
    return json({ ok: false, error: "forbidden" }, 403);
  }
  return { claims, server };
}

/**
 * The same check as `authed`, for an endpoint a module polls (the Hashavshevet parity, every minute or so, day and night): the token's
 * HMAC first, then the server row from the temporary store for up to 5 minutes, read from Neon only when it is not there. "נתק שרת"
 * marks it revoked in the store at once (revokeServer). Anything refused goes through `authed` again, which logs it as before.
 */
const AUTH_TTL_S = 300;
type CachedServer = { plant_id: string; partner_id: string; kind: ServerKind; modules: string[]; revoked: boolean };
const authKey = (sid: string) => `gsa:${sid}`;
async function authedCached(sql: Sql, secret: string, request: Request, path: string, now: Date): Promise<ServerClaims | Response> {
  const claims = verifyToken(secret, bearer(request), now);
  if (!claims) return json({ ok: false, error: "invalid token" }, 401);
  const { store } = await import("@/lib/mes/hash-wake.server");
  const s = store();
  let row = await s.get<CachedServer>(authKey(claims.sid));
  if (!row) {
    const server = await serverRow(sql, claims.sid);
    if (!server) return json({ ok: false, error: "invalid token" }, 401);
    row = { plant_id: server.plant_id, partner_id: server.partner_id, kind: server.kind, modules: modulesFor(server.kind, server.modules), revoked: Boolean(server.revoked_at) };
    await s.set(authKey(claims.sid), row, AUTH_TTL_S);
  }
  const fits = row.plant_id === claims.pid && row.partner_id === claims.prt && row.kind === claims.kind;
  if (!fits || row.revoked || !serverMayCall({ kind: row.kind, modules: row.modules as ServerModule[] }, path)) {
    const a = await authed(sql, secret, request, path, now);
    return a instanceof Response ? a : a.claims;
  }
  return claims;
}

async function releaseRows(sql: Sql): Promise<ReleaseRow[]> {
  const rows = await sql<{ version: string; urgency: "normal" | "critical"; published_at: string; paused: boolean; manifest_url: string; manifest_sha256: string }>`
    select version, urgency, to_json(published_at)#>>'{}' as published_at, paused, manifest_url, manifest_sha256 from server_releases order by published_at desc limit 50
  `;
  return rows.map((r) => ({ version: r.version, urgency: r.urgency, publishedAt: r.published_at, paused: r.paused, manifestUrl: r.manifest_url, manifestSha256: r.manifest_sha256 }));
}
// ── the home screen's download card (the owner 2.12.2026: "שים את התוכנה להורדה שתהיה באתר, בכניסה לאתר, במקום שניתן לראות") ──

/** is the file there: HEAD on the public store, no redirect, 3 s at most. A failure is "not there", never a throw */
async function fileThere(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { method: "HEAD", redirect: "error", signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}
const THERE_TTL_MS = 10 * 60_000;
const thereCache = new Map<string, { there: boolean; at: number }>();

/**
 * The newest release that is not paused and has its Windows package beside it (server-release.yml puts it there; a release made
 * before that has none, and is skipped). null = nothing to download yet: the card says so instead of a dead button.
 */
export async function serverDownload(sql: Sql, there: (url: string) => Promise<boolean> = fileThere, now = Date.now()): Promise<ServerDownload> {
  for (const r of (await releaseRows(sql)).filter((x) => !x.paused).slice(0, 5)) {
    const urls = installerUrls(r.manifestUrl, r.version);
    if (!urls) continue;
    const hit = thereCache.get(urls.msix);
    const ok = hit && now - hit.at < THERE_TTL_MS ? hit.there : await there(urls.msix);
    if (there === fileThere) thereCache.set(urls.msix, { there: ok, at: now });
    if (!ok) continue;
    const classicHit = thereCache.get(urls.classic);
    const classic = classicHit && now - classicHit.at < THERE_TTL_MS ? classicHit.there : await there(urls.classic);
    if (there === fileThere) thereCache.set(urls.classic, { there: classic, at: now });
    return { version: r.version, msixUrl: urls.msix, cerUrl: urls.cer, classicUrl: classic ? urls.classic : null };
  }
  return null;
}
/** GOLD-SERVER's ring: is there one, and when did it apply each version (update_applied, sent after its health gate passed) */
async function firstRing(sql: Sql): Promise<FirstRing> {
  const [n] = await sql<{ n: number }>`select count(*)::int as n from servers where ring = 'first' and revoked_at is null`;
  const rows = await sql<{ version: string; at: string }>`
    select e.detail->>'version' as version, to_json(min(e.at))#>>'{}' as at
    from server_events e join servers s on s.id = e.server_id
    where e.kind = 'update_applied' and s.ring = 'first' and s.revoked_at is null and e.detail->>'version' is not null
    group by 1
  `;
  return { exists: (n?.n ?? 0) > 0, appliedAt: Object.fromEntries(rows.map((r) => [r.version, r.at])) };
}

// ── POST releases: a release is recorded only when the release key signed its manifest (§7) ──
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");
export const releaseKeyId = (rawB64: string) => createHash("sha256").update(Buffer.from(rawB64, "base64")).digest("hex").slice(0, 16);

export async function recordRelease(sql: Sql, input: Record<string, unknown>, now: Date, publicKeys: readonly string[] = RELEASE_PUBLIC_KEYS): Promise<Response> {
  if (!publicKeys.length) return json({ ok: false, error: "release key not set" }, 503);
  const manifest = typeof input.manifest === "string" && input.manifest.length <= 200_000 ? input.manifest : null;
  const signature = typeof input.signature === "string" && input.signature.length <= 200 ? input.signature : null;
  if (!manifest || !signature) return json({ ok: false, error: "bad body" }, 400);
  const sig = Buffer.from(signature, "base64");
  const signer = publicKeys.find((k) => {
    try {
      const key = createPublicKey({ key: Buffer.concat([SPKI_ED25519, Buffer.from(k, "base64")]), format: "der", type: "spki" });
      return sig.length === 64 && cryptoVerify(null, Buffer.from(manifest, "utf8"), key, sig);
    } catch {
      return false;
    }
  });
  if (!signer) return json({ ok: false, error: "signature" }, 401);
  const m = checkManifestFields(manifest, releaseKeyId(signer));
  if ("error" in m) return json({ ok: false, error: m.error }, 400);
  if (!checkManifestUrl(input.manifestUrl, m.version)) return json({ ok: false, error: "manifest url" }, 400);
  const sha = createHash("sha256").update(manifest, "utf8").digest("hex");
  const created = await sql<{ version: string }>`
    insert into server_releases (version, urgency, urgency_reason, manifest_url, manifest_sha256, published_at)
    values (${m.version}, ${m.urgency}, ${m.urgencyReason}, ${input.manifestUrl as string}, ${sha}, ${now.toISOString()}::timestamptz)
    on conflict (version) do nothing
    returning version
  `;
  if (!created.length) {
    const [had] = await sql<{ manifest_sha256: string }>`select manifest_sha256 from server_releases where version = ${m.version}`;
    // a version is published once: the same manifest again is fine, another one under the same version is refused
    if (had?.manifest_sha256 !== sha) return json({ ok: false, error: "version already published with another manifest" }, 409);
  }
  return json({ ok: true, version: m.version, created: created.length > 0 });
}

const releaseOut = (r: ReleaseRow | null) => (r ? { version: r.version, urgency: r.urgency, manifestUrl: r.manifestUrl, manifestSha256: r.manifestSha256, paused: r.paused } : null);

async function hello(sql: Sql, a: Authed, input: Record<string, unknown>, now: Date): Promise<Response> {
  const { server } = a;
  const roles = rolesFor(server.kind, input.roles);
  const modules = Array.isArray(input.modules) ? modulesFor(server.kind, input.modules) : modulesFor(server.kind, server.modules);
  await sql`
    update servers set last_hello_at = ${now.toISOString()}::timestamptz,
      version = case when ${text(input.version, 20)}::text <> '' then ${text(input.version, 20)}::text else version end,
      computer = case when ${text(input.computer, 60)}::text <> '' then ${text(input.computer, 60)}::text else computer end,
      -- a field not sent keeps its last value
      roles = case when ${Array.isArray(input.roles)}::boolean then ${JSON.stringify(roles)}::jsonb else roles end,
      modules = case when ${Array.isArray(input.modules)}::boolean then ${JSON.stringify(modules)}::jsonb else modules end,
      -- the discovery findings come from POST discovery, and the printers this server owns (printOwner) only from the site, never
      -- from hello: a new status keeps both, and a server cannot give itself a printer
      status = case when ${input.status !== undefined}::boolean
        then (${boundedJson(input.status)}::jsonb - 'printOwner' - 'drills')
          || case when status ? 'discovery' then jsonb_build_object('discovery', status->'discovery') else '{}'::jsonb end
          || case when status ? 'printOwner' then jsonb_build_object('printOwner', status->'printOwner') else '{}'::jsonb end
          -- the backup drills' results (rules/server-duty.ts) are the site's, never the server's
          || case when status ? 'drills' then jsonb_build_object('drills', status->'drills') else '{}'::jsonb end
        else status end
    where id = ${server.id} and plant_id = ${server.plant_id}
  `;
  const names = (
    await sql<{ plant: string; partner: string | null }>`
      select p.name as plant, (select name from partners where id = ${server.partner_id} and plant_id = ${server.plant_id}) as partner from plants p where p.id = ${server.plant_id}
    `
  )[0];
  const commands = await sql<{ id: string; verb: string; args: Record<string, string> }>`
    update server_commands set status = 'sent', sent_at = ${now.toISOString()}::timestamptz
    -- erp-read is the ERP module's (it takes it from its watch call, erp-read.server.ts takeErpReads), never the main service's
    where server_id = ${server.id} and status = 'pending' and verb <> 'erp-read'
    returning id, verb, args
  `;
  // what the server runs now and its installed host: an unpinned server is never offered an older release (15.12, MAIN SERVER)
  const st = input.status && typeof input.status === "object" ? (input.status as Record<string, unknown>) : {};
  const latest = releaseFor({ ring: server.ring, pinnedVersion: server.pinned_version, running: text(input.version, 20) || server.version, host: typeof st.host === "string" ? st.host : undefined }, await releaseRows(sql), now, await firstRing(sql));
  return json({
    ok: true,
    serverId: server.id,
    kind: server.kind,
    name: server.name,
    // the site's profile: a server paired before its setup saved one takes it from here (0.24.0), so the roles page shows its own roles
    ...(isProfile(server.profile) ? { profile: server.profile } : {}),
    plantName: names?.plant ?? "",
    ...(server.kind === "supplier" ? { supplierName: names?.partner ?? "" } : {}),
    modules,
    latest: releaseOut(latest),
    commands: commands.map((c) => ({ id: c.id, verb: c.verb, args: c.args ?? {} })),
    // the routine hello: every 15 minutes (the server adds jitter, and reports at once on a real change)
    poll: SERVER_POLL_SECONDS,
  });
}

async function commandResult(sql: Sql, a: Authed, input: Record<string, unknown>, now: Date): Promise<Response> {
  const id = text(input.id, 60);
  const ok = input.ok === true;
  const done = await sql<{ verb: string }>`
    update server_commands set status = ${ok ? "done" : "failed"}, result = ${boundedJson(input.result, 4000)}::jsonb, done_at = ${now.toISOString()}::timestamptz,
      -- set-roles: GitHub's registration token was for this one command; it does not stay in the row
      args = args - 'ciToken'
    where id = ${id} and server_id = ${a.server.id} and status in ('pending', 'sent')
    returning verb
  `;
  if (!done.length) return json({ ok: false, error: "unknown command" }, 404);
  await event(sql, "command", { serverId: a.server.id, plantId: a.server.plant_id, detail: { id, verb: done[0]!.verb, ok } }, now);
  return json({ ok: true });
}

async function reportEvent(sql: Sql, a: Authed, input: Record<string, unknown>, now: Date): Promise<Response> {
  const kind = text(input.kind, 30);
  if (!(SERVER_REPORTED_EVENTS as readonly string[]).includes(kind)) return json({ ok: false, error: "kind" }, 400);
  const detail = JSON.parse(boundedJson(input.detail, 3000)) as Record<string, unknown>;
  await event(sql, kind, { serverId: a.server.id, plantId: a.server.plant_id, detail }, now);
  // a rollback on any server pauses that release for every server that has not taken it yet (§7)
  if (kind === "rollback" && typeof detail?.version === "string") await sql`update server_releases set paused = true where version = ${detail.version}`;
  // 16.12: MAIN SERVER rolled back on a too-narrow health gate, then applied the same release healthy a minute later, and the release
  // stayed paused (/downloads fell back to the version before). A pause lifts when every rollback of it came from this one server, this
  // server now runs it healthy, and another server runs it healthy too. A rollback from a second server keeps it paused.
  if (kind === "update_applied" && typeof detail?.version === "string") {
    await sql`
      update server_releases r set paused = false
      where r.version = ${detail.version} and r.paused
        and exists (select 1 from server_events e where e.kind = 'rollback' and e.detail ->> 'version' = r.version and e.server_id = ${a.server.id})
        and not exists (select 1 from server_events e where e.kind = 'rollback' and e.detail ->> 'version' = r.version and e.server_id is distinct from ${a.server.id})
        and exists (select 1 from server_events e where e.kind = 'update_applied' and e.detail ->> 'version' = r.version and e.server_id is distinct from ${a.server.id})
    `;
  }
  return json({ ok: true });
}

/** מדפסות באתר שבתחום השרת (serverPrinterIds): שם התור שלהן, כדי לסמן "כבר באתר" */
async function knownQueues(sql: Sql, a: Authed): Promise<Set<string>> {
  const ids = await serverPrinterIds(sql, { pid: a.claims.pid, prt: a.claims.prt, kind: a.claims.kind });
  if (!ids.length) return new Set();
  const rows = await sql<{ queue_name: string; name: string }>`select queue_name, name from printers where plant_id = ${a.claims.pid} and id = any(${ids}::text[])`;
  return new Set(rows.flatMap((r) => [r.queue_name.toLowerCase(), r.name.toLowerCase()]));
}

/**
 * POST /api/server/discovery (§4): מדפסות שהשרת מצא. רק עם תפקיד הדפסה (מודול printers): בלעדיו אין גילוי בכלל, והאתר לא מקבל.
 * כל רשימה (local / network) מחליפה את הקודמת שלה; האתר לא כותב שום דבר מלבד status.discovery.printers של השרת הזה.
 */
async function discovery(sql: Sql, a: Authed, input: Record<string, unknown>, now: Date): Promise<Response> {
  const { server } = a;
  if (!modulesFor(server.kind, server.modules).includes("printers")) {
    await event(sql, "token_refused", { serverId: server.id, plantId: server.plant_id, detail: { reason: "no printing role", path: "/api/server/discovery" } }, now);
    return json({ ok: false, error: "no printing role" }, 403);
  }
  const found = checkPrinterDiscovery(input);
  if ("error" in found) return json({ ok: false, error: found.error }, 400);
  const queues = await knownQueues(sql, a);
  const printers: PrinterFinding[] = found.printers.map((p) => ({ ...p, known: (!!p.name && queues.has(p.name.toLowerCase())) }));
  const at = found.at || now.toISOString();
  const part = found.part;
  const patch = JSON.stringify({ [part]: printers, [`${part}At`]: at, ...(part === "network" ? { networkOn: found.networkOn } : {}) });
  await sql`
    update servers set status = jsonb_set(
      case when jsonb_typeof(status) = 'object' then status else '{}'::jsonb end,
      '{discovery}',
      coalesce(status->'discovery', '{}'::jsonb) || jsonb_build_object('printers', coalesce(status->'discovery'->'printers', '{}'::jsonb) || ${patch}::jsonb)
    ) where id = ${server.id} and plant_id = ${server.plant_id}
  `;
  return json({ ok: true, part, count: printers.length });
}

export async function handleServerApi(request: Request, action: string, now = new Date()): Promise<Response> {
  const secret = tokenSecret();
  // נכשל סגור: בלי הסוד אין חיבור, אין טוקן ואין שום כתובת
  if (!secret) return json({ ok: false, error: "server pairing not configured" }, 503);
  const method = request.method.toUpperCase();
  const path = `/api/server/${action}`;
  // the site's own clock in milliseconds (the owner 13.12: the server software is the plant's time source; its self-test is red more than 2 s
  // off). No token and no database: the same moment any answer's Date header already tells, to the millisecond
  if (action === "time") return json({ ok: true, now: now.getTime() });
  try {
    const sql = await getSql();
    const input = method === "POST" ? (((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>) : {};
    if (input === null || typeof input !== "object" || Array.isArray(input)) return json({ ok: false, error: "bad body" }, 400);
    if (action === "pair" && method === "POST") return await pair(sql, secret, request, input, now);
    if (action === "token" && method === "POST") return await token(sql, secret, input, now);
    if (action === "releases" && method === "POST") return await recordRelease(sql, input, now);
    // the Hashavshevet queries' parity (stage 14): polled by the ERP module, so its check of the token avoids Neon (authedCached)
    if (action === "hash-query/watch") {
      if (method !== "POST") return json({ ok: false, error: "method" }, 405);
      const c = await authedCached(sql, secret, request, path, now);
      if (c instanceof Response) return c;
      const { serverHashWatch } = await import("@/lib/mes/hash-parity.server");
      return json(await serverHashWatch(sql, { serverId: c.sid, plantId: c.pid, version: text(input.version, 20) }, input, now));
    }
    // a new customer's Hashavshevet account (the owner 13.12, path B): the ERP module asks what to open, and says what the host wrote
    if (action === "hash-account/decide" || action === "hash-account/result") {
      if (method !== "POST") return json({ ok: false, error: "method" }, 405);
      const a = await authed(sql, secret, request, path, now);
      if (a instanceof Response) return a;
      const { accountResults, decideAccounts } = await import("@/lib/mes/hash-account.server");
      const r = action === "hash-account/decide" ? await decideAccounts(sql, a.server.plant_id, input) : await accountResults(sql, a.server.plant_id, input);
      return json(r.body, r.status);
    }
    // who does each local duty now (the owner 16.12, rules/server-duty.ts): every 30 s from every plant server, so its check avoids Neon
    if (action === "beat") {
      if (method !== "POST") return json({ ok: false, error: "method" }, 405);
      const c = await authedCached(sql, secret, request, path, now);
      if (c instanceof Response) return c;
      const { handleBeat } = await import("@/lib/mes/gold-server-duty.server");
      return await handleBeat(sql, { sid: c.sid, pid: c.pid, kind: c.kind }, input, now);
    }
    const known = ["hello", "command-result", "event", "discovery", "files", "erp-rows", "erp-study", "offline", "attendance-exports", "kiosks", "lumen-punches", "backup-cloud", "backup-db"].includes(action) || action.startsWith("release/");
    if (!known) return json({ ok: false, error: "unknown action" }, 404);
    const a = await authed(sql, secret, request, path, now);
    if (a instanceof Response) return a;
    if (action === "hello" && method === "POST") return await hello(sql, a, input, now);
    if (action === "erp-rows" && method === "POST") {
      const { receiveErpRows } = await import("@/lib/mes/erp-read.server");
      const r = await receiveErpRows(sql, { serverId: a.server.id, plantId: a.server.plant_id }, input, now);
      return json(r.body, r.status);
    }
    if (action === "erp-study" && method === "POST") {
      const { receiveErpStudy } = await import("@/lib/mes/erp-read.server");
      const r = await receiveErpStudy(sql, { serverId: a.server.id, plantId: a.server.plant_id }, input, now);
      return json(r.body, r.status);
    }
    if (action === "command-result" && method === "POST") return await commandResult(sql, a, input, now);
    if (action === "event" && method === "POST") return await reportEvent(sql, a, input, now);
    if (action === "files" && method === "GET") return await handleServerFiles(sql, a.claims, new URL(request.url));
    if (action === "offline" && method === "GET") return await handleServerOffline(sql, a.claims, now);
    // the attendance export role (module adkanit, integration 10.12): the batches made on /hours, read only
    if (action === "attendance-exports" && method === "GET") return await handleServerAdkanit(sql, a.claims, new URL(request.url));
    // the entrance clock (module kiosk, the owner 13.12): the plant's clocks, their secrets and the site's time, read only
    if (action === "kiosks" && method === "GET") return await handleServerKiosks(sql, a.claims, request, now);
    // the Lumen bridge (module lumen, the owner 15.12): the clock's punches of the last days; the site adds what it is missing (watch until on)
    if (action === "lumen-punches" && method === "POST") return await handleServerLumen(a.claims, input, now);
    // the backup module's copy without a GitHub token on the computer (the owner 16.12): the site lists the backups and hands a signed link
    if (action === "backup-cloud" && method === "POST") {
      const { backupCloud } = await import("@/lib/mes/gold-server-backup.server");
      const r = await backupCloud(sql, { plantId: a.server.plant_id }, input);
      return json(r.body, r.status);
    }
    // the night's backup made by the server itself when the cloud has none by 04:00 (the owner 17.12): a read-only role for the night, one server
    if (action === "backup-db" && method === "POST") {
      const { backupDb } = await import("@/lib/mes/gold-server-backup.server");
      const r = await backupDb(sql, { id: a.server.id, plantId: a.server.plant_id }, input, { now });
      return json(r.body, r.status);
    }
    if (action === "discovery" && method === "POST") return await discovery(sql, a, input, now);
    if (action.startsWith("release/") && method === "GET") {
      const version = action.slice("release/".length);
      const r = (await releaseRows(sql)).find((x) => x.version === version) ?? null;
      return r ? json({ ok: true, release: releaseOut(r) }) : json({ ok: false, error: "unknown version" }, 404);
    }
    return json({ ok: false, error: "method" }, 405);
  } catch (error) {
    console.error("[server-api]", error instanceof Error ? error.message : "error");
    return json({ ok: false, error: "server error" }, 500);
  }
}

// ── /api/gold-host/backup: the backup module's report (stage 7; spec §3 "the existing module endpoints", §10) ──
/** a backup report from the same server closer than this to the last one is answered ok and not recorded again */
export const BACKUP_EVENT_GAP_S = 60;

/**
 * POST /api/gold-host/backup: the server token of a PLANT server whose modules include `backup` (serverMayCall; a supplier's token,
 * a server without the module and a revoked server are refused by `authed` as for every other endpoint). It records what the module
 * copied as a `parity` event (§10: the comparison is a server_events row, no new table) against what the old copy reports
 * (backup_copies, from gold-flow-backup.ps1 through the print agent). The old copy stays the plant's real one: nothing here changes
 * backup_copies, and a `live` report is recorded the same way until the cutover stage decides where the real copy is shown.
 */
export async function handleGoldHostBackup(request: Request, now = new Date()): Promise<Response> {
  const secret = tokenSecret();
  if (!secret) return json({ ok: false, error: "server pairing not configured" }, 503);
  if (request.method.toUpperCase() !== "POST") return json({ ok: false, error: "method" }, 405);
  try {
    const sql = await getSql();
    const input = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    if (input === null || typeof input !== "object" || Array.isArray(input)) return json({ ok: false, error: "bad body" }, 400);
    const a = await authed(sql, secret, request, "/api/gold-host/backup", now);
    if (a instanceof Response) return a;
    const report = cleanBackupReport(input);
    const old = (
      await sql<{ latest_day: string; kept: number; reported_at: string }>`
        select latest_day, kept, to_json(reported_at)#>>'{}' as reported_at from backup_copies where plant_id = ${a.server.plant_id} order by reported_at desc limit 1
      `
    )[0];
    const parity = backupParity(report, old ? { latestDay: old.latest_day, kept: old.kept, reportedAt: old.reported_at } : null, now);
    const recent = await sql<{ at: string; match: string | null }>`
      select to_json(at)#>>'{}' as at, detail->>'match' as match from server_events
      where server_id = ${a.server.id} and plant_id = ${a.server.plant_id} and kind = 'parity' and detail->>'part' = 'backup' order by at desc limit 30
    `;
    const last = recent[0];
    const recordedNow = !last || now.getTime() - new Date(last.at).getTime() >= BACKUP_EVENT_GAP_S * 1000;
    if (recordedNow) {
      await event(
        sql,
        "parity",
        {
          serverId: a.server.id,
          plantId: a.server.plant_id,
          detail: {
            part: "backup",
            mode: report.mode,
            match: parity.match,
            why: parity.why,
            latestDay: report.latestDay,
            kept: report.kept,
            totalBytes: report.totalBytes,
            freeBytes: report.freeBytes,
            error: report.error,
            oldLatestDay: old?.latest_day ?? "",
            oldKept: old?.kept ?? 0,
            compare: report.compare,
          },
        },
        now,
      );
    }
    // the count: how many reports in a row matched (this one first, when it was recorded)
    let lead = 0;
    for (const r of recent) {
      if (r.match !== "true") break;
      lead++;
    }
    const streak = recordedNow ? (parity.match ? 1 + lead : 0) : lead;
    return json({ ok: true, recorded: recordedNow, match: parity.match, ...(parity.why ? { why: parity.why } : {}), streak });
  } catch (error) {
    console.error("[gold-host-backup]", error instanceof Error ? error.message : "error");
    return json({ ok: false, error: "server error" }, 500);
  }
}

// ── התחום של ספק חיצוני (§5a): רק העבודות שנותבו אליו ──
/**
 * המדפסות שהשרת רשאי לקבל עבודות שלהן. ספק: רק מדפסות פעילות של הספק שלו במפעל שלו. מפעל: רק מדפסות המפעל (בלי של ספק).
 * זה הכלל היחיד; שלב ההדפסה (9 / 12) משתמש בו כשהוא לוקח עבודה, וגם כשמבקשים עבודה לפי מזהה.
 */
export async function serverPrinterIds(sql: Sql, c: Pick<ServerClaims, "pid" | "prt" | "kind">): Promise<string[]> {
  if (c.kind === "supplier" && !c.prt) return [];
  const rows =
    c.kind === "supplier"
      ? await sql<{ id: string }>`select id from printers where plant_id = ${c.pid} and partner_id = ${c.prt} and partner_id <> '' and active = true`
      : await sql<{ id: string }>`select id from printers where plant_id = ${c.pid} and partner_id = ''`;
  return rows.map((r) => r.id);
}

/** עבודת הדפסה אחת, לפי מזהה: בתחום של השרת? (עבודה של ספק אחר, של המפעל או של מפעל אחר — לא, גם כשמבקשים אותה במפורש) */
export async function serverMayTakeJob(sql: Sql, c: Pick<ServerClaims, "pid" | "prt" | "kind">, jobId: string): Promise<boolean> {
  if (c.kind === "supplier" && !c.prt) return false;
  const rows = await sql`
    select 1 from print_jobs j join printers p on p.id = j.printer_id
    where j.id = ${jobId} and j.plant_id = ${c.pid} and p.plant_id = ${c.pid}
      and ((${c.kind}::text = 'supplier' and p.partner_id = ${c.prt}::text and p.partner_id <> '' and p.active = true) or (${c.kind}::text = 'plant' and p.partner_id = ''))
  `;
  return rows.length > 0;
}

// ── מסך ניהול ← שרתים ──

export async function serverViews(sql: Sql, plantId: string): Promise<ServerView[]> {
  const rows = await sql<{
    id: string;
    kind: ServerKind;
    name: string;
    computer: string;
    partner_id: string;
    supplier: string | null;
    profile: string;
    roles: unknown;
    modules: unknown;
    status: Record<string, unknown> | null;
    version: string;
    pinned_version: string;
    ring: "first" | "main";
    paired_at: string;
    last_hello_at: string | null;
    revoked_at: string | null;
    pending: number;
    roles_pending: boolean;
  }>`
    select s.id, s.kind, s.name, s.computer, s.partner_id, pa.name as supplier, s.profile, s.roles, s.modules, s.status, s.version, s.pinned_version, s.ring,
           to_json(s.paired_at)#>>'{}' as paired_at, to_json(s.last_hello_at)#>>'{}' as last_hello_at, to_json(s.revoked_at)#>>'{}' as revoked_at,
           (select count(*)::int from server_commands c where c.server_id = s.id and c.status in ('pending', 'sent')) as pending,
           exists (select 1 from server_commands c where c.server_id = s.id and c.verb = 'set-roles' and c.status in ('pending', 'sent') and c.created_at > now() - interval '3 hours') as roles_pending
    from servers s left join partners pa on pa.id = s.partner_id and pa.plant_id = s.plant_id
    where s.plant_id = ${plantId}
    order by s.revoked_at is not null, s.paired_at desc
    limit 200
  `;
  // the Hashavshevet queries' parity (stage 14): only when a server runs the ERP module, one grouped read
  const erp = rows.some((r) => modulesFor(r.kind, r.modules).includes("erp-hashavshevet"));
  const parity = erp ? await (await import("@/lib/mes/hash-parity.server")).hashParityViews(sql, plantId) : null;
  const now = new Date();
  const hashParity = (id: string) =>
    parity
      ? paritySummary(
          parity.rows.filter((x) => x.server_id === id).map((x) => ({ kind: x.kind, match: x.match, diff: x.diff, firstAt: x.first_at, lastDiffAt: x.last_diff_at })),
          parity.diffs.filter((x) => x.server_id === id).flatMap((x) => (Array.isArray(x.diffs) ? x.diffs : [])).slice(0, 5),
          now,
        )
      : null;
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    name: r.name,
    computer: r.computer,
    partnerId: r.partner_id,
    supplierName: r.supplier ?? "",
    profile: r.profile,
    roles: rolesFor(r.kind, r.roles),
    modules: modulesFor(r.kind, r.modules),
    ...statusSummary(r.status),
    printers: printerFindings(r.status),
    version: r.version,
    pinnedVersion: r.pinned_version,
    ring: r.ring,
    pairedAt: r.paired_at,
    lastHelloAt: r.last_hello_at,
    revokedAt: r.revoked_at,
    pendingCommands: r.pending,
    rolesPending: r.roles_pending,
    hashParity: modulesFor(r.kind, r.modules).includes("erp-hashavshevet") ? hashParity(r.id) : null,
  }));
}

export class ServerAdminError extends Error {}

/** קוד חיבור חדש. מחזיר את הקוד פעם אחת בלבד; במסד רק ה־HMAC שלו */
export async function createPairCode(
  sql: Sql,
  o: { plantId: string; userId: string; profile: unknown; name: unknown; partnerId?: unknown; /** תוקף בדקות (ברירת מחדל PAIR_CODE_MINUTES; עד 24 שעות — הקישור לאיש ה־IT באשף /start) */ minutes?: number },
  now = new Date(),
): Promise<{ code: string; expiresAt: string; profile: ServerProfile; kind: ServerKind }> {
  const secret = tokenSecret();
  if (!secret) throw new ServerAdminError("not-configured");
  if (!isProfile(o.profile)) throw new ServerAdminError("profile");
  const kind = kindOfProfile(o.profile);
  const partnerId = kind === "supplier" ? text(o.partnerId, 60) : "";
  if (kind === "supplier") {
    const ok = await sql`select 1 from partners where id = ${partnerId} and plant_id = ${o.plantId} and role in ('supplier', 'both')`;
    if (!partnerId || !ok.length) throw new ServerAdminError("partner");
  }
  const code = codeFromBytes(randomBytes(8));
  const minutes = Number.isFinite(o.minutes) && (o.minutes as number) > 0 ? Math.min(Math.trunc(o.minutes as number), 24 * 60) : PAIR_CODE_MINUTES;
  const expiresAt = new Date(now.getTime() + minutes * 60_000).toISOString();
  await sql`
    insert into server_pair_codes (id, code_hash, plant_id, partner_id, profile, name, created_by, created_at, expires_at)
    values (${crypto.randomUUID()}, ${codeHash(secret, code)}, ${o.plantId}, ${partnerId}, ${o.profile}, ${text(o.name, 60)}, ${o.userId}, ${now.toISOString()}::timestamptz, ${expiresAt}::timestamptz)
  `;
  return { code: formatServerCode(code), expiresAt, profile: o.profile, kind };
}

/** "נתק שרת": revoked_at, הפקודות שלא יצאו מבוטלות, ואירוע. השורה נשארת כהיסטוריה */
export async function revokeServer(sql: Sql, o: { plantId: string; userId: string; serverId: unknown }, now = new Date()): Promise<void> {
  const id = text(o.serverId, 60);
  const done = await sql`update servers set revoked_at = ${now.toISOString()}::timestamptz, revoked_by = ${o.userId} where id = ${id} and plant_id = ${o.plantId} and revoked_at is null returning id`;
  if (!done.length) throw new ServerAdminError("server");
  // the polled endpoints check the store first (authedCached): closed there too, at once
  const { store } = await import("@/lib/mes/hash-wake.server");
  await store().set(authKey(id), { plant_id: o.plantId, partner_id: "", kind: "plant", modules: [], revoked: true } satisfies CachedServer, AUTH_TTL_S);
  await sql`update server_commands set status = 'cancelled', done_at = ${now.toISOString()}::timestamptz, args = args - 'ciToken' where server_id = ${id} and status in ('pending', 'sent')`;
  await event(sql, "revoked", { serverId: id, plantId: o.plantId, detail: { by: o.userId } }, now);
}

/** פקודה לשרת, רק מהרשימה הסגורה. ניתוק — אין פקודות */
export async function queueCommand(sql: Sql, o: { plantId: string; userId: string; serverId: unknown; verb: unknown; args?: unknown }, now = new Date()): Promise<{ id: string }> {
  const id = text(o.serverId, 60);
  const server = (await sql<{ kind: ServerKind; revoked: boolean; profile: string }>`select kind, revoked_at is not null as revoked, profile from servers where id = ${id} and plant_id = ${o.plantId}`)[0];
  if (!server || server.revoked) throw new ServerAdminError("server");
  // the import read has its own path (erp-read.server.ts queueErpRead: the plant's online Hashavshevet server only)
  if (o.verb === "erp-read") throw new ServerAdminError("command:verb");
  const cmd = checkCommand(server.kind, o.verb, o.args, server.profile);
  if ("error" in cmd) throw new ServerAdminError(`command:${cmd.error}`);
  // one role change at a time: a second one waits until the server has applied (or refused) the first
  if (cmd.verb === "set-roles") {
    // (a change the server never answered stops blocking after 3 hours: the updater runs every 30 minutes, a CI install up to 90)
    const open = await sql`select 1 from server_commands where server_id = ${id} and verb = 'set-roles' and status in ('pending', 'sent') and created_at > ${now.toISOString()}::timestamptz - interval '3 hours' limit 1`;
    if (open.length) throw new ServerAdminError("command:busy");
  }
  const cmdId = crypto.randomUUID();
  await sql`
    insert into server_commands (id, server_id, verb, args, created_by, created_at)
    values (${cmdId}, ${id}, ${cmd.verb}, ${JSON.stringify(cmd.args)}::jsonb, ${o.userId}, ${now.toISOString()}::timestamptz)
  `;
  if (cmd.verb === "pin") await sql`update servers set pinned_version = ${cmd.args.version!} where id = ${id}`;
  return { id: cmdId };
}
