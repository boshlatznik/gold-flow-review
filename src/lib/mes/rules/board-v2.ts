/**
 * DISPATCH-V2 — לוח הסידור החדש (the owner 1.12, וריאנט A: נתיב לכל משאית, ציר זמן כמתג; spec docs/specs/dispatch-v2.md §3).
 * טהור: מה שבמאגר, הסינון והקיבוץ, מה שעל כל נתיב, הזזת תחנה והמטען. למסך ולבדיקות. בלי טקסט מסך (המסך מתרגם).
 */
import type { PlanStop } from "./route-plan";
import type { PlanScanRow, PlanScanState } from "./plan-vs-scan";
import type { TaskReason } from "./truck-tasks";

export type CardInfo = { orderId: string; jobNo: string; item: string; details: string; orderQty: number; waitingPallets: number; waitingQty: number; perPallet: number | null };
type NoteJob = { orderId: string; jobNo: string; description: string; pallets: number; due: string; qty?: number; details?: string };
type BoardNote = { id: string; docNo: string; customer: string; address: string; deviceId: string; pallets: number; jobs: NoteJob[] };
type BoardJob = { orderId: string; jobNo: string; customer: string; description: string; due: string; address: string; pallets: { woId: string; woNo: string }[]; parts: { part: number; woIds: string[]; deviceId: string; day: string; address?: string; method?: "delivery" | "pickup" }[]; method?: "delivery" | "pickup" };
type BoardPlanned = { orderId: string; part: number; key: string; deviceId: string; planPallets?: number | null; planQty?: number | null };

/** שורת פריט בכרטיס: מה יוצא */
export type CardLine = { orderId: string; jobNo: string; item: string; details: string; pallets: number; perPallet: number | null; qty: number | null; orderQty: number | null; waitingPallets: number | null };

export type PoolItem = {
  /** מפתח השיבוץ: מזהה התעודה, או order:<id> לפקע בלי תעודה */
  id: string;
  /** מפתח המקום ב־setDeliveryPlace / PlacePicker — אותו מפתח של הלוח הקודם (itemKey) */
  itemKey: string;
  kind: "note" | "job";
  customer: string;
  city: string;
  address: string;
  docNo: string;
  lines: CardLine[];
  pallets: number;
  /** התאריך המוקדם בין השורות, YYYY-MM-DD או "" */
  due: string;
  /** פקע שעוד אין לה משטחים בממתין למשלוח */
  inProduction: boolean;
};

/** העיר: החלק האחרון בכתובת אחרי פסיק */
export const cityOf = (address: string) => {
  const parts = address.split(",").map((p) => p.trim()).filter(Boolean);
  return parts.length > 1 ? parts.at(-1)! : "";
};

const dayMs = (ymd: string) => Date.parse(`${ymd}T12:00:00Z`);
/** ימים מהיום עד המועד: שלילי = באיחור. null בלי מועד */
export const daysToDue = (due: string, today: string): number | null => (/^\d{4}-\d{2}-\d{2}/.test(due) ? Math.round((dayMs(due.slice(0, 10)) - dayMs(today)) / 86_400_000) : null);
export type DueTone = "late" | "today" | "soon" | "";
export function dueTone(due: string, today: string): DueTone {
  const d = daysToDue(due, today);
  if (d === null) return "";
  return d < 0 ? "late" : d === 0 ? "today" : d <= 2 ? "soon" : "";
}

const earliest = (dates: string[]) => dates.filter(Boolean).sort()[0] ?? "";

function lineOf(card: CardInfo | undefined, o: { orderId: string; jobNo: string; item: string; pallets: number; qty?: number | null; details?: string }): CardLine {
  const perPallet = card?.perPallet ?? (o.qty && o.pallets ? Math.round(o.qty / o.pallets) : null);
  return {
    orderId: o.orderId,
    jobNo: o.jobNo || card?.jobNo || "",
    item: o.item || card?.item || "",
    details: o.details || card?.details || "",
    pallets: o.pallets,
    perPallet,
    qty: o.qty ?? (perPallet !== null ? perPallet * o.pallets : null),
    orderQty: card?.orderQty ?? null,
    waitingPallets: card?.waitingPallets ?? null,
  };
}

const placeOf = (j: BoardJob) => j.parts.find((p) => p.part === 1)?.address || j.address;

/** מפתחות המקום של תחנה: התעודות והפקעות שבה (בלי משימות — להן אין מקום אספקה של לקוח) */
export const stopPlaceKeys = (s: Pick<PlanStop, "noteIds">): string[] => s.noteIds.filter((id) => !id.startsWith("task:"));

