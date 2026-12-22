/**
 * יתרה לאספקה של פריט (בעלים 2.11.2026: "שיזהה את ההזמנה האחרונה של מקט 166067. ויתן לי יתרה לאספקה (הכמות שיוצרה פחות הכמות
 * שסופקה בתעודות)"; "צריך להחזיק נתונים בין המערכות (חשבשבת - ישנה - וחדשה)").
 *
 * הזמנה ותעודות — בחשבשבת. ייצור — במערכת הישנה ובחדשה, וכולו כאן ב־GOLD FLOW (פקע ישנה מיובאת עם ההעברות והפחת שלה).
 * תעודה שהופקה ב־GOLD FLOW נקלטת בחשבשבת בלי קישור להזמנה, ולכן סופרים אותה פעם אחת, לפי מספר המסמך.
 * הקשר: מספר פקע ישנה = מזהה שורת ההזמנה בחשבשבת (StockMoves.ID), כולל אות בסוף (190814, 190814Z1, 190392C).
 * להזמנה יכולים להיות שני מסמכים באותו מספר: הפקע על שורה במסמך אחד והתעודות על שורה במסמך השני (22392: 48,700 ו־95,000).
 *
 * כמה יוצר בפקע ישנה (נבדק 2.11 מול 240 פקעות שהסתיימו ומה שסופק עליהן בחשבשבת):
 * • ההעברות אל "ממתין למשלוח" הן הספירה בפועל, אבל לא תמיד מלאות: לפעמים מעבירים מנה ואז סוגרים (190202: 480 מתוך 4,340).
 * • החישוב: מה שיצא מהשטאנץ × יח׳ במבלט, פחות הפחת אחריו. בלי העברה מהשטאנץ: הכמות בפקע פחות כל הפחת.
 * • ב־88% מהפקעות השניים שווים. כשלא: העברות של 90% ומעלה הן הנכונות (51,350 בחישוב, 50,000 הועברו וסופקו); פחות מזה — החישוב.
 * • העברה נספרת ביחידה של התחנה שממנה יצאה: עד השטאנץ (כולל) גיליונות, אחריו יחידות (190814: "שטאנץ → הדבקה" 15,900 הם גיליונות).
 * פקע שעוד לא סיימה לעבור בתחנות: רק מה שכבר הגיע למשלוח נחשב כיוצר, והשאר "בייצור".
 *
 * כאן: חישוב טהור, בלי מסד ובלי רשת (השליפות: hash-balance.server.ts, public/hashavshevet/hash-query.ps1).
 */
import { CENTERS, SHIP_STAGE } from "@/lib/mes/catalog";
import { codeKey, groupOf } from "./hash-common";
import type { HashDoc, HashLine } from "./hash-query";
import { legacyTransfer } from "./legacy-moves";
import { dieOutInSheets } from "./move-row";
import { convertsToUnits, cutStepOf, splitStepOf } from "./rework";

export type BalanceStep = { id: string; seq: number; centerId: string; status: string; split?: boolean; cutMult?: boolean };
/** old: דיווח מהישנה. פחת מהישנה לא הוריד מהכמות בפקע; פחת ב־GOLD FLOW כבר הוריד */
export type BalanceRun = { stepId: string; good: number; scrap: number; old: boolean };

export type BalanceJobInput = {
  status: string;
  /** work_orders.qty: בפקע ישנה הכמות שנפתחה; בחדשה מה שנשאר בפקע, אחרי פחת ומשטחים */
  qty: number;
  /** orders.per_sheet: יחידות במבלט השלם, לפני חיתוך */
  perSheet: number;
  sheetCut: number;
  qtyInSheets: boolean;
  /** חלקים בקומבינציה */
  parts: number;
  /** הגיעה מהמערכת הישנה */
  legacy: boolean;
  steps: BalanceStep[];
  runs: BalanceRun[];
  /** תיעוד ההעברות מהישנה, כמו שנשמר בתנועות ("העברה: הדבקה → ממתין למשלוח · 53760 יח׳") */
  moves: string[];
  /** משטחים שיצאו ב־GOLD FLOW לפקע משלהם, שסופרת אותם בעצמה */
  palletsOut: number;
  /** מה שעבר למשטחים מתוך מה שכבר נספר במחסן דרך ההעברות (pallets.from_stock): נספר בפקעות המשטחים, ולא כאן */
  palletsFromStock?: number;
};

