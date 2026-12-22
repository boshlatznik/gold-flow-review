/**
 * מסלול הפקע בשאילתא (בעלים 16.11.2026, סקיצה 3: "כל פקע תקבל סכימה ציורית עם התפלגות ... מפתיחת ההזמנה עד חתימה על תעודת משלוח",
 * "יותר כתרשים זרימה מובן אינטואיטיבי וטכני", "האם חשבת על מסך הטלפון? על איחודים?").
 *
 * כאן הכללים בלבד (גם לבדיקות): הצורה שהשרת מחזיר (api/job-flow.ts), איפה כל ענף נמצא, איחוד ענפים שעומדים באותו מקום,
 * קריאת איחודי משטחים מהתנועות, שם קבוצה ("190183/2 – /8"), והסיכום. הציור: components/job-flow.tsx.
 * לא עושה: לא ניגש למסד ולא משנה כלום.
 */
import { toInstant } from "@/lib/mes/rules/dates";

export type FlowOrder = { id: string; orderCode: string; orderNo: string; customer: string; qty: number; at: string; by: string };

export type FlowStation = {
  centerId: string;
  status: "pending" | "active" | "done" | string;
  good: number;
  scrap: number;
  unit: "sheets" | "units";
  machine: string;
  doneAt: string;
  /** תחנה של האיחוד — כל הפקעות שבו עוברות אותה יחד */
  shared: boolean;
};

/** פקע אחרת באותו איחוד (אחות), או הבן כשפותחים את האיחוד עצמו */
export type FlowPart = { id: string; woNo: string; ups: number; qty: number; orderCode: string; customer: string; status: string; station: string; mine: boolean };

export type FlowCombo = { id: string; woNo: string; combCode: string; sheets: number; at: string; by: string; releasedAt: string; parts: FlowPart[] };

export type FlowNote = { id: string; docNo: string; status: string; issuedAt: string; issuedBy: string; signedAt: string; signer: string; method: string };

export type FlowBranch = {
  id: string;
  woNo: string;
  qty: number;
  status: string;
  /** התחנה הפעילה ("ship" = ממתין למשלוח); ריק כשאין */
  station: string;
  /** שלט המשטח (להדפסה): המשטח ומאיזו פקע יצא */
  palletId: string;
  sourceId: string;
  madeAt: string;
  /** משטחים שאוחדו לתוך הענף הזה */
  mergedFrom: { woNo: string; qty: number }[];
  note: FlowNote | null;
};

export type JobFlow = {
  /** הפקע שחיפשו (בן) — מסומנת בתוך הענפים */
  focus: string;
  /** splitAt: התחנה שממנה יצאו המשטחים הראשונים (הענפים ממשיכים ממנה) */
  main: { id: string; woNo: string; qty: number; status: string; station: string; at: string; by: string; releasedAt: string; releasedBy: string; isCombo: boolean; splitAt: string };
  /** הזמנות: אחת בפקע רגילה; בבן של איחוד — ההזמנות של כל הבנים (של הפקע הזו מסומנת mine) */
  orders: (FlowOrder & { mine: boolean; ups: number })[];
  combo: FlowCombo | null;
  stations: FlowStation[];
  branches: FlowBranch[];
  totals: FlowTotals;
};

export type FlowTotals = { ordered: number; produced: number; inPallets: number; inNotes: number; signed: number; left: number };

/** איפה הענף: נחתם / בתעודה / בטיוטה / בתחנה / נסגר */
export type BranchPlace = { kind: "signed" | "note" | "draft" | "station" | "done"; key: string; center: string };

export function noteSigned(note: FlowNote | null): boolean {
  return Boolean(note && (note.signedAt || note.status === "shipped"));
}

export function branchPlace(b: FlowBranch): BranchPlace {
  const note = b.note;
  if (note && noteSigned(note)) return { kind: "signed", key: `note:${note.id}`, center: "" };
  if (note && note.status !== "draft") return { kind: "note", key: `note:${note.id}`, center: "" };
  if (note) return { kind: "draft", key: `draft:${note.id}`, center: b.station };
  if (b.station) return { kind: "station", key: `at:${b.station}`, center: b.station };
  return { kind: "done", key: "done", center: "" };
}

/** "190183/2/1" → [190183, 2, 1] — מיון לפי המספרים, לא כטקסט (/10 אחרי /9) */
function numKey(woNo: string): number[] {
  return woNo.split("/").map((p) => {
    const n = Number(p.replace(/\D/g, ""));
    return Number.isFinite(n) ? n : 0;
  });
}
export function byWoNo(a: string, b: string): number {
  const x = numKey(a);
  const y = numKey(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? -1) - (y[i] ?? -1);
    if (d) return d;
  }
  return a.localeCompare(b);
}

export type BranchGroup = { key: string; place: BranchPlace; branches: FlowBranch[]; qty: number; label: string; focus: boolean };

