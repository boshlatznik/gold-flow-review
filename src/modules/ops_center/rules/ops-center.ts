/**
 * מרכז תפעול (/ops) — הכללים בלבד, בלי מסד ובלי React (CTO 30.11, "סמנכ"ל תפעול": מסך אחד שמראה במבט אחד שהכול רץ).
 * הקלט: מספרים וגילאים שהשרת קרא (ops-center.server.ts); הפלט: אריח לכל תחום (ירוק / כהבעלים / אדום / כבוי), מה בא היום,
 * ורשימת "מה דורש אדם היום". הספים כאן, במקום אחד, ומתועדים: איש ה־IT לשעבר דופק נבדק רק בשעות העבודה (isWorkTime), כמו ה־health וה־ops-watch.
 * אין כאן טקסט למסך: כל בעיה היא מפתח (ops.p.*) שהמסך מתרגם ב־t().
 */
import { isWorkTime } from "@/lib/mes/rules/agent-wait";
import { LOW_DISK_BYTES, STALE_HOURS } from "@/lib/mes/rules/backup-health";
import { judgeVersions, versionCounts, type AgentVersionRow, type AgentVersionView } from "@/lib/mes/rules/agent-versions";

export type Level = "ok" | "warn" | "bad" | "off";
export type TileId = "intake" | "production" | "shipping" | "warehouse" | "purchasing" | "hash" | "agents" | "hosts" | "meals" | "deploy";
export const TILE_ORDER: TileId[] = ["intake", "production", "shipping", "warehouse", "purchasing", "hash", "agents", "hosts", "meals", "deploy"];

/** info: עבודה רגילה שמחכה לאדם — מופיעה ב"דורש אדם" ולא צובעת את האריח */
export type Problem = { key: string; n: number; sev: "info" | "warn" | "bad"; /** נכנס ל"מה דורש אדם היום" */ human: boolean };
export type Count = { key: string; n: number };
export type Tile = { id: TileId; level: Level; /** איש ה־IT לשעבר הדופק או הריצה האחרונה בדקות; null — אין כזה */ ageMin: number | null; counts: Count[]; problems: Problem[] };

/** הספים (דקות). אזהרה / אדום */
export const LIMITS = {
  mailPull: { warn: 90, bad: 120 },
  agent: { warn: 15, bad: 30 },
  hashSync: { warn: 15, bad: 30 },
  printQueued: { warn: 10, bad: 30 },
  draftWaiting: { warn: 24 * 60, bad: 3 * 24 * 60 },
  /** ה־worker של הוואטסאפ של הארוחות: שקט יותר מ־30 דקות בין 07:00 ל־18:00 (שעון ישראל) = אדום; משימה ממתינה יותר מ־10 דקות = אדום */
  mealsRelay: 30,
} as const;

/** חלון הארוחות: 07:00–18:00 בישראל */
export function inMealsHours(now: Date): boolean {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", hour: "2-digit", hourCycle: "h23" }).format(now));
  return hour >= 7 && hour < 18;
}

/** מה שהשרת קרא. null בתחום = התחום כבוי או שאין בו כלום לבדוק ("כבוי"); error = השאילתה נכשלה */
export type Raw = {
  intake: { mailAgeMin: number | null; mailStale: boolean; mailConnected: boolean; pending: number; pendingOldestMin: number | null; newToday: number } | null;
  production: { released: number; openedToday: number; doneToday: number; stuck: number; overdueTasks: number; /** פקעות באיחור לפי /brief (אותו חישוב, risk-api); null — לא חושב */ late: number | null } | null;
  shipping: { issuedToday: number; drafts: number; awaitingProof: number; /** DISPATCH-V2: משאיות שעומדות הרבה זמן רחוק מתחנה */ stoppedTrucks?: number } | null;
  warehouse: { receiptsToday: number } | null;
  purchasing: { drafts: number; approvedToday: number; hashFailed: number; /** מאושרות בלי קבלה, תאריך האספקה עבר */ overdue: number; /** מאושרות בלי קבלה יותר מ־3 ימים, עוד בלי איחור */ notReceived: number; /** מאושרות שהשליחה האחרונה לספק נכשלה (send-failed) */ sendFailed?: number } | null;
  hash: { syncAgeMin: number | null; mode: string; lastError: boolean; notesFailed: number; notesUnsynced: number } | null;
  agents: { printAgents: number; printAgeMin: number | null; queuedOld: number; failedToday: number } | null;
  /** מחשבי המפעל: גיבוי (backup_copies) ו־workers של הבוט (meal_relay_workers). null — אין כלום מהם */
  hosts: { backups: { computer: string; ageMin: number | null; error: boolean; lowDisk: boolean }[]; workers: { id: string; ageMin: number | null }[]; /** גרסאות הסוכנים שדווחו (agent-versions.server.ts) */ versions?: AgentVersionRow[] } | null;
  meals: { enabled: boolean; dryRun: boolean; lastActionAgeMin: number | null; todayActions: number; relayAgeMin: number | null; pendingOld: number } | null;
  /** אין כאן בדיקות CI: הן ב־ops-alert (GitHub). האתר עונה ובסיס הנתונים עונה — כי השאילתות האלה רצו */
  deploy: { buildId: string } | null;
  /** תחומים שהקריאה שלהם נכשלה */
  failed: TileId[];
};

