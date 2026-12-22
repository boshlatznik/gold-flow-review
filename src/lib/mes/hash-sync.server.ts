/**
 * קליטה אוטומטית לחשבשבת (בעלים 30.10.2026: "אני מעוניין במערכת אוטומטית - ללא לחיצה על הייבוא" — "APPROVED").
 * הסקריפט בשרת חשבשבת (public/hashavshevet/hash-sync.ps1, משימה מתוזמנת ב־MAIN_SERVER) פונה ל־/api/hash-sync/<פעולה>
 * עם המפתח שהבעלים הזין שם:
 *   hello   → מצב החיבור: off (כבוי) · dry (בונה קבצים לבדיקה — לא מסמן ולא שומר) · live (קולט)
 *   pending → התעודות שמחכות: לקוח (מס׳ לקוח, ח.פ., שם) ופריטים — הסקריפט בודק בחשבשבת (קריאה בלבד) מה כבר קיים
 *   files   → מה שנמצא בחשבשבת (חשבון ללקוח בלי מס׳ לקוח, המפתחות התפוסים בטווח 10000–19999, הפריטים הקיימים) →
 *             מפתח ללקוח חדש (אחרי האחרון בטווח — נשמר בכרטיס), HESHIN ללקוחות חדשים, ITEMIN לפריטים חדשים, IMOVEIN
 *             לתעודות; התעודות מסומנות "נשלחה" באצווה אחת
 *   report  → מה נקלט בחשבשבת (Stock.ID וסוג המסמך) או למה לא — התעודה מסומנת "נקלטה" / "נכשלה"; המסמך שנוצר מושווה למה שנשלח
 *   check   → בדיקת המוכנות של השרת (hash-sync.ps1 -Check): שורה לכל בדיקה, נשמרת ב־last_report.check
 *   probe   → שלושה קבצים ריקים עם PRM תקין, לקליטת ניסיון בשרת (hash-sync.ps1 -Probe); לא משנה כלום במסד
 *   backup  → דיווח של גיבוי חברת החשבשבת (hash-backup.ps1)
 *   po-files / po-report → הזמנות רכש שאושרו (מודול הרכש, דרך השקע purchase-hash-hook.ts; בעלים 20.11): בריצה נפרדת מהתעודות,
 *             כי PRM אחד לקובץ. pending מחזיר אותן ב־orders. במצב live הקבצים נמסרים רק להזמנות שמספרן ברשימה importOrders שהסוכן שולח (ריק = כבוי)
 * הקליטה כולה רצה ב־MAIN_SERVER (CTO + הבעלים 23.11.2026; המחשב של איש ה־IT לשעבר יצא משימוש). הסדר: כרטיסי פריט (phase "cards"), כרטיסי לקוח
 * (phase "accounts"), ורק אז התעודות (phase "notes") — כל שלב אחרי שהסוכן קרא מחשבשבת שהקודם נקלט. report ו־error נושאים גם את הריצה
 * האחרונה של קובץ ההפעלה (run: שלב, שניות, קוד יציאה, נעצרה בזמן), ו־report יכול לשאת תקלה של הריצה (error) שנשמרת כ־last_error.
 * לפני ש־files בונה קובץ, כל תעודה עוברת בדיקה (rules/hash-guard). guard_mode: warn מתריעה ושולחת, block משאירה תעודה בעייתית ממתינה.
 */
import { incident } from "@/lib/incidents/hook";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { parseSpec } from "@/lib/mes/catalog";
import { applyExportLinks, buildHashMove, encode1255, fit, hashDocNumber, localPriceLossText, MOVE_UNIT, type ExportBaseLink, type HashLine } from "@/lib/mes/hashavshevet";
import { boiRateUrl, parseBoiRates, rateOn, type BoiRate } from "@/lib/mes/rules/boi-rate";
import { addDaysYmd, fmtDate, fmtTime, israelYmd } from "@/lib/mes/rules/dates";
import { orderCurrency } from "@/lib/mes/rules/order-currency";
import { buildHashAccounts, buildHashItems, nextAccountKeys, type HashAccountCard, type HashItemCard } from "@/lib/mes/hash-cards";
import { hashToken } from "@/lib/mes/print-agent";
import { auxOnNotes } from "@/lib/mes/api/aux-items";
import { hashLinesFor } from "@/lib/mes/api/delivery";
import { hashGateOn } from "@/lib/mes/logix-partial.server";
import { logDeliveryEvent } from "@/lib/mes/api/delivery-desk";
import { ACCOUNTS_FAILED_BACKOFF_MS, ACCOUNTS_SENT_PREFIX, accountsFailedKey, ACCOUNTS_STALE_TEXT, CARDS_SENT_PREFIX, CARDS_STALE_TEXT, cardsStale, failedAccountKeys, nextCardsPhase, readAccountsFailed, readCardsPhase, type CardsPhaseState } from "@/lib/mes/rules/hash-cards-retry";
import { store } from "@/lib/mes/hash-wake.server";

/** שלב כרטיסי לקוח: המפתחות שנשלחו בשלב האחרון, ואלה שנכשלו (השהיה של שעה, rules/hash-cards-retry ACCOUNTS_FAILED_BACKOFF_MS) */
const acctSentKey = (plantId: string) => `hash-acct-sent:${plantId}`;
const acctFailedKey = accountsFailedKey;
const ilTime = (ms: number) => fmtTime(new Date(ms));
import { hashSyncTaken, wantHashSync } from "@/lib/mes/hash-sync-flag";
import { markSentAtZero } from "@/lib/mes/order-price-alert.server";
import { noPrice } from "@/lib/mes/rules/price-missing";
import { pendingPurchaseOrders, purchaseHashAction } from "@/lib/mes/purchase-hash-hook";
import { failureWhy, masofonFindings, missingPrm } from "@/lib/mes/rules/masofon-err";
import { cleanCheck, cleanDiag, cleanRun, type HashDiag } from "@/lib/mes/rules/hash-diag";
import { compareImported, EXPORT_HELD, hashItemCode, exportSendOn, guardCard, guardNote, guardText, itemCardsAutoOn, MISSING_ITEM, PRICE_DOES_NOT_FIT, type GuardResult, type HashBackupReport, type HashImportedDoc } from "@/lib/mes/rules/hash-guard";
import { prepareAccount, prepareNote } from "@/lib/mes/rules/hash-fit";
import { isNoItemCode, stripInvisible } from "@/lib/mes/rules/hash-limits";

export const HASH_SYNC_MODES = ["off", "dry", "live"] as const;
export type HashSyncMode = (typeof HASH_SYNC_MODES)[number];

/** תעודות בכל ריצה — הסקריפט רץ כל כמה דקות, והשאר בריצה הבאה */
const MAX_NOTES = 50;
/** שם המשתמש ביומן התעודה */
const BY = "חשבשבת אוטומטי";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}

async function syncFrom(request: Request): Promise<{ plant_id: string; mode: HashSyncMode } | null> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!/^nhs_[0-9a-f]{48}$/.test(token)) return null;
  const sql = await getSql();
  return (await sql<{ plant_id: string; mode: HashSyncMode }>`select plant_id, mode from hash_sync where token_hash = ${await hashToken(token)}`)[0] ?? null;
}

export type PendingHashNote = {
  id: string;
  docNo: string;
  /** המספר שבו התעודה נכנסת לחשבשבת: הסקריפט בודק שאין כבר מסמך כזה */
  hashDocNo: number;
  customer: string;
  customerNo: string;
  taxId: string;
  /** תאריך התעודה; לתעודת חו״ל השער של בנק ישראל נכון ליום הזה */
  date: string;
  /** תעודת חו״ל (מסמך 135), ובאיזה מטבע (USD) */
  foreign: boolean;
  currency: string;
  /** מתי הונפקה (ISO; ריק כשלא ידוע). התעודה המוכנה שמחכה הכי הרבה זמן קובעת את סוג הקובץ (the owner 13.12, Custr P00015) */
  issuedAt?: string;
  /** order — הזמנת הלקוח של השורה; needsPrice — אין מחיר בהזמנה (פקע מהמערכת הישנה): הסקריפט מחפש אותו בהזמנה בחשבשבת */
  items: { code: string; name: string; order: string; needsPrice: boolean; jobNo: string; qty: number }[];
};

/** התעודות שהונפקו ועוד לא נשלחו לחשבשבת, הוותיקות קודם. */
/** ההודעה כשתעודה בוטלה בזמן הכנת הקובץ: שום דבר לא נשלח בסבב הזה */
export const NOTE_CHANGED = "תעודה בוטלה או השתנתה בזמן הכנת הקובץ, ולכן לא נשלח כלום בסבב הזה; הסבב הבא ישלח בלעדיה:";

/** נועל את התעודות שנקראו, ומשאיר רק את מה שעדיין מחכה לשליחה (הונפקה / יצאה, לא נשלחה). קורא בתוך טרנזקציה */
export async function lockStillPending<T extends { id: string }>(sql: Sql, plantId: string, notes: T[]): Promise<T[]> {
  if (!notes.length) return notes;
  const rows = await sql<{ id: string }>`
    select id from deliveries
    where plant_id = ${plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(notes.map((n) => n.id))}::jsonb))
      and status in ('issued', 'shipped') and hash_sent_at is null
    for update
  `;
  const still = new Set(rows.map((r) => r.id));
  return notes.filter((n) => still.has(n.id));
}

/**
 * סימון "נשלחה" — רק לתעודה שעדיין הונפקה / יצאה ולא נשלחה. מחזיר את מה שסומן; תעודה שבוטלה בינתיים לא מסומנת,
 * והקורא לא שולח את הקובץ (buildHashFiles).
 */
export async function markNotesSent(sql: Sql, plantId: string, ids: string[], batch: string): Promise<string[]> {
  if (!ids.length) return [];
  const rows = await sql<{ id: string }>`
    update deliveries set hash_sent_at = now(), hash_sent_by = ${BY}, hash_batch = ${batch}, hash_status = 'sent', hash_error = ''
    where plant_id = ${plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
      and status in ('issued', 'shipped') and hash_sent_at is null
    returning id
  `;
  return rows.map((r) => r.id);
}

