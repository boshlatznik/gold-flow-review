/**
 * ישנה מול חדשה לכל פקע: מה המצב בכל מערכת, מה קרה לה בחדשה (התנועות — מי, מתי, מה), ומה אפשר לעשות כדי שיהיו זהות.
 *
 * הפעולות (כל אחת רק אחרי אישור המנהל במסך):
 * • follow_old — פקע מהישנה שנערכה כאן: חוזרת להתעדכן משם, ומתבקשת מהישנה עכשיו (הסוכן שולח בריצה הבאה). מה שנעשה
 *   כאן (שחרור, ניתוב, כמות, דיווחים) מוחלף במה שיש בישנה — קדימה או אחורה.
 * • fetch — לבקש את הפקע מהישנה עכשיו (לא יובאה, או מתעדכנת ונראית שונה).
 * • reopen — טיוטה / איחוד שנפתחו כאן מקבצים של מסך הפתיחה: חוזרים למסך הפתיחה כמו בישנה.
 * • delete_new — פקע שנפתחה רק בחדשה (ניסוי): נמחקת עם הניתוב, הדיווחים, המשטחים והתנועות שלה. לא כשיש לה תעודת משלוח.
 * • drop_open — שורה במסך הפתיחה כאן שבישנה כבר נפתחה (או ירדה): יורדת, והפקע מתבקשת מהישנה.
 * • keep — להשאיר כמו בחדשה: הפער לא מוצג שוב.
 *
 * המערכת עצמאית (mapping.ts) והזמנות נפתחות רק כאן, אז פקע בלי מקבילה בישנה היא עבודה רגילה ולא שארית של ניסוי:
 * delete_new ו־drop_open לא מוצעים ונדחים בשרת. טיוטה נמחקת במסך השחרור, עם האזהרה שלו, ושורה מתבטלת במסך הפתיחה, עם סיבה ודרך חזרה.
 */
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { MesError, type Member } from "@/lib/mes/api/core";
import { ringLegacyAgent } from "@/lib/mes/legacy/bell.server";
import { LEGACY_STANDALONE } from "./mapping";

export type ReconcileAction = { kind: "follow_old" | "fetch" | "reopen" | "delete_new" | "drop_open" | "keep" | "unkeep" | "reimport"; label: string; effect: string; woId?: string; orderId?: string; poids: string[] };
export type JobDiagnosis = {
  title: string;
  old: { poid: string; where: string[]; qty: number | null }[];
  /** row: שורת הזמנה בלי פקע, אז אין לה תנועות */
  now: { woNo: string; status: string; where: string[]; synced: boolean | null; combo: string; qty: string; row?: boolean } | null;
  history: { at: string; who: string; kind: string; summary: string; undone: boolean }[];
  actions: ReconcileAction[];
  kept: string;
};

const STATUS_HE: Record<string, string> = { draft: "בשחרור (טיוטה)", released: "ברצפה", done: "הסתיימה", held: "מוחזקת", cancelled: "בוטלה" };
const SCREEN_HE = (screen: string) => (screen === "open" ? "מסך פתיחת הפקע" : screen === "release" ? "מסך השחרור" : screen.startsWith("station:") ? `תחנה ${screen.slice(8)}` : screen);

export type JobRef = { poids?: string[]; woId?: string; orderId?: string };

const standaloneNow = async (sql: Sql, plantId: string) => (await sql<{ mode: string }>`select mode from legacy_sync where plant_id = ${plantId}`)[0]?.mode === LEGACY_STANDALONE;

/** מתי פקע שביקשו מגיעה כשהמערכת עצמאית (legacy/bell.server.ts): הצלצול מעיר את הסוכן בדקה הקרובה. הפעמון לא עובד: הפנייה הקבועה שלו (rules/legacy-next.ts) */
const ARRIVES_SOON = "בדרך כלל תוך 2 דקות";
const ARRIVES_NO_BELL = "אם הפעמון לא עובד: עד כרבע שעה בשעות העבודה, עד כשעה מחוץ להן";

