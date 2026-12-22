/**
 * ניתוב ותחנות מהמערכת הישנה → route_steps ודיווחים (runs) במערכת החדשה. כללים טהורים; הכתיבה ב־sync.server.ts.
 *
 * אושר (2026-10-04):
 * • ניתוב = Tbl_PO_Actual_Route לפי Sequence (ואם אין — tbl_POSteps לפי סדר הפתיחה). תחנה לפי שם זהה; "פוייל" = פויל.
 * • סטטוס תחנה: פקע שהסתיימה — הכל עבר; טיוטה — הכל ממתין; ברצפה — התחנה הראשונה שיש בה עבודה פתוחה היא הנוכחית.
 * • דיווחים: כמות טובה (tbl_POStepProduced) ופחת (tbl_POStepScrap) לכל תחנה, עם המפעיל, המכונה והזמן.
 *   ביטול בישנה מוחק את הרשומה המקורית — מה שקיים הוא מה שנשאר, וההיסטוריה של הביטולים נקראת מ־tbl_UndoTransaction.
 *
 * לא עושה: לא כותב למסד ולא מחליט על קשר חסר (תחנה / מכונה לא מוכרת נעצרת לשאלה).
 */

export type LegacyRouteRow = { POID: string; StepID: string; Sequence: number; Rework?: boolean | number | null };
export type LegacyStepRow = {
  POSUID: string;
  POID: string;
  StepID: string;
  Status?: string | null;
  CurrentQty?: number | null;
  Created?: string | null;
  EndTime?: string | null;
  InProcessDate?: string | null;
  UserID?: string | null;
  EndUserID?: string | null;
};
export type LegacyQtyRow = { POID: string; StepID: string; Qty: number; Created: string; UserID?: string | null; Reason?: string | null };
export type LegacyMachineRow = { POID: string; StepID: string; MachineID: string; Created: string; UserID?: string | null };
export type LegacyTransferRow = { UID: string; POIDt: string; StepIDo?: string | null; StepIDt?: string | null; TransferredQty?: number | null; Created: string; UserID?: string | null };
export type LegacyUndoRow = { UID: string; POID: string; TransactionCode?: string | null; FromStepID?: string | null; ToStepID?: string | null; FromQty?: number | null; UndoCreated: string; UndoUserID?: string | null };
export type LegacyStepTagRow = { POID: string; StepID?: string | null; TagDefId: string; Value: string };

/** שמות תחנות בישנה שאינם זהים לחדשה */
const ALIASES: Record<string, string> = { "פוייל": "פויל" };

export function stationName(old: string): string {
  const name = (old ?? "").trim();
  return ALIASES[name] ?? name;
}

export type RoutePos = { centerId: string; oldName: string; rework: boolean; status: "done" | "active" | "pending" };

/**
 * הניתוב והסטטוס של כל תחנה. centerOf: שם תחנה (אחרי כינוי) → מזהה תחנה בחדשה, או "" כשאין.
 * unknown: שמות שלא נמצאו — הפקע נעצרת לשאלה.
 */