/** agree: ההעברות והחישוב שווים · moved: לפי ההעברות · figured: לפי הכמות פחות הפחת · flow: דיווחי GOLD FLOW · none: עוד אין ייצור */
export type ProducedHow = "agree" | "moved" | "figured" | "flow" | "none";

export type JobOutput = {
  produced: number;
  /** עוד בתחנות, ביחידות, לפי מה שדווח עד עכשיו */
  inProcess: number;
  /** כל התחנות לפני המשלוח נסגרו */
  finished: boolean;
  how: ProducedHow;
  /** מה שהועבר למשלוח, ביחידות */
  moved: number;
  /** הכמות פחות הפחת, ביחידות */
  figured: number;
};

const CENTER_OF = new Map(CENTERS.map((c) => [c.name, c.id]));
const OLD_NAMES: Record<string, string> = { "פוייל": "פויל" };
const centerByName = (name: string) => CENTER_OF.get(OLD_NAMES[name] ?? name) ?? "";

/** כמה יחידות בכל דבר שסופרים בשלב הזה של הניתוב. אחרי השטאנץ, ובלי שטאנץ בניתוב (בן של קומבינציה) — הספירה כבר ביחידות */
function unitsEach(j: BalanceJobInput, seq: number): number {
  if (!convertsToUnits(j.perSheet, j.parts, j.qtyInSheets)) return 1;
  const die = splitStepOf(j.steps);
  if (!die || seq > die.seq) return 1;
  const cut = cutStepOf(j.steps);
  // אחרי החיתוך כל גיליון הוא חלק מהגיליון: 40 מקומות בחיתוך 2 הם 20 בכל חלק
  return cut && j.sheetCut > 1 && seq > cut.seq ? j.perSheet / j.sheetCut : j.perSheet;
}

/** הכמות שנפתחה, ביחידות. הייבוא כבר המיר את מה שעבר את השטאנץ (rules/legacy-units.ts) */
function plannedUnits(j: BalanceJobInput): number {
  const die = splitStepOf(j.steps);
  if (!die || die.status === "done" || !convertsToUnits(j.perSheet, j.parts, j.qtyInSheets)) return j.qty;
  const cut = cutStepOf(j.steps);
  const cutDone = cut && j.sheetCut > 1 && cut.status === "done";
  return Math.round(j.qty * (cutDone ? j.perSheet / j.sheetCut : j.perSheet));
}

export function jobOutput(j: BalanceJobInput): JobOutput {
  const steps = [...j.steps].sort((a, b) => a.seq - b.seq);
  const atShip = steps.some((s) => s.centerId === SHIP_STAGE && s.status === "active");
  const beforeShipOpen = steps.some((s) => s.centerId !== SHIP_STAGE && s.status !== "done");
  const finished = j.status === "done" || (atShip && !beforeShipOpen);
  const started = j.status !== "draft" && j.status !== "held" && j.status !== "open";
  if (!j.legacy) {
    const units = plannedUnits(j);
    return {
      produced: finished ? units : 0,
      inProcess: finished || !started ? 0 : units,
      finished,
      how: finished && units > 0 ? "flow" : "none",
      moved: finished ? units : 0,
      figured: units,
    };
  }
  const die = splitStepOf(steps);
  const seqOf = (center: string) => steps.find((s) => s.centerId === center)?.seq;
  const planned = plannedUnits(j);
  let moved = 0;
  let dieOut = 0;
  let dieToShip = 0;
  for (const m of j.moves) {
    const t = legacyTransfer(m);
    if (!t?.qty) continue;
    const from = centerByName(t.from);
    const to = centerByName(t.to);
    if (from === to) continue;
    const fromDie = die && from === die.centerId;
    if (fromDie) dieOut += t.qty;
    if (to !== SHIP_STAGE) continue;
    if (fromDie) dieToShip += t.qty;
    else {
      const seq = seqOf(from);
      moved += seq === undefined ? t.qty : t.qty * unitsEach(j, seq);
    }
  }
  const dieEach = die && dieOutInSheets(dieOut, unitsEach(j, die.seq), planned) ? unitsEach(j, die.seq) : 1;
  moved += dieToShip * dieEach;
  const seqOfStep = new Map(steps.map((s) => [s.id, s.seq]));
  let scrapOld = 0;
  let scrapAfterDie = 0;
  for (const r of j.runs) {
    const seq = seqOfStep.get(r.stepId);
    if (seq === undefined) continue;
    if (r.old) scrapOld += r.scrap * unitsEach(j, seq);
    if (die && seq > die.seq) scrapAfterDie += r.scrap;
  }
  // משטח שיצא ב־GOLD FLOW כבר ירד מהכמות בפקע, אבל הוא חלק ממה שיצא מהשטאנץ
  const fromQty = planned - scrapOld;
  const fromDie = die && dieOut > 0 ? dieOut * dieEach - scrapAfterDie - j.palletsOut : null;
  // העברה מהשטאנץ שדווחה רק על מנה: הכמות פחות הפחת קרובה יותר
  const figured = Math.max(0, Math.round(fromDie !== null && fromDie >= 0.9 * fromQty ? fromDie : fromQty));
  moved = Math.round(moved);
  const reached = !finished ? moved : moved >= 0.9 * figured ? moved : figured;
  const how: ProducedHow = reached <= 0 ? "none" : moved === figured ? "agree" : reached === moved ? "moved" : "figured";
  return { produced: Math.max(0, reached - (j.palletsFromStock ?? 0)), inProcess: finished || !started ? 0 : Math.max(0, figured - reached), finished, how, moved, figured };
}