export async function pendingHashNotes(sql: Sql, plantId: string): Promise<PendingHashNote[]> {
  // שער חשבשבת (LOGIX שלב 3, החלטת בעלים 3): כשהמתג דולק, תעודה עוברת רק אחרי חתימה או אישור מנהל בלי חתימה.
  // אותו כלל של hashGateBlock (rules/logix-partial.ts). כבוי = התנאי תמיד אמת, ושום דבר לא משתנה
  const gate = await hashGateOn(sql, plantId);
  const docs = await sql<{ id: string; doc_no: string; doc_date: string; customer: string; customer_no: string | null; tax_id: string | null; foreign_customer: boolean | null; currency: string | null; issued_at: string | null }>`
    select d.id, d.doc_no, d.doc_date::text as doc_date, d.customer, c.customer_no, c.tax_id, c.foreign_customer, c.currency, d.issued_at::text as issued_at
    from deliveries d
    left join customers c on c.plant_id = d.plant_id and c.name = d.customer
    where d.plant_id = ${plantId} and d.status in ('issued', 'shipped') and d.hash_sent_at is null
      and (d.kind = 'note' or exists (select 1 from orders o where o.aux_delivery_id = d.id))
      and (not ${gate} or d.kind <> 'note' or d.hash_release_at is not null
           or (d.status = 'shipped' and d.pod_name <> '' and coalesce(d.pod_method, '') not in ('manual', 'hash')))
    order by d.doc_date, d.doc_no
    limit ${MAX_NOTES}
  `;
  if (!docs.length) return [];
  // המק״ט שהסוכן בודק בחשבשבת הוא המק״ט שייכתב בקובץ: של שורת ההזמנה כשבשורת התעודה אין (hashLinesFor), בלי סימנים נסתרים (hash-fit)
  const lines = await sql<{ delivery_id: string; item_code: string; description: string; order_no: string; spec: string; job_no: string; qty: number }>`
    select l.delivery_id, (case when btrim(l.item_code) in ('', '—') then o.item_code else l.item_code end) as item_code, l.description, l.order_no, o.spec, l.job_no,
      (case when l.delivered_at is not null then l.delivered_qty else l.qty end) as qty
    from delivery_lines l join orders o on o.id = l.order_id and o.plant_id = ${plantId}
    where l.delivery_id in (select jsonb_array_elements_text(${JSON.stringify(docs.map((d) => d.id))}::jsonb))
  `;
  // חומר עזר שחויב על התעודה: גם הוא צריך כרטיס פריט ומחיר בחשבשבת
  for (const a of await auxOnNotes(sql, plantId, docs.map((d) => d.id))) {
    lines.push({ delivery_id: a.deliveryId, item_code: a.itemCode, description: a.cardName || a.description, order_no: a.orderNo, spec: a.spec, job_no: "", qty: Number(a.qty) || 0 });
  }
  return docs.map((d) => {
    const own = lines.filter((l) => l.delivery_id === d.id);
    const specs = own.map((l) => parseSpec(l.spec));
    // כמו hashLinesFor: לפי הכרטיס, גם בפקע מהמערכת הישנה שבהזמנה שלה אין סימון
    const foreign = Boolean(d.foreign_customer) || specs.some((s) => s.foreign === "כן");
    return {
      id: d.id,
      docNo: d.doc_no,
      hashDocNo: hashDocNumber(d.doc_no),
      date: String(d.doc_date).slice(0, 10),
      customer: d.customer,
      customerNo: (d.customer_no ?? "").trim(),
      taxId: (d.tax_id ?? "").trim(),
      foreign,
      issuedAt: d.issued_at ? new Date(d.issued_at).toISOString() : "",
      currency: foreign ? orderCurrency({ foreign: "כן", currency: specs[0]?.currency || d.currency || "" }) : "",
      items: own
        .filter((l) => !isNoItemCode(hashItemCode(l.item_code)))
        .map((l) => {
          const spec = parseSpec(l.spec);
          return { code: stripInvisible(l.item_code).trim(), name: l.description, order: (l.order_no || spec.poRef || "").trim(), needsPrice: noPrice(spec.unitPrice), jobNo: l.job_no, qty: Number(l.qty) || 0 };
        }),
    };
  });
}

export type HashFilesInput = {
  /** תעודות לשלוח (מתוך pending); ריק — כל הממתינות */
  ids?: string[];
  /** לקוח בלי מס׳ לקוח שנמצא בחשבשבת (לפי ח.פ. / שם): שם הלקוח → מפתח החשבון */
  found?: Record<string, string>;
  /** מפתחות החשבונות התפוסים בחשבשבת בטווח 10000–19999 */
  usedKeys?: string[];
  /** מק״טים שכבר יש להם כרטיס פריט בחשבשבת */
  items?: string[];
  /** קוד המיון לפריט חדש */
  itemSort?: number;
  /**
   * מחירים מההזמנה בחשבשבת לשורות בלי מחיר (בעלים 1.11: "בדיוק" — פקע מהמערכת הישנה, M00008: 52324 ב־2.45): לפי הזמנת
   * הלקוח (ExtraText1 של הזמנה, מסמך 6) והמק״ט
   */
  prices?: { order: string; code: string; price: number }[];
  /** מק״ט באתר → המפתח שלו בחשבשבת, כשהוא כתוב שם אחרת (254866-524191 → IM#254866/524191) */
  itemKeys?: Record<string, string>;
  /** תעודה שכבר יש בחשבשבת מסמך מופק במספר שלה: מזהה התעודה → מה נמצא שם */
  existing?: Record<string, string>;
  /**
   * תעודות חו״ל (22.11, "תעודת ייצוא → חשבון יצוא"): לכל שורה שורת הזמנת היצוא בחשבשבת (סוג 36) שנמצאה לה בקריאה בלבד — לקוח + הזמנת לקוח + מק״ט, אחת בלבד
   * ועם יתרה מספיקה (baseId > 0), או למה לא (why). בלי התאמה חד־משמעית אין קישור: לא מנחשים. סוכן ישן לא שולח, ואז אף שורה לא מקושרת
   */
  baseLines?: ExportBaseLink[];
  /**
   * הסוכן יודע ריצה בשני שלבים (תיקון חירום 23.11, hash-sync.ps1 מ־23.11): כרטיסי פריט חדשים נשלחים לבדם, והתעודה רק אחרי שהכרטיס
   * נמצא בחשבשבת. סוכן ישן לא שולח את זה וממשיך לקבל קובץ אחד עם הכל, כמו עד היום
   */
  cardsFirst?: boolean;
  /**
   * הסוכן יודע גם שלב של כרטיסי לקוח (המעבר ל־MAIN_SERVER, 23.11): לקוח חדש נשלח ב־HESHIN לבדו, והתעודה רק אחרי שהחשבון נמצא בחשבשבת.
   * סוכן ישן לא שולח את זה וממשיך לקבל את כרטיסי הלקוח באותו קובץ עם התעודות, כמו עד היום
   */
  accountsFirst?: boolean;
  /** מפתחות לקוח שרשומים בכרטיס באתר ואין להם חשבון בחשבשבת (הסוכן חיפש ולא מצא): כרטיס שנשלח פעם ולא נקלט. נשלח שוב, באותו מפתח */
  missingAccounts?: string[];
  /**
   * פריטים חדשים נפתחים בקליטת התנועות עצמה (items_auto_open ב־hash-sync.json של השרת, CTO 24.11): קליטת כרטיסי פריט (-2, ITEMIN) וכרטיסי לקוח (-1, HESHIN)
   * נדחית ב־Masofon2 ("Itemin.prm קובץ לא קיים"), ולכן אין שלב כרטיסים: התעודה יוצאת, ו־IMOVEIN פותחת את הפריט החסר לפי המק״ט, השם והיחידה שבשורה.
   * לקוח בלי חשבון בחשבשבת לא נפתח כך: התעודה שלו נעצרת (טעות במס׳ הלקוח לא פותחת חשבון חדש). כבוי (ברירת המחדל, וסוכן ישן) — כמו עד היום
   */
  itemsAutoOpen?: boolean;
};

/** פריט שהקליטה תפתח בעצמה (itemsAutoOpen): מה ש־GOLD FLOW שולח בשורה, כדי שהסוכן יקרא את הכרטיס בחזרה ויבדוק שהשם והיחידה זהים. notes — התעודות שמביאות אותו */
export type AutoOpenItem = { key: string; name: string; unit: string; notes: string[] };

/** עצירה של תעודה שללקוח שלה אין חשבון בחשבשבת, כשפריטים נפתחים בקליטה (itemsAutoOpen) */
export const NO_ACCOUNT_HELD = "אין חשבון לקוח בחשבשבת";

/** תעודה שצריכה כרטיס לקוח מחכה לתעודות המוכנות: שלב כרטיס הלקוח רץ רק כשאין אף תעודה מוכנה ואף כרטיס פריט שמחכה (the owner 13.12) */
export const ACCOUNT_AFTER_READY = "ממתינה: קודם יוצאות התעודות המוכנות וכרטיסי הפריט, ואחריהן נשלח כרטיס הלקוח";

/** המפתחות שהסוכן פותח בעצמו: רק חשבון בטווח הלקוחות נפתח מחדש כשהוא חסר בחשבשבת */
const OUR_ACCOUNT_KEY = /^1\d{4}$/;

/**
 * כרטיסי הפריט שחסרים לשורות: מק״ט שאין לו כרטיס בחשבשבת, פעם אחת לכל מק״ט. שורה שבפתיחת ההזמנה נאמר עליה "לא לפתוח כרטיס"
 * (hashCard "missing", rules/order-hash-checks.ts) לא מביאה כרטיס — התעודה שלה נעצרת (refusedCards)
 */
function missingCards(lines: HashLine[], have: Set<string>, itemSort: number): HashItemCard[] {
  const items: HashItemCard[] = [];
  for (const l of lines) {
    const code = l.itemCode.trim();
    if (l.hashCard === "missing") continue;
    if (!code || have.has(code.toLowerCase()) || items.some((i) => i.key.toLowerCase() === code.toLowerCase())) continue;
    items.push({ key: code, name: l.cardName || l.itemName, sortCode: itemSort, unit: "יח" });
  }
  return items;
}

