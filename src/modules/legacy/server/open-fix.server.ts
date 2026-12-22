/**
 * פקעות שנפתחו כאן משורה של מסך הפתיחה בישנה (הזמנה lgo-…, פקע בלי legacy_no). עד 2.11.2026 (בעלים, 193349: "לאחר קישור לפקע קיימת
 * נעלמו כל ההוראות") העדכון מהישנה דרס בכל ריצה את ההזמנה שלהן: המאפיינים, ההערות, המפרט, יח׳ במבלט והכמויות. הסנכרון כבר לא נוגע בהן.
 *
 * • findOpenFixes: מה שנדרס ואיך ישוחזר, בלי לכתוב.
 * • applyOpenFixes: מהפקע המקושרת — מה שההעתקה כתבה (copyExistingJob), ואחריו, לפי הסדר, השינויים שנעשו כאן (התנועות).
 *   יח׳ במבלט, כמויות ההזמנה וסימון "בגיליונות" — כמו בפקע. מזהה תנועה קבוע: פקע משוחזרת פעם אחת.
 */
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { LEGACY_STANDALONE } from "@/lib/mes/legacy/mapping";
import { parseSpec, type OrderSpec } from "@/lib/mes/catalog";
import { captureSnap } from "@/lib/mes/api/movements";
import { PRODUCT_SPEC } from "@/lib/mes/api/copy";
import { plantTraitFields } from "@/lib/mes/api/trait-fields";
import { traitMoveValues } from "@/lib/mes/rules/trait-move";
import { applyTraits, seedTraits, type TraitFieldMap } from "@/lib/mes/traits";

export type OpenFix = {
  woId: string;
  woNo: string;
  status: string;
  station: string;
  customer: string;
  itemCode: string;
  /** הפקע המקושרת; ריק — רק מה שבתנועות */
  source: string;
  /** כמה מאפיינים יש לה עכשיו, וכמה אחרי השחזור */
  filled: number;
  newFilled: number;
  perSheet: number;
  newPerSheet: number;
  /** שינויים שנעשו כאן וחוזרים מהתנועות */
  edits: number;
  /** כבר עברה שטאנץ עם יח׳ במבלט שגויות: הכמות שלה לבדיקה */
  warning: string;
  // לשימוש פנימי בשחזור
  orderId: string;
  spec: string;
  traits: string;
  notes: string | null;
  qty: number;
  gross: number;
  inSheets: boolean;
  due: string | null;
};

type Saved = Record<string, Record<string, string>>;

function readSaved(raw: string | null | undefined): Saved {
  try {
    const parsed = JSON.parse(raw || "{}") as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Saved) : {};
  } catch {
    return {};
  }
}

const seeded = (spec: OrderSpec, saved: Saved, map: TraitFieldMap) => seedTraits(spec, saved, map);
const countFilled = (rows: Saved) => Object.values(rows).reduce((n, row) => n + Object.values(row).filter((v) => String(v ?? "").trim()).length, 0);