const p = (key: string, n: number, sev: Problem["sev"], human = false): Problem => ({ key, n, sev, human });
const level = (problems: Problem[]): Level => (problems.some((x) => x.sev === "bad") ? "bad" : problems.some((x) => x.sev === "warn") ? "warn" : "ok");

function stale(now: Date, age: number | null, lim: { warn: number; bad: number }, key: string, human = true): Problem[] {
  if (age === null || !isWorkTime(now)) return [];
  if (age > lim.bad) return [p(key, age, "bad", human)];
  if (age > lim.warn) return [p(key, age, "warn", human)];
  return [];
}

export function buildTiles(raw: Raw, now: Date): Tile[] {
  const tiles: Tile[] = [];
  const add = (id: TileId, ageMin: number | null, counts: Count[], problems: Problem[]) => tiles.push({ id, level: raw.failed.includes(id) ? "warn" : level(problems), ageMin, counts, problems: raw.failed.includes(id) ? [p("unreadable", 0, "warn")] : problems });
  const off = (id: TileId) => tiles.push({ id, level: raw.failed.includes(id) ? "warn" : "off", ageMin: null, counts: [], problems: raw.failed.includes(id) ? [p("unreadable", 0, "warn")] : [] });

  const i = raw.intake;
  if (!i) off("intake");
  else {
    const pr: Problem[] = [];
    if (i.mailConnected && i.mailStale) pr.push(p("mailStale", i.mailAgeMin ?? 0, "bad", true));
    else if (i.mailConnected) pr.push(...stale(now, i.mailAgeMin, { warn: LIMITS.mailPull.warn, bad: Infinity }, "mailSlow", false));
    if (i.pending > 0) {
      // טיוטה שמחכה פחות מיום היא עבודה רגילה: ברשימת "דורש אדם", בלי לצבוע את האריח
      const old = i.pendingOldestMin ?? 0;
      pr.push(p("draftsWaiting", i.pending, old > LIMITS.draftWaiting.bad ? "bad" : old > LIMITS.draftWaiting.warn ? "warn" : "info", true));
    }
    add("intake", i.mailAgeMin, [{ key: "newToday", n: i.newToday }, { key: "pending", n: i.pending }], pr);
  }

  const pd = raw.production;
  if (!pd) off("production");
  else {
    const pr: Problem[] = [];
    if (pd.stuck > 0) pr.push(p("stuckJobs", pd.stuck, "warn", true));
    if (pd.overdueTasks > 0) pr.push(p("overdueTasks", pd.overdueTasks, "warn", true));
    if (pd.late) pr.push(p("lateDeliveries", pd.late, "warn", true));
    add("production", null, [{ key: "released", n: pd.released }, { key: "openedToday", n: pd.openedToday }, { key: "doneToday", n: pd.doneToday }, ...(pd.late !== null ? [{ key: "lateDeliveries", n: pd.late }] : [])], pr);
  }

  const sh = raw.shipping;
  if (!sh) off("shipping");
  else {
    const pr: Problem[] = [];
    if (sh.awaitingProof > 0) pr.push(p("awaitingProof", sh.awaitingProof, "warn", false));
    if (sh.stoppedTrucks) pr.push(p("truckStopped", sh.stoppedTrucks, "bad", true));
    add("shipping", null, [{ key: "issuedToday", n: sh.issuedToday }, { key: "noteDrafts", n: sh.drafts }], pr);
  }

  const wh = raw.warehouse;
  if (!wh) off("warehouse");
  else add("warehouse", null, [{ key: "receiptsToday", n: wh.receiptsToday }], []);

  const pu = raw.purchasing;
  if (!pu) off("purchasing");
  else {
    const pr: Problem[] = [];
    if (pu.hashFailed > 0) pr.push(p("poHashFailed", pu.hashFailed, "bad", true));
    if ((pu.sendFailed ?? 0) > 0) pr.push(p("poSendFailed", pu.sendFailed ?? 0, "bad", true));
    if (pu.overdue > 0) pr.push(p("poOverdue", pu.overdue, "warn", true));
    if (pu.notReceived > 0) pr.push(p("poNotReceived", pu.notReceived, "info", true));
    add("purchasing", null, [{ key: "poDrafts", n: pu.drafts }, { key: "poApprovedToday", n: pu.approvedToday }, { key: "poOverdue", n: pu.overdue }, { key: "poNotReceived", n: pu.notReceived }, ...((pu.sendFailed ?? 0) > 0 ? [{ key: "poSendFailed", n: pu.sendFailed ?? 0 }] : [])], pr);
  }

  const h = raw.hash;
  if (!h) off("hash");
  else {
    const pr: Problem[] = [];
    if (h.syncAgeMin !== null) pr.push(...stale(now, h.syncAgeMin, LIMITS.hashSync, "hashAgentOffline"));
    if (h.lastError) pr.push(p("hashLastError", 1, "warn", false));
    if (h.notesFailed > 0) pr.push(p("notesFailed", h.notesFailed, "bad", true));
    if (h.notesUnsynced > 0) pr.push(p("notesUnsynced", h.notesUnsynced, "warn", true));
    add("hash", h.syncAgeMin, [{ key: "notesFailed", n: h.notesFailed }, { key: "notesUnsynced", n: h.notesUnsynced }], pr);
  }

  const ag = raw.agents;
  if (!ag) off("agents");
  else {
    const pr: Problem[] = [];
    if (ag.printAgents > 0) pr.push(...stale(now, ag.printAgeMin, LIMITS.agent, "printAgentOffline"));
    if (ag.queuedOld > 0) pr.push(p("printStuck", ag.queuedOld, "bad", true));
    if (ag.failedToday > 0) pr.push(p("printFailed", ag.failedToday, "warn", false));
    add("agents", ag.printAgeMin, [{ key: "printAgents", n: ag.printAgents }, { key: "printFailed", n: ag.failedToday }], pr);
  }

  const hs = raw.hosts;
  if (!hs) off("hosts");
  else {
    const pr: Problem[] = [];
    const working = isWorkTime(now);
    for (const b of hs.backups) {
      if (b.ageMin === null) pr.push(p("backupNone", 1, "warn", true));
      else if (working && b.ageMin > STALE_HOURS * 60) pr.push(p("backupOld", Math.floor(b.ageMin / 60), "bad", true));
      if (b.error) pr.push(p("backupError", 1, "warn", false));
      if (b.lowDisk) pr.push(p("lowDisk", 1, "warn", true));
    }
    if (working) {
      const down = hs.workers.filter((w) => w.ageMin === null || w.ageMin > LIMITS.mealsRelay);
      if (down.length) pr.push(p("workerDown", down.length, down.length === hs.workers.length ? "bad" : "warn", true));
    }
    const vc = versionCounts(judgeVersions(hs.versions ?? [], now));
    if (vc.behind) pr.push(p("agentBehind", vc.behind, "bad", true));
    if (vc.unknownLong) pr.push(p("agentVersionUnknown", vc.unknownLong, "bad", true));
    const ages = hs.backups.map((b) => b.ageMin).filter((a): a is number => a !== null);
    add("hosts", ages.length ? Math.min(...ages) : null, [{ key: "hostComputers", n: hs.backups.length }, { key: "hostWorkers", n: hs.workers.length }, ...(hs.versions?.length ? [{ key: "hostAgents", n: hs.versions.length }] : [])], pr);
  }

  const m = raw.meals;
  if (!m || !m.enabled) off("meals");
  else {
    const pr: Problem[] = [];
    if (m.relayAgeMin !== null && m.relayAgeMin > LIMITS.mealsRelay && inMealsHours(now)) pr.push(p("mealsRelayStale", m.relayAgeMin, "bad", true));
    if (m.pendingOld > 0) pr.push(p("mealsPending", m.pendingOld, "bad", true));
    if (m.dryRun) pr.push(p("mealsDry", 1, "warn", false));
    add("meals", m.relayAgeMin, [{ key: "mealActions", n: m.todayActions }, { key: "mealsPending", n: m.pendingOld }], pr);
  }

  const d = raw.deploy;
  if (!d) off("deploy");
  else add("deploy", null, [], []);

  return TILE_ORDER.map((id) => tiles.find((x) => x.id === id)!);
}