/** הסיבה על תעודה שנעצרה כי בפתיחת ההזמנה נאמר "לא לפתוח כרטיס" לפריט שאין בחשבשבת: `${MISSING_ITEM}: <מק״ט> — ${REFUSED_CARD}` */
export const REFUSED_CARD = "סומן בהזמנה: לא לפתוח כרטיס";

/** מק״טים שאין להם כרטיס בחשבשבת ובפתיחת ההזמנה נאמר עליהם "לא לפתוח כרטיס": התעודה נעצרת עליהם בכל מצב, ושום שלב לא פותח להם כרטיס */
function refusedCards(lines: HashLine[], have: Set<string>): string[] {
  const out: string[] = [];
  for (const l of lines) {
    const code = l.itemCode.trim();
    if (l.hashCard !== "missing" || !code || have.has(code.toLowerCase()) || out.some((c) => c.toLowerCase() === code.toLowerCase())) continue;
    out.push(code);
  }
  return out;
}

/** מחיר לשורה בלי מחיר: מההזמנה בחשבשבת עם אותה הזמנת לקוח ואותו מק״ט */
const priceKey = (order: string, code: string) => `${order.trim().toLowerCase()}|${code.trim().toLowerCase()}`;

const b64 = (text: string) => Buffer.from(encode1255(text)).toString("base64");

const BOI_TIMEOUT_MS = 8000;

/** מה שבנק ישראל פרסם לתעודות חו״ל. תשובה שלא הגיעה: בלי שערים, והתעודה מחכה לריצה הבאה. תעודות מקומיות לא שואלות, ולכן לא מחכות */
async function boiRatesFor(notes: PendingHashNote[]): Promise<Map<string, BoiRate[]>> {
  const rates = new Map<string, BoiRate[]>();
  const abroad = notes.filter((n) => n.foreign && n.currency !== "ILS");
  for (const currency of new Set(abroad.map((n) => n.currency))) {
    const dates = abroad.filter((n) => n.currency === currency).map((n) => n.date).sort();
    try {
      // שבועיים אחורה: בחגי תשרי אין פרסום ימים רצופים
      const res = await fetch(boiRateUrl(currency, addDaysYmd(dates[0]!, -14), dates.at(-1)!), { signal: AbortSignal.timeout(BOI_TIMEOUT_MS) });
      if (res.ok) rates.set(currency, parseBoiRates(await res.text()));
    } catch {
      // הסיבה על המסך: last_error של התעודה שמחכה
    }
  }
  return rates;
}

