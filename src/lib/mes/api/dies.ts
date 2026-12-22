/**
 * מחסן מבלטים (DOT): רשומה אחת לכל מבלט, מקושרת לכל הפקעות שנחתכו בו.
 *
 * • collectDies: אוסף מהפקעות (DOT במאפייני השטאנץ) ומהסיכום שהסוכן שולח מהמערכת הישנה. אותו מספר = מבלט אחד,
 *   השימוש האחרון = התאריך המאוחר. מבלט חדש שנמצא בפקעות נפתח "במלאי".
 * • listDies / dieDetail: רשימה עם חיפוש ומצב, ופירוט (פקעות שנחתכו בו, היסטוריה).
 * • scrapList / scrapDies / restoreDie: רשימת זריקה לפי חודשים בלי שימוש; זריקה מוציאה מהמלאי ושומרת היסטוריה;
 *   מבלט שנזרק חוזר רק בהחזרה מפורשת.
 * • waitingForDie / orderDie / linkDie: פקעות שהודפסו ואין להן מבלט במלאי ולא הזמנה — "ממתין למבלט".
 * • dieGate: שער השטאנץ — אין התחלה, משטח או סיום שטאנץ בלי מבלט במלאי/במכונה.
 * • recordDieCut: מונה הגיליונות שנחתכו (לסף בדיקה / חידוש סכינים).
 *
 * לא עושה: לא מתזמן ולא מחליט על ניתוב.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { MesError, num, obj, parseCenterTraits, requireMember, settle, str, type Member } from "./core";
import { canReadDies } from "@/lib/mes/rules/die-access";
import { hasRole } from "@/lib/mes/rules/roles";
import type { Result } from "./core";
import { motherNo } from "@/lib/mes/rules/pallet-merge";
import { jobDot, parseQuestion, requireDieWrite, type LocationQuestion } from "./die-common";
import { syncDieTraits } from "./die-locations";
import { parseKnifeQuestion, setDotKnife, setDotPack, syncDieKnives, syncDiePacks, type KnifeQuestion } from "./dot-defaults";
import { dieMatches } from "@/lib/mes/rules/die-search";
import { centersOfKind, kindOfStage } from "@/lib/mes/plant-stages";
import { israelYmd } from "@/lib/mes/rules/dates";
import {
  DEFAULT_SCRAP_MONTHS,
  DIE_STATUS,
  dieUsable,
  dotKey,
  isDieStatus,
  laterDate,
  needsKnives,
  scrapListed,
  SCRAP_PERIODS,
  type DieStatus,
} from "@/lib/mes/rules/dies";
import { dotText } from "@/lib/mes/rules/dies";

export { jobDot, jobDotKeys, parseQuestion, requireDieWrite, type LocationQuestion } from "./die-common";

/** תחנות השטאנץ של המפעל (לפי סוג התחנה, kind = die, migration 0353 — לא לפי המזהה המובנה "die"): כל תחנה מסוג die, גם אם נוספה בשם חדש */
export async function dieCenters(sql: Sql, plantId: string): Promise<string[]> {
  return centersOfKind(plantId, "die", sql);
}

export async function isDieCenter(sql: Sql, plantId: string, centerId: string): Promise<boolean> {
  return (await kindOfStage(plantId, centerId, sql)) === "die";
}

/** קריאת המחסן: ייצור / קדם דפוס / בעלים, או מי שיש לו dies.read. אותה הודעה כמו requireRole */
export function requireDieRead(member: Member): void {
  if (!canReadDies(member)) throw new MesError("הפעולה הזו לא בתפקיד שלך");
}
export type DieRow = {
  id: string;
  dot: string;
  status: DieStatus;
  statusLabel: string;
  location: string;
  strip: string;
  arrivedOn: string;
  lastUsed: string;
  jobs: number;
  lastCustomer: string;
  /** העבודה האחרונה שנחתכה במבלט: מק״ט ותיאור (מהמערכת החדשה או מרשימת הישנה) */
  lastItem: string;
  lastJob: string;
  sheets: number;
  /** גיליונות מאז חידוש הסכינים */
  sheetsSinceKnives: number;
  needsKnives: boolean;
  /** אין סיכום מהמערכת הישנה ואף פקע מהישנה לא נחתכה בו */
  noHistory: boolean;
  orderedFor: string;
  note: string;
  /** מיועד לזריקה: מתי סומן ("" = לא), ולמה */
  planned: string;
  plannedNote: string;
  /** מיקום מערכת הפירוק (כשהיא לא ליד המבלט) */
  stripLocation: string;
  /** תאריך הבדיקה הפיזית האחרונה של המיקום */
  locationChecked: string;
  /** המבלט רשום ביותר ממקום אחד — שאלה פתוחה עד שעונים */
  question: LocationQuestion | null;
  /** פקעות פתוחות שבהוראות השטאנץ שלהן מיקום מבלט שונה מהמחסן */
  placeConflicts: { woNo: string; place: string }[];
  /** מידה סכין — אחת לכל DOT; ערכים שונים בהיסטוריה — שאלה פתוחה עד שעונים */
  knife: string;
  knifeQuestion: KnifeQuestion | null;
  /** אריזת ה־DOT: סוג קרטון ויח׳ בקרטון */
  packCarton: string;
  packPerCarton: string;
};

/** place — "מיקום המבלט" בהוראות השטאנץ של הפקע; open — פקע פתוחה שעוד לא עברה שטאנץ */
type JobUse = { woId: string; woNo: string; legacy: boolean; legacyNo: string; customer: string; itemCode: string; description: string; at: string; key: string; dot: string; cut: boolean; place: string; open: boolean };

/** השוואת מיקומים: בלי הבדלי רווחים, אותיות ונקודת הפרדה */
export function samePlace(a: string, b: string): boolean {
  const n = (s: string) => s.toLowerCase().replace(/[·,]/g, " ").replace(/\s+/g, " ").trim();
  return n(a) === n(b);
}

/** כל הפקעות עם שלב שטאנץ ו־DOT: מתי נחתכו (אם נחתכו) ואצל איזה לקוח */
async function jobUses(sql: Sql, plantId: string): Promise<JobUse[]> {
  const dieIds = await dieCenters(sql, plantId);
  const rows = await sql<{ id: string; wo_no: string; status: string; legacy_no: string | null; customer: string; item_code: string; description: string; center_traits: string | null; spec: string | null; cut_at: string | null; die_done: boolean }>`
    -- שאילתה אחת עם צירופים (לא תת־שאילתה לכל פקע — זה היה רוב הזמן של מחסן המבלטים)
    with die_steps as (
      select s.work_order_id, bool_or(s.status = 'done') as die_done
      from route_steps s join work_orders wp on wp.id = s.work_order_id
      where wp.plant_id = ${plantId} and s.center_id = any(${dieIds})
      group by s.work_order_id
    ), cuts as (
      select r.work_order_id, max(coalesce(r.finished_at, r.started_at)) as cut_at
      from runs r join route_steps s on s.id = r.step_id
      where r.plant_id = ${plantId} and s.center_id = any(${dieIds})
      group by r.work_order_id
    )
    select w.id, w.wo_no, w.status, w.legacy_no, o.customer, o.item_code, o.description, o.center_traits, o.spec,
           c.cut_at::text as cut_at, d.die_done
    from work_orders w join orders o on o.id = w.order_id
    join die_steps d on d.work_order_id = w.id
    left join cuts c on c.work_order_id = w.id
    where w.plant_id = ${plantId} and w.status <> 'cancelled'
  `;
  const out: JobUse[] = [];
  for (const r of rows) {
    const dot = jobDot(r.center_traits, r.spec);
    const key = dotKey(dot);
    if (!key) continue;
    out.push({
      woId: r.id,
      woNo: r.wo_no,
      legacy: Boolean(r.legacy_no),
      legacyNo: r.legacy_no ?? "",
      customer: r.customer,
      itemCode: r.item_code ?? "",
      description: r.description ?? "",
      at: (r.cut_at ?? "").slice(0, 10),
      key,
      dot,
      cut: Boolean(r.die_done) || Boolean(r.cut_at),
      place: String(parseCenterTraits(r.center_traits).die?.diePlace ?? "").trim(),
      open: ["draft", "released", "held"].includes(r.status) && !r.die_done,
    });
  }
  return out;
}

