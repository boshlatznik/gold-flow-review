/**
 * PURCHASING-V2 (הבעלים 1.12.2026, docs/specs/purchasing-v2.md): החומר של ההצמדה (שלב mount) — ח״צ / לוח / קרטון דחוס — מתוך המאפיינים של הפקע,
 * הכמות, העיגול לאריזה ולמינימום, ואיך דרישה מפקע נכנסת להזמנה. בלי מסד.
 *
 * • הסוג מהמאפיין "הצמדה" (traits.ts mount.type): ח"צ לבן / ח"צ חום / לוח / קרטון דחוס. "לא" / ריק — אין הצמדה. "כן" — לא ידוע איזה, אדם משלים.
 * • הגל: E, אלא אם כתוב B (בעלים 4.11: "E ברירת המחדל אלא אם אמרתי b"). לקרטון דחוס אין גל.
 * • המידה: "מידה" בהצמדה, ואם אין — גודל הגיליון של הנייר. מ״מ, הצלע הקצרה קודם (72/102 = 102/72).
 * • הכמות (CTO 1.12): הגיליונות המודפסים אחרי פחת הדפוס (נטו), ועוד פחת ההצמדה של המפעל (ברירת מחדל 3%).
 * • דרישה אוטומטית (CTO 1.12): פריט עם ספק מועדף ומחיר ידוע — ישר לטיוטה (והמשימה לייצור יוצאת בכל זאת); אחרת — דרישה + משימה,
 *   ונכנסת לטיוטה ב"להזמין" או במעבר למשרד בשעה שנקבעה. המשרד מאשר כל הזמנה.
 */
import { addDaysYmd, israelInstant, israelYmd } from "@/lib/mes/rules/dates";
import { parseSheetSize } from "@/modules/purchasing/rules/paper";

export type BoardKind = "ח״צ" | "לוח" | "קרטון דחוס";
export type BoardColour = "לבן" | "חום" | "";
export type BoardFlute = "E" | "B" | "";
export type BoardSpec = { kind: BoardKind; colour: BoardColour; flute: BoardFlute; w: number; l: number };

export type BoardRead = { spec: BoardSpec; why: "" } | { spec: null; why: "none" | "kind" | "size" };

