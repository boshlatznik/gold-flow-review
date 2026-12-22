/**
 * אוטומציית ארוחות הצהריים (הבעלים 26.11.2026: "ביצוע קוד שיעשה בדיוק את כל מה שאתה עושה"; מפרט claude-meals-automation-spec.md).
 * כאן הכללים בלבד, בלי מסד ובלי רשת: הטקסטים המדויקים, לוח הזמנים בשעון ישראל, דמי המשלוח, זיהוי תמונת התפריט,
 * בדיקת התמלול, 23 הסלטים הקבועים. השרת (server/automation.server.ts) מחליט לפי זה ומבצע.
 *
 * כללים קשיחים מהמפרט (🔒): כל הודעה נפתחת בשורת תווית הבוט; לצוות — בלי רשימת מנות; למסעדה בשליחת הזמנה — PDF בלבד עם כיתוב
 * דו־שורתי; שעת השליחה היא שעת הסגירה של GOLD FLOW; לא מבקשים תפריט מהמסעדה ולא מזכירים פקס בקבוצות; לא ממציאים מנות.
 */
import { cutoffText, type MealNames } from "./meals";

export const BOT_LABEL = "🤖 הודעה אוטומטית מבוט הארוחות";

/** כל הודעה: תווית הבוט בשורה נפרדת, ואחריה הטקסט */
export const withLabel = (text: string) => `${BOT_LABEL}\n${text}`;

// ───────────── טקסטים (מפרט, סעיף 8) ─────────────

