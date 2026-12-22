/**
 * בדיקה ותיקון של פקעות שכבר יובאו מהמערכת הישנה ולא הוכפלו (בעלים 29.10.2026, 245365 — ישנה 191589: 3,600 גיליונות × 6
 * נשארו 3,600 בהדבקה): פקע שהשטאנץ (או החיתוך) שלה נסגר בישנה, והכמות שלה עוד בגיליונות. גם פקע שכבר נערכה בחדשה (מנותקת
 * מהסנכרון) — היא לא תתוקן מהסנכרון. המשטחים (תת־פק״עות) שנפתחו ממנה בחדשה — באותו יחס.
 *
 * • findUnitFixes: מה יתוקן — לכל פקע: הכמות עכשיו ← אחרי התיקון, למה, ואילו משטחים. בלי לכתוב.
 * • applyUnitFixes: התיקון, עם תנועת "כמות" בכל פקע (הצילום שומר את הכמות הקודמת — אפשר לבטל), בלי לנתק מהסנכרון.
 * החשבון — src/modules/legacy/rules/units.ts (אותו כמו בסיום שלב ובסנכרון).
 */
import { withTransaction, type Sql } from "@/lib/db";
import { captureSnap, writeMovement } from "@/lib/mes/api/movements";
import { SPLIT_CENTER } from "@/lib/mes/rules/rework";
import { comboChildUnits, unitsAfterClosed, type UnitsStep } from "@/modules/legacy/rules/units";

export type UnitFixPallet = { woId: string; woNo: string; qty: number; newQty: number };
export type UnitFix = {
  woId: string;
  woNo: string;
  legacyNo: string;
  customer: string;
  itemCode: string;
  station: string;
  qty: number;
  newQty: number;
  why: string;
  pallets: UnitFixPallet[];
  /** לשימוש פנימי בתיקון */
  gross: number;
  newGross: number;
  cutStepId: string | null;
  factor: number;
  /** עוד מתעדכנת מהישנה: הערכים נקבעים בדיוק לחשבון (גם סימון החיתוך) */
  synced: boolean;
  oldCutStepId: string | null;
};

const he = (n: number) => n.toLocaleString("he-IL");

async function stepsOf(sql: Sql, plantId: string, woId: string): Promise<UnitsStep[]> {
  return (
    await sql<{ id: string; center_id: string; seq: number; status: string; split: boolean; cut_mult: boolean }>`
      select s.id, s.center_id, s.seq, s.status, s.split, s.cut_mult from route_steps s join work_orders w on w.id = s.work_order_id
      where s.work_order_id = ${woId} and w.plant_id = ${plantId}
    `
  ).map((s) => ({ id: s.id, centerId: s.center_id, seq: Number(s.seq), status: s.status, split: Boolean(s.split), cutMult: Boolean(s.cut_mult) }));
}

/** השטאנץ כבר הפך את הפקע ליחידות בחדשה: finishStep רושם "פיצול ליחידות", וגם התיקון כאן (תנועת "כמות") */
async function splitDoneHere(sql: Sql, plantId: string, woId: string): Promise<boolean> {
  const n = (await sql<{ n: number }>`
    select count(*)::int as n from movements
    where plant_id = ${plantId} and work_order_id = ${woId} and kind in ('finish', 'qty') and summary like '%פיצול ליחידות%'
  `)[0];
  return Number(n?.n) > 0;
}