type DieRecord = {
  id: string;
  dot: string;
  dot_key: string;
  status: string;
  location: string;
  strip: string;
  arrived_on: string | null;
  legacy_jobs: number;
  legacy_last_used: string | null;
  legacy_customer: string;
  legacy_sheets: number;
  legacy_history: boolean;
  knives_base: number;
  ordered_for: string | null;
  note: string;
  strip_location: string;
  location_checked: string | null;
  location_question: string | null;
  knife: string;
  knife_question: string | null;
  pack_carton: string;
  pack_per_carton: string;
  pack_question: string | null;
  scrap_planned_at: string | null;
  scrap_planned_note: string;
};

async function dieRecords(sql: Sql, plantId: string): Promise<DieRecord[]> {
  return sql<DieRecord>`
    select id, dot, dot_key, status, location, strip, arrived_on::text as arrived_on, legacy_jobs, legacy_last_used::text as legacy_last_used,
           legacy_customer, legacy_sheets, legacy_history, knives_base, ordered_for, note,
           strip_location, location_checked::text as location_checked, location_question,
           knife, knife_question, pack_carton, pack_per_carton, pack_question,
           scrap_planned_at::text as scrap_planned_at, scrap_planned_note
    from dies where plant_id = ${plantId}
  `;
}

/** גיליונות שנחתכו במערכת החדשה, לכל מבלט (בלי תנועות שבוטלו) */
async function newSheets(sql: Sql, plantId: string): Promise<Map<string, number>> {
  const rows = await sql<{ dot_key: string; sheets: number }>`
    select c.dot_key, coalesce(sum(c.sheets), 0)::bigint as sheets
    from die_cuts c left join movements m on m.id = c.movement_id
    where c.plant_id = ${plantId} and (c.movement_id is null or (m.id is not null and m.undone_at is null))
    group by c.dot_key
  `;
  return new Map(rows.map((r) => [r.dot_key, Number(r.sheets)]));
}

async function sheetLimit(sql: Sql, plantId: string): Promise<number> {
  const row = (await sql<{ die_sheet_limit: number }>`select die_sheet_limit from plants where id = ${plantId}`)[0];
  return Number(row?.die_sheet_limit ?? 500000);
}

export async function logDie(sql: Sql, plantId: string, dieId: string, kind: string, note: string, actorId: string | null) {
  await sql`insert into die_events (id, plant_id, die_id, kind, note, actor_id) values (${crypto.randomUUID()}, ${plantId}, ${dieId}, ${kind}, ${note.slice(0, 500)}, ${actorId})`;
}

/**
 * מאחד את שני המקורות לרשומות: כל DOT שמופיע בפקעות ואין לו רשומה — נפתח במלאי.
 * מחזיר את השורות המחושבות (שימוש אחרון = המאוחר מהישנה ומהחדשה).
 */
/** מתי סונכרנו לאחרונה מידה סכין ואריזה מההיסטוריה (לכל מפעל, בזיכרון השרת) */
const lastDieSync = new Map<string, number>();
const DIE_SYNC_MS = 10 * 60 * 1000;

export async function collectDies(sql: Sql, plantId: string, actorId: string | null): Promise<{ rows: DieRow[]; uses: JobUse[]; limit: number }> {
  const uses = await jobUses(sql, plantId);
  let records = await dieRecords(sql, plantId);
  const known = new Set(records.map((r) => r.dot_key));
  const fresh = new Map<string, string>();
  for (const u of uses) if (!known.has(u.key) && !fresh.has(u.key)) fresh.set(u.key, u.dot);
  for (const [key, dot] of fresh) {
    const id = crypto.randomUUID();
    const added = await sql<{ id: string }>`
      insert into dies (id, plant_id, dot, dot_key) values (${id}, ${plantId}, ${dot}, ${key})
      on conflict (plant_id, dot_key) do nothing returning id
    `;
    if (added[0]) await logDie(sql, plantId, id, "created", "נאסף מהפקעות", actorId);
  }
  // מידה סכין ואריזת DOT מההיסטוריה — עוברות על כל ההזמנות, ולכן לא בכל טעינה: פעם ב־10 דקות למפעל
  // (או כשנוסף מבלט חדש מהפקעות). שינוי ידני במחסן / בתחנה נכתב ישר (setDotKnife / setDotPack)
  if (fresh.size || Date.now() - (lastDieSync.get(plantId) ?? 0) > DIE_SYNC_MS) {
    lastDieSync.set(plantId, Date.now());
    // מידה סכין: ערך אחד — לכל הפקעות; כמה ערכים — שאלה פתוחה
    await syncDieKnives(sql, plantId);
    // אריזה אחת — ברירת המחדל; כמה שונות — פקע חדשה שואלת ממי להעתיק
    await syncDiePacks(sql, plantId);
  }
  // שאילתות שלא תלויות זו בזו — במקביל
  const [recordsNow, sheets, limit] = await Promise.all([dieRecords(sql, plantId), newSheets(sql, plantId), sheetLimit(sql, plantId)]);
  records = recordsNow;
  // רשימת הפקעות מהמערכת הישנה (כשנשלחה): ממנה נספרות הפקעות והשימוש האחרון בישנה
  // שתי השאילתות על רשימת הישנה — במקביל
  const [oldRows, oldLastRows] = await Promise.all([
    sql<{ dot_key: string; n: number; last: string | null; first: string | null }>`
      select dot_key, count(*)::int as n, max(used_on)::text as last, min(used_on)::text as first from die_legacy_uses where plant_id = ${plantId} group by dot_key
    `,
    // העבודה האחרונה ברשימת הישנה (מק״ט), והתיאור שלה מהפריטים / מההזמנות
    sql<{ dot_key: string; item_code: string; used_on: string | null }>`
      select distinct on (dot_key) dot_key, item_code, used_on::text as used_on from die_legacy_uses
      where plant_id = ${plantId} and item_code <> '' order by dot_key, used_on desc nulls last, poid desc
    `,
  ]);
  const oldLists = new Map(oldRows.map((r) => [r.dot_key, { n: Number(r.n), last: r.last ?? "", first: r.first ?? "" }]));
  const oldLast = new Map(oldLastRows.map((r) => [r.dot_key, { item: r.item_code, at: (r.used_on ?? "").slice(0, 10) }]));
  const described = new Map<string, string>();
  if (oldLast.size) {
    // רק המק״טים שצריך (לא כל הפריטים וכל ההזמנות)
    const codes = [...new Set([...oldLast.values()].map((o) => o.item))];
    const names = await sql<{ item_code: string; description: string }>`
      select item_code, description from items where plant_id = ${plantId} and description <> '' and item_code = any(${codes})
      union all
      select item_code, max(description) from orders where plant_id = ${plantId} and description <> '' and item_code = any(${codes}) group by item_code
    `;
    for (const n of names) if (!described.has(n.item_code)) described.set(n.item_code, n.description);
  }
  const byKey = new Map<string, JobUse[]>();
  for (const u of uses) {
    if (!u.cut) continue;
    const list = byKey.get(u.key) ?? [];
    list.push(u);
    byKey.set(u.key, list);
  }
  const usesByKey = new Map<string, JobUse[]>();
  for (const u of uses) usesByKey.set(u.key, [...(usesByKey.get(u.key) ?? []), u]);
  const rows = records.map((r): DieRow => {
    const cut = byKey.get(r.dot_key) ?? [];
    // פקעות: לפי פק״ע אם (תתי־פק״ע של משטחים הם אותה עבודה). כשיש סיכום מהישנה — הוא סופר את מה שמהישנה
    const old = oldLists.get(r.dot_key);
    const hasOld = Boolean(old) || r.legacy_history;
    const own = hasOld ? cut.filter((u) => !u.legacy) : cut;
    const jobs = (old ? old.n : r.legacy_history ? Number(r.legacy_jobs) : 0) + new Set(own.map((u) => motherNo(u.woNo))).size;
    const latest = [...cut].sort((a, b) => (a.at < b.at ? 1 : -1))[0];
    const newLast = latest?.at ?? "";
    const legacyLast = laterDate(r.legacy_history ? (r.legacy_last_used ?? "").slice(0, 10) : "", old?.last ?? "");
    const lastUsed = laterDate(legacyLast, newLast);
    const lastCustomer = legacyLast && legacyLast >= newLast ? r.legacy_customer || latest?.customer || "" : latest?.customer || r.legacy_customer || "";
    const oldItem = oldLast.get(r.dot_key);
    const fromOld = Boolean(oldItem) && (!latest || (oldItem?.at ?? "") > newLast);
    const lastItem = fromOld ? (oldItem?.item ?? "") : (latest?.itemCode ?? oldItem?.item ?? "");
    const lastJob = fromOld ? described.get(lastItem) ?? "" : latest?.description || described.get(lastItem) || "";
    const total = (r.legacy_history ? Number(r.legacy_sheets) : 0) + (sheets.get(r.dot_key) ?? 0);
    const status = (isDieStatus(r.status) ? r.status : "stock") as DieStatus;
    // קונפליקט: פקע פתוחה שבהוראות שלה מיקום אחר מהמחסן
    const placeConflicts = (usesByKey.get(r.dot_key) ?? [])
      .filter((u) => u.open && u.place && r.location && !samePlace(u.place, r.location))
      .map((u) => ({ woNo: u.woNo, place: u.place }));
    return {
      placeConflicts,
      id: r.id,
      dot: r.dot,
      status,
      statusLabel: DIE_STATUS[status],
      location: r.location,
      strip: r.strip,
      arrivedOn: r.arrived_on ?? "",
      lastUsed,
      jobs,
      lastCustomer,
      lastItem,
      lastJob,
      sheets: total,
      sheetsSinceKnives: Math.max(0, total - Number(r.knives_base)),
      needsKnives: needsKnives(total, Number(r.knives_base), limit),
      noHistory: !hasOld && !cut.some((u) => u.legacy),
      orderedFor: r.ordered_for ?? "",
      planned: status === "scrapped" ? "" : (r.scrap_planned_at ?? "").slice(0, 10),
      plannedNote: r.scrap_planned_note ?? "",
      stripLocation: r.strip_location ?? "",
      locationChecked: r.location_checked ?? "",
      question: parseQuestion(r.location_question),
      knife: r.knife ?? "",
      knifeQuestion: parseKnifeQuestion(r.knife_question),
      packCarton: r.pack_carton ?? "",
      packPerCarton: r.pack_per_carton ?? "",
      note: r.note,
    };
  });
  return { rows, uses, limit };
}