export const texts = {
  teamMenuUp: (cutoff: number) => withLabel(`התפריט עלה, מזמינים באפליקציה עד ${cutoffText(cutoff)}`),
  teamMenuUpdated: (cutoff: number) => withLabel(`התפריט עודכן, מזמינים באפליקציה עד ${cutoffText(cutoff)}`),
  restaurantThanks: () => withLabel("התפריט של דורון התקבל ונקלט במערכת, תודה 🙏"),
  unclear: (q: { category: string; before: string; after: string }) => {
    const place = [q.before && `אחרי "${q.before}"`, q.after && `ולפני "${q.after}"`].filter(Boolean).join(" ");
    return withLabel(`שורה אחת ב${q.category || "תפריט"} לא הצלחתי לקרוא (מסומנת באדום בתמונה)${place ? `, ${place}` : ""}. מה כתוב שם?`);
  },
  unclearReminder: () => withLabel("תזכורת: מה כתוב בשורה שמסומנת באדום בתמונה?"),
  fiveMinutes: (cutoff: number) =>
    withLabel(`⏰ נשארו 5 דקות להזמנת ארוחת הצהריים! מי שעוד לא הזמין, הזמינו עכשיו באפליקציה ("מה אוכלים היום?") עד ${cutoffText(cutoff)}. ב-${cutoffText(cutoff)} ההזמנה נשלחת למסעדה.`),
  noOrdersToday: () => withLabel("אין הזמנות צהריים היום"),
  orderCaption: (total: number) => withLabel(total < 10 ? "🚚 משלוח: בחיוב (פחות מ-10 מנות)" : "🚚 משלוח: ללא חיוב (10 מנות ומעלה)"),
  orderInGroup: (cutoff: number) => withLabel(`מזמינים במערכת, בכפתור "מה אוכלים היום?", עד ${cutoffText(cutoff)}.`),
  // לבעלים בפרטי, רק אבני דרך וכשלים (מפרט 3.12)
  ownerGate: (kept: number, lines: number) => withLabel(`❗ תמונת התפריט נקראה, אבל רק ${kept} מתוך ${lines} שורות נקראו בבירור, ולכן התפריט לא נכתב. התמונה מצורפת; בדקו אותה.`),
  ownerWatchdog: () => withLabel("עוד לא הגיעה תמונת תפריט מדורון. לא פונים למסעדה; ממשיכים לבדוק כל 10 דקות."),
  ownerNoOrders: () => withLabel("אין הזמנות צהריים היום. נשלחה למסעדה הודעה שאין הזמנות."),
  /** lines held back (asked of the restaurant) or dropped (a dish the reading did not ground in a written line) are listed, so the owner sees them */
  ownerMenuIn: (items: number, left: { unclear?: string[]; dropped?: string[] } = {}) => {
    const q = (left.unclear ?? []).map((w) => (w ? `"${w}"` : "(לא קריא)"));
    const lines = [
      `התפריט של היום נקלט (${items} מנות).`,
      q.length && `שורות שלא נקלטו כמנה ונשאלת עליהן המסעדה (${q.length}): ${q.join(", ")}`,
      left.dropped?.length && `מנות שלא נוספו כי אין להן שורה כתובה בתמונה: ${left.dropped.join(", ")}`,
    ];
    return withLabel(lines.filter(Boolean).join("\n"));
  },
  ownerOrderSent: (total: number) => withLabel(`ההזמנה יצאה למסעדה: ${total} מנות.`),
  ownerMonthSent: (month: string) => withLabel(`הדוח החודשי ${month} נשלח במייל.`),
  ownerFailed: (what: string) => withLabel(`❗ ${what}`),
  ownerExpired: (category: string) => withLabel(`המסעדה לא ענתה על השורה הלא ברורה ב${category || "תפריט"} עד הסגירה; המנה לא נוספה לתפריט.`),
  // the menu photo was not read (incident 10.12.2026): never silent — the owner gets the reason, the team group hears that we are on it
  teamMenuWait: () => withLabel("התפריט עוד לא נקלט, בודקים"),
  teamOrderFromPhoto: () => withLabel("התפריט לא נקלט במערכת. הזמינו מהתמונה בהודעה לסדרן"),
  ownerPhotoFailed: (why: string, triesLeft: number) =>
    withLabel(
      `❗ לא הצלחתי לקרוא את תמונת התפריט של דורון; התפריט לא נקלט.\nהסיבה: ${why}\n${
        triesLeft > 0 ? `ננסה שוב אוטומטית כל 10 דקות (עוד ${triesLeft} ניסיונות). ` : ""
      }בקבוצת הצוות נכתב "התפריט עוד לא נקלט, בודקים".`,
    ),
  ownerPhotoFinal: (cutoff: number) =>
    withLabel(`❗ התפריט עוד לא נקלט, 30 דקות לפני הסגירה (${cutoffText(cutoff)}). תמונת התפריט נשלחה לקבוצת הצוות עם "הזמינו מהתמונה בהודעה לסדרן". אפשר להכניס את התפריט ידנית בניהול → ארוחות.`),
  ownerBlocked: (why: string) => withLabel(`❗ תמונת התפריט נקראה, אבל הקריאה לא אמינה ולכן התפריט לא נכתב.\nהסיבה: ${why}\nהתמונה מצורפת. אפשר להכניס את התפריט ידנית או דרך הבוט.`),
  ownerDisagree: (d: { primary: number; second: number; dropped: string[]; only: string[] }) =>
    withLabel(
      [
        `❗ שני מודלים קראו את תמונת התפריט ולא הסכימו (${d.primary} מול ${d.second} מנות).`,
        d.dropped.length ? `לא העליתי את: ${d.dropped.join(", ")} (רק מודל אחד ראה אותן בדף).` : "",
        d.only.length ? `המודל השני ראה גם: ${d.only.join(", ")}.` : "",
        "התפריט עלה. התמונה מצורפת: בדקו אותה מול התפריט ותקנו אם צריך: https://gold-mes.vercel.app/manage?tab=meals",
      ]
        .filter(Boolean)
        .join("\n"),
    ),
  ownerPartial: () => withLabel("❗ תשובת הקריאה של תמונת התפריט נחתכה באמצע: המנות שנקראו עד שם נקלטו, ושורות אחריהן אולי חסרות. בדקו את התפריט מול התמונה."),
};

// ───────────── owner notices that are incidents (the owner 10.12.2026) ─────────────

/**
 * Which owner notices (alertTom / notifyOwner keys) are failures and so also incidents, with their severity. Milestones (menu-in,
 * order-sent, no-orders, month:<m>) are not. The incident key is per kind, not per day: a repeat counts, a return after "resolved"
 * reopens. alertTom has already sent the first message itself, so the pipeline adds only the record, the re-alerts and "נפתר".
 */
