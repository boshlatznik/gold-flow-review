/**
 * מספר שנסרק / חופש → הפקע שעליה עובדים עכשיו, כשמדובר בפקע מאוחדת (CTO + הבעלים 29.11, COMB/0071 בלמינציה:
 * "פקע 1003477+1003480+1003570+1003479 לא נמצאה"). כלל אחד לסריקה בתחנה (findScannedJob), לדף המסלול (/f) ולחיפוש (/lookup).
 *
 * בייצור (29.11): האיחוד החי הוא משטח שלו — "1003479+1003480+1003570+1003477…+2/1" (released, 6 חלקים), האב "…+2" done בלי חלקים,
 * איחוד ישן "1003479+1003480" מבוטל, ו־1003479 עצמה held. השלט נשא 4 מהחברים בסדר אחר.
 * • מספר מאוחד בכל סדר / כתיב (A+B+C+D, "A B C D" מקישור, "…+2", "-2", "/1"): האיחוד שהכי הרבה מהחברים בו —
 *   לפי החלקים שלו (wo_parts) או לפי המספר שלו עצמו — לא מבוטל, הפעיל קודם (released, אחר כך held / draft, אחר כך done).
 * • פקע בודדת שממתינה (held / draft) ונמצאת באיחוד פעיל: האיחוד.
 * מחזיר את מספר האיחוד בלי סיומת המשטח ("…+2"): התחנה מוצאת משם את המשטח שלו שממתין אצלה (like "<מספר>/%").
 * כל השאר: המספר כמו שהוא. לא עושה: לא כותב, ולא בודק הרשאות (הקורא בודק).
 */
import type { Sql } from "@/lib/db";
import { samePalletNo } from "@/lib/mes/rules/pallet-merge";
import { combIdOf, comboMembers } from "@/lib/mes/rules/scan-code";

type Cand = { wo_no: string; status: string; created_at: string | Date; hit: number };

const RANK: Record<string, number> = { released: 0, held: 1, draft: 2, done: 3 };
/** "X…+2/1" → "X…+2": המשפחה של האיחוד (האב והמשטחים שלו) */
const baseOf = (woNo: string) => (woNo.includes("+") ? woNo.replace(/\/\d{1,4}$/, "") : woNo);

/** המשפחה הטובה: הכי הרבה חברים, אחר כך הפעילה, אחר כך החדשה. active — רק משפחה שיש בה משהו שלא הסתיים */
function best(cands: Cand[], active = false): string {
  const fam = new Map<string, { hit: number; rank: number; at: number }>();
  for (const c of cands) {
    const key = baseOf(c.wo_no);
    const cur = fam.get(key) ?? { hit: 0, rank: 9, at: 0 };
    fam.set(key, { hit: Math.max(cur.hit, c.hit), rank: Math.min(cur.rank, RANK[c.status] ?? 5), at: Math.max(cur.at, new Date(c.created_at).getTime() || 0) });
  }
  return [...fam.entries()].filter(([, f]) => !active || f.rank < RANK.done!).sort((a, b) => b[1].hit - a[1].hit || a[1].rank - b[1].rank || b[1].at - a[1].at)[0]?.[0] ?? "";
}

