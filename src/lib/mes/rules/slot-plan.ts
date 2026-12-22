/**
 * שיבוץ פקע מאוחדת לפי מקומות בגיליון — לפי היחס בין הכמויות, לא שווה בשווה.
 *
 * מקומות = יחידות על הגיליון × חיתוך (למשל 20 יחידות, חיתוך לחצי → 40 מקומות).
 * פריסה אחת: לכל פקע ⌈כמות ÷ גיליונות⌉ מקומות, ומחפשים את מספר הגיליונות הקטן ביותר שבו סך המקומות נכנס בגיליון.
 * כשהיחס לא נכנס בגיליון אחד בלי עודף גדול — פורסים על 2–3 פריסות (קבוצות לפי גודל הכמות), כל אחת עם הגיליונות שלה.
 * בוחרים: הכי מעט גיליונות בסך הכל; בשוויון — פחות פריסות; ואז פחות עודף; ואז גיליונות מלאים.
 * כמות ההזמנה לא משתנה. עודף (מה שיוצא מעל הכמות) מוצג לכל פקע; יתרה לא נוצרת — כל פקע מקבלת לפחות את הכמות שלה.
 * לא עושה: לא קורא ולא כותב למסד.
 */

export type SlotPart = { label: string; qty: number };
export type SlotLayout = {
  /** גיליונות שמריצים בפריסה הזו */
  sheets: number;
  /** מקומות לכל פקע בפריסה (0 = לא בפריסה), לפי סדר הפקעות שנכנסו */
  slots: number[];
  used: number;
  empty: number;
};
export type SlotPlanRow = { label: string; qty: number; layout: number; slots: number; sheets: number; produced: number; excess: number };
export type SlotPlan = {
  slotsPerSheet: number;
  layouts: SlotLayout[];
  rows: SlotPlanRow[];
  totalSheets: number;
  /** הגבול התחתון: סך הכמות ÷ מקומות */
  lowerBound: number;
  excess: number;
};

/** פריסה אחת לקבוצה: הכי מעט גיליונות שבהם Σ⌈כמות ÷ גיליונות⌉ ≤ מקומות. null = אי אפשר (יותר פקעות ממקומות) */
export function singleLayout(qtys: number[], slots: number): { sheets: number; slots: number[] } | null {
  if (!qtys.length || qtys.length > slots) return null;
  const need = (s: number) => qtys.reduce((sum, q) => sum + Math.max(1, Math.ceil(q / s)), 0);
  let lo = Math.max(1, Math.ceil(qtys.reduce((a, b) => a + b, 0) / slots));
  let hi = Math.max(lo, ...qtys);
  if (need(hi) > slots) return null;
  // Σ⌈q/S⌉ יורד ככל ש־S עולה: חיפוש בינארי על S הקטן ביותר שנכנס
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (need(mid) <= slots) hi = mid;
    else lo = mid + 1;
  }
  return { sheets: lo, slots: qtys.map((q) => Math.max(1, Math.ceil(q / lo))) };
}

type Group = { idx: number[]; sheets: number; slots: number[] };
type Candidate = { groups: Group[]; sheets: number; excess: number; empty: number };

/** כל החלוקות של n פקעות לקבוצות (לא רק רצופות), עד maxGroups קבוצות ועד slots פקעות בקבוצה */
function allPartitions(n: number, maxGroups: number, slots: number): number[][][] {
  const out: number[][][] = [];
  const groups: number[][] = [];
  const walk = (i: number) => {
    if (i === n) {
      out.push(groups.map((g) => [...g]));
      return;
    }
    for (const g of groups) {
      if (g.length >= slots) continue;
      g.push(i);
      walk(i + 1);
      g.pop();
    }
    if (groups.length < maxGroups) {
      groups.push([i]);
      walk(i + 1);
      groups.pop();
    }
  };
  walk(0);
  return out;
}

/** סט לכל קבוצה: הכי מעט גיליונות שבהם הפקעות נכנסות. null = קבוצה שלא נכנסת */
function evaluate(qtys: number[], slots: number, partition: number[][]): Candidate | null {
  const groups: Group[] = [];
  for (const idx of partition) {
    const lay = singleLayout(idx.map((i) => qtys[i]!), slots);
    if (!lay) return null;
    groups.push({ idx, sheets: lay.sheets, slots: lay.slots });
  }
  const sheets = groups.reduce((sum, g) => sum + g.sheets, 0);
  const excess = groups.reduce((sum, g) => sum + g.idx.reduce((e, i, k) => e + g.slots[k]! * g.sheets - qtys[i]!, 0), 0);
  const empty = groups.reduce((sum, g) => sum + (slots - g.slots.reduce((x, y) => x + y, 0)), 0);
  return { groups, sheets, excess, empty };
}

