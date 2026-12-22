/**
 * בדיקת התאמה בין המערכת הישנה לחדשה (verify.ps1 בשרת שולח, כאן משווים). קורא בלבד — לא מתקן.
 *
 * • קומבינציות: לכל גיליון (C) בישנה — האם הוא קומבינציה בחדשה, עם אותם בנים (E) ואותן יחידות במבלט.
 * • מאפיינים: לכל פקע — האם מאפייני התחנות, ההוראות והיח׳ במבלט בחדשה הם בדיוק מה שהתגים בישנה נותנים (tags.ts).
 * • תגים: אילו תגים קיימים בישנה ואין להם מקום בחדשה.
 *
 * לא עושה: לא כותב למסד ולא משנה את הסנכרון.
 */
import { getSql } from "@/lib/db";
import { PREPRESS_SERIES } from "@/lib/mes/rules/legacy-prepress";
import { SIDE_B_MARK } from "@/lib/mes/rules/two-sided";
import { jobDotKeys } from "@/lib/mes/api/dies";
import { dieDigits } from "@/lib/mes/rules/dies";
import { LEGACY_NOTE, mapTags, NOT_IMPORTED, parseTagString, TAG_MAP } from "@/modules/legacy/rules/tags";
import { ymdShown } from "@/lib/mes/rules/dates";

type VerifyInput = {
  first?: boolean;
  pos?: { POID: string; Tags?: string | null }[];
  gilion?: { POID: string; GilionPOID: string; PoType: string; MultQty?: number | null; POStatus?: string | null; POCreated?: string | null }[];
  tagDefs?: { TagDefId: string; N: number }[];
  stepTagDefs?: { TagDefId: string; N: number }[];
  prioSample?: Record<string, unknown>[];
  prioOpen?: Record<string, unknown>[];
  /** יח׳ במבלט וחיתוך מהישנה ("POID	CatalogID	Created	Items	Split" לשורה) — חלק מהבדיקה, בחבילות לפי מק״ט */
  sheets?: string;
};

/** תגים שמטופלים בקוד ולא במיפוי התחנות */
const HANDLED = new Set(["PO_ITEMS_IN_SHEET", "CU_SPLIT_GILION", "PO_ORIGINAL_QTY", "PO_Type", "OrderPriority"]);
/** תגי שלב שהסנכרון קורא (tbl_d_POStep) */
const STEP_HANDLED = new Set(["Discrepancy_Reason", "Qa_Manager_Approved", "Equipment"]);