/** "מה דורש אדם היום": כל בעיה שסומנה human, האדומות קודם, ובתוכן לפי תחום */
export function needsHuman(tiles: Tile[]): { tile: TileId; problem: Problem }[] {
  return tiles
    .flatMap((t) => t.problems.filter((x) => x.human).map((problem) => ({ tile: t.id, problem })))
    .sort((a, b) => Number(b.problem.sev === "bad") - Number(a.problem.sev === "bad"));
}

/** הצבע הכללי של המרכז: הגרוע מבין האריחים (כבוי לא נספר) */
export function overall(tiles: Tile[]): Level {
  const on = tiles.filter((t) => t.level !== "off");
  if (on.some((t) => t.level === "bad")) return "bad";
  if (on.some((t) => t.level === "warn")) return "warn";
  return on.length ? "ok" : "off";
}

export type GithubView =
  | { read: false; alertsUrl: string; todoUrl: string }
  | { read: true; alertsUrl: string; todoUrl: string; alerts: { number: number; title: string; url: string; updatedAt: string; createdAt: string }[]; ledger: { url: string; sections: LedgerSection[]; open: number } | null };

export type OpsCenter = {
  at: string;
  level: Level;
  tiles: Tile[];
  needs: { tile: TileId; problem: Problem }[];
  buildId: string;
  github: GithubView;
  /** כל פריט פתוח, לפי תחום, הישן קודם (עד OPEN_ITEM_LIMIT מכל סוג) */
  items: OpenItem[];
  /** איזה מחשב מריץ איזו גרסה מול גרסת האתר (אדום: מאחור, או גרסה לא ידועה מעל יממה) */
  versions: AgentVersionView[];
};