// ───────────── התשובה מחשבשבת ─────────────

/** שורה בתעודה, בחשבונית או בהחזרה: מה שיצא (או חזר) מול שורה אחרת */
export type BalanceMove = {
  id: number;
  baseId: number;
  docId: number;
  itemKey: string;
  qty: number;
  type: number;
  typeName: string;
  number: number;
  date: string;
  cancelled: boolean;
  customerPo: string;
  reference: number | null;
  accountKey: string;
  accountName: string;
};

export type BalanceCandidate = { itemKey: string; itemName: string; alterNum: string; orders: number; lastDate: string | null };

export type HashBalance = {
  /** מה שנכתב בבקשה */
  asked: string;
  /** המק״טים בחשבשבת שהבקשה מתכוונת אליהם */
  itemKeys: string[];
  /** כל מה שנמצא. כמה בלי התאמה מדויקת: בוחרים */
  candidates: BalanceCandidate[];
  docs: HashDoc[];
  lines: HashLine[];
  /** תעודות וחשבוניות על שורות ההזמנה */
  children: BalanceMove[];
  /** החזרות על שורות התעודות */
  returns: BalanceMove[];
  /** תעודות של הפריט ללקוחות האלה שלא יושבות על שורות ההזמנה */
  loose: BalanceMove[];
};

// ───────────── מה שב־GOLD FLOW ─────────────

export type BalanceJob = {
  woId: string;
  woNo: string;
  legacyNo: string;
  orderId: string;
  customer: string;
  itemCode: string;
  description: string;
  /** הזמנת הלקוח */
  orderNo: string;
  /** הזמנה פנימית ב־GOLD FLOW */
  orderCode: string;
  orderDate: string;
  ordered: number;
  status: string;
  /** התחנות הפעילות */
  stations: string[];
  output: JobOutput;
};

export type GoldNote = {
  id: string;
  docNo: string;
  label: string;
  orderId: string;
  date: string;
  qty: number;
  status: string;
  hashDocId: number | null;
  hashDocNo: number;
};

// ───────────── הדוח ─────────────

export type SupplyRow = {
  key: string;
  /** המספר שמוצג: מספר התעודה בחשבשבת, או ב־GOLD FLOW */
  label: string;
  /** מספר המסמך בחשבשבת של תעודה מ־GOLD FLOW */
  hashNumber: number | null;
  typeName: string;
  date: string;
  qty: number;
  returned: number;
  /** מה שנספר: הכמות פחות מה שחזר */
  net: number;
  /** hash: בחשבשבת · gold: ב־GOLD FLOW, עוד לא בחשבשבת · both: הופקה ב־GOLD FLOW ונקלטה בחשבשבת */
  source: "hash" | "gold" | "both";
  /** בלי קישור להזמנה ובלי אותה הזמנת לקוח: שויכה לפי לקוח, פריט ותאריך */
  unlinked: boolean;
  docId: number | null;
  /** מה מתוך התעודה יושב ישירות על שורות ההזמנה (BaseMoveID) */
  onLines: { lineId: number; net: number }[];
  /** תעודה מ־GOLD FLOW: ההזמנה ב־GOLD FLOW שעליה היא */
  orderId: string;
};