function canon(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canon).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .map((k) => `${k}:${canon((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function parse<T>(raw: string | null | undefined, fallback: T): T {
  try {
    return (JSON.parse(raw || "") as T) ?? fallback;
  } catch {
    return fallback;
  }
}

export async function verifyLegacy(plantId: string, input: VerifyInput): Promise<string[]> {
  // חבילה של יח׳ במבלט וחיתוך בלבד
  if (typeof input.sheets === "string") return verifySheets(plantId, parseSheetRows(input.sheets));
  const sql = await getSql();
  const lines: string[] = [];
  const show = (list: string[], max = 25) => (list.length > max ? `${list.slice(0, max).join(" · ")} … ועוד ${list.length - max}` : list.join(" · "));

  // ── תגים
  if (input.first) {
    const known = (tag: string) => tag in TAG_MAP || NOT_IMPORTED.includes(tag) || HANDLED.has(tag);
    const unknownTags = (input.tagDefs ?? []).filter((t) => !known(t.TagDefId));
    lines.push(`== תגים בישנה (tbl_d_PO): ${input.tagDefs?.length ?? 0} סוגים עם ערך`);
    lines.push(unknownTags.length ? `!! תגים בלי מקום בחדשה: ${unknownTags.map((t) => `${t.TagDefId} (${t.N})`).join(" · ")}` : "OK כל התגים בישנה ממופים לתחנה או מטופלים");
    const stepUnknown = (input.stepTagDefs ?? []).filter((t) => !STEP_HANDLED.has(t.TagDefId));
    lines.push(`== תגי שלב (tbl_d_POStep): ${(input.stepTagDefs ?? []).map((t) => `${t.TagDefId} (${t.N})`).join(" · ") || "אין"}`);
    if (input.prioSample?.length) lines.push(`-- OrderPriority לפי ערך ותחנה: ${input.prioSample.map((r) => `${r.Value}@${r.StepID}×${r.N}`).join(" · ")}`);
    if (input.prioOpen?.length) lines.push(`-- OrderPriority בשלבים פתוחים: ${input.prioOpen.map((r) => `${r.POID}@${r.StepID}=${r.Value}`).join(" · ")}`);
    if (stepUnknown.length) lines.push(`!! תגי שלב שהסנכרון לא קורא: ${stepUnknown.map((t) => `${t.TagDefId} (${t.N})`).join(" · ")}`);

    // ── קומבינציות
    const bySheet = new Map<string, { c?: { MultQty?: number | null }; e: { POID: string; MultQty?: number | null; POStatus?: string | null; POCreated?: string | null }[] }>();
    for (const g of input.gilion ?? []) {
      const entry = bySheet.get(g.GilionPOID) ?? { e: [] };
      if ((g.PoType ?? "").trim().toUpperCase() === "C") entry.c = g;
      else if ((g.PoType ?? "").trim().toUpperCase() === "E") entry.e.push(g);
      bySheet.set(g.GilionPOID, entry);
    }
    const problems: string[] = [];
    let ok = 0;
    let notImported = 0;
    for (const [sheetNo, sheet] of bySheet) {
      const head = (await sql<{ id: string; sheet_ups: number; status: string; legacy_sync: boolean; per_sheet: number }>`
        select w.id, w.sheet_ups, w.status, w.legacy_sync, o.per_sheet from work_orders w join orders o on o.id = w.order_id
        where w.plant_id = ${plantId} and w.legacy_no = ${sheetNo} limit 1
      `)[0];
      if (!head) {
        notImported += 1;
        continue;
      }
      const parts = await sql<{ legacy_no: string | null; ups: number }>`
        select c.legacy_no, p.ups from wo_parts p left join work_orders c on c.id = p.child_wo_id where p.parent_wo_id = ${head.id}
      `;
      // כמו בייבוא (writeCombo): מקומות כל חלק מ־MultQty של E; הסך = יח.לגיליון של C (ואחרת MultQty של C)
      const want = new Map(sheet.e.map((e) => [e.POID, Math.max(1, Math.round(Number(e.MultQty) || 1))]));
      const fromC = Math.round(Number(sheet.c?.MultQty) || 0);
      const wantSheet = Number(head.per_sheet) > 1 ? Math.round(Number(head.per_sheet)) : fromC > 1 ? fromC : 0;
      const have = new Map(parts.map((p) => [p.legacy_no ?? "?", Number(p.ups)]));
      const missing = [...want.keys()].filter((k) => !have.has(k));
      const extra = [...have.keys()].filter((k) => !want.has(k));
      const upsDiff = [...want].filter(([k, v]) => have.has(k) && have.get(k) !== v).map(([k, v]) => `${k} ${have.get(k)}≠${v}`);
      const sheetDiff = wantSheet > 1 && Number(head.sheet_ups) !== wantSheet ? `יח׳ במבלט ${head.sheet_ups}≠${wantSheet}` : "";
      if (!sheet.e.length) {
        problems.push(`${sheetNo}: בישנה בלי בנים (E)`);
        continue;
      }
      if (missing.length || extra.length || upsDiff.length || sheetDiff) {
        const missingWo: string[] = [];
        for (const m of missing) {
          const w = (await sql<{ id: string; status: string; legacy_sync: boolean; parent: string | null }>`
            select w.id, w.status, w.legacy_sync, (select pw.legacy_no from wo_parts p join work_orders pw on pw.id = p.parent_wo_id where p.child_wo_id = w.id limit 1) as parent
            from work_orders w where w.plant_id = ${plantId} and w.legacy_no = ${m} limit 1`)[0];
          const old = sheet.e.find((e) => e.POID === m);
          missingWo.push(w ? `${m} (קיימת: ${w.status}${w.legacy_sync ? "" : ", נערכה בחדשה"}${w.parent ? `, מקושרת ל־${w.parent}` : ", לא מקושרת"})` : `${m} (לא יובאה; בישנה: ${old?.POStatus ? `${old.POStatus} ${String(old.POCreated ?? "").slice(0, 10)}` : "אין פקע ב־tbl_PO"})`);
        }
        problems.push(
          `${sheetNo}${head.legacy_sync ? "" : " [נערכה בחדשה]"}: ${[missing.length ? `חסרים בנים ${missingWo.join(",")}` : "", extra.length ? `בנים עודפים ${extra.join(",")}` : "", upsDiff.length ? `יחידות ${upsDiff.join(",")}` : "", sheetDiff].filter(Boolean).join(" · ")}`,
        );
      } else ok += 1;
    }
    lines.push(`== קומבינציות: ${bySheet.size} גיליונות בישנה · ${ok} תואמים · ${problems.length} פערים · ${notImported} לא יובאו (מחוץ לטווח)`);
    for (const p of problems.slice(0, 60)) lines.push(`!! ${p}`);
    if (problems.length > 60) lines.push(`!! … ועוד ${problems.length - 60}`);
  }

  // ── מאפיינים לכל פקע
  const missingWo: string[] = [];
  const detached: string[] = [];
  const traitDiff: string[] = [];
  const noteDiff: string[] = [];
  const perSheetDiff: string[] = [];
  let matched = 0;
  for (const po of input.pos ?? []) {
    const row = (await sql<{ legacy_sync: boolean; center_traits: string | null; station_notes: string | null; per_sheet: number }>`
      select w.legacy_sync, o.center_traits, o.station_notes, o.per_sheet
      from work_orders w join orders o on o.id = w.order_id
      where w.plant_id = ${plantId} and w.legacy_no = ${po.POID} limit 1
    `)[0];
    if (!row) {
      missingWo.push(po.POID);
      continue;
    }
    if (!row.legacy_sync) {
      detached.push(po.POID);
      continue;
    }
    const m = mapTags(parseTagString(po.Tags));
    let bad = false;
    if (canon(m.traits) !== canon(parse(row.center_traits, {}))) {
      traitDiff.push(po.POID);
      bad = true;
    }
    // הערה של תג בלי מקום (unknownTagNotes, לפי הניתוב בזמן הייבוא) — נבדקת ב"תגים בלי מקום", לא כאן
    const stored = parse<{ centerId: string; text: string }[]>(row.station_notes, []).filter((n) => !String(n.text ?? "").startsWith(LEGACY_NOTE));
    if (canon(m.notes) !== canon(stored)) {
      noteDiff.push(po.POID);
      bad = true;
    }
    if ((m.perSheet ?? 1) !== Number(row.per_sheet)) {
      perSheetDiff.push(`${po.POID} ${row.per_sheet}≠${m.perSheet ?? 1}`);
      bad = true;
    }
    if (!bad) matched += 1;
  }
  lines.push(`== מאפיינים: ${input.pos?.length ?? 0} פקעות · ${matched} תואמות בדיוק`);
  if (traitDiff.length) lines.push(`!! מאפייני תחנות שונים: ${show(traitDiff)}`);
  if (noteDiff.length) lines.push(`!! הוראות לתחנה שונות: ${show(noteDiff)}`);
  if (perSheetDiff.length) lines.push(`!! יח׳ במבלט שונות: ${show(perSheetDiff)}`);
  if (missingWo.length) lines.push(`!! לא קיימות בחדשה: ${show(missingWo)}`);
  if (detached.length) lines.push(`-- נערכו בחדשה (לא מסונכרנות, צפוי): ${show(detached)}`);
  for (const l of lines) console.log("legacy-verify", l);
  return lines;
}

/** מזהה מבלט להשוואה: הספרות (MY171593 = 171593), או DGLW / DGLX / DGLZ כמו שהוא */
const dieId = (x: string) => {
  const t = String(x ?? "").toUpperCase().replace(/\s+/g, "");
  return dieDigits(t) || (/^DGL[A-Z]\d{3,}/.test(t) ? t : "");
};

/** שורה מהישנה ליח׳ במבלט וחיתוך: פקע, מק״ט, תאריך פתיחה, "יח.לגיליון" (PO_ITEMS_IN_SHEET), "פ.גיליון" (CU_SPLIT_GILION) */
type SheetRow = { poid: string; item: string; created: string; units: number | null; split: number | null; dies?: string[] };

/** "POID\tCatalogID\tCreated\tItems\tSplit" בכל שורה (verify.ps1, ממוין לפי מק״ט) */
export function parseSheetRows(raw: string): SheetRow[] {
  const num = (v: string | undefined) => {
    const n = Math.round(Number(String(v ?? "").trim()));
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  return raw
    .split(/\r?\n/)
    .map((line) => line.split("\t"))
    .filter((c) => (c[0] ?? "").trim())
    .map((c) => ({ poid: c[0]!.trim(), item: (c[1] ?? "").trim(), created: (c[2] ?? "").trim().slice(0, 10), units: num(c[3]), split: num(c[4]) }));
}

/**
 * יח׳ במבלט וחיתוך: הישנה מול החדשה, לכל הפקעות (קורא בלבד).
 * • פקע שיובאה מהישנה: יח׳ במבלט (בקומבינציה — סך המקומות) וחיתוך כמו "יח.לגיליון" ו"פ.גיליון" שלה — גם אם נערכה כאן.
 * • פקע שנפתחה בחדשה / שורה במסך הפתיחה: מול הפקע הישנה האחרונה עם אותו מק״ט (שם המספרים נקבעו).
 * לא עושה: לא מתקן.
 */
export async function verifySheets(plantId: string, rows: SheetRow[], opts: { imported?: boolean } = {}): Promise<string[]> {
  const sql = await getSql();
  const lines: string[] = [];
  if (!rows.length) return lines;
  const show = (list: string[], max = 40) => (list.length > max ? `${list.slice(0, max).join(" · ")} … ועוד ${list.length - max}` : list.join(" · "));
  const day = (d: string) => (d ? `${ymdShown(d)}` : "");
  const byPoid = new Map(rows.map((r) => [r.poid, r]));
  // האחרונה עם ערך לכל מק״ט
  const latest = new Map<string, SheetRow>();
  for (const r of rows) {
    const key = r.item.toUpperCase();
    if (!key) continue;
    const cur = latest.get(key);
    if (!cur || r.created > cur.created) latest.set(key, r);
  }

  const latestDie = new Map<string, SheetRow>();
  for (const r of rows) {
    for (const d of new Set([...(r.dies ?? []), r.item].map((x) => dieId(x)).filter(Boolean))) {
      const cur = latestDie.get(d);
      if (!cur || r.created > cur.created) latestDie.set(d, r);
    }
  }

  // ── פקעות שיובאו מהישנה (רק כשהערכים באו מהישנה עצמה — verify.ps1)
  const imported = opts.imported === false ? [] : await sql<{ wo_no: string; legacy_no: string; status: string; legacy_sync: boolean; sheet_ups: number; sheet_cut: number; per_sheet: number; combo: boolean }>`
    select w.wo_no, w.legacy_no, w.status, w.legacy_sync, w.sheet_ups, coalesce(w.sheet_cut, 1) as sheet_cut, o.per_sheet,
           exists (select 1 from wo_parts p where p.parent_wo_id = w.id) as combo
    from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and w.status <> 'cancelled' and w.legacy_no = any(${[...byPoid.keys()]})
      and not exists (select 1 from wo_parts p where p.child_wo_id = w.id)
  `;
  const unitsDiff: string[] = [];
  const cutDiff: string[] = [];
  for (const w of imported) {
    const old = byPoid.get(w.legacy_no)!;
    const mark = w.legacy_sync ? "" : " [נערכה בחדשה]";
    const cut = Math.max(1, Number(w.sheet_cut) || 1);
    // יח׳ במבלט נשמר לכל הגיליון; בישנה — לכל חלק אחרי החיתוך (1.11)
    const have = w.combo ? Number(w.sheet_ups) : (Number(w.per_sheet) || 1) / cut;
    const want = old.units ?? 1;
    if (have !== want) unitsDiff.push(`${w.wo_no} (${w.legacy_no}${w.combo ? ", קומבינציה" : ""}) ${have} · בישנה ${want}${mark}`);
    const wantCut = old.split ?? 1;
    if (cut !== wantCut) cutDiff.push(`${w.wo_no} (${w.legacy_no}) ${cut} · בישנה ${wantCut}${mark}`);
  }
  if (opts.imported !== false) lines.push(`== יח׳ במבלט וחיתוך — פקעות מהישנה: ${imported.length} נבדקו · יח׳ במבלט שונות ${unitsDiff.length} · חיתוך שונה ${cutDiff.length}`);
  if (unitsDiff.length) lines.push(`!! יח׳ במבלט (חדשה · ישנה): ${show(unitsDiff)}`);
  if (cutDiff.length) lines.push(`!! חיתוך / פ.גיליון (חדשה · ישנה): ${show(cutDiff)}`);

  // ── פקעות שנפתחו בחדשה ושורות במסך הפתיחה: מול הפקע הישנה האחרונה עם אותו מק״ט
  const items = [...latest.keys()];
  const fresh = await sql<{ wo_no: string | null; job_no: string; status: string | null; item_code: string; per_sheet: number; sheet_cut: number | null; description: string; details: string; center_traits: string | null; spec: string | null }>`
    select w.wo_no, o.job_no, w.status, o.item_code, o.per_sheet, w.sheet_cut, o.description, o.details, o.center_traits, o.spec
    from orders o left join work_orders w on w.order_id = o.id and w.status <> 'cancelled'
    where o.plant_id = ${plantId} and not o.aux
      and (w.id is null or (coalesce(w.legacy_no, '') = '' and w.status in ('draft', 'released', 'held')
           and not exists (select 1 from wo_parts p where p.child_wo_id = w.id or p.parent_wo_id = w.id)))
      and not exists (select 1 from wo_parts p where p.order_id = o.id)
  `;
  const freshUnits: string[] = [];
  const freshCut: string[] = [];
  for (const f of fresh) {
    // לפי מק״ט; אין — לפי המבלט (בישנה המק״ט היה לפעמים המבלט עצמו: MY171593)
    const byDie = () => {
      for (const d of jobDotKeys(f).map((k) => dieId(k)).filter(Boolean)) if (latestDie.has(d)) return latestDie.get(d)!;
      return undefined;
    };
    const old = latest.get(f.item_code.toUpperCase()) ?? byDie();
    if (!old) continue;
    const where = f.wo_no ? `${f.wo_no}${f.status === "draft" ? " (בשחרור)" : ""}` : `${f.job_no} (במסך הפתיחה)`;
    const ref = `${old.poid}${old.item.toUpperCase() !== f.item_code.toUpperCase() ? ` · ${old.item}` : ""}, ${day(old.created)}`;
    const have = (Number(f.per_sheet) || 1) / Math.max(1, Number(f.sheet_cut) || 1);
    if (old.units && have !== old.units) freshUnits.push(`${where} ${f.item_code}: ${have} · בישנה ${old.units} (${ref})`);
    if (f.wo_no && old.split) {
      const cut = Math.max(1, Number(f.sheet_cut) || 1);
      if (cut !== old.split) freshCut.push(`${where} ${f.item_code}: ${cut} · בישנה ${old.split} (${ref})`);
    }
  }
  lines.push(`== יח׳ במבלט וחיתוך — פקעות פתוחות שנפתחו בחדשה ומסך הפתיחה, מול הפקע הישנה האחרונה עם אותו מק״ט: ${fresh.length} נבדקו · יח׳ במבלט שונות ${freshUnits.length} · חיתוך שונה ${freshCut.length}`);
  if (freshUnits.length) lines.push(`!! יח׳ במבלט (חדשה · ישנה): ${show(freshUnits)}`);
  if (freshCut.length) lines.push(`!! חיתוך (חדשה · ישנה): ${show(freshCut)}`);
  for (const l of lines) console.log("legacy-verify", l);
  return lines;
}

/**
 * אותה בדיקה בלי השרת הישן: הסנכרון כבר הביא לכל פקע שיובאה את "יח.לגיליון" ו"פ.גיליון" שלה (per_sheet, sheet_cut).
 * כל פקע פתוחה שנפתחה בחדשה ושורה במסך הפתיחה — מול הפקע האחרונה שיובאה מהישנה עם אותו מק״ט (לא קומבינציה).
 * לא מכסה פקעות ישנות שלא יובאו (לפני תאריך הייבוא) — לזה verify.ps1.
 */
/**
 * כל הפקעות המיובאות: מה מוצע כמקור להעתקה ומה לא (בעלים 1.11: "תריץ בדיקה על כל המיובא"). קורא בלבד.
 * שורה לכל סוג פקע בישנה, ואחריה מה שמוצע להעתקה ונראה לא שייך ("!!"), עם דוגמאות.
 */
export async function copyAuditFromDb(plantId: string): Promise<string[]> {
  const sql = await getSql();
  const base = sql`
    select w.wo_no, w.status, w.qty, w.sheet_ups, o.item_code,
           case when coalesce(o.spec, '') ~ 'סוג פקע: [Ee]([^A-Za-z0-9]|$)' then 'E' else substring(coalesce(o.spec, '') from 'סוג פקע: ([A-Za-z0-9]+)') end as kind,
           exists (select 1 from wo_parts p where p.child_wo_id = w.id) as child,
           w.legacy_no ~ ${PREPRESS_SERIES} and not exists (select 1 from runs r where r.work_order_id = w.id) as series,
           exists (select 1 from route_steps s where s.work_order_id = w.id) as routed,
           exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id not in ('prepress', 'ship')) as production
    from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and coalesce(w.legacy_no, '') <> ''
  `;
  const all = (await base) as unknown as { wo_no: string; status: string; qty: number; sheet_ups: number; item_code: string; kind: string | null; child: boolean; series: boolean; routed: boolean; production: boolean }[];
  const isE = (k: string | null) => (k ?? "").toUpperCase() === "E";
  const offered = (j: (typeof all)[number]) => ["released", "done", "held"].includes(j.status) && !j.child && j.production && !j.series && !isE(j.kind) && !j.wo_no.match(/[0-9][Dd]$/) && !j.item_code.includes(SIDE_B_MARK);
  const n = (x: number) => x.toLocaleString("he-IL");
  const kinds = new Map<string, (typeof all)[number][]>();
  for (const j of all) {
    const k = j.kind ?? "בלי סוג";
    kinds.set(k, [...(kinds.get(k) ?? []), j]);
  }
  const lines = [`== סה״כ ${n(all.length)} פקעות מיובאות · ${n(all.filter(offered).length)} מוצעות להעתקה`];
  for (const [k, list] of [...kinds.entries()].sort((a, b) => b[1].length - a[1].length)) {
    const free = list.filter((j) => !j.child);
    lines.push(
      `== סוג ${k}: ${n(list.length)} · בני קומבינציה ${n(list.length - free.length)} · קדם ייצור ${n(free.filter((j) => j.series || (j.routed && !j.production)).length)} · בלי ניתוב ${n(free.filter((j) => !j.routed).length)} · מוצעות ${n(list.filter(offered).length)}`,
    );
  }
  const flag = (title: string, list: (typeof all)[number][]) => {
    if (list.length) lines.push(`!! ${title}: ${n(list.length)} · ${list.slice(0, 15).map((j) => j.wo_no).join(", ")}`);
  };
  const open = all.filter(offered);
  flag("מוצעת להעתקה עם כמות 1 ומטה", open.filter((j) => Number(j.qty) <= 1));
  flag("מוצעת להעתקה, סוג C אבל לא קומבינציה", open.filter((j) => (j.kind ?? "").toUpperCase() === "C" && !(Number(j.sheet_ups) > 0)));
  flag("מוצעת להעתקה בסוג שאינו A או C", open.filter((j) => !["A", "C"].includes((j.kind ?? "").toUpperCase())));
  if (lines.length === kinds.size + 1) lines.push("== לא נמצא משהו חריג במה שמוצע להעתקה");
  return lines;
}

export async function sheetCheckFromDb(plantId: string): Promise<string[]> {
  const sql = await getSql();
  const rows = await sql<{ poid: string; item: string; created: string; units: number; split: number; item_code: string; description: string; details: string; center_traits: string | null; spec: string | null }>`
    select w.legacy_no as poid, o.item_code as item, (w.created_at at time zone 'Asia/Jerusalem')::date::text as created,
           o.per_sheet / greatest(1, coalesce(w.sheet_cut, 1)) as units, coalesce(w.sheet_cut, 1) as split, o.item_code, o.description, o.details, o.center_traits, o.spec
    from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and coalesce(w.legacy_no, '') <> '' and w.status <> 'cancelled' and coalesce(o.item_code, '') <> ''
      and not exists (select 1 from wo_parts p where p.parent_wo_id = w.id or p.child_wo_id = w.id)
  `;
  const list: SheetRow[] = rows.map((r) => ({ poid: r.poid, item: r.item, created: r.created, units: Math.max(1, Number(r.units) || 1), split: Math.max(1, Number(r.split) || 1), dies: jobDotKeys(r) }));
  const lines = await verifySheets(plantId, list, { imported: false });
  const first = list.reduce((m, r) => (r.created < m ? r.created : m), "9999-99-99");
  const from = list.length ? `${ymdShown(first)}` : "—";
  return [`== לפי מה שהסנכרון כבר הביא: ${list.length} פקעות מהישנה (מ־${from}), ${new Set(list.map((r) => r.item.toUpperCase())).size} מק״טים`, ...lines];
}