export async function buildHashFiles(plantId: string, mode: HashSyncMode, input: HashFilesInput) {
  const picked = (notes: PendingHashNote[]) => (input.ids?.length ? notes.filter((n) => input.ids!.includes(n.id)) : notes);
  // לפני הטרנזקציה: לא מחזיקים את המסד בזמן שמחכים לבנק ישראל
  const boi = await boiRatesFor(picked(await pendingHashNotes(await getSql(), plantId)));
  const rateOf = (currency: string | undefined, date: string) => rateOn(boi.get(currency ?? "") ?? [], date.slice(0, 10));
  return withTransaction(async (sql) => {
    // נעילת התעודות מרגע הקריאה ועד סימון "נשלחה" (בעלים 25.11: "אם יצאה תעודת משלוח ב gold flow והיא בוטלה לפני שנקלטה בחשבשבת.
    // אל תשדר אותה"): ביטול באותו רגע מחכה, ואחרי השליחה נדחה (hash_status 'sent'). ביטול שכבר עבר — התעודה לא נקראת
    let notes = await lockStillPending(sql, plantId, picked(await pendingHashNotes(sql, plantId)));
    const itemKeys = input.itemKeys ?? {};
    const noRate = notes.filter((n) => n.foreign && n.currency !== "ILS" && !rateOf(n.currency, n.date));
    if (noRate.length) await sql`update hash_sync set last_error = ${`אין שער מבנק ישראל ל־${noRate[0]!.currency}: ${noRate.map((n) => n.docNo).join(", ")} מחכה`} where plant_id = ${plantId}`;
    const found = input.found ?? {};
    const allNames = [...new Set(notes.map((n) => n.customer))];
    const cards = allNames.length
      ? await sql<{ id: string; name: string; customer_no: string; tax_id: string; phone: string; address: string; city: string; email: string; hash_agent_no: number | null }>`
          select id, name, customer_no, tax_id, phone, address, city, email, hash_agent_no from customers
          where plant_id = ${plantId} and name in (select jsonb_array_elements_text(${JSON.stringify(allNames)}::jsonb))
        `
      : [];
    const cardOf = new Map(cards.map((c) => [c.name, c]));
    /** כרטיס חשבון חדש מהכרטיס באתר (HESHIN) */
    const accountCardOf = (name: string, key: string): HashAccountCard => {
      const c = cardOf.get(name);
      return {
        key,
        name,
        sortCode: 100,
        phone: c?.phone ?? "",
        address: c?.address ?? "",
        city: c?.city ?? "",
        agent: Number(c?.hash_agent_no ?? 0) || 0,
        taxId: c?.tax_id ?? "",
        email: c?.email ?? "",
      };
    };
    const prices = new Map((input.prices ?? []).filter((p) => Number(p.price) > 0).map((p) => [priceKey(String(p.order ?? ""), String(p.code ?? "")), Number(p.price)]));
    const priced: { id: string; text: string }[] = [];
    // השורה כמו שתיכנס לקובץ: המחיר והמק״ט מחשבשבת, השער מבנק ישראל, ואז מה שאפשר לתקן תוקן (rules/hash-fit, CTO 24.11) — עם הערה לכל תיקון
    const linesOf = new Map<string, HashLine[]>();
    const fixedOf = new Map<string, string[]>();
    for (const n of notes.filter((x) => !noRate.includes(x))) {
      const ready: HashLine[] = [];
      for (const l of applyExportLinks(n.id, await hashLinesFor(sql, plantId, n.id), input.baseLines ?? [])) {
        // רק לשורה בלי מחיר: 0 שהוקלד הוא מחיר, ולא מחליפים אותו במחיר של ההזמנה בחשבשבת (CTO 24.11, M00199)
        const fromHash = l.price > 0 || l.priceMissing === false ? 0 : (prices.get(priceKey(l.customerOrder, l.itemCode)) ?? 0);
        if (fromHash) priced.push({ id: n.id, text: `${l.itemCode}: ${fromHash} (הזמנה ${l.customerOrder})` });
        ready.push({ ...l, price: fromHash || l.price, itemCode: String(itemKeys[stripInvisible(l.itemCode).trim()] ?? l.itemCode), rate: rateOf(l.currency, l.date)?.rate });
      }
      const prepared = prepareNote(ready);
      linesOf.set(n.id, prepared.lines);
      fixedOf.set(n.id, prepared.fixed);
    }
    // הבדיקה לפני השליחה. לקוח חדש מקבל מפתח רק בהמשך, ואז הוא תקין; תעודה שנעצרה לא מחזיקה את האחרות, גם לא מסוג אחר
    const guardMode = (await sql<{ guard_mode: string }>`select guard_mode from hash_sync where plant_id = ${plantId}`)[0]?.guard_mode ?? "warn";
    const haveCards = new Set((input.items ?? []).map((x) => x.trim().toLowerCase()));
    const itemSort = Math.max(0, Math.trunc(Number(input.itemSort) || 0));
    const autoOpen = input.itemsAutoOpen === true;
    // כשהקליטה פותחת פריטים בעצמה אין שלב כרטיסים בכלל (גם לא כרטיסי לקוח): Masofon2 דוחה אותם, והתעודות היו מחכות להם לנצח
    // הסוכן קרא מחשבשבת אילו פריטים קיימים (items) — סוכן שמבקש cardsFirst שולח אותם. מק״ט שלא שם: התעודה נעצרת (MISSING_ITEM),
    // ושלב הכרטיסים האוטומטי רק כש־HASH_ITEM_CARDS_AUTO=1
    const itemsKnown = input.cardsFirst === true && !autoOpen;
    const cardsAuto = itemCardsAutoOn();
    const cardsFirstOn = mode === "live" && itemsKnown && cardsAuto;
    const goneKeys = new Set((input.missingAccounts ?? []).map((k) => String(k ?? "").trim()).filter(Boolean));
    // כרטיסי לקוח לפני התעודות (accountsFirst): לקוח בלי חשבון בחשבשבת — חדש, או שהמפתח שבכרטיס שלו לא נמצא שם — מקבל HESHIN בקובץ משלו
    const accountsFirstOn = mode === "live" && input.accountsFirst === true && !autoOpen;
    const reopenKey = (name: string) => {
      const own = (cardOf.get(name)?.customer_no ?? "").trim();
      return accountsFirstOn && OUR_ACCOUNT_KEY.test(own) && goneKeys.has(own) ? own : "";
    };
    const needsAccount = (name: string) => accountsFirstOn && (reopenKey(name) !== "" || (!(cardOf.get(name)?.customer_no ?? "").trim() && !String(found[name] ?? "").trim()));
    // כרטיס לקוח שנכשל בקליטה בשעה האחרונה: לא נשלח שוב עד שהשעה עוברת (אחרת כל ריצה שולחת אותו שוב — 16001, 14.12)
    const acctFailed = accountsFirstOn ? readAccountsFailed(await store().get(acctFailedKey(plantId)).catch(() => null), Date.now()) : null;
    const checked = notes
      .filter((n) => !noRate.includes(n))
      .map((n) => {
        const key = (cardOf.get(n.customer)?.customer_no ?? "").trim() || String(found[n.customer] ?? "").trim() || "new";
        const result = guardNote((linesOf.get(n.id) ?? []).map((l) => ({ ...l, customerKey: key })), { exists: input.existing?.[n.id] });
        // מה שתוקן בדרך (טקסט שנחתך, כמות שפוצלה, שורה שנמסרה 0...): הערה על התעודה, לא עצירה
        result.warn.push(...(fixedOf.get(n.id) ?? []));
        // לקוח שעוד אין לו חשבון בחשבשבת: מה שיתוקן בכרטיס החשבון (HESHIN) נאמר על התעודה
        if (key === "new") result.warn.push(...prepareAccount(accountCardOf(n.customer, "")).fixed);
        // כרטיס פריט שעוד אין: התעודה לא נכשלת ולא נשלחת — מחכה בתור, והמסך אומר למה (תיקון חירום 23.11, B)
        // כרטיס חדש שלא יתקבל (מפתח / שם לא תקינים) עוצר את התעודה שלו מראש, בכל מצב: אחרת הכרטיס נדחה והתעודה איתו
        const newCards = missingCards(linesOf.get(n.id) ?? [], haveCards, itemSort);
        // "לא לפתוח כרטיס" מפתיחת ההזמנה (CTO 25.11): בלי כרטיס התעודה תיכשל — נעצרת בכל מצב, עם הסיבה, ואף שלב לא פותח את הכרטיס.
        // כשהכרטיס כבר בחשבשבת (נפתח ביד) — יוצאת כרגיל
        for (const code of refusedCards(linesOf.get(n.id) ?? [], haveCards)) {
          const text = `${MISSING_ITEM}: ${code} — ${REFUSED_CARD}`;
          result.stop.push(text);
          (result.hard ??= []).push(text);
        }
        if (n.foreign && !exportSendOn()) {
          result.stop.push(EXPORT_HELD);
          (result.hard ??= []).push(EXPORT_HELD);
        }
        if (itemsKnown && !cardsAuto && newCards.length) {
          const text = `${MISSING_ITEM}: ${newCards.map((c) => c.key).join(", ")}`;
          result.stop.push(text);
          (result.hard ??= []).push(text);
        }
        for (const c of cardsAuto ? newCards : []) {
          for (const why of guardCard(c)) {
            const text = `כרטיס פריט חדש לא תקין — ${why} (מק״ט ${c.key || "—"}); תקנו את המק״ט או השם בשורה לפני השליחה`;
            result.stop.push(text);
            (result.hard ??= []).push(text);
          }
        }
        const cards = cardsFirstOn && !(result.hard ?? []).length ? newCards : [];
        if (cards.length) result.warn.push(`ממתינה לכרטיס פריט בחשבשבת: ${cards.map((c) => c.key).join(", ")} — הכרטיס נשלח לקליטה, והתעודה אחריו`);
        const failedKey = (cardOf.get(n.customer)?.customer_no ?? "").trim();
        if (acctFailed && failedKey && acctFailed.keys.includes(failedKey) && needsAccount(n.customer)) {
          const text = `${NO_ACCOUNT_HELD}: ${failedKey} — Masofon2 לא קלטה את כרטיס הלקוח (HESHIN). ניסיון חוזר אוטומטי אחרי ${ilTime(acctFailed.until)}, או פותחים את החשבון בחשבשבת`;
          result.stop.push(text);
          (result.hard ??= []).push(text);
        }
        if (autoOpen) {
          // לקוח בלי חשבון בחשבשבת: מס׳ לקוח שרשום בכרטיס ואין חשבון כזה (טעות מיפוי), או לקוח בלי מס׳ שלא נמצא שם לפי ח.פ. / שם. עוצר בכל מצב:
          // התעודה הייתה פותחת חשבון חדש בקליטה, או נדחית
          const own = (cardOf.get(n.customer)?.customer_no ?? "").trim();
          const there = String(found[n.customer] ?? "").trim();
          const held = own
            ? goneKeys.has(own)
              ? `${NO_ACCOUNT_HELD}: ${own} — בודקים את מס׳ הלקוח בכרטיס הלקוח ב־GOLD FLOW, או פותחים את החשבון בחשבשבת`
              : ""
            : !there
              ? `${NO_ACCOUNT_HELD}: ללקוח אין מס׳ לקוח ואין לו חשבון בחשבשבת — רושמים את מס׳ הלקוח בכרטיס הלקוח ב־GOLD FLOW, או פותחים את החשבון בחשבשבת`
              : "";
          if (held) {
            result.stop.push(held);
            (result.hard ??= []).push(held);
          } else if (newCards.length && !(result.hard ?? []).length) {
            result.warn.push(`פריט חדש ייפתח בחשבשבת בקליטת התעודה: ${newCards.map((c) => c.key).join(", ")}`);
          }
        }
        return { note: n, result };
      });
    // מה שבטוח שייכשל או ייצור כפילות (hard) עוצר בכל מצב; שאר העצירות רק במצב block של הבעלים
    const stopped = new Set(checked.filter((c) => (guardMode === "block" ? c.result.stop.length : (c.result.hard?.length ?? 0))).map((c) => c.note.id));
    // PRM אחד לקובץ: הוותיקה קובעת את הסוג, והסוג השני בריצה הבאה, מיד ולא בריצה השעתית
    const sendable = checked.map((c) => c.note).filter((n) => !stopped.has(n.id));
    // תעודה שהכרטיסים שלה כבר בחשבשבת לא מחכה לכרטיסים של תעודה אחרת (תיקון 2, 23.11: כרטיס שלא נקלט — למשל "Itemin.prm קובץ לא קיים" —
    // היה עוצר את כל התעודות, גם של לקוחות בלי פריט חדש). כשיש כאלה — הן יוצאות עכשיו, ואלה שצריכות כרטיס מחכות לריצה הבאה, שבה הכרטיסים נשלחים
    const ownCards = (n: PendingHashNote) => (cardsFirstOn ? missingCards(linesOf.get(n.id) ?? [], haveCards, itemSort) : []);
    // תעודה מוכנה = בלי כרטיס פריט חדש ובלי כרטיס לקוח חדש. התעודות המוכנות יוצאות קודם, מכל סוג; שלבי ההכנה רק כשאין אף תעודה מוכנה
    // (the owner 13.12, Custr P00015 ו־M00441): עד היום התעודה הוותיקה ביותר קבעה את הסוג גם כשהיא עצמה חיכתה לכרטיס (M00313 מ־1.12), ולכן כל עוד
    // הונפקה תעודה מקומית מוכנה, תעודת יצוא מוכנה חיכתה כל היום; ותעודה שצריכה כרטיס לקוח נחשבה מוכנה, ושלב כרטיס הלקוח שלה עקף את שלב כרטיסי הפריט
    const prep = (n: PendingHashNote) => ownCards(n).length > 0 || needsAccount(n.customer);
    const readyAll = sendable.filter((n) => !prep(n));
    // סוג הקובץ: של התעודה המוכנה שהונפקה ראשונה (CTO 24.11, 26/P00005: תעודת יצוא מוכנה לא מחכה מאחורי שלב כרטיסים מקומי — כך גם להפך).
    // אין מוכנה: שלב כרטיסי הפריט קודם (של הסוג הוותיק שצריך כרטיסים), ורק כשאין כרטיסי פריט — כרטיסי הלקוח. שלב לקוח שנכשל לא עוצר כרטיסי פריט
    const issuedOrder = (a: PendingHashNote, b: PendingHashNote) => (a.issuedAt || a.date).localeCompare(b.issuedAt || b.date);
    const cardsAll = sendable.filter((n) => ownCards(n).length);
    const lead = readyAll.length ? [...readyAll].sort(issuedOrder)[0] : (cardsAll[0] ?? sendable[0]);
    const pool = readyAll.length ? readyAll : cardsAll.length ? cardsAll : sendable;
    const sameKind = pool.filter((n) => n.foreign === Boolean(lead?.foreign));
    const needCards = sameKind.filter((n) => ownCards(n).length);
    const ready = sameKind.filter((n) => !prep(n));
    notes = sameKind;
    // כל תעודה שמחכה בתור אומרת למה על המסך (לא נשארת בלי הסבר): סוג אחר בקובץ, תעודות מוכנות קודם, או כרטיסי תעודה אחרת שנשלחים קודם
    const note = (n: PendingHashNote, text: string) => {
      const r = checked.find((c) => c.note.id === n.id)?.result;
      if (r && !r.warn.includes(text)) r.warn.push(text);
    };
    for (const n of sendable.filter((x) => !notes.includes(x))) {
      if (ownCards(n).length) continue; // "ממתינה לכרטיס פריט" כבר נאמר עליה
      if (needsAccount(n.customer)) note(n, ACCOUNT_AFTER_READY);
      else note(n, "ממתינה לריצה הבאה: קובץ אחד לכל סוג תעודה (מקומית / חו״ל) — נשלחת מיד אחרי הקודמת");
    }
    if (cardsFirstOn && needCards.length && !ready.length) for (const n of needCards) note(n, "ממתינה: כרטיסי הפריט נשלחים לקליטה לפני התעודות");
    const guard = checked
      .filter((c) => guardText(c.result))
      .map((c) => ({ id: c.note.id, docNo: c.note.docNo, ...c.result, stopped: stopped.has(c.note.id) }));
    if (mode === "live") {
      for (const c of checked) await saveGuard(sql, plantId, c.note.id, c.result);
      const held = guard.filter((g) => g.stopped);
      if (held.length) await sql`update hash_sync set last_error = ${`נעצרו בבדיקה: ${held.map((g) => `${g.docNo} (${g.hard?.[0] ?? g.stop[0]})`).join(", ")}`.slice(0, 400)} where plant_id = ${plantId}`;
      // תעודת יצוא שהמחיר המדויק שלה לא נכנס לשורה 24: נעצרת, והסיבה גם ב־last_report (המסך של האדמין), לא רק על התעודה
      const priceHeld = held.filter((g) => (g.hard ?? []).some((h) => h.startsWith(PRICE_DOES_NOT_FIT))).map((g) => ({ docNo: g.docNo, reason: PRICE_DOES_NOT_FIT, detail: (g.hard ?? []).find((h) => h.startsWith(PRICE_DOES_NOT_FIT))!.slice(0, 300) }));
      await mergeLastReport(sql, plantId, { priceHeld });
      const missing = new Map<string, string[]>();
      for (const g of held) {
        for (const h of g.hard ?? []) {
          if (!h.startsWith(`${MISSING_ITEM}: `)) continue;
          for (const code of h.slice(MISSING_ITEM.length + 2).split(" — ")[0]!.split(", ")) missing.set(code, [...(missing.get(code) ?? []), g.docNo]);
        }
      }
      if (missing.size) await alertMissingItems(sql, plantId, missing);
      // תעודה שנעצרה (מה שאי אפשר לשלוח באמת): משימה לאדמיניסטרציה עם מה לתקן. תעודה שכבר לא נעצרת — המשימה שלה נסגרת (CTO 24.11).
      // פריט חסר בחשבשבת ותעודת יצוא מוחזקת לא פותחים משימה (the owner 25.11 10:17: "תיקון שאני לא צריך להתערב בו בכלל" — alerts_log בלבד,
      // והתעודה יוצאת מעצמה כשהכרטיס קיים / כשהעצירה משתחררת): תעודה שזו כל הסיבה שלה — בלי משימה
      const taskWhy = (c: (typeof checked)[number]) => (c.result.hard?.length ? c.result.hard : c.result.stop).filter((w) => !heldWithoutTask(w));
      const withTask = checked.filter((c) => stopped.has(c.note.id) && taskWhy(c).length);
      await raiseHeldTasks(sql, plantId, withTask.map((c) => ({ id: c.note.id, docNo: c.note.docNo, customer: c.note.customer, why: taskWhy(c).join(" · ") })));
      await closeHeldTasks(sql, plantId, checked.filter((c) => !withTask.includes(c)).map((c) => c.note.id));
    }
    if (mode === "live" && notes.length < sendable.length) await wantHashSync(plantId);
    // הזמנות רכש מחכות לריצה משלהן (PRM אחד לקובץ): מיד אחרי התעודות האלה
    if (mode === "live" && notes.length && (await pendingPurchaseOrders(sql, plantId)).length) await wantHashSync(plantId);
    // כרטיסי פריט קודם (תיקון חירום 23.11, B): מק״ט חדש נשלח בקובץ משלו, בלי התעודה, והתעודה מחכה בתור עד שהכרטיס נמצא בחשבשבת.
    // כשהכרטיס והתעודה היו באותו קובץ, התעודה עם פריט חדש לא נמצאה אחרי הקליטה (M00190 מול M00189 של לקוח ג, באותה אצווה).
    // לא מסמנים "נשלחה" ולא מחליפים מס׳ לקוח: הסוכן בודק שהכרטיסים נקלטו וקורא שוב ל־files, ואז מקבל את התעודות
    if (cardsFirstOn) {
      let cardsStaleAlready = false;
      const cards = missingCards(notes.flatMap((n) => linesOf.get(n.id) ?? []), haveCards, itemSort);
      if (cards.length) {
        const itemin = buildHashItems(cards);
        const heshin = buildHashAccounts([]);
        const wait = notes.map((n) => n.docNo);
        // הדגל ירד ב־pending: בלי הרמה כאן הסוכן שומע רק פעימות עד הריצה השעתית. לכל היותר פעם בעשר דקות, כדי לא להסתובב בכל פנייה
        if (mode === "live") {
          const now = Date.now();
          const prev = await cardsPhaseOf(sql, plantId);
          const { state, raise } = nextCardsPhase(prev, now);
          await mergeLastReport(sql, plantId, { cardsPhase: state });
          if (raise) await wantHashSync(plantId);
          cardsStaleAlready = Boolean(prev?.expired);
        }
        // כבר נכתבה הודעת התקיעה והניסיון החוזר לא הצליח: לא מחזירים את "נשלחו לקליטה" שמטעה
        if (!cardsStaleAlready) await sql`update hash_sync set last_error = ${`${CARDS_SENT_PREFIX} לפני התעודות (${cards.map((c) => c.key).join(", ")}). התעודות ${wait.join(", ")} ממתינות עד שהכרטיסים יאושרו`.slice(0, 400)} where plant_id = ${plantId}`;
        return {
          mode,
          batch: `cards-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "")}`,
          phase: "cards" as const,
          notes: [] as { id: string; docNo: string; hashDocNo: number; customer: string; customerKey: string }[],
          newAccounts: [] as { name: string; key: string }[],
          newItems: cards.map((c) => c.key),
          // הכרטיסים עצמם, לסוכן שכותב אותם ישירות ב־dbo.Items (Add-ItemCards, מגרסה 2026.11.25.2; Masofon2 לא קולט ITEMIN). אותו שם כמו בקובץ:
          // 100 התווים הראשונים, תו אחד = בית אחד ב־1255. סוכן ישן מתעלם ושולח את ITEMIN ל־Masofon2 כמו קודם
          cards: cards.map((c) => ({ key: c.key, name: fit(c.name, 100, "left").trimEnd(), unit: c.unit, sort: c.sortCode })),
          guard,
          files: {
            heshin: { dat: "", prm: heshin.prm },
            itemin: { dat: b64(itemin.dat), prm: itemin.prm },
            // קובץ תנועות ריק (0 בתים) עם ה־PRM התקין, כמו HESHIN / ITEMIN ביום רגיל בלי חדשים
            imovein: { doc: "", prm: buildHashMove([], new Date().toISOString()).prm },
          },
        };
      }
    }
    // כרטיסי לקוח לפני התעודות (accountsFirst): לקוח בלי חשבון בחשבשבת — חדש, או שהמפתח שבכרטיס שלו לא נמצא שם — מקבל HESHIN בקובץ משלו.
    // תעודה של לקוח שכבר יש לו חשבון לא מחכה לכרטיס של לקוח אחר: היא יוצאת עכשיו, והאחרות בריצה הבאה (כמו בכרטיסי הפריט)
    const holdForAccount = async (list: PendingHashNote[], text: string) => {
      for (const n of list) {
        note(n, text);
        const r = checked.find((c) => c.note.id === n.id)?.result;
        if (r) await saveGuard(sql, plantId, n.id, r);
      }
    };
    if (accountsFirstOn) {
      const waiting = notes.filter((n) => needsAccount(n.customer));
      const going = notes.filter((n) => !needsAccount(n.customer));
      if (waiting.length && going.length) {
        await holdForAccount(waiting, "ממתינה לריצה הבאה: כרטיס הלקוח נשלח לקליטה לפני התעודה");
        notes = going;
        await wantHashSync(plantId);
      }
    }
    // לקוחות: מס׳ לקוח מהכרטיס, אחרת החשבון שנמצא בחשבשבת, אחרת חשבון חדש — מפתח אחרי האחרון בטווח
    const names = [...new Set(notes.map((n) => n.customer))];
    const ours = await sql<{ customer_no: string }>`select customer_no from customers where plant_id = ${plantId} and customer_no <> ''`;
    const keyOf = new Map<string, string>();
    const newNames: string[] = [];
    for (const name of names) {
      const own = (cardOf.get(name)?.customer_no ?? "").trim();
      const there = String(found[name] ?? "").trim();
      if (own) keyOf.set(name, own);
      else if (there) keyOf.set(name, there);
      else newNames.push(name);
    }
    const fresh = newNames.length ? nextAccountKeys([...(input.usedKeys ?? []), ...ours.map((r) => r.customer_no)], newNames.length) : [];
    if (fresh === null) throw new Error("אין מפתחות פנויים בטווח 10000–19999");
    newNames.forEach((name, i) => keyOf.set(name, fresh[i]!));
    // חשבון שהמפתח שלו כבר בכרטיס אבל לא בחשבשבת: אותו מפתח, אותו כרטיס, שוב
    // הכרטיס כמו שייכנס לקובץ: מה שארוך נחתך בגבול מילה, עוסק מורשה רק למספר זהות ישראלי (rules/hash-fit; ההערה כבר על התעודות)
    const accounts: HashAccountCard[] = [...newNames, ...names.filter((n) => reopenKey(n))].map((name) => prepareAccount(accountCardOf(name, keyOf.get(name)!)).card);
    const batch = `auto-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "")}`;
    if (mode === "live") {
      // מספר הלקוח נשמר בכרטיס (רק אם עוד ריק — אם בינתיים נרשם מספר, הוא נשאר); לקוח בלי כרטיס מקבל כרטיס
      for (const name of names.filter((n) => !(cardOf.get(n)?.customer_no ?? "").trim())) {
        const key = keyOf.get(name)!;
        const c = cardOf.get(name);
        if (c) await sql`update customers set customer_no = ${key} where id = ${c.id} and customer_no = ''`;
        else await sql`insert into customers (id, plant_id, name, customer_no) values (${crypto.randomUUID()}, ${plantId}, ${name}, ${key}) on conflict (plant_id, name) do nothing`;
      }
    }
    if (accountsFirstOn && accounts.length) {
      // שלב כרטיסי הלקוח: HESHIN לבדו. התעודות לא מסומנות "נשלחה"; הסוכן קורא מחשבשבת שהחשבונות נפתחו, וקורא שוב ל־files.
      // המפתח כבר נשמר בכרטיס, ולכן ריצה חוזרת שולחת את אותו מפתח (missingAccounts) ולא מקצה חדש
      const prev = await cardsPhaseOf(sql, plantId);
      const { state, raise } = nextCardsPhase(prev, Date.now());
      await mergeLastReport(sql, plantId, { cardsPhase: state });
      if (raise) await wantHashSync(plantId);
      await store().set(acctSentKey(plantId), accounts.map((a) => a.key), 2 * 60 * 60).catch(() => undefined);
      // GOLD FLOW Server opens the same accounts itself (Hashavshevet part "accounts", hash-account.server.ts): Masofon2's HESHIN import
      // has failed since 24.11 ("Heshin.prm קובץ לא קיים"). Each card's customer is queued with its key; the server writes it, checks
      // tax id / name / key again, and the notes go once the agent finds the account
      if (mode === "live") {
        const { queueAccountKey } = await import("@/lib/mes/hash-account.server");
        for (const a of accounts) {
          const id = cardOf.get(a.name)?.id ?? (await sql<{ id: string }>`select id from customers where plant_id = ${plantId} and name = ${a.name} limit 1`)[0]?.id;
          if (id) await queueAccountKey(sql, plantId, id, a.key).catch((e) => console.warn("[hash-account] queue key failed:", (e as Error).message));
        }
      }
      await holdForAccount(notes, "ממתינה: כרטיס הלקוח נשלח לקליטה לפני התעודה");
      if (!prev?.expired) {
        await sql`update hash_sync set last_error = ${`${ACCOUNTS_SENT_PREFIX} לפני התעודות (${accounts.map((a) => a.key).join(", ")}). התעודות ${notes.map((n) => n.docNo).join(", ")} ממתינות עד שהחשבונות יאושרו`.slice(0, 400)} where plant_id = ${plantId}`;
      }
      return {
        mode,
        batch: `accounts-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "")}`,
        phase: "accounts" as const,
        notes: [] as { id: string; docNo: string; hashDocNo: number; customer: string; customerKey: string }[],
        newAccounts: accounts.map((a) => ({ name: a.name, key: a.key })),
        newItems: [] as string[],
        guard,
        files: {
          heshin: (() => {
            const h = buildHashAccounts(accounts);
            return { dat: b64(h.dat), prm: h.prm };
          })(),
          itemin: { dat: "", prm: buildHashItems([]).prm },
          imovein: { doc: "", prm: buildHashMove([], new Date().toISOString()).prm },
        },
      };
    }
    // יצאנו משלבי הכרטיסים: אין עוד מה לחכות לו
    if (mode === "live") await mergeLastReport(sql, plantId, { cardsPhase: undefined });
    // תנועות: מספר הלקוח שהוחלט (גם ב־dry, כשלא נשמר)
    const lines: HashLine[] = notes.flatMap((n) => (linesOf.get(n.id) ?? []).map((l) => ({ ...l, customerKey: keyOf.get(n.customer) ?? l.customerKey })));
    // פריטים: מק״ט שאין לו כרטיס בחשבשבת — כרטיס חדש ב־ITEMIN. כשהקליטה פותחת פריטים בעצמה (itemsAutoOpen) ITEMIN ריק, והפריטים
    // החדשים חוזרים לסוכן עם השם והיחידה שבשורה, לבדיקה אחרי הקליטה
    const items: HashItemCard[] = autoOpen ? [] : missingCards(lines, haveCards, itemSort);
    const autoOpenItems: AutoOpenItem[] = [];
    if (autoOpen) {
      for (const n of notes) {
        for (const l of linesOf.get(n.id) ?? []) {
          const key = l.itemCode.trim();
          if (!key || haveCards.has(key.toLowerCase()) || l.hashCard === "missing") continue;
          const known = autoOpenItems.find((i) => i.key.toLowerCase() === key.toLowerCase());
          if (known) {
            if (!known.notes.includes(n.id)) known.notes.push(n.id);
            continue;
          }
          autoOpenItems.push({ key, name: l.itemName.trim().slice(0, 100).trim(), unit: MOVE_UNIT, notes: [n.id] });
        }
      }
    }
    if (mode === "live" && notes.length) {
      const marked = await markNotesSent(sql, plantId, notes.map((n) => n.id), batch);
      // תעודה שבוטלה (או נשלחה) מאז שנקראה: לא שולחים את הקובץ הזה בכלל — הכל חוזר, והסבב הבא בונה בלעדיה
      if (marked.length !== notes.length) {
        const gone = notes.filter((n) => !marked.includes(n.id)).map((n) => n.docNo);
        throw new Error(`${NOTE_CHANGED} ${gone.join(", ")}`);
      }
      for (const n of notes) await logDeliveryEvent(plantId, n.id, "חשבשבת", `נשלחה לקליטה אוטומטית (${batch}), לקוח ${keyOf.get(n.customer)}`, BY, sql);
      const going = new Set(notes.map((n) => n.id));
      for (const p of priced.filter((x) => going.has(x.id))) await logDeliveryEvent(plantId, p.id, "חשבשבת", `מחיר מההזמנה בחשבשבת — ${p.text}`, BY, sql);
      for (const n of notes) {
        const rate = rateOf(n.currency, n.date);
        if (rate) await logDeliveryEvent(plantId, n.id, "חשבשבת", `שער ${rate.rate} מבנק ישראל (${fmtDate(rate.date)})`, BY, sql);
        // מחיר ארוך בתעודה בשקלים נכתב ב־3 ספרות בלי הנחה (hashavshevet.ts localSale): ההפרש בסכום נרשם, כדי שיהיה אפשר לתקן בחשבשבת
        const loss = localPriceLossText(linesOf.get(n.id) ?? []);
        if (loss) await logDeliveryEvent(plantId, n.id, "חשבשבת", loss.slice(0, 900), BY, sql);
        // שורה שיצאה במחיר 0 (גם אחרי המחיר מההזמנה בחשבשבת): משימת המחיר של ההזמנה נשארת פתוחה — לתקן גם בחשבשבת (CTO 24.11)
        const zero = (linesOf.get(n.id) ?? []).filter((l) => !(l.price > 0) && l.priceMissing !== false).map((l) => l.jobNo);
        if (zero.length) await markSentAtZero(sql, plantId, n.id, n.docNo, zero);
      }
    }
    const heshin = buildHashAccounts(accounts);
    const itemin = buildHashItems(items);
    const imovein = lines.length ? buildHashMove(lines, new Date().toISOString()) : { doc: "", prm: "" };
    return {
      mode,
      batch,
      phase: "notes" as const,
      notes: notes.map((n) => ({ id: n.id, docNo: n.docNo, hashDocNo: hashDocNumber(n.docNo), customer: n.customer, customerKey: keyOf.get(n.customer) ?? "" })),
      newAccounts: accounts.map((a) => ({ name: a.name, key: a.key })),
      newItems: items.map((i) => i.key),
      autoOpenItems,
      guard,
      files: {
        heshin: { dat: b64(heshin.dat), prm: heshin.prm },
        itemin: { dat: b64(itemin.dat), prm: itemin.prm },
        imovein: { doc: b64(imovein.doc), prm: imovein.prm },
      },
    };
  });
}

