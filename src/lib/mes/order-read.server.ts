/**
 * צד השרת של קליטת הזמנה מקובץ (לא נטען בדפדפן): קריאה מהירה מהקובץ, השלמה אחרי הזיהוי, ועבודת הקריאה בזרימה.
 *
 * • quickPull: PDF עם שכבת טקסט נקרא מהקובץ (לפי מיקום, אחרת הפענוח הרגיל).
 * • finishPulled: רשם החברות, לקוח קיים לפי ח.פ., תיקון מק״ט לפי הקטלוג, והאם ההזמנה כבר קלוטה.
 * • readOrderEvents: הקריאה עצמה — כל פרט שזוהה נשלח מיד בזרם התשובה.
 * • customerByTaxId: לקוח לפי ח.פ.
 *
 * לא עושה: לא פותח הזמנה (createPurchaseOrder ב־api/orders.ts).
 */
import { withDeliveryMethod } from "@/lib/mes/rules/delivery-method";
import { codeByCard, isLinesNote, linesCheck, type CatalogCard } from "@/lib/mes/rules/po-complete";
import { getSql } from "@/lib/db";
import { sha256, textKey } from "@/lib/mes/mail/fingerprint";
import { descriptionsFromText, DOC_TYPE_WARNING, docTypeReason, docTypeWarningNote, notCustomerOrder, type PulledOrder } from "@/lib/mes/po-read";
import { custaLines } from "@/lib/mes/rules/po-custa";
import { custaCustomerPos, custaCustomerPosFromText, settleRefs, withLineRefs } from "@/lib/mes/rules/po-refs";
import { withTotalsCheck } from "@/lib/mes/rules/po-totals";
import { completeParty, isOurCompany } from "@/lib/mes/company-lookup";
import { hebrewAddresses } from "@/lib/mes/maps-he";
import { fixCodes, type CodeFix } from "@/lib/mes/code-fix";
import { withDieLines } from "@/lib/mes/rules/die-line";
import { existingCustomerFor } from "@/lib/mes/rules/name-match";
import { taxIdFromDocument } from "@/lib/mes/mail/customer-resolve.server";
import { normalizeCustr } from "@/lib/mes/rules/custr";
import { normalizeByTemplate, readByTemplate, templates, withFormatKey, withReadBy } from "@/lib/mes/po-templates/index";
import { custaRefsByPlace } from "@/lib/mes/po-templates/custa";
import type { ReadBy } from "@/lib/mes/po-templates/types";
import { documentTaxIds } from "@/lib/mes/rules/tax-id";
import { withDocumentDates } from "@/lib/mes/rules/intake-dates";
import { deliveryDateInText } from "@/lib/mes/rules/doc-due";
import { specLinesFromText } from "@/lib/mes/rules/po-spec";
import { defaultScanModel, orderContent, pageTextIsThin, streamOrder, type StreamOptions } from "@/lib/mes/scan-read";
import { aiRoute, modelId } from "@/lib/mes/ai/client";
import { formatKeyFromResult, formatKeyOf, scoreRead } from "@/lib/mes/ai/order-score";
import { isPdfFile, pdfBody, quickPull } from "@/lib/mes/ai/order-quick.server";
import { compareModelList, learnedModel, pickAndRemember, readInModels, rememberLiveRead, strongModel } from "@/lib/mes/ai/compare.server";

export { quickPull };

/** לקוח לפי ח.פ. (ספרות בלבד, בלי מקפים) */
export async function customerByTaxId(plantId: string, taxId: string): Promise<{ id: string; name: string } | null> {
  const digits = taxId.replace(/\D/g, "");
  if (digits.length < 8) return null;
  const sql = await getSql();
  const rows = await sql<{ id: string; name: string }>`
    select id, name from customers
    where plant_id = ${plantId} and regexp_replace(tax_id, '[^0-9]', '', 'g') = ${digits}
    order by created_at limit 1
  `;
  return rows[0] ?? null;
}

/**
 * קריאת קובץ הזמנה בלי זרם (ההזמנות מהמייל, וכל מי שצריך תוצאה אחת): בדיוק הפונקציה של גרירת קובץ למסך פתיחת ההזמנה
 * (readOrderEvents) — אותה קריאה מהירה, אותו AI ואותה השלמה. אין מפענח נפרד: מה שהמסך מקבל, זה מה שמתקבל כאן.
 * נכשל — זורקים (לא ממלאים מ"קריאה מהירה" שבורה, למשל שם לקוח שנלקח מטקסט התנאים).
 */
/** הקריאה שלמה: לא חסרות שורות מול המסמך, וסכום השורות כמו הסכום שבמסמך (מה שלא נבדק אינו פער) */
export function complete(pulled: Pick<PulledOrder, "linesCheck" | "totalsCheck">): boolean {
  return pulled.linesCheck?.ok !== false && pulled.totalsCheck?.ok !== false;
}