export type BalanceOrderLine = { id: number; docId: number; qty: number; details: string; jobNo: string };

export type BalanceOrder = {
  source: "hash" | "gold";
  /** מספר ההזמנה בחשבשבת, או ההזמנה הפנימית / הפקע ב־GOLD FLOW */
  number: string;
  date: string;
  customer: string;
  customerPo: string;
  docIds: number[];
  lines: BalanceOrderLine[];
  /** הוזמן ב־GOLD FLOW, להזמנה שאין לה מסמך בחשבשבת */
  ordered: number;
  jobs: BalanceJob[];
  supply: SupplyRow[];
  /** null: אין פקע, ואי אפשר לדעת כמה יוצר */
  produced: number | null;
  supplied: number;
  /** יוצר פחות סופק, לא פחות מאפס */
  balance: number | null;
  /** סופק יותר ממה שדווח כיוצר: הדיווח בתחנות מאחר, או שסופק ממלאי קודם */
  over: number;
  inProcess: number;
};

export type BalanceReport = {
  asked: string;
  itemKey: string;
  itemName: string;
  /** כמה פריטים מתאימים ואף אחד לא מדויק: בוחרים */
  choices: BalanceCandidate[];
  last: BalanceOrder | null;
  earlier: BalanceOrder[];
};

