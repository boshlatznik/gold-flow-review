/**
 * סנכרון מהמערכת הישנה (צד שרת בלבד). כתובות תחת /api/legacy-sync/:
 *
 *   POST hello  { computer, version }          הסוכן מדווח שהוא חי. מחזיר את המצב (dry / live / off).
 *   POST batch  { runId, first, last, users, catalog, pos }
 *               שורות מהמערכת הישנה. dry: מחשב מה ייכנס, מה ייעצר ואילו קשרים חסרים, ולא כותב נתונים עסקיים.
 *               live: כותב, בטרנזקציה אחת לכל אצווה, לפי ההחלטות ב־scripts/legacy/mapping.json.
 *
 * כל בקשה עם Authorization: Bearer <מפתח הסנכרון> (nls_…). בלי מפתח תקף: 401.
 *
 * כללים (אושרו שדה־שדה):
 * • כיוון אחד: ישן → חדש. פקע שנערכה במערכת החדשה (legacy_sync = false) לא מתעדכנת יותר.
 * • קשר שלא נמצא (משתמש, פריט, סטטוס) — נעצר לשאלה ב־legacy_issues. הפקע מחכה עד ההחלטה, לא נזרקת.
 * • מספר הפקע בחדשה = המספר שלה בישנה (בעלים 31.10.2026, יום לפני המעבר: "שמספרי הפקע יהיו תואמים בין המערכות"); נשמר גם ב־legacy_no.
 *   מספר שכבר תפוס בחדשה — המספר הבא בסדרה. פקע חדשה בחדשה ממשיכה מהמספר הגבוה ביותר (ensureCounter).
 * • תאריכים נשמרים כמו בישנה. פקע שהסתיימה בישנה מסומנת legacy_shipped (כבר נשלחה שם).
 *
 * לא עושה: לא כותב למערכת הישנה, לא קורא אותה (הסוכן ב־Gold-server קורא), ולא מייבא שדות שעוד לא אושרו
 * (ניתוב, שלבים, כמויות בתחנות, קומבינציות) — הם נספרים כ"ממתין למיפוי".
 * • מאפייני הפקע (tbl_d_PO) ומספר הזמנת הלקוח כן מיובאים: לתחנות לפי tags.ts.
 */
import { mapTags, parseTagString, unknownTagNotes } from "@/modules/legacy/rules/tags";
import { skipInfoSteps } from "@/lib/mes/api/info-steps";
import { fileDay } from "@/lib/mes/rules/dates";
import {
  buildRoute,
  buildRuns,
  stationName,
  type LegacyMachineRow,
  type LegacyQtyRow,
  type LegacyRouteRow,
  type LegacyStepRow,
  type LegacyStepTagRow,
  type LegacyTransferRow,
  type LegacyUndoRow,
  type RoutePos,
  type RunPlan,
} from "@/modules/legacy/rules/steps";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { legacySyncFrom } from "@/lib/mes/legacy-sync-hook";
import { normalizeUsername, workerEmail } from "@/lib/mes/rules/worker-login";
import { takeJobNos } from "@/lib/mes/api/numbering";
import { legacySideBase, TWO_SIDED } from "@/lib/mes/rules/two-sided";
import { syncLegacyDies, syncLegacyDieUses, type LegacyDie, type LegacyDieUse } from "@/lib/mes/api/dies";
import { syncLegacyPantoneUses, type LegacyPantoneUse } from "@/lib/mes/api/pantones";
import { LEGACY_STANDALONE, MAPPING_PENDING, type SyncReport } from "@/lib/mes/legacy/mapping";
import { unitsAfterClosed } from "@/modules/legacy/rules/units";
import { applyComboFix, findComboFixes } from "@/modules/legacy/server/units-fix.server";
export { MAPPING_PENDING, type SyncReport } from "@/lib/mes/legacy/mapping";



export type LegacyUser = { UserUID?: string; UserID: string; Description?: string | null };
export type LegacyCatalog = { CatalogUID: string; CatalogID: string; Description?: string | null; Created?: string | null };
export type LegacyPO = {
  POUID: string;
  POID: string;
  CatalogID: string;
  RequestedQty: number;
  Status: string;
  Created: string;
  AvailTime?: string | null;
  StartTime?: string | null;
  EndTime?: string | null;
  UserID?: string | null;
  EndUserID?: string | null;
  RequestedDate?: string | null;
  CustomerName?: string | null;
  ParentPOID?: string | null;
  /** "פרטים" בישנה (LotID): למשל טעם / גרסה / סניף */
  LotID?: string | null;
  /** מספר הזמנת הלקוח (tbl_d_PO, תג Customer_Order_Number) */
  CustomerOrderNumber?: string | null;
  /** מאפייני הפקע (tbl_d_PO) בפורמט של הסוכן: תג⇒ערך‖ */
  Tags?: string | null;
  /** יש עבודה שיושבת באחת התחנות בישנה (כמות או שלב שלא נסגר) */
  AtStation?: number | boolean | null;
  /** PO_REL: שוחררה לרצפה בישנה */
  Released?: string | null;
  /** התחנות שהפקע מוצגת בהן היום בישנה (תנאי SP_MOBILE_GET_PRODUCTION_ORDERS_ON_STEP), מופרדות ב־‖ */
  OpenSteps?: string | null;
  /** מוצגת היום במסך השחרור בישנה (תנאי SP_MOBILE_GET_PROD_TO_RELEASE) */
  InRelease?: number | boolean | null;
};
export type LegacyBatch = {
  runId: string;
  first?: boolean;
  last?: boolean;
  users?: LegacyUser[];
  catalog?: LegacyCatalog[];
  pos?: LegacyPO[];
  /** לכל פקע באצווה: ניתוב, שלבים, כמויות, פחת, מכונות, העברות, ביטולים ומאפייני שלב */
  route?: LegacyRouteRow[];
  steps?: LegacyStepRow[];
  produced?: LegacyQtyRow[];
  scrap?: LegacyQtyRow[];
  machineUses?: LegacyMachineRow[];
  transfers?: LegacyTransferRow[];
  undos?: LegacyUndoRow[];
  stepTags?: LegacyStepTagRow[];
  /** קומבינציות (Tbl_PO_Gilion): שורת C של הגיליון ושורות E של החלקים, לגיליונות שבאצווה */
  gilion?: LegacyGilionRow[];
  /** ייבוא חלקי: פקעות שנפתחו מהתאריך הזה (ועוד כל מה שפתוח). ההשלמה של מה שלפניו — כשיתבקש */
  cutoff?: string;
  /** ריצה מלאה (כל הפקעות): ההשוואה מסך מול מסך שלה נשמרת עד הריצה המלאה הבאה */
  full?: boolean;
  /** מסך פתיחת הפקע בישנה: קבצי ההזמנה (XML) שמחכים בתיקייה ועוד לא נפתחה להם פקע. כל הרשימה בכל ריצה */
  pending?: LegacyPendingOrder[];
  /** מחסן מבלטים: לכל DOT בישנה — פקעות, שימוש ראשון ואחרון, לקוח אחרון, גיליונות, פירוק ומיקום (בריצה המלאה) */
  dies?: LegacyDie[];
  /** מחסן מבלטים: רשימת הפקעות של כל DOT בישנה (באצוות). dieUsesReset באצווה הראשונה מחליף את כל הרשימה */
  dieUses?: LegacyDieUse[];
  dieUsesReset?: boolean;
  /** מחסן צבע: הפנטונים (המאפיין "צבעים") בפקעות הישנות של שלוש השנים האחרונות. pantoneUsesReset — מחליף את כל הרשימה */
  pantoneUses?: LegacyPantoneUse[];
  pantoneUsesReset?: boolean;
  /** מסכי התחנות בישנה עם הכמות שהם מציגים (הפרוצדורה של המסך, כולל ההכפלה אחרי השטאנץ) — בריצה המלאה */
  stationQty?: LegacyStationQty[];
};
export type LegacyStationQty = { POID: string; StepID: string; Qty?: number | string | null; Current?: number | string | null };
export type LegacyPendingOrder = {
  File: string;
  Modified: string;
  POID: string;
  CatalogID?: string | null;
  RequestedQty?: number | string | null;
  RequestedDate?: string | null;
  CustomerName?: string | null;
  CustomerOrderNumber?: string | null;
  POType?: string | null;
  ParentPOID?: string | null;
  Description?: string | null;
  OriginalRequestedQty?: number | string | null;
  /** "פרטים" במסך הפתיחה הישן */
  LotID?: string | null;
  /** מאפייני ההזמנה בפורמט של הסוכן: תג⇒ערך‖ */
  Tags?: string | null;
  /** כבר נפתחה לו פקע ב־tbl_PO (הקובץ נשאר בתיקייה) */
  Opened?: number | boolean | null;
};

export type LegacyGilionRow = { POID: string; GilionPOID: string; PoType: string; CatalogID?: string | null; MultQty?: number | null; RequestedQTY?: number | null };

type Details = {
  route: Map<string, LegacyRouteRow[]>;
  steps: Map<string, LegacyStepRow[]>;
  produced: Map<string, LegacyQtyRow[]>;
  scrap: Map<string, LegacyQtyRow[]>;
  machineUses: Map<string, LegacyMachineRow[]>;
  transfers: Map<string, LegacyTransferRow[]>;
  /** האצווה מביאה את כל ההעברות של הפקעות שבה. בלי השדה לא יודעים מה נמחק בישנה */
  hasTransfers: boolean;
  undos: Map<string, LegacyUndoRow[]>;
  stepTags: Map<string, LegacyStepTagRow[]>;
  /** חלקי הגיליון (E) לפי הגיליון (C) */
  parts: Map<string, LegacyGilionRow[]>;
  /** שורת ה־C של כל גיליון */
  sheets: Map<string, LegacyGilionRow>;
  /** לכל פקע בן (E): השורה שלו, כולל הגיליון שהוא שייך אליו */
  partOf: Map<string, LegacyGilionRow>;
};

function groupBy<T>(rows: T[] | undefined, key: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows ?? []) {
    const k = key(row);
    const list = out.get(k);
    if (list) list.push(row);
    else out.set(k, [row]);
  }
  return out;
}

function details(batch: LegacyBatch): Details {
  return {
    route: groupBy(batch.route, (r) => r.POID),
    steps: groupBy(batch.steps, (r) => r.POID),
    produced: groupBy(batch.produced, (r) => r.POID),
    scrap: groupBy(batch.scrap, (r) => r.POID),
    machineUses: groupBy(batch.machineUses, (r) => r.POID),
    transfers: groupBy(batch.transfers, (r) => r.POIDt),
    hasTransfers: Array.isArray(batch.transfers),
    undos: groupBy(batch.undos, (r) => r.POID),
    stepTags: groupBy(batch.stepTags, (r) => r.POID),
    parts: groupBy((batch.gilion ?? []).filter((g) => (g.PoType ?? "").trim().toUpperCase() === "E"), (r) => r.GilionPOID),
    sheets: new Map((batch.gilion ?? []).filter((g) => (g.PoType ?? "").trim().toUpperCase() === "C").map((g) => [g.POID, g])),
    partOf: new Map((batch.gilion ?? []).filter((g) => (g.PoType ?? "").trim().toUpperCase() === "E").map((g) => [g.POID, g])),
  };
}

/** סוג פעולה בישנה (tbl_UndoTransaction.TransactionCode) */
const UNDO_CODE: Record<string, string> = { TR: "העברה בין תחנות", PR: "דיווח כמות", SC: "פחת", PD: "דיווח כמות" };
const STEP_TAG: Record<string, string> = { Discrepancy_Reason: "סיבת פער", Qa_Manager_Approved: "אישור QA" };