export const OWNER_INCIDENTS: Record<string, { kind: string; severity: "low" | "normal" | "high" | "critical" }> = {
  "photo-ai": { kind: "menu-photo-read", severity: "high" },
  "photo-final": { kind: "menu-photo-read", severity: "high" },
  "photo-partial": { kind: "menu-photo-partial", severity: "normal" },
  "photo-gate": { kind: "menu-photo-gate", severity: "high" },
  health: { kind: "menu-photo-read", severity: "high" },
  "ai-credit": { kind: "ai-credit", severity: "high" },
  "month-no-recipients": { kind: "month-report", severity: "high" },
  "photo-next": { kind: "menu-photo-next", severity: "normal" },
  mark: { kind: "menu-mark", severity: "normal" },
  "mark-store": { kind: "menu-mark", severity: "normal" },
  watchdog: { kind: "menu-photo-missing", severity: "normal" },
  "fax-failed": { kind: "fax", severity: "high" },
  "fax-offline": { kind: "fax", severity: "high" },
  "fax-late": { kind: "fax", severity: "high" },
  wa: { kind: "wa-send", severity: "high" },
  "expired-job": { kind: "wa-send-late", severity: "high" },
  "month-failed": { kind: "month-report", severity: "high" },
  notes: { kind: "notes-translate", severity: "low" },
  expired: { kind: "question-unanswered", severity: "low" },
};

export function ownerIncident(key: string): { kind: string; severity: "low" | "normal" | "high" | "critical"; key: string } | null {
  const prefix = key.split(":")[0] ?? "";
  const hit = OWNER_INCIDENTS[prefix];
  return hit ? { ...hit, key: `meals:${hit.kind}` } : null;
}

/** the owner notice without the bot's label line, for the incident's message */
export const withoutLabel = (text: string) => text.replace(`${BOT_LABEL}\n`, "").replace(/^❗\s*/, "");

// ───────────── דמי משלוח ─────────────

/** 10 ₪ כשיש הזמנה ופחות מ־10 מנות, אחרת 0 */
export function deliveryFee(total: number): number {
  return total > 0 && total < 10 ? 10 : 0;
}

// ───────────── לוח הזמנים (שעון ישראל, דקות מחצות) ─────────────

export const SCHEDULE = {
  watchFrom: 9 * 60 + 30,
  readEvery: 10,
  /** after closing (the owner 9.12.2026): the groups are still read, slower, until the end of the Israel day */
  readEveryAfterClose: 15,
  readUntil: 24 * 60,
  /** after this only reads (and the post-closing handling of what they bring) run: no order, fax, question or month duty late in the evening */
  dutiesUntil: 18 * 60 + 30,
  changesEvery: 20,
  changesUntil: 14 * 60,
  questionEvery: 30,
  faxCheckEvery: 5,
  faxGiveUp: 20,
  monthFrom: 15 * 60,
  monthUntil: 18 * 60,
  monthEvery: 60,
  warnBefore: 5,
} as const;

export type DayState = {
  mealDay: boolean;
  /** דקות מחצות, שעון ישראל */
  minute: number;
  cutoff: number;
  menuToday: boolean;
  /** דקות מאז הקריאה האחרונה של הקבוצות (null — עוד לא נקראו היום) */
  sinceRead: number | null;
  watchdogDone: boolean;
  warnDone: boolean;
  orderSent: boolean;
  /** דקות מאז שהפקס נכנס לתור (null — לא נכנס) */
  sinceFax: number | null;
  faxSettled: boolean;
  sinceChanges: number | null;
  questionOpen: boolean;
  sinceQuestion: number | null;
  lastWorkday: boolean;
  monthSent: boolean;
  sinceMonthTry: number | null;
};

export type Duty = "read" | "watchdog" | "warn" | "send_order" | "check_fax" | "check_changes" | "remind_question" | "expire_question" | "month_report";