/** פריט פתוח אחד: מה, כמה זמן, ממי הוא מחכה, ולאן ללחוץ. label הוא נתון מהמסד (מספר פקע / תעודה, לקוח) ולכן לא עובר ב־t() */
export type ItemOwner = "owner" | "admin" | "production" | "agent" | "system";
export type OpenItem = { area: TileId; kind: string; label: string; /** null — אין תאריך (פריט מהיומן) */ ageMin: number | null; owner: ItemOwner; href: string };
export const OPEN_ITEM_LIMIT = 8;

/** הישן קודם; בלי תאריך — בסוף */
export function sortItems<T extends { ageMin: number | null }>(items: T[]): T[] {
  return [...items].sort((a, b) => (b.ageMin ?? -1) - (a.ageMin ?? -1));
}

/** תפקיד של משימה → ממי היא מחכה: ידוע → הוא; ריק / תחנה / אחר → אדמיניסטרציה */
export function taskOwner(assigneeRole: string): ItemOwner {
  return assigneeRole === "owner" || assigneeRole === "production" || assigneeRole === "admin" ? assigneeRole : "admin";
}

// ---- יומן הפתוחים (issue "ops-todo"): ספירת תיבות לפי סעיף ----

export type LedgerItem = { text: string; done: boolean };
export type LedgerSection = { title: string; items: LedgerItem[] };

/** "## כותרת" ואחריה שורות "- [ ] טקסט" / "- [x] טקסט". שורות אחרות מתעלמים מהן */
export function parseLedger(body: string): LedgerSection[] {
  const out: LedgerSection[] = [];
  for (const line of String(body ?? "").split(/\r?\n/)) {
    const head = line.match(/^#{1,4}\s+(.+?)\s*$/);
    if (head) {
      out.push({ title: head[1]!, items: [] });
      continue;
    }
    const box = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.+?)\s*$/);
    if (box) {
      if (!out.length) out.push({ title: "", items: [] });
      out[out.length - 1]!.items.push({ text: box[2]!, done: box[1] !== " " });
    }
  }
  return out.filter((s) => s.items.length);
}

export const openCount = (sections: LedgerSection[]) => sections.reduce((n, s) => n + s.items.filter((i) => !i.done).length, 0);

/** איש ה־IT לשעבר גיבוי בדקות מתוך latest_day של העותק: התווית היא יום הבוקר שאחרי (backup.yml: date -d '+30 minutes'), והגיבוי רץ 23:30 — כלומר חצות פחות חצי שעה. תווית ריקה או לא תקינה — null */
export function backupAgeMin(latestDay: string, now: Date, dayStart: (ymd: string) => Date): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(latestDay)) return null;
  return Math.max(0, Math.floor((now.getTime() - (dayStart(latestDay).getTime() - 30 * 60_000)) / 60000));
}

export const lowDisk = (freeBytes: number) => freeBytes > 0 && freeBytes < LOW_DISK_BYTES;