/** הכי מעט גיליונות; בשוויון — פחות סטים, ואז פחות עודף, ואז גיליונות מלאים */
function compare(x: Candidate, y: Candidate): number {
  return x.sheets - y.sheets || x.groups.length - y.groups.length || x.excess - y.excess || x.empty - y.empty;
}

function toPlan(parts: SlotPart[], slots: number, best: Candidate): SlotPlan {
  const total = parts.reduce((sum, p) => sum + Math.max(1, Math.round(p.qty)), 0);
  const rows: SlotPlanRow[] = parts.map((p) => ({ label: p.label, qty: Math.round(p.qty), layout: 0, slots: 0, sheets: 0, produced: 0, excess: 0 }));
  // הסטים לפי הגיליונות (הגדול קודם), כדי שסט 1 יהיה תמיד ההרצה הגדולה
  const ordered = [...best.groups].sort((x, y) => y.sheets - x.sheets || x.idx[0]! - y.idx[0]!);
  const layouts: SlotLayout[] = ordered.map((g, li) => {
    const perPart = parts.map(() => 0);
    g.idx.forEach((i, k) => {
      perPart[i] = g.slots[k]!;
      const produced = g.slots[k]! * g.sheets;
      rows[i] = { ...rows[i]!, layout: li + 1, slots: g.slots[k]!, sheets: g.sheets, produced, excess: produced - rows[i]!.qty };
    });
    const used = g.slots.reduce((x, y) => x + y, 0);
    return { sheets: g.sheets, slots: perPart, used, empty: slots - used };
  });
  return { slotsPerSheet: slots, layouts, rows, totalSheets: best.sheets, lowerBound: Math.ceil(total / slots), excess: best.excess };
}

/**
 * הכי טוב מבין חלוקות רצופות (לפי כמות, מהגדולה), בכל מספר סטים: תכנון דינמי. setPenalty — "מחיר" בגיליונות לכל סט
 * (0 — רק גיליונות; גדול — פחות סטים, פחות החלפות לוחות).
 */
function contiguousBest(order: number[], qtys: number[], slots: number, setPenalty: number): number[][] | null {
  const n = order.length;
  const cost: (number | null)[][] = Array.from({ length: n + 1 }, () => Array(n + 1).fill(null));
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j <= Math.min(n, i + slots); j++) cost[i]![j] = singleLayout(order.slice(i, j).map((x) => qtys[x]!), slots)?.sheets ?? null;
  const best: number[] = Array(n + 1).fill(Infinity);
  const from: number[] = Array(n + 1).fill(-1);
  best[0] = 0;
  for (let j = 1; j <= n; j++)
    for (let i = Math.max(0, j - slots); i < j; i++) {
      const c = cost[i]![j];
      if (c === null || best[i] === Infinity) continue;
      const v = best[i]! + c + setPenalty;
      if (v < best[j]!) {
        best[j] = v;
        from[j] = i;
      }
    }
  if (best[n] === Infinity) return null;
  const groups: number[][] = [];
  for (let j = n; j > 0; j = from[j]!) groups.unshift(order.slice(from[j]!, j));
  return groups;
}

/** שיפור מקומי: להעביר פקע לסט אחר, או להחליף שתי פקעות בין סטים — כל עוד יוצא טוב יותר (קודם גיליונות) */
function improve(partition: number[][], qtys: number[], slots: number): Candidate {
  let groups = partition.map((g) => [...g]);
  let cur = evaluate(qtys, slots, groups)!;
  for (let round = 0; round < 60; round++) {
    let moved = false;
    for (let a = 0; a < groups.length && !moved; a++) {
      for (let k = 0; k < groups[a]!.length && !moved; k++) {
        for (let b = 0; b < groups.length && !moved; b++) {
          if (a === b) continue;
          const job = groups[a]![k]!;
          // העברה
          if (groups[b]!.length < slots) {
            const next = groups.map((g) => [...g]);
            next[a]!.splice(k, 1);
            next[b]!.push(job);
            const c = evaluate(qtys, slots, next.filter((g) => g.length));
            if (c && compare(c, cur) < 0) {
              groups = next.filter((g) => g.length);
              cur = c;
              moved = true;
              break;
            }
          }
          // החלפה
          for (let m = 0; m < groups[b]!.length; m++) {
            const next = groups.map((g) => [...g]);
            next[a]![k] = groups[b]![m]!;
            next[b]![m] = job;
            const c = evaluate(qtys, slots, next);
            if (c && compare(c, cur) < 0) {
              groups = next;
              cur = c;
              moved = true;
              break;
            }
          }
        }
      }
    }
    if (!moved) break;
  }
  return cur;
}

