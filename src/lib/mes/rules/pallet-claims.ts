/**
 * LOGIX שלב 1, דוח הגירה בקריאה בלבד (audit/LOGIX-plan-for-GPT.md, "הגירה"): כל טענה של חלק פקע בלוח (truck_planned_jobs.wo_ids)
 * ממוינת, מול הפקעות, הסריקות והתעודות. טהור — לשרת ולבדיקות. לא בוחר אף פעם מי צודק בכפילות.
 *
 * - explicit: לחלק נבחרו משטחים, וכולם עדיין בממתין למשלוח.
 * - implicit: חלק 1 בלי בחירה = "כל מה שנותר" (מה שבממתין ולא בחלק אחר).
 * - unassigned: החלק שמור (פיצול / מקום) בלי משאית.
 * - stale: יום שעבר, או משטח שכבר בתעודה, בסריקה, יצא מהממתין או לא קיים.
 * - conflicting: אותו משטח ביותר מחלק אחד, או חלק נוסף ריק (הסידור יספור "כל מה שנותר" גם בו וגם בחלק 1).
 * - intent: לפקע אין עדיין משטחים בממתין (עוד בייצור) — שיבוץ מותנה מלוח השבוע, לא שריון.
 * - quantity: החלק מתוכנן לפי כמות (DISPATCH-V2, the owner 1.12: plan_pallets / plan_qty). אין שריון לפי משטח: המשטחים נקבעים בסריקת
 *   ההעמסה, וכל משטח של הפקע נספר. גם חלק 1 "כל מה שנותר" לא משריין כשחלק אחר של אותה הזמנה מתוכנן לפי כמות (אי אפשר לדעת מה נותר).
 */

export type ClaimClass = "explicit" | "implicit" | "unassigned" | "stale" | "conflicting" | "intent" | "quantity";
export const CLAIM_CLASS_LABEL: Record<ClaimClass, string> = {
  explicit: "מפורשת",
  implicit: "משתמעת (כל מה שנותר)",
  unassigned: "לא משובצת",
  stale: "ישנה",
  conflicting: "סותרת",
  intent: "כוונה (עוד בייצור)",
  quantity: "כמות (המשטחים נקבעים בסריקה)",
};

/** byQty: החלק מתוכנן לפי כמות (plan_pallets / plan_qty), בלי מספרי משטחים */
export type PlannedPart = { orderId: string; part: number; woIds: string[]; deviceId: string | null; day: string; byQty?: boolean };
/** משטח של הזמנה: waiting = בממתין למשלוח ולא בתעודה, טיוטה או סריקה */
export type PalletFact = { woId: string; orderId: string; waiting: boolean; noteId: string | null; inScan: boolean };

export type ClaimRow = PlannedPart & { cls: ClaimClass; label: string; pallets: string[]; reasons: string[] };
export type DuplicateClaim = { woId: string; claims: { orderId: string; part: number }[] };

