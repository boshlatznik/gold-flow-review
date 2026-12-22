/**
 * יח׳ במבלט בפקע מאוחדת (קומבינציה): סך המקומות בגיליון, מחולק בין החלקים לפי ההרכב (comboForUnits).
 * מקום אחד לחישוב — שורת השחרור (הקלדה) וההעתקה מפקע קיימת (מה שהיה במקור) עוברים כאן, כדי שהמספר יהיה אותו מספר
 * בשורת השחרור, בכרטיס ובמתכנן הגיליון.
 *
 * לא עושה: לא משנה את כמות ההזמנה; לא משבץ לפריסות (applySlotPlan).
 */
import type { Sql } from "@/lib/db";
import { comboForUnits, oneItem, plannedUnits, placesForCut, type ComboPart } from "@/lib/mes/rules/release-qty";
import { withTransaction } from "@/lib/db";
import { MesError } from "./core";
import { captureSnap, writeMovement } from "./movements";

/** minSheets — לפחות כך גיליונות (הכמות שהוקלדה בשורת השחרור); 0 — לפי ההזמנה בלבד */
export async function applyComboUnits(tx: Sql, woId: string, perSheet: number, minSheets: number): Promise<{ sheets: number; ups: number[] }> {
  const rows = await tx<{ id: string; ups: number; ordered: number; qty: number; label: string; child_wo_id: string | null; item_code: string; lot: string }>`
    select p.id, p.ups, p.qty, p.item_code, coalesce(po.lot, '') as lot, po.qty_ordered as ordered, coalesce(cw.wo_no, p.item_code) as label, p.child_wo_id
    from wo_parts p join orders po on po.id = p.order_id left join work_orders cw on cw.id = p.child_wo_id
    where p.parent_wo_id = ${woId} order by p.item_code
  `;
  const plan = (await tx<{ sheet_plan: string; sheet_ups: number }>`select sheet_plan, sheet_ups from work_orders where id = ${woId}`)[0];
  // פריט זהה: הבסיס הוא מה שתוכנן לכל פקע, לא הכמות שנשמרה בחלק (שכבר כוללת עודף עיגול — COMB/0084)
  const planned = plannedUnits(plan?.sheet_plan);
  const parts: ComboPart[] = rows.map((r) => ({ label: r.label, ordered: Number(r.ordered), qty: planned.get(r.label.toUpperCase()) ?? 0, ups: Number(r.ups), item: r.item_code, role: r.lot }));
  const result = comboForUnits(parts, perSheet, minSheets);
  if (!result.ok) throw new MesError(result.error);
  // ריקים בתכנון הגיליון (אם יש) גדלים באותו יחס, כדי שהפריסה תישאר נכונה
  let empty = 0;
  // פריט אחד (אותו מק״ט, כמה תאריכים): אין שיבוץ מקומות בין השורות — בלי תכנון גיליון
  // פריט זהה מהמתכנן: נשאר רק מה שתוכנן לכל פקע (sameItem / dates) — בלי פריסה
  let sheetPlan = oneItem(parts) ? keepPlanned(plan?.sheet_plan) : (plan?.sheet_plan ?? "");
  if (sheetPlan) {
    try {
      const old = JSON.parse(sheetPlan) as { slots?: number; empty?: number; layout?: { typeId: string; label: string }[] };
      const oldUnits = parts.reduce((n, p) => n + p.ups, 0);
      empty = Math.round(((old.empty ?? 0) * perSheet) / Math.max(1, oldUnits));
      const layout: { slot: number; typeId: string; label: string; qty: number }[] = [];
      rows.forEach((r, i) => {
        for (let k = 0; k < result.ups[i]!; k++) layout.push({ slot: layout.length + 1, typeId: r.child_wo_id ?? r.id, label: r.label, qty: result.sheets });
      });
      for (let k = 0; k < empty; k++) layout.push({ slot: layout.length + 1, typeId: "", label: "ריק", qty: 0 });
      sheetPlan = JSON.stringify({
        ...old,
        slots: perSheet + empty,
        sheets: result.sheets,
        empty,
        layout,
        leftovers: rows.map((r, i) => ({ woNo: r.label, qty: result.leftover[i]! })).filter((x) => x.qty > 0),
        excess: rows.map((r, i) => ({ woNo: r.label, qty: result.excess[i]! })).filter((x) => x.qty > 0),
      });
    } catch {
      sheetPlan = plan?.sheet_plan ?? "";
    }
  }
  await tx`
    update work_orders set qty = ${result.sheets}, gross_qty = ${result.sheets}, sheet_ups = ${perSheet + empty}, sheet_plan = ${sheetPlan}, units_open = false
    where id = ${woId}
  `;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    await tx`update wo_parts set ups = ${result.ups[i]!}, qty = ${result.produced[i]!} where id = ${r.id}`;
    // פקע הבן עדיין לא עבדה (ממתינה לפיצול): הכמות שלה היא מה שייצא מהגיליון
    if (r.child_wo_id) {
      await tx`update work_orders set qty = ${result.produced[i]!}, gross_qty = ${result.produced[i]!} where id = ${r.child_wo_id} and status in ('held', 'draft')`;
    }
  }
  return { sheets: result.sheets, ups: result.ups };
}

