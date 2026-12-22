/**
 * לקוח ה (ח.פ. 519000087, "PO2600009x") — תוכנית הקליטה P2, 18.11.2026. כללים על הזמנה שכבר נקראה (normalize בלבד:
 * קובצי ה־PDF לא היו בפיתוח).
 *
 * • המק״ט הוא המק״ט של לקוח ה (BXYESH006), לא הברקוד (EAN): מספר של 12–13 ספרות בשדה המק״ט, כשבשורה כתוב מק״ט אחד אמיתי —
 *   המק״ט מתחלף בו והמספר עובר לשדה הברקוד (26/00033 שורה 6). בלי מק״ט אמיתי בשורה — נשאר, עם הערה.
 * • שורות כפולות של אותו פריט מסתכמות לשורה אחת (BXYESH006 7,000 + 7,000 → 14,000): רק אותו מק״ט, אותו מחיר ואותו תאריך
 *   אספקה (וגם אותה הזמנה של הלקוח של הלקוח ואותה יחידת מידה). אותו פריט בשני תאריכים הוא שתי אספקות, ונשאר שתי שורות.
 *   השורה המסוכמת אינה "שורה מאוחדת" (אין mergedFrom): ההשוואה מול מסמך חוזר מכירה סכום של שורות (order-update foldSummed).
 *
 * סך השורות לא משתנה: אותו מחיר על סכום הכמויות. לא עושה: לא נוגע בלקוח אחר, ופעולה חוזרת לא משנה שוב.
 */
import type { PulledLine, PulledOrder } from "@/lib/mes/po-read";
import { itemKey } from "@/lib/mes/rules/item-key";
import { priceOf, qtyOf, realCode, withNote } from "./family-lines";
import type { PoTemplate } from "./types";

export const CUSTE_TAX_ID = "519000087";

const EAN = /^\d{12,13}$/;
/** מק״ט של לקוח: אותיות לטיניות ואחריהן ספרות (BXYESH006), 5 תווים ומעלה */
const SKU = /(?<![A-Za-z0-9])[A-Z]{2,}[A-Z0-9]*\d{2,}[A-Z0-9]*(?![A-Za-z0-9])/g;
export const CUSTE_EAN_NOTE = "לקוח ה: בשדה המק״ט נקרא ברקוד (EAN) ולא נמצא בשורה מק״ט של לקוח ה — לבחור מק״ט";

const round2 = (n: number) => Math.round(Number((n * 100).toPrecision(12))) / 100;

/** המק״ט האמיתי שבשורה: מהמק״ט של הלקוח, אחרת האחד שכתוב בתיאור / בפרטים. "" — אין, או יותר מאחד */
function skuOf(line: PulledLine): string {
  const own = String(line.customerItemCode ?? "").trim();
  if (own && !/^\d+$/.test(own)) return own;
  const found = [...new Set(`${line.description}\n${line.details}`.match(SKU) ?? [])].filter((c) => c.length >= 5);
  return found.length === 1 ? found[0]! : "";
}

function eanToBarcode(order: PulledOrder): PulledOrder {
  let missing = false;
  const lines = order.lines.map((line) => {
    const code = line.itemCode.trim();
    if (!EAN.test(code)) return line;
    const sku = skuOf(line);
    if (!sku) {
      missing = true;
      return line;
    }
    return { ...line, itemCode: sku, barcode: line.barcode.trim() || code };
  });
  const out = lines.some((l, i) => l !== order.lines[i]) ? { ...order, lines } : order;
  return missing ? withNote(out, CUSTE_EAN_NOTE) : out;
}

function sumDuplicates(order: PulledOrder): PulledOrder {
  const at = new Map<string, number>();
  const lines: PulledLine[] = [];
  for (const line of order.lines) {
    const code = realCode(line.itemCode);
    const price = priceOf(line.unitPrice);
    const qty = qtyOf(line.qty);
    // בלי מק״ט או בלי כמות — לא מסכמים
    const key = code && qty > 0 ? [itemKey(code), Number.isNaN(price) ? "" : String(price), line.due, line.customerPo ?? "", line.unit ?? "", line.priceUnit ?? ""].join("\u0000") : "";
    const first = key ? at.get(key) : undefined;
    if (!key || first === undefined) {
      if (key) at.set(key, lines.length);
      lines.push(line);
      continue;
    }
    const kept = lines[first]!;
    const { lineTotal: _printed, ...rest } = kept;
    const totals = [kept.lineTotal, line.lineTotal].map((t) => priceOf(String(t ?? "").replace(/,/g, "")));
    lines[first] = {
      ...rest,
      qty: String(qtyOf(kept.qty) + qty),
      details: [...new Set([kept.details.trim(), line.details.trim()].filter(Boolean))].join("\n"),
      barcode: kept.barcode.trim() || line.barcode.trim(),
      ...(totals.every((t) => t > 0) ? { lineTotal: String(round2(totals[0]! + totals[1]!)) } : {}),
    };
  }
  return lines.length === order.lines.length ? order : { ...order, lines };
}

export function normalizeCuste(order: PulledOrder): PulledOrder {
  return sumDuplicates(eanToBarcode(order));
}

export const custeTemplate: PoTemplate = { id: "custe", name: "לקוח ה", taxIds: [CUSTE_TAX_ID], normalize: (order) => normalizeCuste(order) };