/**
 * כל האפשרויות לשבץ פקעות לסטים (לא רק פקעות סמוכות בכמות): עד 10 פקעות — כל החלוקות;
 * יותר (גם 30) — הכי טוב מבין החלוקות הרצופות, ואחריו שיפור מקומי (העברות והחלפות בין סטים), בכמה רמות של "פחות סטים".
 * מספר הסטים: עד maxLayouts, ולפחות כמה שצריך כדי שכל הפקעות ייכנסו (יותר פקעות ממקומות). ממוינות: הכי מעט גיליונות קודם,
 * ובתוכן תמיד הטובה ביותר לכל מספר סטים (pickOptions).
 * maxLayouts = 1 — רק סט אחד (פריסה אחת).
 */
export function planOptions(parts: SlotPart[], slotsPerSheet: number, opts: { maxLayouts?: number; limit?: number } = {}): SlotPlan[] {
  const slots = Math.floor(slotsPerSheet);
  const n = parts.length;
  if (!n || slots < 1) return [];
  const qtys = parts.map((p) => Math.max(1, Math.round(p.qty)));
  const asked = opts.maxLayouts ?? 3;
  const maxLayouts = asked <= 1 ? 1 : n > 10 ? n : Math.min(n, Math.max(asked, Math.ceil(n / slots)));
  const found: Candidate[] = [];
  if (n <= 10) {
    for (const partition of allPartitions(n, maxLayouts, slots)) {
      const c = evaluate(qtys, slots, partition);
      if (c) found.push(c);
    }
  } else {
    const order = qtys.map((q, i) => ({ q, i })).sort((x, y) => y.q - x.q || x.i - y.i).map((x) => x.i);
    if (maxLayouts === 1) {
      const c = evaluate(qtys, slots, [order]);
      if (c) found.push(c);
    } else {
      const total = qtys.reduce((x, y) => x + y, 0);
      // מחיר לסט: 0 (רק גיליונות), ואז יותר ויותר — אפשרויות עם פחות סטים
      for (const penalty of [0, total / slots / 50, total / slots / 10, total / slots / 3, total]) {
        const start = contiguousBest(order, qtys, slots, penalty);
        if (!start) continue;
        const c = evaluate(qtys, slots, start);
        if (c) found.push(c);
        found.push(improve(start, qtys, slots));
      }
    }
  }
  found.sort(compare);
  // אותה חלוקה פעם אחת
  const seen = new Set<string>();
  const unique: Candidate[] = [];
  for (const c of found) {
    const key = c.groups.map((g) => [...g.idx].sort((x, y) => x - y).join(",")).sort().join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(c);
  }
  return pickOptions(unique, opts.limit ?? 6).map((c) => toPlan(parts, slots, c));
}

/**
 * מה מוצג מתוך כל האפשרויות (ממוינות, הכי מעט גיליונות קודם): הראשונה תמיד, ואחריה הטובה ביותר לכל מספר סטים מ־2 ומעלה,
 * ורק אז השאר לפי הסדר. בלי זה, כשכל 6 הראשונות היו 3 סטים, שני סטים לא הוצעו בכלל (בעלים 25.11, COMB/0066:
 * "המערכת לא הציעה לי אפשרות של שני סטים"). פריסה אחת יש לה שורה משלה במסך. התוצאה נשארת לפי הסדר.
 */
function pickOptions(sorted: Candidate[], limit: number): Candidate[] {
  const chosen = new Set<number>(sorted.length ? [0] : []);
  const bestOf = new Map<number, number>();
  sorted.forEach((c, i) => {
    const sets = c.groups.length;
    if (sets >= 2 && !bestOf.has(sets)) bestOf.set(sets, i);
  });
  for (const sets of [...bestOf.keys()].sort((x, y) => x - y)) {
    if (chosen.size >= limit) break;
    chosen.add(bestOf.get(sets)!);
  }
  for (let i = 0; i < sorted.length && chosen.size < limit; i++) chosen.add(i);
  return [...chosen].sort((x, y) => x - y).map((i) => sorted[i]!);
}