/** מה מחכה לשיבוץ ביום: תעודות בלי משאית, ופקעות בממתין למשלוח שעוד לא משובצות ליום הזה */
export function poolItems(input: { notes: BoardNote[]; jobs: BoardJob[]; planned: BoardPlanned[]; cards: CardInfo[] }): PoolItem[] {
  const cards = new Map(input.cards.map((c) => [c.orderId, c]));
  const plannedOrders = new Set(input.planned.map((p) => p.orderId));
  const notes = input.notes
    .filter((n) => !n.deviceId)
    .map((n): PoolItem => ({
      id: n.id,
      itemKey: n.id,
      kind: "note",
      customer: n.customer,
      city: cityOf(n.address),
      address: n.address,
      docNo: n.docNo,
      lines: n.jobs.map((j) => lineOf(cards.get(j.orderId), { orderId: j.orderId, jobNo: j.jobNo, item: j.description, pallets: j.pallets, qty: j.qty ?? null, details: j.details })),
      pallets: n.pallets,
      due: earliest(n.jobs.map((j) => j.due)),
      inProduction: false,
    }));
  const jobs = input.jobs
    // a job whose first part the customer collects (its own method, else the order's — 0335) is no truck's: it waits for the warehouse pickup
    .filter((j) => !plannedOrders.has(j.orderId) && !j.parts.some((p) => p.deviceId) && (j.parts.find((p) => p.part === 1)?.method ?? j.method ?? "delivery") !== "pickup")
    .map((j): PoolItem => {
      const card = cards.get(j.orderId);
      return {
        id: `order:${j.orderId}`,
        itemKey: `order:${j.orderId}`,
        kind: "job",
        customer: j.customer,
        // מקום שנבחר לחלק 1 (setDeliveryPlace) גובר על כתובת ההזמנה — כמו בלוח הקודם
        city: cityOf(placeOf(j)),
        address: placeOf(j),
        docNo: "",
        lines: [lineOf(card, { orderId: j.orderId, jobNo: j.jobNo, item: j.description, pallets: j.pallets.length, qty: card?.waitingQty ?? null })],
        pallets: j.pallets.length,
        due: j.due ?? "",
        inProduction: j.pallets.length === 0,
      };
    });
  return [...notes, ...jobs];
}

export type PoolFilter = "all" | "late" | "today" | "note" | "job";
export function filterPool(items: PoolItem[], filter: PoolFilter, query: string, today: string): PoolItem[] {
  const q = query.trim().toLowerCase();
  return items.filter((it) => {
    if (filter === "late" && dueTone(it.due, today) !== "late") return false;
    if (filter === "today" && !["late", "today"].includes(dueTone(it.due, today))) return false;
    if (filter === "note" && it.kind !== "note") return false;
    if (filter === "job" && it.kind !== "job") return false;
    if (!q) return true;
    return [it.customer, it.address, it.docNo, ...it.lines.flatMap((l) => [l.jobNo, l.item, l.details])].some((x) => x.toLowerCase().includes(q));
  });
}

