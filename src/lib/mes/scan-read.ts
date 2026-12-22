/** הזמנה סרוקה בלי שכבת טקסט נקראת מהתמונה שבקובץ. */
import { aiFetch, aiKeyPresent, gatewayState } from "@/lib/mes/ai/client";
import { parseUsage, rememberUsage } from "@/lib/mes/ai/usage";
import { imageMime } from "@/lib/mes/image-mime";
import { readFileSync } from "node:fs";
import { fixMirroredParens, pullPurchaseOrder, type PulledLine, type PulledOrder } from "@/lib/mes/po-read";
import { checkTotals, jobCodeFrom } from "@/lib/mes/il-order";
import { scannedTotals, UNIT_BASIS_NOTE } from "@/lib/mes/rules/po-totals";
import { partialJson } from "@/lib/mes/rules/partial-json";
import { normTaxId, soleTaxId } from "@/lib/mes/rules/tax-id";
import { validIsraeliId } from "@/lib/mes/ai/order-score";
import { CURRENCIES } from "@/lib/mes/rules/delivery-pack";
import { lineSpec, specColumnsText, specLinesFromText } from "@/lib/mes/rules/po-spec";
import { deliveryDateInText } from "@/lib/mes/rules/doc-due";
import { pdfScanImages } from "@/lib/mes/pdf-images";

const OURS = /אות\s*הזהב|הזהב\s*תעשי|gold[\s-]*letter/i;

/** טקסט של תא שיש בו כמה שורות (פרטי עבודה): שומרים את השורות, מנקים רווחים בתוך כל שורה */
function keepLines(value: unknown, max: number): string {
  return String(value ?? "")
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, max);
}

function jpegs(bytes: Buffer): Buffer[] {
  const found: Buffer[] = [];
  let from = 0;
  const startMark = Buffer.from([0xff, 0xd8, 0xff]);
  const endMark = Buffer.from([0xff, 0xd9]);
  while (found.length < 3 && from < bytes.length) {
    const start = bytes.indexOf(startMark, from);
    if (start < 0) break;
    const end = bytes.indexOf(endMark, start + 3);
    if (end < 0) break;
    const chunk = bytes.subarray(start, end + 2);
    if (chunk.length > 8_000) found.push(chunk);
    from = end + 2;
  }
  return found;
}

function clean(value: unknown, max: number): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function ownFree(value: string): string {
  return OURS.test(value) ? "" : value;
}

/**
 * תאריך מהתשובה של המודל: YYYY-MM-DD, או כמו שמודפס במסמך ישראלי — יום/חודש/שנה, גם בשנה של שתי ספרות ("02/12/26").
 * רק הצורה נבדקת כאן. תאריך שאינו קיים בלוח או שכבר עבר — rules/business-days documentDue ו־rules/intake-dates.
 */
function isoDate(value: string): string {
  const ymd = value.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (ymd) return `${ymd[1]}-${ymd[2]}-${ymd[3]}`;
  const dmy = value.match(/(?<!\d)(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})(?!\d)/);
  if (!dmy) return "";
  return `${dmy[3]!.length === 2 ? `20${dmy[3]}` : dmy[3]}-${dmy[2]!.padStart(2, "0")}-${dmy[1]!.padStart(2, "0")}`;
}

/** מה שהמודל החזיר הוא טקסט לא מהימן: יחידה רק מהרשימה הסגורה. "units" הוא ברירת המחדל ולא נשמר על השורה */
function unitOf(value: unknown): PulledLine["unit"] | undefined {
  const unit = clean(value, 20).toLowerCase();
  return unit === "sheets" || unit === "thousand" || unit === "rolls" ? unit : undefined;
}

/** מחיר ל־1,000: רק "1000" (גם "1,000"). כל דבר אחר — מחיר ליחידה */
function priceUnitOf(value: unknown): 1000 | undefined {
  return clean(value, 12).replace(/[,\s]/g, "") === "1000" ? 1000 : undefined;
}

/** ברקוד: 8 עד 14 ספרות (EAN / UPC). מק״ט או טקסט שנכנסו לשדה — לא ברקוד */
function barcodeOf(value: unknown): string {
  const raw = clean(value, 30);
  const digits = raw.replace(/[\s-]/g, "");
  return /^\d{8,14}$/.test(digits) ? digits : "";
}

const CURRENCY_SIGN: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP" };
/** מטבע המסמך: רק מהרשימה של המערכת (USD / EUR / GBP). שקלים וכל דבר אחר — "" */
function currencyOf(value: unknown): string {
  const raw = clean(value, 8);
  const code = CURRENCY_SIGN[raw] ?? raw.toUpperCase();
  return (CURRENCIES as readonly string[]).includes(code) ? code : "";
}

