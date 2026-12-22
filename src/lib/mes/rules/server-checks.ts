/**
 * "בדיקה שהכל תקין" — שלב השרת באשף /start (הבעלים 13.12.2026: "אשף השרת צריך להיות חלק משלבי ההקמה באשף המפעל. הורדה מלינק הסבר
 * הוראות התקנה, בדיקה שהכל תקין"). טהור: המסך והבדיקות משתמשים כאן.
 *
 * אחרי שהשרת אמר hello, האתר יודע מה הוא דיווח (servers.status, rules/gold-server statusSummary / printerFindings). כאן זה הופך לרשימת
 * בדיקות קצרה — כל שורה ok / warn / bad / wait ומפתח t():
 *   • connected — נשמע לאחרונה (serverState: online / late / silent).
 *   • version — הגרסה שהשרת דיווח מול הגרסה שאפשר להוריד עכשיו (ישנה = הוא יתעדכן לבד, לא חוסם).
 *   • main — יש במפעל מחשב עם התפקיד "שרת ראשי" (גיבוי ומעקב).
 *   • modules — כל מודול שהשרת מריץ: רץ / מחכה / צריך הגדרה / נכשל (moduleHealth). מצב שלא מוכר כאן = "מחכה", לא "תקין".
 *   • disk — מקום פנוי בכונן הנתונים: 10GB ומעלה תקין, 2–10 אזהרה, פחות אדום.
 *   • printers — רק כשיש תפקיד הדפסה: נמצאה לפחות מדפסת אחת.
 *   • cache — כשהשרת מריץ מטמון: מקום פנוי מתוך התקרה ומתי הועתק לאחרונה (הבעלים 13.12, 7A).
 *   • security — שורה אחת: חתימה, הצפנה, הרשאות, חומת אש (status.security; הבעלים 13.12, 8D). לא דווח = מחכה, לא אדום.
 * שום בדיקה כאן לא חוסמת את האשף (serverGate נשאר: hello מספיק); זה מה שהבעלים רואה ומה לתקן.
 */
import { compareVersions } from "./agent-versions.ts";
import { israelInstant } from "./dates.ts";
import { SECURITY_ITEMS, serverState, type BackupFacts, type SecurityFacts, type ServerState, type StorageFacts } from "./gold-server.ts";

export type CheckLevel = "ok" | "warn" | "bad" | "wait";
export type ModuleHealth = "ok" | "wait" | "setup" | "bad";

/** מה שהמסך יודע על שרת אחד של המפעל (מתוך ServerView) */
export type CheckedServer = {
  roles: readonly string[];
  modules: readonly string[];
  moduleStates: Readonly<Record<string, string>>;
  diskFreeGb: number | null;
  version: string;
  lastHelloAt: string | null;
  printersFound: number;
  /** מה מודול המטמון דיווח (status.modules.cache) */
  cache?: StorageFacts | null;
  /** status.security */
  security?: SecurityFacts | null;
  /** מה מודול הגיבוי דיווח (status.modules.backup, שלב 24) */
  backup?: BackupFacts | null;
};

/** names — מפתחות t() שהמסך מתרגם ומחבר לתוך vars.list (שורת האבטחה) */
export type ServerCheck = {
  id: "connected" | "version" | "main" | "modules" | "disk" | "printers" | "cache" | "security";
  level: CheckLevel;
  key: string;
  vars?: Record<string, string | number>;
  names?: string[];
};

export const DISK_WARN_GB = 10;
export const DISK_BAD_GB = 2;
/** מטמון: פחות מעשירית מהתקרה פנויה = אזהרה; העתקה אחרונה לפני יותר מיממה = אזהרה */
export const CACHE_LOW_SHARE = 0.1;
export const CACHE_STALE_HOURS = 24;
const GB = 1024 ** 3;

const OK_STATES = new Set(["running", "watch", "dry-run", "idle", "copying", "listening"]);
const SETUP_STATES = new Set(["needs-setup", "waiting-key", "waiting-token"]);
const BAD_STATES = new Set(["error", "failed", "refused", "stopped", "crashed"]);

