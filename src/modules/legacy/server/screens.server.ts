/**
 * מסך מול מסך, שורה מול שורה: מסך פתיחת הפקע ומסך השחרור — בישנה מול החדשה (קורא בלבד).
 *
 * בישנה: מה שהסנכרון רשם שמוצג שם (legacy_screens; חלק בגיליון E — חלק מהגיליון C שלו).
 * בחדשה: בדיוק מה שהמסכים מציגים — מסך הפתיחה כמו listOpenOrders (גם שורה שנפתחה ועוד לא שוחררה),
 * מסך השחרור — פקעות בטיוטה, ואיחוד שעוד לא שוחרר רק שם. כל שורה בחדשה מקושרת לפקע הישנה: מספר ישן (legacy_no), קובץ ממסך
 * הפתיחה (הזמנה lgo-…), או החלקים של האיחוד (COMB) — גם דו צדדי.
 * לא עושה: לא מתקן — מחזיר שורות עם הסבר; מה לתקן — המנהל מחליט.
 */
import { getSql } from "@/lib/db";
import { SIDE_MARK } from "@/lib/mes/api/side-b";

export type ScreenRow = {
  /** הפקע בישנה ("" — אין) */
  oldNo: string;
  /** גיליון בישנה עם החלקים שלו */
  oldKind: string;
  /** השורה בחדשה ("" — אין) */
  newNo: string;
  /** איחוד / דו צדדי בחדשה */
  combo: string;
  match: boolean;
  why: string;
  /** החזרה כמו בישנה: reopen — הטיוטה (ואיחוד / צד ב׳ שנוצרו כאן) חוזרת למסך הפתיחה; resync — פקע מהישנה שנערכה כאן חוזרת להתעדכן משם */
  fix?: { kind: "reopen" | "resync" | "reimport"; woId: string; label: string };
  /** המנהל החליט להשאיר כמו בחדשה (legacy_keep). אפשר לבטל ב"בדיקה" */
  kept?: boolean;
  /** לבדיקה של הפקע (ישנה מול חדשה, מה קרה בחדשה, ומה לעשות) */
  ref?: { poids: string[]; woId?: string; orderId?: string };
};
export type ScreenCompare = { open: ScreenRow[]; release: ScreenRow[]; oldOpen: number; oldRelease: number; newOpen: number; newRelease: number; releaseSince: string };

type NewRow = { key: string; no: string; poids: string[]; combo: string; fix?: ScreenRow["fix"] };