/** מה צריך לעשות עכשיו. ריק = יציאה שקטה. סדר הרשימה הוא סדר הביצוע */
export function duties(s: DayState): Duty[] {
  if (!s.mealDay) return [];
  const out: Duty[] = [];
  const due = (since: number | null, every: number) => since === null || since >= every;
  // לפני 09:30 לא קוראים את הקבוצה. אחרי שהתפריט נקלט ממשיכים לקרוא: תשובה לשאלה, "שלח שוב", מי שמזמין בקבוצה.
  // אחרי הסגירה (הבעלים 9.12.2026) קוראים עד סוף היום בישראל, כל 15 דקות: תוספת אחרי סגירה וספירת המסעדה ("11 היום").
  // הטיק רץ כל 5 דקות, ולכן 14 דקות מהקריאה האחרונה נחשבות 15 (קריאה שנוצרה שניות אחרי הטיק לא תידחה בטיק אחד)
  const afterClose = s.minute >= s.cutoff;
  const readDue = afterClose ? s.sinceRead === null || s.sinceRead >= SCHEDULE.readEveryAfterClose - 1 : due(s.sinceRead, SCHEDULE.readEvery);
  if (s.minute >= SCHEDULE.watchFrom && s.minute < SCHEDULE.readUntil && readDue) out.push("read");
  // בערב רק קריאה: לא שולחים הזמנה, שאלה או דוח באיחור
  if (s.minute >= SCHEDULE.dutiesUntil) return out;
  if (s.minute >= SCHEDULE.watchFrom && !s.menuToday && !s.watchdogDone && s.minute < s.cutoff) out.push("watchdog");
  if (s.menuToday && !s.warnDone && s.minute >= s.cutoff - SCHEDULE.warnBefore && s.minute < s.cutoff) out.push("warn");
  if (!s.orderSent && s.minute >= s.cutoff) out.push("send_order");
  if (s.orderSent && s.sinceFax !== null && !s.faxSettled && s.sinceFax >= SCHEDULE.faxCheckEvery) out.push("check_fax");
  if (s.orderSent && s.minute < SCHEDULE.changesUntil && due(s.sinceChanges, SCHEDULE.changesEvery)) out.push("check_changes");
  if (s.questionOpen && !s.orderSent && s.sinceQuestion !== null && s.sinceQuestion >= SCHEDULE.questionEvery) out.push("remind_question");
  if (s.questionOpen && s.orderSent) out.push("expire_question");
  if (s.lastWorkday && !s.monthSent && s.minute >= SCHEDULE.monthFrom && s.minute < SCHEDULE.monthUntil && due(s.sinceMonthTry, SCHEDULE.monthEvery)) out.push("month_report");
  return out;
}

// ───────────── הודעות מהקבוצות ─────────────

export type WaMessage = { id: string; chat: string; fromMe: boolean; sender: string; senderName: string; kind: string; body: string; at: string; mediaRef: string; handled: string };

const digits = (s: string) => s.replace(/\D/g, "");

/** תמונת התפריט: תמונה שלא מהבוט, מדורון כשאפשר לזהות, שעוד לא טופלה, מהיום. האחרונה. לא PDF ולא מדבקה */
export function pickMenuPhoto(messages: WaMessage[], o: { photoSender: string; day: string; dayOf: (at: string) => string }): WaMessage | null {
  const images = messages.filter((m) => m.kind === "image" && !m.fromMe && m.mediaRef && !m.handled && o.dayOf(m.at) === o.day);
  const sender = digits(o.photoSender);
  const fromDoron = images.filter((m) => (sender && digits(m.sender).endsWith(sender.slice(-9))) || /דורון/.test(m.senderName));
  const pool = fromDoron.length ? fromDoron : images;
  return pool.sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
}

/** מישהו מזמין בקבוצה במקום באפליקציה ("אני רוצה שניצל"). זהיר: רק פתיחה מפורשת של בקשה, או "רוצה" + מנה מהתפריט */
export function isGroupOrder(text: string, dishes: string[]): boolean {
  const t = text.trim();
  if (!t || t.length > 200) return false;
  if (/^(אני רוצה|אני אשמח ל|תזמינו לי|תזמין לי|תרשמו לי|תרשום לי|בשבילי|לי\s*:)/.test(t)) return true;
  return /רוצה|אשמח/.test(t) && dishes.some((d) => d.length >= 3 && t.includes(d));
}