/** מצב מודול כפי שהשרת דיווח (gold-flow-server/app: supervisor + המודולים) → מה המסך אומר עליו */
export function moduleHealth(state: string | undefined): ModuleHealth {
  if (!state) return "wait";
  if (OK_STATES.has(state)) return "ok";
  if (SETUP_STATES.has(state)) return "setup";
  if (BAD_STATES.has(state)) return "bad";
  return "wait";
}

const levelOfState = (s: ServerState): CheckLevel => (s === "online" ? "ok" : s === "late" ? "warn" : s === "never" ? "wait" : "bad");

/**
 * הבדיקות של שרת אחד. latest — הגרסה שאפשר להוריד עכשיו ("" אם אין); hasMain — יש במפעל (בשרת הזה או באחר) תפקיד main.
 * הסדר קבוע: חיבור, גרסה, שרת ראשי, מודולים, דיסק, מדפסות.
 */
export function serverChecks(s: CheckedServer, f: { now: Date; latest: string; hasMain: boolean }): ServerCheck[] {
  const state = serverState({ revokedAt: null, lastHelloAt: s.lastHelloAt }, f.now);
  const out: ServerCheck[] = [{ id: "connected", level: levelOfState(state), key: `start.chk.connected.${state}` }];
  if (state === "never") return out;

  const v = s.version.trim();
  if (!v) out.push({ id: "version", level: "wait", key: "start.chk.version.unknown" });
  else if (f.latest && compareVersions(v, f.latest) < 0) out.push({ id: "version", level: "warn", key: "start.chk.version.behind", vars: { version: v, latest: f.latest } });
  else out.push({ id: "version", level: "ok", key: "start.chk.version.ok", vars: { version: v } });

  out.push(f.hasMain ? { id: "main", level: "ok", key: "start.chk.main.ok" } : { id: "main", level: "warn", key: "start.chk.main.none" });

  const by: Record<ModuleHealth, string[]> = { ok: [], wait: [], setup: [], bad: [] };
  for (const m of s.modules) by[moduleHealth(s.moduleStates[m])].push(m);
  if (!s.modules.length) out.push({ id: "modules", level: "warn", key: "start.chk.modules.none" });
  else if (by.bad.length) out.push({ id: "modules", level: "bad", key: "start.chk.modules.bad", vars: { list: by.bad.join(", ") } });
  else if (by.setup.length) out.push({ id: "modules", level: "warn", key: "start.chk.modules.setup", vars: { list: by.setup.join(", ") } });
  else if (by.wait.length) out.push({ id: "modules", level: "wait", key: "start.chk.modules.wait", vars: { list: by.wait.join(", ") } });
  else out.push({ id: "modules", level: "ok", key: "start.chk.modules.ok", vars: { n: by.ok.length } });

  const gb = s.diskFreeGb;
  if (gb == null) out.push({ id: "disk", level: "wait", key: "start.chk.disk.unknown" });
  else out.push({ id: "disk", level: gb < DISK_BAD_GB ? "bad" : gb < DISK_WARN_GB ? "warn" : "ok", key: gb < DISK_WARN_GB ? "start.chk.disk.low" : "start.chk.disk.ok", vars: { n: gb } });

  if (s.roles.includes("print")) {
    out.push(s.printersFound > 0 ? { id: "printers", level: "ok", key: "start.chk.printers.ok", vars: { n: s.printersFound } } : { id: "printers", level: "wait", key: "start.chk.printers.none" });
  }
  if (s.modules.includes("cache")) out.push(cacheCheck(s.cache ?? null, f.now));
  out.push(securityCheck(s.security ?? null));
  return out;
}

/** המטמון: מקום פנוי מתוך התקרה, ומתי הועתק לאחרונה */
export function cacheCheck(c: StorageFacts | null, now: Date): ServerCheck {
  if (!c) return { id: "cache", level: "wait", key: "start.chk.cache.unknown" };
  if (c.error) return { id: "cache", level: "bad", key: "start.chk.cache.error", vars: { why: c.error } };
  const free = c.capBytes > 0 ? Math.max(0, c.capBytes - c.bytes) : null;
  const freeGb = free == null ? "?" : Math.round((free / GB) * 10) / 10;
  if (!c.lastSyncAt) return { id: "cache", level: "wait", key: "start.chk.cache.never", vars: { free: freeGb } };
  const hours = Math.max(0, Math.floor((now.getTime() - Date.parse(c.lastSyncAt)) / 3_600_000));
  const low = free != null && free < c.capBytes * CACHE_LOW_SHARE;
  const stale = hours >= CACHE_STALE_HOURS;
  return { id: "cache", level: low || stale ? "warn" : "ok", key: low ? "start.chk.cache.low" : "start.chk.cache.ok", vars: { free: freeGb, hours } };
}