/** מה שהמסך והבוט (dies:read) רואים: אותה רשימה, בלי מחירים (אין כאלה) */
export async function listDiesCore(sql: Sql, plantId: string, actorId: string | null, q: string, status: string): Promise<{ rows: DieRow[]; limit: number }> {
  const { rows, limit } = await collectDies(sql, plantId, actorId);
  const shown = rows
    .filter((r) => dieMatches(r, q))
    .filter((r) => !status || r.status === status)
    .sort((a, b) => a.dot.localeCompare(b.dot, "he", { numeric: true }));
  return { rows: shown, limit };
}

export const listDies = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { q: str(o.q, 80), status: str(o.status, 20) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ rows: DieRow[]; limit: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireDieRead(member);
      const sql = await getSql();
      return listDiesCore(sql, member.plantId, member.userId, data.q, data.status);
    });
  });

export type DieJob = { woId: string; woNo: string; customer: string; at: string; qty: number; source: "new" | "old" };
export type DieDetail = DieRow & {
  /** כל הפקעות שנחתכו במבלט: מהמערכת החדשה ומרשימת הישנה (פקע מהישנה שיובאה מופיעה פעם אחת) */
  cutJobs: DieJob[];
  newJobs: number;
  oldJobs: number;
  events: { kind: string; note: string; at: string; actor: string }[];
};

export async function dieDetailCore(sql: Sql, plantId: string, actorId: string | null, id: string): Promise<DieDetail> {
  const { rows, uses } = await collectDies(sql, plantId, actorId);
  const row = rows.find((r) => r.id === id);
  if (!row) throw new MesError("המבלט לא נמצא");
  const key = dotKey(row.dot);
  const events = await sql<{ kind: string; note: string; at: string; actor: string | null }>`
    select e.kind, e.note, e.at::text as at, m.display_name as actor
    from die_events e left join members m on m.user_id = e.actor_id and m.plant_id = ${plantId}
    where e.die_id = ${id} and e.plant_id = ${plantId} order by e.at desc limit 100
  `;
  const fresh = uses.filter((u) => u.key === key && u.cut);
  const imported = new Set(fresh.map((u) => u.legacyNo).filter(Boolean));
  const old = await sql<{ poid: string; customer: string; used_on: string | null; qty: number }>`
    select poid, customer, used_on::text as used_on, qty from die_legacy_uses where plant_id = ${plantId} and dot_key = ${key}
  `;
  const cutJobs: DieJob[] = [
    ...fresh.map((u): DieJob => ({ woId: u.woId, woNo: u.legacyNo ? `${u.woNo} (ישנה ${u.legacyNo})` : u.woNo, customer: u.customer, at: u.at, qty: 0, source: "new" })),
    ...old
      .filter((o) => !imported.has(o.poid))
      .map((o): DieJob => ({ woId: "", woNo: o.poid, customer: o.customer, at: (o.used_on ?? "").slice(0, 10), qty: Number(o.qty), source: "old" })),
  ].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return {
    ...row,
    cutJobs,
    newJobs: fresh.length,
    oldJobs: old.length,
    events: events.map((e) => ({ kind: e.kind, note: e.note, at: e.at, actor: e.actor ?? "" })),
  };
}

export const dieDetail = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<DieDetail>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireDieRead(member);
      const sql = await getSql();
      return dieDetailCore(sql, member.plantId, member.userId, id);
    });
  });

export type SaveDieInput = { id: string; status: string; location: string; strip: string; stripLocation: string; arrivedOn: string; note: string; knife: string; packCarton: string; packPerCarton: string };