/** עבודה שנעשתה כאן על פקע מהישנה: דיווח, משטח, תווית מיכל או תעודה. ריק = אין */
async function workHere(sql: Sql, plantId: string, woId: string): Promise<string> {
  const row = (await sql<{ what: string }>`
    select case
      when exists (select 1 from runs r where r.work_order_id = ${woId} and r.plant_id = ${plantId} and r.id not like 'lgr-%') then 'דיווחים'
      when exists (select 1 from pallets p where p.source_wo_id = ${woId} and p.plant_id = ${plantId}) then 'משטחים'
      when exists (select 1 from box_labels b where b.work_order_id = ${woId} and b.plant_id = ${plantId} and not b.extra) then 'תוויות מיכל'
      when exists (select 1 from delivery_lines d join work_orders w on w.order_id = d.order_id join deliveries dd on dd.id = d.delivery_id and dd.plant_id = ${plantId} where w.id = ${woId} and w.plant_id = ${plantId}) then 'תעודות משלוח'
      else '' end as what
  `)[0];
  return row?.what ?? "";
}

/** המערכת עצמאית: מה שנעשה כאן לא נמחק מול הישנה. פקע בלי עבודה כאן עוד יכולה לחזור, כשיש פער לבדוק */
export async function refuseWorkHere(plantId: string, wo: { id: string; wo_no: string }) {
  const sql = await getSql();
  if (!(await standaloneNow(sql, plantId))) return;
  const what = await workHere(sql, plantId, wo.id);
  if (what) throw new MesError(`${wo.wo_no}: יש בה ${what} שנעשו כאן. המערכת עצמאית, והפקע לא חוזרת להיות כמו בישנה`);
}