/** קיבוץ לפי לקוח או עיר. הקבוצות לפי המועד המוקדם בהן (הדחוף למעלה), הפריטים לפי מועד */
export function groupPool(items: PoolItem[], by: "customer" | "city"): { key: string; items: PoolItem[]; pallets: number }[] {
  const groups = new Map<string, PoolItem[]>();
  for (const it of items) {
    const key = by === "customer" ? it.customer : it.city || it.customer;
    groups.set(key, [...(groups.get(key) ?? []), it]);
  }
  const rank = (list: PoolItem[]) => earliest(list.map((i) => i.due)) || "9999";
  return [...groups.entries()]
    .map(([key, list]) => ({ key, items: [...list].sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999")), pallets: list.reduce((a, i) => a + i.pallets, 0) }))
    .sort((a, b) => rank(a.items).localeCompare(rank(b.items)) || a.key.localeCompare(b.key, "he"));
}

/** הזזת תחנה במקום אחר בנתיב (גרירה). מקום מחוץ לטווח = הסוף */
export function moveKey(keys: string[], key: string, toIndex: number): string[] {
  const rest = keys.filter((k) => k !== key);
  if (rest.length === keys.length) return keys;
  const at = Math.max(0, Math.min(rest.length, toIndex));
  return [...rest.slice(0, at), key, ...rest.slice(at)];
}

export type LoadTone = "ok" | "amber" | "over";
/** המטען של משאית: משטחים מול קיבולת (+ נגרר כשהוא ביום). מעל הקיבולת = אזהרה, אף פעם לא חסימה */
export function laneLoad(pallets: number, capacity: number, trailer: number, trailerOn: boolean): { used: number; total: number; pct: number; tone: LoadTone } {
  const total = capacity + (trailerOn ? trailer : 0);
  if (total <= 0) return { used: pallets, total: 0, pct: 0, tone: "ok" };
  const pct = pallets / total;
  return { used: pallets, total, pct: Math.min(1, pct), tone: pct > 1 ? "over" : pct >= 0.85 ? "amber" : "ok" };
}

/** תחנה בנתיב: בחלון / צמוד (פחות מ־20 דק׳) / מחוץ לחלון */
export function windowTone(s: Pick<PlanStop, "margin" | "windows" | "warnings">): "ok" | "tight" | "miss" | "" {
  if (!s.windows) return "";
  if (s.margin === null) return "miss";
  return s.margin < 20 ? "tight" : "ok";
}

/** משימה לנהג כפי שהלוח מקבל אותה (dayPlanView.tasks): reason ריק = משובצת, לא במאגר */
export type BoardTask = { id: string; key: string; title: string; deviceId: string | null; status: string; reason: TaskReason | "" };

/** המשימות שבמאגר של היום, בסדר שהשרת נתן (באיחור, יום, לקוח, אזור, בלי מועד) */
export function poolTasks<T extends BoardTask>(tasks: T[]): T[] {
  return tasks.filter((t) => t.status === "open" && t.reason !== "");
}

/** על איזו משאית המשימה עכשיו ("" = במאגר או סגורה) — לביטול גרירה */
export function taskTruck(tasks: Pick<BoardTask, "key" | "deviceId" | "status" | "reason">[], key: string): string {
  const t = tasks.find((x) => x.key === key);
  return t && t.status === "open" && t.reason === "" ? (t.deviceId ?? "") : "";
}

/** מה על המשאית ועוד לא בסידור המחושב: תעודות, פקעות ומשימות ששובצו אחרי החישוב */
export function unplannedOnTruck(deviceId: string, stops: Pick<PlanStop, "noteIds">[], notes: Pick<BoardNote, "id" | "deviceId">[], planned: BoardPlanned[], tasks: Pick<BoardTask, "key" | "deviceId" | "status" | "reason">[] = []): string[] {
  const inPlan = new Set(stops.flatMap((s) => s.noteIds));
  return [
    ...notes.filter((n) => n.deviceId === deviceId && !inPlan.has(n.id)).map((n) => n.id),
    ...planned.filter((p) => p.deviceId === deviceId && !inPlan.has(p.key)).map((p) => p.key),
    ...tasks.filter((t) => t.status === "open" && t.reason === "" && t.deviceId === deviceId && !inPlan.has(t.key)).map((t) => t.key),
  ];
}

/** טופס "+ משימה": מתי = בלי מועד / יום / בפעם הבאה אצל לקוח / באזור. מחזיר את הקלט ל־createTruckTask (השרת מאמת שוב) */
export type TaskForm = { title: string; instructions: string; customer: string; address: string; contact: string; phone: string; minutes: string; when: "any" | "day" | "customer" | "area"; whenValue: string };
export const EMPTY_TASK_FORM: TaskForm = { title: "", instructions: "", customer: "", address: "", contact: "", phone: "", minutes: "10", when: "any", whenValue: "" };
export function taskPayload(f: TaskForm, day: string): Record<string, unknown> {
  const v = f.whenValue.trim();
  const minutes = Number(f.minutes);
  return {
    title: f.title.trim(),
    instructions: f.instructions.trim(),
    customer: f.customer.trim(),
    address: f.address.trim(),
    contact: f.contact.trim(),
    phone: f.phone.trim(),
    ...(Number.isInteger(minutes) && minutes > 0 ? { minutes } : {}),
    ...(f.when === "day" ? { day: v || day } : {}),
    ...(f.when === "customer" && v ? { whenCustomer: v } : {}),
    ...(f.when === "area" && v ? { whenArea: v } : {}),
  };
}

export type BoardKpis = { late: number; waitingNotes: number; jobsNoNote: number; unassignedToday: number; out: number; trucks: number; delivered: number; problems: number; pallets: number; capacity: number };
export function boardKpis(input: {
  pool: PoolItem[];
  today: string;
  plans: { deviceId: string; stops: Pick<PlanStop, "warnings" | "skipped" | "pallets" | "margin" | "windows">[]; trip?: { state: string } }[];
  trucks: { id: string; capacity: number; trailer: number }[];
  delivered: number;
  checks: number;
}): BoardKpis {
  const stops = input.plans.flatMap((p) => p.stops);
  return {
    late: input.pool.filter((i) => dueTone(i.due, input.today) === "late").length,
    waitingNotes: input.pool.filter((i) => i.kind === "note").length,
    jobsNoNote: input.pool.filter((i) => i.kind === "job").length,
    unassignedToday: input.pool.filter((i) => ["late", "today"].includes(dueTone(i.due, input.today))).length,
    out: input.plans.filter((p) => p.trip?.state === "out").length,
    trucks: input.trucks.length,
    delivered: input.delivered,
    problems: stops.filter((s) => s.skipped || windowTone(s) === "miss").length + input.checks,
    pallets: stops.filter((s) => !s.skipped).reduce((a, s) => a + s.pallets, 0),
    capacity: input.trucks.reduce((a, t) => a + t.capacity, 0),
  };
}

/** מתוכנן מול נסרק בנתיב: "n/m" לכל הזמנה בתחנה, וצבע האזהרה. מעט (under) = כהבעלים, יותר (over) = אדום, עוד לא נסרק = אפור; אף פעם לא חסימה */
export type ScanTone = "ok" | "warn" | "risk" | "idle";
export const scanTone = (state: PlanScanState): ScanTone => (state === "ok" ? "ok" : state === "under" ? "warn" : state === "over" ? "risk" : "idle");
export const scanText = (r: Pick<PlanScanRow, "scanned" | "planned">) => `${r.scanned.toLocaleString("en-US")}/${r.planned.toLocaleString("en-US")}`;
/** שורות ההעמסה של הזמנות התחנה על המשאית */
export function stopScan(rows: PlanScanRow[], deviceId: string, orderIds: string[]): PlanScanRow[] {
  return rows.filter((r) => r.deviceId === deviceId && orderIds.includes(r.orderId));
}
/** סיכום בראש הנתיב: כמה הזמנות תואמות, כמה באזהרה, כמה עוד לא נסרקו */
export function laneScan(rows: PlanScanRow[], deviceId: string): { ok: number; warn: number; idle: number } {
  const mine = rows.filter((r) => r.deviceId === deviceId);
  return { ok: mine.filter((r) => r.state === "ok").length, warn: mine.filter((r) => r.state === "under" || r.state === "over").length, idle: mine.filter((r) => r.state === "none").length };
}

/**
 * כמות מתוכננת בעת הגרירה (DISPATCH-V2 §3.10): גוררים פקע בלי תעודה לנתיב ושואלים כמה — משטחים או יחידות.
 * רק פקע בודדת מהמאגר (order:<id>) שואלת; תעודות, משימות ובחירה מרובה משובצות כמו תמיד.
 */
export type QtyUnit = "pallets" | "qty";
export function qtyAskItem(ids: string[], pool: PoolItem[]): PoolItem | null {
  if (ids.length !== 1 || !ids[0]!.startsWith("order:")) return null;
  const it = pool.find((p) => p.id === ids[0] && p.kind === "job");
  return it && it.lines.length === 1 ? it : null;
}
/** ברירת המחדל: כל מה שממתין (במשטחים) */
export const qtyStart = (item: Pick<PoolItem, "pallets">): { unit: QtyUnit; value: number } => ({ unit: "pallets", value: Math.max(1, item.pallets) });
/** צעד במונה: משטח אחד, או תכולת משטח (לפחות 100 / 1) ביחידות. לא יורד מ־1 ולא עולה על התקרה של השרת */
export function stepQty(unit: QtyUnit, value: number, dir: 1 | -1, perPallet: number | null): number {
  const step = unit === "pallets" ? 1 : perPallet && perPallet > 0 ? perPallet : 1;
  const max = unit === "pallets" ? 999 : 10_000_000;
  return Math.min(max, Math.max(1, Math.round(value + dir * step)));
}
/** הקלט ל־setPlanQty (ללא הפקע והחלק). בלי מספר חוקי — null: לא קובעים כמות */
export function planQtyArgs(unit: QtyUnit, value: number): { pallets: number } | { qty: number } | null {
  if (!Number.isInteger(value) || value < 1) return null;
  return unit === "pallets" ? { pallets: value } : { qty: value };
}
