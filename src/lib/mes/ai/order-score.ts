/**
 * ציון לקריאת הזמנה (בלי לדעת מה נכון) ומול האמת (מה שנשמר), ומזהה פורמט — ללמידה איזה מודל קורא כל לקוח / פורמט.
 * לא עושה: לא קורא למודלים ולא כותב למסד.
 */
import type { PulledOrder } from "@/lib/mes/po-read";

const OWN_TAX = "519000038";
const digits = (v: string) => String(v ?? "").replace(/\D/g, "");
const num = (v: string) => Number(String(v ?? "").replace(/[^\d.]/g, ""));
const norm = (v: string) => String(v ?? "").toLowerCase().replace(/["'״׳`]/g, "").replace(/\s+/g, " ").trim();

/** ח.פ. / עוסק מורשה ישראלי תקין (ספרת ביקורת) */
export function validIsraeliId(v: string): boolean {
  const d = digits(v);
  if (d.length !== 9 || d === OWN_TAX) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let x = Number(d[i]) * ((i % 2) + 1);
    if (x > 9) x -= 9;
    sum += x;
  }
  return sum % 10 === 0;
}

/** מזהה פורמט מהקובץ לפני הקריאה: ח.פ. של המנפיק בטקסט, אחרת דומיין המייל; ועוד "טקסט" / "סריקה" */
export function formatKeyOf(text: string, scanned: boolean): string {
  const kind = scanned ? "scan" : "text";
  const ids = [...new Set((text.match(/\b\d{9}\b/g) ?? []).filter(validIsraeliId))];
  if (ids.length) return `tax:${ids[0]}|${kind}`;
  const domains = [...new Set((text.match(/[\w.+-]+@([\w-]+(?:\.[\w-]+)+)/g) ?? []).map((m) => m.split("@")[1]!.toLowerCase()))].filter(
    (d) => !/gold-letter|gmail\.com|walla|hotmail|outlook|yahoo|icloud|live\.com/.test(d),
  );
  if (domains.length) return `domain:${domains[0]}|${kind}`;
  const sites = [...new Set((text.match(/www\.([\w-]+(?:\.[\w-]+)+)/gi) ?? []).map((m) => m.slice(4).toLowerCase()))].filter((d) => !/gold-letter/.test(d));
  if (sites.length) return `domain:${sites[0]}|${kind}`;
  return "";
}

/** מזהה פורמט מהתוצאה (סריקה בלי טקסט): ח.פ. שנקרא, אחרת שם הלקוח */
export function formatKeyFromResult(p: PulledOrder | null, scanned: boolean): string {
  const kind = scanned ? "scan" : "text";
  if (!p) return "";
  if (validIsraeliId(p.taxId)) return `tax:${digits(p.taxId)}|${kind}`;
  const name = norm(p.customer).replace(/\s*(בע"?מ|ltd|llc|inc)\.?$/i, "").slice(0, 40);
  return name ? `name:${name}|${kind}` : "";
}

export type ReadScore = { score: number; checks: string[] };

/**
 * ציון 0–100 בלי לדעת מה נכון: שדות שנמצאו (ח.פ. תקין), שורות שלמות, סכומים שמתאימים (checkTotals ב־layoutNotes),
 * מק״טים וכמויות שמופיעים בטקסט שבקובץ, והסכמה עם המודלים האחרים (מספר הזמנה, ח.פ., מספר שורות, מק״טים).
 */
export function scoreRead(p: PulledOrder | null, ctx: { text?: string; peers?: (PulledOrder | null)[] } = {}): ReadScore {
  if (!p) return { score: 0, checks: ["לא החזיר תוצאה"] };
  const checks: string[] = [];
  let score = 0;
  const add = (pts: number, ok: boolean, label: string) => {
    if (ok) score += pts;
    else checks.push(label);
  };
  add(8, Boolean(p.customer?.trim()), "אין לקוח");
  add(8, validIsraeliId(p.taxId) || Boolean(p.foreign), "אין ח.פ. תקין");
  add(8, Boolean(p.orderNo?.trim()), "אין מספר הזמנה");
  add(4, Boolean(p.openedOn), "אין תאריך");
  const lines = p.lines ?? [];
  add(12, lines.length > 0, "אין שורות");
  if (lines.length) {
    const full = lines.filter((l) => num(l.qty) > 0 && (l.itemCode && l.itemCode !== "—" || l.description)).length / lines.length;
    score += Math.round(14 * full);
    if (full < 1) checks.push(`${lines.length - Math.round(full * lines.length)} שורות חסרות כמות / פריט`);
    const priced = lines.filter((l) => num(l.unitPrice) > 0).length / lines.length;
    score += Math.round(6 * priced);
    if (priced < 1) checks.push("שורות בלי מחיר");
  }
  // סכומים: checkTotals כותב הערה כשהשורות / מע״מ / לתשלום לא מסתדרים
  const totalsBad = (p.layoutNotes ?? []).filter((n) => /שונה|אבל במסמך|אינו 18%/.test(n)).length;
  add(12, totalsBad === 0, `${totalsBad} סכומים לא מתאימים`);
  // התאמה לטקסט שבקובץ (PDF עם שכבת טקסט)
  const text = norm(ctx.text ?? "").replace(/,/g, "");
  if (text.length > 200 && lines.length) {
    const found = lines.filter((l) => {
      const code = norm(l.itemCode);
      const qty = String(num(l.qty));
      return (code && code !== "—" && text.includes(code)) || (qty !== "0" && text.includes(qty));
    }).length / lines.length;
    score += Math.round(14 * found);
    if (found < 1) checks.push("שורות שלא נמצאו בטקסט שבקובץ");
  } else score += 7; // אין טקסט לבדוק — חצי
  // הסכמה עם האחרים
  const peers = (ctx.peers ?? []).filter((x): x is PulledOrder => Boolean(x) && x !== p);
  if (peers.length) {
    const agree = (pick: (o: PulledOrder) => string) => {
      const mine = pick(p);
      if (!mine) return 0;
      return peers.filter((o) => pick(o) === mine).length / peers.length;
    };
    const parts = [
      agree((o) => norm(o.orderNo)),
      agree((o) => digits(o.taxId)),
      agree((o) => String(o.lines.length)),
      agree((o) => o.lines.map((l) => norm(l.itemCode)).sort().join("|")),
      agree((o) => o.lines.map((l) => String(num(l.qty))).sort().join("|")),
    ];
    const a = parts.reduce((x, y) => x + y, 0) / parts.length;
    score += Math.round(14 * a);
    if (a < 0.5) checks.push("לא מסכים עם רוב המודלים");
  } else score += 7;
  return { score: Math.min(100, score), checks };
}

/** כמה התוצאה קרובה למה שנשמר בפועל (0–1): לקוח, ח.פ., מספר הזמנה, ולכל שורה — מק״ט, כמות, מחיר ומילות התיאור */
export function truthScore(p: PulledOrder | null, truth: { customer: string; taxId: string; orderNo: string; lines: { itemCode: string; description: string; qty: string; unitPrice: string }[] }): number {
  if (!p) return 0;
  const parts: number[] = [];
  parts.push(norm(p.orderNo) === norm(truth.orderNo) ? 1 : 0);
  if (truth.taxId) parts.push(digits(p.taxId) === digits(truth.taxId) ? 1 : 0);
  if (truth.customer) parts.push(norm(p.customer).includes(norm(truth.customer).slice(0, 6)) || norm(truth.customer).includes(norm(p.customer).slice(0, 6)) ? 1 : 0);
  for (const t of truth.lines) {
    const hit = p.lines.find((l) => norm(l.itemCode) === norm(t.itemCode)) ?? p.lines.find((l) => num(l.qty) === num(t.qty));
    if (!hit) {
      parts.push(0);
      continue;
    }
    const words = norm(t.description).split(" ").filter((w) => w.length > 1);
    const got = new Set(norm(hit.description).split(" "));
    const desc = words.length ? words.filter((w) => got.has(w)).length / words.length : 1;
    parts.push((Number(num(hit.qty) === num(t.qty)) + Number(!t.unitPrice || Math.abs(num(hit.unitPrice) - num(t.unitPrice)) < 0.001) + desc + Number(norm(hit.itemCode) === norm(t.itemCode))) / 4);
  }
  if (p.lines.length > truth.lines.length) parts.push(0); // שורות עודפות
  return parts.length ? parts.reduce((x, y) => x + y, 0) / parts.length : 0;
}