/** "שלח שוב את ההזמנה" ממנהל */
export const isResendRequest = (text: string) => /שלח[וי]?\s+(שוב|מחדש)\s+את\s+ההזמנה/.test(text);

// ───────────── התפריט ─────────────

export type DishNames = { he: string } & MealNames;

/** שלוש הקטגוריות הקבועות, עם הבחירה ושמות התרגום (מפרט 7.2) */
export const CATEGORIES = {
  mains: { he: "עיקריות", en: "Mains", th: "อาหารจานหลัก", hi: "मुख्य व्यंजन", pick: 1 },
  sides: { he: "תוספות", en: "Sides", th: "กับข้าว", hi: "साइड डिश", pick: 2 },
  salads: { he: "סלטים", en: "Salads", th: "สลัด", hi: "सलाद", pick: 1 },
} as const;

/** 23 הסלטים הקבועים: תמיד בתפריט, גם כשלא כתובים בדף (מפרט סעיף 10) */
export const SALADS: DishNames[] = [
  { he: "תפוח אדמה", en: "Potato salad", th: "สลัดมันฝรั่ง", hi: "आलू का सलाद" },
  { he: "גמבה", en: "Bell pepper salad", th: "สลัดพริกหวาน", hi: "शिमला मिर्च का सलाद" },
  { he: "קולסלאו", en: "Coleslaw", th: "โคลสลอว์", hi: "कोलस्लॉ" },
  { he: "סלק", en: "Beet salad", th: "สลัดบีทรูท", hi: "चुकंदर का सलाद" },
  { he: "חציל יוני", en: "Eggplant salad", th: "สลัดมะเขือม่วง", hi: "बैंगन का सलाद" },
  { he: "סלט פטריות", en: "Mushroom salad", th: "สลัดเห็ด", hi: "मशरूम सलाद" },
  { he: "מסייר", en: "Mesir (pickled vegetable salad)", th: "เมซีร์ (สลัดผักดอง)", hi: "मसीर (अचारी सब्जी सलाद)" },
  { he: "סלט ירקות", en: "Vegetable salad", th: "สลัดผัก", hi: "सब्जी सलाद" },
  { he: "מרדומה", en: "Mardouma (cooked pepper-tomato salad)", th: "มาร์ดูมา (สลัดพริกมะเขือเทศตุ๋น)", hi: "मरदूमा (पकी मिर्च-टमाटर सलाद)" },
  { he: "גזר מרוקאי", en: "Moroccan carrot", th: "แครอทสไตล์โมร็อกโก", hi: "मोरक्कन गाजर" },
  { he: "פלפל חריף מטוגן", en: "Fried hot peppers", th: "พริกเผ็ดทอด", hi: "तली हुई तीखी मिर्च" },
  { he: "חציל מיונז", en: "Eggplant with mayonnaise", th: "มะเขือม่วงมายองเนส", hi: "मेयोनेज़ वाला बैंगन" },
  { he: "חומוס", en: "Hummus", th: "ฮัมมูส", hi: "हम्मस" },
  { he: "טחינה", en: "Tahini", th: "ทาฮินี", hi: "तहीनी" },
  { he: "כרוב לבן", en: "White cabbage", th: "กะหล่ำปลีขาว", hi: "पत्ता गोभी" },
  { he: "זיתים", en: "Olives", th: "มะกอก", hi: "जैतून" },
  { he: "שיפקה", en: "Shipka (pickled hot peppers)", th: "ชิปกา (พริกเผ็ดดอง)", hi: "शिपका (अचारी तीखी मिर्च)" },
  { he: "מלפפון חמוץ", en: "Pickled cucumber", th: "แตงกวาดอง", hi: "अचारी खीरा" },
  { he: "אבוקדו", en: "Avocado", th: "อะโวคาโด", hi: "एवोकाडो" },
  { he: "סלט ביצים", en: "Egg salad", th: "สลัดไข่", hi: "अंडे का सलाद" },
  { he: "משוויה", en: "Meshwiya (roasted pepper salad)", th: "เมชวิยา (สลัดพริกย่าง)", hi: "मेश्विया (भुनी मिर्च का सलाद)" },
  { he: "צרצי", en: "Chirshi (Tripolitan pumpkin salad)", th: "เชอร์ชิ (สลัดฟักทองตริโปลี)", hi: "चिरशी (त्रिपोलिटन कद्दू का सलाद)" },
  { he: "סחוג", en: "Zhug", th: "สคูก (น้ำพริกเยเมน)", hi: "ज़हूग (यमनी चटनी)" },
];