/**
 * רישום אחד לכל פריט חסר בחשבשבת (CTO 25.11): שורה ב־alerts_log (source hash, kind missing-item, ref המק״ט, project המפעל), פעם אחת לכל מק״ט.
 * בלי משימה לבעלים (the owner 25.11 10:17: "תיקון שאני לא צריך להתערב בו בכלל"). בלי alerts_log (מיגרציה 0305 עוד לא רצה) — לא נרשם כלום
 */
async function alertMissingItems(sql: Sql, plantId: string, missing: Map<string, string[]>): Promise<void> {
  if (!(await sql<{ t: string | null }>`select to_regclass('alerts_log')::text as t`)[0]?.t) return;
  const codes = [...missing.keys()].sort();
  const seen = new Set((await sql<{ ref: string }>`select ref from alerts_log where source = 'hash' and kind = 'missing-item' and project = ${plantId} and ref in (select jsonb_array_elements_text(${JSON.stringify(codes)}::jsonb))`).map((r) => r.ref));
  const now = new Date().toISOString();
  for (const code of codes.filter((c) => !seen.has(c))) {
    await sql`
      insert into alerts_log (id, source, kind, action, ref, title, level, project, received_at, notified_at)
      values (${crypto.randomUUID()}, 'hash', 'missing-item', 'held', ${code}, ${`${MISSING_ITEM}: ${code} (${missing.get(code)!.join(", ")})`.slice(0, 300)}, 'warning', ${plantId}, ${now}::timestamptz, ${now}::timestamptz)
    `;
  }
}

