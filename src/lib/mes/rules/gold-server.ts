/**
 * GOLD FLOW Server, הכללים של צד האתר (docs/specs/gold-flow-server.md §1, §3, §5a, §7, §9). בלי מסד ובלי node:crypto:
 * המסך, השרת והבדיקות משתמשים כאן.
 *
 * • תפקיד = קבוצת מודולים. התוויות הן של האשף; האתר והתוכנה שומרים את רשימת המודולים.
 * • kind נקבע בקוד החיבור ולא משתנה: מחשב של ספק מריץ רק supplier-print / printers / cache, ומחשב של המפעל אף פעם לא supplier-print.
 * • הפקודות לשרת: רשימה סגורה (SERVER_VERBS). אין פועל שמריץ קוד, סקריפט מכתובת, SQL או משנה הרשאות.
 */

import type { HashParitySummary } from "@/lib/mes/rules/hash-parity";

export type ServerKind = "plant" | "supplier";

export const SERVER_ROLES = ["main", "print", "erp", "whatsapp", "attendance", "kiosk", "ci", "supplier-print"] as const;
export type ServerRole = (typeof SERVER_ROLES)[number];

/** המודולים שכל תפקיד מדליק (§1, טבלת התפקידים) */
export const ROLE_MODULES: Record<ServerRole, readonly string[]> = {
  main: ["backup", "monitor", "cache", "files"],
  print: ["print", "printers", "cache"],
  erp: ["erp-hashavshevet"],
  whatsapp: ["whatsapp"],
  // ייצוא הנוכחות לעדכנית (שילוב 10.12): מעביר את adclock.dat שהמנהל כבר יצר ב־/hours לתיקייה של עדכנית, watch → parity → live
  // + גשר לומן (הבעלים 15.12): קורא את ההחתמות משעון לומן ברשת (קריאה בלבד) ומשלים באתר את מה שחסר, במקום המשימה של 20:00 במחשב של איש ה־IT לשעבר
  attendance: ["adkanit", "lumen"],
  // שעון הכניסה (הבעלים 13.12): ה־QR מצויר בשרת לפי השעה של האתר ומוגש ברשת המקומית (פורט 8788), עם מעבר לשרת הגיבוי
  kiosk: ["kiosk"],
  // מריץ בדיקות (הבעלים 14.12, אחרי שתקציב GitHub Actions נגמר): המריץ של GitHub ב־WSL2 על GOLD SERVER, רק בשרתים של אות הזהב עצמה (vendorOnly)
  ci: ["ci-runner"],
  "supplier-print": ["supplier-print", "printers", "cache"],
};

export const SERVER_MODULES = ["backup", "monitor", "cache", "files", "print", "printers", "erp-hashavshevet", "whatsapp", "supplier-print", "offline", "adkanit", "lumen", "time", "kiosk", "ci-runner"] as const;
export type ServerModule = (typeof SERVER_MODULES)[number];

/** מחשב של ספק: רק אלה, מה שהאתר או השרת יגידו (§5a) */
export const SUPPLIER_MODULES: readonly ServerModule[] = ["supplier-print", "printers", "cache"];

export const PLANT_PROFILES = ["gold-server", "main-server", "print-only", "customer-default"] as const;
export const SERVER_PROFILES = [...PLANT_PROFILES, "external-supplier"] as const;
export type ServerProfile = (typeof SERVER_PROFILES)[number];

/** הפרופיל רק מציע אילו תפקידים לסמן באשף (§1). מחבר חשבשבת לא מסומן מראש בשום פרופיל */
export const PROFILE_ROLES: Record<ServerProfile, readonly ServerRole[]> = {
  // the owner 16.12 ("תוכנת השרת היא גיבוי אמיתי"): GOLD SERVER and MAIN SERVER pre-tick the same local roles, so a backup is a full install
  "gold-server": ["main", "print", "whatsapp", "attendance", "kiosk"],
  "main-server": ["main", "print", "whatsapp", "attendance", "kiosk"],
  "print-only": ["print"],
  "customer-default": ["main", "print", "kiosk"],
  "external-supplier": ["supplier-print"],
};

/**
 * תפקידים שהפרופיל מראה כ"שייך למחשב הזה, אבל כבוי" (שלב 11, docs/specs/gold-flow-server.md §10): מוצעים ואפשר לסמן אותם כשהדרישה
 * מתקיימת, אבל אף פעם לא מסומנים מראש. MAIN SERVER: מחבר חשבשבת (הבעלים 1.12 ההחלטה 6: התוכנה מתחברת לחשבשבת; הבעלים 7.12: בחשבון
 * שמריץ היום את משימות חשבשבת) נשאר כבוי עד שהשלבים שלו (13–17) עולים, כל אחד ב"כן" של הבעלים.
 */
export const PROFILE_OFF_ROLES: Record<ServerProfile, readonly ServerRole[]> = {
  // GOLD SERVER: מריץ הבדיקות מוצע (כבוי עד שמסמנים ומדביקים קוד רישום). אצל לקוח הוא לא מוצג בכלל (roles.json vendorOnly)
  "gold-server": ["ci"],
  "main-server": ["erp"],
  "print-only": [],
  "customer-default": [],
  "external-supplier": [],
};

export const kindOfProfile = (p: ServerProfile): ServerKind => (p === "external-supplier" ? "supplier" : "plant");
export const isProfile = (v: unknown): v is ServerProfile => typeof v === "string" && (SERVER_PROFILES as readonly string[]).includes(v);