/** אינדקס כתב היד ההתחלתי (מפרט סעיף 13): מנות שהמסעדה כבר כתבה, והצורות שבהן נקראו */
export const HANDWRITING_SEED: { dish: string; category: keyof typeof CATEGORIES; variants: string[]; context?: string }[] = [
  { dish: "קוסקוס", category: "mains", variants: [] },
  { dish: "קציצות בקר", category: "mains", variants: [] },
  { dish: "קציצות עוף", category: "mains", variants: [] },
  { dish: "דג חריימי", category: "mains", variants: [] },
  { dish: "מוקפץ צ'ילי מתוק", category: "mains", variants: [] },
  { dish: "כבד בצל", category: "mains", variants: [] },
  { dish: "פרגית בצל", category: "mains", variants: [] },
  { dish: "פסטה מוקפץ", category: "mains", variants: [] },
  { dish: "טורטיה בקר", category: "mains", variants: [] },
  { dish: "טורטיה עוף", category: "mains", variants: [] },
  { dish: "נודלס", category: "mains", variants: [] },
  { dish: "מוקפץ טריאקי", category: "mains", variants: ["מוקפץ אחזוק", "מוקפץ בחזוק", "מוקפץ טריאק"], context: "אחרי מוקפץ צ'ילי מתוק ולפני מפרום" },
  { dish: "אנטיפסטי", category: "sides", variants: [] },
  { dish: "חציל מטוגן", category: "sides", variants: [] },
  { dish: "תפוח אדמה", category: "sides", variants: [] },
  { dish: "מוסר מרוקאי", category: "sides", variants: ["מושט מרוקאי"] },
];

/** a dish as the model read it: `written` = the letters on the line, `box` = where that line is (0..1). Without them it cannot reach the menu (menu-grounding.ts) */
export type ReadItem = DishNames & { written?: string; box?: { x: number; y: number; w: number; h: number } };

export type Transcribed = {
  /** pick: כמה בוחרים, רק כשכתוב בדף מספר אחר (מפרט 7.2); אחרת לפי הקטגוריה */
  categories: { key: keyof typeof CATEGORIES; pick?: number; items: ReadItem[] }[];
  /** written: מה שהמודל קרא בשורה (נכנס לאינדקס כתב היד כצורה של המנה, אחרי התשובה) */
  unclear: { category: keyof typeof CATEGORIES; before: string; after: string; written: string; box: { x: number; y: number; w: number; h: number } }[];
  /** the model's answer was cut off (10.12.2026): the complete dishes are here, lines after the cut may be missing — the owner is told */
  truncated?: boolean;
  /** a second model read the same photo and did not agree (14.12.2026): the owner gets the photo to check. See crossCheck */
  disagree?: { primary: number; second: number; dropped: string[]; only: string[] };
  /**
   * The reading must not be posted (the owner 15.12.2026: on 14.12 and 15.12 the posted menu had nothing to do with Doron's photo — פסטה ברוטב שמנת,
   * פלאפל, סלט יווני… — and the bot had to replace it by hand). Set by crossCheck when there is no second reading to compare with, or the two
   * readings share too few dishes: an invented menu is never the same twice. The owner gets the photo instead of a wrong menu.
   */
  blocked?: string;
};

/** the share of the dish names (in the categories both readings have) that both readings must agree on before the menu is posted */
export const MIN_AGREE = 0.6;

