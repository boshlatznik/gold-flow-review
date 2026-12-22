/**
 * אילו קבצים במייל הם ההזמנה (P1-1, 18.11.2026) — כלל אחד לכל מי שקורא קבצים ממייל: קליטת ה־Gmail (mailOrders),
 * השער (order-gate), הקליטה מ־365 (ingest) ובדיקת הקליטה (api/partners).
 *
 * 1. תמונת חתימה / לוגו — לא הזמנה: תמונה שמוטמעת בגוף (inline / cid), image001.png, קובץ קטן, ‏Outlook
 *    "Picture (Device Independent Bitmap) 1.jpg", ושמות של לוגו / חתימה / רשתות חברתיות.
 *    (לקוח ג PO262946: חמישה קובצי JPG של לוגו ובלי קובץ הזמנה — הראשון נקרא כאילו הוא ההזמנה.)
 * 2. גרפיקה — לא הזמנה: ‎.ai .eps .psd .tif‎, כל קובץ מעל 8MB, ושמות של גרפיקה (DOT167203, artwork, גרפיקה, סקיצה, ‎_1UP‎, MUGBA).
 *    לא נקראת, ולא מכשילה את המייל (לקוח ד 73/051340: גרפיקה של 19.9MB ליד ההזמנה).
 * 3. כל קובצי ה־PDF שנשארו — כל אחד נקרא בנפרד (custr: שש הזמנות במייל אחד). אותו מספר הזמנה בשני קבצים — הזמנה אחת.
 * 4. תמונות — רק כשאין PDF.
 * 5. לא נשאר קובץ — קוראים את גוף המייל, ואומרים את זה (noOrderFileNote). לא בונים הזמנה מלוגו.
 *
 * לא עושה: לא קורא קבצים, לא ניגש למסד ולא משנה את signatureImage (מפתח התוכן של מייל, same-mail.ts, נשאר כמו שהוא).
 */
import { signatureImage } from "./same-mail";

/** קובץ במייל, כמו שהוא מגיע מכל אחד מהמסלולים: סוג ב־contentType או ב־mime, גודל ב־size או לפי התוכן */
export type MailFileLike = {
  name: string;
  contentType?: string;
  mime?: string;
  size?: number;
  content?: { length: number };
  /** מוטמע בגוף המייל (multipart/related, cid) */
  inline?: boolean;
};

/** מעל הגודל הזה קובץ הוא גרפיקה, לא הזמנה */
export const GRAPHIC_BYTES = 8_000_000;
/** כמה קובצי PDF נקראים ממייל אחד (המשיכה מוגבלת בזמן); השאר נרשמים בהערה */
export const MAX_ORDER_PDFS = 12;
/** כמה תמונות נקראות ממייל בלי PDF (צילום של כמה עמודים) */
export const MAX_ORDER_IMAGES = 4;

const typeOf = (f: MailFileLike) => String(f.contentType ?? f.mime ?? "").toLowerCase();
const sizeOf = (f: MailFileLike) => Number(f.size ?? f.content?.length ?? 0) || 0;
const nameOf = (f: MailFileLike) => String(f.name ?? "").trim();

export function isPdfFile(f: MailFileLike): boolean {
  return /pdf/.test(typeOf(f)) || /\.pdf$/i.test(nameOf(f));
}

function isImageFile(f: MailFileLike): boolean {
  return /^image\//.test(typeOf(f)) || /\.(jpe?g|png|gif|bmp|webp|tiff?)$/i.test(nameOf(f));
}

/** תמונה שהקורא יודע לקרוא כהזמנה (צילום / סריקה) */
function readableImage(f: MailFileLike): boolean {
  return /^image\/(jpeg|jpg|png|webp)/.test(typeOf(f)) || /\.(jpe?g|png|webp)$/i.test(nameOf(f));
}

/** שמות של תמונות שתוכנות הדואר מייצרות לחתימה, ושמות של לוגו / חתימה / סמלים */
const LOGO_NAME =
  /^picture \(device independent bitmap\)|^(?:att|~wrd)\d{3,}\.|(?:^|[\s._()-])(?:logo|signature|banner|footer|facebook|linkedin|instagram|youtube|twitter|icon)(?:[\s._()-]|\d|$)|לוגו|חתימה/i;