/** איחודים (לא מבוטלים) שאחד מהחברים בהם: לפי החלקים (wo_parts: בן או שורת הזמנה) ולפי מספר האיחוד עצמו */
async function combosWith(sql: Sql, plantId: string, members: string[]): Promise<Cand[]> {
  const keys = JSON.stringify(members.map(samePalletNo));
  const byParts = await sql<{ wo_no: string; status: string; created_at: string; members: string }>`
    select w.wo_no, w.status, w.created_at,
           string_agg(distinct replace(upper(coalesce(c.wo_no, '')), '/מ', '/'), '|') || '|' || string_agg(distinct upper(coalesce(o.job_no, '')), '|') as members
    from work_orders w
    join wo_parts p on p.parent_wo_id = w.id
    join orders o on o.id = p.order_id
    left join work_orders c on c.id = p.child_wo_id
    where w.plant_id = ${plantId} and w.status <> 'cancelled'
      and (regexp_replace(replace(upper(coalesce(c.wo_no, '')), '/מ', '/'), '/[0-9]+$', '') in (select jsonb_array_elements_text(${keys}::jsonb))
           or upper(coalesce(o.job_no, '')) in (select jsonb_array_elements_text(${keys}::jsonb)))
    group by w.id, w.wo_no, w.status, w.created_at
  `;
  const byName = await sql<{ wo_no: string; status: string; created_at: string }>`
    select w.wo_no, w.status, w.created_at from work_orders w
    where w.plant_id = ${plantId} and w.status <> 'cancelled' and w.wo_no like '%+%'
      and exists (select 1 from jsonb_array_elements_text(${keys}::jsonb) m(v) where upper(w.wo_no) like '%' || m.v || '%')
    limit 200
  `;
  const want = new Set(members.map(samePalletNo));
  const strip = (v: string) => v.replace(/\/\d{1,4}$/, "");
  return [
    ...byParts.map((r) => ({ ...r, hit: new Set(String(r.members).split("|").map(strip).filter((m) => want.has(m))).size })),
    ...byName.map((r) => ({ ...r, hit: comboMembers(r.wo_no).filter((m) => want.has(samePalletNo(m))).length })),
  ].filter((c) => c.hit > 0);
}

/**
 * הקוד הקצר של איחוד (COMB/0071[/1], מהשלט החדש) → מספר האיחוד (או המשטח שלו). קודם פקע ששמה הוא הקוד עצמו (איחוד ישן ששמו
 * COMB/…). אחר כך לפי comb_code: האב או משטח שלו (לא הבנים של האיחוד — גם הם נושאים את הקוד). "" — אין איחוד כזה.
 */
async function byCombCode(sql: Sql, plantId: string, id: { comb: string; pallet: string }): Promise<string> {
  const rows = await sql<Cand>`
    select w.wo_no, w.status, w.created_at, 1 as hit from work_orders w
    where w.plant_id = ${plantId} and w.status <> 'cancelled' and w.comb_code = ${id.comb}
      and (w.wo_no like '%+%' or exists (select 1 from wo_parts p where p.parent_wo_id = w.id))
  `;
  const base = best(rows);
  if (!base) return "";
  if (!id.pallet) return base;
  const want = samePalletNo(`${base}/${id.pallet}`);
  return rows.find((r) => samePalletNo(r.wo_no) === want)?.wo_no ?? base;
}

export async function canonicalJobCode(sql: Sql, plantId: string, raw: string): Promise<string> {
  const code = String(raw ?? "").trim().toUpperCase();
  if (!code) return code;
  const comb = combIdOf(code);
  if (comb) {
    const exact = (await sql<{ wo_no: string }>`
      select wo_no from work_orders where plant_id = ${plantId} and status <> 'cancelled' and replace(upper(wo_no), '/מ', '/') = ${samePalletNo(code)} limit 1
    `)[0];
    return exact?.wo_no ?? ((await byCombCode(sql, plantId, comb)) || code);
  }
  const members = comboMembers(code);
  if (members.length) {
    const exact = (await sql<{ wo_no: string }>`
      select wo_no from work_orders where plant_id = ${plantId} and status <> 'cancelled' and replace(upper(wo_no), '/מ', '/') = ${samePalletNo(code)} limit 1
    `)[0];
    if (exact) return exact.wo_no;
    // לפחות שניים מהחברים (או כולם, כשנסרקו פחות): לא איחוד אחר שחולק מספר אחד בלבד
    const need = Math.min(2, members.length);
    return best((await combosWith(sql, plantId, members)).filter((c) => c.hit >= need)) || code;
  }
  // פקע בודדת שממתינה באיחוד (held / draft): האיחוד הפעיל
  const own = (await sql<{ status: string }>`
    select status from work_orders where plant_id = ${plantId} and replace(upper(wo_no), '/מ', '/') = ${samePalletNo(code)} limit 1
  `)[0];
  if (!own || !["held", "draft"].includes(own.status)) return code;
  return best(await combosWith(sql, plantId, [code]), true) || code;
}