export async function readOrderFileCore(
  plantId: string,
  bytes: Buffer,
  mime: string,
  name: string,
  deps: Pick<StreamOptions, "fetcher" | "firstMs" | "idleMs"> & { expectOrder?: boolean; reuse?: boolean } = {},
): Promise<{ pulled: PulledOrder; existing: string; fixes: CodeFix[] }> {
  let done: { pulled: PulledOrder; existing: string; fixes: CodeFix[] } | null = null;
  let partial: PulledOrder | null = null;
  let failure = "";
  await readOrderEvents(
    plantId,
    { bytes, mime, name },
    (event) => {
      if (event.type === "done") done = { pulled: event.pulled, existing: event.existing, fixes: event.fixes };
      else if (event.type === "idle") partial = event.pulled;
      else if (event.type === "error") failure = event.message;
    },
    new AbortController().signal,
    deps,
  );
  if (done) return done;
  // הזיהוי נעצר באמצע: מה שכבר זוהה (כמו שנשאר במסך)
  if (partial) return finishPulled(plantId, partial);
  throw new Error(failure || "לא הצלחתי לקרוא את הקובץ");
}

/** אחרי הזיהוי: רשם החברות, לקוח קיים לפי ח.פ., תיקון מק״ט לפי הקטלוג, והאם ההזמנה כבר קלוטה */
export async function finishPulled(plantId: string, input: PulledOrder, source: ReadBy["source"] = "ai"): Promise<{ pulled: PulledOrder; existing: string; fixes: CodeFix[] }> {
  // סכום השורות מול הסכום שבמסמך — פעם אחת, כשהשורות סופיות; פער מעל 0.5% נכנס להערות ולתג במסך האישורים
  let pulled = withDeliveryMethod(withTotalsCheck(input));
  // חסרות שורות מול המסמך (rules/po-complete.ts): ההערה נכנסת פעם אחת, לפני שהכללים של הלקוח מאחדים / מסכמים שורות
  if (pulled.linesCheck) {
    const kept = (pulled.layoutNotes ?? []).filter((n) => !isLinesNote(n));
    const notes = pulled.linesCheck.ok ? kept : [...kept, pulled.linesCheck.note];
    if (pulled.layoutNotes || notes.length) pulled = { ...pulled, layoutNotes: notes };
  }
  // אנחנו לא הלקוח: "אות הזהב" או הח.פ. שלנו (מופיעים במסמך כספק / לכבוד) — נמחקים, ממלאים ידנית
  if (isOurCompany(pulled.customer)) pulled = { ...pulled, customer: "" };
  // custr: מק״ט = PCX#, פרטים = המק״ט של custr, תיאור לפי הנוהל (rules/custr.ts) — גם כשקרא AI
  pulled = normalizeCustr(pulled);
  // הכללים של הלקוח לפי התבנית שלו (po-templates): גם על הזמנה שקרא ה־AI או הקורא הכללי
  pulled = normalizeByTemplate(pulled);
  // תאריך אספקה שכבר עבר במסמך — הערה לבדיקה; תאריך ראש ששווה לתאריך ההזמנה אינו תאריך אספקה (rules/intake-dates.ts)
  pulled = withDocumentDates(pulled);
  // CUSTOMER PO / אסמכתה: מספר ההזמנה עצמו לא נשאר בהם, וראש ריק מתמלא מהשורות (rules/po-refs.ts)
  pulled = settleRefs(pulled);
  if (isOurCompany("", pulled.taxId)) pulled = { ...pulled, taxId: "" };
  // הזמנה מחו״ל: בלי רשם החברות (ח.פ.), בלי שם בעברית ובלי תרגום כתובות
  if (!pulled.foreign) pulled = await hebrewAddresses(await completeParty(pulled));
  // לקוח שכבר קיים אצלנו עם אותו ח.פ.: הוא הלקוח, בשם שלו — לא פותחים לקוח חדש בגלל מותג או לוגו
  if (pulled.taxId) {
    const known = await customerByTaxId(plantId, pulled.taxId);
    if (known) {
      pulled = {
        ...pulled,
        customer: known.name,
        registryNote: [`לקוח קיים לפי ח.פ. ${pulled.taxId}: ${known.name}`, pulled.registryNote].filter(Boolean).join(" · "),
      };
    }
  }
  // בלי ח.פ. מוכר: הלקוח הקיים לפי השם — גם כשנכתב אחרת ("תעשיות תמרוקים - שיק 1989 בע״מ" = "תעשיות תמרוקים שיק בע״מ"),
  // וגם שם באנגלית מול לקוח בעברית (Custt = לקוח כ). רק כשיש בדיוק אחד
  if (pulled.customer && !(pulled.taxId && (await customerByTaxId(plantId, pulled.taxId)))) {
    const list = await (await getSql())<{ name: string; tax_id: string }>`select name, tax_id from customers where plant_id = ${plantId}`;
    const known = list.some((c) => c.name.trim() === pulled.customer.trim()) ? null : existingCustomerFor(pulled.customer, list);
    if (known) {
      pulled = {
        ...pulled,
        customer: known.name,
        taxId: pulled.taxId || known.tax_id,
        registryNote: [`לקוח קיים לפי השם: ${pulled.customer} = ${known.name}`, pulled.registryNote].filter(Boolean).join(" · "),
      };
    }
  }
  const sql = await getSql();
  // המק״ט של השורה הוא הקוד שיש לו כרטיס בקטלוג: ברקוד בפריטי המותג של לקוח ה, המק״ט של הלקוח אצל אחרים (rules/po-complete.ts)
  const wanted = [...new Set(pulled.lines.flatMap((l) => [l.itemCode, l.barcode]).map((v) => String(v ?? "").trim().toUpperCase()).filter((v) => v && v !== "—"))];
  if (wanted.length) {
    const cards = await sql<CatalogCard>`
      select item_code as "itemCode", barcode, customer_code as "customerCode" from items
      where plant_id = ${plantId} and (upper(item_code) in (select jsonb_array_elements_text(${JSON.stringify(wanted)}::jsonb))
        or upper(barcode) in (select jsonb_array_elements_text(${JSON.stringify(wanted)}::jsonb))
        or upper(customer_code) in (select jsonb_array_elements_text(${JSON.stringify(wanted)}::jsonb)))
      limit 500
    `;
    if (cards.length) pulled = { ...pulled, lines: pulled.lines.map((l) => codeByCard(l, cards)) };
  }
  // מק״ט שנקרא עם תו דומה (2 במקום Z וכו׳) ותואם בדיוק למק״ט אחד שכבר קיים אצלנו — מתוקן אליו
  const catalog = await sql<{ code: string }>`
    select i.item_code as code from items i where i.plant_id = ${plantId}
    union
    select distinct o.item_code as code from orders o where o.plant_id = ${plantId} and o.item_code <> ''
  `;
  const fixed = fixCodes(pulled.lines, catalog.map((row) => row.code));
  pulled = { ...pulled, lines: fixed.lines };
  // שורת מבלט בהזמנת לקוח (בעלים 23.11): חומר עזר על SH03, מספר המבלט והמק״ט המקורי ב"פרטים" (rules/die-line.ts) — גם כשהמק״ט הוא של המוצר.
  // אחרי תיקון המק״טים, כדי שלא יתוקן אחריו
  pulled = withDieLines(pulled);
  // הערת ההזמנה (מחוץ לטבלה): xAI ממיין לתחנות — שעות אספקה לממתין למשלוח וכו׳. בלי AI — המיון המהיר.
  // הזמנה מחו״ל — כמו בשמירה, בלי מיון
  if (!pulled.foreign && pulled.notes.trim()) {
    const { sortOrderNotes } = await import("@/lib/mes/note-ai");
    const sorted = await sortOrderNotes(pulled.notes, { preferAi: true }).catch(() => []);
    const have = pulled.stationNotes ?? [];
    const fresh = sorted.filter((n) => !have.some((h) => h.centerId === n.centerId && h.text === n.text));
    if (fresh.length) pulled = { ...pulled, stationNotes: [...have, ...fresh] };
  }
  let existing = "";
  if (pulled.orderNo) {
    existing = await existingOrderText(sql, plantId, pulled.orderNo, pulled.customer);
  }
  // מי קרא ומה אמרו הבדיקות (יש שורות, כמויות, מספר, לקוח, סכום): מכאן הוודאות של ההצעה בתור, לא מהמודל
  pulled = withReadBy(pulled, pulled.readBy?.source === "template" ? "template" : source);
  return { pulled, existing, fixes: fixed.fixes };
}