/** כל הערה על יחידת המידה של שורה מתחילה כך (כלל של לקוח שממיר את השורות, למשל לקוח ג בגיליונות, יכול להסיר אותה) */
export { UNIT_BASIS_NOTE };

/** שורה שהכמות שלה באלפים או שהמחיר שלה ל־1,000: הכמות והמחיר נשארים כמו במסמך, והמנהל רואה את זה לפני הפתיחה */
function unitNotes(lines: PulledLine[]): string[] {
  return lines.flatMap((line, i) => {
    const said = [line.unit === "thousand" ? "הכמות באלפים" : "", line.priceUnit === 1000 ? "המחיר ל־1,000" : ""].filter(Boolean);
    return said.length ? [`${UNIT_BASIS_NOTE}, שורה ${i + 1} (${line.itemCode}): ${said.join(", ")} — הכמות והמחיר נשארו כמו במסמך`] : [];
  });
}

function linesOf(value: unknown): PulledLine[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 40).flatMap((item) => {
    const row = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const details = keepLines(row.details, 1500);
    // המק״ט שבתוך הפרטים ("שם עבודה: מקט X") גובר על מה שנקרא כמק״ט: עמודת שם המוצר אינה מק״ט
    const fromDetails = jobCodeFrom(details);
    const productName = clean(row.productName, 120);
    const description = productName || clean(row.description, 180);
    const itemCode = fromDetails || clean(row.itemCode, 60);
    const qty = clean(row.qty, 20).replace(/[^\d.]/g, "");
    if (!description && !itemCode) return [];
    // עמודות מפרט נפרדות בטבלה (מידות, חומר, מבלט, אריזה) שהמודל החזיר לשורה — למפרט של השורה, לא לפרטים
    const columns = lineSpec(specColumnsText(row.spec));
    const unit = unitOf(row.unit);
    const priceUnit = priceUnitOf(row.priceUnit);
    const lineTotal = clean(row.lineTotal, 20).replace(/[^\d.]/g, "");
    // המק״ט של הלקוח רק כשהוא קוד אחר מזה שנכנס למק״ט
    const customerItemCode = clean(row.customerItemCode, 60);
    return [{
      itemCode: itemCode || "—",
      barcode: barcodeOf(row.barcode),
      description,
      qty: qty.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, ""),
      unitPrice: clean(row.unitPrice, 20).replace(/[^\d.]/g, ""),
      due: isoDate(clean(row.due, 20)),
      details,
      ...(Object.keys(columns).length ? { spec: columns } : {}),
      ...(unit ? { unit } : {}),
      ...(priceUnit ? { priceUnit } : {}),
      ...(lineTotal ? { lineTotal } : {}),
      ...(customerItemCode && customerItemCode !== itemCode ? { customerItemCode } : {}),
    }];
  });
}

/**
 * ה־JSON שבתשובה, גם כשהוא לא תקין עד הסוף: תווי שליטה בתוך מחרוזות (שורה חדשה בטקסט), שדה "text" (הטקסט המלא,
 * תמיד אחרון) שנקטע או שבור — אז בלעדיו, ותשובה שנקטעה (length) — מה שכבר שלם.
 */