export async function findOpenFixes(sql: Sql, plantId: string, fields?: TraitFieldMap): Promise<OpenFix[]> {
  // המערכת עצמאית: הבאג תוקן ב־2.11.2026 (3fd103f). פקע שנפתחה אחריו לא נדרסה, ומה ששונה בה נשאר
  const standalone = (await sql<{ mode: string }>`select mode from legacy_sync where plant_id = ${plantId}`)[0]?.mode === LEGACY_STANDALONE;
  const rows = await sql<{
    id: string;
    wo_no: string;
    status: string;
    qty: number;
    gross_qty: number;
    qty_in_sheets: boolean;
    station: string | null;
    order_id: string;
    customer: string;
    item_code: string;
    per_sheet: number;
    spec: string;
    center_traits: string | null;
    source_no: string | null;
    source_spec: string | null;
    source_per_sheet: number | null;
    source_traits: string | null;
    source_notes: string | null;
    last_due: string | null;
    due_date: string | null;
    split_done: boolean;
  }>`
    select w.id, w.wo_no, w.status, w.qty, w.gross_qty, w.qty_in_sheets, o.id as order_id, o.customer, o.item_code, o.per_sheet, o.spec, o.center_traits,
           o.due_date::text as due_date, src.wo_no as source_no, so.spec as source_spec, so.per_sheet as source_per_sheet, so.center_traits as source_traits, so.station_notes as source_notes,
           (select s.to_date::text from delivery_slips s where s.order_id = o.id order by s.created_at desc limit 1) as last_due,
           exists (select 1 from movements m where m.work_order_id = w.id and m.kind in ('finish', 'qty') and m.summary like '%פיצול ליחידות%' and m.undone_at is null) as split_done,
           (select coalesce(st.name, s.center_id) from route_steps s left join plant_stages st on st.plant_id = w.plant_id and st.id = s.center_id
             where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) as station
    from work_orders w
    join orders o on o.id = w.order_id
    left join work_orders src on src.plant_id = w.plant_id and src.wo_no = w.linked and src.id <> w.id and w.linked <> '' and src.status in ('released', 'done', 'held')
    left join orders so on so.id = src.order_id
    where w.plant_id = ${plantId} and o.id like ${`lgo-${plantId}-%`} and coalesce(w.legacy_no, '') = '' and w.status <> 'cancelled'
      and w.wo_no not like '%/%' and coalesce(w.sheet_ups, 0) = 0
      and (not ${standalone}::boolean or w.created_at < timestamptz '2026-11-02 22:30:00+02')
      and not exists (select 1 from wo_parts p where p.order_id = o.id)
      and not exists (select 1 from movements m where m.id = 'lgr-' || w.id)
    order by w.wo_no
  `;
  if (!rows.length) return [];
  const map = fields ?? (await plantTraitFields(sql, plantId));
  const fixes: OpenFix[] = [];
  for (const r of rows) {
    const current = parseSpec(r.spec);
    const currentSaved = readSaved(r.center_traits);
    let spec = { ...current };
    let saved: Saved = currentSaved;
    if (r.source_no) {
      const from = parseSpec(r.source_spec ?? "");
      for (const key of PRODUCT_SPEC) spec[key] = from[key];
      saved = readSaved(r.source_traits);
    }
    const moves = await sql<{ summary: string }>`
      select summary from movements where work_order_id = ${r.id} and kind = 'trait' and undone_at is null order by created_at, id
    `;
    let edits = 0;
    const touched = new Set<string>();
    for (const m of moves) {
      const change = traitMoveValues(m.summary, map);
      if (!change) continue;
      edits += 1;
      for (const key of Object.keys(change.values)) touched.add(`${change.centerId}|${key}`);
      saved = { ...saved, [change.centerId]: { ...(saved[change.centerId] ?? {}), ...change.values } };
      spec = applyTraits(spec, change.centerId, seeded(spec, saved, map)[change.centerId] ?? {}, map);
    }
    // מה שיש בפקע עכשיו ואין במקור, ולא שונה במפורש: נשאר. השחזור רק מחזיר, לא מוחק ערך (בעלים 2.11: "דברים שבוצעו בחדשה לא צריכים לחזור אחורה")
    for (const [center, row] of Object.entries(currentSaved)) {
      for (const [key, value] of Object.entries(row ?? {})) {
        if (!String(value ?? "").trim() || String(saved[center]?.[key] ?? "").trim() || touched.has(`${center}|${key}`)) continue;
        saved = { ...saved, [center]: { ...(saved[center] ?? {}), [key]: value } };
        spec = applyTraits(spec, center, seeded(spec, saved, map)[center] ?? {}, map);
      }
    }
    const perSheet = Number(r.per_sheet) || 1;
    const newPerSheet = r.source_no ? Number(r.source_per_sheet) || 1 : perSheet;
    const inSheets = Boolean(r.qty_in_sheets);
    const splitDone = Boolean(r.split_done);
    const newInSheets = splitDone ? inSheets : newPerSheet > 1 ? true : inSheets;
    const before = seeded(current, currentSaved, map);
    const after = seeded(spec, saved, map);
    const due = r.last_due && r.last_due.slice(0, 10) !== String(r.due_date ?? "").slice(0, 10) ? r.last_due.slice(0, 10) : null;
    // העדכון לא דרס אותה (נפתחה אחרי הריצה האחרונה, או שכבר מולאה): אין מה להחזיר, ולא ברשימה
    if (countFilled(after) <= countFilled(before) && perSheet === newPerSheet && inSheets === newInSheets && !due) continue;
    fixes.push({
      woId: r.id,
      woNo: r.wo_no,
      status: r.status,
      station: r.station ?? "",
      customer: r.customer,
      itemCode: r.item_code,
      source: r.source_no ?? "",
      filled: countFilled(before),
      newFilled: countFilled(after),
      perSheet,
      newPerSheet,
      edits,
      warning: splitDone && perSheet !== newPerSheet ? "כבר עברה שטאנץ עם יח׳ במבלט שגויות: צריך לבדוק את הכמות שלה" : "",
      orderId: r.order_id,
      spec: JSON.stringify(spec),
      traits: JSON.stringify(saved),
      notes: r.source_no ? r.source_notes || "[]" : null,
      qty: Number(r.qty),
      gross: Number(r.gross_qty) || Number(r.qty),
      inSheets: newInSheets,
      due,
    });
  }
  return fixes;
}

/** משטח שנפתח כשהפקע הייתה דרוסה (יח׳ במבלט 1): נספר ביחידות, ובשטאנץ הגיליונות שלו לא היו הופכים ליחידות (בעלים 2.11.2026, 193307/1) */
export type OpenPalletFix = { woId: string; woNo: string; jobNo: string; qty: number; perSheet: number; station: string };

/**
 * רק אחרי שהפקע שוחזרה, ורק משטח שעוד לא עבר חיתוך או שטאנץ: מי שעבר חיתוך ביחידות לא הוכפל בו,
 * וסימון עכשיו היה מכפיל אותו בשטאנץ בלי החיתוך.
 */