/** תמונת חתימה / לוגו — לא קובץ הזמנה */
export function logoImage(f: MailFileLike): boolean {
  if (!isImageFile(f)) return false;
  if (f.inline) return true;
  const name = nameOf(f);
  // image001.png, outlook-…, קובץ קטן (same-mail.ts). בלי שם קובץ אין סיומת — לפי הגודל בלבד
  if (signatureImage({ name, size: sizeOf(f) }) || (sizeOf(f) > 0 && sizeOf(f) < 40_000)) return true;
  return LOGO_NAME.test(name);
}

const GRAPHIC_EXT = /\.(ai|eps|psd|tiff?|indd|cdr)$/i;
const GRAPHIC_NAME = /dot\d{5,}|artwork|גרפיקה|סקיצה|_1UP|MUGBA/i;

/** קובץ גרפיקה (הדמיה, פריסה, קובץ עבודה של גרפיקאי) — לא נקרא כהזמנה. הסיבה, או "" */
export function graphicReason(f: MailFileLike): string {
  const name = nameOf(f);
  if (GRAPHIC_EXT.test(name)) return "קובץ גרפיקה";
  if (sizeOf(f) > GRAPHIC_BYTES) return `קובץ גדול (${(sizeOf(f) / 1_000_000).toFixed(1)}MB)`;
  if (GRAPHIC_NAME.test(name)) return "קובץ גרפיקה לפי השם";
  return "";
}

export type DroppedFile = { name: string; why: "logo" | "graphic" | "other" | "extra"; reason: string };

export type OrderFilePick<T> = {
  /** קובצי ה־PDF שנקראים כהזמנה (כולם, עד MAX_ORDER_PDFS) */
  pdfs: T[];
  /** תמונות שנקראות כהזמנה — רק כשאין PDF */
  images: T[];
  /** מה שקוראים בפועל: ה־PDF, ובלי PDF — התמונות */
  chosen: T[];
  /** מה שלא נקרא, ולמה */
  dropped: DroppedFile[];
};

/** הבחירה: כלל אחד לכל המסלולים. הסדר של הקבצים במייל נשמר */
export function pickOrderFiles<T extends MailFileLike>(files: T[]): OrderFilePick<T> {
  const dropped: DroppedFile[] = [];
  const pdfs: T[] = [];
  const images: T[] = [];
  for (const f of files) {
    const name = nameOf(f);
    if (logoImage(f)) {
      dropped.push({ name, why: "logo", reason: "תמונת חתימה / לוגו" });
      continue;
    }
    const graphic = graphicReason(f);
    if (graphic) {
      dropped.push({ name, why: "graphic", reason: graphic });
      continue;
    }
    if (isPdfFile(f)) pdfs.push(f);
    else if (readableImage(f)) images.push(f);
    else dropped.push({ name, why: "other", reason: "לא קובץ הזמנה" });
  }
  const extra = (list: T[], max: number) => {
    for (const f of list.slice(max)) dropped.push({ name: nameOf(f), why: "extra", reason: `יותר מ־${max} קבצים במייל אחד — לא נקרא` });
    return list.slice(0, max);
  };
  const keptPdfs = extra(pdfs, MAX_ORDER_PDFS);
  // תמונות ליד PDF הן צילומים נלווים, לא ההזמנה
  const keptImages = keptPdfs.length ? [] : extra(images, MAX_ORDER_IMAGES);
  if (keptPdfs.length) for (const f of images) dropped.push({ name: nameOf(f), why: "other", reason: "תמונה ליד קובץ PDF — ההזמנה נקראת מה־PDF" });
  return { pdfs: keptPdfs, images: keptImages, chosen: keptPdfs.length ? keptPdfs : keptImages, dropped };
}

/**
 * קובצי ה־PDF שהטקסט שלהם נקרא לכללים שלפני ה־AI (כיוון המסמך, ח.פ., מבלטים): קודם קובצי ההזמנה, ואחריהם שאר ה־PDF
 * הקטנים (שרטוט של ספק מבלטים נקרא בגלל מספרי המבלטים שבו, גם כשהוא אינו הזמנה).
 */
export function pdfsForText<T extends MailFileLike>(files: T[]): T[] {
  const { pdfs } = pickOrderFiles(files);
  const rest = files.filter((f) => isPdfFile(f) && !pdfs.includes(f) && sizeOf(f) < GRAPHIC_BYTES);
  return [...pdfs, ...rest].slice(0, MAX_ORDER_PDFS);
}

