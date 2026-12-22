/**
 * חתימה על תעודות משלוח בוואטסאפ, ללקוחות (הבעלים 2.12; docs/specs/whatsapp-sign.md, אושר ע״י ה־CTO 2.12). כאן רק הכללים, בלי מסד:
 * המספר, שעות השקט, האיחוד בהנפקה, נוסח ההודעה, כמות חלקית והסיבות שלה, ומגבלות הקצב.
 */
/** הקישור פעיל 72 שעות כברירת מחדל, כמו קישור המייל (ה־CTO 2.12) */
export const LINK_HOURS_DEFAULT = 72;
/** בדף: תעודות פתוחות של הלקוח, לא יותר מ־50, ולא ישנות מ־60 יום */
export const PAGE_MAX_NOTES = 50;
export const PAGE_MAX_DAYS = 60;
/** חתימה אחת על כמה תעודות: כמו במחסן (rules/sign-many MAX_SIGN_NOTES) */
export const SIGN_MAX_NOTES = 20;
/** בהודעה: עד 5 מספרי תעודות, ואחריהם "ועוד N" */
export const MESSAGE_MAX_NOS = 5;
/** שליחה חוזרת מהמשרד לאותו חותם: לא יותר מפעם ב־10 דקות */
export const RESEND_MINUTES = 10;

/** מגבלות קצב, לשעה (חוץ מטוקנים שגויים: ל־10 דקות) */
export const RATE = { viewPerHour: 60, signPerHour: 10, badPer10Min: 20 } as const;

/** סיבות לכמות חלקית בדף הלקוח */
export const WA_REASONS = ["short", "damaged", "refused"] as const;
export type WaReason = (typeof WA_REASONS)[number];
export const isWaReason = (v: unknown): v is WaReason => typeof v === "string" && (WA_REASONS as readonly string[]).includes(v);
/** אותן סיבות כמו פער אצל הנהג (driver-app.server GAP_REASONS) */
export const GAP_REASON: Record<WaReason, string> = { short: "חסר בסחורה", damaged: "פגום", refused: "הלקוח החזיר" };
/** ובמסירה חלקית של LOGIX (rules/logix-partial PARTIAL_REASONS) */
export const PARTIAL_REASON: Record<WaReason, string> = { short: "הלקוח קיבל פחות", damaged: "פגום", refused: "הלקוח החזיר" };

/** נייד ישראלי בצורה 9725XXXXXXXX, או null. אותו נרמול כמו israeliMobile של הוואטסאפ (בדיקת DB משווה ביניהם) */
export function waMobile(input: unknown): string | null {
  let d = String(input ?? "").replace(/[\s\-().]/g, "");
  if (d.startsWith("+")) d = d.slice(1);
  if (!/^\d+$/.test(d)) return null;
  if (d.startsWith("00972")) d = d.slice(2);
  if (/^05\d{8}$/.test(d)) d = `972${d.slice(1)}`;
  return /^9725\d{8}$/.test(d) ? d : null;
}
/** קישור wa.me לנייד ישראלי, או null כשזה לא נייד (קווי, 00972 בלי נייד, זבל). לא מנחשים: הקידומת 972 רק דרך waMobile */
export const waMeUrl = (input: unknown): string | null => {
  const mobile = waMobile(input);
  return mobile ? `https://wa.me/${mobile}` : null;
};
/** הצ׳אט של הוואטסאפ, כמו שה־worker מצפה */
export const waChat = (mobile: string) => `${mobile}@c.us`;
/** 4 הספרות האחרונות — רק אותן שומרים ומציגים */
export const phoneTail = (phone: string) => phone.replace(/\D/g, "").slice(-4);
export const maskedPhone = (tail: string) => (tail ? `•••• ${tail}` : "");

function israelParts(at: Date): { day: number; hm: string } {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return { day, hm: `${get("hour")}:${get("minute")}` };
}

/** "HH:MM" תקין */
export const isHm = (v: unknown): v is string => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

/**
 * שעות שקט לשליחה אוטומטית ללקוח: בלילה (from–to, גם דרך חצות), ובשבת — משישי 15:00 עד מוצאי שבת 20:00 (שעון ישראל).
 * שליחה מהמשרד יוצאת מיד, והמסך שואל קודם בתוך שעות השקט.
 */
export function inQuiet(at: Date, from: string, to: string): boolean {
  const { day, hm } = israelParts(at);
  if ((day === 5 && hm >= "15:00") || (day === 6 && hm < "20:00")) return true;
  if (!isHm(from) || !isHm(to) || from === to) return false;
  return from < to ? hm >= from && hm < to : hm >= from || hm < to;
}