/** התפקידים שמחשב מהסוג הזה רשאי לדווח: ספק רק supplier-print; מפעל הכול חוץ ממנו */
export function rolesFor(kind: ServerKind, reported: unknown): ServerRole[] {
  const list = Array.isArray(reported) ? reported : [];
  const ok = (r: ServerRole) => (kind === "supplier" ? r === "supplier-print" : r !== "supplier-print");
  return SERVER_ROLES.filter((r) => list.includes(r) && ok(r));
}

/** המודולים שמחשב מהסוג הזה רשאי להריץ, מתוך מה שהוא דיווח */
export function modulesFor(kind: ServerKind, reported: unknown): ServerModule[] {
  const list = Array.isArray(reported) ? reported : [];
  const ok = (m: ServerModule) => (kind === "supplier" ? SUPPLIER_MODULES.includes(m) : m !== "supplier-print");
  return SERVER_MODULES.filter((m) => list.includes(m) && ok(m));
}

export function suggestedModules(profile: ServerProfile): ServerModule[] {
  const mods = new Set(PROFILE_ROLES[profile].flatMap((r) => ROLE_MODULES[r]));
  return modulesFor(kindOfProfile(profile), [...mods]);
}

// ── קוד החיבור: 8 תווים, Crockford base32, בשתי קבוצות (7KQ3-9XMP), רבע שעה, פעם אחת ──
export const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const PAIR_CODE_MINUTES = 15;
/** ניסיונות שנכשלו על קוד נכון (מפתח פגום וכו'): בחמישי הקוד נשרף */
export const PAIR_TRIES_PER_CODE = 5;
/** ניסיונות חיבור מאותה כתובת IP בשעה */
export const PAIR_TRIES_PER_IP_HOUR = 20;
/** ניסיונות חיבור שנכשלו בשעה, מכל הכתובות יחד: מעבר לזה החיבור סגור עד שהשעה עוברת */
export const PAIR_FAILS_PER_HOUR = 200;

/** Crockford: O→0, I/L→1, בלי רווחים ומקפים. לא 8 תווים מהאלפבית — null (לא מנחשים) */
export function normalizeServerCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const raw = input.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (raw.length !== 8 || [...raw].some((ch) => !CROCKFORD.includes(ch))) return null;
  return raw;
}

/** בתים אקראיים → קוד. כל בית נותן תו אחד (256 מתחלק ב־32, אין הטיה) */
export function codeFromBytes(bytes: Uint8Array): string {
  if (bytes.length < 8) throw new Error("need 8 random bytes");
  return [...bytes.slice(0, 8)].map((b) => CROCKFORD[b % 32]).join("");
}