/** משימה לתעודה שנעצרה לפני השליחה: אחת לתעודה (tasks.rule_id hash-held:<id>), לאדמיניסטרציה, נסגרת כשהתעודה כבר לא נעצרת */
export const HELD_TASK_KIND = "hash_held";
const heldRule = (id: string) => `hash-held:${id}`;
/**
 * סיבות עצירה שלא פותחות משימה: פריט חסר בחשבשבת (גם "סומן בהזמנה: לא לפתוח כרטיס") — alerts_log בלבד, בלי משימה (the owner 25.11 10:17), ותעודת
 * יצוא מוחזקת (EXPORT_HELD, מתג HASH_EXPORT_SEND ולא תיקון בתעודה)
 */
const heldWithoutTask = (why: string) => why.startsWith(`${MISSING_ITEM}: `) || why === EXPORT_HELD;

async function raiseHeldTasks(sql: Sql, plantId: string, held: { id: string; docNo: string; customer: string; why: string }[]): Promise<void> {
  const today = israelYmd();
  for (const h of held) {
    const text = `${h.why}\nאחרי התיקון התעודה יוצאת בריצה הבאה, והמשימה נסגרת מעצמה.`.slice(0, 2000);
    const open = (await sql<{ id: string; description: string }>`select id, description from tasks where plant_id = ${plantId} and rule_id = ${heldRule(h.id)} and status <> 'done' limit 1`)[0];
    if (open) {
      if (open.description !== text) await sql`update tasks set description = ${text}, updated_at = now() where id = ${open.id}`;
      continue;
    }
    await sql`
      insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, rule_id, kind, customer, delivery_id)
      values (${crypto.randomUUID()}, ${plantId}, ${`תעודה ${h.docNo} לא נשלחה לחשבשבת`}, ${text}, 'todo', 'high', 'admin', ${today}::date, ${today}::date,
              ${heldRule(h.id)}, ${HELD_TASK_KIND}, ${h.customer}, ${h.id})
    `;
  }
}

async function closeHeldTasks(sql: Sql, plantId: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  await sql`
    update tasks set status = 'done', done_at = now(), updated_at = now()
    where plant_id = ${plantId} and status <> 'done' and kind = ${HELD_TASK_KIND}
      and rule_id in (select 'hash-held:' || x from jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) x)
  `;
}

/** מה הבדיקה מצאה נשמר על התעודה; נרשם ביומן רק כשזה השתנה, כי תעודה שנעצרה נבדקת בכל ריצה */
async function saveGuard(sql: Sql, plantId: string, id: string, result: GuardResult): Promise<void> {
  const text = guardText(result).slice(0, 1000);
  const changed = await sql<{ id: string }>`update deliveries set hash_guard = ${text} where plant_id = ${plantId} and id = ${id} and hash_guard <> ${text} returning id`;
  if (changed.length && text) await logDeliveryEvent(plantId, id, "חשבשבת", `בדיקה לפני שליחה: ${text}`, BY, sql);
}

