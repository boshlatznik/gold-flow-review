/**
 * פקע מהישנה שעומדת בכמה תחנות ייצור בבת אחת (rules/station-shares.ts).
 *
 * • sharesFor: כמה עומד בכל תחנה. התור ומסך זמן אמת מציגים את זה, בלי לשנות כלום: הפקע ממשיכה להתעדכן מהישנה.
 * • openAtStation: כניסה למסך התחנה (מהתור, מסריקה, מהכרטיס) מפצלת את הפקע, כמו שהיה קורה במשטחים כאן:
 *   הפקע נשארת בתחנה הראשונה עם היתרה שלה, ולכל תחנה אחרת נפתח משטח (192378/1) עם הכמות שלה. אפשר לבטל בתנועות, כמו כל משטח,
 *   ופיצול שבוטל לא חוזר מעצמו: מי שביטל החליט. מכאן הפקע מתנהלת כאן ולא מתעדכנת מהישנה, כמו אחרי כל פעולה בחדשה.
 *   בלי זה העובד בתחנה השנייה לא נכנס, ושתי התחנות לא יכולות לרוץ יחד.
 */
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { centerName } from "@/lib/mes/catalog";
import { nextSubNo } from "@/lib/mes/pallet-api";
import { palletNo } from "@/lib/mes/rules/pallet-merge";
import { cutStepOf, splitStepOf } from "@/lib/mes/rules/rework";
import { stepUnit } from "@/lib/mes/rules/qty-unit";
import { salesOnly } from "@/lib/mes/rules/roles";
import { stationShares, type StationShare } from "@/lib/mes/rules/station-shares";
import type { Member } from "./core";
import { captureSnap, writeMovement } from "./movements";

/** סימן בתנועת המשטח של הפיצול: ככה יודעים שפיצול כזה כבר היה ובוטל */
const SPLIT_MARK = "לפי המערכת הישנה:";

/** לכל פקע מהרשימה שעומדת בכמה תחנות ייצור: הכמות בכל תחנה. כמעט תמיד ריק, ואז זו שאילתה אחת */
export async function sharesFor(sql: Sql, plantId: string, woIds: string[]): Promise<Map<string, StationShare[]>> {
  const out = new Map<string, StationShare[]>();
  if (!woIds.length) return out;
  const ids = JSON.stringify(woIds);
  const several = await sql<{ id: string; qty: number; sheet_cut: number | null }>`
    select w.id, w.qty, w.sheet_cut from work_orders w
    where w.plant_id = ${plantId} and w.id in (select jsonb_array_elements_text(${ids}::jsonb))
      and coalesce(w.legacy_no, '') <> '' and w.status = 'released'
      and not exists (select 1 from wo_parts p where p.parent_wo_id = w.id)
      and (select count(*) from route_steps s where s.work_order_id = w.id and s.status = 'active') > 1
  `;
  if (!several.length) return out;
  const found = JSON.stringify(several.map((w) => w.id));
  const steps = await sql<{ id: string; work_order_id: string; seq: number; center_id: string; status: string; split: boolean; cut_mult: boolean }>`
    select id, work_order_id, seq, center_id, status, split, cut_mult from route_steps where work_order_id in (select jsonb_array_elements_text(${found}::jsonb))
  `;
  const moves = await sql<{ work_order_id: string; summary: string }>`
    select work_order_id, summary from movements
    where work_order_id in (select jsonb_array_elements_text(${found}::jsonb)) and kind = 'legacy' and undone_at is null and summary like 'העברה:%'
  `;
  for (const w of several) {
    const shares = stationShares({
      qty: Number(w.qty),
      sheetCut: Number(w.sheet_cut) || 1,
      steps: steps
        .filter((s) => s.work_order_id === w.id)
        .map((s) => ({ id: s.id, seq: Number(s.seq), centerId: s.center_id, status: s.status, split: Boolean(s.split), cutMult: Boolean(s.cut_mult), name: centerName(s.center_id) })),
      moves: moves.filter((m) => m.work_order_id === w.id).map((m) => m.summary),
    });
    if (shares) out.set(w.id, shares);
  }
  return out;
}

type WoRow = {
  id: string;
  wo_no: string;
  order_id: string;
  qty: number;
  gross_qty: number;
  job_type: string;
  sheet_ups: number;
  comb_code: string;
  qty_in_sheets: boolean;
  sheet_cut: number | null;
  cut_step_id: string | null;
  after_route: string;
  due_date: string | null;
  customer: string;
  order_no: string;
  item_code: string;
  description: string;
  per_sheet: number | null;
};