/** שמירת מבלט קיים — הליבה (המסך וייבוא ההתקנה), בתוך העסקה של הקורא */
export async function saveDieCore(sql: Sql, member: Member, data: SaveDieInput): Promise<boolean> {
  const cur = (await sql<{ status: string; dot: string; dot_key: string; location: string; strip_location: string; knife: string; pack_carton: string; pack_per_carton: string }>`
    select status, dot, dot_key, location, strip_location, knife, pack_carton, pack_per_carton from dies where id = ${data.id} and plant_id = ${member.plantId}
  `)[0];
  if (!cur) throw new MesError("המבלט לא נמצא");
  const status = isDieStatus(data.status) ? data.status : (cur.status as DieStatus);
  // מבלט שנזרק חוזר רק בהחזרה מפורשת
  if (cur.status === "scrapped" && status !== "scrapped") throw new MesError("המבלט נזרק. כדי להחזיר אותו — \"החזרה מזריקה\"");
  if (status === "scrapped" && cur.status !== "scrapped") throw new MesError("זריקה נעשית מרשימת הזריקה, עם סימון");
  const arrived = /^\d{4}-\d{2}-\d{2}$/.test(data.arrivedOn) ? data.arrivedOn : null;
  // מבלט שהוזמן והגיע: תאריך הגעה היום, אם לא נרשם
  const arrivedNow = cur.status === "ordered" && status === "stock" && !arrived ? israelYmd() : arrived;
  await sql`
    update dies set status = ${status}, location = ${data.location}, strip = ${data.strip}, strip_location = ${data.stripLocation}, arrived_on = ${arrivedNow},
           note = ${data.note}, ordered_for = case when ${status} = 'ordered' then ordered_for else null end, updated_at = now()
    where id = ${data.id}
  `;
  if (status !== cur.status) await logDie(sql, member.plantId, data.id, "status", `${DIE_STATUS[cur.status as DieStatus] ?? cur.status} → ${DIE_STATUS[status]}`, member.userId);
  else await logDie(sql, member.plantId, data.id, "edit", "עדכון פרטים", member.userId);
  // מיקום שהשתנה ידנית — גם במאפייני השטאנץ של כל הפקעות עם ה־DOT ("מיקום המבלט", "מיקום מערכת הפירוק")
  if (data.location !== cur.location || data.stripLocation !== cur.strip_location) {
    await syncDieTraits(sql, member.plantId, [{ key: cur.dot_key, diePlace: data.location, stripPlace: data.stripLocation, strip: data.strip === "כן" }]);
  }
  // מידה סכין — לכל הפקעות עם ה־DOT
  if (data.knife && data.knife !== cur.knife) {
    const n = await setDotKnife(sql, member.plantId, cur.dot, data.knife);
    await logDie(sql, member.plantId, data.id, "edit", `מידה סכין: ${cur.knife || "—"} → ${data.knife}${n ? ` (עודכנה ב־${n} פקעות)` : ""}`, member.userId);
  }
  // אריזת ה־DOT (ברירת המחדל לפקעות הבאות)
  if (data.packCarton !== cur.pack_carton || data.packPerCarton !== cur.pack_per_carton) {
    await setDotPack(sql, member.plantId, data.id, { carton: data.packCarton, perCarton: data.packPerCarton });
    await logDie(sql, member.plantId, data.id, "edit", `אריזת DOT: ${cur.pack_carton || "—"} · ${cur.pack_per_carton || "—"} יח׳ בקרטון → ${data.packCarton || "—"} · ${data.packPerCarton || "—"} יח׳ בקרטון`, member.userId);
  }
  return true;
}

export const saveDie = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      id: str(o.id, 80),
      status: str(o.status, 20),
      location: str(o.location, 80),
      strip: str(o.strip, 10),
      stripLocation: str(o.stripLocation, 120),
      arrivedOn: str(o.arrivedOn, 10),
      note: str(o.note, 300),
      knife: str(o.knife, 80),
      packCarton: str(o.packCarton, 80),
      packPerCarton: str(o.packPerCarton, 40),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireDieWrite(member);
      return withTransaction((tx) => saveDieCore(tx, member, data));
    });
  });

export type AddDieInput = { dot: string; location: string; strip: string; stripLocation: string; arrivedOn: string; knife: string; note: string };

/** מבלט חדש במחסן — הליבה (המסך וייבוא ההתקנה), בתוך העסקה של הקורא */
export async function addDieCore(sql: Sql, member: Member, data: AddDieInput): Promise<{ id: string; dot: string; arrived: boolean }> {
  const dot = data.dot.replace(/\s+/g, " ").trim();
  const key = dotKey(dot);
  if (!dot || !/\d/.test(key)) throw new MesError("רשמו מספר DOT (למשל 163005)");
  if (!data.location) throw new MesError("רשמו איפה המבלט נשמר במחסן");
  const strip = data.strip === "כן" || data.strip === "לא" ? data.strip : "";
  const arrivedOn = /^\d{4}-\d{2}-\d{2}$/.test(data.arrivedOn) ? data.arrivedOn : israelYmd();
  const existing = (await sql<{ id: string; dot: string; status: string; location: string }>`
    select id, dot, status, location from dies where plant_id = ${member.plantId} and dot_key = ${key}
  `)[0];
  let id = existing?.id ?? "";
  let arrived = false;
  if (existing && existing.status === "scrapped") throw new MesError(`${dotText(existing.dot)} סומן כנזרק. להחזיר אותו — "החזרה מזריקה" בחלון המבלט`);
  if (existing && existing.status !== "ordered") {
    throw new MesError(`${dotText(existing.dot)} כבר במחסן${existing.location ? ` · מיקום ${existing.location}` : ""}. משנים מיקום בחלון המבלט`);
  }
  if (existing) {
    // הוזמן ומחכה — הגיע
    arrived = true;
    await sql`
      update dies set status = 'stock', location = ${data.location}, strip = ${strip}, strip_location = ${data.stripLocation}, arrived_on = ${arrivedOn},
             location_checked = ${israelYmd()}, note = case when ${data.note} = '' then note else ${data.note} end, ordered_for = null, updated_at = now()
      where id = ${id}
    `;
    await logDie(sql, member.plantId, id, "status", `הוזמן → במלאי · נקלט במחסן, מיקום ${data.location}`, member.userId);
    // הגיע — המשימות שנפתחו מהמייל (לאשר / לקלוט) נסגרות
    await closeDieTasks(sql, member.plantId, existing.dot);
  } else {
    id = crypto.randomUUID();
    await sql`
      insert into dies (id, plant_id, dot, dot_key, status, location, strip, strip_location, arrived_on, location_checked, note)
      values (${id}, ${member.plantId}, ${dot}, ${key}, 'stock', ${data.location}, ${strip}, ${data.stripLocation}, ${arrivedOn}, ${israelYmd()}, ${data.note})
    `;
    await logDie(sql, member.plantId, id, "created", `מבלט חדש נקלט במחסן · מיקום ${data.location}`, member.userId);
  }
  await syncDieTraits(sql, member.plantId, [{ key, diePlace: data.location, stripPlace: data.stripLocation, strip: strip === "כן" }]);
  if (data.knife) await setDotKnife(sql, member.plantId, existing?.dot ?? dot, data.knife);
  return { id, dot: existing?.dot ?? dot, arrived };
}

/**
 * מבלט חדש שנכנס למחסן (מנהל ייצור / בעלים): DOT ומיקום חובה. נפתח במלאי, עם תאריך הגעה (ברירת מחדל היום),
 * והמיקום נרשם כ"נבדק היום". מבלט שהוזמן ומחכה — מסומן כהגיע, למיקום שהוזן. DOT שכבר במחסן / נזרק — לא נפתח שוב.
 * המיקום נרשם גם במאפייני השטאנץ של הפקעות עם ה־DOT (כמו עריכה במחסן).
 */
export const addDie = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      dot: str(o.dot, 40),
      location: str(o.location, 80),
      strip: str(o.strip, 10),
      stripLocation: str(o.stripLocation, 120),
      arrivedOn: str(o.arrivedOn, 10),
      knife: str(o.knife, 80),
      note: str(o.note, 300),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string; dot: string; arrived: boolean }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireDieWrite(member);
      return withTransaction((sql) => addDieCore(sql, member, data));
    });
  });

/** רשימת הזריקה: מבלטים בלי שימוש X חודשים (6/12/18/24/36/48/60, ברירת מחדל 18), מהישן לחדש */
export const scrapList = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const m = num(input, DEFAULT_SCRAP_MONTHS);
    return (SCRAP_PERIODS as readonly number[]).includes(m) ? m : DEFAULT_SCRAP_MONTHS;
  })
  .middleware([authMiddleware])
  .handler(async ({ data: months, context }): Promise<Result<{ months: number; rows: DieRow[]; noHistory: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireDieRead(member);
      const sql = await getSql();
      const { rows } = await collectDies(sql, member.plantId, member.userId);
      // מבלט שנזרק לא נגרע מהרשימה — מופיע מסומן "נזרק"
      const list = rows.filter((r) => scrapListed(r, months)).sort((a, b) => (a.lastUsed < b.lastUsed ? -1 : a.lastUsed > b.lastUsed ? 1 : 0));
      return { months, rows: list, noHistory: rows.filter((r) => r.noHistory && r.status !== "scrapped").length };
    });
  });