export function planBySlots(parts: SlotPart[], slotsPerSheet: number, maxLayouts = 3): SlotPlan | null {
  return planOptions(parts, slotsPerSheet, { maxLayouts, limit: 1 })[0] ?? null;
}

/**
 * שני פריטים בלי החלטה אמיתית (בעלים 4.11.2026, COMB/0028: "אין צורך כשיש רק שני פריטים ואין אופציות אמיתיות לסטים - צריך לשבץ אוטומטית - ללא מסך השיבוץ"):
 * הטובה ביותר היא סט אחד, ושום אפשרות אחרת לא חוסכת גיליונות או עודף. 2,000 גיליונות בסט אחד מול 2,000 בשני סטים זו לא בחירה.
 * כשסטים כן חוסכים (4,000 ו־1,000 על 4 מקומות: 1,250 מול 1,334) — null, והמסך מציג את האפשרויות.
 */
export function onlyRealPlan(parts: SlotPart[], slotsPerSheet: number): SlotPlan | null {
  if (parts.length < 2) return null;
  const [best, ...others] = planOptions(parts, slotsPerSheet);
  if (!best || best.layouts.length !== 1) return null;
  // יותר משני פריטים (בעלים 15.11, COMB/0050: 7 פקעות על 8 מקומות, "הפקע צריכה להיות 7000 גיליון נטו"): לבד רק כשהגיליון
  // האחד יוצא בדיוק — אין עודף ואין חסר לאף פקע, ושום אפשרות לא חוסכת גיליונות. אחרת יש החלטה: מסך השיבוץ
  if (parts.length > 2 && (best.excess !== 0 || best.rows.some((r) => r.excess !== 0))) return null;
  return others.every((o) => o.totalSheets >= best.totalSheets && o.excess >= best.excess) ? best : null;
}

export type AutoSlot = { kind: "apply"; plan: SlotPlan; keepsSplit: boolean } | { kind: "nothing" } | { kind: "panel" };

/**
 * מה עושים בשורת השחרור באיחוד של שני פריטים, כשעוד לא שובץ:
 * apply — משבצים לבד (keepsSplit: המקומות שעל השורה כבר כאלה, אז כמות הגיליונות שעליה נשארת);
 * nothing — מקום אחד לכל שורה בגיליון של שני מקומות: ברירת המחדל של איחוד, לא מידע על המבלט, ואין מה לשבץ. קובעים יח׳ במבלט בשורה;
 * panel — יש החלטה: אפשרויות אמיתיות לסטים, או חלוקה שמישהו קבע ולא נדרסת בשקט: לא שווה (הועתקה ממקור), או שווה עם יותר גיליונות ממה שהיא צריכה (sheets, הוקלד בשורה).
 */
export function autoSlot(parts: { label: string; ordered: number; ups: number }[], slotsPerSheet: number, sheets = 0): AutoSlot {
  const plan = onlyRealPlan(parts.map((p) => ({ label: p.label, qty: p.ordered })), slotsPerSheet);
  if (!plan) return { kind: "panel" };
  if (slotsPerSheet === parts.length && parts.every((p) => p.ups === 1)) return { kind: "nothing" };
  const keepsSplit = parts.every((p, i) => p.ups === plan.rows[i]!.slots);
  const even = parts.every((p) => p.ups === parts[0]!.ups) && sheets <= Math.max(...parts.map((p) => Math.ceil(p.ordered / Math.max(1, p.ups))));
  return keepsSplit || even ? { kind: "apply", plan, keepsSplit } : { kind: "panel" };
}

/** תוכנית לחלוקה שנבחרה (סטים לפי שמות הפקעות) — כמו שהמסך הציג. null — סט שלא נכנס בגיליון */
export function planFromGroups(parts: SlotPart[], slotsPerSheet: number, groups: string[][]): SlotPlan | null {
  const slots = Math.floor(slotsPerSheet);
  const index = new Map(parts.map((p, i) => [p.label, i]));
  const partition = groups.map((g) => g.map((label) => index.get(label)).filter((i): i is number => i !== undefined)).filter((g) => g.length);
  const all = partition.flat();
  if (all.length !== parts.length || new Set(all).size !== parts.length) return null;
  const c = evaluate(parts.map((p) => Math.max(1, Math.round(p.qty))), slots, partition);
  return c ? toPlan(parts, slots, c) : null;
}