export function buildRoute(
  woStatus: string,
  route: LegacyRouteRow[],
  steps: LegacyStepRow[],
  centerOf: (name: string) => string,
  /** התחנות שהפקע מוצגת בהן היום בישנה (שלב שלא נסגר בניתוב MASTER). כשיש — הן הפעילות */
  openSteps?: string[],
): { positions: RoutePos[]; unknown: string[] } {
  const ordered = route.length
    ? [...route].sort((a, b) => Number(a.Sequence) - Number(b.Sequence)).map((r) => ({ name: r.StepID, rework: Boolean(r.Rework) }))
    : [...steps]
        .sort((a, b) => String(a.Created ?? "").localeCompare(String(b.Created ?? "")))
        .map((s) => s.StepID)
        .filter((name, i, all) => all.indexOf(name) === i)
        .map((name) => ({ name, rework: false }));
  const unknown: string[] = [];
  const seen = new Map<string, number>();
  const positions: RoutePos[] = [];
  for (const r of ordered) {
    const centerId = centerOf(stationName(r.name));
    if (!centerId) {
      if (!unknown.includes(r.name)) unknown.push(r.name);
      continue;
    }
    const pass = (seen.get(centerId) ?? 0) + 1;
    seen.set(centerId, pass);
    positions.push({ centerId, oldName: r.name, rework: r.rework || pass > 1, status: "pending" });
  }
  // הפקע עומדת בישנה בתחנה שלא בניתוב שלה ("פתיחה → אריזה", 192785: הניתוב נייר, שטאנץ, הדבקה): היא שם, כמו בישנה. לפני ההמתנה למשלוח
  if (woStatus === "released") {
    for (const name of new Set((openSteps ?? []).map(stationName).filter(Boolean))) {
      const centerId = centerOf(name);
      if (!centerId || positions.some((p) => stationName(p.oldName) === name)) continue;
      const ship = positions.findIndex((p) => stationName(p.oldName) === "ממתין למשלוח");
      positions.splice(ship < 0 ? positions.length : ship, 0, { centerId, oldName: name, rework: false, status: "pending" });
    }
  }
  if (!positions.length) return { positions, unknown };
  if (woStatus === "done" || woStatus === "cancelled") {
    for (const p of positions) p.status = "done";
    return { positions, unknown };
  }
  if (woStatus === "draft") return { positions, unknown };
  const byName = (name: string) => steps.filter((s) => stationName(s.StepID) === stationName(name));
  // כמו מסך התחנה בישנה: כל תחנה שיש בה שלב פתוח — פעילה; לפני הראשונה ומה שכבר נסגר — עבר; השאר ממתין
  const openSet = new Set((openSteps ?? []).map(stationName).filter(Boolean));
  const first = positions.findIndex((p) => openSet.has(stationName(p.oldName)));
  if (openSet.size && first >= 0) {
    const used = new Set<string>();
    positions.forEach((p, i) => {
      const name = stationName(p.oldName);
      if (openSet.has(name) && !used.has(name)) {
        used.add(name);
        p.status = "active";
      } else p.status = i < first || byName(p.oldName).length > 0 ? "done" : "pending";
    });
    return { positions, unknown };
  }
  // ברצפה: איפה העבודה עכשיו — תחנה עם כמות שיושבת בה או שלב שלא נסגר
  const open = (rows: LegacyStepRow[]) => rows.some((s) => Number(s.CurrentQty) > 0 || (s.Status ?? "").toLowerCase() !== "closed");
  let at = positions.findIndex((p) => open(byName(p.oldName)));
  if (at < 0) {
    // הכל סגור: הנוכחית היא הראשונה שעוד לא נפתחה בכלל
    at = positions.findIndex((p) => byName(p.oldName).length === 0);
    if (at < 0) at = positions.length - 1;
  }
  positions.forEach((p, i) => (p.status = i < at ? "done" : i === at ? "active" : "pending"));
  return { positions, unknown };
}

export type RunPlan = {
  seq: number;
  centerId: string;
  good: number;
  scrap: number;
  machine: string;
  operator: string;
  startedAt: string;
  finishedAt: string;
};

const minTime = (values: (string | null | undefined)[]) => values.filter((v): v is string => Boolean(v)).sort()[0] ?? "";
const maxTime = (values: (string | null | undefined)[]) => values.filter((v): v is string => Boolean(v)).sort().at(-1) ?? "";

/** דיווח אחד לכל תחנה שיש בה כמות או פחת (לא ל"ממתין למשלוח" — שם זו קליטה למחסן, לא ייצור) */
export function buildRuns(
  positions: RoutePos[],
  steps: LegacyStepRow[],
  produced: LegacyQtyRow[],
  scrap: LegacyQtyRow[],
  machines: LegacyMachineRow[],
): RunPlan[] {
  const out: RunPlan[] = [];
  const used = new Set<string>();
  positions.forEach((p, i) => {
    if (p.centerId === "ship" || used.has(p.oldName)) return;
    // מעבר שני באותה תחנה: הדיווחים של הישנה רשומים על התחנה ולא על המעבר — נכנסים למעבר הראשון
    used.add(p.oldName);
    const same = (s: { StepID: string }) => stationName(s.StepID) === stationName(p.oldName);
    const good = produced.filter(same);
    const bad = scrap.filter(same);
    const goodQty = good.reduce((n, r) => n + (Number(r.Qty) || 0), 0);
    const scrapQty = bad.reduce((n, r) => n + (Number(r.Qty) || 0), 0);
    if (!goodQty && !scrapQty) return;
    const step = steps.filter(same);
    const uses = machines.filter(same).sort((a, b) => a.Created.localeCompare(b.Created));
    const last = [...good, ...bad].sort((a, b) => a.Created.localeCompare(b.Created)).at(-1);
    out.push({
      seq: i + 1,
      centerId: p.centerId,
      good: goodQty,
      scrap: scrapQty,
      machine: uses.at(-1)?.MachineID?.trim() ?? "",
      operator: last?.UserID ?? uses.at(-1)?.UserID ?? "",
      startedAt: minTime([...step.map((s) => s.InProcessDate), ...uses.map((u) => u.Created), ...good.map((g) => g.Created), ...bad.map((b) => b.Created)]),
      finishedAt: maxTime([...good.map((g) => g.Created), ...bad.map((b) => b.Created), ...step.map((s) => s.EndTime)]),
    });
  });
  return out;
}