/** סטטוס ישן → חדש (אושר). ערך שלא כאן נעצר לשאלה */
export const STATUS_MAP: Record<string, string> = {
  created: "draft",
  available: "released",
  inprocess: "released",
  suspended: "released",
  completed: "done",
  closed: "done",
  aborted: "cancelled",
  deleted: "cancelled",
};

type Ctx = {
  plantId: string;
  mode: string;
  sql: Sql;
};

/** אצווה מריצה שכבר הוחלפה בריצה חדשה יותר */
export class SupersededRun extends Error {
  constructor() {
    super("superseded");
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

// המפעל של המפתח: בשקע של הליבה (lib/mes/legacy-sync-hook.ts), שגם בודק שהמודול דולק לפני שהקובץ הזה נטען
const syncFrom = legacySyncFrom;

/** קשר חסר / ערך בלי מיפוי: נרשם פעם אחת לכל ערך, ומספר הרשומות שמחכות לו עולה */
async function issue(ctx: Ctx, kind: string, oldValue: string, detail: string, example: string) {
  await ctx.sql`
    insert into legacy_issues (id, plant_id, kind, old_value, detail, example, waiting)
    values (${crypto.randomUUID()}, ${ctx.plantId}, ${kind}, ${oldValue}, ${detail}, ${example}, 1)
    on conflict (plant_id, kind, old_value) do update set waiting = legacy_issues.waiting + 1
      where legacy_issues.status = 'open'
  `;
}

async function decisions(ctx: Ctx, kind: string): Promise<Map<string, { decision: string; newValue: string }>> {
  const rows = await ctx.sql<{ old_value: string; decision: string; new_value: string }>`
    select old_value, decision, new_value from legacy_decisions where plant_id = ${ctx.plantId} and kind = ${kind}
  `;
  return new Map(rows.map((r) => [r.old_value, { decision: r.decision, newValue: r.new_value }]));
}

async function mapped(ctx: Ctx, source: string, oldIds: string[]): Promise<Map<string, string>> {
  if (!oldIds.length) return new Map();
  const rows = await ctx.sql<{ old_id: string; new_id: string }>`
    select old_id, new_id from legacy_map
    where plant_id = ${ctx.plantId} and source_table = ${source}
      and old_id in (select jsonb_array_elements_text(${JSON.stringify(oldIds)}::jsonb))
  `;
  return new Map(rows.map((r) => [r.old_id, r.new_id]));
}

async function remember(ctx: Ctx, source: string, oldId: string, table: string, newId: string) {
  await ctx.sql`
    insert into legacy_map (plant_id, source_table, old_id, new_table, new_id)
    values (${ctx.plantId}, ${source}, ${oldId}, ${table}, ${newId})
    on conflict (plant_id, source_table, old_id) do nothing
  `;
}

const userKey = (raw: string | null | undefined) => normalizeUsername(raw ?? "");
const day = (raw: string | null | undefined) => (raw ? String(raw).slice(0, 10) : "");
/**
 * זמן מהמערכת הישנה: SQL Server שומר בלי אזור זמן, בשעון ישראל. נשמר כמו שהוא — בשאילתה ממירים
 * ב־"at time zone Asia/Jerusalem", כך שבתצוגה מופיעה אותה שעה שהייתה בישנה (לא מוזזת ב־2–3 שעות).
 */
const oldTime = (raw: string | null | undefined): string | null => (raw ? String(raw).replace("T", " ").slice(0, 23) : null);

/** משתמשים: לפי ההחלטה לכל משתמש — עובד נוכחי, משתמש עבר, או חיבור לעובד קיים. בלי החלטה — נעצר לשאלה */
async function syncUsers(ctx: Ctx, users: LegacyUser[], report: SyncReport) {
  const decided = await decisions(ctx, "user");
  const known = await mapped(ctx, "user", users.map((u) => userKey(u.UserID)));
  for (const u of users) {
    const key = userKey(u.UserID);
    if (!key) continue;
    report.users.received += 1;
    const name = (u.Description ?? "").trim() || u.UserID.trim();
    // בלי החלטה: משתמש עבר (נעול, לתיעוד). אפשר להפוך לעובד נוכחי אחר כך — בלי לעצור את הייבוא
    const d = decided.get(key) ?? { decision: "past", newValue: "" };
    // "עובד נוכחי" ששם המשתמש שלו כבר קיים בחדשה: לא יוצרים כפול — חוזר לשאלה (לחבר לעובד הקיים / משתמש עבר)
    if (d.decision === "member" && !known.has(key)) {
      const taken = await ctx.sql<{ n: number }>`
        select (select count(*) from members where lower(username) = ${key})
             + (select count(*) from "user" where email = ${workerEmail(key)}) as n
      `;
      if (Number(taken[0]?.n) > 0) {
        // שם המשתמש כבר תפוס בחדשה: מתחבר לעובד הקיים באותו שם משתמש (אותו אדם), בלי לשאול
        const existing = (await ctx.sql<{ user_id: string }>`select user_id from members where plant_id = ${ctx.plantId} and lower(username) = ${key} limit 1`)[0];
        if (existing && ctx.mode === "live" && !known.has(key)) await remember(ctx, "user", key, "members", existing.user_id);
        report.users.members += 1;
        continue;
      }
    }
    if (d.decision === "past") report.users.past += 1;
    else report.users.members += 1;
    if (ctx.mode !== "live" || known.has(key)) continue;
    if (d.decision === "link" && d.newValue) {
      await remember(ctx, "user", key, "members", d.newValue);
    } else if (d.decision === "past") {
      const id = crypto.randomUUID();
      await ctx.sql`insert into past_users (user_id, plant_id, display_name, username, source) values (${id}, ${ctx.plantId}, ${name}, ${key}, 'legacy')`;
      await remember(ctx, "user", key, "past_users", id);
    } else {
      const id = crypto.randomUUID();
      // עובד בלי סיסמה (הישנה לא עוברת): אין לו כניסה עד שהמנהל קובע סיסמה
      await ctx.sql`insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") values (${id}, ${name}, ${workerEmail(key)}, true, now(), now())`;
      await ctx.sql`insert into members (user_id, plant_id, display_name, role, username) values (${id}, ${ctx.plantId}, ${name}, 'operator', ${key})`;
      await remember(ctx, "user", key, "members", id);
    }
  }
}

/** פריטים: לפי מק״ט. פריט שכבר קיים בחדשה לא נדרס */
async function syncCatalog(ctx: Ctx, catalog: LegacyCatalog[], report: SyncReport) {
  for (const c of catalog) {
    const code = (c.CatalogID ?? "").trim();
    if (!code) continue;
    report.items.received += 1;
    const exists = (await ctx.sql<{ id: string }>`select id from items where plant_id = ${ctx.plantId} and lower(item_code) = lower(${code})`)[0];
    if (exists) {
      if (ctx.mode === "live") await remember(ctx, "tbl_Catalog", c.CatalogUID, "items", exists.id);
      continue;
    }
    report.items.new += 1;
    if (ctx.mode !== "live") {
      await ctx.sql`insert into legacy_dry_seen (plant_id, kind, value) values (${ctx.plantId}, 'item', ${code.toLowerCase()}) on conflict do nothing`;
      continue;
    }
    const id = crypto.randomUUID();
    await ctx.sql`
      insert into items (id, plant_id, item_code, description, created_at)
      values (${id}, ${ctx.plantId}, ${code}, ${(c.Description ?? "").trim()}, (${oldTime(c.Created) ?? new Date().toISOString().slice(0, 19)}::timestamp at time zone 'Asia/Jerusalem'))
      on conflict do nothing
    `;
    await remember(ctx, "tbl_Catalog", c.CatalogUID, "items", id);
  }
}

/** עובד לפי שם משתמש ישן (נוכחי או עבר). "" כשאין החלטה עדיין */
/** מי שנרשם כשבישנה אין משתמש מוכר: מנהל במפעל */
async function fallbackUser(ctx: Ctx): Promise<string> {
  return (await ctx.sql<{ user_id: string }>`select user_id from members where plant_id = ${ctx.plantId} and role = 'manager' order by user_id limit 1`)[0]?.user_id ?? "";
}

async function userId(ctx: Ctx, raw: string | null | undefined, cache: Map<string, string>): Promise<string> {
  const key = userKey(raw);
  if (!key) return "";
  if (cache.has(key)) return cache.get(key)!;
  const id = (await mapped(ctx, "user", [key])).get(key) ?? "";
  cache.set(key, id);
  return id;
}

/** מזהה ההזמנה שנוצרה ממסך הפתיחה בישנה (לפי מספר הפקע שבקובץ) */
const pendingId = (plantId: string, poid: string) => `lgo-${plantId}-${poid}`;

/**
 * מסך פתיחת הפקע: כל קובץ שמחכה בישנה = הזמנה בלי פקע במסך הפתיחה בחדשה.
 * הזמנה כזו שכבר לא מחכה בישנה (נפתחה שם פקע, או שהקובץ נמחק) — יורדת, אם עוד לא נפתחה לה פקע כאן.
 */
async function syncPending(ctx: Ctx, all: LegacyPendingOrder[], report: SyncReport) {
  // כמו המסך בישנה: שורה מסוג E (חלק בגליון) לא מוצגת — נשארת בתיקייה אחרי שהגליון נפתח
  const list = all.filter((po) => String(po.POType ?? "").trim().toUpperCase() !== "E");
  if (ctx.mode === "live") {
    await ctx.sql`delete from legacy_screens where plant_id = ${ctx.plantId} and screen = 'open'`;
    for (const po of all) {
      const poid = String(po.POID ?? "").trim();
      if (!poid || Number(po.Opened)) continue;
      await ctx.sql`
        insert into legacy_screens (plant_id, screen, poid, kind, sheet, item) values (${ctx.plantId}, 'open', ${poid}, ${String(po.POType ?? "").trim().toUpperCase()}, ${String(po.ParentPOID ?? "").trim()}, ${String(po.CatalogID ?? "").trim()})
        on conflict (plant_id, screen, poid) do nothing
      `;
    }
  }
  const out = (report.pending ??= { files: 0, new: 0, updated: 0, removed: 0, opened: 0 });
  out.files = list.length;
  const keep = new Set<string>();
  const creator = ctx.mode === "live" ? await fallbackUser(ctx) : "";
  for (const po of list) {
    const poid = String(po.POID ?? "").trim();
    if (!poid) continue;
    // נשאר קובץ בתיקייה אבל כבר נפתחה לו פקע בישנה — הפקע מגיעה בייבוא הפקעות, לא כהזמנה
    if (Number(po.Opened)) {
      out.opened = (out.opened ?? 0) + 1;
      continue;
    }
    const id = pendingId(ctx.plantId, poid);
    keep.add(id);
    // כבר נפתחה לה פקע — יובאה מהישנה, או נפתחה כאן מהשורה הזו. מכאן ההזמנה שייכת לפקע, והעדכון מהישנה לא דורס אותה
    // (בעלים 2.11.2026, 193349: בכל ריצה נמחקו המאפיינים שהועתקו מהפקע המקושרת, ההערות, יח׳ במבלט והכמויות)
    const opened = (await ctx.sql<{ id: string }>`
      select id from work_orders where plant_id = ${ctx.plantId} and (legacy_no = ${poid} or order_id = ${id})
      union all
      select id from wo_parts where plant_id = ${ctx.plantId} and order_id = ${id}
      limit 1
    `)[0];
    if (opened) continue;
    const exists = (await ctx.sql<{ id: string }>`select id from orders where id = ${id} and plant_id = ${ctx.plantId}`)[0];
    if (exists) out.updated += 1;
    else out.new += 1;
    if (ctx.mode !== "live") continue;
    const code = String(po.CatalogID ?? "").trim();
    const item = code ? (await ctx.sql<{ item_code: string; description: string }>`select item_code, description from items where plant_id = ${ctx.plantId} and lower(item_code) = lower(${code}) limit 1`)[0] : undefined;
    const customer = String(po.CustomerName ?? "").trim();
    if (customer) await ctx.sql`insert into customers (id, plant_id, name) values (${crypto.randomUUID()}, ${ctx.plantId}, ${customer}) on conflict (plant_id, name) do nothing`;
    const qty = Math.max(0, Math.round(Number(po.RequestedQty) || 0));
    const due = fileDay(po.RequestedDate) || fileDay(po.Modified);
    const values = parseTagString(po.Tags);
    const mapped = mapTags(values);
    const notes = JSON.stringify([...mapped.notes, ...unknownTagNotes(mapped.unknown, values, [])]);
    const note = [`ממסך פתיחת הפקע בישנה: פקע ${poid}`, po.POType ? `סוג ${po.POType}` : "", po.ParentPOID ? `פקע אב ${po.ParentPOID}` : "", mapped.readOnly].filter(Boolean).join(" · ");
    const spec = JSON.stringify({ openedOn: day(po.Modified), ...mapped.spec, internalNote: note });
    const ordered = Math.round(Number(po.OriginalRequestedQty) || 0) || mapped.originalQty || qty;
    const description = item?.description || String(po.Description ?? "").trim();
    if (exists) {
      await ctx.sql`
        update orders set order_no = ${String(po.CustomerOrderNumber ?? "").trim().slice(0, 80)}, customer = ${customer}, item_code = ${item?.item_code ?? code},
               description = ${description}, qty_ordered = ${ordered}, qty_for_wo = ${qty}, gross_qty = ${qty}, due_date = ${due}::date,
               spec = ${spec}, center_traits = ${JSON.stringify(mapped.traits)}, station_notes = ${notes}, per_sheet = ${mapped.perSheet ?? 1},
               lot = ${String(po.LotID ?? "").trim().slice(0, 200)}
        where id = ${id} and plant_id = ${ctx.plantId}
      `;
    } else {
      const { no } = await legacyNumber(ctx, poid);
      await ctx.sql`
        insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, created_at, spec, center_traits, station_notes, per_sheet, lot)
        values (${id}, ${ctx.plantId}, ${no}, ${String(po.CustomerOrderNumber ?? "").trim().slice(0, 80)}, ${customer}, ${item?.item_code ?? code}, ${description},
                ${ordered}, ${qty}, ${qty}, ${due}::date, ${creator}, (${oldTime(po.Modified)}::timestamp at time zone 'Asia/Jerusalem'),
                ${spec}, ${JSON.stringify(mapped.traits)}, ${notes}, ${mapped.perSheet ?? 1}, ${String(po.LotID ?? "").trim().slice(0, 200)})
      `;
    }
  }
  // לא מחכה יותר בישנה, ולא נפתחה לה פקע כאן — יורדת ממסך הפתיחה
  const stale = await ctx.sql<{ id: string }>`
    select o.id from orders o
    where o.plant_id = ${ctx.plantId} and o.id like ${`lgo-${ctx.plantId}-%`}
      and not exists (select 1 from work_orders w where w.order_id = o.id and w.plant_id = ${ctx.plantId})
      and not exists (select 1 from wo_parts p where p.order_id = o.id and p.plant_id = ${ctx.plantId})
  `;
  for (const row of stale) {
    if (keep.has(row.id)) continue;
    out.removed += 1;
    if (ctx.mode === "live") await ctx.sql`delete from orders where id = ${row.id} and plant_id = ${ctx.plantId}`;
  }
  const screens = (report.screens ??= {});
  screens["פתיחת פקע"] = { old: list.length - (out.opened ?? 0), new: keep.size, missing: [], extra: [] };
}

/** לכל מסך: כמה פקעות בישנה, כמה בחדשה, ודוגמאות לפער */
function tallyScreens(report: SyncReport, poid: string, oldScreens: string[], newScreens: string[]) {
  const screens = (report.screens ??= {});
  const row = (name: string) => (screens[name] ??= { old: 0, new: 0, missing: [], extra: [] });
  for (const name of new Set(oldScreens)) {
    row(name).old += 1;
    if (!newScreens.includes(name) && row(name).missing.length < 8) row(name).missing.push(poid);
  }
  for (const name of new Set(newScreens)) {
    row(name).new += 1;
    if (!oldScreens.includes(name) && row(name).extra.length < 8) row(name).extra.push(poid);
  }
}

/** צד ב׳ מהישנה: המספר החדש של צד א׳ + D, אם צד א׳ כבר יובא והמספר פנוי. אחרת "" */
async function sideBNo(ctx: Ctx, poid: string): Promise<string> {
  const base = legacySideBase(poid);
  if (!base) return "";
  const a = (await ctx.sql<{ wo_no: string }>`select wo_no from work_orders where plant_id = ${ctx.plantId} and legacy_no = ${base} limit 1`)[0];
  if (!a) return "";
  const target = `${a.wo_no}D`;
  const taken = (await ctx.sql<{ id: string }>`select id from work_orders where plant_id = ${ctx.plantId} and wo_no = ${target} limit 1`)[0];
  return taken ? "" : target;
}

/**
 * מספר הפקע בחדשה = המספר בישנה, כולל D של צד ב׳ ואות של גיליון / בן (בעלים 31.10.2026: "שמספרי הפקע יהיו תואמים בין המערכות").
 * תפוס בחדשה (הזמנה או פקע אחרת) — כמו קודם: צד א׳ + D, או המספר הבא בסדרה; taken מסמן שהמספר לא כמו בישנה.
 */
async function legacyNumber(ctx: Ctx, poid: string): Promise<{ no: string; taken: boolean }> {
  const no = poid.trim();
  const used = (await ctx.sql<{ n: number }>`
    select (select count(*) from orders o where o.plant_id = ${ctx.plantId} and o.job_no = ${no})
         + (select count(*) from work_orders w where w.plant_id = ${ctx.plantId} and w.wo_no = ${no}) as n
  `)[0];
  if (no && !Number(used?.n)) return { no, taken: false };
  return { no: (await sideBNo(ctx, poid)) || String((await takeJobNos(ctx.sql, ctx.plantId, 1))[0]), taken: true };
}

/**
 * פק״ע דו־צדדית מהישנה: צד א׳ (X) וצד ב׳ (XD). צד ב׳ מקבל את המספר של צד א׳ עם D (גם אם יובא קודם במספר עצמאי,
 * למשל 245357 → 245356D), שניהם מסומנים דו־צדדי, והקישור של צד ב׳ הוא לצד א׳ בלבד.
 */
export async function pairLegacySides(ctx: Ctx, only?: string[]) {
  const found = await ctx.sql<{ b_id: string; b_no: string; b_order: string; b_legacy: string; a_id: string; a_no: string; a_order: string }>`
    select b.id as b_id, b.wo_no as b_no, b.order_id as b_order, b.legacy_no as b_legacy,
           a.id as a_id, a.wo_no as a_no, a.order_id as a_order
    from work_orders b
    join work_orders a on a.plant_id = b.plant_id and a.legacy_no = left(b.legacy_no, length(b.legacy_no) - 1) and a.id <> b.id
    where b.plant_id = ${ctx.plantId} and b.legacy_no like '_%D'
      and (b.wo_no <> a.wo_no || 'D' or b.job_type <> ${TWO_SIDED} or a.job_type <> ${TWO_SIDED} or b.linked <> a.wo_no)
  `;
  const pairs = only ? found.filter((p) => only.includes(p.b_legacy)) : found;
  if (!pairs.length) return;
  const actor = await fallbackUser(ctx);
  for (const p of pairs) {
    const target = `${p.a_no}D`;
    let renamed = "";
    if (p.b_no !== target) {
      const taken = (await ctx.sql<{ id: string }>`select id from work_orders where plant_id = ${ctx.plantId} and wo_no = ${target} and id <> ${p.b_id} limit 1`)[0];
      if (!taken) {
        await ctx.sql`update work_orders set wo_no = ${target} where id = ${p.b_id}`;
        await ctx.sql`update orders set job_no = ${target} where id = ${p.b_order}`;
        await ctx.sql`update pallets set wo_no = ${target} where source_wo_id = ${p.b_id}`;
        renamed = target;
      }
    }
    await ctx.sql`update work_orders set job_type = ${TWO_SIDED}, linked = ${p.a_no} where id = ${p.b_id}`;
    await ctx.sql`update work_orders set job_type = ${TWO_SIDED} where id = ${p.a_id}`;
    await ctx.sql`update orders set job_type = ${TWO_SIDED} where id in (${p.a_order}, ${p.b_order})`;
    if (renamed) {
      await ctx.sql`
        insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
        values (${crypto.randomUUID()}, ${ctx.plantId}, ${p.b_id}, ${"order"},
                ${`צד ב׳ של ${p.a_no}: המספר ${p.b_no} → ${renamed} (בישנה ${p.b_legacy})`}, ${actor}, ${"{}"})
      `;
    }
  }
}

/**
 * שורה של מסך הפתיחה בישנה שנפתחה כאן, ואחר כך נפתחה גם בישנה (בעלים 2.11.2026: 193252 ו־1003314, אותה עבודה פעמיים ברצפה).
 * מחזיר את הפקע של השורה, או את האיחוד שהיא חלק ממנו. legacy_no לא נכתב בה: הוא קובע חישובים של פקע מהישנה (כמויות, מלאי, העתקה), והדיווחים שלה נעשים כאן
 */
async function openedFromRow(ctx: Ctx, poid: string): Promise<string> {
  const id = pendingId(ctx.plantId, poid);
  const own = (await ctx.sql<{ id: string }>`
    select id from work_orders
    where plant_id = ${ctx.plantId} and order_id = ${id} and status <> 'cancelled' and coalesce(legacy_no, '') = '' and not legacy_sync and wo_no not like '%/%'
    order by created_at limit 1
  `)[0];
  if (own) return own.id;
  const merged = (await ctx.sql<{ id: string }>`
    select w.id from wo_parts p join work_orders w on w.id = p.parent_wo_id
    where p.plant_id = ${ctx.plantId} and p.order_id = ${id} and w.status <> 'cancelled' and not w.legacy_sync
    order by w.created_at limit 1
  `)[0];
  return merged?.id ?? "";
}

/** הפקע שנפתחה כאן היא הפקע של השורה מהישנה: העדכון הבא מוצא אותה, והיא לא מתעדכנת משם (כמו כל פקע שנערכה כאן) */
async function linkOpenedHere(ctx: Ctx, po: LegacyPO, woId: string) {
  await ctx.sql`delete from legacy_map where plant_id = ${ctx.plantId} and source_table = 'tbl_PO' and old_id = ${po.POUID}`;
  await remember(ctx, "tbl_PO", po.POUID, "work_orders", woId);
  await ctx.sql`
    insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
    values (${`lgl-${woId}-${po.POID}`}, ${ctx.plantId}, ${woId}, 'legacy', ${`נפתחה גם בישנה (פקע ${po.POID}). לא נוצרה פקע נוספת, והפקע הזו לא מתעדכנת משם`}, ${await fallbackUser(ctx)}, ${"{}"})
    on conflict (id) do nothing
  `;
}

async function syncPOs(ctx: Ctx, pos: LegacyPO[], report: SyncReport, extra: Details = details({ runId: "" })) {
  const users = await decisions(ctx, "user");
  // תחנות ומכונות: לפי שם זהה בחדשה, או לפי החלטה
  const stations = await decisions(ctx, "station");
  const machineDecisions = await decisions(ctx, "machine");
  const stages = await ctx.sql<{ id: string; name: string }>`select id, name from plant_stages where plant_id = ${ctx.plantId}`;
  const stageByName = new Map(stages.map((st) => [st.name.trim(), st.id]));
  const stageName = new Map(stages.map((st) => [st.id, st.name.trim()]));
  const centerOf = (name: string) => stageByName.get(name) ?? (stations.get(name)?.decision === "link" ? stations.get(name)!.newValue : "");
  const machineRows = await ctx.sql<{ id: string; name: string; center_id: string }>`select id, name, center_id from machines where plant_id = ${ctx.plantId}`;
  const machineByName = new Map(machineRows.map((m) => [m.name.trim().toLowerCase(), m.id]));
  const statusDecisions = await decisions(ctx, "status");
  const itemDecisions = await decisions(ctx, "item");
  const parentDecisions = await decisions(ctx, "parent");
  const done = await mapped(ctx, "tbl_PO", pos.map((p) => p.POUID));
  // נמחקה כאן והמנהל ביקש ליצור אותה מחדש (מסך ההשוואה). אחרת פקע שנמחקה כאן נשארת מחוקה
  const recreate = new Set((await ctx.sql<{ poid: string }>`select poid from legacy_refresh where plant_id = ${ctx.plantId} and recreate`).map((r) => r.poid));
  const cache = new Map<string, string>();
  for (const po of pos) {
    report.workOrders.received += 1;
    // מה שנשלח בריצה הזו (לסגירת מה שכבר לא מוצג באף מסך בישנה, בסוף ריצה מלאה)
    await ctx.sql`insert into legacy_dry_seen (plant_id, kind, value) values (${ctx.plantId}, 'sent', ${po.POID}) on conflict do nothing`;
    const mappedStatus = STATUS_MAP[(po.Status ?? "").trim().toLowerCase()] ?? statusDecisions.get((po.Status ?? "").trim())?.newValue ?? "";
    // באג בישנה השאיר פקעות "פתוחות" שאין להן עבודה באף תחנה. פתוחה באמת = יש בה עבודה בתחנה.
    // לא שוחררה ונפתחה בשנה האחרונה — במסך השחרור (טיוטה). כל השאר — נסגרת, ובהיסטוריה נרשם למה
    let status = mappedStatus;
    let closedOnImport = false;
    // מסך השחרור בישנה מציג כברירת מחדל "ייצור בלבד": פקע קדם ייצור (PO_PRE_PRESS) שלא שוחררה לא מופיעה בו
    const prepress = (parseTagString(po.Tags).PO_PRE_PRESS ?? "").trim().toLowerCase() === "true";
    const inRelease = Boolean(Number(po.InRelease)) && !prepress;
    const openSteps = po.OpenSteps === undefined || po.OpenSteps === null ? null : String(po.OpenSteps).split("\u2016").map((x) => x.trim()).filter(Boolean);
    if (openSteps && status && status !== "cancelled") {
      // בדיוק מה שהמסכים בישנה מציגים: בתחנה — ברצפה; במסך השחרור — טיוטה; אחרת סגורה
      if (openSteps.length) status = "released";
      else if (inRelease) status = "draft";
      else if (status === "released" || status === "draft") {
        status = "done";
        closedOnImport = true;
      }
    } else if ((status === "released" || status === "draft") && po.AtStation !== undefined && po.AtStation !== null) {
      if (Number(po.AtStation)) status = "released";
      else if (String(po.Released ?? "").trim().toLowerCase() !== "true" && (!report.cutoff || day(po.Created) >= report.cutoff)) status = "draft";
      else {
        status = "done";
        closedOnImport = true;
      }
    }
    report.workOrders.byStatus[po.Status] = (report.workOrders.byStatus[po.Status] ?? 0) + 1;
    // מה מוצג במסך השחרור בישנה (להשוואה שורה מול שורה) — לפני הדילוג על פקע שנערכה כאן
    if (openSteps && ctx.mode === "live") {
      if (status === "draft") {
        const kind = (parseTagString(po.Tags).PO_Type ?? "").trim().toUpperCase();
        const sheet = extra.partOf.get(po.POID)?.GilionPOID ?? "";
        await ctx.sql`
          insert into legacy_screens (plant_id, screen, poid, kind, sheet, item, updated_at) values (${ctx.plantId}, 'release', ${po.POID}, ${kind}, ${sheet}, ${(po.CatalogID ?? "").trim()}, now())
          on conflict (plant_id, screen, poid) do update set kind = excluded.kind, sheet = excluded.sheet, item = excluded.item, updated_at = now()
        `;
      } else await ctx.sql`delete from legacy_screens where plant_id = ${ctx.plantId} and screen = 'release' and poid = ${po.POID}`;
    }
    // מסכי התחנות בישנה: איפה הפקע מוצגת היום (להשוואה תחנה מול תחנה) — לפני הדילוג על פקע שנערכה כאן
    if (openSteps && ctx.mode === "live") {
      await ctx.sql`delete from legacy_screens where plant_id = ${ctx.plantId} and screen like 'station:%' and poid = ${po.POID}`;
      const kind = (parseTagString(po.Tags).PO_Type ?? "").trim().toUpperCase();
      for (const name of new Set(status === "cancelled" ? [] : openSteps.map(stationName))) {
        await ctx.sql`
          insert into legacy_screens (plant_id, screen, poid, kind, sheet, item, qty, updated_at)
          values (${ctx.plantId}, ${`station:${name}`}, ${po.POID}, ${kind}, ${extra.partOf.get(po.POID)?.GilionPOID ?? ""}, ${(po.CatalogID ?? "").trim()}, ${Number(po.RequestedQty) || null}, now())
          on conflict (plant_id, screen, poid) do update set kind = excluded.kind, sheet = excluded.sheet, item = excluded.item, qty = excluded.qty, updated_at = now()
        `;
      }
    }
    let existingWo = done.get(po.POUID);
    const row = existingWo ? (await ctx.sql<{ legacy_sync: boolean }>`select legacy_sync from work_orders where id = ${existingWo} and plant_id = ${ctx.plantId}`)[0] : undefined;
    // אין לה פקע מהישנה (עוד לא יובאה, או שהעותק נמחק כאן), והשורה שלה כבר נפתחה כאן: אותה עבודה, לא פקע שנייה
    const openedHere = row || recreate.has(po.POID) ? "" : await openedFromRow(ctx, po.POID);
    if (openedHere) {
      if (ctx.mode === "live") await linkOpenedHere(ctx, po, openedHere);
      report.workOrders.detached += 1;
      continue;
    }
    if (existingWo) {
      // נמחקה כאן (ניקוי הזמנות ישנות / מחיקה מלאה) — לא נוצרת מחדש, אלא אם ביקשו
      if (!row && !recreate.has(po.POID)) {
        report.workOrders.detached += 1;
        continue;
      }
      if (!row) {
        if (ctx.mode === "live") await ctx.sql`delete from legacy_map where plant_id = ${ctx.plantId} and source_table = 'tbl_PO' and old_id = ${po.POUID}`;
        existingWo = undefined;
      }
      if (row && !row.legacy_sync) {
        report.workOrders.detached += 1;
        continue;
      }
    }
    // קשרים: סטטוס, פריט, משתמשים
    const missing: string[] = [];
    if (!status) {
      missing.push("status");
      await issue(ctx, "status", po.Status, "סטטוס שאין לו מיפוי", po.POID);
    }
    const code = (po.CatalogID ?? "").trim();
    const item = code ? (await ctx.sql<{ id: string; description: string; item_code: string }>`select id, description, item_code from items where plant_id = ${ctx.plantId} and lower(item_code) = lower(${code}) order by (item_code = ${code}) desc limit 1`)[0] : undefined;
    // בהרצה יבשה הפריט עוד לא נכתב: מספיק שהגיע מ־tbl_Catalog באותה ריצה
    const itemSeen = !item && code && ctx.mode !== "live"
      ? Boolean((await ctx.sql<{ value: string }>`select value from legacy_dry_seen where plant_id = ${ctx.plantId} and kind = 'item' and value = ${code.toLowerCase()}`)[0])
      : false;
    const itemChoice = !item && !itemSeen ? itemDecisions.get(code || "(ריק)")?.decision ?? "create" : undefined;
    if (itemChoice === "skip") {
      report.workOrders.skipped += 1;
      continue;
    }
    // קשר שלא קיים בישנה עצמה: הפקע נכנסת בלעדיו, ובהיסטוריה שלה נרשם מה חסר (לא שואלים, לא זורקים)
    const lost: string[] = [];
    if (!code) lost.push("מק״ט ריק בישנה");
    void users;
    // פקע אב (פקע שפוצלה): המספר החדש של האב. בהרצה יבשה מספיק שהאב הגיע קודם באותה ריצה
    const parentNo = (po.ParentPOID ?? "").trim();
    let parentWoNo = "";
    if (parentNo) {
      parentWoNo = (await ctx.sql<{ wo_no: string }>`select wo_no from work_orders where plant_id = ${ctx.plantId} and legacy_no = ${parentNo} limit 1`)[0]?.wo_no ?? "";
      const parentSeen = !parentWoNo && ctx.mode !== "live"
        ? Boolean((await ctx.sql<{ value: string }>`select value from legacy_dry_seen where plant_id = ${ctx.plantId} and kind = 'po' and value = ${parentNo}`)[0])
        : false;
      const choice = parentDecisions.get(parentNo)?.decision;
      if (!parentWoNo && !parentSeen && choice === "skip") {
        report.workOrders.skipped += 1;
        continue;
      }
      if (!parentWoNo && !parentSeen) lost.push(`פקע אב ${parentNo} לא נמצאה בישנה`);
    }
    // ניתוב ודיווחים: תחנה או מכונה שאין להן התאמה — נעצר לשאלה (לא מנחשים)
    const equipment: LegacyMachineRow[] = (extra.stepTags.get(po.POID) ?? [])
      .filter((t) => t.TagDefId === "Equipment" && t.Value?.trim() && t.StepID)
      .map((t) => ({ POID: t.POID, StepID: t.StepID!, MachineID: t.Value.trim(), Created: "" }));
    const plan = buildRoute(status, extra.route.get(po.POID) ?? [], extra.steps.get(po.POID) ?? [], centerOf, openSteps ?? undefined);
    // פקע קדם ייצור שנסגרה ולא דווחה עליה עבודה: לא נכנסת (בעלים 1.11: "אפשר למחוק את פקעות קדם הייצור - אין בהם שימוש היום"), וגם לא חוזרת אחרי מחיקה.
    // פקע שעוד פתוחה בתחנה, או שכבר קיימת — ממשיכה כרגיל
    if (prepress && status === "done" && !existingWo && !extra.partOf.has(po.POID) && !extra.parts.has(po.POID) && !extra.produced.get(po.POID)?.length) {
      report.workOrders.skipped += 1;
      continue;
    }
    if (openSteps) {
      // השוואה מסך מול מסך: איפה היא בישנה, ואיפה היא תהיה בחדשה
      const oldScreens = status === "cancelled" ? [] : openSteps.length ? openSteps.map(stationName) : inRelease ? ["שחרור"] : [];
      const newScreens = status === "draft" ? ["שחרור"] : status === "released" ? plan.positions.filter((x) => x.status === "active").map((x) => stageName.get(x.centerId) ?? x.centerId) : [];
      // פער: מה קרה לה בחדשה (סטטוס, התחנות בניתוב, איזו פעילה) — כדי לתקן בלי לנחש
      const why = `${po.POID}[${status}; ${plan.positions.map((x) => `${stageName.get(x.centerId) ?? x.centerId}${x.status === "active" ? "*" : ""}`).join(">") || "אין ניתוב"}${plan.unknown.length ? `; לא מוכרות: ${plan.unknown.join(",")}` : ""}]`;
      tallyScreens(report, why, oldScreens, newScreens);
    }
    for (const name of plan.unknown) {
      missing.push("station");
      await issue(ctx, "station", stationName(name), "תחנה מהמערכת הישנה שאין לה תחנה בשם זהה בחדשה", po.POID);
    }
    const runs = buildRuns(plan.positions, extra.steps.get(po.POID) ?? [], extra.produced.get(po.POID) ?? [], extra.scrap.get(po.POID) ?? [], [...equipment, ...(extra.machineUses.get(po.POID) ?? [])]);
    for (const run of runs) {
      if (!run.machine || machineByName.has(run.machine.toLowerCase())) continue;
      const choice = machineDecisions.get(run.machine);
      // מכונה שאין בחדשה: נוצרת בשם שלה, בתחנה שבה עבדה (writeSteps). החלטה קודמת לחבר — נשמרת
      void choice;
    }
    // גיליון (C): כל חלק (E) צריך להיות פקע שכבר יובאה. חלק שחסר — נעצר לשאלה
    const combo = extra.parts.get(po.POID) ?? [];
    const comboChoice = combo.length ? (await decisions(ctx, "combo")).get(po.POID)?.decision : undefined;
    const partWos: { row: LegacyGilionRow; woId: string; orderId: string; itemCode: string; description: string; qty: number }[] = [];
    if (combo.length && comboChoice === "skip") {
      report.workOrders.skipped += 1;
      continue;
    }
    if (combo.length && comboChoice !== "nolink") {
      for (const row of combo) {
        const part = (await ctx.sql<{ id: string; order_id: string; item_code: string; description: string; qty: number }>`
          select w.id, w.order_id, o.item_code, o.description, w.qty from work_orders w join orders o on o.id = w.order_id
          where w.plant_id = ${ctx.plantId} and w.legacy_no = ${row.POID} limit 1`)[0];
        if (part) partWos.push({ row, woId: part.id, orderId: part.order_id, itemCode: part.item_code, description: part.description, qty: Number(part.qty) });
        // עוד לא יובא: יקושר מצד הבן כשיגיע (סדר היצירה בישנה לא משנה)
      }
    }
    if (missing.length) {
      report.workOrders.stopped += 1;
      continue;
    }
    if (ctx.mode !== "live") {
      await ctx.sql`insert into legacy_dry_seen (plant_id, kind, value) values (${ctx.plantId}, 'po', ${po.POID}) on conflict do nothing`;
    }
    if (existingWo) report.workOrders.updated += 1;
    else report.workOrders.new += 1;
    if (ctx.mode !== "live") continue;

    const creator = (await userId(ctx, po.UserID, cache)) || (await fallbackUser(ctx));
    const closer = await userId(ctx, po.EndUserID, cache);
    // מק״ט שהוחלט ליצור (לא היה ב־tbl_Catalog): פריט עם המק״ט בלבד
    if (code && !item) {
      await ctx.sql`insert into items (id, plant_id, item_code, description) values (${crypto.randomUUID()}, ${ctx.plantId}, ${code}, '') on conflict do nothing`;
    }
    const customer = (po.CustomerName ?? "").trim();
    if (customer) {
      await ctx.sql`insert into customers (id, plant_id, name) values (${crypto.randomUUID()}, ${ctx.plantId}, ${customer}) on conflict (plant_id, name) do nothing`;
    }
    const due = day(po.RequestedDate) || day(po.Created);
    const qty = Math.max(0, Math.round(Number(po.RequestedQty) || 0));
    const orderNo = String(po.CustomerOrderNumber ?? "").trim().slice(0, 80);
    // מאפייני התחנות מהישנה: כל תג לתחנה שלו, "לא" וריק לא נכנסים (tags.ts)
    const tagValues = parseTagString(po.Tags);
    const mapped = mapTags(tagValues);
    // תג בלי מיפוי לתחנה (נוסף בישנה אחרי שהמיפוי אושר): לא נזרק — נרשם לשאלה, והערך נכנס להערות התחנה
    // (בעלים 31.10.2026: "אם יש מידע שאין לו מיקום טבעי — תשים אותו בהערות של התחנה"): לתחנה של הקידומת שלו, אחרת לכל הניתוב
    for (const tag of mapped.unknown) await issue(ctx, "tag", tag, "מאפיין מהמערכת הישנה שאין לו מקום בתחנה", `${po.POID}: ${tagValues[tag] ?? ""}`);
    // שורה מסוג E בטבלת הגיליונות קובעת גם כשהתג אומר אחרת: לא מעתיקים ממנה (copy.ts)
    const partMark = extra.partOf.has(po.POID) && !/סוג פקע: E/.test(mapped.readOnly) ? "סוג פקע: E" : "";
    const internal = [mapped.readOnly, partMark].filter(Boolean).join(" · ");
    const spec = JSON.stringify({ openedOn: day(po.Created), ...mapped.spec, ...(internal ? { internalNote: `מהמערכת הישנה · ${internal}` } : {}) });
    const traits = JSON.stringify(mapped.traits);
    const notes = JSON.stringify([...mapped.notes, ...unknownTagNotes(mapped.unknown, tagValues, plan.positions.map((x) => x.centerId))]);
    // "פ.גיליון" בישנה = החיתוך (1 = בלי)
    const cut = mapped.cut ?? 1;
    // "יח.לגיליון" בישנה = יחידות בכל חלק אחרי החיתוך (המסך שלה: גיליונות × יח.לגיליון × פ.גיליון — 191745: 4,625 × 11 × 2 = 101,750).
    // כאן יח׳ במבלט נשמר לכל הגיליון, ומסך השחרור וכרטיס הפקע מציגים אותו ÷ החיתוך — אותו מספר כמו בישנה (1.11).
    // גיליון C: סך המקומות בגיליון, כמו שהיה (writeCombo)
    const sheetJob = combo.length > 0 || (tagValues.PO_Type ?? "").trim().toUpperCase() === "C";
    const perSheet = (mapped.perSheet ?? 1) * (sheetJob ? 1 : cut);
    // בישנה RequestedQty הוא גיליונות כשיש יותר מיחידה אחת בגיליון (PO_ITEMS_IN_SHEET): 60,000 גיליונות × 2 = 120,000 יח׳.
    // אותו כלל כמו במסך השחרור: הכמות בגיליונות עד הפיצול בשטאנץ, ושם מוכפלת ביחידות במבלט (qty_in_sheets)
    const inSheets = perSheet > 1;
    // "פרטים" בישנה (LotID) — אותה עמודה במסכים החדשים
    const lot = String(po.LotID ?? "").trim().slice(0, 200);
    const ordered = mapped.originalQty ?? qty;
    let woId = existingWo ?? "";
    // פקע בן (E) שנוצרה בישנה אחרי הפיצול: עד עכשיו היה לה ממלא מקום (בן מוחזק בקומבינציה) — ממשיכים אותו, לא יוצרים כפול
    if (!woId) {
      const held = (await ctx.sql<{ id: string }>`select id from work_orders where plant_id = ${ctx.plantId} and legacy_no = ${po.POID} and id like 'lge-%' limit 1`)[0];
      if (held) {
        woId = held.id;
        await remember(ctx, "tbl_PO", po.POUID, "work_orders", woId);
      }
    }
    if (!woId) {
      await ctx.sql`
        delete from orders o where o.id = ${pendingId(ctx.plantId, po.POID)} and o.plant_id = ${ctx.plantId}
          and not exists (select 1 from work_orders w where w.order_id = o.id and w.plant_id = ${ctx.plantId}) and not exists (select 1 from wo_parts p where p.order_id = o.id and p.plant_id = ${ctx.plantId})
      `;
      // המספר כמו בישנה (גם צד ב׳ — מספר צד א׳ + D); תפוס — המספר הבא, ונרשם בהיסטוריה
      const { no, taken } = await legacyNumber(ctx, po.POID);
      if (taken) lost.push(`המספר ${po.POID} כבר תפוס בחדשה — קיבלה ${no}`);
      const orderId = crypto.randomUUID();
      woId = crypto.randomUUID();
      await ctx.sql`
        insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, created_at, spec, center_traits, station_notes, per_sheet, lot)
        values (${orderId}, ${ctx.plantId}, ${String(no)}, ${orderNo}, ${customer}, ${item?.item_code ?? code}, ${item?.description ?? ""}, ${ordered}, ${qty}, ${qty}, ${due}::date, ${creator}, (${oldTime(po.Created)}::timestamp at time zone 'Asia/Jerusalem'), ${spec}, ${traits}, ${notes}, ${perSheet}, ${lot})
      `;
      await ctx.sql`
        insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by, created_at, legacy_no, legacy_sync, legacy_synced_at, legacy_shipped, linked, qty_in_sheets, sheet_cut)
        values (${woId}, ${ctx.plantId}, ${String(no)}, ${orderId}, ${qty}, ${qty}, ${status}, ${creator}, (${oldTime(po.Created)}::timestamp at time zone 'Asia/Jerusalem'), ${po.POID}, true, now(), ${status === "done"}, ${parentWoNo}, ${inSheets}, ${cut})
      `;
      await remember(ctx, "tbl_PO", po.POUID, "work_orders", woId);
    } else {
      await ctx.sql`
        update work_orders set qty = ${qty}, gross_qty = ${qty}, status = ${status}, legacy_synced_at = now(), legacy_shipped = ${status === "done"},
               linked = case when job_type = ${TWO_SIDED} and legacy_no like '_%D' then linked else ${parentWoNo} end,
               qty_in_sheets = ${inSheets}, sheet_cut = ${cut}
        where id = ${woId} and plant_id = ${ctx.plantId}
      `;
      await ctx.sql`
        update orders set customer = ${customer}, order_no = ${orderNo}, qty_ordered = ${ordered}, qty_for_wo = ${qty}, gross_qty = ${qty}, due_date = ${due}::date,
          spec = ${spec}, center_traits = ${traits}, station_notes = ${notes}, per_sheet = ${perSheet}, lot = ${lot}
        where plant_id = ${ctx.plantId} and id = (select w.order_id from work_orders w where w.id = ${woId} and w.plant_id = ${ctx.plantId})
      `;
    }
    // תנועות מהישנה (מזהה קבוע, כך שסנכרון חוזר מעדכן ולא מכפיל)
    const moves: { key: string; at: string | null | undefined; actor: string; summary: string; when: boolean }[] = [
      {
        key: "release",
        at: po.AvailTime,
        actor: creator,
        summary: "שחרור לרצפה",
        when: Boolean(po.AvailTime) && Date.parse(String(po.AvailTime)) - Date.parse(String(po.Created)) > 60_000,
      },
      { key: "start", at: po.StartTime, actor: creator, summary: "תחילת ייצור", when: Boolean(po.StartTime) },
      { key: "end", at: po.EndTime, actor: closer, summary: "הפקע הסתיימה", when: Boolean(po.EndTime) },
    ];
    for (const m of moves) {
      if (!m.when) continue;
      await ctx.sql`
        insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot, created_at)
        values (${`lg-${po.POUID}-${m.key}`}, ${ctx.plantId}, ${woId}, 'legacy', ${m.summary}, ${m.actor}, '{}', (${oldTime(m.at)}::timestamp at time zone 'Asia/Jerusalem'))
        on conflict (id) do update set summary = excluded.summary, actor_id = excluded.actor_id, created_at = excluded.created_at
      `;
    }
    await writeSteps(ctx, po, woId, creator, plan.positions, runs, extra, cache, machineByName, machineDecisions, report);
    await unitsAfterClosedSteps(ctx.sql, ctx.plantId, woId);
    // בישנה בן (E) של גיליון פתוח קיים רק בטבלת הגיליון — פקע נוצרת לו רק אחרי הפיצול. בחדשה: בן מוחזק (held) בקומבינציה,
    // כמו בן של איחוד שנעשה בחדשה, עם המק״ט, הכמות והיחידות מהגיליון. כשהפקע שלו תיווצר בישנה — הסנכרון ממשיך אותו
    if (combo.length && comboChoice !== "nolink") {
      for (const row of combo) {
        if (partWos.some((x) => x.row.POID === row.POID)) continue;
        const held = await heldChild(ctx, row, { customer, due, creator, orderNo, created: po.Created, closed: status === "done" || status === "cancelled" });
        partWos.push({ row, ...held });
      }
    }
    if (partWos.length) await writeCombo(ctx, woId, extra.sheets.get(po.POID), partWos, creator);
    // פקע בן (E): קישור לגיליון שלה אם הוא כבר במערכת (הגיליון יכול להיווצר לפני הבנים או אחריהם)
    const mine = extra.partOf.get(po.POID);
    if (mine) {
      const sheet = (await ctx.sql<{ id: string }>`select id from work_orders where plant_id = ${ctx.plantId} and legacy_no = ${mine.GilionPOID} limit 1`)[0];
      const me = (await ctx.sql<{ order_id: string; item_code: string; description: string; qty: number }>`
        select w.order_id, o.item_code, o.description, w.qty from work_orders w join orders o on o.id = w.order_id where w.id = ${woId} and w.plant_id = ${ctx.plantId}`)[0];
      if (sheet && me) {
        await writeCombo(ctx, sheet.id, extra.sheets.get(mine.GilionPOID), [{ row: mine, woId, orderId: me.order_id, itemCode: me.item_code, description: me.description, qty: Number(me.qty) }], creator);
      }
    }
    if (closedOnImport) {
      await ctx.sql`
        insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot, created_at)
        values (${`lgx-${po.POUID}`}, ${ctx.plantId}, ${woId}, 'legacy', ${prepress && Number(po.InRelease) ? `נסגרה בייבוא: קדם ייצור שלא שוחרר בישנה (לא מופיע במסך השחרור הישן, "ייצור בלבד")` : `נסגרה בייבוא: בישנה סומנה ${po.Status} אבל לא הייתה בה עבודה באף תחנה`}, ${creator}, '{}', now())
        on conflict (id) do update set summary = excluded.summary
      `;
    }
    if (lost.length) {
      await ctx.sql`
        insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot, created_at)
        values (${`lgl-${po.POUID}`}, ${ctx.plantId}, ${woId}, 'legacy', ${`קשר שלא קיים במערכת הישנה: ${lost.join(" · ")}`}, ${creator}, '{}', now())
        on conflict (id) do update set summary = excluded.summary
      `;
    }
  }
}

/** בן מוחזק לגיליון: פקע E שעוד אין לה פקע בישנה (tbl_PO). מזהה קבוע, כך שסנכרון חוזר מעדכן ולא מכפיל */
async function heldChild(
  ctx: Ctx,
  row: LegacyGilionRow,
  head: { customer: string; due: string; creator: string; orderNo: string; created: string | null | undefined; closed: boolean },
): Promise<{ woId: string; orderId: string; itemCode: string; description: string; qty: number }> {
  const woId = `lge-${ctx.plantId}-${row.POID}`;
  const code = String(row.CatalogID ?? "").trim();
  const qty = Math.max(0, Math.round(Number(row.RequestedQTY) || 0));
  const item = code ? (await ctx.sql<{ item_code: string; description: string }>`select item_code, description from items where plant_id = ${ctx.plantId} and lower(item_code) = lower(${code}) limit 1`)[0] : undefined;
  const status = head.closed ? "done" : "held";
  const existing = (await ctx.sql<{ order_id: string; legacy_sync: boolean }>`select order_id, legacy_sync from work_orders where id = ${woId} and plant_id = ${ctx.plantId}`)[0];
  if (existing) {
    if (existing.legacy_sync) {
      await ctx.sql`update work_orders set qty = ${qty}, gross_qty = ${qty}, status = ${status}, legacy_synced_at = now() where id = ${woId} and plant_id = ${ctx.plantId} and status in ('held', 'done')`;
      await ctx.sql`update orders set qty_ordered = ${qty}, qty_for_wo = ${qty}, gross_qty = ${qty}, customer = ${head.customer}, due_date = ${head.due}::date where id = ${existing.order_id} and plant_id = ${ctx.plantId}`;
    }
    return { woId, orderId: existing.order_id, itemCode: item?.item_code ?? code, description: item?.description ?? "", qty };
  }
  const { no } = await legacyNumber(ctx, row.POID);
  const orderId = `lgeo-${ctx.plantId}-${row.POID}`;
  // התאריך של הגיליון: בלי תאריך הבן מקבל את יום הייבוא, ופקע ישנה נראית חדשה
  const created = oldTime(head.created);
  await ctx.sql`
    insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, created_at, spec, per_sheet)
    values (${orderId}, ${ctx.plantId}, ${String(no)}, ${head.orderNo}, ${head.customer}, ${item?.item_code ?? code}, ${item?.description ?? ""}, ${qty}, ${qty}, ${qty}, ${head.due}::date, ${head.creator}, coalesce((${created}::timestamp at time zone 'Asia/Jerusalem'), now()), '{}', 1)
    on conflict (id) do nothing
  `;
  await ctx.sql`
    insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by, created_at, legacy_no, legacy_sync, legacy_synced_at, legacy_shipped)
    values (${woId}, ${ctx.plantId}, ${String(no)}, ${orderId}, ${qty}, ${qty}, ${status}, ${head.creator}, coalesce((${created}::timestamp at time zone 'Asia/Jerusalem'), now()), ${row.POID}, true, now(), ${head.closed})
    on conflict (id) do nothing
  `;
  return { woId, orderId, itemCode: item?.item_code ?? code, description: item?.description ?? "", qty };
}

/**
 * גיליון מאוחד: הפקע C היא קומבינציה, כל E חלק בה. MultQty של E — המקומות של החלק בגיליון (כמו שנרשמו בישנה).
 * סך המקומות בגיליון = "יח.לגיליון" של C (PO_ITEMS_IN_SHEET, per_sheet של ההזמנה) — כמו בשאילתא הישנה (178189C: 6),
 * לא סכום החלקים (1+1). מה שלא שויך לחלק — מקומות ריקים. בלי יח.לגיליון: MultQty של C, ואחרת סכום החלקים.
 */
async function writeCombo(
  ctx: Ctx,
  woId: string,
  sheet: LegacyGilionRow | undefined,
  parts: { row: LegacyGilionRow; woId: string; orderId: string; itemCode: string; description: string; qty: number }[],
  actor: string,
) {
  for (const p of parts) {
    await ctx.sql`
      insert into wo_parts (id, plant_id, parent_wo_id, order_id, child_wo_id, item_code, description, qty, ups)
      values (${`lgp-${p.woId}`}, ${ctx.plantId}, ${woId}, ${p.orderId}, ${p.woId}, ${p.itemCode}, ${p.description}, ${p.qty}, ${Math.max(1, Math.round(Number(p.row.MultQty) || 1))})
      on conflict (id) do update set parent_wo_id = excluded.parent_wo_id, qty = excluded.qty, ups = excluded.ups
    `;
  }
  const head = (await ctx.sql<{ per_sheet: number }>`select o.per_sheet from work_orders w join orders o on o.id = w.order_id where w.id = ${woId}`)[0];
  const linked = await ctx.sql<{ n: number }>`select coalesce(sum(ups), 0)::int as n from wo_parts where parent_wo_id = ${woId}`;
  const sum = Math.max(1, Number(linked[0]?.n) || 1);
  const fromSheet = Math.round(Number(sheet?.MultQty) || 0);
  const total = Number(head?.per_sheet) > 1 ? Math.round(Number(head!.per_sheet)) : fromSheet > 1 ? fromSheet : sum;
  await ctx.sql`update work_orders set sheet_ups = ${Math.max(sum, total)} where id = ${woId}`;
  // בן עם כמות שלא יכולה לצאת מהגיליון (192014C): לפי הגיליון, גם אחרי שהישנה כותבת אותה שוב בכל סנכרון
  for (const fix of await findComboFixes(ctx.sql, ctx.plantId, woId)) await applyComboFix(ctx.sql, ctx.plantId, actor, fix);
}

/**
 * הכמות כמו שהייתה יוצאת מהשלבים שכבר נסגרו בישנה (בעלים 29.10.2026, 245365 — ישנה 191589: 3,600 גיליונות × 6 נשארו 3,600
 * בהדבקה). בישנה RequestedQty בגיליונות; בחדשה החיתוך (פ.גיליון > 1) מכפיל ביציאה ממנו, והשטאנץ (שלב הפיצול) הופך גיליונות
 * ליחידות — בסיום השלב (finishStep, api/station.ts). פקע שעברה אותם בישנה — כאן, באותו חשבון. הכמות נכתבת קודם מחדש
 * מ־RequestedQty, כך שסנכרון חוזר לא מכפיל פעמיים.
 */
export async function unitsAfterClosedSteps(sql: Sql, plantId: string, woId: string): Promise<void> {
  const wo = (
    await sql<{ qty: number; gross_qty: number; qty_in_sheets: boolean; sheet_cut: number; per_sheet: number; parts: number }>`
      select w.qty, w.gross_qty, w.qty_in_sheets, w.sheet_cut, o.per_sheet,
             (select count(*)::int from wo_parts p where p.parent_wo_id = w.id and p.plant_id = ${plantId}) as parts
      from work_orders w join orders o on o.id = w.order_id
      where w.id = ${woId} and w.plant_id = ${plantId} and o.plant_id = ${plantId}
    `
  )[0];
  if (!wo) return;
  const steps = (
    await sql<{ id: string; center_id: string; seq: number; status: string; split: boolean; cut_mult: boolean }>`
      select s.id, s.center_id, s.seq, s.status, s.split, s.cut_mult from route_steps s join work_orders w on w.id = s.work_order_id
      where s.work_order_id = ${woId} and w.plant_id = ${plantId}
    `
  ).map((s) => ({ id: s.id, centerId: s.center_id, seq: Number(s.seq), status: s.status, split: Boolean(s.split), cutMult: Boolean(s.cut_mult) }));
  const next = unitsAfterClosed({
    qty: Number(wo.qty),
    gross: Number(wo.gross_qty) || Number(wo.qty),
    perSheet: Number(wo.per_sheet) || 1,
    sheetCut: Number(wo.sheet_cut) || 1,
    parts: Number(wo.parts) || 0,
    qtyInSheets: Boolean(wo.qty_in_sheets),
    steps,
  });
  await sql`update work_orders set qty = ${next.qty}, gross_qty = ${next.gross}, cut_step_id = ${next.cutStepId} where id = ${woId} and plant_id = ${plantId}`;
}

/** ניתוב, דיווחים והיסטוריה מהישנה. כל סנכרון כותב מחדש (הפקע עוד לא נערכה בחדשה — אחרת היא מנותקת) */
async function writeSteps(
  ctx: Ctx,
  po: LegacyPO,
  woId: string,
  creator: string,
  positions: RoutePos[],
  runs: RunPlan[],
  extra: Details,
  cache: Map<string, string>,
  machineByName: Map<string, string>,
  machineDecisions: Map<string, { decision: string; newValue: string }>,
  report: SyncReport,
) {
  if (!positions.length) return;
  await ctx.sql`delete from route_steps where work_order_id in (select id from work_orders where id = ${woId} and plant_id = ${ctx.plantId})`;
  const stepIds: string[] = [];
  for (let i = 0; i < positions.length; i++) {
    const pos = positions[i]!;
    const id = `lgs-${woId}-${i + 1}`;
    stepIds.push(id);
    await ctx.sql`
      insert into route_steps (id, work_order_id, seq, center_id, status, rework)
      values (${id}, ${woId}, ${i + 1}, ${pos.centerId}, ${pos.status}, ${pos.rework})
    `;
  }
  const steps = (report.steps ??= { routes: 0, runs: 0, moves: 0, machines: 0 });
  steps.routes += 1;
  // נייר אינפורמטיבית: פקע ישנה שעומדת בנייר עוברת לשלב הבא (גם אם בישנה עוד מסומנת שם)
  await skipInfoSteps(ctx.sql, woId);
  for (const run of runs) {
    let machineId = run.machine ? machineByName.get(run.machine.toLowerCase()) ?? "" : "";
    if (run.machine && !machineId) {
      const choice = machineDecisions.get(run.machine);
      if (choice?.decision === "link") machineId = choice.newValue;
      else {
        // ליצור את המכונה (החלטה), בתחנה שבה עבדה
        machineId = `lgm-${ctx.plantId}-${run.machine.toLowerCase().replace(/[^a-z0-9א-ת]+/g, "-")}`;
        await ctx.sql`insert into machines (id, plant_id, center_id, name) values (${machineId}, ${ctx.plantId}, ${run.centerId}, ${run.machine}) on conflict (id) do nothing`;
        steps.machines += 1;
      }
      machineByName.set(run.machine.toLowerCase(), machineId);
    }
    if (!machineId) {
      // דיווח בלי מכונה רשומה: מכונה "מהמערכת הישנה" בתחנה, לא פעילה (לא מופיעה לעובדים)
      machineId = `lgm-${ctx.plantId}-${run.centerId}-old`;
      await ctx.sql`insert into machines (id, plant_id, center_id, name, active) values (${machineId}, ${ctx.plantId}, ${run.centerId}, 'מהמערכת הישנה', false) on conflict (id) do nothing`;
    }
    const operator = (await userId(ctx, run.operator, cache)) || creator;
    const started = run.startedAt || run.finishedAt || po.Created;
    const finished = run.finishedAt || started;
    await ctx.sql`
      insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, scrap_qty, started_at, setup_done_at, finished_at)
      values (${`lgr-${woId}-${run.seq}`}, ${ctx.plantId}, ${woId}, ${stepIds[run.seq - 1]!}, ${machineId}, ${operator}, 'done', ${run.good}, ${run.scrap},
              (${oldTime(started)}::timestamp at time zone 'Asia/Jerusalem'), (${oldTime(started)}::timestamp at time zone 'Asia/Jerusalem'), (${oldTime(finished)}::timestamp at time zone 'Asia/Jerusalem'))
    `;
    steps.runs += 1;
  }
  // היסטוריה לקריאה בלבד: העברות בין תחנות, ביטולים, סיבות פער ואישורי QA
  const move = async (id: string, at: string | null | undefined, actorRaw: string | null | undefined, summary: string) => {
    if (!at) return;
    const actor = (await userId(ctx, actorRaw, cache)) || creator;
    await ctx.sql`
      insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot, created_at)
      values (${id}, ${ctx.plantId}, ${woId}, 'legacy', ${summary.slice(0, 400)}, ${actor}, '{}', (${oldTime(at)}::timestamp at time zone 'Asia/Jerusalem'))
      on conflict (id) do update set summary = excluded.summary, actor_id = excluded.actor_id, created_at = excluded.created_at
    `;
    steps.moves += 1;
  };
  for (const t of extra.transfers.get(po.POID) ?? []) {
    const from = t.StepIDo ? stationName(t.StepIDo) : "פתיחה";
    await move(`lgt-${t.UID}`, t.Created, t.UserID, `העברה: ${from} → ${stationName(t.StepIDt ?? "")}${t.TransferredQty ? ` · ${t.TransferredQty} יח׳` : ""}`);
  }
  // העברה שבוטלה בישנה נמחקת שם, ונשאר רק רישום הביטול. בלי זה היא הייתה נספרת כאן כאילו הכמות עברה
  if (extra.hasTransfers) {
    const kept = (extra.transfers.get(po.POID) ?? []).map((t) => `lgt-${t.UID}`);
    await ctx.sql`delete from movements where work_order_id = ${woId} and kind = 'legacy' and id like 'lgt-%' and id not in (select jsonb_array_elements_text(${JSON.stringify(kept)}::jsonb))`;
  }
  for (const u of extra.undos.get(po.POID) ?? []) {
    const what = UNDO_CODE[(u.TransactionCode ?? "").trim()] ?? u.TransactionCode ?? "פעולה";
    const where = [u.FromStepID, u.ToStepID].filter(Boolean).map((x) => stationName(x!)).join(" → ");
    await move(`lgu-${u.UID}`, u.UndoCreated, u.UndoUserID, `בוטל בישנה: ${what}${where ? ` · ${where}` : ""}${u.FromQty ? ` · ${u.FromQty} יח׳` : ""}`);
  }
  let n = 0;
  for (const t of extra.stepTags.get(po.POID) ?? []) {
    const label = STEP_TAG[t.TagDefId];
    const value = (t.Value ?? "").trim();
    if (!label || !value || value === ".") continue;
    n += 1;
    await move(`lgq-${woId}-${n}`, po.EndTime || po.StartTime || po.Created, po.UserID, `${t.StepID ? `${stationName(t.StepID)}: ` : ""}${label}: ${value}`);
  }
}

function emptyReport(runId: string, mode: string): SyncReport {
  return {
    runId,
    mode,
    startedAt: new Date().toISOString(),
    finishedAt: "",
    batches: 0,
    users: { received: 0, members: 0, past: 0, waiting: 0 },
    customers: { received: 0, new: 0 },
    items: { received: 0, new: 0 },
    workOrders: { received: 0, new: 0, updated: 0, detached: 0, stopped: 0, skipped: 0, byStatus: {} },
    pendingMapping: MAPPING_PENDING,
  };
}

/**
 * מסכי התחנות בישנה: לכל פקע בתחנה — הכמות שהמסך מציג (SP_MOBILE_GET_PRODUCTION_ORDERS_ON_STEP: RequestedQty כפול היח׳ במבלט
 * אחרי תחנת MULT_QTY). נשמרת בשורת התחנה (legacy_screens), ומסך ההשוואה מראה כל פער מול הכמות בחדשה. מחזיר כמה שורות עודכנו
 */
async function saveStationQty(sql: Sql, plantId: string, rows: LegacyStationQty[]): Promise<number> {
  const list = rows
    .map((r) => ({ poid: String(r.POID ?? "").trim(), screen: `station:${stationName(String(r.StepID ?? "").trim())}`, qty: Math.round(Number(r.Qty)) }))
    .filter((r) => r.poid && r.screen !== "station:" && Number.isFinite(r.qty));
  if (!list.length) return 0;
  const done = await sql<{ poid: string }>`
    update legacy_screens s set qty = x.qty, updated_at = now()
    from jsonb_to_recordset(${JSON.stringify(list)}::jsonb) as x(poid text, screen text, qty numeric)
    where s.plant_id = ${plantId} and s.screen = x.screen and s.poid = x.poid
    returning s.poid
  `;
  return done.length;
}

/** a sync batch may run its statements up to 120 s on the server (set_config below); the client waits a little longer (audit PR-5) */
const LEGACY_TX_TIMEOUT_MS = 150_000;

/**
 * המערכת החדשה עצמאית (mapping.ts): שום דבר מהישנה לא דורס כאן. מאצווה של הסוכן נכנסת רק פקע שמנהל ביקש (legacy_refresh),
 * כשיש פער או באג לבדוק. קבצי הזמנה (בעלים 3.11.2026: "הזמנות נפתחות רק ב GOLD FLOW"), עובדים, פריטים, מבלטים, פקעות אחרות וסגירת פקעות — לא.
 */
async function applyStandalone(plantId: string, batch: LegacyBatch): Promise<SyncReport> {
  return withTransaction(async (sql) => {
    await sql`select set_config('nativ.legacy_sync', 'on', true)`;
    await sql`select set_config('lock_timeout', '30s', true), set_config('statement_timeout', '120s', true), set_config('idle_in_transaction_session_timeout', '90s', true)`;
    const stored = (await sql<{ last_report: string; current_run: string }>`select last_report, current_run from legacy_sync where plant_id = ${plantId} for update`)[0];
    if (batch.first) await sql`update legacy_sync set current_run = ${batch.runId} where plant_id = ${plantId}`;
    else if (stored?.current_run && stored.current_run !== batch.runId) throw new SupersededRun();
    let prev: SyncReport | null = null;
    try {
      prev = JSON.parse(stored?.last_report || "{}") as SyncReport;
    } catch {
      prev = null;
    }
    const report: SyncReport = prev && !batch.first && prev.runId === batch.runId ? prev : emptyReport(batch.runId, LEGACY_STANDALONE);
    if (batch.first && prev) {
      report.fullScreens = prev.fullScreens;
      report.cutoff = prev.cutoff;
    }
    const ctx: Ctx = { plantId, mode: "live", sql };
    const asked = new Set((await sql<{ poid: string }>`select poid from legacy_refresh where plant_id = ${plantId}`).map((r) => r.poid));
    const pos = (batch.pos ?? []).filter((p) => asked.has(String(p.POID ?? "").trim()));
    if (pos.length) {
      await syncPOs(ctx, pos, report, details(batch));
      const ids = pos.map((p) => String(p.POID).trim());
      await pairLegacySides(ctx, [...ids, ...ids.map((id) => `${id}D`)]);
    }
    report.batches += 1;
    if (batch.last) report.finishedAt = new Date().toISOString();
    await sql`
      update legacy_sync set last_report = ${JSON.stringify(report)}, last_batch_at = now(), last_seen = now(), last_error = ''
      where plant_id = ${plantId}
    `;
    return report;
  }, { timeoutMs: LEGACY_TX_TIMEOUT_MS });
}

/** אצווה אחת: הכל בטרנזקציה אחת, מסומנת כסנכרון (כדי שהשינויים לא ינתקו את הפקעות מהסנכרון) */
export async function applyBatch(plantId: string, mode: string, batch: LegacyBatch): Promise<SyncReport> {
  if (mode === LEGACY_STANDALONE) return applyStandalone(plantId, batch);
  const started = Date.now();
  // אצווה שנקטעה (הבקשה נהרגה אחרי 5 דקות) יכולה להשאיר טרנזקציה פתוחה שמחזיקה נעילות, וכל ריצה מלאה אחריה נתקעת עליהן.
  // לפני כל אצווה: סוגרים טרנזקציות של המסד הזה שעומדות בלי פעולה יותר מ־5 דקות (שום פעולה תקינה לא עומדת כך)
  try {
    const plain = await getSql();
    await plain`
      select pg_terminate_backend(pid) from pg_stat_activity
      where datname = current_database() and pid <> pg_backend_pid()
        and state like 'idle in transaction%' and now() - state_change > interval '5 minutes'
    `;
  } catch {
    // מסד מקומי (PGlite) או בלי הרשאה — ממשיכים
  }
  const done = await withTransaction(async (sql) => {
    await sql`select set_config('nativ.legacy_sync', 'on', true)`;
    // נעילה שלא משתחררת — שגיאה ברורה אחרי 30 שניות, לא בקשה תקועה; ואם הבקשה נקטעת באמצע — המסד סוגר את הטרנזקציה בעצמו
    await sql`select set_config('lock_timeout', '30s', true), set_config('statement_timeout', '120s', true), set_config('idle_in_transaction_session_timeout', '90s', true)`;
    const stored = (await sql<{ last_report: string; current_run: string }>`select last_report, current_run from legacy_sync where plant_id = ${plantId} for update`)[0];
    // רק ריצה אחת בכל רגע: ריצה חדשה (first) הופכת לפעילה, ואצוות מריצה ישנה נדחות כדי שלא יערבבו את הדוח
    if (batch.first) await sql`update legacy_sync set current_run = ${batch.runId} where plant_id = ${plantId}`;
    else if (stored?.current_run && stored.current_run !== batch.runId) throw new SupersededRun();
    let prev: SyncReport | null = null;
    try {
      prev = JSON.parse(stored?.last_report || "{}") as SyncReport;
    } catch {
      prev = null;
    }
    const report: SyncReport = prev && !batch.first && prev.runId === batch.runId ? prev : emptyReport(batch.runId, mode);
    if (batch.first && prev?.fullScreens) report.fullScreens = prev.fullScreens;
    if (batch.first) {
      await sql`update legacy_issues set waiting = 0 where plant_id = ${plantId} and status = 'open'`;
      await sql`delete from legacy_dry_seen where plant_id = ${plantId}`;
    }
    const ctx: Ctx = { plantId, mode, sql };
    await syncUsers(ctx, batch.users ?? [], report);
    await syncCatalog(ctx, batch.catalog ?? [], report);
    const customers = new Set((batch.pos ?? []).map((p) => (p.CustomerName ?? "").trim()).filter(Boolean));
    report.customers.received += customers.size;
    for (const name of customers) {
      const exists = (await sql<{ id: string }>`select id from customers where plant_id = ${plantId} and name = ${name}`)[0];
      if (!exists) report.customers.new += 1;
    }
    if (batch.cutoff) report.cutoff = batch.cutoff;
    await syncPOs(ctx, batch.pos ?? [], report, details(batch));
    if (mode === "live") await pairLegacySides(ctx);
    // הכמות שמסך התחנה בישנה מציג (כולל ההכפלה אחרי השטאנץ) — להשוואה מסך מול מסך עם הכמות בחדשה
    if (batch.stationQty && mode === "live") report.stationQty = await saveStationQty(sql, plantId, batch.stationQty);
    // מסך הפתיחה אחרי הפקעות: הזמנה שנפתחה לה פקע בישנה כבר הוחלפה בפקע המיובאת
    if (batch.pending) await syncPending(ctx, batch.pending, report);
    // מחסן מבלטים: סיכום ההיסטוריה של כל DOT מהישנה (בריצה המלאה)
    if (batch.dies && mode === "live") report.dies = await syncLegacyDies(sql, plantId, batch.dies);
    if (batch.dieUses && mode === "live") report.dieUses = (report.dieUses ?? 0) + (await syncLegacyDieUses(sql, plantId, batch.dieUses, Boolean(batch.dieUsesReset)));
    if (batch.pantoneUses && mode === "live") {
      const got = await syncLegacyPantoneUses(sql, plantId, batch.pantoneUses, Boolean(batch.pantoneUsesReset));
      report.pantoneUses = (report.pantoneUses ?? 0) + got.rows;
    }
    report.batches += 1;
    if (batch.last) {
      report.finishedAt = new Date().toISOString();
      if (batch.full && report.screens) report.fullScreens = { at: report.finishedAt, screens: report.screens };
      if (batch.full) {
        // ריצה מלאה שולחת כל פקע שמוצגת היום באחד המסכים בישנה. פקע מהישנה שפתוחה כאן ולא נשלחה — לא מוצגת שם באף מסך:
        // למשל פקע שנכנסה בייבוא הראשון לפי כלל ישן ("פתוחה" בלי עבודה אמיתית בתחנה). נסגרת, ובהיסטוריה נרשם למה
        const stale = await sql<{ id: string; legacy_no: string; created_by: string }>`
          select w.id, w.legacy_no, w.created_by from work_orders w
          where w.plant_id = ${plantId} and w.legacy_sync and coalesce(w.legacy_no, '') <> ''
            and w.status in ('released', 'draft')
            and not exists (select 1 from legacy_dry_seen d where d.plant_id = w.plant_id and d.kind = 'sent' and d.value = w.legacy_no)
        `;
        report.workOrders.closedNotShown = stale.length;
        if (mode === "live") {
          await sql`
            delete from legacy_screens s where s.plant_id = ${plantId} and s.screen = 'release'
              and not exists (select 1 from legacy_dry_seen d where d.plant_id = s.plant_id and d.kind = 'sent' and d.value = s.poid)
          `;
        }
        if (mode === "live") {
          for (const wo of stale) {
            await sql`update work_orders set status = 'done', legacy_shipped = true, legacy_synced_at = now() where id = ${wo.id}`;
            await sql`update route_steps set status = 'done' where work_order_id = ${wo.id} and status in ('active', 'pending')`;
            await sql`
              insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot, created_at)
              values (${`lgz-${wo.id}`}, ${plantId}, ${wo.id}, 'legacy', ${`נסגרה: פקע ${wo.legacy_no} לא מוצגת באף מסך במערכת הישנה (לא בתחנה, לא בשחרור)`}, ${wo.created_by}, '{}', now())
              on conflict (id) do update set summary = excluded.summary
            `;
          }
        }
      }
      // קשר שבריצה המלאה הזו כבר לא עצר אף רשומה (למשל מק״ט שנמצא אחרי התיקון לאותיות גדולות/קטנות) — יורד מהרשימה
      await sql`update legacy_issues set status = 'cleared', resolved_at = now() where plant_id = ${plantId} and status = 'open' and waiting = 0`;
    }
    await sql`
      update legacy_sync set last_report = ${JSON.stringify(report)}, last_batch_at = now(), last_seen = now(), last_error = ''
      where plant_id = ${plantId}
    `;
    return report;
  }, { timeoutMs: LEGACY_TX_TIMEOUT_MS });
  // פקעות והזמנות שהגיעו מהמערכת הישנה: התור של המייל נבדק שוב מולן (T1). אחרי ה־commit, לא בתוכו: הבדיקה קוראת בחיבור משלה —
  // בתוך הטרנזקציה היא לא ראתה את מה שהאצווה כתבה, החזיקה את נעילת הסנכרון, ובמסד עם חיבור אחד (PGlite) חיכתה לטרנזקציה עד שנסגרה ב־90 שניות
  if (mode === "live" && ((batch.pos ?? []).length || batch.pending)) {
    const { reconcileAfterSave } = await import("@/lib/mes/mail/reconcile.server");
    await reconcileAfterSave(plantId);
  }
  // זמן לכל אצווה ביומן השרת: אם אצווה מתארכת, רואים איזו
  console.log(`legacy batch ${mode} ${batch.first ? "first " : ""}${batch.last ? "last " : ""}pos=${batch.pos?.length ?? 0} catalog=${batch.catalog?.length ?? 0} ms=${Date.now() - started}`);
  return done;
}

export async function handleLegacySync(request: Request, action: string): Promise<Response> {
  const sync = await syncFrom(request);
  if (!sync) return json({ error: "unauthorized" }, 401);
  const sql = await getSql();
  if (request.method !== "POST") return json({ error: "method" }, 405);
  let input: Record<string, unknown> = {};
  try {
    input = (await request.json()) as Record<string, unknown>;
  } catch {
    input = {};
  }
  if (action === "hello") {
    await sql`
      update legacy_sync set last_seen = now(), computer = ${String(input.computer ?? "").slice(0, 80)},
        bell_poll_fails = ${Number.isSafeInteger(input.bellFails) && Number(input.bellFails) > 0 ? Math.min(Number(input.bellFails), 1_000_000) : 0}
      where plant_id = ${sync.plant_id}
    `;
    // הפנייה של הסוכן היא הדופק של תיבת ההזמנות ב־Gmail: משיכה כשעברה שעה מהקודמת (בחבילת Vercel הנוכחית אין cron שעתי). עצמאית: next מכוון אליה את הפנייה הבאה
    const { pullGmailIfDue } = await import("@/lib/mes/mail/gmail.server");
    await pullGmailIfDue(sync.plant_id);
    // עצמאית: בקשה שלא נענתה תוך יום — המספר לא בישנה. לא נשארת דרוכה, שפקע תיכנס בעוד שבועות בלי שמישהו ביקש עכשיו
    if (sync.mode === LEGACY_STANDALONE) await sql`delete from legacy_refresh where plant_id = ${sync.plant_id} and requested_at < now() - interval '1 day'`;
    // צלצול על בקשה שהשאילתה הבאה לא רואה בא אחרי הרגע הזה. קצת אחורה, בשביל השעון של ntfy: לכל היותר ריצה אחת מיותרת
    const bellSince = Math.floor(Date.now() / 1000) - 5;
    // פקעות שהמנהל ביקש מהישנה עכשיו (מסך ההשוואה): הסוכן שולח אותן בריצה הבאה, גם אם לא השתנו שם
    const refresh = (await sql<{ poid: string }>`select poid from legacy_refresh where plant_id = ${sync.plant_id} order by requested_at limit 200`).map((r) => r.poid);
    // ייבוא מחדש מתאריך (אחרי "מחיקה וייבוא מחדש"): הסוכן מאפס את עצמו פעם אחת לכל בקשה
    const asked = (await sql<{ reset_id: string; reset_cutoff: string }>`select reset_id, reset_cutoff from legacy_sync where plant_id = ${sync.plant_id}`)[0];
    const reset = asked?.reset_id && sync.mode !== LEGACY_STANDALONE ? { id: asked.reset_id, cutoff: asked.reset_cutoff } : null;
    const reply = { mode: sync.mode, refresh, reset };
    if (sync.mode !== LEGACY_STANDALONE) return json(reply);
    // עצמאית: מתי לחזור ומה הנושא (legacy/bell.server.ts). נכשל: בלי next, והסוכן פונה בדקה הבאה כמו תמיד
    const { bellReply } = await import("@/lib/mes/legacy/bell.server");
    const bell = await bellReply(sync.plant_id, sync.token_hash, bellSince).catch(() => null);
    return json({ ...reply, ...bell });
  }
  if (action === "batch") {
    if (sync.mode === "off") return json({ mode: "off", skipped: true });
    const batch = input as unknown as LegacyBatch;
    if (typeof batch.runId !== "string" || !batch.runId) return json({ error: "runId" }, 400);
    try {
      const report = await applyBatch(sync.plant_id, sync.mode, batch);
      // מה שהגיע — כבר לא מחכה לבקשה
      const arrived = (batch.pos ?? []).map((p) => String(p.POID ?? "").trim()).filter(Boolean);
      if (arrived.length && (sync.mode === "live" || sync.mode === LEGACY_STANDALONE)) await sql`delete from legacy_refresh where plant_id = ${sync.plant_id} and poid = any(${arrived})`;
      return json({ mode: sync.mode, report });
    } catch (error) {
      if (error instanceof SupersededRun) return json({ error: "superseded: a newer run started" }, 409);
      const message = error instanceof Error ? error.message : "error";
      console.error("legacy-sync batch failed", message, error instanceof Error ? error.stack : "");
      await sql`update legacy_sync set last_error = ${message.slice(0, 400)}, last_seen = now() where plant_id = ${sync.plant_id}`;
      return json({ error: message }, 500);
    }
  }
  if (action === "verify") {
    // בדיקת התאמה (verify.ps1): קורא בלבד, מחזיר דוח
    const { verifyLegacy } = await import("@/modules/legacy/server/verify.server");
    return json({ lines: await verifyLegacy(sync.plant_id, input as Parameters<typeof verifyLegacy>[1]) });
  }
  return json({ error: "not found" }, 404);
}