export async function screenCompare(plantId: string): Promise<ScreenCompare> {
  const sql = await getSql();
  const lg = `lgo-${plantId}-`;
  const poidOfOrder = (orderId: string) => (orderId.startsWith(lg) ? orderId.slice(lg.length) : "");

  // ── בישנה
  const old = await sql<{ screen: "open" | "release"; poid: string; kind: string; sheet: string; updated_at: string }>`
    select screen, poid, kind, sheet, updated_at::text as updated_at from legacy_screens where plant_id = ${plantId} order by poid
  `;
  const shownOld = (screen: "open" | "release") =>
    old
      .filter((r) => r.screen === screen && r.kind !== "E")
      .map((r) => ({ poid: r.poid, kind: r.kind, parts: old.filter((x) => x.screen === screen && x.kind === "E" && x.sheet === r.poid).map((x) => x.poid) }));
  const oldOpen = shownOld("open");
  const oldRelease = shownOld("release");

  // ── בחדשה: מסך הפתיחה — אותם תנאים כמו listOpenOrders
  const openRows = await sql<{ id: string; job_no: string }>`
    select o.id, o.job_no
    from orders o
    where o.plant_id = ${plantId}
      and o.archived_at is null
      and not o.aux
      and not (o.cancelled_at is not null and not exists (select 1 from work_orders w where w.order_id = o.id and w.status <> 'cancelled'))
      and not exists (
        select 1 from work_orders w
        where w.order_id = o.id and w.status in ('released', 'done', 'held')
      )
      and not (
        o.cancelled_at is null
        and exists (select 1 from work_orders w where w.order_id = o.id and w.status = 'draft')
      )
      and o.item_code not like ${"%" + SIDE_MARK}
      and not exists (select 1 from work_orders w where w.order_id = o.id and coalesce(w.legacy_no, '') <> '')
      and not exists (select 1 from wo_parts p join work_orders w on w.id = p.parent_wo_id where p.order_id = o.id and w.status in ('draft', 'released', 'done'))
  `;
  // שורה שנשארה אחרי שטיוטה מהישנה הוחזרה למסך הפתיחה: אותו מספר. בישנה היא עוד בשחרור או בתחנה, ובלי קישור היא נראתה כמו "נפתחה בחדשה"
  const shownBeyondOpen = new Set(old.filter((r) => r.screen !== "open").map((r) => r.poid));
  const REIMPORT = "ליצור מחדש כמו בישנה";
  const newOpen: NewRow[] = openRows.map((r) => {
    const orphan = !poidOfOrder(r.id) && shownBeyondOpen.has(r.job_no);
    return {
      key: r.id,
      no: r.job_no,
      poids: [poidOfOrder(r.id) || (orphan ? r.job_no : "")].filter(Boolean),
      combo: "",
      fix: orphan ? { kind: "reimport" as const, woId: r.job_no, label: REIMPORT } : undefined,
    };
  });

  // ── בחדשה: מסך השחרור — פקעות בטיוטה (איחוד: החלקים שלו)
  const drafts = await sql<{ id: string; wo_no: string; legacy_no: string; order_id: string; comb_code: string | null; job_type: string; parts: string | null; legacy_sync: boolean; side_b: boolean }>`
    select w.id, w.wo_no, coalesce(w.legacy_no, '') as legacy_no, w.order_id, w.comb_code, w.job_type, w.legacy_sync,
           exists (select 1 from orders so where so.id = w.order_id and so.item_code like ${"%" + SIDE_MARK}) as side_b,
           (select string_agg(coalesce(nullif(cw.legacy_no, ''), p.order_id), ',' order by p.item_code)
              from wo_parts p left join work_orders cw on cw.id = p.child_wo_id where p.parent_wo_id = w.id) as parts
    from work_orders w where w.plant_id = ${plantId} and w.status = 'draft'
    order by w.wo_no
  `;
  const newRelease: NewRow[] = drafts.map((d) => {
    const parts = (d.parts ?? "").split(",").filter(Boolean).map((x) => (x.startsWith(lg) ? x.slice(lg.length) : x.startsWith("lgo-") || x.length > 20 ? "" : x)).filter(Boolean);
    const own = d.legacy_no || poidOfOrder(d.order_id);
    const two = d.job_type === "דו צדדי" ? "דו צדדי" : "";
    const poids = [...new Set([own, ...parts].filter(Boolean))];
    // מה אפשר להחזיר: פקע מהישנה שנערכה כאן — להתעדכן משם; טיוטה שנפתחה / אוחדה כאן מקבצים ישנים — חזרה למסך הפתיחה
    const fix: ScreenRow["fix"] = d.side_b
      ? undefined
      : d.legacy_no
        ? d.legacy_sync
          ? undefined
          : { kind: "resync", woId: d.id, label: "להחזיר להתעדכן מהישנה" }
        : poids.length
          ? { kind: "reopen", woId: d.id, label: d.comb_code ? "לפרק — השורות חוזרות למסך הפתיחה" : two ? "להחזיר למסך הפתיחה (גם צד ב׳)" : "להחזיר למסך הפתיחה" }
          : undefined;
    return {
      key: d.id,
      no: d.comb_code || d.wo_no,
      poids,
      combo: d.side_b ? "צד ב׳ (דו צדדי)" : d.comb_code ? `איחוד ${d.comb_code}${two ? ` · ${two}` : ""}` : two,
      fix,
    };
  });

  // פקעות מהישנה שנערכו כאן (לא מתעדכנות משם) — אפשר להחזיר אותן להתעדכן
  const detached = new Map(
    (await sql<{ id: string; legacy_no: string }>`
      select id, legacy_no from work_orders where plant_id = ${plantId} and coalesce(legacy_no, '') <> '' and not legacy_sync and status <> 'cancelled'
    `).map((r) => [r.legacy_no, r.id]),
  );
  // בישנה בשחרור, ואין לה פקע כאן: נמחקה כאן, ולכן הסנכרון לא יוצר אותה מעצמו
  const haveWo = new Set(
    (await sql<{ legacy_no: string }>`select legacy_no from work_orders where plant_id = ${plantId} and legacy_no = any(${oldRelease.map((o) => o.poid)})`).map((r) => r.legacy_no),
  );
  const oldScreenOf = (poid: string) => (oldOpen.some((o) => o.poid === poid || o.parts.includes(poid)) ? "פתיחת פקע" : oldRelease.some((o) => o.poid === poid || o.parts.includes(poid)) ? "שחרור" : "");
  const newScreenOf = (poid: string) => (newOpen.some((n) => n.poids.includes(poid)) ? "פתיחת פקע" : newRelease.some((n) => n.poids.includes(poid)) ? "שחרור" : "");

  const compare = (oldRows: typeof oldOpen, newRows: NewRow[], here: string): ScreenRow[] => {
    const out: ScreenRow[] = [];
    const used = new Set<string>();
    for (const o of oldRows) {
      const ids = [o.poid, ...o.parts];
      const hits = newRows.filter((n) => n.poids.some((p) => ids.includes(p)));
      hits.forEach((h) => used.add(h.key));
      const kind = o.kind === "C" ? `גיליון${o.parts.length ? ` (${o.parts.join("+")})` : ""}` : "";
      if (hits.length) {
        out.push({ oldNo: o.poid, oldKind: kind, newNo: hits.map((h) => h.no).join(", "), combo: [...new Set(hits.map((h) => h.combo).filter(Boolean))].join(" · "), match: true, why: "" });
      } else {
        const elsewhere = newScreenOf(o.poid);
        const fix = detached.get(o.poid);
        out.push({ ref: { poids: ids }, oldNo: o.poid, oldKind: kind, newNo: "", combo: "", match: false, why: elsewhere ? `בחדשה במסך ${elsewhere}` : "לא במסך הזה בחדשה (נפתחה / שוחררה / לא יובאה)", fix: fix ? { kind: "resync", woId: fix, label: "להחזיר להתעדכן מהישנה" } : here === "שחרור" && !haveWo.has(o.poid) ? { kind: "reimport", woId: o.poid, label: REIMPORT } : undefined });
      }
    }
    for (const n of newRows) {
      if (used.has(n.key)) continue;
      const olds = n.poids.map((p) => ({ p, at: oldScreenOf(p) }));
      const why = !olds.length
        ? "נפתחה בחדשה — אין לה מקבילה בישנה"
        : olds.map((x) => (x.at ? `${x.p}: בישנה במסך ${x.at}` : `${x.p}: בישנה כבר לא במסכים האלה`)).join(" · ");
      out.push({ ref: here === "פתיחת פקע" ? { poids: n.poids, orderId: n.key } : { poids: n.poids, woId: n.key }, oldNo: n.poids.join("+"), oldKind: "", newNo: n.no, combo: n.combo, match: false, why, fix: n.fix });
    }
    void here;
    return out.sort((a, b) => Number(a.match) - Number(b.match) || a.newNo.localeCompare(b.newNo) || a.oldNo.localeCompare(b.oldNo));
  };

  return {
    open: compare(oldOpen, newOpen, "פתיחת פקע"),
    release: compare(oldRelease, newRelease, "שחרור"),
    oldOpen: oldOpen.length,
    oldRelease: oldRelease.length,
    newOpen: newOpen.length,
    newRelease: newRelease.length,
    releaseSince: old.filter((r) => r.screen === "release").reduce((m, r) => (!m || r.updated_at < m ? r.updated_at : m), ""),
  };
}