export const formatServerCode = (raw: string) => `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;

// ── פקודות (§9) ──
export const SERVER_VERBS = ["pin", "rollback", "selftest", "send-logs", "rediscover", "rotate-key", "cutover", "erp-read", "set-roles"] as const;
export type ServerVerb = (typeof SERVER_VERBS)[number];
export const CUTOVER_MODES = ["watch", "parity", "live"] as const;
/** המודולים של חשבשבת: אין להם פקודת cutover מהאתר (checkCommand) */
export const ERP_SERVER_MODULES: readonly ServerModule[] = ["erp-hashavshevet"];
const VERSION_RE = /^\d{1,3}\.\d{1,3}\.\d{1,4}$/;

// ── erp-read (stage 14 slice): one page of the Hashavshevet import, customers or items, read only by the ERP module ──
export const ERP_READ_KINDS = ["customers", "items"] as const;
export type ErpReadKind = (typeof ERP_READ_KINDS)[number];
/** rows per page, and the last page the site may ask for (gold-flow-server/app/src/erp-hashavshevet/erp-read.mjs, the same numbers) */
export const ERP_PAGE_SIZE = 500;
export const ERP_MAX_PAGE = 199;
export const ERP_COMPANY_RE = /^[A-Za-z0-9_]{1,64}$/;
/** the columns a page may carry per kind; any other key is dropped on arrival */
export const ERP_READ_COLUMNS: Record<ErpReadKind, readonly string[]> = {
  customers: ["key", "name", "taxId", "address", "city", "phone", "email", "agent", "agentName", "terms"],
  items: ["key", "name", "alterNum", "currency", "price"],
};
export const isErpReadKind = (v: unknown): v is ErpReadKind => typeof v === "string" && (ERP_READ_KINDS as readonly string[]).includes(v);
/**
 * The customer accounts study (the owner 13.12.2026; gold-flow-server/app/src/erp-hashavshevet/accounts-study.mjs): the same erp-read command
 * with its own kind, read only, its text to /api/server/erp-study (not a page of rows). Before GOLD FLOW writes a new customer's account.
 */
export const ERP_STUDY_KIND = "accounts-study";
export const ERP_STUDY_MAX = 200_000;

/** the import step's choices: a file always, Hashavshevet only with the plant's Hashavshevet server online now */
export const erpSourceOptions = (avail: { available: boolean } | null): ("file" | "hashavshevet")[] => (avail?.available ? ["file", "hashavshevet"] : ["file"]);

/** a page's rows as the site keeps them: at most ERP_PAGE_SIZE, only the kind's columns, every value a short string */
export function cleanErpRows(kind: ErpReadKind, rows: unknown): Record<string, string>[] {
  const cols = ERP_READ_COLUMNS[kind];
  return (Array.isArray(rows) ? rows : []).slice(0, ERP_PAGE_SIZE).map((r) => {
    const o = r && typeof r === "object" ? (r as Record<string, unknown>) : {};
    const out: Record<string, string> = {};
    for (const c of cols) {
      const v = o[c];
      out[c] = v === null || v === undefined || typeof v === "object" ? "" : String(v).trim().slice(0, 200);
    }
    return out;
  });
}

// ── set-roles (the owner 15.12, "כן, לבנות מהאתר"): the owner turns a plant server's roles on / off from the servers page, no wizard click ──
/**
 * The roles the site may switch. Never "erp" (its Windows account and password are typed on the computer) and never "supplier-print".
 * "ci" only where the profile offers it (GOLD SERVER: vendorOnly in roles.json). The server applies the change with its SYSTEM updater
 * (gold-flow-server/host/src/Setup/RolesRequest.cs), which checks the same list again.
 */
export const SITE_SWITCHABLE_ROLES = ["main", "print", "whatsapp", "attendance", "kiosk", "ci"] as const satisfies readonly ServerRole[];
export function switchableRoles(profile: unknown): ServerRole[] {
  const ciOffered = isProfile(profile) && [...PROFILE_ROLES[profile], ...PROFILE_OFF_ROLES[profile]].includes("ci");
  return SITE_SWITCHABLE_ROLES.filter((r) => r !== "ci" || ciOffered);
}
/**
 * The setup's ticks the site may set with the roles (the owner 16.12: a backup server is a full install, set from the site): the time source
 * for the plant's PCs, the offline copy, the files mirror live, the backup copy live. RolesRequest.Ticks on the server, the same list.
 */
export const SITE_TICKS = ["time", "offline-copy", "files", "backup"] as const;
/** GitHub's runner registration token: letters and digits, valid one hour (the same check as CiRunner.ValidToken) */
export const CI_TOKEN_RE = /^[A-Za-z0-9]{20,100}$/;
const roleList = (v: unknown): string[] =>
  String(v ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

/**
 * פקודה תקינה או סיבה. args נבנים מחדש מהשדות המותרים בלבד — שום שדה נוסף לא מגיע לשרת.
 * cutover: רק למודול שהמחשב רשאי להריץ (ספק: רק המודולים שלו).
 */
export function checkCommand(kind: ServerKind, verb: unknown, args: unknown, profile?: unknown): { verb: ServerVerb; args: Record<string, string> } | { error: string } {
  if (typeof verb !== "string" || !(SERVER_VERBS as readonly string[]).includes(verb)) return { error: "verb" };
  const a = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
  const v = verb as ServerVerb;
  if (v === "pin") {
    // "" takes the pin off: the server goes back to its ring (owner button on the servers screen, the owner 16.12)
    const version = String(a.version ?? "");
    return version === "" || VERSION_RE.test(version) ? { verb: v, args: { version } } : { error: "version" };
  }
  if (v === "erp-read") {
    // Hashavshevet is the plant's: a supplier's computer never runs a read
    if (kind !== "plant") return { error: "kind" };
    const k = String(a.kind ?? "");
    if (k === ERP_STUDY_KIND) {
      const company = String(a.company ?? "");
      if (company && !ERP_COMPANY_RE.test(company)) return { error: "company" };
      return { verb: v, args: { kind: k, ...(company ? { company } : {}) } };
    }
    if (!isErpReadKind(k)) return { error: "erp-kind" };
    const page = Number(a.page ?? 0);
    if (!Number.isInteger(page) || page < 0 || page > ERP_MAX_PAGE) return { error: "page" };
    const company = String(a.company ?? "");
    if (company && !ERP_COMPANY_RE.test(company)) return { error: "company" };
    return { verb: v, args: { kind: k, page: String(page), ...(company ? { company } : {}) } };
  }
  if (v === "set-roles") {
    if (kind !== "plant") return { error: "kind" };
    const allowed = switchableRoles(profile) as string[];
    const on = roleList(a.on);
    const off = roleList(a.off);
    const tickOn = roleList(a.tickOn);
    const tickOff = roleList(a.tickOff);
    if (!on.length && !off.length && !tickOn.length && !tickOff.length) return { error: "roles" };
    if ([...on, ...off].some((r) => !allowed.includes(r))) return { error: "roles" };
    if (new Set([...on, ...off]).size !== on.length + off.length) return { error: "roles" };
    if ([...tickOn, ...tickOff].some((x) => !(SITE_TICKS as readonly string[]).includes(x))) return { error: "ticks" };
    if (new Set([...tickOn, ...tickOff]).size !== tickOn.length + tickOff.length) return { error: "ticks" };
    const ticks = { ...(tickOn.length ? { tickOn: tickOn.join(",") } : {}), ...(tickOff.length ? { tickOff: tickOff.join(",") } : {}) };
    const ciToken = String(a.ciToken ?? "").trim();
    // a new CI runner needs GitHub's registration token; it rides with this one command only (removed from the row when it is done)
    if (on.includes("ci") && !CI_TOKEN_RE.test(ciToken)) return { error: "ci-token" };
    if (!on.includes("ci") && ciToken) return { error: "ci-token" };
    return { verb: v, args: { on: on.join(","), off: off.join(","), ...ticks, ...(ciToken ? { ciToken } : {}) } };
  }
  if (v === "cutover") {
    const module = String(a.module ?? "");
    const mode = String(a.mode ?? "");
    if (!modulesFor(kind, [module]).length) return { error: "module" };
    // חשבשבת עוברת חלק אחרי חלק, כל חלק בשלב שלו וב"כן" של הבעלים (§10), אף פעם לא בפקודה מהמסך: בגרסה הזו אין פקודה שמגיעה לכתיבה בחשבשבת
    if (ERP_SERVER_MODULES.includes(module as ServerModule)) return { error: "erp-part" };
    if (!(CUTOVER_MODES as readonly string[]).includes(mode)) return { error: "mode" };
    return { verb: v, args: { module, mode } };
  }
  return { verb: v, args: {} };
}

/** אירועים שהשרת עצמו רשאי לדווח (POST event). paired / revoked / token_refused / command נכתבים רק באתר */
export const SERVER_REPORTED_EVENTS = ["update_applied", "update_refused", "rollback", "cutover", "selftest"] as const;

// ── מי רשאי לקרוא לאיזו כתובת (§5a): ספק — רק הרשימה הזו; כל השאר 403 ונרשם token_refused ──
export const SUPPLIER_ENDPOINTS = [
  "/api/server/hello",
  "/api/server/token",
  "/api/server/discovery",
  "/api/server/command-result",
  "/api/server/event",
  "/api/server/logs",
  "/api/server/release",
  "/api/print-agent/hello",
  "/api/print-agent/jobs",
  "/api/print-agent/result",
] as const;
/** אף פעם לא בטוקן של שרת, גם לא של מפעל: חשבשבת נשארת רק עם מפתח nhs_ (§2) */
const NEVER_BY_SERVER_TOKEN = [/^\/api\/hash-/];
/** רק מחשב של המפעל, ורק כשהמודול שלו דולק (§3) */
const PLANT_MODULE_ENDPOINTS: [RegExp, ServerModule][] = [
  [/^\/api\/meals-relay\//, "whatsapp"],
  [/^\/api\/gold-host\/backup$/, "backup"],
  [/^\/api\/print-agent\//, "print"],
];

export function serverMayCall(claims: { kind: ServerKind; modules: readonly string[] }, path: string): boolean {
  const clean = path.split("?")[0]!.replace(/\/+$/, "");
  if (NEVER_BY_SERVER_TOKEN.some((re) => re.test(clean))) return false;
  if (claims.kind === "supplier") return SUPPLIER_ENDPOINTS.some((e) => clean === e || (e === "/api/server/release" && clean.startsWith(`${e}/`)));
  // רשימת הקבצים והייצוא (שלב 10, קריאה בלבד): רק מחשב של המפעל שהמודול `files` דולק בו
  if (clean === "/api/server/files") return claims.modules.includes("files");
  // דפי הייבוא מחשבשבת (erp-read, קריאה בלבד): רק מחשב של המפעל שהמודול erp-hashavshevet דולק בו
  if (clean === "/api/server/erp-rows") return claims.modules.includes("erp-hashavshevet");
  // בדיקת טבלאות הלקוחות בחשבשבת (the owner 13.12, קריאה בלבד): רק מחשב של המפעל שהמודול erp-hashavshevet דולק בו
  if (clean === "/api/server/erp-study") return claims.modules.includes("erp-hashavshevet");
  // פתיחת חשבון לקוח בחשבשבת (the owner 13.12, נתיב B): רק מחשב של המפעל שהמודול erp-hashavshevet דולק בו
  if (clean === "/api/server/hash-account/decide" || clean === "/api/server/hash-account/result") return claims.modules.includes("erp-hashavshevet");
  if (clean.startsWith("/api/server/hash-account/")) return false;
  // ההשוואה של שאילתות חשבשבת (שלב 14, קריאה בלבד): רק מחשב של המפעל שהמודול erp-hashavshevet דולק בו
  if (clean.startsWith("/api/server/hash-query/")) return clean === "/api/server/hash-query/watch" && claims.modules.includes("erp-hashavshevet");
  // התמונה לדף הלא מקוון (שלב 18, קריאה בלבד): רק מחשב של המפעל שהמודול `offline` דולק בו
  if (clean === "/api/server/offline") return claims.modules.includes("offline");
  // קבצי הנוכחות לעדכנית (adkanit, קריאה בלבד): רק מחשב של המפעל שהמודול adkanit דולק בו
  if (clean === "/api/server/attendance-exports") return claims.modules.includes("adkanit");
  // שעוני הכניסה של המפעל והשעה של האתר (שעון כניסה, קריאה בלבד): רק מחשב של המפעל שהמודול kiosk דולק בו
  if (clean === "/api/server/kiosks") return claims.modules.includes("kiosk");
  // גשר לומן (הבעלים 15.12): ההחתמות משעון לומן, רק ממחשב של המפעל שהמודול lumen דולק בו
  if (clean === "/api/server/lumen-punches") return claims.modules.includes("lumen");
  // the cloud backups through the site (the owner 16.12): only a computer of the plant whose backup module is on
  if (clean === "/api/server/backup-cloud") return claims.modules.includes("backup");
  // the night's backup made on the server when the cloud has none by 04:00 (the owner 17.12): the same module only
  if (clean === "/api/server/backup-db") return claims.modules.includes("backup");
  if (clean.startsWith("/api/server/")) return clean !== "/api/server/pair";
  const mod = PLANT_MODULE_ENDPOINTS.find(([re]) => re.test(clean));
  return mod ? claims.modules.includes(mod[1]) : false;
}

// ── שחרורים (§7): איזו גרסה להציע לשרת ──
export type ReleaseRow = { version: string; urgency: "normal" | "critical"; publishedAt: string; paused: boolean; manifestUrl: string; manifestSha256: string };
/** עדכון רגיל: GOLD-SERVER (ring first) מיד, כל השאר 24 שעות תקינות אחרי שעבר בו, ורק אם לא נעצר (חזרה לאחור עוצרת אותו) */
export const NORMAL_DELAY_HOURS = 24;

export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/**
 * מה ידוע על הטבעת הראשונה (GOLD-SERVER): האם יש בכלל שרת כזה, ומתי כל גרסה עברה אצלו את בדיקת הבריאות (update_applied).
 * עדכון רגיל מגיע לשאר השרתים רק 24 שעות תקינות אחרי שעבר ב־GOLD-SERVER (the owner 1.12, §7). אין שרת בטבעת הראשונה: 24 שעות מהפרסום.
 */
export type FirstRing = { exists: boolean; appliedAt: Record<string, string> };

/**
 * הגרסה שהשרת צריך עכשיו, או null. שרת מוצמד מקבל רק את הגרסה שהוצמד אליה (גם כשיש קריטי, והמסך מראה את זה באדום).
 * קריטי: כולם מיד. רגיל: ring first מיד, השאר 24 שעות אחרי שהגרסה עברה אצל ring first. גרסה שנעצרה (חזרה לאחור) לא מוצעת.
 */
/**
 * The release a server should run. Only a pin moves a server back: unpinned, a release older than what the server already runs, or older
 * than its installed host's own bundle, is never offered (MAIN SERVER 15.12: on core 0.22.0 / host 0.24.1 it was offered 0.21.0 and
 * 0.21.1 as they came due on the 24 h ring, applied them, failed the health gate twice and paused both releases for everyone).
 */
export function releaseFor(server: { ring: "first" | "main"; pinnedVersion: string; running?: string; host?: string }, releases: readonly ReleaseRow[], now: Date, firstRing: FirstRing = { exists: false, appliedAt: {} }): ReleaseRow | null {
  if (server.pinnedVersion) return releases.find((r) => r.version === server.pinnedVersion) ?? null;
  const ver = (v: string | undefined) => (v && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(v) ? v : "0.0.0");
  const floor = compareVersions(ver(server.running), ver(server.host)) >= 0 ? ver(server.running) : ver(server.host);
  const day = NORMAL_DELAY_HOURS * 3600_000;
  const due = releases.filter((r) => {
    if (r.paused) return false;
    if (r.urgency === "critical" || server.ring === "first") return true;
    if (!firstRing.exists) return now.getTime() - new Date(r.publishedAt).getTime() >= day;
    const at = firstRing.appliedAt[r.version];
    return !!at && now.getTime() - new Date(at).getTime() >= day;
  });
  const best = due.sort((a, b) => compareVersions(b.version, a.version))[0] ?? null;
  return best && compareVersions(best.version, floor) >= 0 ? best : null;
}

/** קריטי שממתין לשרת מוצמד: המסך מסמן באדום */
export function criticalBlocked(server: { pinnedVersion: string; version: string }, releases: readonly ReleaseRow[]): boolean {
  if (!server.pinnedVersion) return false;
  return releases.some((r) => r.urgency === "critical" && !r.paused && compareVersions(r.version, server.version || "0.0.0") > 0);
}

// ── מצב במסך ──
/**
 * דיווח (hello) כל 15 דקות בערך (הבעלים 2.12: "כל דקה דיווח זה מוגזם!"), ומיד כשמשהו באמת משתנה. אז "נראה לאחרונה" צהוב אחרי 20 דקות
 * בלי דיווח ואדום אחרי 35 — לא אחרי 2. פקודות מהמסך נלקחות בדיווח הבא (עד 15 דקות).
 */
export const SERVER_POLL_SECONDS = 900;
export const SERVER_LATE_MIN = 20;
export const SERVER_SILENT_MIN = 35;
export type ServerState = "online" | "late" | "silent" | "never" | "revoked";

export function serverState(s: { revokedAt: string | null; lastHelloAt: string | null }, now: Date): ServerState {
  if (s.revokedAt) return "revoked";
  if (!s.lastHelloAt) return "never";
  const ago = now.getTime() - new Date(s.lastHelloAt).getTime();
  if (ago < SERVER_LATE_MIN * 60_000) return "online";
  return ago < SERVER_SILENT_MIN * 60_000 ? "late" : "silent";
}

/**
 * The servers list (ניהול ← שרתים): a pairing that was disconnected before it ever said hello is not a computer (the owner 14.12.2026: "למה אני
 * רואה פעמיים את GOLD-SERVER?" — the 13.12 pairing of GOLD SERVER that was abandoned at 21:10 stayed as a third row "מנותק · אף פעם").
 */
export const shownServers = <T extends { revokedAt: string | null; lastHelloAt: string | null }>(list: readonly T[]): T[] =>
  list.filter((s) => !(s.revokedAt && !s.lastHelloAt));

/** טוקן גישה: שעה */
export const TOKEN_TTL_S = 3600;
/** nonce לחתימה: שתי דקות */
export const NONCE_TTL_S = 120;

/** שורה במסך ניהול ← שרתים */
export type ServerView = {
  id: string;
  kind: ServerKind;
  name: string;
  computer: string;
  partnerId: string;
  supplierName: string;
  profile: string;
  roles: string[];
  modules: string[];
  /** מצב כל מודול כפי שהשרת דיווח (status.modules) */
  moduleStates: Record<string, string>;
  /** מקום פנוי בכונן הנתונים (status.disk.freeGb) */
  diskFreeGb: number | null;
  /** מראה הקבצים והמטמון (שלב 10): מה שהמודול דיווח, אחרי ניקוי. null — לא דיווח */
  files: StorageFacts | null;
  cache: StorageFacts | null;
  /** שורת האבטחה (status.security): חתימה, הצפנה, הרשאות, חומת אש. null — השרת לא דיווח */
  security: SecurityFacts | null;
  /** עותק הגיבוי המקומי (status.modules.backup, שלב 24): המצב, היום החדש ביותר שנבדק. null — לא דיווח */
  backup: BackupFacts | null;
  /** the installed package's own version (status.host); "" when the server did not report it */
  hostVersion: string;
  /** the host updater's last run (status.hostUpdate, 0.24.0); null when it never ran or the install is the MSIX package */
  hostUpdate: HostUpdateFacts | null;
  version: string;
  pinnedVersion: string;
  ring: "first" | "main";
  pairedAt: string;
  lastHelloAt: string | null;
  revokedAt: string | null;
  pendingCommands: number;
  /** a set-roles command waits for the server's updater (up to 30 minutes) */
  rolesPending: boolean;
  /** install.ps1's last log lines while the CI runner is not running */
  ciSetup: string[];
  /** מדפסות שהשרת מצא (status.discovery.printers), רק כשיש לו תפקיד הדפסה */
  printers: PrinterFindings;
  /** ההשוואה של שאילתות חשבשבת (שלב 14) ב־30 הימים האחרונים, רק לשרת עם המודול erp-hashavshevet. ספירות ושמות חלקים בלבד */
  hashParity: HashParitySummary | null;
};

/** מה שהמסך מראה מתוך status שהשרת שלח: מצב לכל מודול מוכר (מחרוזת קצרה), והמקום הפנוי. כל השאר לא יוצא מהשרת */
/** מה מודול אחסון (files / cache) מדווח על עצמו: רק מספרים, תאריך ושורת שגיאה קצרה */
export type StorageFacts = { mode: string; files: number; bytes: number; capBytes: number; remoteFiles: number; remoteBytes: number; lastSyncAt: string | null; exportDay: string | null; error: string };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
export function storageFacts(v: unknown): StorageFacts | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const at = typeof o.lastSyncAt === "string" && !Number.isNaN(Date.parse(o.lastSyncAt)) ? new Date(o.lastSyncAt).toISOString() : null;
  const day = typeof o.exportDay === "string" && /^\d{4}-\d{2}-\d{2}$/.test(o.exportDay) ? o.exportDay : null;
  return {
    mode: typeof o.mode === "string" && /^[a-z-]{1,12}$/.test(o.mode) ? o.mode : "",
    files: Math.round(num(o.files)),
    bytes: num(o.bytes),
    capBytes: num(o.capBytes),
    remoteFiles: Math.round(num(o.remoteFiles)),
    remoteBytes: num(o.remoteBytes),
    lastSyncAt: at,
    exportDay: day,
    // שורה קצרה בלי תווי בקרה: מגיעה ממחשב בשטח, ומוצגת במסך
    // eslint-disable-next-line no-control-regex
    error: typeof o.why === "string" ? o.why.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 120) : "",
  };
}

/**
 * מה מודול הגיבוי דיווח ב־hello (שלב 24, הבעלים 13.12 פריט 9): live = המחשב הזה הוא העותק של המפעל, latestDay — התווית של העותק החדש ביותר
 * שנבדק (גילו נספר כמו של העותק הישן, rules/ops-center backupAgeMin), newestAt — מתי נבדק, why — שורת תקלה קצרה. רק מספרים ותאריכים.
 */
export type BackupFacts = { mode: "live" | "watch"; kept: number; latestDay: string; newestAt: string | null; why: string };
export function backupFacts(v: unknown): BackupFacts | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  return {
    mode: o.mode === "live" ? "live" : "watch",
    kept: Math.round(num(o.kept)),
    latestDay: typeof o.latestDay === "string" && /^\d{4}-\d{2}-\d{2}$/.test(o.latestDay) ? o.latestDay : "",
    newestAt: typeof o.newestAt === "string" && !Number.isNaN(Date.parse(o.newestAt)) ? new Date(o.newestAt).toISOString() : null,
    // eslint-disable-next-line no-control-regex
    why: typeof o.why === "string" ? o.why.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 120) : "",
  };
}

/** מה השרת דיווח על האבטחה שלו: לכל אחד כן / לא, null = לא דווח */
export const SECURITY_ITEMS = ["signed", "encrypted", "permissions", "firewall"] as const;
export type SecurityItem = (typeof SECURITY_ITEMS)[number];
export type SecurityFacts = Record<SecurityItem, boolean | null>;
export function securityFacts(v: unknown): SecurityFacts | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const out = Object.fromEntries(SECURITY_ITEMS.map((k) => [k, typeof o[k] === "boolean" ? (o[k] as boolean) : null])) as SecurityFacts;
  // שרת 0.15.0 מדווח הצפנה כ־bitlocker של כונן הנתונים: on = כן, off = לא, encrypting / unknown = עוד לא ידוע
  if (out.encrypted === null && o.bitlocker === "on") out.encrypted = true;
  if (out.encrypted === null && o.bitlocker === "off") out.encrypted = false;
  return SECURITY_ITEMS.some((k) => out[k] !== null) ? out : null;
}

/** the host updater's last run (status.hostUpdate, 0.24.0 classic installs): installing a version, kept it, failed, or went back */
export const HOST_UPDATE_STATES = ["installing", "good", "failed", "rolled-back"] as const;
export type HostUpdateFacts = { state: (typeof HOST_UPDATE_STATES)[number]; target: string };
export function hostUpdateFacts(v: unknown): HostUpdateFacts | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const state = (HOST_UPDATE_STATES as readonly unknown[]).includes(o.state) ? (o.state as HostUpdateFacts["state"]) : null;
  const target = typeof o.target === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(o.target) ? o.target : "";
  return state && target ? { state, target } : null;
}

export function statusSummary(status: unknown): { moduleStates: Record<string, string>; diskFreeGb: number | null; files: StorageFacts | null; cache: StorageFacts | null; security: SecurityFacts | null; backup: BackupFacts | null; hostVersion: string; hostUpdate: HostUpdateFacts | null; ciSetup: string[] } {
  const s = status && typeof status === "object" ? (status as Record<string, unknown>) : {};
  const mods = s.modules && typeof s.modules === "object" ? (s.modules as Record<string, unknown>) : {};
  const moduleStates: Record<string, string> = {};
  for (const m of SERVER_MODULES) {
    const v = mods[m];
    const state = typeof v === "string" ? v : v && typeof v === "object" ? (v as Record<string, unknown>).state : undefined;
    if (typeof state === "string" && /^[a-z_-]{1,30}$/.test(state)) moduleStates[m] = state;
  }
  const disk = s.disk && typeof s.disk === "object" ? (s.disk as Record<string, unknown>).freeGb : undefined;
  return { moduleStates, diskFreeGb: typeof disk === "number" && Number.isFinite(disk) ? Math.round(disk * 10) / 10 : null, files: storageFacts(mods.files), cache: storageFacts(mods.cache), security: securityFacts(s.security), backup: backupFacts(mods.backup), hostVersion: typeof s.host === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(s.host) ? s.host : "", hostUpdate: hostUpdateFacts(s.hostUpdate), ciSetup: ciSetupLines(mods["ci-runner"]) };
}

/** install.ps1's last log lines (redacted on the server) while the CI runner is not running (16.12: why it never came up, without the computer) */
export function ciSetupLines(v: unknown): string[] {
  const lines = v && typeof v === "object" ? (v as Record<string, unknown>).setup : null;
  return Array.isArray(lines) ? lines.filter((x): x is string => typeof x === "string").slice(-12).map((x) => x.slice(0, 200)) : [];
}

/**
 * The installed package (the exe: setup window, roles, "שינוי תפקידים") is older than the one on /downloads? The signed update moves
 * only the Node core, so a server can show a new version while its window is still the old package's (GOLD SERVER 14.12: core 0.20.0
 * on package 0.13.0, no CI role in its setup). Unknown on either side = not behind.
 */
export function hostBehind(host: string, latest: string): boolean {
  const parse = (v: string) => (/^\d+\.\d+\.\d+$/.test(v) ? v.split(".").map(Number) : null);
  const a = parse(host);
  const b = parse(latest);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

// ── גילוי מדפסות (docs/specs/gold-flow-server.md §4): רק תפקיד הדפסה, רק קריאה; האתר שומר מה שהשרת מצא ולא מאמין לו ──
export const PRINTER_PARTS = ["local", "network"] as const;
export type PrinterPart = (typeof PRINTER_PARTS)[number];
/** מדפסת שנמצאה: מקומית (WMI + פרופילים של משתמשים) או ברשת (פורט 9100/631, SNMP, כותרת HTTP) */
export type PrinterFinding = {
  name: string;
  driver: string;
  port: string;
  ip: string;
  model: string;
  shared: boolean;
  /** "seen only by user X": מותקנת רק בפרופיל של המשתמש הזה, השירות לא רואה אותה (למשל תור הפקס "Lexmark Universal Fax") */
  seenOnlyBy: string;
  /** מספרי הפורטים הפתוחים שנמצאו ברשת (9100, 631) */
  openPorts: number[];
  /** יש כבר מדפסת באתר עם אותו תור (נקבע באתר לפי serverPrinterIds, לא לפי מה שהשרת טוען) */
  known: boolean;
};
export type PrinterFindings = { local: PrinterFinding[]; network: PrinterFinding[]; localAt: string | null; networkAt: string | null; networkOn: boolean };
export const NO_PRINTER_FINDINGS: PrinterFindings = { local: [], network: [], localAt: null, networkAt: null, networkOn: false };
export const MAX_PRINTERS_PER_PART = 100;

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\p{Cc}/gu, " ").trim().slice(0, max) : "");
const IPV4 = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
/** כתובת פרטית של הרשת המקומית בלבד (10/8, 172.16/12, 192.168/16, 169.254/16) או לולאה: גילוי לא מדווח על כתובת באינטרנט */
export function isLocalIpv4(ip: string): boolean {
  if (!IPV4.test(ip)) return false;
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || a === 127;
}

/**
 * מה שהשרת שלח ב־POST /api/server/discovery, אחרי ניקוי: רשימה אחת (local או network), עד 100 מדפסות, מחרוזות קצרות בלי תווי בקרה,
 * כתובות IPv4 מקומיות בלבד. כל מה שלא מוכר נזרק. { error } כשהצורה לא מדפסות בכלל.
 */
export function checkPrinterDiscovery(input: unknown): { part: PrinterPart; at: string; networkOn: boolean; printers: Omit<PrinterFinding, "known">[] } | { error: string } {
  const o = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  if (o.kind !== "printers") return { error: "kind" };
  if (!(PRINTER_PARTS as readonly string[]).includes(String(o.part))) return { error: "part" };
  if (!Array.isArray(o.printers)) return { error: "printers" };
  const part = o.part as PrinterPart;
  const printers: Omit<PrinterFinding, "known">[] = [];
  const seen = new Set<string>();
  for (const raw of o.printers.slice(0, MAX_PRINTERS_PER_PART * 2)) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const ip = clean(r.ip, 15);
    const f = {
      name: clean(r.name, 120),
      driver: clean(r.driver, 120),
      port: clean(r.port, 80),
      ip: isLocalIpv4(ip) ? ip : "",
      model: clean(r.model, 160),
      shared: r.shared === true,
      seenOnlyBy: part === "local" ? clean(r.seenOnlyBy, 80) : "",
      openPorts: Array.isArray(r.openPorts) ? [...new Set(r.openPorts.filter((p): p is number => p === 9100 || p === 631))].sort((a, b) => a - b) : [],
    };
    if (!f.name && !f.ip) continue;
    const key = `${f.name}|${f.ip}|${f.seenOnlyBy}`;
    if (seen.has(key)) continue;
    seen.add(key);
    printers.push(f);
    if (printers.length >= MAX_PRINTERS_PER_PART) break;
  }
  const at = typeof o.at === "string" && !Number.isNaN(Date.parse(o.at)) ? new Date(o.at).toISOString() : "";
  return { part, at, networkOn: o.networkOn === true, printers };
}

/** מה שהמסך מראה מתוך status.discovery.printers (נשמר בצד האתר, כבר נוקה) */
export function printerFindings(status: unknown): PrinterFindings {
  const d = status && typeof status === "object" ? (status as Record<string, unknown>).discovery : null;
  const p = d && typeof d === "object" ? (d as Record<string, unknown>).printers : null;
  if (!p || typeof p !== "object") return NO_PRINTER_FINDINGS;
  const o = p as Record<string, unknown>;
  const list = (v: unknown): PrinterFinding[] =>
    Array.isArray(v)
      ? v.slice(0, MAX_PRINTERS_PER_PART).map((x) => {
          const r = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
          return {
            name: clean(r.name, 120),
            driver: clean(r.driver, 120),
            port: clean(r.port, 80),
            ip: isLocalIpv4(clean(r.ip, 15)) ? clean(r.ip, 15) : "",
            model: clean(r.model, 160),
            shared: r.shared === true,
            seenOnlyBy: clean(r.seenOnlyBy, 80),
            openPorts: Array.isArray(r.openPorts) ? r.openPorts.filter((n): n is number => n === 9100 || n === 631) : [],
            known: r.known === true,
          };
        })
      : [];
  const at = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null);
  return { local: list(o.local), network: list(o.network), localAt: at(o.localAt), networkAt: at(o.networkAt), networkOn: o.networkOn === true };
}

// ── the backup module's report (stage 7: docs/specs/gold-flow-server.md §5, §10; POST /api/gold-host/backup) ──
export type BackupReport = {
  computer: string;
  dir: string;
  kept: number;
  latestDay: string;
  totalBytes: number;
  freeBytes: number;
  error: string;
  mode: "watch" | "live";
  days: { day: string; sha256: string; bytes: number }[];
  /** the module's own comparison with the old script's folder, when it can read it */
  compare: { same: number; different: number; onlyNew: number; onlyOld: number } | null;
};

/** what the old copy (backup_copies, reported by gold-flow-backup.ps1 through the print agent) says */
export type OldBackupCopy = { latestDay: string; kept: number; reportedAt: string };

const clip = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\p{Cc}/gu, " ").trim().slice(0, max) : "");
const whole = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/** the report as the server sent it, cleaned: every field bounded and typed, nothing else kept */
export function cleanBackupReport(input: Record<string, unknown>): BackupReport {
  const day = clip(input.latestDay, 10);
  const days = (Array.isArray(input.days) ? input.days : [])
    .slice(0, 100)
    .map((d) => (d && typeof d === "object" ? (d as Record<string, unknown>) : {}))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(clip(d.day, 10)) && /^[0-9a-f]{64}$/.test(clip(d.sha256, 64)))
    .map((d) => ({ day: clip(d.day, 10), sha256: clip(d.sha256, 64), bytes: whole(d.bytes) }))
    .slice(0, 14);
  const c = input.compare && typeof input.compare === "object" ? (input.compare as Record<string, unknown>) : null;
  const count = (v: unknown) => (Array.isArray(v) ? v.length : whole(v));
  return {
    computer: clip(input.computer, 80),
    dir: clip(input.dir, 200),
    kept: whole(input.kept),
    latestDay: /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : "",
    totalBytes: whole(input.totalBytes),
    freeBytes: whole(input.freeBytes),
    error: clip(input.error, 300),
    mode: input.mode === "live" ? "live" : "watch",
    days,
    compare: c ? { same: count(c.same), different: count(c.different), onlyNew: count(c.onlyNew), onlyOld: count(c.onlyOld) } : null,
  };
}

/**
 * Does the new copy match the old one tonight (§10 "side by side")? Yes when the old copy reported within 36 hours, the newest day is
 * the same, the new module has no error, and its own comparison of the files (when it could make one) found no difference.
 */
export function backupParity(report: BackupReport, old: OldBackupCopy | null, now: Date): { match: boolean; why: string } {
  if (report.error) return { match: false, why: "error" };
  if (!report.latestDay) return { match: false, why: "no copy yet" };
  if (!old) return { match: false, why: "no old copy to compare with" };
  if (now.getTime() - new Date(old.reportedAt).getTime() > 36 * 3600_000) return { match: false, why: "the old copy has not reported for 36 hours" };
  if (old.latestDay !== report.latestDay) return { match: false, why: `newest day ${report.latestDay}, the old copy has ${old.latestDay || "none"}` };
  if (report.compare && report.compare.different > 0) return { match: false, why: "a file differs from the old copy" };
  return { match: true, why: "" };
}
