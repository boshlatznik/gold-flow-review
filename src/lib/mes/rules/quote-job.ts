/**
 * הצעת מחיר → הזמנה / פקע: מיפוי אחד לכל הדרכים (הפיכת הצעה להזמנה, העתקת תהליך מהצעה בפתיחה / בשחרור / באיחוד).
 * the owner 8.12.2026 (1003710): "הועתק מהצעה. בתהליך למרות שיש אריזה - התחנה האחרונה היא הדבקה. לא נכנסה מידת הגיליון. לא נכנס
 * פרוצס וכו. צריך לוודא שיכנס כל מה שאפשר נכון".
 *
 * quoteJobSpec — שדות המפרט של ההזמנה (ממלא רק שדה ריק: בהפיכה המפרט ריק, בהעתקה מה שכבר נרשם נשאר).
 * quoteJobTraits — מאפייני התחנות בפקע (orders.center_traits), בשמות השדות של traits.ts: מה שאין לו שדה מפרט
 * (גודל גיליון, פרוצס, סוג הדבקה, יח׳ בקרטון, קרטונים במשטח, פירוק) נכנס כאן.
 * quoteJobCenters — המסלול לפני הסינון של שלבי המפעל: נייר, קדם דפוס, התחנות לפי סדר הייצור, משלוח בסוף.
 *
 * טהור: בלי מסד. השרת (api/copy.ts quoteRoute) מסנן את המסלול לשלבים הפעילים במפעל.
 */
import { endAtShip, type OrderSpec } from "@/lib/mes/catalog";
import { fluteOf, glueOf, MOUNT_TYPES, mountType, paperName, quoteInstructions, workRoute, type PriceBook, type QuoteInput } from "@/lib/mes/quote";
import { quoteTerms } from "@/lib/mes/rules/payment-terms";

/** סוג ההדבקה בהצעה → הערך בשדה "סוג הדבקה" בתחנת ההדבקה (traits.ts glue.type); בלי מקביל — השם בהצעה */
const GLUE_TRAIT: Record<string, string> = { straight: "ישרה", auto: "תחתית", crash: "הקמה", c4: "4 פינות" };

/** סוג ההדבקה של ההצעה: הבחירה בתחנה, אחרת glueType (כמו בתמחור) */
export function quoteGlue(input: Pick<QuoteInput, "picks" | "glueType">) {
  return glueOf(input.picks.glue || input.glueType);
}

/** גודל גיליון בפורמט של שדה "גודל גיליון" בתחנת הנייר: רוחב/אורך בס״מ ("72/102") */
export function quoteSheetSize(input: Pick<QuoteInput, "sheetW" | "sheetL">): string {
  const w = Number(input.sheetW) || 0;
  const l = Number(input.sheetL) || 0;
  return w > 0 && l > 0 ? `${w}/${l}` : "";
}

/** ההצמדה כפי שנכתבת במפרט: סוג ההצמדה וסוג הגל ("הצמדה לח״צ · גל E") */
export function quoteMountText(input: QuoteInput): string {
  if (!input.steps.mount) return "";
  const name = MOUNT_TYPES.find((row) => row.id === mountType(input))?.name ?? "כן";
  const flute = fluteOf(input);
  return [name, flute ? `גל ${flute}` : ""].filter(Boolean).join(" · ");
}

/** השלבים החופשיים ("+ שלב") שיש להם שם — אין להם תחנה בייצור, הם נכתבים בהוראה */
export function quoteCustomStepNames(input: Pick<QuoteInput, "customSteps">): string[] {
  return (input.customSteps ?? []).map((step) => String(step.name ?? "").trim()).filter(Boolean);
}

/**
 * מפרט ההזמנה מההצעה. ממלא רק שדה ריק (בהפיכה — הכל; בהעתקה לפקע קיימת — מה שכבר נרשם נשאר).
 * unitPrice — מחיר ליחידה של הכמות שהוזמנה (0 = לא ממלאים); cardTerms — תנאי התשלום בכרטיס הלקוח
 */
