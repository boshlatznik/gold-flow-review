/**
 * PURCHASING-V2, קבלה בסריקה (docs/specs/purchasing-v2.md §5.6): מה נסרק. בלי מסד.
 * • מספר ההזמנה שלנו (ה־QR / הברקוד על ההזמנה): "26/R00012", "26200012", או מספר הזמנה של חשבשבת.
 * • תווית של הספק: GS1-128 (AI 01/02 = GTIN, 10 = אצווה, 30/37 = כמות), או סתם קוד. הקוד הוא המפתח בזיכרון של הספק.
 * • כל משטח שנסרק = שורה; אותה תווית פעמיים באותה קבלה — לא (כבר נסרק).
 */
export type ScanRead = { poNumber: number | null; code: string; gtin: string; lot: string; qty: number | null };

const GS = String.fromCharCode(29);

/** "26/R00012" → 26200012; "26200012" → 26200012; "14403" → 14403 (מספר של חשבשבת); אחרת null */
export function poNumberOf(raw: string): number | null {
  const s = raw.trim().toUpperCase();
  const ours = /^(\d{2})\/R(\d{1,5})$/.exec(s);
  if (ours) return Number(ours[1]) * 1_000_000 + 200_000 + Number(ours[2]);
  if (/^\d{3,9}$/.test(s)) return Number(s);
  return null;
}

/** AI באורך קבוע (GS1): 01, 02 = 14; 11–17 = 6; 00 = 18. משתנים: 10, 21, 30, 37 עד GS או הסוף */
const FIXED: Record<string, number> = { "00": 18, "01": 14, "02": 14, "11": 6, "12": 6, "13": 6, "15": 6, "16": 6, "17": 6 };
const VARIABLE = new Set(["10", "21", "30", "37", "240", "241", "400"]);

export function parseGs1(raw: string): Record<string, string> | null {
  let s = raw.replace(/^\]C1|^\]e0|^\]d2/, "").replace(/\((\d{2,4})\)/g, (_m, ai: string) => `${GS}${ai}`);
  if (s.startsWith(GS)) s = s.slice(1);
  if (!/^\d{2}/.test(s)) return null;
  const out: Record<string, string> = {};
  let i = 0;
  let guard = 0;
  while (i < s.length && guard++ < 20) {
    if (s[i] === GS) {
      i++;
      continue;
    }
    const two = s.slice(i, i + 2);
    const three = s.slice(i, i + 3);
    if (FIXED[two]) {
      const v = s.slice(i + 2, i + 2 + FIXED[two]!);
      if (v.length < FIXED[two]! || !/^\d+$/.test(v)) return null;
      out[two] = v;
      i += 2 + FIXED[two]!;
      continue;
    }
    const ai = VARIABLE.has(three) ? three : VARIABLE.has(two) ? two : "";
    if (!ai) return null;
    const end = s.indexOf(GS, i + ai.length);
    out[ai] = s.slice(i + ai.length, end < 0 ? s.length : end).slice(0, 30);
    i = end < 0 ? s.length : end + 1;
  }
  return Object.keys(out).length ? out : null;
}

/** בלי רווחים ובלי תווי בקרה (GS של GS1 וכו׳) */
const clean = (s: string) =>
  [...s]
    .filter((c) => c.charCodeAt(0) > 31 && !/\s/.test(c))
    .join("")
    .toUpperCase()
    .slice(0, 80);

/** מה שנסרק: מספר הזמנה, או תווית (קוד, GTIN, אצווה, כמות) */
export function readScan(raw: string): ScanRead {
  const text = raw.trim();
  const po = poNumberOf(text);
  if (po !== null && /\/R/i.test(text)) return { poNumber: po, code: "", gtin: "", lot: "", qty: null };
  const body = text.startsWith(GS) ? text.slice(1) : text;
  const g = /^(\]C1|\]e0|\]d2|\(\d{2}\))?\d{2}/.test(body) && text.length >= 16 ? parseGs1(text) : null;
  if (g && (g["01"] || g["02"])) {
    const q = Number(g["30"] ?? g["37"] ?? "");
    return { poNumber: null, code: (g["01"] ?? g["02"])!, gtin: (g["01"] ?? g["02"])!, lot: g["10"] ?? "", qty: Number.isFinite(q) && q > 0 ? q : null };
  }
  if (po !== null) return { poNumber: po, code: clean(text), gtin: "", lot: "", qty: null };
  return { poNumber: null, code: clean(text), gtin: "", lot: "", qty: null };
}

/** המפתח בזיכרון של הספק לתווית: אותו קוד בכל ריווח / אותיות */
export const labelKey = (code: string) => `label:${clean(code)}`;

export type ScannedPallet = { lineId: number; qty: number; label: string; lot: string };

/** הקבלה מהמשטחים: כמות לכל שורה; תווית כפולה ושורה שלא בהזמנה — נדחים */
export function palletsToLines(pallets: ScannedPallet[], lineIds: number[]): { lines: { lineId: number; qty: number }[]; stop: string[] } {
  const stop: string[] = [];
  const seen = new Set<string>();
  const sum = new Map<number, number>();
  pallets.forEach((p, i) => {
    const n = i + 1;
    if (!lineIds.includes(p.lineId)) stop.push(`משטח ${n}: לא שורה בהזמנה`);
    if (!(p.qty > 0 && p.qty <= 9_999_999)) stop.push(`משטח ${n}: כמות לא תקינה`);
    const k = p.label ? clean(p.label) : "";
    if (k) {
      if (seen.has(k)) stop.push(`משטח ${n}: התווית כבר נסרקה`);
      seen.add(k);
    }
    sum.set(p.lineId, (sum.get(p.lineId) ?? 0) + (p.qty > 0 ? p.qty : 0));
  });
  if (!pallets.length) stop.push("לא נסרק אף משטח");
  return { lines: [...sum.entries()].map(([lineId, qty]) => ({ lineId, qty })), stop };
}

/** הכמות הרגילה במשטח של שורה: מה שהיה הכי הרבה פעמים במשטחים קודמים של אותו פריט אצל הספק */
export function usualQty(prev: number[]): number | null {
  if (!prev.length) return null;
  const c = new Map<number, number>();
  for (const q of prev) c.set(q, (c.get(q) ?? 0) + 1);
  return [...c.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]![0];
}