export type StationRow = ScreenRow & { oldQty: number | null; newQty: string; /** הפער אושר: התאמה מול חשבשבת (בעלים 1.11.2026). לא חוזרת לישנה מרשימה */ reconciled?: boolean };
export type StationCompare = { station: string; old: number; new: number; match: number; rows: StationRow[] };

const STATUS_HE: Record<string, string> = { draft: "בשחרור (טיוטה)", done: "הסתיימה", held: "מוחזקת", cancelled: "בוטלה", released: "ברצפה" };

/**
 * תחנה מול תחנה: לכל תחנה — הפקעות שהישנה מציגה בה היום (legacy_screens station:…) מול התור בחדשה (שלב פעיל בניתוב
 * של פקע ברצפה; פקעות משטח "X/מN" — תחת פקע האב). לכל פער — איפה היא בצד השני ולמה (נפתחה בחדשה, נערכה בחדשה ולא
 * מתעדכנת מהישנה, לא יובאה), ופער כמות גם כשהפקע באותה תחנה. פקע מהישנה שנערכה כאן — אפשר להחזיר להתעדכן משם.
 */
export async function stationCompare(plantId: string): Promise<{ stations: StationCompare[]; since: string }> {
  const sql = await getSql();
  const old = await sql<{ screen: string; poid: string; qty: string | null; updated_at: string }>`
    select screen, poid, qty::text as qty, updated_at::text as updated_at from legacy_screens where plant_id = ${plantId} and screen like 'station:%'
  `;
  const active = await sql<{ id: string; wo_no: string; legacy_no: string; legacy_sync: boolean; comb_code: string; qty: string; pallets_out: string; sheets: string; per_sheet: string; in_sheets: boolean; station: string }>`
    select w.id, w.wo_no, coalesce(w.legacy_no, '') as legacy_no, w.legacy_sync, w.comb_code, w.qty::text as qty,
           (select coalesce(sum(coalesce(pl.own_qty, pl.qty)), 0)::text from pallets pl where pl.source_wo_id = w.id and pl.kind = 'split') as pallets_out,
           o.qty_for_wo::text as sheets, o.per_sheet::text as per_sheet, w.qty_in_sheets as in_sheets, coalesce(st.name, s.center_id) as station
    from route_steps s join work_orders w on w.id = s.work_order_id
    join orders o on o.id = w.order_id
    left join plant_stages st on st.plant_id = w.plant_id and st.id = s.center_id
    where w.plant_id = ${plantId} and w.status = 'released' and s.status = 'active'
  `;
  const all = await sql<{ id: string; wo_no: string; legacy_no: string; legacy_sync: boolean; status: string }>`
    select id, wo_no, coalesce(legacy_no, '') as legacy_no, legacy_sync, status from work_orders where plant_id = ${plantId} and coalesce(legacy_no, '') <> ''
  `;
  const parts = await sql<{ parent_wo_id: string; legacy_no: string }>`
    select p.parent_wo_id, coalesce(cw.legacy_no, '') as legacy_no from wo_parts p left join work_orders cw on cw.id = p.child_wo_id
    where p.plant_id = ${plantId} and coalesce(cw.legacy_no, '') <> ''
  `;
  // הותאמו מול חשבשבת (hash-reconcile.ts): שם יצאה סחורה שהישנה לא יודעת עליה, אז הפער כאן הוא מה שאושר
  const reconciled = new Set(
    (await sql<{ work_order_id: string }>`
      select distinct work_order_id from movements where plant_id = ${plantId} and undone_at is null
        and ((kind = 'delivered' and summary like 'יצא בחשבשבת%') or (kind = 'shipped' and summary like 'יצאה ללקוח בחשבשבת%'))
    `).map((m) => m.work_order_id),
  );
  // כמות שתוקנה לפי הגיליון (192014C): בישנה נשאר המספר הישן, וזה לא פער
  const byCombo = new Map(
    (await sql<{ work_order_id: string; snapshot: unknown }>`
      select work_order_id, snapshot from movements where plant_id = ${plantId} and kind = 'legacy' and id like 'lgq-%'
    `).map((m) => [m.work_order_id, Number((typeof m.snapshot === "string" ? JSON.parse(m.snapshot) : (m.snapshot as { oldQty?: number }))?.oldQty) || 0]),
  );
  const isSplit = (a: { qty: string; sheets: string; per_sheet: string; in_sheets: boolean }) => a.in_sheets && Number(a.per_sheet) > 1 && Number(a.qty) === Number(a.sheets) * Number(a.per_sheet);
  const DETACHED = "נערכה בחדשה — לא מתעדכנת מהישנה";
  const RECONCILED = "הותאמה מול חשבשבת";
  const BACK_RECONCILED = "להחזיר להתעדכן מהישנה (התעודות מחשבשבת נשארות)";
  const REOPEN_RECONCILED = "לפתוח שוב כמו בישנה (התעודות מחשבשבת נשארות)";
  const byNo = new Map(all.map((w) => [w.wo_no, w]));
  const byLegacy = new Map(all.map((w) => [w.legacy_no, w]));
  const activeAt = new Map<string, string[]>();
  for (const a of active) {
    const base = a.wo_no.split("/")[0]!;
    const legacy = a.legacy_no || byNo.get(base)?.legacy_no || "";
    if (legacy) activeAt.set(legacy, [...new Set([...(activeAt.get(legacy) ?? []), a.station])]);
  }
  const oldAt = new Map<string, string[]>();
  for (const o of old) oldAt.set(o.poid, [...(oldAt.get(o.poid) ?? []), o.screen.slice("station:".length)]);

  const names = [...new Set([...old.map((o) => o.screen.slice("station:".length)), ...active.map((a) => a.station)])];
  const fmt = (n: number) => n.toLocaleString("he-IL");
  const stations = names.map((station): StationCompare => {
    // בחדשה: שורה לכל פקע ראשית (משטחים תחת האב)
    const here = new Map<string, { no: string; poids: string[]; woId: string; detached: boolean; qty: string; sameQty: number[]; combo: string }>();
    for (const a of active.filter((x) => x.station === station)) {
      const base = a.wo_no.split("/")[0]!;
      const parent = byNo.get(base);
      const key = parent?.id ?? a.id;
      const legacy = a.legacy_no || parent?.legacy_no || "";
      const poids = [legacy, ...parts.filter((p) => p.parent_wo_id === key).map((p) => p.legacy_no)].filter(Boolean);
      const prev = here.get(key);
      here.set(key, {
        no: a.comb_code || base,
        poids: [...new Set([...(prev?.poids ?? []), ...poids])],
        woId: key,
        detached: Boolean(legacy) && !(parent ?? a).legacy_sync,
        // אחרי השטאנץ הכמות כבר ביחידות (גיליונות × יח׳ במבלט). בישנה המסך מציג יחידות, ועד הריצה הלילית נשמרים שם הגיליונות: שני המספרים הם אותה כמות.
        // כמות ששינו כאן אינה המכפלה הזאת, ונשארת פער
        qty: prev?.qty || (a.wo_no === base ? `${fmt(Number(a.qty))} ${a.in_sheets && !isSplit(a) ? "גיליונות" : "יח׳"}` : ""),
        sameQty: prev?.sameQty.length ? prev.sameQty : a.wo_no === base ? [Number(a.qty), Number(a.qty) + Number(a.pallets_out), ...(isSplit(a) ? [Number(a.sheets)] : []), ...(byCombo.get(a.id) ? [byCombo.get(a.id)!] : [])] : [],
        combo: a.comb_code ? `איחוד ${a.comb_code}` : "",
      });
    }
    const newRows = [...here.values()];
    const oldRows = old.filter((o) => o.screen === `station:${station}`);
    const rows: StationRow[] = [];
    const used = new Set<string>();
    for (const o of oldRows) {
      const hit = newRows.find((n) => n.poids.includes(o.poid));
      const oldQty = o.qty === null ? null : Number(o.qty);
      if (hit) {
        used.add(hit.woId);
        const qtyGap = oldQty !== null && hit.qty && !hit.sameQty.includes(oldQty) ? `כמות: בישנה ${fmt(oldQty)} · בחדשה ${hit.qty}` : "";
        const approved = reconciled.has(hit.woId);
        rows.push({
          ref: { poids: [o.poid], woId: hit.woId }, oldNo: o.poid, oldKind: "", newNo: hit.no, combo: hit.combo, match: !qtyGap, why: [qtyGap, qtyGap && hit.detached ? (approved ? RECONCILED : DETACHED) : ""].filter(Boolean).join(" · "),
          fix: qtyGap && hit.detached ? { kind: "resync", woId: hit.woId, label: approved ? BACK_RECONCILED : "להחזיר להתעדכן מהישנה" } : undefined,
          oldQty, newQty: hit.qty, reconciled: Boolean(qtyGap && hit.detached && approved) || undefined,
        });
        continue;
      }
      const wo = byLegacy.get(o.poid);
      const where = activeAt.get(o.poid);
      const approved = wo ? reconciled.has(wo.id) : false;
      const why = !wo
        ? "לא יובאה לחדשה"
        : [
            wo.status !== "released" ? `בחדשה ${STATUS_HE[wo.status] ?? wo.status}` : where?.length ? `בחדשה בתחנה ${where.join(", ")}` : "בחדשה ברצפה בלי תחנה פעילה",
            wo.legacy_sync ? "" : approved ? RECONCILED : DETACHED,
          ].filter(Boolean).join(" · ");
      rows.push({ ref: { poids: [o.poid], woId: wo?.id }, oldNo: o.poid, oldKind: "", newNo: wo?.wo_no ?? "", combo: "", match: false, why, fix: wo && !wo.legacy_sync ? { kind: "resync", woId: wo.id, label: approved ? (wo.status === "done" ? REOPEN_RECONCILED : BACK_RECONCILED) : "להחזיר להתעדכן מהישנה" } : undefined, oldQty, newQty: "", reconciled: (wo && !wo.legacy_sync && approved) || undefined });
    }
    for (const n of newRows) {
      if (used.has(n.woId)) continue;
      const why = !n.poids.length
        ? "נפתחה בחדשה — אין לה מקבילה בישנה"
        : [
            n.poids.map((p) => (oldAt.get(p)?.length ? `${p}: בישנה בתחנה ${oldAt.get(p)!.join(", ")}` : `${p}: בישנה לא באף תחנה (שחרור / הסתיימה)`)).join(" · "),
            n.detached ? (reconciled.has(n.woId) ? RECONCILED : DETACHED) : "",
          ].filter(Boolean).join(" · ");
      rows.push({ ref: { poids: n.poids, woId: n.woId }, oldNo: n.poids.join("+"), oldKind: "", newNo: n.no, combo: n.combo, match: false, why, fix: n.detached ? { kind: "resync", woId: n.woId, label: reconciled.has(n.woId) ? BACK_RECONCILED : "להחזיר להתעדכן מהישנה" } : undefined, oldQty: null, newQty: n.qty, reconciled: (n.detached && reconciled.has(n.woId)) || undefined });
    }
    rows.sort((a, b) => Number(a.match) - Number(b.match) || a.newNo.localeCompare(b.newNo) || a.oldNo.localeCompare(b.oldNo));
    return { station, old: oldRows.length, new: newRows.length, match: rows.filter((r) => r.match).length, rows };
  });
  stations.sort((a, b) => (b.rows.length - b.match) - (a.rows.length - a.match) || a.station.localeCompare(b.station));
  return { stations, since: old.reduce((m, r) => (!m || r.updated_at < m ? r.updated_at : m), "") };
}