/** הסטים של תוכנית כשמות פקעות — לשליחה לשרת */
export function planGroups(plan: SlotPlan): string[][] {
  return plan.layouts.map((_, li) => plan.rows.filter((r) => r.layout === li + 1).map((r) => r.label));
}

/**
 * תיקון ידני של המקומות לכל פקע (חיובי — עוד מקום, שלילי — פחות): 39 מתוך 40 → 40 בלחיצה על "+".
 * בפריסה לא יותר ממקומות הגיליון, ולכל פקע לפחות מקום אחד. מה שיוצא = מקומות × גיליונות; עודף שלילי = חסר מול ההזמנה.
 * מחזיר תוכנית חדשה, או טקסט שגיאה.
 */
export function addSlots(plan: SlotPlan, extra: Record<string, number>): SlotPlan | string {
  const rows = plan.rows.map((r) => ({ ...r }));
  const layouts = plan.layouts.map((l) => ({ ...l, slots: [...l.slots] }));
  // קודם מפנים (−) ואחר כך מוסיפים (+): הסדר שבו לחצו לא משנה
  const changes = Object.entries(extra).sort((a, b) => Number(a[1]) - Number(b[1]));
  for (const [label, raw] of changes) {
    const add = Math.trunc(Number(raw) || 0);
    const at = rows.findIndex((r) => r.label === label);
    if (!add || at < 0) continue;
    const row = rows[at]!;
    const lay = layouts[row.layout - 1]!;
    if (add > lay.empty) return `בפריסה של ${label} יש רק ${lay.empty} מקומות ריקים`;
    if (row.slots + add < 1) return `ל־${label} צריך להישאר לפחות מקום אחד`;
    row.slots += add;
    row.produced = row.slots * row.sheets;
    row.excess = row.produced - row.qty;
    lay.slots[at] = row.slots;
    lay.used += add;
    lay.empty -= add;
  }
  // עודף כולל — רק מה שמעל ההזמנה; חסר מוצג בשורה
  const excess = rows.reduce((sum, r) => sum + Math.max(0, r.excess), 0);
  return { ...plan, rows, layouts, excess };
}

/**
 * שינוי מספר הגיליונות של פריסה אחת (סט): רק הפקעות שבה מחושבות מחדש — מקומות × גיליונות, עודף או חסר.
 * שאר הפריסות לא משתנות. sheets: { מספר פריסה (1…): גיליונות }. מחזיר תוכנית חדשה, או טקסט שגיאה.
 */
export function setLayoutSheets(plan: SlotPlan, sheets: Record<string, number>): SlotPlan | string {
  const rows = plan.rows.map((r) => ({ ...r }));
  const layouts = plan.layouts.map((l) => ({ ...l, slots: [...l.slots] }));
  for (const [key, raw] of Object.entries(sheets)) {
    const at = Math.trunc(Number(key));
    const lay = layouts[at - 1];
    const value = Math.trunc(Number(raw) || 0);
    if (!lay || !value) continue;
    if (value < 1) return `בפריסה ${at} צריך לפחות גיליון אחד`;
    lay.sheets = value;
    for (const row of rows) {
      if (row.layout !== at) continue;
      row.sheets = value;
      row.produced = row.slots * value;
      row.excess = row.produced - row.qty;
    }
  }
  const excess = rows.reduce((sum, r) => sum + Math.max(0, r.excess), 0);
  return { ...plan, rows, layouts, totalSheets: layouts.reduce((sum, l) => sum + l.sheets, 0), excess };
}

/**
 * מה מתכנן הגיליון מציג כשהוא נפתח: יח׳ במבלט × חיתוך = המקומות שכבר שמורים. רק כשהמקומות מתחלקים בחיתוך;
 * אחרת החיתוך לא נכנס למקומות (CTO + הבעלים 2.12, COMB/0066: 3 מקומות שהועתקו מ־183414C עם חיתוך 13 אחרי השטאנץ —
 * המתכנן עיגל ל־1 × 13 = 13 מקומות, והגיליון נשמר ב־13 מקומות וחיתוך 13 לפני השטאנץ).
 */
export function slotStart(savedSlots: number, savedCut: number): { units: number; cut: number } {
  const slots = Math.max(1, Math.round(savedSlots) || 1);
  const cut = Math.max(1, Math.floor(savedCut) || 1);
  return slots % cut === 0 ? { units: slots / cut, cut } : { units: slots, cut: 1 };
}