export function classifyClaims(parts: PlannedPart[], pallets: PalletFact[], today: string): { rows: ClaimRow[]; duplicates: DuplicateClaim[] } {
  const byId = new Map(pallets.map((p) => [p.woId, p]));
  // אותו משטח בבחירה של יותר מחלק אחד
  const owners = new Map<string, Map<string, { orderId: string; part: number }>>();
  for (const p of parts)
    for (const w of new Set(p.woIds)) {
      if (!owners.has(w)) owners.set(w, new Map());
      owners.get(w)!.set(`${p.orderId}|${p.part}`, { orderId: p.orderId, part: p.part });
    }
  const duplicates: DuplicateClaim[] = [...owners]
    .filter(([, m]) => m.size > 1)
    .map(([woId, m]) => ({ woId, claims: [...m.values()].sort((a, b) => a.orderId.localeCompare(b.orderId) || a.part - b.part) }))
    .sort((a, b) => a.woId.localeCompare(b.woId));
  const dup = new Set(duplicates.map((d) => d.woId));

  const qtyOrders = new Set(parts.filter((p) => p.byQty).map((p) => p.orderId));
  const rows = parts.map((p): ClaimRow => {
    const reasons: string[] = [];
    // לפי כמות: לא משריינים משטח מסוים (גם לא "כל מה שנותר" של חלק 1 באותה הזמנה)
    if (p.byQty || (qtyOrders.has(p.orderId) && !p.woIds.length)) {
      reasons.push(p.byQty ? "מתוכנן לפי כמות: המשטחים נקבעים בסריקת ההעמסה" : "חלק אחר של ההזמנה מתוכנן לפי כמות: אין שריון של מה שנותר");
      if (p.day < today) reasons.push(`משובץ ליום שעבר (${p.day})`);
      return { ...p, cls: "quantity", label: CLAIM_CLASS_LABEL.quantity, pallets: [], reasons };
    }
    const waitingOfOrder = pallets.filter((x) => x.orderId === p.orderId && x.waiting);
    let resolved: string[];
    if (p.woIds.length) {
      resolved = p.woIds.filter((w) => byId.get(w)?.waiting && !dup.has(w));
      for (const w of p.woIds) {
        const f = byId.get(w);
        if (dup.has(w)) reasons.push(`משטח ${w} גם בחלק אחר`);
        else if (!f) reasons.push(`משטח ${w} לא נמצא`);
        else if (f.orderId !== p.orderId) reasons.push(`משטח ${w} של הזמנה אחרת`);
        else if (f.noteId) reasons.push(`משטח ${w} כבר בתעודה`);
        else if (f.inScan) reasons.push(`משטח ${w} בסריקה`);
        else if (!f.waiting) reasons.push(`משטח ${w} לא בממתין למשלוח`);
      }
    } else {
      const taken = new Set(parts.filter((o) => o.orderId === p.orderId && o.part !== p.part).flatMap((o) => o.woIds));
      resolved = p.part === 1 ? waitingOfOrder.map((x) => x.woId).filter((w) => !taken.has(w)) : [];
      if (p.part !== 1) reasons.push("חלק נוסף בלי משטחים: הסידור סופר בו את מה שנותר גם בחלק 1");
    }
    if (p.day < today) reasons.push(`משובץ ליום שעבר (${p.day})`);
    const conflicting = p.woIds.some((w) => dup.has(w)) || (!p.woIds.length && p.part !== 1);
    const stale = p.day < today || p.woIds.some((w) => !dup.has(w) && !byId.get(w)?.waiting);
    const cls: ClaimClass = conflicting
      ? "conflicting"
      : stale
        ? "stale"
        : !waitingOfOrder.length
          ? "intent"
          : !p.deviceId
            ? "unassigned"
            : p.woIds.length
              ? "explicit"
              : "implicit";
    if (cls === "intent") reasons.push("לפקע אין עדיין משטחים בממתין למשלוח");
    return { ...p, cls, label: CLAIM_CLASS_LABEL[cls], pallets: cls === "intent" ? [] : resolved, reasons };
  });
  return { rows, duplicates };
}

/** תביעה אחת על משטח, לצורך השוואה בין הישן (wo_ids / delivery_pallets) לחדש (pallet_reservations) */
export type Claim = { woId: string; orderId: string; kind: "part" | "note"; part: number | null; deliveryId: string | null; day: string | null; deviceId: string | null };
export type ClaimDiff = { woId: string; old: Claim | null; now: Claim | null; why: string };

/**
 * השוואה יומית: מה שהישן אומר מול מה שבטבלת השריון. טהור, בקריאה בלבד — לא מתקן.
 * same = אותו משטח, אותו סוג ואותו חלק / תעודה (יום ומשאית נבדקים בנפרד).
 */
export function compareClaims(old: Claim[], now: Claim[]): { same: number; diffs: ClaimDiff[] } {
  const o = new Map(old.map((c) => [c.woId, c]));
  const n = new Map(now.map((c) => [c.woId, c]));
  const diffs: ClaimDiff[] = [];
  let same = 0;
  for (const w of [...new Set([...o.keys(), ...n.keys()])].sort()) {
    const a = o.get(w) ?? null;
    const b = n.get(w) ?? null;
    if (!a) diffs.push({ woId: w, old: null, now: b, why: "רק בטבלה החדשה" });
    else if (!b) diffs.push({ woId: w, old: a, now: null, why: "רק בישן" });
    else if (a.kind !== b.kind) diffs.push({ woId: w, old: a, now: b, why: a.kind === "note" ? "בישן בתעודה, בחדש בחלק" : "בישן בחלק, בחדש בתעודה" });
    else if (a.kind === "note" ? a.deliveryId !== b.deliveryId : a.orderId !== b.orderId || a.part !== b.part) diffs.push({ woId: w, old: a, now: b, why: a.kind === "note" ? "תעודה אחרת" : "חלק אחר" });
    else if (a.kind === "part" && ((a.day ?? "") !== (b.day ?? "") || (a.deviceId ?? "") !== (b.deviceId ?? ""))) diffs.push({ woId: w, old: a, now: b, why: "יום או משאית אחרים" });
    else same++;
  }
  return { same, diffs };
}