/** the note on a file read that the index completed, so no model was called */
export const INDEX_DONE = "הושלם מההיסטוריה של הלקוח, בלי AI";

/**
 * A file read (template / text) that is not complete goes to the AI. When every line is there (the line count is right) and only the
 * sum is off because the document left prices empty, the index may close it: the customer's last saved prices for these very items.
 * Only when the plant's mode is on, only when the sum then matches the document, and every filled price is marked on the line.
 * null — the AI reads it as before.
 */
export async function completedByIndex(plantId: string, pulled: PulledOrder, body: string): Promise<PulledOrder | null> {
  try {
    if (pulled.linesCheck?.ok === false || pulled.totalsCheck?.ok !== false) return null;
    const { withItemIndex } = await import("@/lib/mes/mail/item-memory.server");
    const { order, mode } = await withItemIndex(plantId, pulled);
    if (mode !== "on" || !order.lines.some((l) => l.history?.fields.includes("unitPrice"))) return null;
    const checked = withTotalsCheck(order, body);
    if (!complete(checked)) return null;
    return { ...checked, layoutNotes: [...(checked.layoutNotes ?? []), INDEX_DONE], indexStats: { lines: 0, fromIndex: 0, fromReader: 0, ai: false, aiSkipped: true } };
  } catch (error) {
    console.error(`index completion failed: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/** שם התבנית למנהל */
function templateName(id: string): string {
  return templates().find((t) => t.id === id)?.name ?? id;
}


/** הזמנה שכבר נקלטה, במילים. המספר הפנימי של חומר עזר הוא לא פקע.
 *  רק אצל אותו לקוח (בעלים 12.11); בלי לקוח ידוע — בכל הלקוחות */
export async function existingOrderText(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, orderNo: string, customer = ""): Promise<string> {
  const who = customer.trim();
  // A cancelled line (order book "ביטול הזמנה", /open "ביטול פקע") keeps its row but is not a received order any more, and neither is a
  // line whose every job was cancelled (mail/order-update.server.ts, 22.11) — same rule as the mail duplicate checks. A line with no job
  // at all is a received order waiting on /open and still counts.
  const found = await sql<{ job_no: string; aux: boolean }>`
    select o.job_no, o.aux from orders o where o.plant_id = ${plantId} and o.order_no = ${orderNo}
      and (${who} = '' or btrim(o.customer) = ${who})
      and o.cancelled_at is null
      and not (exists (select 1 from work_orders w where w.order_id = o.id) and not exists (select 1 from work_orders w where w.order_id = o.id and w.status <> 'cancelled'))
    order by o.job_no
  `;
  if (!found.length) return "";
  const jobs = found.filter((row) => !row.aux).map((row) => row.job_no);
  return `הזמנה ${orderNo} כבר קלוטה.${jobs.length ? ` פקעות: ${jobs.join(", ")}` : ""}`;
}

/** לקוח א: העמודה "הז. של לקוח" לפי מיקום הטקסט בעמוד. null = לא נקרא (ממשיכים מהטקסט) */
async function custaPosByPlace(bytes: Buffer): Promise<string[] | null> {
  try {
    const { pdfTextItems } = await import("@/lib/mes/pdf-layout");
    return custaCustomerPos(await pdfTextItems(new Uint8Array(bytes)));
  } catch {
    return null;
  }
}

/** מה כבר זוהה, במילים */
export function stageOf(p: PulledOrder): string {
  const found = [p.customer && "לקוח", p.taxId && "ח.פ.", p.orderNo && "מספר רכישה", p.openedOn && "תאריך"].filter(Boolean);
  const jobs = p.lines.length;
  return [found.length ? `זוהו: ${found.join(", ")}` : "", jobs ? `${jobs} ${jobs === 1 ? "עבודה" : "עבודות"}` : ""].filter(Boolean).join(" · ") || "קורא את הקובץ";
}

export type ReadEvent =
  | { type: "partial"; stage: string; pulled: PulledOrder }
  | { type: "wait"; stage: string }
  | { type: "done"; stage: string; pulled: PulledOrder; existing: string; fixes: CodeFix[]; /** מזהה הקריאה שנשמרה (api/order-read.ts), ליומן המקור של כל שדה */ readId?: string }
  | { type: "idle" | "error"; message: string; pulled: PulledOrder | null };

/**
 * קריאת קובץ שמדווחת כל פרט מיד (emit). PDF עם שכבת טקסט — מהקובץ, בלי AI. צילום — זיהוי תמונה בזרימה.
 * signal: המשתמש עצר (או התנתק) — עוצרים, ומה שכבר נשלח נשאר אצלו.
 */
export async function readOrderEvents(
  plantId: string,
  file: { bytes: Buffer; mime: string; name: string },
  send: (event: ReadEvent) => void,
  signal: AbortSignal,
  deps: Pick<StreamOptions, "fetcher" | "firstMs" | "idleMs" | "us"> & {
    compare?: boolean;
    /** השער כבר אמר שזו הזמנה של לקוח (קובץ ממייל) */ expectOrder?: boolean;
    /** the same bytes were read before in this plant: that read comes back with no model call (mail/read-cache.server.ts). Never on "read again" */
    reuse?: boolean;
    /** the customer's item memory and index on the finished read (default on; the plant's mode decides). false — the read as the reader gave it */
    index?: boolean;
  } = {},
): Promise<void> {
  // Every finished read goes through the customer's item memory and index (INTAKE-E steps 3 + 5): the same path for a file dropped on
  // the order screen and for a mail. The events keep their order; the read ends only when the last one was sent
  let chain: Promise<void> = Promise.resolve();
  const plainSend = send;
  if (deps.index !== false) {
    send = (event: ReadEvent) => {
      chain = chain.then(async () => plainSend(event.type === "done" ? { ...event, pulled: await withIndex(plantId, event.pulled) } : event)).catch((error: unknown) => {
        console.error(`read index failed: ${error instanceof Error ? error.message : String(error)}`);
        plainSend(event);
      });
    };
  }
  try {
    await readOrderEventsCore(plantId, file, send, signal, deps);
  } finally {
    await chain;
  }
}

/**
 * The read with the customer's item memory and index applied by the plant's mode (mail/item-memory.server.ts), and the measure on it:
 * how many lines came from the index and how many from the reader (`indexStats`), one line in the intake log when the mode is not off.
 * Never throws; off — the read only gets its numbers.
 */
async function withIndex(plantId: string, pulled: PulledOrder): Promise<PulledOrder> {
  const { withItemIndex } = await import("@/lib/mes/mail/item-memory.server");
  const { indexStats } = await import("@/lib/mes/rules/intake-item-memory");
  const { order, mode } = await withItemIndex(plantId, pulled);
  const stats = { ...indexStats(order), ...(pulled.indexStats?.aiSkipped ? { aiSkipped: true } : {}) };
  const out: PulledOrder = { ...order, indexStats: stats };
  if (mode !== "off" && stats.lines) {
    const { logMail } = await import("@/lib/mes/mail/ingest");
    const said = `אינדקס: ${stats.fromIndex} מתוך ${stats.lines} שורות מההיסטוריה · ${stats.fromReader} מהקורא${stats.ai ? " (AI)" : stats.aiSkipped ? " · בלי AI: האינדקס השלים" : " (בלי AI)"} · ${out.customer || "?"} · ${out.orderNo || "בלי מספר"}`;
    await logMail(plantId, "index", said).catch(() => undefined);
  }
  return out;
}

async function readOrderEventsCore(
  plantId: string,
  file: { bytes: Buffer; mime: string; name: string },
  send: (event: ReadEvent) => void,
  signal: AbortSignal,
  deps: Parameters<typeof readOrderEvents>[4] = {},
): Promise<void> {
  // the file's identity, kept on every read that ends (PulledOrder.fileSha256): the same file is read once (INTAKE-E)
  const fileSha256 = sha256(file.bytes);
  // the document's identity: the text layer of a PDF, the key the mail's early dedupe uses (mail/fingerprint.ts). Read once here
  let known: { body: string } | undefined;
  let fileTextSha = "";
  if (isPdfFile(file.mime, file.name)) {
    // a file whose text cannot be read: quickPull meets the same failure inside the read, and reports it there
    const body = await pdfBody(file.bytes).catch(() => null);
    if (body !== null) {
      known = { body };
      fileTextSha = textKey(body);
    }
  }
  if (deps.reuse) {
    const { earlierRead, reuseNote } = await import("@/lib/mes/mail/read-cache.server");
    const earlier = await earlierRead(plantId, fileSha256, fileTextSha).catch((error: unknown) => {
      console.error(`read cache failed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    });
    if (earlier) {
      const note = reuseNote(earlier);
      const pulled: PulledOrder = { ...earlier.read, fileSha256, ...(fileTextSha ? { fileTextSha } : {}), layoutNotes: [...(earlier.read.layoutNotes ?? []).filter((n) => !/^הקובץ הזה כבר (?:הגיע|נקרא)/.test(n)), note] };
      const sql = await getSql();
      const existing = pulled.orderNo ? await existingOrderText(sql, plantId, pulled.orderNo, pulled.customer).catch(() => "") : "";
      return send({ type: "done", stage: [stageOf(pulled), note].join(" · "), pulled, existing, fixes: [] });
    }
  }
  const sendRead = send;
  send = (event: ReadEvent) => sendRead(event.type === "done" ? { ...event, pulled: { ...event.pulled, fileSha256, ...(fileTextSha ? { fileTextSha } : {}) } } : event);
  // מפתח הפורמט של הקריאה, אותו מפתח של order_formats (ח.פ. / דומיין בטקסט הקובץ, אחרת מהתוצאה): נרשם על הקריאה שיוצאת (readBy.formatKey)
  // בשביל יומן המקור של כל שדה. רק מתעד: שום שדה של ההזמנה ושום החלטה בקריאה לא תלויים בו
  let format: { text: string; scanned: boolean } | null = null;
  let usedKey = "";
  const emit = (event: ReadEvent) => {
    if (event.type !== "done" || !format) return send(event);
    send({ ...event, pulled: withFormatKey(event.pulled, usedKey || formatKeyOf(format.text, format.scanned) || formatKeyFromResult(event.pulled, format.scanned)) });
  };
  let last: PulledOrder | null = null;
  let fallback: { done: Awaited<ReturnType<typeof finishPulled>>; stage: string } | null = null;
  try {
    const quick = await quickPull(file.bytes, file.mime, file.name, known);
    format = { text: quick.scanned ? "" : quick.body, scanned: quick.scanned };
    // לא הזמנה של לקוח (תעודת משלוח שלנו, הזמנת רכש שלנו לספק, אישור הזמנה של ספק) — לא שולחים ל־AI
    const notOrder = notCustomerOrder(quick.body);
    if (notOrder) return emit({ type: "error", message: notOrder, pulled: null });
    // תבנית של הלקוח קודם (po-templates): קריאה קבועה מהטקסט, שמתקבלת רק כשהיא עומדת בבדיקות. אחרת — הקריאה הרגילה, ואחריה ה־AI
    const byTemplate = quick.body ? readByTemplate({ text: quick.body, taxIds: documentTaxIds(quick.body).labeled, fileName: file.name }) : null;
    // לקוח א: "הז. של לקוח" של כל שורה לפי המיקום בעמוד (ערך שכולו ספרות דבוק בטקסט למק״ט של הלקוח)
    const templated = byTemplate?.readBy?.template === "custa" ? custaRefsByPlace(byTemplate, await custaPosByPlace(file.bytes)) : byTemplate;
    // קריאה בלי AI (תבנית / טקסט) מתקבלת רק כשהיא שלמה: כל השורות של המסמך, וסכום השורות כמו הסכום שבמסמך. חסר —
    // קוראים שוב עם AI (כמו קריאה חלשה), ונשארת הגרסה שעוברת את הבדיקה; אף אחת לא עוברת — הטובה מהשתיים, עם ההערה (19.11, לקוח ה)
    if (templated) {
      const rows = linesCheck(templated.lines.length, quick.body);
      const counted = templated.linesCheck || rows.expected === null ? templated : { ...templated, linesCheck: rows };
      const done = await finishPulled(plantId, await taxIdFromDocument(plantId, counted, quick.body), "template");
      const stage = [stageOf(done.pulled), `תבנית: ${templateName(templated.readBy?.template ?? "")}`].join(" · ");
      if (complete(done.pulled) || !aiRoute()) return emit({ type: "done", stage, pulled: done.pulled, existing: done.existing, fixes: done.fixes });
      // index first, AI last: the prices the document left empty, from what the office saved for these items, close the gap — no model
      const byIndex = deps.index === false ? null : await completedByIndex(plantId, done.pulled, quick.body);
      if (byIndex) return emit({ type: "done", stage: [stage, INDEX_DONE].join(" · "), pulled: byIndex, existing: done.existing, fixes: done.fixes });
      fallback = { done, stage };
    } else if (!quick.weak) {
      // הלקוח לפי הח.פ. שמודפס במסמך, גם כשהקורא לא מילא אותו (בעלים 18.11, D4)
      const done = await finishPulled(plantId, await taxIdFromDocument(plantId, quick.pulled, quick.body), quick.pulled.foreign ? "layout" : "text");
      if (complete(done.pulled) || quick.pulled.foreign || !aiRoute()) return emit({ type: "done", stage: stageOf(done.pulled), pulled: done.pulled, existing: done.existing, fixes: done.fixes });
      const byIndex = deps.index === false ? null : await completedByIndex(plantId, done.pulled, quick.body);
      if (byIndex) return emit({ type: "done", stage: [stageOf(byIndex), INDEX_DONE].join(" · "), pulled: byIndex, existing: done.existing, fixes: done.fixes });
      fallback = { done, stage: stageOf(done.pulled) };
    }
    /** ה־AI לא הביא קריאה טובה יותר: נשארת הקריאה מהקובץ, עם ההערה על מה שחסר */
    const keepFallback = () => {
      if (!fallback) return false;
      emit({ type: "done", stage: fallback.stage, pulled: fallback.done.pulled, existing: fallback.done.existing, fixes: fallback.done.fixes });
      return true;
    };
    if (fallback) emit({ type: "wait", stage: "הקריאה מהקובץ לא שלמה — קורא שוב" });
    let result: Awaited<ReturnType<typeof streamOrder>>;
    // איזה מודל: מה שנלמד ללקוח / לפורמט הזה (ח.פ. או דומיין בטקסט שבקובץ). פורמט חדש עם Gateway — גם מודלים נוספים במקביל
    const text = quick.scanned ? "" : quick.body;
    const preKey = formatKeyOf(text, quick.scanned);
    // הקורא לומד גם (שלב B): התיקונים האחרונים של המשרד בפורמט הזה מצטרפים להנחיה, בקריאה שכבר יוצאת. לא לפורמט שתבנית קוראת, ורק כשהמצב on
    const lesson = templated || !preKey ? "" : await (await import("@/lib/mes/mail/intake-rules.server")).learnedExamples(plantId, preKey);
    const base = await orderContent(file.bytes, file.mime, file.name, quick.scanned || pageTextIsThin(quick.body) ? "" : quick.body);
    const content = lesson ? [...base, { type: "text", text: lesson }] : base;
    const usable = (m: string) => (m && (aiRoute() === "gateway" || m.startsWith("spacexai/")) ? m : "");
    const learned = usable(await learnedModel(plantId, preKey));
    const mainModel = learned || defaultScanModel();
    const comparing = Boolean(preKey) && !learned && aiRoute() === "gateway" && deps.compare !== false;
    const side = comparing ? readInModels(content, compareModelList().filter((m) => modelId(m) !== modelId(mainModel)), text, signal) : null;
    const started = Date.now();
    // המודל קורא את התמונה לפני שהוא עונה: אות חיים כדי שהחיבור לא ייחתך והמסך יראה שמתקדמים.
    // מתחיל רק כאן, מיד לפני ה־try שמנקה אותו: תמונה פסולה שנזרקת לפני כן לא משאירה טיימר רץ לנצח
    const beat = setInterval(() => emit({ type: "wait", stage: "המודל קורא את הצילום" }), 4000);
    try {
      result = await streamOrder(content, {
        ...deps,
        model: learned || undefined,
        signal,
        onPartial: (pulled) => {
          last = pulled;
          emit({ type: "partial", stage: stageOf(pulled), pulled });
        },
      });
    } finally {
      clearInterval(beat);
    }
    if (result.stopped) return;
    if (!result.pulled) {
      if (keepFallback()) return;
      return emit({ type: "error", message: "לא הצלחתי לזהות לקוח או שורות בקובץ", pulled: null });
    }
    // ה־AI זיהה שזה לא הזמנה של לקוח (סריקה של הזמנה שלנו לספק, מסמך של ספק, שרטוט)
    // שורות שכבר נקראו לא נזרקות (22.11.2026, דורון 5067 ולקוח ל 1428200: השער אמר "הזמנה", הקורא אמר "לא הזמנה", והכל נמחק):
    // קוראים פעם אחת שוב במודל אחר (strongModel). הוא אומר שזו הזמנה — הקריאה שלו נשארת. אחרת נשארת הקריאה הטובה מהשתיים
    // (order-score), עם אזהרה (docTypeWarning) — אדם מחליט. רק כשלא נקראה אף שורה, ואין קריאה אחרת — כמו קודם, שגיאה
    const original: PulledOrder = result.pulled;
    const aiNotOrder = docTypeReason(original.docType);
    let firstRead = original;
    let kept: Pick<PulledOrder, "docTypeWarning" | "disagreement"> = {};
    if (aiNotOrder) {
      const hasLines = (p: PulledOrder | null | undefined) => Boolean(p?.lines?.some((l) => String(l.qty ?? "").trim() || String(l.itemCode ?? "").trim()));
      const strong = deps.expectOrder || hasLines(original) ? strongModel(mainModel) : "";
      let again: PulledOrder | null = null;
      if (strong) {
        emit({ type: "wait", stage: "הקורא אמר שזו לא הזמנה — קורא שוב במודל אחר" });
        again = (await readInModels(content, [strong], text, signal).catch(() => []))[0]?.pulled ?? null;
      }
      const againNot = again ? docTypeReason(again.docType) : "";
      const said = (kind: "first" | "reread", confirmed: boolean): PulledOrder["disagreement"] =>
        deps.expectOrder || again ? { reader: String(original.docType ?? ""), reread: strong ? modelId(strong) : "", rereadSaid: again ? String(again.docType || "customer_order") : "", kept: kind, confirmed } : undefined;
      if (again && !againNot && hasLines(again)) {
        firstRead = again;
        kept = { disagreement: said("reread", false) };
      } else if (hasLines(original) || hasLines(again)) {
        const useAgain = hasLines(again) && (!hasLines(original) || scoreRead(again, { text }).score > scoreRead(original, { text }).score);
        firstRead = useAgain ? again! : original;
        kept = { docTypeWarning: useAgain ? againNot : aiNotOrder, disagreement: said(useAgain ? "reread" : "first", Boolean(again && againNot)) };
      } else {
        if (keepFallback()) return;
        return emit({ type: "error", message: aiNotOrder, pulled: null });
      }
    }
    // תיאור שה־AI קיצר — מלא מהקובץ עצמו (שכבת הטקסט), לפי המק״ט
    // וכך גם שורת המפרט שמתחת לשורת הפריט (→ פרטים) ותאריך האספקה שבתווית ("ת. אספקה: 18/11/26"): מהקובץ עצמו, לא מהמודל
    let read = quick.body
      ? {
          ...firstRead,
          lines: specLinesFromText(descriptionsFromText(firstRead.lines, quick.body), quick.body),
          dueDate: deliveryDateInText(quick.body, firstRead.openedOn) || firstRead.dueDate,
        }
      : firstRead;
    if (result.idle && keepFallback()) return;
    if (result.idle) return emit({ type: "idle", message: "הזיהוי נעצר: לא הייתה התקדמות. מה שזוהה נשאר — אפשר להשלים ידנית", pulled: read });
    const mainRead = { model: modelId(mainModel), pulled: read, ms: Date.now() - started };
    // a learned format: the read of its model is kept while the model is still watched, so the save scores it (compare.server.ts; off — nothing)
    if (learned) await rememberLiveRead(plantId, preKey, mainRead);
    let aiNote = learned ? `פורמט מוכר — ${modelId(learned)}` : "";
    // סריקה (אין טקסט לזהות לפני הקריאה): הלקוח מהתוצאה — מוכר: המודל שלו; חדש: השוואה עכשיו
    const postKey = preKey || formatKeyFromResult(read, quick.scanned);
    usedKey = postKey;
    const lateLearned = !preKey ? usable(await learnedModel(plantId, postKey)) : "";
    let others = side;
    if (lateLearned && lateLearned !== modelId(mainModel)) {
      emit({ type: "wait", stage: `פורמט מוכר — קורא ב־${lateLearned}` });
      const again = (await readInModels(content, [lateLearned], text, signal))[0];
      if (again?.pulled) read = again.pulled;
      if (again) await rememberLiveRead(plantId, postKey, again);
      aiNote = `פורמט מוכר — ${lateLearned}`;
    } else if (!preKey && !lateLearned && postKey && aiRoute() === "gateway" && deps.compare !== false) {
      others = readInModels(content, compareModelList().filter((m) => modelId(m) !== modelId(mainModel)), text, signal);
    }
    if (others) {
      emit({ type: "wait", stage: "פורמט חדש — משווה מודלים" });
      const best = await pickAndRemember(plantId, postKey, [mainRead, ...(await others)], text);
      if (best.pulled && best.model !== mainRead.model) read = best.pulled;
      aiNote = `פורמט חדש — הושוו מודלים, נבחר ${best.model} (ציון ${best.score}); נשמר להבא`;
    }
    // לקוח א: הכמות בטקסט נחתכת ("2 757.00"), אז שורות הכמות והמחיר מהקובץ עצמו. אם שורה לא מסתכמת, נשאר מה שה־AI קרא
    const fromFile = custaLines(quick.body);
    // "הז. של לקוח" של כל שורה: לפי המיקום בעמוד (בטקסט הוא דבוק למק״ט של הלקוח), אחרת מהטקסט
    if (fromFile) read = { ...read, lines: withLineRefs(fromFile, (await custaPosByPlace(file.bytes)) ?? custaCustomerPosFromText(quick.body)) };
    // כמה שורות יש במסמך עצמו (שכבת הטקסט), מול מה שה־AI קרא
    const counted = quick.body && !quick.scanned ? linesCheck(read.lines.length, quick.body) : null;
    if (counted && counted.expected !== null) read = { ...read, linesCheck: counted };
    // האזהרה והאי־הסכמה נשארות על הקריאה שנבחרה, וההערה נכנסת פעם אחת
    if (kept.docTypeWarning || kept.disagreement) {
      const note = kept.docTypeWarning ? docTypeWarningNote(kept.docTypeWarning) : "";
      read = { ...read, ...kept, ...(note ? { layoutNotes: [...(read.layoutNotes ?? []).filter((n) => !n.startsWith(DOC_TYPE_WARNING)), note] } : {}) };
    }
    const done = await finishPulled(plantId, await taxIdFromDocument(plantId, read, quick.body), "ai");
    // קריאה חוזרת אחרי קריאה לא שלמה מהקובץ: נשארת זו שעוברת את הבדיקה; אף אחת — זו שקראה יותר שורות (שוויון: הקריאה מהקובץ)
    if (fallback && !complete(done.pulled) && fallback.done.pulled.lines.length >= done.pulled.lines.length) {
      keepFallback();
      return;
    }
    const warned = kept.docTypeWarning ? DOC_TYPE_WARNING : kept.disagreement ? `נקרא שוב ב־${kept.disagreement.reread}` : "";
    emit({ type: "done", stage: [stageOf(done.pulled), aiNote, fallback ? "נקרא שוב: הקריאה מהקובץ לא הייתה שלמה" : "", warned].filter(Boolean).join(" · "), pulled: done.pulled, existing: done.existing, fixes: done.fixes });
  } catch (error) {
    // הקריאה החוזרת נכשלה: נשארת הקריאה מהקובץ, עם ההערה על מה שחסר
    const kept = fallback as { done: Awaited<ReturnType<typeof finishPulled>>; stage: string } | null;
    if (kept) return emit({ type: "done", stage: kept.stage, pulled: kept.done.pulled, existing: kept.done.existing, fixes: kept.done.fixes });
    emit({ type: "error", message: error instanceof Error ? error.message : "לא הצלחתי לקרוא את הקובץ", pulled: last });
  }
}
