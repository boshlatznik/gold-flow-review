/**
 * הוזמן מול סופק ללקוח (בעלים 5.11.2026: "דוח שמראה כמות שהוזמנה (ללקוח) מול כמות שסופקה ויתרה לאספקה - הדוח יראה גם את תאריכי
 * האספקה בהזמנה - מספרי פקע וכו. יכול להיות מצב שבו יש הזמנות שנפתחו בחשבשבת וחלקן במערכת החדשה - צריך לוודא את הימצאות כל ההזמנות - ותקינותן").
 *
 * שורה בדוח = שורת הזמנה. הצירוף של הזמנה לפקע והחשבון של "סופק" הם של balanceOrders (hash-balance.ts), פריט אחר פריט. כאן רק מה שנוסף:
 * • מסמך אחרון: הזמנה שעודכנה נשמרת בחשבשבת כמסמך נוסף באותו מספר, והקודם נשאר פתוח לנצח. נספר רק האחרון (5.11, על לקוח אמיתי: 9 מ־21 מספרי הזמנה בכמה מסמכים;
 *   עם הכלל הזה יצאו בדיוק 27 השורות של הדוח הישן, 41,854 הוזמן ו־39,834 יתרה, ועוד 3 שורות של הזמנה 21114 שהישן השמיט מסיבה שלא נמצאה).
 * • כמות על שורה: מה שיושב ישירות על שורה נשאר עליה, גם מעבר לכמות, כמו בדוח הישן (22411: 1,036 על שורה של 1,000, והשורה הבאה נשארת 1,000 שלמים).
 *   תעודה בלי קישור: קודם השורה של הפקע שלה (תעודה מ־GOLD FLOW), ואחר כך השורה עם תאריך האספקה הקרוב שיש בה מקום.
 * • הזמנה שרק במערכת אחת או פער בין המערכות: מסומנים על השורה, ולא נעלמים.
 *
 * כאן: חישוב טהור, בלי מסד ובלי רשת (השליפות: hash-supply.server.ts, public/hashavshevet/hash-query.ps1).
 */
import { balanceOrders, jobLine, type BalanceJob, type BalanceMove, type GoldNote, type OrderGroup, type SupplyRow } from "./hash-balance";
import { fmtDate } from "./dates";
import { codeKey } from "./hash-common";
import type { HashDoc, HashLine } from "./hash-query";

/**
 * תאריך האספקה של שורה הוא StockMoves.ExpireDate ("ת. אספקה" בהדפסה, נבדק 3.11 על הזמנת רכש 14403). DueDate של השורה הוא תאריך התשלום:
 * בהזמנות הלקוח שנקראו 5.11 הוא סוף חודש זהה לכל השורות, והתאריכים בדוח הישן שונים משורה לשורה. תאריך ריק (1990) אינו תאריך.
 */
export function supplyDate(l: { expire?: unknown; due?: unknown }): string | null {
  const s = typeof l.expire === "string" ? l.expire.slice(0, 10) : "";
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && s >= "2000-01-01" ? s : null;
}

export type SupplyLine = HashLine & { deliver: string | null };
export type SupplyAccount = { key: string; name: string; city: string; agentName: string };

export type HashSupply = {
  account: SupplyAccount | null;
  /** הלקוח רשום על הסוכן בכרטיס. אחרת הוא רואה רק את המסמכים שהוא רשום עליהם, ובלי הזמנות שרק ב־GOLD FLOW */
  full: boolean;
  capped: boolean;
  docs: HashDoc[];
  lines: SupplyLine[];
  children: BalanceMove[];
  returns: BalanceMove[];
  loose: BalanceMove[];
};

/** כמו ב־BalanceJob, ועוד מה שנבדק מול חשבשבת. output לא נקרא כאן: בדוח הזה "יוצר" לא משתתף */
export type SupplyJob = BalanceJob & { due: string; dueWaiting: boolean };

export type SupplyFlagCode = "no-job" | "gold-only" | "qty" | "date" | "item" | "job-cancelled" | "job-done" | "older-doc" | "gold-note" | "unlinked" | "over";