const norm = (v: unknown) =>
  String(v ?? "")
    .replace(/[״"'׳]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** "ח"צ חום" → ח״צ חום; "לוח" → לוח; "כן" → לא ידוע איזה */
export function boardKindOf(type: unknown): { kind: BoardKind; colour: BoardColour } | "none" | "unknown" {
  const t = norm(type);
  if (!t || t === "לא") return "none";
  if (/^חצ/.test(t)) return { kind: "ח״צ", colour: /לבן/.test(t) ? "לבן" : /חום/.test(t) ? "חום" : "" };
  if (/^לוח/.test(t)) return { kind: "לוח", colour: /לבן/.test(t) ? "לבן" : /חום/.test(t) ? "חום" : "" };
  if (/קרטון\s*דחוס/.test(t)) return { kind: "קרטון דחוס", colour: "" };
  return "unknown";
}

/** B רק כשכתוב (אות לבד, או "גל B" / "גל בי"); אחרת E */
export function fluteOf(...texts: unknown[]): "E" | "B" {
  const t = texts.map((x) => String(x ?? "")).join(" ");
  return /(^|[^A-Za-z])[Bb]([^A-Za-z]|$)|גל\s*בי/.test(t) ? "B" : "E";
}

/** החומר להצמדה של פקע: המאפיינים של שלב ההצמדה, וגודל הגיליון של הנייר כשאין מידה */
export function boardFromTraits(mount: Record<string, unknown> | undefined, paperSize: { w: number; l: number } | null): BoardRead {
  const m = mount ?? {};
  const k = boardKindOf(m.type);
  if (k === "none") return { spec: null, why: "none" };
  if (k === "unknown" || (k.kind === "ח״צ" && !k.colour)) return { spec: null, why: "kind" };
  const size = parseSheetSize(m.size) ?? paperSize;
  if (!size) return { spec: null, why: "size" };
  const flute = k.kind === "קרטון דחוס" ? "" : fluteOf(m.type, m.size, m.note);
  return { spec: { kind: k.kind, colour: k.colour, flute, w: size.w, l: size.l }, why: "" };
}

/** אותו גיליון פיזי = אותו מפתח, בכל איות */
export function boardKey(s: BoardSpec): string {
  const w = Math.min(s.w, s.l);
  const l = Math.max(s.w, s.l);
  return `board|${s.kind}|${s.colour}|${s.flute}|${Math.round(w)}x${Math.round(l)}`;
}

const cm = (mm: number) => {
  const c = mm / 10;
  return Number.isInteger(c) ? String(c) : c.toFixed(1);
};
/** "ח״צ חום E 72×102" */
export function boardName(s: BoardSpec): string {
  return [s.kind, s.colour, s.flute, `${cm(Math.min(s.w, s.l))}×${cm(Math.max(s.w, s.l))}`].filter(Boolean).join(" ");
}

export function boardFromKey(key: string): BoardSpec | null {
  const m = /^board\|([^|]+)\|([^|]*)\|([^|]*)\|(\d+)x(\d+)$/.exec(key);
  if (!m) return null;
  return { kind: m[1] as BoardKind, colour: m[2] as BoardColour, flute: m[3] as BoardFlute, w: Number(m[4]), l: Number(m[5]) };
}

/** גיליונות ח״צ לפקע: הגיליונות המודפסים (נטו, אחרי פחת הדפוס) + פחת ההצמדה */
export function boardSheets(printedSheets: number, wastePct: number): number {
  if (!(printedSheets > 0)) return 0;
  const pct = Number.isFinite(wastePct) && wastePct >= 0 && wastePct <= 50 ? wastePct : 3;
  return Math.ceil(printedSheets * (1 + pct / 100) - 1e-9);
}

/** הכמות להזמנה: הצורך, מעוגל למעלה לאריזה, ולא פחות מהמינימום */
export function orderQty(need: number, pack?: number | null, min?: number | null): number {
  if (!(need > 0)) return 0;
  const p = pack && pack > 0 ? pack : 0;
  let q = p ? Math.ceil(need / p - 1e-9) * p : Math.ceil(need - 1e-9);
  if (min && min > q) q = p ? Math.ceil(min / p - 1e-9) * p : min;
  return q;
}

/** למה הכמות בשורה שונה מהצורך: "7,130 · עוגל לאריזה של 500" */
export function qtyReason(need: number, qty: number, pack?: number | null, min?: number | null): string {
  if (qty === need) return "";
  const f = (n: number) => n.toLocaleString("en-US");
  if (min && qty === min && min >= need) return `מינימום להזמנה ${f(min)}`;
  if (pack && pack > 0) return `עוגל לאריזה של ${f(pack)}`;
  return "";
}

export const TEMP_PREFIX = "NEW-";
/** מק״ט זמני: פריט שנפתח ב־GOLD FLOW ועוד לא בחשבשבת */
export const isTempKey = (key: string) => /^NEW-\d{1,6}$/i.test(key.trim());
export const tempKey = (n: number) => `${TEMP_PREFIX}${String(n).padStart(4, "0")}`;

/** דרישה אוטומטית: ישר לטיוטה רק עם ספק מועדף, מחיר ידוע ומק״ט אמיתי (CTO 1.12) */
export function autoRoute(o: { preferredSupplier: string; price: number | null | undefined; itemKey: string }): "draft" | "proposed" {
  return o.preferredSupplier && (o.price ?? 0) > 0 && o.itemKey && !isTempKey(o.itemKey) ? "draft" : "proposed";
}

export type NetJob = { woId: string; key: string; need: number; due: string | null };
export type NetCover = { woId: string; key: string; need: number; fromStock: number; fromOrder: number; missing: number };

const byDue = (a: NetJob, b: NetJob) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.woId.localeCompare(b.woId);

/** הצורך מול המלאי ומול מה שכבר בהזמנות מאושרות: הקרוב ביותר קודם, קודם מלאי פנוי ואחר כך הזמנות, השאר חסר */
export function netNeeds(jobs: NetJob[], stock: Map<string, number>, open: { key: string; open: number }[]): NetCover[] {
  const onOrder = new Map<string, number>();
  for (const o of open) onOrder.set(o.key, (onOrder.get(o.key) ?? 0) + Math.max(0, o.open));
  const leftStock = new Map<string, number>();
  const out: NetCover[] = [];
  for (const j of [...jobs].sort(byDue)) {
    if (!leftStock.has(j.key)) leftStock.set(j.key, Math.max(0, stock.get(j.key) ?? 0));
    const s = leftStock.get(j.key)!;
    const fromStock = Math.min(s, j.need);
    leftStock.set(j.key, s - fromStock);
    const o = onOrder.get(j.key) ?? 0;
    const fromOrder = Math.min(o, j.need - fromStock);
    onOrder.set(j.key, o - fromOrder);
    out.push({ woId: j.woId, key: j.key, need: j.need, fromStock, fromOrder, missing: j.need - fromStock - fromOrder });
  }
  return out;
}

/** השעה שבה דרישה בלי תשובה עוברת למשרד: היום בשעה שנקבעה (שעון ישראל), ואם כבר עברה — יום העבודה הבא באותה שעה */
export function escalateAt(now: Date, hour: number, isWorkday: (d: Date) => boolean = () => true): Date {
  const h = Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : 10;
  let ymd = israelYmd(now);
  for (let i = 0; i < 14; i++) {
    const t = israelInstant(ymd, h * 60);
    if (t > now && isWorkday(new Date(`${ymd}T12:00:00Z`))) return t;
    ymd = addDaysYmd(ymd, 1);
  }
  return israelInstant(ymd, h * 60);
}