/** סימון לזריקה: יוצא מהמלאי הזמין, ההיסטוריה נשמרת */
export const scrapDies = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { ids: Array.isArray(o.ids) ? o.ids.slice(0, 5000).map((v) => str(v, 80)).filter(Boolean) : [], note: str(o.note, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<number>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireDieWrite(member);
      if (!data.ids.length) throw new MesError("לא סומנו מבלטים");
      // בבת אחת (גם מאות מבלטים מהמלאי): מבלט במכונה או שכבר נזרק לא משתנה
      return withTransaction(async (tx) => {
        const done = await tx<{ id: string }>`
          update dies set status = 'scrapped', updated_at = now()
          where plant_id = ${member.plantId} and status not in ('scrapped', 'machine')
            and id in (select jsonb_array_elements_text(${JSON.stringify(data.ids)}::jsonb))
          returning id
        `;
        if (done.length) {
          await tx`
            insert into die_events (id, plant_id, die_id, kind, note, actor_id)
            select gen_random_uuid()::text, ${member.plantId}, x.id, 'scrap', ${(data.note || "סומן לזריקה").slice(0, 500)}, ${member.userId}
            from jsonb_to_recordset(${JSON.stringify(done.map((d) => ({ id: d.id })))}::jsonb) as x(id text)
          `;
        }
        return done.length;
      });
    });
  });

/**
 * ייעוד לזריקה (on) או ביטול הייעוד (off): המבלט נשאר במלאי ובמקומו, ומופיע ברשימת הזריקה בכל תקופה
 * עד שזורקים אותו בפועל ("סימון לזריקה"). מבלט שנזרק / במכונה / הוזמן — לא משתנה.
 */
export const planDieScrap = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { ids: Array.isArray(o.ids) ? o.ids.slice(0, 5000).map((v) => str(v, 80)).filter(Boolean) : [], on: o.on !== false, note: str(o.note, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<number>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireDieWrite(member);
      if (!data.ids.length) throw new MesError("לא סומנו מבלטים");
      return withTransaction(async (tx) => {
        const ids = JSON.stringify(data.ids);
        const done = data.on
          ? await tx<{ id: string }>`
              update dies set scrap_planned_at = now(), scrap_planned_note = ${data.note || "מיועד לזריקה"}, updated_at = now()
              where plant_id = ${member.plantId} and status not in ('scrapped', 'machine', 'ordered') and scrap_planned_at is null
                and id in (select jsonb_array_elements_text(${ids}::jsonb))
              returning id
            `
          : await tx<{ id: string }>`
              update dies set scrap_planned_at = null, scrap_planned_note = '', updated_at = now()
              where plant_id = ${member.plantId} and scrap_planned_at is not null
                and id in (select jsonb_array_elements_text(${ids}::jsonb))
              returning id
            `;
        if (done.length) {
          await tx`
            insert into die_events (id, plant_id, die_id, kind, note, actor_id)
            select gen_random_uuid()::text, ${member.plantId}, x.id, ${data.on ? "scrap-plan" : "scrap-unplan"},
                   ${(data.on ? data.note || "מיועד לזריקה" : "בוטל הייעוד לזריקה").slice(0, 500)}, ${member.userId}
            from jsonb_to_recordset(${JSON.stringify(done.map((d) => ({ id: d.id })))}::jsonb) as x(id text)
          `;
        }
        return done.length;
      });
    });
  });

/** החזרה מפורשת של מבלט שנזרק — חוזר למלאי */
export const restoreDie = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), note: str(o.note, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireDieWrite(member);
      const sql = await getSql();
      const done = await sql<{ id: string }>`
        update dies set status = 'stock', updated_at = now() where id = ${data.id} and plant_id = ${member.plantId} and status = 'scrapped' returning id
      `;
      if (!done[0]) throw new MesError("המבלט לא מסומן כזרוק");
      await logDie(sql, member.plantId, data.id, "restore", data.note || "הוחזר מזריקה", member.userId);
      return true;
    });
  });

/** חידוש סכינים / בדיקה: מונה הגיליונות לסף מתחיל מחדש */
export const renewKnives = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireDieWrite(member);
      const sql = await getSql();
      const { rows } = await collectDies(sql, member.plantId, member.userId);
      const row = rows.find((r) => r.id === id);
      if (!row) throw new MesError("המבלט לא נמצא");
      await sql`update dies set knives_at = now(), knives_base = ${row.sheets}, updated_at = now() where id = ${id} and plant_id = ${member.plantId}`;
      await logDie(sql, member.plantId, id, "knives", `חידוש סכינים / בדיקה אחרי ${row.sheetsSinceKnives.toLocaleString("he-IL")} גיליונות`, member.userId);
      return true;
    });
  });

export const setDieSheetLimit = createServerFn({ method: "POST" })
  .validator((input: unknown) => num(input))
  .middleware([authMiddleware])
  .handler(async ({ data: limit, context }): Promise<Result<number>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireDieWrite(member);
      if (limit < 1000) throw new MesError("הסף קטן מדי");
      const sql = await getSql();
      await sql`update plants set die_sheet_limit = ${limit} where id = ${member.plantId}`;
      return limit;
    });
  });

// ───────────── ממתין למבלט

export type DieWait = {
  woId: string;
  woNo: string;
  customer: string;
  itemCode: string;
  description: string;
  dot: string;
  /** waiting = אין מבלט במלאי ולא הזמנה; ordered = הוזמן, ממתין להגעה; repair = ממתין לתיקון; scrapped = נזרק */
  state: "waiting" | "ordered" | "repair" | "scrapped";
  stateLabel: string;
  atDie: boolean;
};

/** מצב המבלט של פקע לשטאנץ: usable = אפשר לחתוך */
export async function dieOfJob(sql: Sql, plantId: string, woId: string): Promise<{ dot: string; key: string; status: string | null; dieId: string | null }> {
  const row = (await sql<{ center_traits: string | null; spec: string | null }>`
    select o.center_traits, o.spec from work_orders w join orders o on o.id = w.order_id where w.id = ${woId} and w.plant_id = ${plantId}
  `)[0];
  const dot = jobDot(row?.center_traits ?? null, row?.spec ?? null);
  const key = dotKey(dot);
  if (!key) return { dot, key, status: null, dieId: null };
  const die = (await sql<{ id: string; status: string }>`select id, status from dies where plant_id = ${plantId} and dot_key = ${key}`)[0];
  // מבלט שעוד לא נאסף לרשומה (DOT חדש שנכתב בפקע) — נחשב במלאי, ונפתחת לו רשומה בכניסה הבאה למחסן
  return { dot, key, status: die?.status ?? "stock", dieId: die?.id ?? null };
}

export type JobDieInfo = { dot: string; status: string; statusLabel: string; isNew: boolean; reason: string };

/**
 * המבלט של פקע לתצוגה בתחנות (קדם־דפוס מציג "מבלט חדש" מודגש). חדש = אין DOT, הוזמן ועוד לא הגיע,
 * או מבלט שעוד לא נחתכה בו אף עבודה (לא בישנה ולא בחדשה).
 */
export async function jobDieInfo(sql: Sql, plantId: string, woId: string): Promise<JobDieInfo | null> {
  const dieIds = await dieCenters(sql, plantId);
  const hasDie = await sql<{ n: number }>`select count(*)::int as n from route_steps
    where work_order_id = ${woId} and work_order_id in (select id from work_orders where plant_id = ${plantId}) and center_id = any(${dieIds})`;
  if (!Number(hasDie[0]?.n)) return null;
  const die = await dieOfJob(sql, plantId, woId);
  if (!die.key) return { dot: "", status: "", statusLabel: "", isNew: true, reason: "אין DOT לפקע — מבלט חדש" };
  const rec = (await sql<{ status: string; legacy_history: boolean }>`select status, legacy_history from dies where plant_id = ${plantId} and dot_key = ${die.key}`)[0];
  const status = rec?.status ?? "stock";
  const statusLabel = DIE_STATUS[status as DieStatus] ?? status;
  if (status === "ordered") return { dot: die.dot, status, statusLabel, isNew: true, reason: `מבלט חדש — ${dotText(die.dot)} הוזמן ועוד לא הגיע` };
  if (rec?.legacy_history) return { dot: die.dot, status, statusLabel, isNew: false, reason: "" };
  const used = await sql<{ n: number }>`
    select ((select count(*) from die_cuts where plant_id = ${plantId} and dot_key = ${die.key})
      + (select count(*) from work_orders w join orders o on o.id = w.order_id
          where w.plant_id = ${plantId} and w.id <> ${woId} and o.center_traits ilike ${`%${die.dot.replace(/[%_\\]/g, "")}%`}
            and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = any(${dieIds}) and s.status = 'done')))::int as n
  `;
  const isNew = !Number(used[0]?.n);
  return { dot: die.dot, status, statusLabel, isNew, reason: isNew ? `מבלט חדש — עוד לא נחתכה עבודה ב־${dotText(die.dot)}` : "" };
}