/** warn: פער לבדוק. info: הסבר למספר, בלי שמשהו לא תקין */
export const SUPPLY_FLAGS: Record<SupplyFlagCode, { label: string; level: "warn" | "info" }> = {
  "no-job": { label: "בלי פקע ב־GOLD FLOW", level: "warn" },
  "gold-only": { label: "רק ב־GOLD FLOW", level: "info" },
  qty: { label: "כמות שונה", level: "warn" },
  date: { label: "תאריך אספקה שונה", level: "warn" },
  item: { label: "מק״ט שונה", level: "warn" },
  "job-cancelled": { label: "הפקע בוטלה", level: "warn" },
  "job-done": { label: "הפקע הסתיימה ונשארה יתרה", level: "warn" },
  "older-doc": { label: "רק במסמך קודם של ההזמנה", level: "warn" },
  "gold-note": { label: "תעודה עוד לא בחשבשבת", level: "info" },
  unlinked: { label: "תעודה בלי קישור להזמנה", level: "info" },
  over: { label: "סופק יותר מהוזמן", level: "info" },
};

export type SupplyFlag = { code: SupplyFlagCode; text: string };

export type SupplyReportRow = {
  key: string;
  /** hash: רק בחשבשבת · gold: רק ב־GOLD FLOW · both: שורה בחשבשבת ופקע ב־GOLD FLOW */
  source: "hash" | "gold" | "both";
  lineId: number | null;
  docId: number | null;
  typeName: string;
  /** מספר ההזמנה בחשבשבת, או ההזמנה הפנימית / הפקע ב־GOLD FLOW */
  number: string;
  date: string;
  customerPo: string;
  itemKey: string;
  itemName: string;
  details: string;
  deliver: string | null;
  /** ב־GOLD FLOW מסומן "ממתין ללא תאריך" */
  waiting: boolean;
  ordered: number;
  supplied: number;
  /** נסגר ידנית בחשבשבת */
  closed: number;
  balance: number;
  over: number;
  jobs: { no: string; status: string }[];
  notes: string[];
  flags: SupplyFlag[];
};

export type SupplyReport = {
  account: SupplyAccount | null;
  full: boolean;
  capped: boolean;
  rows: SupplyReportRow[];
  /** מספרי הזמנה בכמה מסמכים: איזה נספר ואיזה לא */
  versions: { number: number; current: number; older: number[] }[];
  flags: { code: SupplyFlagCode; count: number }[];
};

/** הדוח המודפס, A4 לרוחב (בעלים 5.11: "שיודפס לרוחב ויהיה יותר מקום לתיאור / פרטים / וכל השדות"): העמודות של הדוח הישן, ועוד פקע, סופק והערה. רוחב במ״מ, ביחד הרוחב שבין השוליים */
export const SUPPLY_SHEET = {
  head: ["סוג מסמך", "הזמנה", "תאריך", "הזמנת לקוח", "מק״ט", "שם פריט", "פרטי השורה", "פקע", "ת. אספקה", "הוזמן", "סופק", "יתרה", "הערה"],
  widths: [12, 13, 19, 22, 24, 52, 18, 14, 19, 14, 14, 14, 46],
};

/** איזו שורה באיזה דף, לפי הגובה שנמדד לכל שורה. דף שגולש חותך שורות בלי לומר (overflow), ולכן לא סופרים שורות לדף. שורת הסיכום לא נכנסת: דף משלה */
export function sheetPages(heights: number[], roomFirst: number, roomRest: number, footPx: number): number[][] {
  const pages: number[][] = [[]];
  let left = roomFirst;
  heights.forEach((px, i) => {
    if (px > left && pages[pages.length - 1]!.length) {
      pages.push([]);
      left = roomRest;
    }
    pages[pages.length - 1]!.push(i);
    left -= px;
  });
  if (footPx > 0 && footPx > left && heights.length) pages.push([]);
  return pages;
}

const bucketOf = (code: string) => codeKey(code).replace(/^dot(?=\d)/, "");
const orderKey = (d: HashDoc) => `${d.type}|${d.number}`;
const NOT_READ: BalanceJob["output"] = { produced: 0, inProcess: 0, finished: false, how: "none", moved: 0, figured: 0 };