/** שורת אבטחה אחת: ירוק כשהכל דווח "כן", אדום כשמשהו "לא", מחכה כשחסר דיווח */
export function securityCheck(sec: SecurityFacts | null): ServerCheck {
  if (!sec) return { id: "security", level: "wait", key: "start.chk.security.unknown" };
  const no = SECURITY_ITEMS.filter((k) => sec[k] === false);
  if (no.length) return { id: "security", level: "bad", key: "start.chk.security.bad", names: no.map((k) => `start.sec.${k}`) };
  const missing = SECURITY_ITEMS.filter((k) => sec[k] === null);
  if (missing.length) return { id: "security", level: "wait", key: "start.chk.security.partial", names: missing.map((k) => `start.sec.${k}`) };
  return { id: "security", level: "ok", key: "start.chk.security.ok" };
}

/** סיכום לשורה העליונה: הגרוע מכולם (bad > warn > wait > ok) */
export function worstLevel(checks: readonly ServerCheck[]): CheckLevel {
  const rank: Record<CheckLevel, number> = { bad: 3, warn: 2, wait: 1, ok: 0 };
  return checks.reduce<CheckLevel>((w, c) => (rank[c.level] > rank[w] ? c.level : w), "ok");
}

// ── כל הצרכים המקומיים של המפעל (הבעלים 13.12.2026: "אשף תוכנות המחשב המותקנות ... יכיל את כל הצרכים המותקנים של האתר, גם כל מה שלוקאלי") ──
// כל צורך = מודול של GOLD FLOW Server. ירוק כשמחשב של המפעל שנשמע לאחרונה מריץ אותו תקין; אדום כשאף מחשב לא מריץ אותו, או שהוא נכשל.
// מודול שעוד לא קיים בגרסה (לא ב־SERVER_MODULES: שעון הכניסה ומקור השעה נבנים עכשיו) = "יגיע בגרסה הבאה", לא אדום.

export type LocalNeedId = "print" | "erp" | "adkanit" | "kiosk" | "time" | "backup" | "whatsapp";
/** הצורך, המודול שממלא אותו, והתפקיד שמסמנים לו באשף של התוכנה (אם יש) */
export const LOCAL_NEEDS: readonly { id: LocalNeedId; module: string; role: string }[] = [
  { id: "print", module: "print", role: "print" },
  { id: "erp", module: "erp-hashavshevet", role: "erp" },
  { id: "adkanit", module: "adkanit", role: "attendance" },
  { id: "kiosk", module: "kiosk", role: "kiosk" },
  { id: "time", module: "time", role: "main" },
  { id: "backup", module: "backup", role: "main" },
  { id: "whatsapp", module: "whatsapp", role: "whatsapp" },
];

export type NeedServer = Pick<CheckedServer, "modules" | "moduleStates" | "lastHelloAt" | "backup"> & { computer: string };

/** העותק הבדוק החדש ביותר ישן מזה (לפי התווית) = אדום: אותו כלל כמו התקלה localBackup (incidents/rules) ו־ops-watch */
export const BACKUP_STALE_HOURS = 36;
/** איש ה־IT לשעבר העותק בשעות מתווית היום שלו: הגיבוי רץ 23:30 ונקרא על שם היום שאחרי, כלומר חצות בישראל פחות חצי שעה (כמו backupAgeMin) */
export function backupAgeHours(latestDay: string, now: Date): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(latestDay)) return null;
  return Math.max(0, Math.floor((now.getTime() - (israelInstant(latestDay, 0).getTime() - 30 * 60_000)) / 3_600_000));
}

/**
 * הגיבוי המקומי כשמחשב של המפעל הוא העותק של המפעל (live, שלב 24): ירוק רק כשהעותק הבדוק החדש ביותר צעיר מ־36 שעות; אין עותק או
 * ישן = אדום. אף מחשב לא live (העותק עוד בסקריפט הישן): null, והשורה נשארת לפי מצב המודול כמו כל צורך.
 */