export function parseAnswer(raw: string): Record<string, unknown> | null {
  // תווי בקרה בתשובה (שורות, טאבים שבורים) — מוחלפים ברווח במכוון
  // eslint-disable-next-line no-control-regex
  const s = raw.replace(/[\u0000-\u001f]+/g, " ");
  const start = s.indexOf("{");
  if (start < 0) return null;
  const tryParse = (x: string) => {
    try {
      const v = JSON.parse(x) as unknown;
      return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const end = s.lastIndexOf("}");
  const whole = end > start ? tryParse(s.slice(start, end + 1)) : null;
  if (whole) return whole;
  const textAt = s.lastIndexOf('"text"');
  if (textAt > start) {
    const head = s.slice(start, textAt).replace(/,\s*$/, "");
    const noText = tryParse(`${head}}`);
    if (noText) return noText;
  }
  return partialJson(s.slice(start));
}

export function applyScan(raw: string): PulledOrder | null {
  const parsed = parseAnswer(raw);
  if (!parsed) return null;
  const text = String(parsed.text ?? "");
  const docType = clean(parsed.docType, 40);
  const base = pullPurchaseOrder(text);
  // שורת מפרט שהמודל העתיק לטקסט אבל לא לפרטים של השורה: נכנסת לפרטים לפי המק״ט (rules/po-spec.ts)
  const scannedLines = specLinesFromText(linesOf(parsed.lines), text);
  // תאריך האספקה של ההזמנה כולה כמו שהמודל קרא אותו; תאריך שלפני תאריך ההזמנה אינו תאריך אספקה (לקוח א: 31/12/25)
  const openedOn = isoDate(clean(parsed.openedOn, 20)) || base.openedOn;
  const saidDue = isoDate(clean(parsed.dueDate, 20));
  const headDue = saidDue && (!openedOn || saidDue >= openedOn) ? saidDue : "";
  const email = clean(parsed.email, 80);
  // ח.פ. רק כשהוא מספר תקין (ספרת ביקורת) ולא שלנו: ספרה שנקראה לא נכון לא נכנסת, ואז נלקח מה שמודפס ליד תווית בטקסט
  const tax = normTaxId(clean(parsed.taxId, 20));
  const taxId = (tax && validIsraeliId(tax) ? tax : "") || base.taxId || soleTaxId(text);
  const currency = currencyOf(parsed.currency);
  // חו״ל רק כשהמודל אמר, המחירים במטבע זר, ואין במסמך ח.פ. ישראלי: הזמנה מקומית לא מאבדת מע״מ בגלל תשובה של מודל
  const foreign = Boolean(base.foreign) || ((parsed.foreign === true || /^(true|yes)$/i.test(clean(parsed.foreign, 8))) && Boolean(currency) && !taxId);
  const ship = parsed.shipTo && typeof parsed.shipTo === "object" && !Array.isArray(parsed.shipTo) ? (parsed.shipTo as Record<string, unknown>) : {};
  // כתובת אספקה שהיא אנחנו אינה מקום האספקה של הלקוח
  const shipOurs = OURS.test(`${clean(ship.name, 120)} ${clean(ship.address, 160)}`);
  const shipTo = (key: string, max: number) => (shipOurs ? "" : clean(ship[key], max));
  const firstDue = scannedLines.find((line) => line.due)?.due ?? "";
  const totals = checkTotals(scannedLines, { subtotal: clean(parsed.subtotal, 20), vat: clean(parsed.vat, 20), total: clean(parsed.total, 20) });
  const reference = clean(parsed.reference, 80);
  const customerPo = clean(parsed.customerPo, 80);
  return {
    ...base,
    customer: fixMirroredParens(ownFree(clean(parsed.customer, 120))) || base.customer,
    // ח.פ. של המנפיק, לא שלנו (הנמען)
    // המודל לא מילא: הח.פ. היחיד שמודפס ליד תווית בטקסט שהוא עצמו קרא (סריקה: אין שכבת טקסט אחרת)
    taxId,
    contact: ownFree(clean(parsed.contact, 80)) || base.contact,
    phone: clean(parsed.phone, 40) || base.phone,
    email: /gold-letter/i.test(email) ? base.email : email || base.email,
    address: ownFree(clean(parsed.address, 160)) || base.address,
    city: ownFree(clean(parsed.city, 40)) || base.city,
    orderNo: clean(parsed.orderNo, 80) || base.orderNo,
    openedOn: isoDate(clean(parsed.openedOn, 20)) || base.openedOn,
    // כמו בקורא מהטקסט: בלי תאריך אספקה בראש המסמך — התאריך של השורה הראשונה שיש לה תאריך. כל שורה שומרת את שלה (בעלים D1)
    // התווית בטקסט קודמת (נקראת בלי מודל, rules/doc-due.ts), אחריה מה שהמודל קרא מראש המסמך, ורק אז השורה הראשונה
    dueDate: deliveryDateInText(text, openedOn) || headDue || base.dueDate || firstDue,
    notes: [clean(parsed.notes, 500), base.notes].filter(Boolean).join("\n"),
    // הסכומים שה־AI קרא מהמסמך: הבדיקה מול השורות נעשית פעם אחת, אחרי שהשורות סופיות (finishPulled → withTotalsCheck)
    docTotals: scannedTotals({ subtotal: clean(parsed.subtotal, 20), vat: clean(parsed.vat, 20), total: clean(parsed.total, 20) }) ?? base.docTotals,
    lines: scannedLines.length ? scannedLines : base.lines,
    shipToName: shipTo("name", 120) || base.shipToName,
    shipToContact: shipTo("contact", 80) || base.shipToContact,
    shipToAddress: shipTo("address", 160) || base.shipToAddress,
    shipToCity: shipTo("city", 40) || base.shipToCity,
    shipToPhone: shipTo("phone", 40) || base.shipToPhone,
    reference: reference || base.reference,
    ...(customerPo || base.customerPo ? { customerPo: customerPo || base.customerPo } : {}),
    ...(foreign ? { foreign: true } : {}),
    ...(currency || base.currency ? { currency: currency || base.currency } : {}),
    layoutNotes: [...(base.layoutNotes ?? []), ...totals, ...unitNotes(scannedLines)],
    ...(docType && docType !== "customer_order" ? { docType } : {}),
  };
}

function apiKey(): string {
  const fromEnv = aiKeyPresent();
  if (fromEnv) return fromEnv;
  try {
    return readFileSync("/tmp/xai.key", "utf8").trim();
  } catch {
    return "";
  }
}

const PROMPT =
  "Gold Letter (אות הזהב, 519000038) is a packaging printer. This document should be a purchase order a customer sent to Gold Letter, but first decide docType: " +
  // לא כל קובץ שמגיע הוא הזמנה של לקוח: הזמנות רכש שלנו לספקים, אישורי הזמנה וחשבוניות של ספקים, שרטוטים
  // מי קונה ממי: בהזמנה של לקוח אות הזהב מופיעה כ"ספק" — וזה בדיוק מה שמבלבל
  "'customer_order' — another company BUYS from Gold Letter: it issued this purchase order (הזמנת רכש / הזמנת טובין / PO) and Gold Letter appears in it as the supplier or vendor ('ספק: אות הזהב', 'לכבוד אות הזהב'). This is the usual case — the word ספק next to Gold Letter means a customer order; " +
  "'our_purchase_order' — Gold Letter BUYS: Gold Letter issued the order (its letterhead or footer as the issuer, 'המזמין' is Gold Letter) and another company is the supplier ('ח.פ. ספק' that is not 519000038); " +
  "'supplier_document' — a company SELLS to Gold Letter and this is its own document: order confirmation (אישור הזמנה), invoice, quote or delivery note, where Gold Letter is the customer; " +
  "'not_order' — anything else (a drawing, a die layout, a letter or a notification). " +
  "When docType is not 'customer_order', still fill what you can. " +
  "The letterhead company is the customer. A לכבוד block that names אות הזהב or Gold Letter is us, not the customer. " +
  "Keep Hebrew and item descriptions exactly as printed. Do not translate. " +
  // מק״טים ומספרי הזמנה מערבבים אותיות וספרות; שגיאה נפוצה: Z נקרא 2
  "Item codes and order numbers mix Latin letters and digits. Read them character by character and copy exactly as printed. " +
  "Be careful with look-alike characters: Z vs 2 (Z has a straight top bar and a diagonal; 2 has a curved top), S vs 5, O vs 0, I or l vs 1, B vs 8, G vs 6. " +
  "Inside a code, letters usually stay letters and digits stay digits in the same position on other lines of the same order; use that to decide. " +
  // הזמנה ישראלית: ח.פ. של המנפיק, שם הישות ולא המותג, עמודות לפי מיקום, מק״ט מתוך הפרטים
  "The customer is the issuing company. Identify it by its registration number: ח.פ. / מספר שותפות / עוסק מורשה (9 digits) printed by the issuer goes to taxId — never the number of the recipient (Gold Letter, 519000038). " +
  "A brand or logo name is not the customer name: use the legal entity name printed near the registration number (a line like 'שותפות …' or '… בע\"מ'). " +
  "The document's own number (e.g. 'רכישה 1855', 'הזמנת רכש מספר …') is orderNo. A related order printed under related documents (e.g. 'הזמנה: WT-2103956') goes to reference, not orderNo. " +
  // ההזמנה של הלקוח של הלקוח ומספרים נוספים שעל המסמך (rules/po-refs.ts) — לא מספר ההזמנה עצמו
  "customerPo is the order number of the customer's own customer when one is printed ('CUSTOMER PO#', a 'הז. של לקוח' column) — never a copy of orderNo; 'מספרכם', 'משויך להזמנה' and the customer's internal order number also go to reference. " +
  "Read the item table by column position: in a Hebrew document the product-name column is on the right, the details column in the middle, and quantity, unit price, discount and total on the left. Every table row is a separate line, even when the product name repeats. " +
  "productName is the whole item-description cell (תיאור פריט / תאור פריט) exactly as printed — every word, including Latin words after a dash (for example 'אריזות Geneo Balance - פוייל כסף מט'), never only its first word. A cell that wraps to a second printed line is still one productName. " +
  "When the details contain 'שם עבודה: מקט CODE' (in either order), CODE is itemCode; the product-name column goes to productName, not itemCode. " +
  "Copy the whole details cell verbatim into details, one printed line per \\n, keeping headings such as 'פרטי הדפסה:' and 'גימור:' and every number (die numbers, sizes) exactly. Do not merge or drop lines: every printed line of the cell is one line in details, including a line that is only a size or measurement (for example '34.5/34.5 ס\"מ' or '57 ס\"מ/70 מ\"מ') — copy units and slashes exactly as printed. " +
  // שורת מפרט שמודפסת מתחת לשורת הפריט ואינה שורה בפני עצמה (בעלים 18.11: "DP400-W+PE KRAFTBACK" לא הגיע לפרטים)
  "A printed line directly under an item row that is not an item of its own — a material, board or specification code such as 'DP400-W+PE KRAFTBACK' — belongs to that item: copy it verbatim as a line of that item's details, never drop it and never make it a separate line. " +
  // עמודות מפרט שאינן בתא הפרטים (NextERP של לקוח ד: אורך / רוחב / גובה, בחבילה/באריזה) — rules/po-spec קורא אותן
  "When the item table has its own columns or rows for dimensions (אורך / רוחב / גובה), material or paper weight, sheet size, die number (מבלט) or packing quantity (בחבילה / באריזה / בקרטון), also give that line a key \"spec\": those printed values as 'label: value' pairs separated by ' | ', each label exactly as printed (for example 'אורך: 362 | רוחב: 278 | גובה: 30 | בחבילה: 40'). Only values printed for that line; never invent one, and omit the key when there are none. " +
  "notes: copy every work instruction printed outside the item table — production, artwork, packing, marking, pallets, delivery address/hours, samples — one per line, in the customer's wording. Skip payment terms, greetings and signatures. " +
  "Also give lineTotal for each line and the document subtotal (לפני מע\"מ), vat (מע\"מ) and total (לתשלום) as printed. " +
  // הרשימה המלאה (תוכנית הקליטה P2): תאריך לכל שורה (בעלים D1), יחידת הכמות ובסיס המחיר, ברקוד, מק״ט שני, מטבע ומקום אספקה
  "Each line also has five keys you may omit when empty or default. due: that line's own delivery date when the table prints a date per line (ת. אספקה / תאריך אספקה / Date Required / Delivery), as YYYY-MM-DD; a Hebrew document prints day/month/year; never the order's issue date, and empty when the row has no date of its own. " +
  // תאריך האספקה של ההזמנה כולה, כשהוא מודפס מחוץ לטבלה (בעלים 18.11: לקוח ג 26/00082, לקוח ד 26/00105 — נכנס פתיחה + 28)
  "dueDate (top level): the delivery date of the whole order when the document prints one outside the item table (ת. אספקה / תאריך אספקה / מועד אספקה / Delivery date, usually in the header or under the table), as YYYY-MM-DD; a Hebrew document prints day/month/year; never the order's issue date, and empty when no such date is printed. " +
  "unit: what qty counts, from the unit column — 'thousand' (אלף / K), 'sheets' (גיליון / גליונות / גל'), 'rolls' (גליל), otherwise 'units'; copy qty and unitPrice exactly as printed and never multiply or divide them yourself. priceUnit: '1000' when the price is per thousand (לאלף / ל-1,000 / per 1,000), otherwise '1'. " +
  "barcode: the EAN / UPC digits when the row prints one — a barcode never goes to itemCode. customerItemCode: only when the row prints two different item codes — the one you did not put in itemCode. " +
  "currency: USD, EUR or GBP when the prices are not in shekels (from the currency sign or column), otherwise empty. foreign: true only when the issuing company is outside Israel. " +
  "shipTo: the delivery block when one is printed (כתובת למשלוח / כתובת אספקה / Ship To) — name, address, city, contact, phone; leave it empty when the goods are delivered to Gold Letter. " +
  "Reply JSON only, keys in this order (the full text last): {\"docType\":\"customer_order\",\"customer\":\"\",\"taxId\":\"\",\"address\":\"\",\"city\":\"\",\"phone\":\"\",\"email\":\"\",\"contact\":\"\",\"orderNo\":\"\",\"reference\":\"\",\"customerPo\":\"\",\"openedOn\":\"YYYY-MM-DD\",\"dueDate\":\"YYYY-MM-DD\",\"currency\":\"\",\"foreign\":false,\"shipTo\":{\"name\":\"\",\"address\":\"\",\"city\":\"\",\"contact\":\"\",\"phone\":\"\"},\"notes\":\"\",\"subtotal\":\"\",\"vat\":\"\",\"total\":\"\",\"lines\":[{\"itemCode\":\"\",\"productName\":\"\",\"description\":\"\",\"details\":\"\",\"qty\":\"\",\"unitPrice\":\"\",\"lineTotal\":\"\",\"due\":\"YYYY-MM-DD\",\"unit\":\"units\",\"priceUnit\":\"1\",\"barcode\":\"\",\"customerItemCode\":\"\"}],\"text\":\"\"}";

/**
 * ההנחיה של מפעל אחר (מפעל ניסיון — api/trial.ts): "אנחנו" הוא המפעל שקורא, ולא אות הזהב — אחרת הזמנה שנשלחה אליו
 * נראית למודל כמו "לא הזמנה אלינו". בלי us — ההנחיה של אות הזהב כמו שהיא, תו בתו.
 */
export function orderPrompt(us?: { name: string }): string {
  const name = us?.name.trim().replace(/["\\]/g, "") ?? "";
  if (!name) return PROMPT;
  return PROMPT.replaceAll("Gold Letter (אות הזהב, 519000038)", name)
    .replaceAll("(Gold Letter, 519000038)", `(${name})`)
    .replaceAll("that is not 519000038", `that is not ${name}'s`)
    .replaceAll("names אות הזהב or Gold Letter", `names ${name}`)
    .replaceAll("אות הזהב", name)
    .replaceAll("Gold Letter", name);
}

async function ask(content: Array<Record<string, unknown>>): Promise<PulledOrder> {
  const key = apiKey();
  if (!key) throw new Error("קריאה בעזרת AI לא מחוברת באתר: חסר המפתח XAI_API_KEY בהגדרות Vercel. בינתיים ממלאים את הטופס ידנית");
  const response = await aiFetch(
    {
      model: "grok-4.5",
      temperature: 0,
      // שלוש עבודות עם פרטים מלאים לא נכנסות ב־900
      max_tokens: 4000,
      messages: [{ role: "user", content: [{ type: "text", text: PROMPT }, ...content] }],
    },
    { signal: AbortSignal.timeout(90000) },
  );
  if (!response.ok) throw new Error("קריאת הקובץ נכשלה. נסה שוב.");
  const body = (await response.json()) as { choices?: { message?: { content?: string } }[] };
  const pulled = applyScan(body.choices?.[0]?.message?.content ?? "");
  if (!pulled || (!pulled.customer && !pulled.orderNo && pulled.lines.length === 0)) {
    throw new Error("לא הצלחתי לזהות לקוח או שורות בקובץ");
  }
  return pulled;
}

/** מודל קריאת הצילום: XAI_SCAN_MODEL אם הוגדר; ברירת מחדל מהיר בלי "חשיבה", ואחריו grok-4.5 כגיבוי */
const SCAN_MODELS = [...new Set([process.env.XAI_SCAN_MODEL?.trim(), "grok-4-1-fast-non-reasoning", "grok-4.5"].filter((m): m is string => Boolean(m)))];

export type StreamOptions = {
  /** נקרא בכל פעם שזוהה פרט חדש (שדה שלם או שורה) */
  onPartial: (pulled: PulledOrder) => void | Promise<void>;
  /** עצירה מבחוץ: מחזירים את מה שכבר זוהה, לא זורקים */
  signal?: AbortSignal;
  /** כמה לחכות לאות הראשון (המודל חושב לפני שהוא עונה) */
  firstMs?: number;
  /** כמה לחכות בלי שום התקדמות אחרי שהתחיל */
  idleMs?: number;
  fetcher?: typeof fetch;
  /** מודל קבוע (נלמד לפורמט הזה, order_formats); בלי — SCAN_MODELS */
  model?: string;
  /** המפעל שקורא, כשאינו אות הזהב (מפעל ניסיון) — orderPrompt */
  us?: { name: string };
};

const SAME = (a: PulledOrder | null, b: PulledOrder) => a !== null && JSON.stringify(a) === JSON.stringify(b);

/**
 * קריאה בזרימה: כל פרט שזוהה נשלח מיד (onPartial). אין מגבלת זמן כוללת —
 * נחתך רק כשאין שום התקדמות (firstMs לפני האות הראשון, idleMs אחריו). עצירה מבחוץ מחזירה את החלקי.
 */
export async function streamOrder(content: Array<Record<string, unknown>>, opts: StreamOptions): Promise<{ pulled: PulledOrder | null; stopped: boolean; idle: boolean }> {
  const key = apiKey();
  if (!key) throw new Error("קריאה בעזרת AI לא מחוברת באתר: חסר המפתח XAI_API_KEY בהגדרות Vercel. בינתיים ממלאים את הטופס ידנית");
  const upstream = new AbortController();
  let idle = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      idle = true;
      upstream.abort();
    }, ms);
  };
  const onStop = () => upstream.abort();
  opts.signal?.addEventListener("abort", onStop);
  arm(opts.firstMs ?? 150_000);
  let text = "";
  let last: PulledOrder | null = null;
  let started = false;
  try {
    // מודל מהיר בלי שלב "חשיבה" (עונה תוך שניות); אם אינו זמין — המודל הקודם
    let response: Response | null = null;
    for (const model of opts.model ? [opts.model] : SCAN_MODELS) {
      response = await aiFetch(
        {
          model,
          temperature: 0,
          max_tokens: 4000,
          stream: true,
          messages: [{ role: "user", content: [{ type: "text", text: orderPrompt(opts.us) }, ...content] }],
        },
        { signal: upstream.signal, fetcher: opts.fetcher },
      );
      if (response.ok && response.body) break;
    }
    if (!response || !response.ok || !response.body) throw new Error("קריאת הקובץ נכשלה. נסה שוב.");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const data = line.replace(/^data:\s*/, "").trim();
        if (!data || data === "[DONE]" || !line.startsWith("data:")) continue;
        // כל אות מהמודל (גם "חשיבה") היא התקדמות
        if (!started) started = true;
        arm(opts.idleMs ?? 45_000);
        let delta = "";
        try {
          delta = (JSON.parse(data) as { choices?: { delta?: { content?: string } }[] }).choices?.[0]?.delta?.content ?? "";
        } catch {
          continue;
        }
        if (!delta) continue;
        text += delta;
        const partial = partialJson(text);
        if (!partial) continue;
        const pulled = applyScan(JSON.stringify(partial));
        if (pulled && !SAME(last, pulled)) {
          last = pulled;
          await opts.onPartial(pulled);
        }
      }
    }
  } catch (error) {
    if (!upstream.signal.aborted) throw error instanceof Error ? error : new Error("קריאת הקובץ נכשלה. נסה שוב.");
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onStop);
  }
  const stopped = Boolean(opts.signal?.aborted);
  const final = !stopped && !idle ? applyScan(text) : null;
  return { pulled: final ?? last, stopped, idle };
}