type Slot = { line: SupplyLine; supplied: number; jobs: SupplyJob[]; notes: string[]; loose: boolean; goldNote: boolean };

/** מי מהפקעות על איזו שורה: קודם לפי המספר. פקע שיושבת על מסמך קודם של ההזמנה — על שורה בלי פקע באותה כמות, ורק אחרי כולן על הראשונה בלי פקע */
function placeJobs(slots: Slot[], jobs: SupplyJob[]): void {
  const left: SupplyJob[] = [];
  for (const j of jobs) {
    const no = jobLine(j.legacyNo);
    const slot = no === null ? undefined : slots.find((s) => s.line.id === no);
    if (slot) slot.jobs.push(j);
    else left.push(j);
  }
  const noQty: SupplyJob[] = [];
  for (const j of left) {
    const same = slots.find((s) => !s.jobs.length && s.line.qty === j.ordered);
    if (same) same.jobs.push(j);
    else noQty.push(j);
  }
  for (const j of noQty) (slots.find((s) => !s.jobs.length) ?? slots[0])?.jobs.push(j);
}

/** תעודות → שורות. מה שעל שורה נשאר עליה; השאר לשורה של הפקע, ואז לפי תאריך האספקה, ומה שלא נכנס באף שורה: על האחרונה, ומסומן "סופק יותר" */
function placeSupply(slots: Slot[], supply: SupplyRow[]): void {
  const byDate = [...slots].sort((a, b) => (a.line.deliver ?? "9").localeCompare(b.line.deliver ?? "9") || a.line.id - b.line.id);
  const room = (s: Slot) => Math.max(0, s.line.qty - (s.line.closedQty ?? 0) - s.supplied);
  for (const row of supply) {
    let left = row.net;
    const hit = (s: Slot, n: number) => {
      s.supplied += n;
      left -= n;
      if (!s.notes.includes(row.label)) s.notes.push(row.label);
      if (row.unlinked) s.loose = true;
      if (row.source === "gold") s.goldNote = true;
    };
    for (const on of row.onLines) {
      const s = slots.find((x) => x.line.id === on.lineId);
      if (s) hit(s, on.net);
    }
    const own = row.orderId ? slots.filter((s) => s.jobs.some((j) => j.orderId === row.orderId)) : [];
    for (const s of [...own, ...byDate]) {
      if (left <= 0) break;
      const n = Math.min(left, room(s));
      if (n > 0) hit(s, n);
    }
    if (left > 0 && slots.length) hit(own[0] ?? slots[slots.length - 1]!, left);
  }
}

function rowFlags(s: Slot, bucket: string, olderOnly: boolean, balance: number, over: number, cancelled: SupplyJob[]): SupplyFlag[] {
  const flag = (code: SupplyFlagCode, text = SUPPLY_FLAGS[code].label): SupplyFlag => ({ code, text });
  const out: SupplyFlag[] = [];
  const own = s.jobs.find((j) => jobLine(j.legacyNo) === s.line.id);
  const any = own ?? s.jobs[0];
  if (olderOnly) out.push(flag("older-doc"));
  if (!s.jobs.length) {
    const off = cancelled.find((j) => jobLine(j.legacyNo) === s.line.id);
    if (off && balance > 0) out.push(flag("job-cancelled", `פקע ${off.woNo} בוטלה ב־GOLD FLOW, והשורה פתוחה בחשבשבת`));
    else if (balance > 0) out.push(flag("no-job"));
  }
  if (any) {
    if (bucketOf(any.itemCode) !== bucket) out.push(flag("item", `מק״ט ב־GOLD FLOW: ${any.itemCode}`));
    // כמות ותאריך רק מול הפקע של השורה עצמה: פקע ממסמך קודם של ההזמנה יכולה להיות חלוקה אחרת, ואין כאן פער
    if (own && own.ordered !== s.line.qty) out.push(flag("qty", `ב־GOLD FLOW הוזמן ${own.ordered.toLocaleString("he-IL")}`));
    if (own && s.line.deliver && !own.dueWaiting && own.due && own.due !== s.line.deliver) out.push(flag("date", `תאריך ב־GOLD FLOW: ${fmtDate(own.due)}`));
    if (balance > 0 && s.jobs.every((j) => j.status === "done")) out.push(flag("job-done"));
  }
  if (s.goldNote) out.push(flag("gold-note"));
  if (s.loose) out.push(flag("unlinked"));
  if (over > 0) out.push(flag("over", `סופק ${over.toLocaleString("he-IL")} יותר מהוזמן`));
  return out;
}