/** errLog: הטקסט של יומן Masofon2 (goldflow.bat*.err) שהסוכן קרא אחרי הקליטה; על התעודה שנכשלה הוא נשמר כסיבה (hash_error) וביומן */
export type HashReportResult = { id: string; stockId?: number; documentId?: number; error?: string; errLog?: string; doc?: HashImportedDoc };

/** מה נקלט: "נקלטה" עם מזהה המסמך בחשבשבת וסוגו (10 ת.מ. סוכן / 135 ת.מ. יצוא סוכן), או "נכשלה" והסיבה */
export async function applyHashReport(plantId: string, mode: HashSyncMode, input: { batch?: string; errLog?: string; results?: HashReportResult[]; diag?: unknown; error?: unknown; run?: unknown }) {
  const sql = await getSql();
  const results = (input.results ?? []).slice(0, 500);
  let imported = 0;
  let failed = 0;
  const mismatches: string[] = [];
  if (mode === "live") {
    for (const r of results) {
      const id = String(r.id ?? "");
      if (!id) continue;
      if (Number(r.stockId) > 0) {
        const done = await sql<{ id: string }>`
          update deliveries set hash_status = 'imported', hash_doc_id = ${Math.trunc(Number(r.stockId))}, hash_doc_type = ${Math.trunc(Number(r.documentId) || 0) || null},
            hash_error = '', hash_imported_at = now()
          where plant_id = ${plantId} and id = ${id} returning id
        `;
        if (done.length) {
          imported++;
          await logDeliveryEvent(plantId, id, "חשבשבת", `נקלטה בחשבשבת (מזהה ${Math.trunc(Number(r.stockId))}, מסמך ${Math.trunc(Number(r.documentId) || 0)})`, BY);
          // הבדיקה אחרי הקליטה: סקריפט ישן לא שולח את המסמך, ואז לא נבדק
          if (r.doc) {
            // מה שנשלח באמת: אחרי התיקונים (שורה שפוצלה נספרת יחד, שורה שנמסרה 0 לא נשלחה) — rules/hash-fit
            const found = compareImported(prepareNote(await hashLinesFor(sql, plantId, id)).lines, r.doc);
            const text = found.join(" · ").slice(0, 1000);
            await sql`update deliveries set hash_check = ${text || "ok"} where plant_id = ${plantId} and id = ${id}`;
            if (text) {
              const docNo = (await sql<{ doc_no: string }>`select doc_no from deliveries where plant_id = ${plantId} and id = ${id}`)[0]?.doc_no ?? id;
              mismatches.push(`${docNo}: ${found[0]}`);
              await logDeliveryEvent(plantId, id, "חשבשבת", `הבדיקה אחרי הקליטה מצאה הבדל: ${text}`, BY);
            }
          }
        }
      } else {
        // הסיבה האמיתית מיומן Masofon2 (של התעודה, ובלי — של האצווה); בלי יומן: מה שהסוכן אמר, כמו קודם
        const raw = String(r.errLog ?? input.errLog ?? "");
        // יומן שאומר במפורש מה חסר (hotfix-2): הסיבה האמיתית במקום "לא נמצאה"
        const found = masofonFindings(raw);
        const base = missingPrm(found)
          ? `חשבשבת לא קלטה: קובץ לא קיים (PRM) בשלב ${(["heshin", "itemin", "imovein", "other"] as const).filter((st) => found.missingFileBy[st].length).map((st) => (st === "other" ? "?" : st.toUpperCase())).join(" + ")}`
          : found.missingItem.length
            ? "חשבשבת לא קלטה: מפתח פריט לא מופיע בבסיס הנתונים"
            : found.vatFlag.length
              ? "חשבשבת לא קלטה: שדה פטור ממעמ שגוי"
              : String(r.error ?? "לא נמצא בחשבשבת אחרי הקליטה");
        const why = (raw.trim() ? failureWhy(base, raw) : base).slice(0, 1200);
        const done = await sql<{ id: string }>`update deliveries set hash_status = 'failed', hash_error = ${why} where plant_id = ${plantId} and id = ${id} returning id`;
        if (done.length) {
          failed++;
          await logDeliveryEvent(plantId, id, "חשבשבת", `הקליטה בחשבשבת נכשלה: ${why}`.slice(0, 480), BY);
          // incidents (the owner 10.12.2026): one per plant, the count rises per failed note
          await incident({ plantId, area: "hash", kind: "export-note", severity: "high", key: "hash:export-note", message: `תעודת משלוח לא נקלטה בחשבשבת: ${base}`, detail: { why }, fixHint: "מסך חשבשבת ← תעודות שנכשלו: תקנו את הסיבה ושלחו שוב" });
        }
      }
    }
  }
  const diag = cleanDiag(input.diag);
  const run = cleanRun(input.run);
  // בדיקת המוכנות האחרונה נשארת גם אחרי דיווח של ריצה (היא לא שייכת לריצה)
  let check: unknown;
  try {
    check = (JSON.parse((await sql<{ last_report: string }>`select last_report from hash_sync where plant_id = ${plantId}`)[0]?.last_report || "{}") as Record<string, unknown>).check;
  } catch {
    check = undefined;
  }
  const report = { batch: String(input.batch ?? ""), at: new Date().toISOString(), imported, failed, mode, ...(diag ? { diag } : {}), ...(run ? { run } : {}), ...(check ? { check } : {}) };
  // תקלה של הריצה כולה (קובץ ההפעלה לא הסתיים בזמן, לא רץ): נשמרת כ־last_error יחד עם הדיווח, ולא נמחקת בגללו
  const problem = typeof input.error === "string" ? input.error.trim() : "";
  const lastError = [problem, mismatches.length ? `הבדל אחרי הקליטה: ${mismatches.join(", ")}` : ""].filter(Boolean).join(" · ").slice(0, 400);
  await sql`update hash_sync set last_report = ${JSON.stringify(report)}, last_error = ${lastError} where plant_id = ${plantId}`;
  return report;
}

/** הדיווח של hash-backup.ps1, למסך הגיבוי של הבעלים */
export async function saveHashBackup(plantId: string, input: Record<string, unknown>): Promise<void> {
  const test = input.restoreTest as { at?: unknown; ok?: unknown; note?: unknown } | null | undefined;
  const copy = input.secondCopy as Record<string, unknown> | null | undefined;
  const report: HashBackupReport = {
    at: new Date().toISOString(),
    computer: String(input.computer ?? "").slice(0, 80),
    file: String(input.file ?? "").slice(0, 200),
    bytes: Number(input.bytes) || 0,
    seconds: Number(input.seconds) || 0,
    kept: Number(input.kept) || 0,
    totalBytes: Number(input.totalBytes) || 0,
    freeBytes: Number(input.freeBytes) || 0,
    error: String(input.error ?? "").slice(0, 400),
    restoreTest: test?.at ? { at: String(test.at), ok: test.ok === true, note: String(test.note ?? "").slice(0, 400) } : null,
    secondCopy: copy?.at
      ? {
          at: String(copy.at),
          computer: String(copy.computer ?? "").slice(0, 80),
          file: String(copy.file ?? "").slice(0, 200),
          kept: Number(copy.kept) || 0,
          totalBytes: Number(copy.totalBytes) || 0,
          freeBytes: Number(copy.freeBytes) || 0,
          error: String(copy.error ?? "").slice(0, 400),
        }
      : null,
  };
  const sql = await getSql();
  await sql`update hash_sync set last_backup = ${JSON.stringify(report)} where plant_id = ${plantId}`;
}

/** משימה אחת למשרד כשחשבשבת לא מוצאת קובץ PRM: אותה משימה פתוחה לא נפתחת שוב (גם לא ביום אחר, עד שנסגרה) */
export const MISSING_PRM_TITLE = "חשבשבת לא מוצאת קובץ PRM";
export async function raiseMissingPrmAlert(sql: Sql, plantId: string, detail: string): Promise<boolean> {
  const open = await sql`select 1 from tasks where plant_id = ${plantId} and title = ${MISSING_PRM_TITLE} and status <> 'done' limit 1`;
  if (open.length) return false;
  const today = israelYmd();
  const about = `${detail}. Masofon2 כתבה ביומן השגיאות (C:\\hash\\rep\\Err\\goldflow.bat*.err) שקובץ לא קיים. בדקו שב־\\\\main_server\\hash\\rep\\goldflow יש HESHIN.PRM, ITEMIN.PRM ו־IMOVEIN.PRM, ושב־goldflow.bat הנתיבים מלאים.`.slice(0, 900);
  await sql`
    insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date)
    values (${crypto.randomUUID()}, ${plantId}, ${MISSING_PRM_TITLE}, ${about}, 'todo', 'high', 'admin', ${today}::date, ${today}::date)
  `;
  return true;
}

/** מצב שלב הכרטיסים האחרון (hash-cards-retry.ts), מתוך last_report */
async function cardsPhaseOf(sql: Sql, plantId: string): Promise<CardsPhaseState | null> {
  const row = (await sql<{ last_report: string }>`select last_report from hash_sync where plant_id = ${plantId}`)[0];
  try {
    return readCardsPhase((JSON.parse(row?.last_report || "{}") as Record<string, unknown>).cardsPhase);
  } catch {
    return null;
  }
}

/** שלב כרטיסים שלא בא אחריו דיווח תוך 15 דקות: הסיבה על המסך במקום טקסט "כרטיסים נשלחו" ישן. נקרא בכל פנייה של הסוכן (כבר עם כתיבה למסד) */
export async function expireStaleCards(sql: Sql, plantId: string, now = Date.now()): Promise<boolean> {
  const state = await cardsPhaseOf(sql, plantId);
  if (!cardsStale(state, now)) return false;
  // רק הודעת "כרטיסים נשלחו" (פריט או לקוח) מוחלפת; שגיאה שהסוכן דיווח (או כל טקסט אחר) נשארת כמו שהיא
  const replaced = await sql<{ plant_id: string }>`
    update hash_sync set last_error = case when last_error like ${`${ACCOUNTS_SENT_PREFIX}%`} then ${ACCOUNTS_STALE_TEXT} else ${CARDS_STALE_TEXT} end
    where plant_id = ${plantId} and (last_error like ${`${CARDS_SENT_PREFIX}%`} or last_error like ${`${ACCOUNTS_SENT_PREFIX}%`}) returning plant_id`;
  if (!replaced.length) return false;
  await mergeLastReport(sql, plantId, { cardsPhase: { ...state!, expired: true } });
  return true;
}