/** שם הקבוצה: "190183/2 – /8" כשהמספרים רצופים, "190183/2, /4, /7" כשלא, ו"190183/2 – /5, /10" כשיש גם וגם */
export function groupLabel(woNos: string[]): string {
  const sorted = [...woNos].sort(byWoNo);
  if (sorted.length === 1) return sorted[0]!;
  const parentOf = (w: string) => w.slice(0, w.lastIndexOf("/"));
  const last = (w: string) => Number(w.slice(w.lastIndexOf("/") + 1));
  const sameParent = sorted.every((w) => w.includes("/") && parentOf(w) === parentOf(sorted[0]!));
  if (!sameParent) return sorted.join(", ");
  // רצפים: "190183/2 – /5, /10" — הרצף הראשון עם המספר המלא, השאר "/n"
  const runs: [number, number][] = [];
  for (const n of sorted.map(last)) {
    const cur = runs.at(-1);
    if (cur && n === cur[1] + 1) cur[1] = n;
    else runs.push([n, n]);
  }
  const base = parentOf(sorted[0]!);
  return runs.map(([a, b], i) => `${i === 0 ? base : ""}/${a}${b > a ? ` – /${b}` : ""}`).join(", ");
}

/**
 * ענפים שעומדים באותו מקום (אותה תחנה, או אותה תעודה) — קבוצה אחת. ענף שאוחדו אליו משטחים, או ענף עם מספר משלו בתוך תת־פקע (190183/1/2)
 * כשהאחרים לא — לבד, כדי שיראו אותו. הסדר: נחתם, בתעודה, בטיוטה, בתחנות, נסגר; בתוך כל אחד לפי מספר.
 */
export function groupBranches(branches: FlowBranch[], focus = ""): BranchGroup[] {
  const order = { signed: 0, note: 1, draft: 2, station: 3, done: 4 } as const;
  const groups = new Map<string, BranchGroup>();
  for (const b of [...branches].sort((x, y) => byWoNo(x.woNo, y.woNo))) {
    const place = branchPlace(b);
    const depth = b.woNo.split("/").length;
    const key = b.mergedFrom.length ? `merged:${b.id}` : `${place.key}|${depth}`;
    const g = groups.get(key) ?? { key, place, branches: [], qty: 0, label: "", focus: false };
    g.branches.push(b);
    g.qty += b.qty;
    if (focus && b.woNo === focus) g.focus = true;
    groups.set(key, g);
  }
  return [...groups.values()]
    .map((g) => ({ ...g, label: groupLabel(g.branches.map((b) => b.woNo)) }))
    .sort((a, b) => order[a.place.kind] - order[b.place.kind] || byWoNo(a.branches[0]!.woNo, b.branches[0]!.woNo));
}

/**
 * איחוד משטחים מתנועת "merge" של המשטח שנתן (pallet-api.ts): לאן אוחד וכמה.
 * • "אוחד לתוך 190183/9 בהדבקה: 480 · נסגרה" (כפתור איחוד משטח)
 * • "אוחד למשטח 9 של 190183 (190183/9): נלקחו 480 · יתרה 480 → 0 · נסגרה" (משטח גדול מהיתרה)
 */
export function mergeTarget(summary: string): { into: string; qty: number } | null {
  const num = (t: string | undefined) => Number((t ?? "").replace(/,/g, "")) || 0;
  const into = /^אוחד לתוך (\S+) ב[^:]*:\s*([\d,]+)/.exec(summary);
  if (into) return { into: into[1]!, qty: num(into[2]) };
  const pallet = /^אוחד למשטח \d+ של \S+ \((\S+)\): נלקחו ([\d,]+)/.exec(summary);
  if (pallet) return { into: pallet[1]!, qty: num(pallet[2]) };
  return null;
}

/** הסיכום בתחתית: הוזמן, יוצר, במשטחים, בתעודות, נחתם, נשאר לספק */
export function flowTotals(ordered: number, stations: FlowStation[], branches: FlowBranch[]): FlowTotals {
  // יוצר: מה שיצא מהתחנה האחרונה שדווח בה (גם כשהיא עוד פתוחה — משטחים כבר יצאו ממנה)
  const own = stations.filter((s) => !s.shared && s.good > 0);
  const any = stations.filter((s) => s.good > 0);
  const last = (own.length ? own : any).at(-1);
  const inPallets = branches.reduce((n, b) => n + b.qty, 0);
  const inNotes = branches.filter((b) => b.note && b.note.status !== "draft").reduce((n, b) => n + b.qty, 0);
  const signed = branches.filter((b) => noteSigned(b.note)).reduce((n, b) => n + b.qty, 0);
  return { ordered, produced: last?.good ?? 0, inPallets, inNotes, signed, left: Math.max(0, ordered - signed) };
}

/**
 * A time from the DB ("2026-11-16 20:31:22.123456+02") as "16.11 20:31" in Israel. Read through rules/dates toInstant, which also cuts the
 * microseconds Safari refuses (code review 13.12, B6: the flow showed empty times on iPhone).
 */
export function flowStamp(iso: string): string {
  const d = toInstant(iso);
  if (!d) return "";
  return new Intl.DateTimeFormat("he-IL", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jerusalem" }).format(d).replace(",", "");
}