function hashRows(g: OrderGroup, bucket: string, docOf: Map<number, HashDoc>, current: Map<string, number>, lineOf: Map<number, SupplyLine>, cancelled: SupplyJob[]): SupplyReportRow[] {
  const liveJobs = g.jobs as SupplyJob[];
  const anyDoc = docOf.get(g.lastDocId);
  if (!anyDoc) return [];
  const currentDoc = current.get(orderKey(anyDoc));
  const inGroup = g.lines.map((l) => lineOf.get(l.id)).filter((l): l is SupplyLine => Boolean(l) && l!.qty > 0);
  let lines = inGroup.filter((l) => l.docId === currentDoc);
  // הפריט יצא מההזמנה בעדכון: בלי פקע ובלי תעודה הוא היסטוריה; עם פקע או תעודה — נשאר ומסומן
  const olderOnly = !lines.length;
  if (olderOnly) {
    if (!liveJobs.length && !g.supply.length) return [];
    lines = inGroup.filter((l) => l.docId === g.lastDocId);
  }
  const slots: Slot[] = lines.map((line) => ({ line, supplied: 0, jobs: [], notes: [], loose: false, goldNote: false }));
  placeJobs(slots, liveJobs);
  placeSupply(slots, g.supply);
  const doc = docOf.get(lines[0]?.docId ?? 0) ?? anyDoc;
  return slots.map((s) => {
    const closed = s.line.closedQty ?? 0;
    const balance = Math.max(0, s.line.qty - closed - s.supplied);
    const over = Math.max(0, s.supplied - s.line.qty);
    return {
      key: `h${s.line.id}`,
      source: s.jobs.length ? ("both" as const) : ("hash" as const),
      lineId: s.line.id,
      docId: s.line.docId,
      typeName: doc.typeName,
      number: g.number,
      date: g.date,
      customerPo: doc.customerPo,
      itemKey: s.line.itemKey,
      itemName: s.line.itemName,
      details: s.line.details,
      deliver: s.line.deliver,
      waiting: false,
      ordered: s.line.qty,
      supplied: s.supplied,
      closed,
      balance,
      over,
      jobs: s.jobs.map((j) => ({ no: j.woNo, status: j.status })),
      notes: s.notes,
      flags: rowFlags(s, bucket, olderOnly, balance, over, cancelled),
    };
  });
}

function goldRow(g: OrderGroup): SupplyReportRow {
  const jobs = g.jobs as SupplyJob[];
  const j = jobs[0]!;
  const balance = Math.max(0, g.ordered - g.supplied);
  const over = Math.max(0, g.supplied - g.ordered);
  const flags: SupplyFlag[] = [{ code: "gold-only", text: j.legacyNo ? `פקע ${j.woNo} מהמערכת הישנה, בלי שורה בחשבשבת` : SUPPLY_FLAGS["gold-only"].label }];
  if (g.supply.some((s) => s.source === "gold")) flags.push({ code: "gold-note", text: SUPPLY_FLAGS["gold-note"].label });
  if (over > 0) flags.push({ code: "over", text: `סופק ${over.toLocaleString("he-IL")} יותר מהוזמן` });
  return {
    key: `g${j.orderId}`,
    source: "gold",
    lineId: null,
    docId: null,
    typeName: "הזמנה ב־GOLD FLOW",
    number: g.number,
    date: g.date,
    customerPo: g.customerPo,
    itemKey: j.itemCode,
    itemName: j.description,
    details: "",
    deliver: j.dueWaiting ? null : j.due || null,
    waiting: j.dueWaiting,
    ordered: g.ordered,
    supplied: g.supplied,
    closed: 0,
    balance,
    over,
    jobs: jobs.map((x) => ({ no: x.woNo, status: x.status })),
    notes: g.supply.map((s) => s.label),
    flags,
  };
}