/** הפקע נשארת בתחנה הראשונה, ולכל תחנה אחרת נפתח משטח. מחזיר: תחנה → הפקע שעומדת בה. null: אין מה לפצל */
async function splitSeveral(tx: Sql, member: Member, woId: string): Promise<Map<string, string> | null> {
  // שני מסכים בבת אחת: השני מחכה כאן, ואז רואה תחנה פעילה אחת ולא מפצל שוב
  const wo = (
    await tx<WoRow>`
      select w.id, w.wo_no, w.order_id, w.qty, w.gross_qty, w.job_type, w.sheet_ups, w.comb_code, w.qty_in_sheets, w.sheet_cut, w.cut_step_id, w.after_route, w.due_date::text as due_date,
             o.customer, o.order_no, coalesce(nullif(w.comb_code, ''), o.item_code) as item_code, o.description, o.per_sheet
      from work_orders w join orders o on o.id = w.order_id
      where w.id = ${woId} and w.plant_id = ${member.plantId} and w.status = 'released'
      for update of w
    `
  )[0];
  if (!wo) return null;
  const shares = (await sharesFor(tx, member.plantId, [wo.id])).get(wo.id);
  const stay = shares?.[0];
  const parts = shares?.slice(1).filter((s) => s.qty > 0) ?? [];
  if (!shares || !stay || !parts.length) return null;
  const steps = await tx<{ id: string; seq: number; center_id: string; split: boolean; rework: boolean; cut_mult: boolean; queue_pos: number | null }>`
    select id, seq, center_id, split, rework, cut_mult, queue_pos from route_steps where work_order_id = ${wo.id} order by seq
  `;
  const unitSteps = steps.map((s) => ({ centerId: s.center_id, seq: Number(s.seq), split: Boolean(s.split) }));
  const splitStep = splitStepOf(unitSteps);
  // מעבר החיתוך שבו הכמות תוכפל: כמו במשטח, מסומן בפקע המשטח, שלא יתחלף כשהניתוב שלה קצר יותר
  const cutStep = cutStepOf(steps.map((s) => ({ id: s.id, centerId: s.center_id, seq: Number(s.seq), cutMult: Boolean(s.cut_mult) })));
  const where = new Map([[stay.centerId, wo.id]]);
  // תחנה שרשום שעומדת בה 0: אין לה משטח, והיא ממתינה בניתוב של הפקע
  const waiting = shares.slice(1).map((s) => s.stepId);
  let qtyNow = Number(wo.qty);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const step = steps.find((s) => s.id === part.stepId)!;
    const snap = await captureSnap(member.plantId, wo.id, tx);
    const destId = crypto.randomUUID();
    const n = await nextSubNo(tx, member.plantId, wo.id, wo.wo_no);
    const destNo = palletNo(wo.wo_no, n);
    snap.qty = qtyNow;
    snap.grossQty = Number(wo.gross_qty);
    snap.palletChildId = destId;
    // כמו בפקע משטח: גיליונות רק עד הפיצול
    const inSheets = Boolean(wo.qty_in_sheets) && (!splitStep || Number(step.seq) <= splitStep.seq);
    await tx`
      insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by, sheet_ups, comb_code, qty_in_sheets, sheet_cut, cut_step_id, after_route, due_date)
      values (${destId}, ${member.plantId}, ${destNo}, ${wo.order_id}, ${part.qty}, ${part.qty}, ${wo.job_type}, ${wo.wo_no}, 'released', ${member.userId}, ${wo.sheet_ups}, ${wo.comb_code},
              ${inSheets}, ${wo.sheet_cut}, ${wo.cut_step_id}, ${wo.after_route ?? ""}, ${wo.due_date}::date)
    `;
    const rest = steps.filter((s) => Number(s.seq) >= Number(step.seq));
    for (let r = 0; r < rest.length; r++) {
      await tx`
        insert into route_steps (id, work_order_id, seq, center_id, status, queue_pos, split, rework, cut_mult)
        values (${crypto.randomUUID()}, ${destId}, ${r + 1}, ${rest[r]!.center_id}, ${r === 0 ? "active" : "pending"}, ${r === 0 ? rest[r]!.queue_pos : null}, ${Boolean(rest[r]!.split)}, ${Boolean(rest[r]!.rework)}, ${Boolean(rest[r]!.cut_mult) || (rest[r]!.id === cutStep?.id && !wo.cut_step_id)})
      `;
    }
    await tx`
      insert into pallets (id, plant_id, source_wo_id, dest_wo_id, pallet_no, qty, from_center, to_center, kind, copies, with_logo, operator_name, machine_name, printer_name, customer, order_no, item_code, description, wo_no, dest_wo_no, own_qty)
      values (${crypto.randomUUID()}, ${member.plantId}, ${wo.id}, ${destId}, ${String(n)}, ${part.qty}, ${stay.centerId}, ${part.centerId}, 'split', 1, true, ${member.displayName}, '', '',
              ${wo.customer}, ${wo.order_no}, ${wo.item_code}, ${wo.description}, ${wo.wo_no}, ${destNo}, ${part.qty})
    `;
    if (i === 0) await tx`update route_steps set status = 'pending' where work_order_id = ${wo.id} and id in (select jsonb_array_elements_text(${JSON.stringify(waiting)}::jsonb))`;
    const last = i === parts.length - 1;
    if (last) {
      // מה שעבר בישנה הלאה מתחנה שנסגרה: לא על המשטח, אבל גם לא בתחנה הראשונה
      const passed = qtyNow - part.qty - stay.qty;
      if (passed > 0) snap.passedOn = passed;
    }
    qtyNow = last ? stay.qty : Math.max(0, qtyNow - part.qty);
    await tx`update work_orders set qty = ${qtyNow} where id = ${wo.id}`;
    // לא נשאר כלום בתחנה הראשונה ואף אחד לא עובד עליה: בלי שורה של 0, כמו משטח שלוקח את כל היתרה
    if (last && qtyNow === 0) {
      const working = await tx<{ id: string }>`select id from runs where work_order_id = ${wo.id} and phase in ('setup', 'run') limit 1`;
      if (!working[0]) {
        await tx`update route_steps set status = 'done' where id = ${stay.stepId}`;
        await tx`update work_orders set status = 'done' where id = ${wo.id}`;
      }
    }
    const unit = stepUnit({ steps: unitSteps, perSheet: Number(wo.per_sheet) || 1, partCount: 0, sheetUps: 0, qtyInSheets: Boolean(wo.qty_in_sheets) }, Number(step.seq)) === "sheets" ? "גל׳" : "יח׳";
    await writeMovement(
      member.plantId,
      wo.id,
      member.userId,
      "pallet",
      `משטח ${n} · דווח ${part.qty} ${unit} אל ${centerName(part.centerId)} · ${destNo} · ${SPLIT_MARK} ב${centerName(stay.centerId)} ${stay.qty.toLocaleString("he-IL")}, ב${centerName(part.centerId)} ${part.qty.toLocaleString("he-IL")}`,
      snap,
      tx,
    );
    where.set(part.centerId, destId);
  }
  return where;
}