export async function findUnitFixes(sql: Sql, plantId: string): Promise<UnitFix[]> {
  const jobs = await sql<{
    id: string;
    wo_no: string;
    legacy_no: string;
    qty: number;
    gross_qty: number;
    qty_in_sheets: boolean;
    sheet_cut: number;
    cut_step_id: string | null;
    per_sheet: number;
    customer: string;
    item_code: string;
    station: string | null;
    legacy_sync: boolean;
    qty_for_wo: number;
    order_gross: number;
  }>`
    select w.id, w.wo_no, w.legacy_no, w.qty, w.gross_qty, w.qty_in_sheets, w.sheet_cut, w.cut_step_id, o.per_sheet, o.customer, o.item_code,
           w.legacy_sync, o.qty_for_wo, o.gross_qty as order_gross,
           (select coalesce(st.name, s.center_id) from route_steps s left join plant_stages st on st.plant_id = w.plant_id and st.id = s.center_id
             where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) as station
    from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and coalesce(w.legacy_no, '') <> '' and w.status <> 'cancelled' and w.wo_no not like '%/%'
      and w.qty_in_sheets and (o.per_sheet > 1 or w.sheet_cut > 1)
      and not exists (select 1 from wo_parts p where p.parent_wo_id = w.id)
    order by w.wo_no
  `;
  const fixes: UnitFix[] = [];
  for (const job of jobs) {
    const steps = await stepsOf(sql, plantId, job.id);
    const common = { perSheet: Number(job.per_sheet) || 1, sheetCut: Number(job.sheet_cut) || 1, parts: 0, qtyInSheets: true, steps };
    // עוד מתעדכנת מהישנה: הכמות צריכה להיות בדיוק החשבון מהכמות של הישנה (סנכרון חוזר עושה אותו) — אף פעם לא פעמיים.
    // נערכה בחדשה: מה שעוד לא הוכפל (החיתוך — cut_step_id; השטאנץ — "פיצול ליחידות"), על הכמות של עכשיו
    const synced = Boolean(job.legacy_sync);
    // נערכה בחדשה וכמותה כבר מעל הגיליונות שיובאו — כבר תוקנה (ביד, למשל 245365 ל־21,600, או ברצפה). לא נוגעים: אחרת ×6 שוב
    if (!synced && Number(job.qty) > Number(job.qty_for_wo)) continue;
    const res = synced
      ? unitsAfterClosed({ ...common, qty: Number(job.qty_for_wo), gross: Number(job.order_gross) || Number(job.qty_for_wo) })
      : unitsAfterClosed({ ...common, qty: Number(job.qty), gross: Number(job.gross_qty) || Number(job.qty), cutApplied: Boolean(job.cut_step_id), splitApplied: await splitDoneHere(sql, plantId, job.id) });
    if (synced ? res.qty === Number(job.qty) && (res.cutStepId ?? null) === (job.cut_step_id ?? null) : !res.cut && !res.split) continue;
    // פקע של 0 — אין מה להכפיל (1.11: 1001107 הופיעה "0 → 0")
    if (res.qty === 0 && Number(job.qty) === 0) continue;
    const why = [
      res.cut ? `החיתוך נסגר בישנה: × ${he(Number(job.sheet_cut))}` : "",
      res.split ? `השטאנץ נסגר בישנה — פיצול ליחידות: גיליונות × ${he(Number(job.per_sheet) / (res.cut || job.cut_step_id ? Number(job.sheet_cut) || 1 : 1))} יח׳ במבלט` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const subs = synced
      ? []
      : await sql<{ id: string; wo_no: string; qty: number }>`
          select id, wo_no, qty from work_orders
          where plant_id = ${plantId} and wo_no like ${`${job.wo_no}/%`} and status <> 'cancelled'
          order by wo_no
        `;
    const pallets: UnitFixPallet[] = [];
    for (const sub of subs) {
      // משטח שכבר תוקן (כמותו מעל הגיליונות שיובאו) או שהשטאנץ שלו הסתיים כאן — לא נוגעים
      if (Number(sub.qty) > Number(job.qty_for_wo) || (await splitDoneHere(sql, plantId, sub.id))) continue;
      pallets.push({ woId: sub.id, woNo: sub.wo_no, qty: Number(sub.qty), newQty: Math.round(Number(sub.qty) * res.factor) });
    }
    fixes.push({
      woId: job.id,
      woNo: job.wo_no,
      legacyNo: job.legacy_no,
      customer: job.customer,
      itemCode: job.item_code,
      station: job.station ?? "",
      qty: Number(job.qty),
      newQty: res.qty,
      why,
      pallets,
      gross: Number(job.gross_qty) || Number(job.qty),
      newGross: res.gross,
      cutStepId: res.cutStepId,
      factor: res.factor,
      synced,
      oldCutStepId: job.cut_step_id ?? null,
    });
  }
  return fixes;
}

export type ComboFix = { woId: string; woNo: string; legacyNo: string; parentNo: string; customer: string; itemCode: string; station: string; qty: number; newQty: number; why: string; orderId: string };

/**
 * בנים של גיליון C מהישנה עם כמות שלא יכולה לצאת מהגיליון (src/modules/legacy/rules/units.ts comboChildUnits). פקע שעוד מתעדכנת מהישנה, או שנותקה בלי
 * עבודה כאן (192014: שינוי תאריך מנתק; הדיווחים שהגיעו מהישנה, runs של lgr-, לא נחשבים). כשיש כאן דיווח או משטח, הכמות היא כבר מה שנשאר אחריהם. ברשימה — רק פקעות פתוחות: פקע שנסגרה מזמן
 * היא היסטוריה (2.11: 141 פקעות ישנות הסתירו את שתי הפתוחות). parentId — גיליון אחד (בסנכרון).
 */
export async function findComboFixes(sql: Sql, plantId: string, parentId = ""): Promise<ComboFix[]> {
  const rows = await sql<{
    id: string; wo_no: string; legacy_no: string; qty: number; order_id: string; ups: number; parent_no: string; sheets: number; sheet_ups: number; sheet_cut: number;
    parts_ups: number; good: number; customer: string; item_code: string; station: string | null;
  }>`
    select cw.id, cw.wo_no, cw.legacy_no, cw.qty, cw.order_id, p.ups, pw.wo_no as parent_no, least(pw.qty, po.qty_for_wo) as sheets, pw.sheet_ups, pw.sheet_cut,
           (select coalesce(sum(x.ups), 0) from wo_parts x where x.parent_wo_id = pw.id) as parts_ups,
           (select coalesce(sum(r.good_qty), 0) from runs r join route_steps s on s.id = r.step_id where r.work_order_id = pw.id and s.center_id = ${SPLIT_CENTER}) as good,
           o.customer, o.item_code,
           (select coalesce(st.name, s.center_id) from route_steps s left join plant_stages st on st.plant_id = cw.plant_id and st.id = s.center_id
             where s.work_order_id = cw.id and s.status = 'active' order by s.seq limit 1) as station
    from wo_parts p
    join work_orders pw on pw.id = p.parent_wo_id
    join orders po on po.id = pw.order_id
    join work_orders cw on cw.id = p.child_wo_id
    join orders o on o.id = cw.order_id
    where p.plant_id = ${plantId} and (${parentId} = '' or p.parent_wo_id = ${parentId})
      and coalesce(cw.legacy_no, '') <> '' and cw.status <> 'cancelled' and (${parentId} <> '' or cw.status <> 'done')
      and (cw.legacy_sync or (not exists (select 1 from runs r where r.work_order_id = cw.id and r.id not like 'lgr-%')
                              and not exists (select 1 from pallets pl where pl.source_wo_id = cw.id or pl.dest_wo_id = cw.id)))
      and exists (select 1 from route_steps s where s.work_order_id = pw.id and s.center_id = ${SPLIT_CENTER})
      and not exists (select 1 from route_steps s where s.work_order_id = pw.id and s.center_id = ${SPLIT_CENTER} and s.status <> 'done')
    order by cw.wo_no
  `;
  const fixes: ComboFix[] = [];
  for (const r of rows) {
    const newQty = comboChildUnits({
      qty: Number(r.qty),
      sheets: Number(r.sheets),
      good: Number(r.good),
      ups: Number(r.ups),
      partsUps: Number(r.parts_ups),
      sheetUps: Number(r.sheet_ups),
      sheetCut: Number(r.sheet_cut) || 1,
    });
    if (newQty === null) continue;
    fixes.push({
      woId: r.id,
      woNo: r.wo_no,
      legacyNo: r.legacy_no,
      parentNo: r.parent_no,
      customer: r.customer,
      itemCode: r.item_code,
      station: r.station ?? "",
      qty: Number(r.qty),
      newQty,
      why: `גיליון ${r.parent_no}: ${he(Number(r.sheets))} גיליונות, ${he(Number(r.ups))} מקומות לפקע הזו. בישנה רשום ${he(Number(r.qty))} יח׳, יותר ממה שיכול לצאת מהגיליון`,
      orderId: r.order_id,
    });
  }
  return fixes;
}

/** הכמות לפי הגיליון, והכמות של הישנה נשמרת בתנועה (מזהה קבוע: סנכרון חוזר מעדכן ולא מכפיל; מסך ההשוואה לא מציג אותה כפער). הטרנזקציה מסומנת כסנכרון, כך שהפקע לא מתנתקת */
export async function applyComboFix(sql: Sql, plantId: string, actorId: string, fix: ComboFix): Promise<void> {
  await sql`update work_orders set qty = ${fix.newQty}, gross_qty = ${fix.newQty} where id = ${fix.woId} and plant_id = ${plantId}`;
  await sql`update orders set qty_for_wo = ${fix.newQty}, gross_qty = ${fix.newQty} where id = ${fix.orderId} and plant_id = ${plantId}`;
  await sql`update wo_parts set qty = ${fix.newQty} where child_wo_id = ${fix.woId} and plant_id = ${plantId}`;
  const summary = `כמות לפי הגיליון: ${he(fix.newQty)} יח׳ · ${fix.why}`;
  await sql`
    insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
    values (${`lgq-${fix.woId}`}, ${plantId}, ${fix.woId}, 'legacy', ${summary}, ${actorId}, ${JSON.stringify({ oldQty: fix.qty })})
    on conflict (id) do update set summary = excluded.summary, snapshot = excluded.snapshot
  `;
}

export async function applyComboFixes(plantId: string, actorId: string, woIds: string[] | null): Promise<number> {
  return withTransaction(async (sql) => {
    await sql`select set_config('nativ.legacy_sync', 'on', true)`;
    const fixes = (await findComboFixes(sql, plantId)).filter((f) => !woIds || woIds.includes(f.woId));
    for (const fix of fixes) await applyComboFix(sql, plantId, actorId, fix);
    return fixes.length;
  });
}

/** התיקון: פקע ומשטחים, תנועת "כמות" עם הצילום (הכמות הקודמת), בלי לנתק פקע שעוד מתעדכנת מהישנה */
export async function applyUnitFixes(plantId: string, actorId: string, woIds: string[] | null): Promise<{ jobs: number; pallets: number }> {
  return withTransaction(async (sql) => {
    await sql`select set_config('nativ.legacy_sync', 'on', true)`;
    const fixes = (await findUnitFixes(sql, plantId)).filter((f) => !woIds || woIds.includes(f.woId));
    let pallets = 0;
    for (const fix of fixes) {
      const snap = { ...(await captureSnap(plantId, fix.woId, sql)), qty: fix.qty, grossQty: fix.gross, ...(fix.cutStepId || fix.synced ? { cutStepId: fix.oldCutStepId } : {}) };
      await sql`update work_orders set qty = ${fix.newQty}, gross_qty = ${fix.newGross} where id = ${fix.woId} and plant_id = ${plantId}`;
      if (fix.cutStepId || fix.synced) await sql`update work_orders set cut_step_id = ${fix.cutStepId} where id = ${fix.woId} and plant_id = ${plantId}`;
      await writeMovement(plantId, fix.woId, actorId, "qty", `תיקון כמות מהמערכת הישנה (${fix.legacyNo}): ${fix.why} · ${he(fix.qty)} → ${he(fix.newQty)}`, snap, sql);
      for (const pal of fix.pallets) {
        const sub = (await sql<{ gross_qty: number; qty_in_sheets: boolean }>`select gross_qty, qty_in_sheets from work_orders where id = ${pal.woId} and plant_id = ${plantId}`)[0];
        const gross = Number(sub?.gross_qty) || pal.qty;
        const palSnap = { ...(await captureSnap(plantId, pal.woId, sql)), qty: pal.qty, grossQty: gross, ...(fix.cutStepId && sub?.qty_in_sheets ? { cutStepId: null } : {}) };
        await sql`update work_orders set qty = ${pal.newQty}, gross_qty = ${Math.round(gross * fix.factor)} where id = ${pal.woId} and plant_id = ${plantId}`;
        if (fix.cutStepId && sub?.qty_in_sheets) await sql`update work_orders set cut_step_id = ${fix.cutStepId} where id = ${pal.woId} and plant_id = ${plantId}`;
        await writeMovement(plantId, pal.woId, actorId, "qty", `תיקון כמות מהמערכת הישנה (משטח של ${fix.woNo}): ${fix.why} · ${he(pal.qty)} → ${he(pal.newQty)}`, palSnap, sql);
        pallets += 1;
      }
    }
    return { jobs: fixes.length, pallets };
  });
}

/**
 * תיקון שהכפיל פעמיים (29.10.2026, 245365: 21,600 שתוקנו ביד → 129,600): תנועת "תיקון כמות מהמערכת הישנה" שלא בוטלה, שהכמות
 * לפניה כבר הייתה מעל הגיליונות שיובאו. החזרה — לכמות שלפני התיקון, והתנועה מסומנת "בוטלה".
 */
export type UnitDouble = { woId: string; woNo: string; moveId: string; qty: number; backTo: number; backGross: number; cutStepId: string | null | undefined };

export async function findDoubleFixes(sql: Sql, plantId: string): Promise<UnitDouble[]> {
  const rows = await sql<{ move_id: string; wo_id: string; wo_no: string; qty: number; gross_qty: number; summary: string; snapshot: string | WoSnapLike; qty_for_wo: number }>`
    select m.id as move_id, w.id as wo_id, w.wo_no, w.qty, w.gross_qty, m.summary, m.snapshot, o.qty_for_wo
    from movements m join work_orders w on w.id = m.work_order_id join orders o on o.id = w.order_id
    where m.plant_id = ${plantId} and m.kind = 'qty' and m.undone_at is null and m.summary like 'תיקון כמות מהמערכת הישנה%'
    order by w.wo_no
  `;
  const out: UnitDouble[] = [];
  for (const r of rows) {
    const snap = (typeof r.snapshot === "string" ? JSON.parse(r.snapshot) : r.snapshot) as WoSnapLike;
    const before = Number(snap.qty);
    if (!(before > Number(r.qty_for_wo))) continue;
    // מה שהתיקון הוסיף ("21,600 → 129,600" בסוף הרישום): מורידים רק את התוספת — משטח שנלקח אחרי התיקון (245365/1: 14,000) נשאר
    const m = /([\d,]+)\s*→\s*([\d,]+)\s*$/.exec(r.summary);
    const after = m ? Number(m[2]!.replace(/,/g, "")) : NaN;
    if (!(after > before)) continue;
    const added = after - before;
    const backTo = Number(r.qty) - added;
    if (backTo < 0) continue;
    const factor = after / before;
    const beforeGross = Number(snap.grossQty) || before;
    const backGross = Math.max(backTo, Number(r.gross_qty) - Math.round(beforeGross * factor - beforeGross));
    out.push({ woId: r.wo_id, woNo: r.wo_no, moveId: r.move_id, qty: Number(r.qty), backTo, backGross, cutStepId: snap.cutStepId });
  }
  return out;
}
type WoSnapLike = { qty?: number; grossQty?: number; cutStepId?: string | null };

export async function revertDoubleFixes(plantId: string, actorId: string): Promise<number> {
  return withTransaction(async (sql) => {
    await sql`select set_config('nativ.legacy_sync', 'on', true)`;
    const doubles = await findDoubleFixes(sql, plantId);
    for (const d of doubles) {
      const mark = await sql<{ id: string }>`update movements set undone_at = now(), undone_by = ${actorId} where id = ${d.moveId} and plant_id = ${plantId} and undone_at is null returning id`;
      if (!mark[0]) continue;
      const snap = { ...(await captureSnap(plantId, d.woId, sql)), qty: d.qty };
      await sql`update work_orders set qty = ${d.backTo}, gross_qty = ${d.backGross} where id = ${d.woId} and plant_id = ${plantId}`;
      if (d.cutStepId !== undefined) await sql`update work_orders set cut_step_id = ${d.cutStepId} where id = ${d.woId} and plant_id = ${plantId}`;
      await writeMovement(plantId, d.woId, actorId, "undo", `בוטל תיקון כמות כפול (הכמות כבר תוקנה לפניו): ${he(d.qty)} → ${he(d.backTo)}`, snap, sql);
    }
    return doubles.length;
  });
}