/** המודל שקורא כשאין מודל שנלמד לפורמט (הראשון ב־SCAN_MODELS) */
export function defaultScanModel(): string {
  return SCAN_MODELS[0]!;
}

/**
 * קריאה מלאה במודל אחד, בלי זרימה ובלי גיבוי — להשוואה בין מודלים על פורמט חדש. null — לא החזיר תוצאה שאפשר לקרוא.
 */
export async function readWithModel(content: Array<Record<string, unknown>>, model: string, opts: { signal?: AbortSignal; fetcher?: typeof fetch } = {}): Promise<PulledOrder | null> {
  const response = await aiFetch(
    // מודלים שחושבים לפני התשובה (Gemini, GPT) סופרים את המחשבה במגבלה — מקום גם לה
    { model, temperature: 0, max_tokens: 12000, messages: [{ role: "user", content: [{ type: "text", text: PROMPT }, ...content] }] },
    { signal: opts.signal, fetcher: opts.fetcher, fallbacks: [] },
  );
  // בהשוואה רואים למה: הסטטוס, תחילת התשובה, וסירוב ה־Gateway אם היה
  if (!response.ok) {
    const why = (await response.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 120);
    const gw = gatewayState().refusal;
    throw new Error(`${response.status} ${why}${gw ? ` · Gateway: ${gw}` : ""}`.trim());
  }
  const body = (await response.json()) as { choices?: { message?: { content?: unknown }; finish_reason?: string }[]; usage?: unknown };
  const choice = body.choices?.[0];
  // יש מודלים שמחזירים את התוכן כמערך חלקים ({type:"text", text})
  const raw = choice?.message?.content;
  const answer = typeof raw === "string" ? raw : Array.isArray(raw) ? raw.map((p) => (typeof p === "string" ? p : String((p as { text?: unknown })?.text ?? ""))).join("") : "";
  const pulled = applyScan(answer);
  // בהשוואה רואים מה חזר: סיבת הסיום ותחילת התשובה
  if (!pulled) throw new Error(`התשובה לא נקראה (${choice?.finish_reason ?? "?"}): ${answer.replace(/\s+/g, " ").slice(0, 90) || "ריקה"}`);
  // השימוש בטוקנים (אם המודל דיווח) נשמר ליד התוצאה, לחישוב עלות (ai/model-prices.server.ts); לא משנה את מה שחוזר
  rememberUsage(pulled, parseUsage(body.usage));
  return pulled;
}