/** היו קבצים במייל ואף אחד מהם אינו הזמנה: ההערה לתור האישורים. "" כשלא היו קבצים או כשיש קובץ הזמנה */
export function noOrderFileNote(pick: Pick<OrderFilePick<MailFileLike>, "chosen" | "dropped">): string {
  if (pick.chosen.length || !pick.dropped.length) return "";
  const kinds = [
    pick.dropped.some((d) => d.why === "logo") ? "תמונות חתימה / לוגו" : "",
    pick.dropped.some((d) => d.why === "graphic") ? "גרפיקה" : "",
    pick.dropped.some((d) => d.why === "other") ? "קבצים שאינם הזמנה" : "",
  ].filter(Boolean);
  const names = pick.dropped.map((d) => d.name).filter(Boolean);
  const shown = names.slice(0, 4).join(", ") + (names.length > 4 ? ` ועוד ${names.length - 4}` : "");
  return `אין קובץ הזמנה במייל (רק ${kinds.join(", ")}${shown ? `: ${shown}` : ""}) — נקרא גוף המייל בלבד, לבדוק`;
}

/** קבצים מעבר למכסה שלא נקראו — הערה, כדי שלא ייעלמו בשקט */
export function unreadFilesNote(pick: Pick<OrderFilePick<MailFileLike>, "dropped">): string {
  const extra = pick.dropped.filter((d) => d.why === "extra").map((d) => d.name);
  return extra.length ? `קבצים שלא נקראו (יותר מדי קבצים במייל אחד): ${extra.join(", ")} — לפתוח ידנית` : "";
}

/* ───────────── אותו מספר הזמנה בכמה קבצים ───────────── */

type OrderLike = { orderNo: string; customer: string; lines: unknown[]; layoutNotes?: string[] };
export type DraftLike<O extends OrderLike> = { order: O | null; file: string; error: string };

/**
 * טיוטות מאותו מייל עם אותו מספר הזמנה (key — הנירמול של duplicates.normOrderNo) הן הזמנה אחת: הראש של הראשונה,
 * השורות של כולן (שורה זהה לגמרי — פעם אחת), והערה בתור. טיוטה בלי מספר נשארת לבד; continuation: עמוד המשך של צילום
 * (בלי מספר ובלי לקוח) מצטרף לטיוטה שלפניו.
 */
export function mergeSameOrder<O extends OrderLike, D extends DraftLike<O>>(drafts: D[], key: (orderNo: string) => string, opts: { continuation?: boolean } = {}): D[] {
  const out: D[] = [];
  const byNo = new Map<string, number>();
  for (const d of drafts) {
    const no = d.order ? key(d.order.orderNo) : "";
    const pageOnly = Boolean(opts.continuation) && out.length > 0 && Boolean(d.order) && !no && !d.order!.customer && d.order!.lines.length > 0 && Boolean(out[out.length - 1]!.order);
    const at = no ? byNo.get(no) : pageOnly ? out.length - 1 : undefined;
    if (at === undefined || !d.order) {
      if (no) byNo.set(no, out.length);
      out.push(d);
      continue;
    }
    const first = out[at]!;
    const have = new Set(first.order!.lines.map((l) => JSON.stringify(l)));
    const fresh = d.order.lines.filter((l) => !have.has(JSON.stringify(l)));
    const files = [first.file, d.file].filter(Boolean).join(" + ");
    const note = pageOnly
      ? `עמוד המשך (${d.file}) צורף להזמנה`
      : `אותו מספר הזמנה ${first.order!.orderNo} בכמה קבצים (${files}) — אוחדו להזמנה אחת${fresh.length ? "; לבדוק שאין שורה כפולה" : ""}`;
    const notes = [...(first.order!.layoutNotes ?? []).filter((n) => !n.startsWith("אותו מספר הזמנה")), ...(d.order.layoutNotes ?? []), note];
    out[at] = {
      ...first,
      file: files,
      error: [first.error, d.error].filter(Boolean).join(" · "),
      order: { ...first.order!, lines: [...first.order!.lines, ...fresh], layoutNotes: [...new Set(notes)] },
    };
  }
  return out;
}