export async function diagnoseJob(plantId: string, ref: JobRef): Promise<JobDiagnosis> {
  const sql = await getSql();
  const lg = `lgo-${plantId}-`;
  const standalone = await standaloneNow(sql, plantId);
  let poids = [...new Set((ref.poids ?? []).map((p) => p.trim()).filter(Boolean))];
  // עצמאית: העמודה של הישנה קפאה, ושורה ממנה שנפתחה כאן נשארת פער לתמיד. הפקע שלה בלי מספר ישן, ולפיו לא הייתה נמצאת
  const openedHere = !ref.woId && standalone && poids[0] ? `${lg}${poids[0]}` : "";
  // הפקע בחדשה: לפי המזהה, ואחרת לפי המספר הישן. פקע שרצה לפני עותק מבוטל שנשאר עם המספר הישן (193252 ו־1003314, מיגרציה 0146)
  const pickJob = async (id: string, no: string, orderId: string) =>
    (
      await sql<{ id: string; wo_no: string; legacy_no: string; legacy_sync: boolean; status: string; comb_code: string; order_id: string; qty: string; sheets: string; per_sheet: string; in_sheets: boolean; line_cancelled: boolean }>`
        select id, wo_no, coalesce(legacy_no, '') as legacy_no, legacy_sync, status, comb_code, order_id, qty::text as qty, (select o.qty_for_wo::text from orders o where o.id = work_orders.order_id) as sheets, (select o.per_sheet::text from orders o where o.id = work_orders.order_id) as per_sheet, qty_in_sheets as in_sheets,
               (select o.cancelled_at is not null from orders o where o.id = work_orders.order_id) as line_cancelled
        from work_orders where plant_id = ${plantId}
          and (id = ${id} or (${no} <> '' and legacy_no = ${no})
            or (${orderId} <> '' and order_id = ${orderId} and status <> 'cancelled' and wo_no not like '%/%'))
        order by (id = ${id}) desc, (status <> 'cancelled') desc, (coalesce(legacy_no, '') <> '') desc, (coalesce(comb_code, '') <> '') desc, created_at limit 1
      `
    )[0];
  let wo = await pickJob(ref.woId ?? "", ref.woId ? "" : poids[0] ?? "", openedHere);
  // שורה באיחוד שיצא לרצפה: מה שקורה לה הוא האיחוד, לא הילד שמחכה לפיצול
  if (wo && openedHere) {
    const parent = (await sql<{ id: string }>`select p.parent_wo_id as id from wo_parts p join work_orders pw on pw.id = p.parent_wo_id where p.child_wo_id = ${wo.id} and pw.status <> 'cancelled' limit 1`)[0];
    if (parent) wo = (await pickJob(parent.id, "", "")) ?? wo;
  }
  const parts = wo
    ? await sql<{ legacy_no: string; order_id: string }>`
        select coalesce(cw.legacy_no, '') as legacy_no, p.order_id from wo_parts p left join work_orders cw on cw.id = p.child_wo_id where p.parent_wo_id = ${wo.id}
      `
    : [];
  if (wo?.legacy_no) poids.unshift(wo.legacy_no);
  for (const p of parts) poids.push(p.legacy_no || (p.order_id.startsWith(lg) ? p.order_id.slice(lg.length) : ""));
  if (wo && wo.order_id.startsWith(lg)) poids.push(wo.order_id.slice(lg.length));
  if (ref.orderId?.startsWith(lg)) poids.push(ref.orderId.slice(lg.length));
  poids = [...new Set(poids.filter(Boolean))];

  const oldRows = poids.length
    ? await sql<{ poid: string; screen: string; qty: string | null }>`select poid, screen, qty::text as qty from legacy_screens where plant_id = ${plantId} and poid = any(${poids})`
    : [];
  const old = poids.map((poid) => {
    const rows = oldRows.filter((r) => r.poid === poid);
    return { poid, where: rows.length ? rows.map((r) => SCREEN_HE(r.screen)) : ["לא מוצגת באף מסך (הסתיימה / ירדה / עוד לא נאספה)"], qty: rows.find((r) => r.qty !== null)?.qty ? Number(rows.find((r) => r.qty !== null)!.qty) : null };
  });

  const orderId = ref.orderId || openedHere;
  const order = !wo && orderId ? (await sql<{ id: string; job_no: string; cancelled: boolean; archived: boolean; aux: boolean; cancel_reason: string }>`select id, job_no, cancelled_at is not null as cancelled, archived_at is not null as archived, aux, cancel_reason from orders where id = ${orderId} and plant_id = ${plantId}`)[0] : undefined;
  // שורה שלא במסך הפתיחה כאן, וגם אין לה פקע: מה קרה לה
  const rowGone = !order ? "" : order.aux ? "חומר עזר" : order.archived ? "השורה בארכיון" : order.cancelled ? `השורה בוטלה${order.cancel_reason ? `: ${order.cancel_reason}` : ""}` : "";
  const stations = wo
    ? (await sql<{ name: string }>`
        select coalesce(st.name, s.center_id) as name from route_steps s left join plant_stages st on st.plant_id = ${plantId} and st.id = s.center_id
        where s.work_order_id = ${wo.id} and s.status = 'active' order by s.seq
      `).map((r) => r.name)
    : [];
  const now = wo
    ? {
        woNo: wo.comb_code || wo.wo_no,
        status: STATUS_HE[wo.status] ?? wo.status,
        where: wo.status === "released" ? stations.map((s) => `תחנה ${s}`) : wo.status === "draft" ? ["מסך השחרור"] : [],
        synced: wo.legacy_no ? wo.legacy_sync : null,
        combo: wo.comb_code ? `איחוד ${wo.comb_code}` : "",
        qty: `${Number(wo.qty).toLocaleString("he-IL")} ${wo.in_sheets && !(Number(wo.per_sheet) > 1 && Number(wo.qty) === Number(wo.sheets) * Number(wo.per_sheet)) ? "גיליונות" : "יח׳"}`,
      }
    : order
      ? { woNo: order.job_no, status: rowGone || "שורה במסך פתיחת הפקע", where: rowGone ? [] : ["מסך פתיחת הפקע"], synced: null, combo: "", qty: "", row: true }
      : null;

  // מה קרה בחדשה: התנועות של הפקע (ושל המשטחים שלה), החדשות קודם
  const history = wo
    ? (
        await sql<{ at: string; who: string | null; kind: string; summary: string; undone: boolean }>`
          select m.created_at::text as at, u.name as who, m.kind, m.summary, (m.undone_at is not null) as undone
          from movements m left join "user" u on u.id = m.actor_id
          where m.work_order_id in (select id from work_orders where plant_id = ${plantId} and (id = ${wo.id} or wo_no like ${`${wo.wo_no}/%`}))
          order by m.created_at desc limit 25
        `
      ).map((h) => ({ at: h.at, who: h.who ?? "מערכת", kind: h.kind, summary: h.summary, undone: h.undone }))
    : [];

  const kept = (await sql<{ note: string; kept_by: string }>`select note, kept_by from legacy_keep where plant_id = ${plantId} and ref = any(${[...poids, wo?.id ?? "", ref.orderId ?? ""].filter(Boolean)})`)[0];
  const actions: ReconcileAction[] = [];
  if (wo?.legacy_no && !wo.legacy_sync && wo.status !== "cancelled" && !(standalone && (await workHere(sql, plantId, wo.id))))
    actions.push({ kind: "follow_old", label: "לחזור להיות כמו בישנה", effect: "מה שנעשה בחדשה (שחרור, ניתוב, כמות, דיווחים, משטחים שפוצלו כאן) יוחלף במה שיש בישנה — קדימה או אחורה — בריצת הסנכרון הבאה", woId: wo.id, poids: [wo.legacy_no] });
  if (wo?.legacy_no && wo.legacy_sync) actions.push({ kind: "fetch", label: "לבקש אותה מהישנה עכשיו", effect: standalone ? `הסוכן ישלח את הפקע בריצה הבאה (${ARRIVES_SOON}. ${ARRIVES_NO_BELL}) ותתעדכן כמו בישנה` : "הסוכן ישלח את הפקע בריצה הבאה (תוך דקות) ותתעדכן כמו בישנה", woId: wo.id, poids: [wo.legacy_no] });
  if (wo && !wo.legacy_no) {
    const fromOldFiles = poids.length > 0;
    if (wo.status === "draft" && fromOldFiles)
      actions.push({ kind: "reopen", label: wo.comb_code ? "לפרק — השורות חוזרות למסך הפתיחה" : "להחזיר למסך הפתיחה", effect: standalone ? (wo.comb_code ? "האיחוד מתפרק, והשורות חוזרות למסך הפתיחה" : wo.line_cancelled ? "הטיוטה יורדת, והשורה נשארת מבוטלת" : "הטיוטה יורדת, והשורה חוזרת למסך הפתיחה") : "כמו בישנה: הקבצים עוד במסך הפתיחה שם", woId: wo.id, poids });
    const legacyParts = parts.filter((p) => p.legacy_no);
    if (!legacyParts.length && !standalone)
      actions.push({
        kind: "delete_new",
        label: "למחוק — נפתחה רק בחדשה",
        effect: `הפקע ${wo.comb_code || wo.wo_no} נמחקת עם הניתוב, הדיווחים, המשטחים והתנועות שלה${fromOldFiles ? "; שורות מסך הפתיחה שלה נשארות" : ""}`,
        woId: wo.id,
        poids,
      });
    for (const p of legacyParts) actions.push({ kind: "fetch", label: `לבקש את ${p.legacy_no} מהישנה עכשיו`, effect: "החלק יחזור להיות כמו בישנה", poids: [p.legacy_no] });
  }
  // בישנה בשחרור או בתחנה, וכאן אין פקע: נמחקה כאן, ולבקש אותה לא מספיק
  const gone = !wo && poids.length > 0 && oldRows.some((r) => r.screen !== "open");
  if (gone && !(standalone && order && !rowGone)) actions.push({ kind: "reimport", label: "ליצור מחדש כמו בישנה", effect: standalone ? "שורה מבוטלת באותו מספר נמחקת, והפקע נוצרת כמו בישנה בריצת הסנכרון הבאה" : "שורה שנשארה במסך הפתיחה יורדת, והפקע נוצרת כמו בישנה בריצת הסנכרון הבאה", poids });
  const inOldOpen = oldRows.some((r) => r.screen === "open");
  if (!gone && !wo && order && poids.length && !inOldOpen) {
    if (standalone) {
      if (!rowGone) actions.push({ kind: "fetch", label: "לבקש מהישנה עכשיו", effect: `אם הפקע נפתחה בישנה, הסוכן ישלח אותה בריצה הבאה (${ARRIVES_SOON}. ${ARRIVES_NO_BELL}) והיא תחליף את השורה כאן, עם מה שנכתב עליה. אם לא, השורה נשארת כמו שהיא`, poids });
    }
    else actions.push({ kind: "drop_open", label: "להוריד ממסך הפתיחה", effect: "בישנה הקובץ כבר לא במסך הפתיחה — השורה יורדת כאן, והפקע מתבקשת מהישנה", orderId: order.id, poids });
  }
  // עצמאית: מספר שרק קובץ הזמנה ברשימה הישנה מכיר לא נפתח שם, ואין מה שיגיע
  if (!gone && !wo && !order && poids.length && !(standalone && inOldOpen)) actions.push({ kind: "fetch", label: "לבקש מהישנה עכשיו", effect: "הפקע לא בחדשה — הסוכן ישלח אותה בריצה הבאה", poids });
  if (kept) actions.push({ kind: "unkeep", label: "לבטל את ההחלטה", effect: "הפער יוצג שוב", woId: wo?.id, orderId: order?.id, poids });
  else actions.push({ kind: "keep", label: "להשאיר כמו בחדשה", effect: "הפער לא יוצג שוב", woId: wo?.id, orderId: order?.id, poids });

  return {
    title: [poids.join("+"), now?.woNo].filter(Boolean).join(" ↔ "),
    old,
    now,
    history,
    actions,
    kept: kept ? `הושאר כמו בחדשה (${kept.kept_by})${kept.note ? `: ${kept.note}` : ""}` : "",
  };
}