/**
 * שער השטאנץ: בלי DOT, או מבלט שנזרק — אין התחלה, משטח או סיום שטאנץ. ההודעה מכוונת לרשימת "ממתין למבלט".
 * מבלט שהוזמן / בתיקון נקלט במלאי ברגע שעבודה נכנסת איתו (בעלים 11.11).
 * centerId שאינו שטאנץ — עובר.
 */
export async function dieGate(sql: Sql, plantId: string, woId: string, centerId: string, actorId: string | null = null) {
  const problem = await dieProblem(sql, plantId, woId, centerId);
  if (problem) throw new MesError(problem);
  if (await isDieCenter(sql, plantId, centerId)) await dieArrivesWithWork(sql, plantId, woId, actorId);
}

/** מבלט שמחכים לו (הוזמן / בתיקון) ועבודה נכנסה איתו לשטאנץ — הוא במפעל: נקלט במלאי (בעלים 11.11, פקע 1003320, DOT 183861) */
const ARRIVES_WITH_WORK = ["ordered", "repair"];

async function dieArrivesWithWork(sql: Sql, plantId: string, woId: string, actorId: string | null) {
  const die = await dieOfJob(sql, plantId, woId);
  if (!die.dieId || !ARRIVES_WITH_WORK.includes(die.status ?? "")) return;
  const done = await sql<{ dot: string }>`
    update dies set status = 'stock',
           arrived_on = case when status = 'ordered' then coalesce(arrived_on, ${israelYmd()}::date) else arrived_on end,
           ordered_for = case when status = 'ordered' then null else ordered_for end, updated_at = now()
    where id = ${die.dieId} and plant_id = ${plantId} and status in ('ordered', 'repair') returning dot
  `;
  if (!done[0]) return;
  const no = (await sql<{ wo_no: string }>`select wo_no from work_orders where id = ${woId} and plant_id = ${plantId}`)[0]?.wo_no ?? "";
  const was = DIE_STATUS[die.status as DieStatus] ?? die.status;
  await logDie(sql, plantId, die.dieId, "status", `${was} → במלאי · נקלט מעצמו: עבודה נכנסה בשטאנץ${no ? ` (פקע ${no})` : ""}`, actorId);
  if (die.status === "ordered") await closeDieTasks(sql, plantId, done[0].dot);
}

/** המפעל מנהל מחסן מבלטים: יש בו לפחות רשומת מבלט אחת (כל סטטוס). בלי — שער ה־DOT בשטאנץ לא חל */
export async function usesDieStore(sql: Sql, plantId: string): Promise<boolean> {
  return Boolean((await sql<{ any: boolean }>`select exists (select 1 from dies where plant_id = ${plantId}) as any`)[0]?.any);
}

/** למה אי אפשר לעבוד בשטאנץ. ריק: אפשר. מסך התחנה מציג את זה מראש (בעלים 10.11: "למה אין התראה?") */
export async function dieProblem(sql: Sql, plantId: string, woId: string, centerId: string): Promise<string> {
  if (!(await isDieCenter(sql, plantId, centerId))) return "";
  const die = await dieOfJob(sql, plantId, woId);
  // מפעל שלא מנהל מחסן מבלטים (אין בו אף רשומת מבלט — מפעל חדש בליבה בלבד, הבעלים 9.12.2026: "ששום דבר לא נפגע, או נתקע"): פקע בלי DOT
  // לא נעצרת בשטאנץ. מפעל שיש לו מחסן (אות הזהב) — כמו תמיד. מבלט ראשון שנרשם במחסן מדליק את הכלל מעצמו
  if (!die.key) return (await usesDieStore(sql, plantId)) ? "ממתין למבלט: לפקע אין DOT. מזמינים מבלט חדש או מקשרים DOT קיים במחסן המבלטים" : "";
  if (dieUsable(die.status)) return "";
  // הוזמן / בתיקון: אם העבודה נכנסת לשטאנץ, המבלט כאן — נקלט בהתחלה (dieArrivesWithWork), לא חוסם
  if (ARRIVES_WITH_WORK.includes(die.status ?? "")) return "";
  const what = die.status === "scrapped" ? "נזרק" : "לא במלאי";
  return `ממתין למבלט: ${dotText(die.dot)} ${what}. מסמנים "במלאי" כשהגיע, או מקשרים DOT אחר במחסן המבלטים`;
}

/** המבלט עלה למכונה / ירד ממנה (התחלת שטאנץ / סיום או שחרור) */
export async function dieOnMachine(sql: Sql, plantId: string, woId: string, on: boolean) {
  const die = await dieOfJob(sql, plantId, woId);
  if (!die.dieId) return;
  if (on) await sql`update dies set status = 'machine', updated_at = now() where id = ${die.dieId} and plant_id = ${plantId} and status = 'stock'`;
  else await sql`update dies set status = 'stock', updated_at = now() where id = ${die.dieId} and plant_id = ${plantId} and status = 'machine'`;
}

/** מונה הגיליונות: מה שנחתך בשטאנץ (סיום שלב או משטח), מקושר לתנועה כדי שביטול לא ייספר */
export async function recordDieCut(sql: Sql, plantId: string, woId: string, sheets: number, movementId: string | null) {
  if (!(sheets > 0)) return;
  const die = await dieOfJob(sql, plantId, woId);
  if (!die.key) return;
  await sql`
    insert into die_cuts (id, plant_id, dot_key, work_order_id, movement_id, sheets)
    values (${crypto.randomUUID()}, ${plantId}, ${die.key}, ${woId}, ${movementId}, ${Math.round(sheets)})
  `;
}

export async function waitingForDieCore(sql: Sql, plantId: string): Promise<DieWait[]> {
  const dieIds = await dieCenters(sql, plantId);
  const rows = await sql<{ id: string; wo_no: string; customer: string; item_code: string; description: string; center_traits: string | null; spec: string | null; at_die: boolean }>`
    select w.id, w.wo_no, o.customer, coalesce(nullif(w.comb_code, ''), o.item_code) as item_code, o.description, o.center_traits, o.spec,
           exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = any(${dieIds}) and s.status = 'active') as at_die
    from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and w.status = 'released'
      and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = any(${dieIds}) and s.status in ('active', 'pending'))
      and (
        exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = any(${dieIds}) and s.status = 'active')
        or exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'print' and s.status = 'done')
        or exists (select 1 from pallets p where p.dest_wo_id = w.id and p.from_center = 'print')
      )
    order by w.wo_no
  `;
  const dies = new Map((await dieRecords(sql, plantId)).map((d) => [d.dot_key, d]));
  const out: DieWait[] = [];
  for (const r of rows) {
    const dot = jobDot(r.center_traits, r.spec);
    const key = dotKey(dot);
    const status = key ? (dies.get(key)?.status ?? "stock") : null;
    if (status && dieUsable(status)) continue;
    // פקע שהמבלט שלה נזרק — ממילא אפשר לזרוק אותה; לא ממתינה למבלט חדש
    if (status === "scrapped") continue;
    const state = (status === "ordered" || status === "repair" || status === "scrapped" ? status : "waiting") as DieWait["state"];
    const label = { waiting: "ממתין למבלט", ordered: "הוזמן — ממתין להגעה", repair: "המבלט ממתין לתיקון", scrapped: "המבלט נזרק" }[state];
    out.push({ woId: r.id, woNo: r.wo_no, customer: r.customer, itemCode: r.item_code, description: r.description, dot, state, stateLabel: label, atDie: Boolean(r.at_die) });
  }
  return out;
}