function backupNeed(running: readonly NeedServer[], now: Date): LocalNeed | null {
  const live = running.filter((s) => s.backup?.mode === "live");
  if (!live.length) return null;
  let best: { s: NeedServer; h: number | null } | null = null;
  for (const s of live) {
    const h = backupAgeHours(s.backup!.latestDay, now);
    if (!best || (h !== null && (best.h === null || h < best.h))) best = { s, h };
  }
  const { s, h } = best!;
  if (h === null) return { id: "backup", level: "bad", key: "start.need.backupNone", vars: { computer: s.computer } };
  if (h > BACKUP_STALE_HOURS) return { id: "backup", level: "bad", key: "start.need.backupOld", vars: { computer: s.computer, hours: h } };
  return { id: "backup", level: "ok", key: "start.need.backupOk", vars: { computer: s.computer, hours: h } };
}
export type LocalNeed = { id: LocalNeedId; level: CheckLevel; key: string; vars?: Record<string, string | number> };

const HEALTH_LEVEL: Record<ModuleHealth, CheckLevel> = { ok: "ok", wait: "wait", setup: "warn", bad: "bad" };
const HEALTH_RANK: Record<ModuleHealth, number> = { ok: 3, wait: 2, setup: 1, bad: 0 };

/**
 * שורה לכל צורך מקומי, בסדר קבוע. known — המודולים שהגרסה מכירה (SERVER_MODULES). רק מחשב שנשמע ב־35 הדקות האחרונות נחשב.
 * כמה מחשבים מריצים את אותו מודול (שרת ראשי וגיבוי): הטוב מביניהם קובע.
 */
export function localNeeds(servers: readonly NeedServer[], f: { now: Date; known: readonly string[] }): LocalNeed[] {
  const live = servers.filter((s) => {
    const st = serverState({ revokedAt: null, lastHelloAt: s.lastHelloAt }, f.now);
    return st === "online" || st === "late";
  });
  return LOCAL_NEEDS.map(({ id, module, role }): LocalNeed => {
    if (!f.known.includes(module)) return { id, level: "wait", key: "start.need.coming" };
    if (!live.length) return { id, level: "wait", key: "start.need.noServer" };
    const running = live.filter((s) => s.modules.includes(module));
    if (!running.length) return { id, level: "bad", key: "start.need.missing", vars: { role: `srv.role.${role}` } };
    if (id === "backup") {
      const b = backupNeed(running, f.now);
      if (b) return b;
    }
    let best = running[0]!;
    let bestH = moduleHealth(best.moduleStates[module]);
    for (const s of running.slice(1)) {
      const h = moduleHealth(s.moduleStates[module]);
      if (HEALTH_RANK[h] > HEALTH_RANK[bestH]) [best, bestH] = [s, h];
    }
    return { id, level: HEALTH_LEVEL[bestH], key: `start.need.${bestH}`, vars: { computer: best.computer } };
  });
}

/** המחשב שמגיש את דף שעון הכניסה: מי שמריץ את מודול kiosk ונשמע לאחרונה, אחרת "" */
export function kioskHost(servers: readonly NeedServer[], now: Date): string {
  const s = servers.find((x) => x.modules.includes("kiosk") && serverState({ revokedAt: null, lastHelloAt: x.lastHelloAt }, now) !== "never" && moduleHealth(x.moduleStates.kiosk) !== "bad");
  return s ? s.computer : "";
}

/** מודול kiosk מאזין בפורט משלו (8787 תפוס בדף offline על אותו מחשב) */
export const KIOSK_PORT = 8788;
/**
 * הקישור ברשת המקומית למסך כניסה אחד: דף ההתחלה /start/<מכשיר>, שעובר לשרת הבא כשהראשון לא עונה ופותח את /kiosk/<מכשיר>.
 * שם מחשב רק באותיות, ספרות, נקודה ומקף (בא מהשטח).
 */
export function kioskLink(computer: string, deviceId: string): string {
  const host = computer.trim().replace(/[^A-Za-z0-9.-]/g, "");
  if (!host) return "";
  return `http://${host}:${KIOSK_PORT}/start/${encodeURIComponent(deviceId)}`;
}