const noPunct = (s: string) => s.replace(/[\s"'׳״.,:;\-–־/\\]/g, "").toLowerCase();
/** הבסיס של מספר פקע: 190814Z1 ו־190392C יושבות על שורה 190814 ו־190392. משטח 190814/2 גם */
export function jobLine(no: string): number | null {
  const m = /^\d+/.exec(no.trim());
  return m ? Number(m[0]) : null;
}

export type OrderGroup = BalanceOrder & { accountKey: string; lastDocId: number; lineIds: Set<number> };
type Group = OrderGroup;

/** הזמנה = סוג, מספר ולקוח. שני מסמכים באותו מספר הם הזמנה אחת (22392: 97379 ו־98476) */
function hashGroups(h: HashBalance): Group[] {
  const groups = new Map<string, Group>();
  const docOf = new Map(h.docs.map((d) => [d.id, d]));
  for (const d of h.docs) {
    if (d.cancelled || groupOf(d.type) !== "orders") continue;
    const key = `${d.type}|${d.number}|${d.accountKey}`;
    const g = groups.get(key) ?? {
      source: "hash" as const,
      number: String(d.number),
      date: d.date,
      customer: d.accountName,
      customerPo: d.customerPo,
      docIds: [],
      lines: [],
      ordered: 0,
      jobs: [],
      supply: [],
      produced: null,
      supplied: 0,
      balance: null,
      over: 0,
      inProcess: 0,
      accountKey: d.accountKey,
      lastDocId: d.id,
      lineIds: new Set<number>(),
    };
    g.docIds.push(d.id);
    if (d.date > g.date) g.date = d.date;
    if (d.id > g.lastDocId) g.lastDocId = d.id;
    groups.set(key, g);
  }
  for (const l of h.lines) {
    const d = docOf.get(l.docId);
    if (!d || d.cancelled) continue;
    const g = groups.get(`${d.type}|${d.number}|${d.accountKey}`);
    if (!g) continue;
    g.lines.push({ id: l.id, docId: l.docId, qty: l.qty, details: l.details, jobNo: "" });
    g.lineIds.add(l.id);
  }
  return [...groups.values()];
}

const newestFirst = (a: Group, b: Group) => b.date.localeCompare(a.date) || b.lastDocId - a.lastDocId;

/** איזו הזמנה של אותו לקוח לתעודה בלי קישור: אותו מספר באסמכתא, אותה הזמנת לקוח, ואחרת האחרונה שלפני התעודה */
function looseOwner(m: BalanceMove, groups: Group[]): { group: Group; unlinked: boolean } | null {
  const mine = groups.filter((g) => (g.source === "hash" ? g.accountKey === m.accountKey : noPunct(g.customer) === noPunct(m.accountName)));
  const byRef = m.reference ? mine.find((g) => g.number === String(m.reference)) : undefined;
  if (byRef) return { group: byRef, unlinked: false };
  const po = noPunct(m.customerPo);
  const byPo = po ? mine.find((g) => noPunct(g.customerPo) === po) : undefined;
  if (byPo) return { group: byPo, unlinked: false };
  const before = mine.filter((g) => g.date <= m.date).sort(newestFirst)[0];
  return before ? { group: before, unlinked: true } : null;
}

/** כל ההזמנות של הפריט, עם הפקעות והתעודות שלהן. כאן הצירוף של הזמנה לפקע והחשבון של "סופק": דוח היתרה ודוח הוזמן מול סופק (hash-supply.ts) יוצאים מאותו מקום */
export function balanceOrders(h: HashBalance, jobs: BalanceJob[], notes: GoldNote[]): OrderGroup[] {
  const groups = hashGroups(h);
  const byLine = new Map<number, Group>();
  for (const g of groups) for (const id of g.lineIds) byLine.set(id, g);

  // פקע → הזמנה: לפי השורה, ואחרת לפי אותו לקוח ואותה הזמנת לקוח. אחרת זו הזמנה שקיימת רק ב־GOLD FLOW
  const groupOfOrder = new Map<string, Group>();
  const sides = new Set(jobs.map((j) => j.woNo));
  for (const j of jobs) {
    if (j.status === "cancelled") continue;
    // צד ב׳: אותו מוצר כמו צד א׳, לא נספר פעמיים
    if (/D$/.test(j.woNo) && sides.has(j.woNo.slice(0, -1))) continue;
    const lineNo = jobLine(j.legacyNo || j.woNo);
    let g = lineNo !== null ? byLine.get(lineNo) : undefined;
    if (g && lineNo !== null) {
      const line = g.lines.find((l) => l.id === lineNo);
      if (line && !line.jobNo) line.jobNo = j.woNo;
    }
    if (!g) {
      const po = noPunct(j.orderNo);
      g = po ? groups.filter((x) => x.source === "hash" && noPunct(x.customerPo) === po && noPunct(x.customer) === noPunct(j.customer)).sort(newestFirst)[0] : undefined;
    }
    if (!g) g = groupOfOrder.get(j.orderId);
    if (!g) {
      g = {
        source: "gold",
        number: j.orderCode || j.woNo,
        date: j.orderDate,
        customer: j.customer,
        customerPo: j.orderNo,
        docIds: [],
        lines: [],
        ordered: j.ordered,
        jobs: [],
        supply: [],
        produced: null,
        supplied: 0,
        balance: null,
        over: 0,
        inProcess: 0,
        accountKey: "",
        lastDocId: Number.MAX_SAFE_INTEGER,
        lineIds: new Set(),
      };
      groups.push(g);
    }
    g.jobs.push(j);
    groupOfOrder.set(j.orderId, g);
  }

  // תעודות: החזרות יורדות מהתעודה שעליה הן. תעודה שהופקה ב־GOLD FLOW נספרת פעם אחת, גם אם נקלטה פעמיים (M00007)
  const returned = new Map<number, number>();
  for (const r of h.returns) {
    if (!r.cancelled) returned.set(r.baseId, (returned.get(r.baseId) ?? 0) + r.qty);
  }
  const keys = new Set(h.itemKeys.map(codeKey));
  const liveNotes = notes.filter((n) => n.status !== "cancelled" && n.status !== "draft");
  const noteOf = (m: BalanceMove) => liveNotes.find((n) => n.hashDocId === m.docId || (n.hashDocNo > 0 && n.hashDocNo === m.number));
  const fromGold = new Map<string, { qty: number; returned: number; number: number; docId: number }>();
  const hashRow = (g: Group, m: BalanceMove, unlinked: boolean) => {
    const back = returned.get(m.id) ?? 0;
    const onLines = g.lineIds.has(m.baseId) ? [{ lineId: m.baseId, net: m.qty - back }] : [];
    const row = g.supply.find((s) => s.docId === m.docId);
    if (row) {
      row.qty += m.qty;
      row.returned += back;
      row.net = row.qty - row.returned;
      row.onLines.push(...onLines);
      return;
    }
    g.supply.push({ key: `h${m.docId}`, label: String(m.number), hashNumber: null, typeName: m.typeName, date: m.date, qty: m.qty, returned: back, net: m.qty - back, source: "hash", unlinked, docId: m.docId, onLines, orderId: "" });
  };
  const seen = new Set<number>();
  for (const m of [...h.children, ...h.loose]) {
    if (m.cancelled || seen.has(m.id) || !keys.has(codeKey(m.itemKey))) continue;
    seen.add(m.id);
    const gold = noteOf(m);
    if (gold) {
      const had = fromGold.get(gold.id) ?? { qty: 0, returned: 0, number: m.number, docId: m.docId };
      had.qty += m.qty;
      had.returned += returned.get(m.id) ?? 0;
      fromGold.set(gold.id, had);
      continue;
    }
    const direct = byLine.get(m.baseId);
    if (direct) {
      hashRow(direct, m, false);
      continue;
    }
    const owner = looseOwner(m, groups);
    if (owner) hashRow(owner.group, m, owner.unlinked);
  }
  for (const n of liveNotes) {
    const g = groupOfOrder.get(n.orderId);
    if (!g) continue;
    const inHash = fromGold.get(n.id);
    // תעודה על כמה פקעות של הפריט: בחשבשבת הכמות של כל התעודה. כל פקע לפי מה שיצא עליה, ומה שחזר יורד פעם אחת
    const shared = liveNotes.filter((x) => x.id === n.id).length > 1;
    const qtyHere = inHash && !shared ? inHash.qty : n.qty;
    const back = inHash ? Math.min(inHash.returned, qtyHere) : 0;
    if (inHash) inHash.returned -= back;
    g.supply.push({
      key: `g${n.id}${n.orderId}`,
      label: n.label,
      hashNumber: inHash ? inHash.number : null,
      typeName: "תעודת משלוח",
      date: n.date,
      qty: qtyHere,
      returned: back,
      net: qtyHere - back,
      source: inHash ? "both" : "gold",
      unlinked: false,
      docId: inHash ? inHash.docId : null,
      onLines: [],
      orderId: n.orderId,
    });
  }

  for (const g of groups) {
    g.supply.sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));
    g.supplied = g.supply.reduce((n, s) => n + s.net, 0);
    if (g.jobs.length) {
      g.produced = g.jobs.reduce((n, j) => n + j.output.produced, 0);
      const diff = g.produced - g.supplied;
      g.balance = Math.max(0, diff);
      g.over = Math.max(0, -diff);
      // מה שסופק כבר יוצר, גם אם הדיווח בתחנות מאחר
      g.inProcess = Math.max(0, g.jobs.reduce((n, j) => n + j.output.inProcess, 0) - g.over);
    }
  }
  return groups;
}