export function quoteJobSpec(spec: OrderSpec, input: QuoteInput, book: PriceBook | null | undefined, o: { cardTerms: string; unitPrice: number }): OrderSpec {
  const next = { ...spec };
  const fill = (key: keyof OrderSpec, value: string) => {
    if (value && !String(next[key] ?? "").trim()) next[key] = value;
  };
  fill("material", paperName(input.paperId, book));
  fill("gsm", input.gsm ? String(input.gsm) : "");
  fill("sheetW", input.sheetW ? String(input.sheetW) : "");
  fill("sheetL", input.sheetL ? String(input.sheetL) : "");
  if (input.steps.print) fill("colorsFace", input.colors ? String(input.colors) : "");
  fill("paymentTerms", quoteTerms(input.paymentTerms, o.cardTerms));
  // ההצעה יודעת כמה פנטונים, לא אילו: מה שכבר נרשם בהזמנה (מספרי PMS) נשאר
  if (input.steps.print) fill("pantones", input.pantones ? `${input.pantones} פנטון` : "");
  if (input.steps.varnish) fill("varnish", "לכה מים");
  // הבחירה בתחנה (מהמחירון) היא ההוראה: למינציה "סופט טאץ׳", פויל "לוגו עד 5×5", סוג חלון
  const instructions = quoteInstructions(input, book);
  fill("lamination", instructions.spec.lamination ?? "");
  fill("foil", instructions.spec.foil ?? "");
  if (input.steps.die) fill("die", "כן");
  fill("dieTool", input.steps.die ? input.dot.trim() : "");
  fill("window", instructions.spec.window ?? "");
  fill("windowType", instructions.spec.windowType ?? "");
  if (input.steps.glue) fill("glue", quoteGlue(input).name);
  if (input.steps.cut) fill("cut", "כן");
  fill("mount", quoteMountText(input));
  // האריזה בהצעה מתומחרת בקרטונים (בסיס carton) — "קרטון" הוא ערך של "סוג אריזה" בתחנה
  if (input.steps.pack) fill("packType", "קרטון");
  fill("shipToCity", input.shipCity.trim());
  if (o.unitPrice > 0) fill("unitPrice", String(o.unitPrice));
  const custom = quoteCustomStepNames(input);
  if (custom.length && !next.finishNote.includes(custom[0]!)) next.finishNote = [next.finishNote, `שלבים נוספים מההצעה: ${custom.join(", ")}`].filter(Boolean).join(" · ");
  return next;
}

/**
 * מאפייני התחנות בפקע מההצעה (orders.center_traits[תחנה][שדה]), בשדות של traits.ts. שדה שיש לו שדה מפרט (צבעים, לכה,
 * למינציה…) נקרא מהמפרט ולכן לא חוזר כאן, חוץ מהבחירות של quoteInstructions (סוג למינציה, UV, פויל)
 */
export function quoteJobTraits(input: QuoteInput, book: PriceBook | null | undefined): Record<string, Record<string, string>> {
  const traits: Record<string, Record<string, string>> = {};
  const put = (center: string, key: string, value: string) => {
    if (!value) return;
    traits[center] = { ...(traits[center] ?? {}), [key]: value };
  };
  for (const [center, values] of Object.entries(quoteInstructions(input, book).traits)) for (const [key, value] of Object.entries(values)) put(center, key, value);
  put("paper", "sheetSize", quoteSheetSize(input));
  if (input.steps.print) {
    put("print", "process", input.process ? "כן" : "לא");
    // דו־צדדי בלי הצמדה: שני הצדדים של אותו גיליון
    if (input.twoSided && !input.steps.mount) put("print", "double", "דו\"צ");
  }
  if (input.steps.die) put("die", "strip", input.steps.strip ? "כן" : "לא");
  if (input.steps.glue) {
    put("glue", "glue", "כן");
    put("glue", "type", GLUE_TRAIT[quoteGlue(input).id] ?? quoteGlue(input).name);
  }
  if (input.steps.mount && mountType(input) === "b2b") put("mount", "backToBack", "גב אל גב");
  if (input.steps.pack) {
    // רק מה שנרשם בהצעה (מאריזת המאסטר של ה־DOT או ידני) — הערכה לפי נפח לא נכנסת להוראה לאורז
    if (input.perCarton > 0) put("pack", "perCarton", String(Math.round(input.perCarton)));
    if (input.cartonsPerPallet > 0) put("pack", "cartonsPerPallet", String(Math.round(input.cartonsPerPallet)));
  }
  return traits;
}

/**
 * המסלול מההצעה, לפני הסינון לשלבים הפעילים במפעל: נייר, קדם דפוס כשיש הדפסה, התחנות של ההצעה, ממתין למשלוח בסוף.
 * calcRoute — QuoteCalc.route (התחנות שנבחרו, לפי הקישור במחירון)
 */
export function quoteJobCenters(calcRoute: string[]): string[] {
  return endAtShip(workRoute(calcRoute));
}