/** האיחוד בהנפקה: שולחים כשעברו batchMinutes מההנפקה האחרונה של הלקוח */
export function batchDue(lastIssuedAt: Date, now: Date, batchMinutes: number): boolean {
  return now.getTime() - lastIssuedAt.getTime() >= Math.max(0, batchMinutes) * 60_000;
}

/** תאריך ושעה בישראל, לנוסח ההודעה: 05.12 10:42 */
export function israelShort(at: Date): string {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${g("day")}.${g("month")} ${g("hour")}:${g("minute")}`;
}

/**
 * נוסח ההודעה ללקוח (עברית או אנגלית, לפי שפת התעודות). זו הודעת וואטסאפ, לא טקסט מסך, ולכן לא ב־t().
 * בלי מחירים ובלי כמויות. docNos — מספרי התעודות כפי שמוצגים (אחרי docLabel: M00231/26)
 */
export function messageText(o: { lang: "he" | "en"; signer: string; customer: string; docNos: string[]; url: string; expires: Date }): string {
  const nos = o.docNos;
  const shown = nos.slice(0, MESSAGE_MAX_NOS).join(" · ");
  const more = nos.length - MESSAGE_MAX_NOS;
  const until = israelShort(o.expires);
  if (o.lang === "en") {
    return [
      "Gold Letter · delivery notes to sign",
      `Hello ${o.signer}, ${nos.length === 1 ? "1 delivery note is" : `${nos.length} delivery notes are`} waiting for your signature for ${o.customer}:`,
      `${shown}${more > 0 ? ` and ${more} more` : ""}`,
      "To view and sign (one signature can cover them all):",
      o.url,
      `The link is valid until ${until}. Didn't ask for this? You can ignore it.`,
    ].join("\n");
  }
  return [
    "אות הזהב · תעודות משלוח לחתימה",
    `שלום ${o.signer}, ${nos.length === 1 ? "ממתינה לחתימתך תעודה אחת" : `ממתינות לחתימתך ${nos.length} תעודות`} של ${o.customer}:`,
    `${shown}${more > 0 ? ` ועוד ${more}` : ""}`,
    "לצפייה וחתימה (אפשר על כולן בחתימה אחת):",
    o.url,
    `הקישור בתוקף עד ${until}. לא ביקשת? אפשר להתעלם.`,
  ].join("\n");
}

export type SentLine = { lineId: string; item: string; qty: number };
export type LineInput = { lineId: string; received: number; reason: string };
export type Gap = { item: string; sent: number; received: number; reason: string };

/**
 * כמות חלקית בתעודה אחת. רק שורות שהשתנו נשלחות; כל שורה: 0 עד מה שנשלח, עם סיבה. כל השורות 0 — "לא התקבל כלל":
 * זו לא חתימה, אלא דיווח בעיה (כמו "לא נמסר" אצל הנהג). מחזיר את הפערים, או שגיאה בעברית לדף.
 */
export function readPartial(sent: readonly SentLine[], input: readonly LineInput[]): { gaps: (Gap & { lineId: string; waReason: WaReason })[]; error: string; none: boolean } {
  const gaps: (Gap & { lineId: string; waReason: WaReason })[] = [];
  const seen = new Set<string>();
  for (const l of input) {
    const line = sent.find((s) => s.lineId === l.lineId);
    if (!line || seen.has(l.lineId)) return { gaps: [], error: "שורה לא מוכרת בתעודה", none: false };
    seen.add(l.lineId);
    if (!Number.isFinite(l.received) || l.received < 0 || !Number.isInteger(l.received)) return { gaps: [], error: "כמות לא תקינה", none: false };
    if (l.received > line.qty) return { gaps: [], error: "לא ניתן לקבל יותר ממה שנשלח", none: false };
    if (l.received === line.qty) continue;
    if (!isWaReason(l.reason)) return { gaps: [], error: "בוחרים סיבה: חסר, פגום או סירוב", none: false };
    gaps.push({ lineId: l.lineId, item: line.item, sent: line.qty, received: l.received, reason: GAP_REASON[l.reason], waReason: l.reason });
  }
  const none = sent.length > 0 && sent.every((s) => gaps.some((g) => g.lineId === s.lineId && g.received === 0));
  return { gaps, error: none ? "לא התקבל כלל: זו לא חתימה. מדווחים על בעיה, ואות הזהב תחזור אליכם" : "", none };
}

/** שורת סיכום של הפערים, להיסטוריה ולמשימה */
export const gapSummary = (gaps: readonly Gap[]) => gaps.map((g) => `${g.item}: נשלחו ${g.sent}, התקבלו ${g.received} (${g.reason})`).join(" · ");

/** מפתחות מגבלת הקצב */
export const rateKey = {
  view: (hash: string) => `v:${hash.slice(0, 24)}`,
  sign: (hash: string) => `s:${hash.slice(0, 24)}`,
  bad: (ip: string) => `b:${ip || "?"}`,
};