export async function requestRefresh(plantId: string, poids: string[], why: string, by: string, recreate = false) {
  const sql = await getSql();
  const asked = poids.filter(Boolean);
  for (const poid of asked)
    await sql`
      insert into legacy_refresh (plant_id, poid, reason, requested_by, recreate) values (${plantId}, ${poid}, ${why.slice(0, 200)}, ${by}, ${recreate})
      on conflict (plant_id, poid) do update set reason = excluded.reason, requested_by = excluded.requested_by, requested_at = now(), recreate = legacy_refresh.recreate or excluded.recreate
    `;
  // אחרי שהבקשה נשמרה: הסוכן שמתעורר רואה אותה
  if (asked.length) ringLegacyAgent(plantId);
}

/** מבצע פעולה אחת (אחרי אישור במסך). מחזיר משפט למנהל */
export async function applyReconcile(member: Member, action: { kind: ReconcileAction["kind"]; woId?: string; orderId?: string; poids: string[]; note?: string }): Promise<string> {
  const plantId = member.plantId;
  const sql = await getSql();
  const wo = action.woId
    ? (await sql<{ id: string; wo_no: string; legacy_no: string; status: string; comb_code: string; order_id: string }>`
        select id, wo_no, coalesce(legacy_no, '') as legacy_no, status, comb_code, order_id from work_orders where id = ${action.woId} and plant_id = ${plantId}
      `)[0]
    : undefined;
  if (action.woId && !wo) throw new MesError("הפקע לא נמצאה");
  const { writeMovement, captureSnap } = await import("@/lib/mes/api/movements");
  switch (action.kind) {
    case "follow_old": {
      if (!wo?.legacy_no) throw new MesError("הפקע לא הגיעה מהמערכת הישנה");
      if (wo.status === "cancelled") throw new MesError(`${wo.wo_no} בוטלה כאן, ולא חוזרת להיות כמו בישנה`);
      await refuseWorkHere(plantId, wo);
      await withTransaction(async (tx) => {
        await tx`select set_config('nativ.legacy_sync', 'on', true)`;
        await tx`update work_orders set legacy_sync = true, boxed_here = 0 where id = ${wo.id}`;
        // משטחים שפוצלו ממנה כאן (X/מN, בלי מקבילה בישנה) — יורדים: בישנה היא שלמה
        await tx`delete from work_orders where plant_id = ${plantId} and wo_no like ${`${wo.wo_no}/%`} and coalesce(legacy_no, '') = ''`;
        await writeMovement(plantId, wo.id, member.userId, "legacy", `חוזרת להיות כמו בישנה (פקע ${wo.legacy_no}) — ממסך ההשוואה`, await captureSnap(plantId, wo.id, tx), tx);
      });
      await requestRefresh(plantId, [wo.legacy_no], "חוזרת להיות כמו בישנה", member.displayName);
      return `${wo.wo_no}: חוזרת להיות כמו בישנה (${wo.legacy_no}) — בריצת הסנכרון הבאה`;
    }
    case "fetch": {
      await requestRefresh(plantId, action.poids, "בקשה ממסך ההשוואה", member.displayName);
      if (await standaloneNow(sql, plantId)) return `${action.poids.join(", ")}: התבקשו מהישנה. אם נפתחו שם, יגיעו בריצת הסנכרון הבאה, ${ARRIVES_SOON}. ${ARRIVES_NO_BELL}`;
      return `${action.poids.join(", ")}: התבקשו מהישנה — יגיעו בריצת הסנכרון הבאה`;
    }
    case "reopen": {
      if (!wo || wo.legacy_no || wo.status !== "draft") throw new MesError("רק טיוטה שנפתחה כאן חוזרת למסך הפתיחה");
      const { removeDraftCore, reopenedText } = await import("@/lib/mes/api/remove-draft");
      const done = await removeDraftCore(member, { woId: wo.id, mode: "reopen" });
      return `${done.code}: ${reopenedText(done)}`;
    }
    case "delete_new": {
      if (!wo || wo.legacy_no) throw new MesError("רק פקע שנפתחה בחדשה נמחקת מכאן");
      if (await standaloneNow(sql, plantId)) throw new MesError("המערכת עצמאית: פקע שנפתחה כאן היא עבודה אמיתית, ולא נמחקת ממסך ההשוואה. טיוטה נמחקת במסך השחרור");
      const shipped = (await sql<{ n: number }>`select count(*)::int as n from delivery_lines where order_id = ${wo.order_id}`)[0]?.n ?? 0;
      if (shipped) throw new MesError("יש לה תעודת משלוח — לא נמחקת מכאן");
      const legacyParts = (await sql<{ n: number }>`select count(*)::int as n from wo_parts p join work_orders cw on cw.id = p.child_wo_id where p.parent_wo_id = ${wo.id} and coalesce(cw.legacy_no, '') <> ''`)[0]?.n ?? 0;
      if (legacyParts) throw new MesError("יש בה חלקים מהישנה — מבקשים אותם מהישנה, לא מוחקים");
      const lg = `lgo-${plantId}-`;
      await withTransaction(async (tx) => {
        await tx`delete from wo_parts where parent_wo_id = ${wo.id}`;
        await tx`delete from work_orders where plant_id = ${plantId} and (id = ${wo.id} or wo_no like ${`${wo.wo_no}/%`} or wo_no = ${`${wo.wo_no}D`})`;
        // ההזמנה נפתחה כאן — יורדת אם לא נשאר לה כלום. שורה מקובץ של הישנה (lgo) נשארת במסך הפתיחה
        if (!wo.order_id.startsWith(lg)) await tx`delete from orders o where o.id = ${wo.order_id} and not exists (select 1 from work_orders w where w.order_id = o.id)`;
      });
      return `${wo.comb_code || wo.wo_no}: נמחקה (נפתחה רק בחדשה)`;
    }
    case "drop_open": {
      if (await standaloneNow(sql, plantId)) throw new MesError("המערכת עצמאית: שורה לא יורדת ממסך הפתיחה לפי הישנה. ביטול שורה נעשה במסך הפתיחה");
      const orderId = action.orderId ?? "";
      const busy = (await sql<{ n: number }>`select count(*)::int as n from work_orders where order_id = ${orderId} and plant_id = ${plantId}`)[0]?.n ?? 0;
      if (busy) throw new MesError("לשורה יש כבר פקע בחדשה — בודקים את הפקע עצמה");
      await sql`delete from wo_parts p where p.order_id = ${orderId} and p.plant_id = ${plantId} and p.parent_wo_id in (select w.id from work_orders w where w.status = 'draft' and w.plant_id = ${plantId})`;
      await sql`delete from orders where id = ${orderId} and plant_id = ${plantId}`;
      await requestRefresh(plantId, action.poids, "ירדה ממסך הפתיחה — נפתחה בישנה", member.displayName);
      return `${action.poids.join(", ")}: ירדה ממסך הפתיחה, והפקע התבקשה מהישנה`;
    }
    case "reimport": {
      if (!action.poids.length) throw new MesError("חסר מספר פקע");
      const alone = await standaloneNow(sql, plantId);
      for (const poid of action.poids) {
        const here = (await sql<{ id: string }>`select id from work_orders where plant_id = ${plantId} and legacy_no = ${poid} limit 1`)[0];
        if (here) throw new MesError(`${poid} כבר בחדשה — בודקים את הפקע עצמה`);
        const rows = await sql<{ id: string; used: boolean; cancelled: boolean }>`
          select o.id, o.cancelled_at is not null as cancelled, (exists (select 1 from work_orders w where w.order_id = o.id)
                        or exists (select 1 from wo_parts p where p.order_id = o.id)
                        or exists (select 1 from delivery_lines d where d.order_id = o.id)) as used
          from orders o where o.plant_id = ${plantId} and o.job_no = ${poid}
        `;
        if (rows.some((r) => r.used)) throw new MesError(`לשורה ${poid} במסך הפתיחה יש כבר עבודה בחדשה — לא נוגעים בה`);
        // עצמאית: שורה שממתינה לא נמחקת כאן, לפני שמשהו הגיע. אם רוצים את הפקע מהישנה, קודם מבטלים אותה במסך הפתיחה
        if (alone && rows.some((r) => !r.cancelled)) throw new MesError(`המערכת עצמאית: השורה ${poid} ממתינה במסך הפתיחה ולא נמחקת מכאן. אם צריך את הפקע מהישנה, קודם מבטלים את השורה שם`);
        for (const r of rows) await sql`delete from orders where id = ${r.id} and plant_id = ${plantId}`;
      }
      await requestRefresh(plantId, action.poids, "ליצור מחדש כמו בישנה", member.displayName, true);
      return `${action.poids.join(", ")}: תיווצר כמו בישנה בריצת הסנכרון הבאה`;
    }
    case "unkeep": {
      const refs = [...action.poids, action.woId ?? "", action.orderId ?? ""].filter(Boolean);
      await sql`delete from legacy_keep where plant_id = ${plantId} and ref = any(${refs})`;
      return "ההחלטה בוטלה — הפער יוצג שוב";
    }
    case "keep": {
      for (const ref of [...action.poids, action.woId ?? "", action.orderId ?? ""].filter(Boolean))
        await sql`
          insert into legacy_keep (plant_id, ref, note, kept_by) values (${plantId}, ${ref}, ${(action.note ?? "").slice(0, 200)}, ${member.displayName})
          on conflict (plant_id, ref) do update set note = excluded.note, kept_by = excluded.kept_by, kept_at = now()
        `;
      return "נשאר כמו בחדשה — הפער לא יוצג שוב";
    }
  }
}