/**
 * פקעות שהודפסו (או כבר בשטאנץ) ואין להן מבלט במלאי: "ממתין למבלט" (בלי הזמנה), "הוזמן" (ממתין להגעה).
 * גם הזמנה שנשכחה אחרי ההדפסה — הפקע עוד לא בשטאנץ, אבל ההדפסה נגמרה והמבלט לא במלאי ולא הוזמן.
 */
export const waitingForDie = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<DieWait[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireDieRead(member);
      const sql = await getSql();
      return waitingForDieCore(sql, member.plantId);
    });
  });

export type OrderedDie = { id: string; dot: string; orderedFor: string; note: string; since: string; fromMail: boolean; mail: string };

export async function orderedDiesCore(sql: Sql, plantId: string): Promise<OrderedDie[]> {
  const rows = await sql<{ id: string; dot: string; ordered_for: string | null; note: string; since: string | null; mail: string | null }>`
    select d.id, d.dot, d.ordered_for, d.note,
           (select min(e.at)::text from die_events e where e.die_id = d.id) as since,
           (select e.note from die_events e where e.die_id = d.id and e.kind = 'mail' order by e.at desc limit 1) as mail
    from dies d where d.plant_id = ${plantId} and d.status = 'ordered'
    order by since desc nulls last
  `;
  return rows.map((r) => ({ id: r.id, dot: r.dot, orderedFor: r.ordered_for ?? "", note: r.note, since: (r.since ?? "").slice(0, 10), fromMail: Boolean(r.mail), mail: r.mail ?? "" }));
}

/** מבלטים שהוזמנו ועוד לא הגיעו — גם כאלה שזוהו במייל (ספק מבלטים / הזמנת לקוח) ועוד לא שייכים לפקע */
export const orderedDies = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<OrderedDie[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireDieRead(member);
      const sql = await getSql();
      return orderedDiesCore(sql, member.plantId);
    });
  });

/** משימות פתוחות על המבלט (ממייל) נסגרות: אושר / נקלט / הוסר */
export async function closeDieTasks(sql: Sql, plantId: string, dot: string) {
  await sql`
    update tasks set status = 'done', done_at = now(), updated_at = now()
    where plant_id = ${plantId} and status <> 'done' and created_by_name = 'מייל' and title like ${`%${dotText(dot)} —%`}
  `;
}

/** "לא מבלט שלנו": מבלט שזוהה במייל, הוזמן ועוד לא שימש — נמחק, והמשימה שלו נסגרת */
export const dismissDie = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<string>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireDieWrite(member);
      return withTransaction(async (sql) => {
        const die = (await sql<{ dot: string; dot_key: string; status: string; ordered_for: string | null }>`
          select dot, dot_key, status, ordered_for from dies where id = ${id} and plant_id = ${member.plantId}
        `)[0];
        if (!die) throw new MesError("המבלט לא נמצא");
        if (die.status !== "ordered") throw new MesError("רק מבלט שהוזמן ועוד לא הגיע אפשר להסיר");
        if (die.ordered_for) throw new MesError(`המבלט הוזמן עבור פקע ${die.ordered_for} — מבטלים שם`);
        const used = await sql<{ n: number }>`select count(*)::int as n from die_cuts where plant_id = ${member.plantId} and dot_key = ${die.dot_key}`;
        if (Number(used[0]?.n)) throw new MesError("כבר נחתכו עבודות במבלט — לא מסירים");
        await sql`delete from dies where id = ${id}`;
        await closeDieTasks(sql, member.plantId, die.dot);
        return die.dot;
      });
    });
  });

/** כתיבת ה־DOT במאפייני השטאנץ של ההזמנה (כל תתי־הפק״ע של אותה הזמנה — אותו מוצר) */
export async function setJobDot(sql: Sql, plantId: string, woId: string, dot: string) {
  const row = (await sql<{ order_id: string; center_traits: string | null }>`
    select w.order_id, o.center_traits from work_orders w join orders o on o.id = w.order_id where w.id = ${woId} and w.plant_id = ${plantId}
  `)[0];
  if (!row) throw new MesError("הפקע לא נמצאה");
  let traits: Record<string, Record<string, unknown>> = {};
  try {
    traits = JSON.parse(row.center_traits || "{}") as typeof traits;
  } catch {
    traits = {};
  }
  traits.die = { ...(traits.die ?? {}), dot };
  await sql`update orders set center_traits = ${JSON.stringify(traits)} where id = ${row.order_id}`;
}

/** מקשרים לפקע DOT קיים במחסן (במלאי) */
export const linkDie = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { woId: str(o.woId, 80), dot: str(o.dot, 40) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireDieWrite(member);
      const key = dotKey(data.dot);
      if (!key) throw new MesError("כתבו מספר DOT");
      return withTransaction(async (sql) => {
        const die = (await sql<{ id: string; dot: string; status: string }>`select id, dot, status from dies where plant_id = ${member.plantId} and dot_key = ${key}`)[0];
        if (!die) throw new MesError(`${dotText(data.dot)} לא נמצא במחסן. מזמינים מבלט חדש`);
        if (die.status === "scrapped") throw new MesError(`${dotText(die.dot)} נזרק. קודם "החזרה מזריקה"`);
        await setJobDot(sql, member.plantId, data.woId, die.dot);
        const wo = (await sql<{ wo_no: string }>`select wo_no from work_orders where id = ${data.woId} and plant_id = ${member.plantId}`)[0];
        await logDie(sql, member.plantId, die.id, "link", `קושר לפקע ${wo?.wo_no ?? ""}`, member.userId);
        return true;
      });
    });
  });

/** הזמנת מבלט חדש לפקע: נפתחת רשומה "הוזמן" (או מבלט קיים עובר ל"הוזמן"), והפקע ממתינה להגעה */
export const orderDie = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { woId: str(o.woId, 80), dot: str(o.dot, 40), note: str(o.note, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ dieId: string; dot: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireDieWrite(member);
      return withTransaction(async (sql) => {
        const wo = (await sql<{ wo_no: string }>`select wo_no from work_orders where id = ${data.woId} and plant_id = ${member.plantId}`)[0];
        if (!wo) throw new MesError("הפקע לא נמצאה");
        const current = await dieOfJob(sql, member.plantId, data.woId);
        // בלי מספר: המספר שכבר בפקע, ואם אין — מספר זמני לפי הפקע עד שהמבלט יגיע
        const dot = data.dot || current.dot || `חדש-${wo.wo_no}`;
        const key = dotKey(dot);
        const existing = (await sql<{ id: string; status: string }>`select id, status from dies where plant_id = ${member.plantId} and dot_key = ${key}`)[0];
        let dieId = existing?.id ?? "";
        if (existing) {
          if (dieUsable(existing.status)) throw new MesError(`${dotText(dot)} כבר במלאי — מקשרים אותו במקום להזמין`);
          await sql`update dies set status = 'ordered', ordered_for = ${wo.wo_no}, updated_at = now() where id = ${existing.id}`;
        } else {
          dieId = crypto.randomUUID();
          await sql`insert into dies (id, plant_id, dot, dot_key, status, ordered_for) values (${dieId}, ${member.plantId}, ${dot}, ${key}, 'ordered', ${wo.wo_no})`;
        }
        if (dotKey(current.dot) !== key) await setJobDot(sql, member.plantId, data.woId, dot);
        await logDie(sql, member.plantId, dieId, "order", `הוזמן עבור פקע ${wo.wo_no}${data.note ? ` · ${data.note}` : ""}`, member.userId);
        return { dieId, dot };
      });
    });
  });

/** סיכום מהמערכת הישנה (הסוכן): לכל DOT — פקעות, שימוש ראשון ואחרון, לקוח אחרון, גיליונות, פירוק ומיקום */
export type LegacyDie = { Dot: string; Jobs?: number; FirstUsed?: string | null; LastUsed?: string | null; LastCustomer?: string | null; Sheets?: number | null; Strip?: string | null; Location?: string | null };