export function balanceReport(h: HashBalance, jobs: BalanceJob[], notes: GoldNote[]): BalanceReport {
  const groups = balanceOrders(h, jobs, notes);
  const ordered = [...groups].filter((g) => g.source === "hash" || g.jobs.length).sort(newestFirst);
  const strip = ({ accountKey: _a, lastDocId: _d, lineIds: _l, ...o }: Group): BalanceOrder => o;
  const itemKey = h.itemKeys[0] ?? ordered[0]?.jobs[0]?.itemCode ?? h.asked;
  const itemName = h.lines.find((l) => l.itemName)?.itemName || jobs.find((j) => j.description)?.description || h.candidates.find((c) => c.itemName)?.itemName || "";
  return {
    asked: h.asked,
    itemKey,
    itemName,
    choices: ordered.length ? [] : h.candidates,
    last: ordered[0] ? strip(ordered[0]) : null,
    earlier: ordered.slice(1, 6).map(strip),
  };
}

/** איך חושב, במילים, למי שרוצה לבדוק */
export function howText(j: BalanceJob): string {
  const o = j.output;
  const n = (x: number) => x.toLocaleString("he-IL");
  switch (o.how) {
    case "agree":
      return `ההעברות למשלוח שוות לכמות בפקע פחות הפחת`;
    case "moved":
      return `לפי ההעברות למשלוח. הכמות בפקע פחות הפחת: ${n(o.figured)}`;
    case "figured":
      return `לפי הכמות בפקע פחות הפחת. דווחו כהעברה למשלוח רק ${n(o.moved)}`;
    case "flow":
      return "לפי מה שהגיע למשלוח ב־GOLD FLOW";
    default:
      return "עוד לא הגיע למשלוח";
  }
}