/** שדה אחד ב־last_report (בלי עמודה חדשה), בלי לגעת בשאר; לא כותב כשלא השתנה */
export async function mergeLastReport(sql: Sql, plantId: string, patch: Record<string, unknown>): Promise<void> {
  const row = (await sql<{ last_report: string }>`select last_report from hash_sync where plant_id = ${plantId}`)[0];
  let kept: Record<string, unknown> = {};
  try {
    kept = JSON.parse(row?.last_report || "{}") as Record<string, unknown>;
  } catch {
    kept = {};
  }
  if (Object.entries(patch).every(([k, v]) => JSON.stringify(kept[k] ?? (Array.isArray(v) ? [] : undefined)) === JSON.stringify(v))) return;
  await sql`update hash_sync set last_report = ${JSON.stringify({ ...kept, ...patch })} where plant_id = ${plantId}`;
}

/** האבחון נשמר בתוך last_report (בלי עמודה חדשה): דיווח הבא של ריצה מחליף אותו בשלו */
export async function saveHashDiag(sql: Sql, plantId: string, diag: HashDiag): Promise<void> {
  const row = (await sql<{ last_report: string }>`select last_report from hash_sync where plant_id = ${plantId}`)[0];
  let kept: Record<string, unknown> = {};
  try {
    kept = JSON.parse(row?.last_report || "{}") as Record<string, unknown>;
  } catch {
    kept = {};
  }
  await sql`update hash_sync set last_report = ${JSON.stringify({ ...kept, diag })} where plant_id = ${plantId}`;
}

export async function handleHashSync(request: Request, action: string): Promise<Response> {
  const sync = await syncFrom(request);
  if (!sync) return json({ error: "unauthorized" }, 401);
  if (request.method !== "POST") return json({ error: "method" }, 405);
  let input: Record<string, unknown> = {};
  try {
    input = (await request.json()) as Record<string, unknown>;
  } catch {
    input = {};
  }
  const sql = await getSql();
  const computer = String(input.computer ?? "").slice(0, 80);
  await sql`update hash_sync set last_seen = now(), computer = case when ${computer} <> '' then ${computer} else computer end where plant_id = ${sync.plant_id}`;
  try {
    // הסוכן פנה, אבל שלב הכרטיסים האחרון לא נסגר בדיווח: ההודעה הישנה ("נשלחו לקליטה") כבר לא נכונה
    if (sync.mode === "live") await expireStaleCards(sql, sync.plant_id);
    if (action === "hello") return json({ mode: sync.mode });
    // הגיבוי רץ גם כשהקליטה כבויה
    if (action === "backup") {
      await saveHashBackup(sync.plant_id, input);
      return json({ ok: true });
    }
    // בדיקת המוכנות (hash-sync.ps1 -Check) נשמרת גם כשהקליטה כבויה: בודקים את השרת לפני שמדליקים
    if (action === "check") {
      const check = cleanCheck(input.rows, new Date().toISOString());
      if (check) await mergeLastReport(sql, sync.plant_id, { check });
      const diag = cleanDiag(input.diag);
      if (diag) await saveHashDiag(sql, sync.plant_id, diag);
      return json({ ok: Boolean(check), mode: sync.mode });
    }
    if (sync.mode === "off") return json({ mode: "off", skipped: true });
    // קליטת ניסיון (hash-sync.ps1 -Probe): שלושה קבצים ריקים עם ה־PRM התקין. Masofon2 רצה עליהם בשרת ושום מסמך או כרטיס לא נוצר; כאן לא משתנה כלום
    if (action === "probe") {
      return json({
        mode: sync.mode,
        files: {
          heshin: { dat: "", prm: buildHashAccounts([]).prm },
          itemin: { dat: "", prm: buildHashItems([]).prm },
          imovein: { doc: "", prm: buildHashMove([], new Date().toISOString()).prm },
        },
      });
    }
    if (action === "pending") {
      // הדגל יורד לפני שהממתינות נלקחות — תעודה שתונפק מעכשיו מרימה אותו שוב
      await hashSyncTaken(sync.plant_id);
      const notes = await pendingHashNotes(sql, sync.plant_id);
      // הזמנות רכש (מודול): ריצה משלהן אחרי התעודות. הצלצול לריצה הבאה — רק כשתעודות באמת נשלחו (buildHashFiles), לא כאן:
      // תעודה שנעצרה נשארת ממתינה בכל ריצה, וצלצול כאן היה מריץ את הסוכן כל דקה. בלי תעודות לשליחה הסוכן שולח את ההזמנות באותה ריצה
      return json({ mode: sync.mode, notes, orders: await pendingPurchaseOrders(sql, sync.plant_id) });
    }
    if (action === "files") return json(await buildHashFiles(sync.plant_id, sync.mode, input as HashFilesInput));
    if (action === "po-files" || action === "po-report") return json(await purchaseHashAction(sql, sync.plant_id, sync.mode, action, input));
    if (action === "report") return json(await applyHashReport(sync.plant_id, sync.mode, input as { batch?: string; errLog?: string; results?: HashReportResult[]; diag?: unknown; error?: unknown; run?: unknown }));
    if (action === "error") {
      const text = (await withServerError(sql, sync.plant_id, String(input.error ?? ""))).slice(0, 400);
      await sql`update hash_sync set last_error = ${text} where plant_id = ${sync.plant_id}`;
      // the agent on the Hashavshevet computer reported a failed run ("continue" is not a failure)
      if (String(input.kind ?? "") !== "continue" && text.trim())
        await incident({ plantId: sync.plant_id, area: "hash", kind: "agent-error", severity: "high", key: `hash:agent-error:${String(input.kind ?? "error").slice(0, 30)}`, message: `סוכן חשבשבת דיווח על תקלה: ${text}`, detail: { kind: String(input.kind ?? "") }, fixHint: "בדקו את המחשב של חשבשבת ואת היומן של hash-sync" });
      // שלב כרטיסי לקוח שנכשל: אותם מפתחות לא נשלחים שוב שעה (בלי זה כל ריצה שלחה אותם שוב לקליטה, כל דקה)
      if (String(input.kind ?? "") === "accounts-failed") {
        const sent = ((await store().get<string[]>(acctSentKey(sync.plant_id)).catch(() => null)) ?? []).map(String);
        const keys = failedAccountKeys(String(input.error ?? ""), sent);
        if (keys.length) await store().set(acctFailedKey(sync.plant_id), { keys, until: Date.now() + ACCOUNTS_FAILED_BACKOFF_MS }, ACCOUNTS_FAILED_BACKOFF_MS / 1000 + 60).catch(() => undefined);
      }
      // "missing PRM" (hotfix-2): הסוכן ראה ביומן Masofon2 שקובץ ה־PRM לא נמצא — משימה אחת למשרד, לא בכל ריצה
      const raised = String(input.kind ?? "") === "missing-prm" ? await raiseMissingPrmAlert(sql, sync.plant_id, text) : false;
      const diag = cleanDiag(input.diag);
      if (diag) await saveHashDiag(sql, sync.plant_id, diag);
      // הריצה האחרונה של קובץ ההפעלה (שלב, שניות, קוד יציאה, נעצרה בזמן): גם כשהריצה נעצרה בלי דיווח על תעודות
      const run = cleanRun(input.run);
      if (run) await mergeLastReport(sql, sync.plant_id, { run });
      // "continue": שלב נקלט ולא נשאר זמן לבא אחריו — הריצה הבאה מיד, לא בשעתית
      if (String(input.kind ?? "") === "continue" && sync.mode === "live") await wantHashSync(sync.plant_id);
      return json({ ok: true, raised });
    }
    return json({ error: "action" }, 404);
  } catch (error) {
    const message = error instanceof Error ? error.message : "error";
    // הסיבה נשמרת גם בצד (last_report.serverError) ונכתבת ליומן של Vercel: הסוכן מקבל רק "(500) Internal Server Error" ומדווח אותו
    // ב־error, וזה היה דורס את הסיבה האמיתית ב־last_error (the owner 13.12, M00441: "The remote server returned an error: (500)" בלי שום סיבה)
    console.error(`[hash-sync] ${action} failed:`, error);
    await sql`update hash_sync set last_error = ${message.slice(0, 400)} where plant_id = ${sync.plant_id}`;
    try {
      await mergeLastReport(sql, sync.plant_id, { serverError: { at: new Date().toISOString(), action, message: message.slice(0, 400) } });
    } catch {
      // הדיווח על התקלה לא מפיל את התשובה
    }
    await incident({ plantId: sync.plant_id, area: "hash", kind: "handler-error", severity: "high", key: `hash:handler:${action}`, message: `תקלה בטיפול בבקשה של סוכן חשבשבת (${action}): ${message}`, detail: { action, error } });
    return json({ error: message }, 500);
  }
}

/** כמה זמן אחרי תקלה בשרת דיווח "(500)" של הסוכן נחשב לאותה תקלה */
export const SERVER_ERROR_WINDOW_MS = 15 * 60_000;

/**
 * שגיאת HTTP 5xx שהסוכן מדווח היא התשובה של השרת עצמו, בלי הסיבה: כשהשרת נכשל לאחרונה, last_error מקבל את הסיבה שלו
 * (ואת הטקסט של הסוכן אחריה), ולא רק "(500) Internal Server Error"
 */
async function withServerError(sql: Sql, plantId: string, text: string): Promise<string> {
  if (!/\(5\d\d\)/.test(text)) return text;
  const row = (await sql<{ last_report: string }>`select last_report from hash_sync where plant_id = ${plantId}`)[0];
  let found: { at?: string; action?: string; message?: string } | undefined;
  try {
    found = (JSON.parse(row?.last_report || "{}") as { serverError?: typeof found }).serverError;
  } catch {
    found = undefined;
  }
  const at = Date.parse(found?.at ?? "");
  if (!found?.message || !Number.isFinite(at) || Date.now() - at > SERVER_ERROR_WINDOW_MS) return text;
  return `תקלה בשרת GOLD FLOW (${found.action ?? ""}): ${found.message} · ${text}`;
}