export async function syncLegacyDies(sql: Sql, plantId: string, list: LegacyDie[]): Promise<number> {
  // כמה כתיבים בישנה לאותו מבלט ("Dot163005" / "DOT163005"): מאחדים לפי המפתח — פקעות וגיליונות בסכום,
  // שימוש ראשון המוקדם, אחרון המאוחר (והלקוח שלו), פירוק ומיקום מהשימוש האחרון
  type Row = { dot: string; key: string; jobs: number; first: string; last: string; customer: string; sheets: number; strip: string; location: string };
  const byKey = new Map<string, Row>();
  for (const d of list) {
    const dot = String(d.Dot ?? "").trim();
    const key = dotKey(dot);
    if (!key) continue;
    const s = String(d.Strip ?? "").trim();
    const strip = /^(true|כן|1|yes)$/i.test(s) ? "כן" : /^(false|לא|0|no)$/i.test(s) ? "לא" : "";
    const row: Row = {
      dot,
      key,
      jobs: num(d.Jobs),
      first: (d.FirstUsed ?? "").slice(0, 10),
      last: (d.LastUsed ?? "").slice(0, 10),
      customer: String(d.LastCustomer ?? "").slice(0, 200),
      sheets: num(d.Sheets),
      strip,
      location: String(d.Location ?? "").slice(0, 80),
    };
    const cur = byKey.get(key);
    if (!cur) {
      byKey.set(key, row);
      continue;
    }
    const newer = row.last > cur.last;
    byKey.set(key, {
      dot: newer ? row.dot : cur.dot,
      key,
      jobs: cur.jobs + row.jobs,
      first: !cur.first || (row.first && row.first < cur.first) ? row.first : cur.first,
      last: newer ? row.last : cur.last,
      customer: newer ? row.customer || cur.customer : cur.customer || row.customer,
      sheets: cur.sheets + row.sheets,
      strip: (newer ? row.strip || cur.strip : cur.strip || row.strip) || "",
      location: (newer ? row.location || cur.location : cur.location || row.location) || "",
    });
  }
  const rows = [...byKey.values()];
  // בבת אחת (אלפי מבלטים בבקשה אחת): הוספה או עדכון של ההיסטוריה, בלי לגעת במה שנערך במחסן
  for (let i = 0; i < rows.length; i += 1000) {
    const chunk = rows.slice(i, i + 1000).map((r) => ({ ...r, id: crypto.randomUUID(), first: r.first || null, last: r.last || null }));
    await sql`
      insert into dies (id, plant_id, dot, dot_key, legacy_jobs, legacy_first_used, legacy_last_used, legacy_customer, legacy_sheets, legacy_history, strip, location, arrived_on)
      select x.id, ${plantId}, x.dot, x.key, x.jobs, x.first::date, x.last::date, x.customer, x.sheets, true, x.strip, x.location, x.first::date
      from jsonb_to_recordset(${JSON.stringify(chunk)}::jsonb)
        as x(id text, dot text, key text, jobs int, first text, last text, customer text, sheets bigint, strip text, location text)
      on conflict (plant_id, dot_key) do update set
        legacy_jobs = excluded.legacy_jobs, legacy_first_used = excluded.legacy_first_used, legacy_last_used = excluded.legacy_last_used,
        legacy_customer = excluded.legacy_customer, legacy_sheets = excluded.legacy_sheets, legacy_history = true,
        strip = case when dies.strip = '' then excluded.strip else dies.strip end,
        location = case when dies.location = '' then excluded.location else dies.location end,
        arrived_on = coalesce(dies.arrived_on, excluded.legacy_first_used)
    `;
  }
  return rows.length;
}

/** רשימת הפקעות לכל DOT מהמערכת הישנה (הסוכן): מספר פקע, לקוח, מק״ט, תאריך שימוש וכמות */
export type LegacyDieUse = { Dot: string; POID: string; CustomerName?: string | null; CatalogID?: string | null; UsedAt?: string | null; Qty?: number | null };

/**
 * שומר את רשימת הפקעות של כל מבלט מהישנה — בלי ליצור פקעות. reset: האצווה הראשונה מחליפה את כל הרשימה.
 * מחזיר כמה שורות נשמרו.
 */
export async function syncLegacyDieUses(sql: Sql, plantId: string, list: LegacyDieUse[], reset: boolean): Promise<number> {
  if (reset) await sql`delete from die_legacy_uses where plant_id = ${plantId}`;
  const byId = new Map<string, { key: string; poid: string; customer: string; item: string; used: string | null; qty: number }>();
  for (const u of list) {
    const key = dotKey(u.Dot);
    const poid = String(u.POID ?? "").trim();
    if (!key || !poid) continue;
    byId.set(`${key}|${poid}`, {
      key,
      poid: poid.slice(0, 40),
      customer: String(u.CustomerName ?? "").trim().slice(0, 200),
      item: String(u.CatalogID ?? "").trim().slice(0, 80),
      used: (u.UsedAt ?? "").slice(0, 10) || null,
      qty: num(u.Qty),
    });
  }
  const rows = [...byId.values()];
  for (let i = 0; i < rows.length; i += 2000) {
    await sql`
      insert into die_legacy_uses (plant_id, dot_key, poid, customer, item_code, used_on, qty)
      select ${plantId}, x.key, x.poid, x.customer, x.item, x.used::date, x.qty
      from jsonb_to_recordset(${JSON.stringify(rows.slice(i, i + 2000))}::jsonb)
        as x(key text, poid text, customer text, item text, used text, qty int)
      on conflict (plant_id, dot_key, poid) do update set
        customer = excluded.customer, item_code = excluded.item_code, used_on = excluded.used_on, qty = excluded.qty
    `;
  }
  return rows.length;
}

// ───────────── בוט קריאת מחסן המבלטים (Dies PR A2): מפתח gfd_ נפרד מבוט הלוגיסטיקה, בעלים בלבד ─────────────
export type DiesBotView = { connected: boolean; keyAt: string; seenAt: string; scopes: string[] };

function diesBotOwner(member: Member) {
  if (!hasRole(member, "owner")) throw new MesError("המפתח של בוט המבלטים רק לבעלים");
}

export const diesBotView = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<DiesBotView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      diesBotOwner(member);
      const sql = await getSql();
      const b = (await sql<{ key_hash: string; key_at: string | null; seen_at: string | null; scopes: string[]; revoked_at: string | null }>`
        select key_hash, key_at::text as key_at, seen_at::text as seen_at, scopes, revoked_at::text as revoked_at from dies_bot where plant_id = ${member.plantId}
      `)[0];
      return { connected: Boolean(b?.key_hash) && !b?.revoked_at, keyAt: b?.key_at ?? "", seenAt: b?.seen_at ?? "", scopes: b?.scopes ?? [] };
    });
  });

/** מפתח חדש לבוט המבלטים: מוצג פעם אחת, נשמר רק ה־sha256. מפתח קודם מפסיק לעבוד. היקף ברירת מחדל dies:read */
export const createDiesBotKey = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ key: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      diesBotOwner(member);
      const { randomBytes } = await import("node:crypto");
      const { hashToken } = await import("@/lib/mes/print-agent");
      const key = `gfd_${randomBytes(24).toString("hex")}`;
      const sql = await getSql();
      await sql`
        insert into dies_bot (plant_id, key_hash, key_at, created_by_name) values (${member.plantId}, ${await hashToken(key)}, now(), ${member.displayName})
        on conflict (plant_id) do update set key_hash = excluded.key_hash, key_at = now(), seen_at = null, revoked_at = null, scopes = '["dies:read"]'::jsonb, created_by_name = excluded.created_by_name, rate_at = null, rate_n = 0
      `;
      return { key };
    });
  });

export const revokeDiesBotKey = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      diesBotOwner(member);
      const sql = await getSql();
      await sql`update dies_bot set key_hash = '', seen_at = null, revoked_at = now() where plant_id = ${member.plantId}`;
      return true;
    });
  });