/** התוכן לבקשה: תמונה (או התמונות שבתוך PDF סרוק) או טקסט */
export async function orderContent(bytes: Buffer, mime: string, name: string, text = ""): Promise<Array<Record<string, unknown>>> {
  if (text) return [{ type: "text", text: text.slice(0, 12000) }];
  const isImage = /jpeg|jpg|png|webp/.test(mime) || /\.(jpe?g|png|webp)$/i.test(name);
  // PDF: תמונות העמודים בכל קידוד (גם של סורקים) דרך pdf.js; אחרת JPEG שמוטמע בקובץ
  const scanned = !isImage ? await pdfScanImages(new Uint8Array(bytes)).catch(() => [] as Buffer[]) : [];
  // הסוג לפי הבתים עצמם; תמונה שלא מזוהה / JPEG חתוך — לא נשלחת (ה־AI עונה 400 invalid_image ונתקע)
  const images = (scanned.length ? scanned : isImage ? [bytes] : jpegs(bytes))
    .map((image) => ({ bytes: image, mime: imageMime(image) }))
    .filter((image): image is { bytes: Buffer; mime: string } => Boolean(image.mime));
  if (!images.length) throw new Error("הקובץ סרוק ולא נמצאה בו תמונה לקריאה");
  return images.map((image) => ({ type: "image_url", image_url: { url: `data:${image.mime};base64,${image.bytes.toString("base64")}`, detail: "high" } }));
}