const dishKey = (s: string) => s.replace(/[\s'"׳״`-]/g, "");

/**
 * Two models read one photo (incident 14.12.2026: one model returned 39 dishes for a page of 23 lines, with a whole salads category that is
 * not on the page, and the bot posted it). A category is kept only when both readings have it; inside a kept category the first reading's
 * dishes stay. `disagree` is set when a category was dropped or the dish names differ by more than a fifth, so the owner checks the photo.
 * second = null (the second model did not answer): the first reading as it is.
 */
export function crossCheck(first: Transcribed, second: Transcribed | null): Transcribed {
  if (!second) return { ...first, blocked: "אין קריאה שנייה של התמונה להשוואה" };
  const has = (t: Transcribed) => new Set(t.categories.filter((c) => c.items.length).map((c) => c.key));
  const both = has(second);
  const kept = first.categories.filter((c) => !c.items.length || both.has(c.key));
  const dropped = first.categories.filter((c) => c.items.length && !both.has(c.key)).map((c) => CATEGORIES[c.key].he);
  const only = [...both].filter((k) => !has(first).has(k)).map((k) => CATEGORIES[k].he);
  const names = (cats: Transcribed["categories"], keys: Set<string>) => new Set(cats.filter((c) => keys.has(c.key)).flatMap((c) => c.items.map((i) => dishKey(i.he))));
  const common = new Set([...has(first)].filter((k) => both.has(k)));
  const a = names(first.categories, common);
  const b = names(second.categories, common);
  const union = new Set([...a, ...b]);
  const diff = [...union].filter((n) => !(a.has(n) && b.has(n))).length;
  const count = (t: Transcribed) => t.categories.reduce((n, c) => n + c.items.length, 0);
  const out: Transcribed = { ...first, categories: kept };
  if (dropped.length || only.length || (union.size && diff / union.size > 0.2)) out.disagree = { primary: count(first), second: count(second), dropped, only };
  const agree = union.size ? (union.size - diff) / union.size : 0;
  if (agree < MIN_AGREE) out.blocked = `שתי הקריאות של התמונה מסכימות רק על ${Math.round(agree * 100)}% מהמנות (${union.size - diff} מתוך ${union.size})`;
  return out;
}

/**
 * The model's answer → JSON, tolerant of an answer cut off at max_tokens (incident 10.12.2026: the menu photo was "not read" and nothing
 * said why). A whole answer parses as is. A cut answer is closed right after the last complete object, so every complete dish is kept and
 * `truncated` is true. `error` says why there is no value (never the answer itself).
 */
export function menuJsonOf(text: string): { value: unknown; truncated: boolean; error: string } {
  const from = text.indexOf("{");
  if (from < 0) return { value: null, truncated: false, error: `no JSON in the answer (${text.length} chars)` };
  const to = text.lastIndexOf("}");
  if (to > from) {
    try {
      return { value: JSON.parse(text.slice(from, to + 1)), truncated: false, error: "" };
    } catch {
      // cut off or broken: repaired below
    }
  }
  // every point right after a closing } or ], with the brackets still open there
  const cuts: { end: number; open: string }[] = [];
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (let i = from; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") stack.push(ch);
    else if (ch === "}" || ch === "]") {
      stack.pop();
      if (ch === "}" && stack.length) cuts.push({ end: i + 1, open: stack.join("") });
    }
  }
  for (let k = cuts.length - 1, tries = 0; k >= 0 && tries < 400; k--, tries++) {
    const c = cuts[k]!;
    const close = [...c.open].reverse().map((b) => (b === "{" ? "}" : "]")).join("");
    try {
      return { value: JSON.parse(text.slice(from, c.end) + close), truncated: true, error: "" };
    } catch {
      // try the previous complete object
    }
  }
  return { value: null, truncated: true, error: `the answer is cut off before the first complete dish (${text.length} chars)` };
}

const clean80 = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
const CAT_KEYS = Object.keys(CATEGORIES) as (keyof typeof CATEGORIES)[];
const unit = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : NaN;
};

/**
 * בדיקת התשובה של מודל הראייה מול הסכמה, לפני שהיא נוגעת בתפריט. null = תשובה לא מובנת (ניסיון אחד נוסף, ואז לבעלים).
 * שם בלי עברית נזרק; תרגום ארוך מ־80 נחתך; תיבה לשורה לא ברורה — יחסית לתמונה (0..1), אחרת השורה לא נשאלת בתמונה.
 */
export function parseTranscription(raw: unknown): Transcribed | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.categories)) return null;
  const categories: Transcribed["categories"] = [];
  for (const c of o.categories.slice(0, 12)) {
    const co = (c && typeof c === "object" ? c : {}) as Record<string, unknown>;
    const key = CAT_KEYS.find((k) => k === co.key || CATEGORIES[k].he === clean80(co.key) || CATEGORIES[k].he === clean80(co.name));
    if (!key) continue;
    const items = (Array.isArray(co.items) ? co.items : [])
      .slice(0, 60)
      .map((i) => {
        const io = (i && typeof i === "object" ? i : { he: i }) as Record<string, unknown>;
        const b = (io.box && typeof io.box === "object" ? io.box : {}) as Record<string, unknown>;
        const box = { x: unit(b.x), y: unit(b.y), w: unit(b.w), h: unit(b.h) };
        const okBox = !Object.values(box).some((n) => Number.isNaN(n)) && box.w > 0 && box.h > 0;
        return { he: clean80(io.he), en: clean80(io.en), th: clean80(io.th), hi: clean80(io.hi), written: clean80(io.written), ...(okBox ? { box } : {}) };
      })
      .filter((i) => /[֐-׿]/.test(i.he));
    const pick = Math.trunc(Number(co.pick));
    categories.push(Number.isFinite(pick) && pick >= 1 && pick <= 20 && pick !== CATEGORIES[key].pick ? { key, pick, items } : { key, items });
  }
  const unclear = (Array.isArray(o.unclear) ? o.unclear : []).slice(0, 5).flatMap((u) => {
    const uo = (u && typeof u === "object" ? u : {}) as Record<string, unknown>;
    const key = CAT_KEYS.find((k) => k === uo.category || CATEGORIES[k].he === clean80(uo.category)) ?? "mains";
    const b = (uo.box && typeof uo.box === "object" ? uo.box : {}) as Record<string, unknown>;
    const box = { x: unit(b.x), y: unit(b.y), w: unit(b.w), h: unit(b.h) };
    if (Object.values(box).some((n) => Number.isNaN(n)) || box.w <= 0 || box.h <= 0) return [];
    return [{ category: key, before: clean80(uo.before), after: clean80(uo.after), written: clean80(uo.written), box }];
  });
  return { categories, unclear };
}

