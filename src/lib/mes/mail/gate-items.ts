/**
 * מה שהשער (xAI) מנה במייל הוא ניחוש, ולפעמים ה"כמות" שלו היא הסכום של המסמך (22.11.2026, דורון 5067: 1,000 יח׳ × 3.20 = 3,200,
 * והשער כתב כמות 3200). כמות כזו לא נכנסת לשורה: השדה נשאר ריק למילוי, ולא מספר שגוי שנראה אמין.
 *
 * כמות חשודה כסכום: המספר כתוב בטקסט של המייל / המסמך ליד תווית של סכום (סה״כ, לתשלום, Total, Amount) או עם סימן מטבע,
 * או שהוא המכפלה של שני מספרים אחרים שבטקסט שאחד מהם נראה כמחיר (3.20). טהור.
 */
const numOf = (v: string) => Number(String(v ?? "").replace(/[,\s]/g, ""));
const NUM = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;
const LABEL = /(?:סה["״']?כ|סך\s*הכל|לתשלום|מחיר\s*כולל|(?<![a-z])(?:grand\s+)?total(?![a-z])|(?<![a-z])amount(?![a-z])|(?<![a-z])sum(?![a-z]))[^\n\d]{0,40}$/i;
const CURRENCY = /^\s*(?:₪|ש["״']?ח|nis|ils|\$|usd|€|eur)|(?:₪|\$|€)\s*$/i;

export function qtyIsDocTotal(qty: string | number | null | undefined, text: string | null | undefined): boolean {
  const q = numOf(String(qty ?? ""));
  const t = String(text ?? "");
  if (!(q > 0) || !t) return false;
  const found: { value: number; raw: string; at: number }[] = [];
  for (const m of t.matchAll(NUM)) found.push({ value: numOf(m[0]), raw: m[0], at: m.index ?? 0 });
  for (const f of found) {
    if (Math.abs(f.value - q) > 0.005) continue;
    const before = t.slice(Math.max(0, f.at - 60), f.at);
    const after = t.slice(f.at + f.raw.length, f.at + f.raw.length + 8);
    if (LABEL.test(before) || CURRENCY.test(after) || CURRENCY.test(before.slice(-4))) return true;
  }
  // המכפלה של כמות ומחיר שכתובים במסמך: 1000 × 3.20 = 3200
  const prices = found.filter((f) => /\.\d{1,4}$/.test(f.raw) && f.value > 0 && f.value < q);
  return prices.some((p) => found.some((o) => o !== p && Number.isInteger(o.value) && o.value > 1 && o.value !== q && Math.abs(o.value * p.value - q) < 0.005));
}

/** הפריטים של השער בלי כמות שהיא הסכום של המסמך */
export function saneGateItems<T extends { item: string; qty: string }>(items: T[], text: string | null | undefined): T[] {
  return items.map((i) => (qtyIsDocTotal(i.qty, text) ? { ...i, qty: "" } : i));
}