export async function readOrderText(text: string): Promise<PulledOrder> {
  return ask([{ type: "text", text: text.slice(0, 12000) }]);
}


/**
 * הוראות מגוף המייל לקורא ולמיון התחנות (xAI). מייל מועבר (FW) — ההזמנה של הלקוח בהמשך השרשור, אז לא חותכים בכותרות;
 * מורידים רק מה שאינו תוכן: שורות כותרת (מאת/אל/נושא/נשלח), קישורים, תמונות מוטמעות, ציטוט (>), ופרטי החתימה של אות הזהב.
 */
/** שורות במייל שאינן הוראה: ברכה, "מצ״ב" / "מאשר קבלת", פנייה בשם ("ישראל שלום,"), חתימה (תפקיד | טלפון) */
const MAIL_NOISE: RegExp[] = [
  /^(?:שלום|היי|הי|בברכה|ברכה|תודה|בתודה|תודה רבה|בוקר טוב|ערב טוב|צהריים טובים)[\s,.!]*$/,
  /^[֐-׿"'׳״ -]{2,20}\s+שלום[\s,.!]*$/,
  /^שלום\s+[֐-׿"'׳״ -]{2,20}[\s,.!]*$/,
  // רק אישור / צירוף של מספר הזמנה, בלי תוכן ("מצ״ב הזמנת רכש 660078"); "מאשר קבלת ... לצורך אספקת נייר" נשאר
  /^(?:מצ["״']?ב|רצ["״']?ב|מאשר(?:ת)?\s+(?:את\s+)?קבלת|קיבלנו\s+את)\s*(?:ה?הזמנ\S*)?\s*(?:רכש|טובין)?\s*[:#]?\s*\d*\s*[.,]?$/,
  /\|\s*0\d{1,2}-?\d{7}\s*$|^\S.*\|\s*(?:מנהל|מנהלת|רכש|רכז|רכזת)/,
  /^(?:מנהל|מנהלת)\s+[֐-׿ ]{2,30}$/,
];

export function mailInstructions(body: string): string {
  const text = body
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line && !/^>/.test(line))
    .filter((line) => !/^(מאת|אל|עותק|נושא|נשלח|From|To|Cc|Subject|Sent|Date)\s*:/i.test(line))
    .filter((line) => !/^_{3,}$|^-{2,}$|https?:\/\/|^\[cid:/i.test(line))
    .filter((line) => !OURS.test(line) && !/דגניה|13166|4237661|8846941|8822250/.test(line))
    .filter((line) => !MAIL_NOISE.some((re) => re.test(line)))
    .join("\n")
    .slice(0, 3000);
  return text.replace(/\s/g, "").length >= 15 ? text : "";
}

export async function readOrderImages(bytes: Buffer, mime: string, name: string, mailBody = ""): Promise<PulledOrder> {
  const isImage = /jpeg|jpg|png|webp/.test(mime) || /\.(jpe?g|png|webp)$/i.test(name);
  // PDF: תמונות העמודים בכל קידוד (גם הסורקים: CCITT/JBIG2) דרך pdf.js; אם לא — JPEG שמוטמע בקובץ
  const scanned = !isImage ? await pdfScanImages(new Uint8Array(bytes)).catch(() => [] as Buffer[]) : [];
  // הסוג לפי הבתים עצמם; תמונה שלא מזוהה / JPEG חתוך — לא נשלחת (400 invalid_image)
  const images = (scanned.length ? scanned : isImage ? [bytes] : jpegs(bytes))
    .map((image) => ({ bytes: image, mime: imageMime(image) }))
    .filter((image): image is { bytes: Buffer; mime: string } => Boolean(image.mime));
  if (!images.length) throw new Error("הקובץ סרוק ולא נמצאה בו תמונה לקריאה");
  const extra = mailInstructions(mailBody);
  // detail: high — רזולוציה מלאה, כדי שהמודל יבחין בין Z ל־2 ובין O ל־0 במק״טים
  return ask([
    ...(extra
      ? [{ type: "text", text: `The customer's email that came with this order (part of the order — add every work instruction from it to notes; ignore greetings and signature):\n${extra}` }]
      : []),
    ...images.map((image) => ({ type: "image_url", image_url: { url: `data:${image.mime};base64,${image.bytes.toString("base64")}`, detail: "high" } })),
  ]);
}

export function pageTextIsThin(text: string): boolean {
  return text.replace(/\s/g, "").length < 40;
}