/** המשטח של הפקע שעומד בתחנה הזו: שורה ישנה בתור או מסך ישן, אחרי שהפקע כבר פוצלה */
async function palletAt(sql: Sql, plantId: string, woId: string, center: string): Promise<string> {
  const mine = await sql<{ id: string }>`
    select w.id from pallets p
    join work_orders w on w.id = p.dest_wo_id and w.status = 'released'
    join route_steps s on s.work_order_id = w.id and s.status = 'active' and s.center_id = ${center}
    where p.source_wo_id = ${woId} and p.plant_id = ${plantId} and p.kind = 'split'
    order by p.created_at limit 1
  `;
  return mine[0]?.id ?? "";
}

/**
 * כניסה למסך התחנה. center: התחנה שנכנסים ממנה (מהתור); בלי — לפי המכונות של העובד.
 * מחזיר את הפקע שעומדת בתחנה הזו, אם היא לא זו שביקשו ("" = אותה פקע).
 */
export async function openAtStation(member: Member, woId: string, center: string): Promise<string> {
  const sql = await getSql();
  const activeOf = () => sql<{ center_id: string }>`
    select s.center_id from route_steps s join work_orders w on w.id = s.work_order_id
    where w.id = ${woId} and w.plant_id = ${member.plantId} and s.status = 'active' order by s.seq
  `;
  const active = await activeOf();
  const hasMachine = (centerId: string) => member.machines.some((m) => m.centerId === centerId);
  if (active.length > 1) {
    if (member.role === "operator" ? !active.some((s) => hasMachine(s.center_id)) : salesOnly(member)) return "";
    // בתחנה ובמשלוח (רוב המקרים): אין מה לפצל, ובלי לנעול את הפקע
    if (!(await sharesFor(sql, member.plantId, [woId])).has(woId)) return "";
    const undone = await sql<{ id: string }>`
      select id from movements where work_order_id = ${woId} and kind = 'pallet' and undone_at is not null and summary like ${`%${SPLIT_MARK}%`} limit 1
    `;
    if (undone[0]) return "";
    const where = await withTransaction((tx) => splitSeveral(tx, member, woId));
    if (where) {
      const target = center ? where.get(center) : member.role === "operator" ? [...where].find(([c]) => hasMachine(c))?.[1] : "";
      return target && target !== woId ? target : "";
    }
    // מסך אחר פיצל בדיוק עכשיו: מגיעים לחלק של התחנה הזו כמו שורה ישנה
    if (!center) return "";
    const now = await activeOf();
    return now.some((s) => s.center_id === center) ? "" : palletAt(sql, member.plantId, woId, center);
  }
  // הפקע כבר פוצלה, והחלק של התחנה הזו הוא משטח. התחנה הראשונה נסגרה כשלא נשאר בה כלום
  if (center && (!active[0] || active[0].center_id !== center)) return palletAt(sql, member.plantId, woId, center);
  return "";
}