/** התפריט לשמירה: שלוש הקטגוריות בסדר קבוע, בלי כפילויות, והסלטים הקבועים תמיד בפנים */
export function buildMenu(t: Transcribed): { name: string; names: MealNames; maxPicks: number; items: { name: string; names: MealNames }[] }[] {
  const byKey = new Map<keyof typeof CATEGORIES, DishNames[]>();
  for (const c of t.categories) {
    byKey.set(c.key, [...(byKey.get(c.key) ?? []), ...c.items]);
  }
  byKey.set("salads", [...(byKey.get("salads") ?? []), ...SALADS]);
  return CAT_KEYS.flatMap((key) => {
    const seen = new Set<string>();
    const items = (byKey.get(key) ?? []).filter((i) => !seen.has(i.he) && seen.add(i.he));
    if (!items.length) return [];
    const cat = CATEGORIES[key];
    const names = (d: DishNames): MealNames => Object.fromEntries((["en", "th", "hi"] as const).filter((l) => d[l]).map((l) => [l, d[l]!]));
    return [{ name: cat.he, names: { en: cat.en, th: cat.th, hi: cat.hi }, maxPicks: cat.pick, items: items.map((i) => ({ name: i.he, names: names(i) })) }];
  });
}

/** תשובת המסעדה לשאלה: מנה קצרה בעברית, בלי סימני שאלה ובלי משפט שלם. אחרת — לא תשובה */
export function readAnswer(text: string): string | null {
  const t = text.replace(/\s+/g, " ").trim();
  if (!/[֐-׿]/.test(t) || t.length > 40 || /[?？]/.test(t)) return null;
  const words = t.split(" ").length;
  return words >= 1 && words <= 5 ? t : null;
}

// ───────────── שינויים אחרי השליחה ─────────────

export type OrderSnapshot = { total: number; text: string; csv: string };

/** ההזמנה השתנתה אחרי שיצאה? (כמות, מנות או הערות) */
export const snapshotChanged = (a: OrderSnapshot | null, b: OrderSnapshot) => !a || a.total !== b.total || a.text !== b.text || a.csv !== b.csv;