export async function findOpenPallets(sql: Sql, plantId: string): Promise<OpenPalletFix[]> {
  const rows = await sql<{ id: string; wo_no: string; job_no: string; qty: number; per_sheet: number; station: string | null }>`
    select p.id, p.wo_no, r.wo_no as job_no, p.qty, o.per_sheet,
           (select coalesce(st.name, s.center_id) from route_steps s left join plant_stages st on st.plant_id = p.plant_id and st.id = s.center_id
             where s.work_order_id = p.id and s.status = 'active' order by s.seq limit 1) as station
    from work_orders p
    join orders o on o.id = p.order_id
    join work_orders r on r.order_id = p.order_id and r.plant_id = p.plant_id and r.wo_no not like '%/%'
    where p.plant_id = ${plantId} and p.wo_no like '%/%' and p.status = 'released' and not coalesce(p.qty_in_sheets, false) and p.cut_step_id is null
      and r.qty_in_sheets and o.per_sheet > 1 and coalesce(p.sheet_ups, 0) = 0
      and exists (select 1 from movements m where m.id = 'lgr-' || r.id)
      and not exists (select 1 from route_steps s where s.work_order_id = p.id and s.center_id in ('cut', 'die') and s.status = 'done')
      and not exists (select 1 from movements m where m.work_order_id = p.id and m.id like 'lgp-%')
    order by p.wo_no
  `;
  return rows.map((r) => ({ woId: r.id, woNo: r.wo_no, jobNo: r.job_no, qty: Number(r.qty), perSheet: Number(r.per_sheet), station: r.station ?? "" }));
}

/** המשטח חוזר להיספר בגיליונות. הכמות שלו לא משתנה: החיתוך והשטאנץ יכפילו אותה כשיגיע אליהם */
export async function applyOpenPallets(plantId: string, actorId: string, woIds: string[] | null): Promise<number> {
  return withTransaction(async (sql) => {
    const fixes = (await findOpenPallets(sql, plantId)).filter((f) => !woIds || woIds.includes(f.woId));
    for (const fix of fixes) {
      await sql`update work_orders set qty_in_sheets = true where id = ${fix.woId} and plant_id = ${plantId}`;
      const summary = `המשטח נפתח כשהפקע הייתה דרוסה ונספר ביחידות. עכשיו ${fix.qty.toLocaleString("en-US")} גיליונות, ${fix.perSheet} יח׳ במבלט: הכמות תוכפל בחיתוך ובשטאנץ`;
      await sql`
        insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
        values (${`lgp-${fix.woId}`}, ${plantId}, ${fix.woId}, 'legacy', ${summary}, ${actorId}, ${JSON.stringify({ oldInSheets: false })})
        on conflict (id) do nothing
      `;
    }
    return fixes.length;
  });
}

/** השחזור, בלי לגעת בתהליך ובמה שדווח. נרשם בתנועות הפקע, עם מה שהיה (במקרה שצריך לבדוק) */
export async function applyOpenFixes(plantId: string, actorId: string, woIds: string[] | null): Promise<number> {
  // לפני הטרנזקציה: השדות נטענים גם דרך חיבור משלהם (plantStages)
  const fields = await plantTraitFields(await getSql(), plantId);
  return withTransaction(async (sql) => {
    const fixes = (await findOpenFixes(sql, plantId, fields)).filter((f) => !woIds || woIds.includes(f.woId));
    for (const fix of fixes) {
      const old = (await sql<{ spec: string; center_traits: string | null; station_notes: string | null }>`select spec, center_traits, station_notes from orders where id = ${fix.orderId} and plant_id = ${plantId}`)[0];
      await sql`
        update orders set spec = ${fix.spec}, center_traits = ${fix.traits}, station_notes = coalesce(${fix.notes}, station_notes),
               per_sheet = ${fix.newPerSheet}, qty_for_wo = ${fix.qty}, gross_qty = ${fix.gross}, due_date = coalesce(${fix.due}::date, due_date)
        where id = ${fix.orderId} and plant_id = ${plantId}
      `;
      await sql`update work_orders set qty_in_sheets = ${fix.inSheets} where id = ${fix.woId} and plant_id = ${plantId}`;
      const summary = [
        fix.source ? `שוחזרו המאפיינים מפקע ${fix.source}` : "שוחזרו המאפיינים מהתנועות",
        "העדכון מהמערכת הישנה דרס אותם",
        fix.edits ? `${fix.edits} שינויים שנעשו כאן חזרו` : "",
        fix.perSheet !== fix.newPerSheet ? `יח׳ במבלט ${fix.perSheet} → ${fix.newPerSheet}` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      await sql`
        insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
        values (${`lgr-${fix.woId}`}, ${plantId}, ${fix.woId}, 'trait', ${summary}, ${actorId}, ${JSON.stringify({ ...(await captureSnap(plantId, fix.woId, sql)), oldSpec: old?.spec ?? "", oldTraits: old?.center_traits ?? "", oldNotes: old?.station_notes ?? "", oldPerSheet: fix.perSheet })})
        on conflict (id) do nothing
      `;
    }
    return fixes.length;
  });
}