/** מתכנון "פריט זהה" נשאר רק מה שתוכנן לכל פקע — הבסיס לחישוב הבא */
function keepPlanned(sheetPlan: string | undefined): string {
  try {
    const o = JSON.parse(String(sheetPlan || "{}")) as { sameItem?: boolean; item?: string; due?: string; dates?: unknown[] };
    return o?.sameItem && Array.isArray(o.dates) ? JSON.stringify({ sameItem: true, item: o.item ?? "", due: o.due ?? "", dates: o.dates }) : "";
  } catch {
    return "";
  }
}

/**
 * טיוטת "פריט זהה" (אותו מק״ט בכמה תאריכים) שהגיליונות שלה לא תואמים לחלקים — מתוקנת כשמסך השחרור נטען, כמו שמירת השורה:
 * גיליונות = ⌈סה״כ כמות הייצור ÷ יח׳ בגיליון⌉, ויח׳ בגיליון = מבלט × חיתוך, תמיד שלם (placesForCut).
 * 192752+ (29.11): נשמרה 1,500 במקום 3,000 (גיליונות נספרו כיחידות). COMB/0084: 3 מקומות בחיתוך 2 (1.5 במבלט) ועודף עיגול
 * שנספר שוב (3,298 = 2,500 + 798) → 6 מקומות, 1,667 גיליונות. רק טיוטה, ותנועת "תיקון" עם מה שהיה.
 */
export async function alignOneItemDrafts(sql: Sql, plantId: string): Promise<number> {
  const heads = await sql<{ id: string; qty: number; sheet_ups: number; sheet_cut: number | null; sheet_plan: string }>`
    select w.id, w.qty, w.sheet_ups, w.sheet_cut, coalesce(w.sheet_plan, '') as sheet_plan from work_orders w
    where w.plant_id = ${plantId} and w.status = 'draft' and coalesce(w.sheet_ups, 0) > 0 and not coalesce(w.units_open, false)
      and (select count(*) from wo_parts p where p.parent_wo_id = w.id) > 1
      and (select count(distinct upper(trim(p.item_code))) from wo_parts p where p.parent_wo_id = w.id) = 1
  `;
  let fixed = 0;
  for (const head of heads) {
    const rows = await sql<{ ordered: number; item_code: string; lot: string; ups: number; label: string }>`
      select po.qty_ordered as ordered, p.item_code, coalesce(po.lot, '') as lot, p.ups, coalesce(cw.wo_no, p.item_code) as label
      from wo_parts p join orders po on po.id = p.order_id left join work_orders cw on cw.id = p.child_wo_id where p.parent_wo_id = ${head.id}
    `;
    const planned = plannedUnits(head.sheet_plan);
    const parts: ComboPart[] = rows.map((r) => ({ label: r.label, ordered: Number(r.ordered), qty: planned.get(r.label.toUpperCase()) ?? 0, ups: Number(r.ups), item: r.item_code, role: r.lot }));
    if (!oneItem(parts)) continue;
    const ups = placesForCut(Number(head.sheet_ups), Number(head.sheet_cut) || 1);
    const need = comboForUnits(parts, ups, 0);
    if (!need.ok || (Number(head.qty) === need.sheets && ups === Number(head.sheet_ups))) continue;
    await withTransaction(async (tx) => {
      const snap = await captureSnap(plantId, head.id, tx);
      const done = await applyComboUnits(tx, head.id, ups, 0);
      const units = need.produced.reduce((a, b) => a + b, 0);
      const cut = Math.max(1, Number(head.sheet_cut) || 1);
      await writeMovement(
        plantId, head.id, "system", "fix",
        `תיקון גיליונות (פריט זהה): ${Number(head.qty).toLocaleString("he-IL")} → ${done.sheets.toLocaleString("he-IL")} גיליונות · ${units.toLocaleString("he-IL")} יח׳ ÷ ${ups} בגיליון` +
          (ups !== Number(head.sheet_ups) ? ` (${ups / cut} במבלט × חיתוך ${cut}; היה ${Number(head.sheet_ups)})` : ""),
        snap, tx,
      );
    });
    fixed++;
  }
  return fixed;
}