export function supplyReport(h: HashSupply, jobs: SupplyJob[], notes: GoldNote[]): SupplyReport {
  const name = h.account?.name ?? "";
  const live = h.docs.filter((d) => !d.cancelled);
  const docOf = new Map(live.map((d) => [d.id, d]));
  const lines = h.lines.filter((l) => docOf.has(l.docId));
  const lineOf = new Map(lines.map((l) => [l.id, l]));

  const current = new Map<string, number>();
  for (const d of live) current.set(orderKey(d), Math.max(current.get(orderKey(d)) ?? 0, d.id));
  const versions = [...current.entries()]
    .map(([key, id]) => ({ number: docOf.get(id)!.number, current: id, older: live.filter((d) => orderKey(d) === key && d.id !== id).map((d) => d.id).sort((a, b) => a - b) }))
    .filter((v) => v.older.length)
    .sort((a, b) => a.number - b.number);

  // פריט אחר פריט, כי balanceOrders הוא חשבון של פריט. פקע או תעודה על שורה הולכות לפריט של השורה, גם אם רשום אצלן מק״ט בכתיב אחר
  type Bucket = { keys: Set<string>; docs: Set<HashDoc>; lines: SupplyLine[]; children: BalanceMove[]; loose: BalanceMove[]; jobs: SupplyJob[] };
  const buckets = new Map<string, Bucket>();
  const bucket = (key: string): Bucket => {
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { keys: new Set(), docs: new Set(), lines: [], children: [], loose: [], jobs: [] }));
    return b;
  };
  for (const l of lines) {
    const b = bucket(bucketOf(l.itemKey));
    b.keys.add(l.itemKey);
    b.docs.add(docOf.get(l.docId)!);
    b.lines.push(l);
  }
  for (const m of h.children) {
    const on = lineOf.get(m.baseId);
    const b = bucket(bucketOf(on ? on.itemKey : m.itemKey));
    b.keys.add(m.itemKey);
    b.children.push(m);
  }
  for (const m of h.loose) {
    const b = buckets.get(bucketOf(m.itemKey));
    if (b) {
      b.keys.add(m.itemKey);
      b.loose.push(m);
    }
  }
  const cancelled = jobs.filter((j) => j.status === "cancelled");
  for (const j of jobs) {
    const on = lineOf.get(jobLine(j.legacyNo) ?? -1);
    // פקע בלי שורה, אצל סוכן שלא רשום על הלקוח: לא רואה
    if (!on && !h.full) continue;
    const b = bucket(bucketOf(on ? on.itemKey : j.itemCode));
    b.keys.add(on ? on.itemKey : j.itemCode);
    b.jobs.push({ ...j, customer: name, output: NOT_READ });
  }

  const rows: SupplyReportRow[] = [];
  const orderIds = (b: Bucket) => new Set(b.jobs.map((j) => j.orderId));
  for (const [key, b] of buckets) {
    const ids = orderIds(b);
    const groups = balanceOrders(
      {
        asked: key,
        itemKeys: [...b.keys],
        candidates: [],
        docs: [...b.docs].map((d) => ({ ...d, accountName: name })),
        lines: b.lines,
        children: b.children.map((m) => ({ ...m, accountName: name })),
        returns: h.returns,
        loose: b.loose.map((m) => ({ ...m, accountName: name })),
      },
      b.jobs,
      notes.filter((n) => ids.has(n.orderId)),
    );
    for (const g of groups) {
      if (g.source === "gold") {
        if (g.jobs.length) rows.push(goldRow(g));
      } else rows.push(...hashRows(g, key, docOf, current, lineOf, cancelled));
    }
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number, undefined, { numeric: true }) || (a.lineId ?? 0) - (b.lineId ?? 0));

  const counts = new Map<SupplyFlagCode, number>();
  for (const r of rows) for (const f of r.flags) counts.set(f.code, (counts.get(f.code) ?? 0) + 1);
  return { account: h.account, full: h.full, capped: h.capped, rows, versions, flags: [...counts.entries()].map(([code, count]) => ({ code, count })) };
}
