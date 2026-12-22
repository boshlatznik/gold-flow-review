/**
 * מתי סוכן המערכת הישנה (public/legacy/sync-agent.ps1) פונה שוב לאתר, כשהמערכת עצמאית.
 *
 * עד 4.11.2026 הוא פנה כל דקה, יום ולילה: 1,440 פניות ו־1,440 ריצות על ה־SQL הישן, כמעט תמיד בלי עבודה (האתר מעל המכסה של Vercel).
 * עכשיו האתר אומר לו מתי לחזור, ובינתיים המשימה של כל דקה רק שואלת את הפעמון (ntfy) ויוצאת, בלי לגעת באתר. בקשה של מנהל מצלצלת.
 *   • בשעות העבודה 15 דקות, מחוץ להן שעה (isWorkTime; מחוץ להן גם שישי מ־15:00 עד ראשון 05:00): זו הרשת כשצלצול הלך לאיבוד, כ־78 פניות ביום עבודה
 *   • משיכת המיילים: הפנייה שלו היא הדופק שלה (mail/gmail.server.ts, pullGmail). היא בשלה שעה אחרי הקודמת, או 2 דקות אחריה כשנשארו
 *     מיילים. ההמתנה מתקצרת כך שהוא מגיע כשהיא בשלה, אז מייל מאחר בפחות מ־2 דקות לעומת פנייה כל דקה, ותור מתרוקן באותו קצב
 *   • שעות העבודה מתחילות: הוא לא ישן לתוכן
 *
 * לא עושה: לא קורא למסד — רק מחשב.
 */
import { isWorkTime } from "./agent-wait";
import { fmtDateTime } from "./dates";

/**
 * work / idle: ההמתנה הארוכה. min: המשימה רצה כל דקה, אין טעם בפחות. margin: שיגיע אחרי שהמשיכה בשלה, ולא שנייה לפניה.
 * early: הסוכן סופר מהרגע שהתשובה חזרה, והמשימה רצה בדקה עגולה. המתנה של 15 דקות בדיוק הייתה נופלת שתי שניות אחרי הדקה ה־15, והפנייה באה בדקה ה־16.
 * אז הוא מתבקש לחזור קצת קודם, והדקה ה־15 היא שמוצאת אותו (תשובה של עד 45 שניות, גם עם משיכת מיילים בתוכה).
 */
export const LEGACY_NEXT = { work: 15 * 60, idle: 60 * 60, min: 60, margin: 5, early: 45 } as const;

/** מצב המשיכה של התיבה המחוברת */
export type MailPull = { lastPullAt: Date | null; pullStartedAt: Date | null; backlog: boolean };

/** מתי המשיכה הבאה בשלה: אותם תנאים כמו ב־pullGmail (שעה; 2 דקות כשיש תור; משיכה שרצה תופסת 15 דקות מתחילתה) */
function mailDueAt(box: MailPull): number {
  const ready = box.lastPullAt ? box.lastPullAt.getTime() + (box.backlog ? 2 : 60) * 60_000 : 0;
  const free = box.pullStartedAt ? box.pullStartedAt.getTime() + 15 * 60_000 : 0;
  return Math.max(ready, free);
}

/** ההמתנה הארוכה מהרגע הזה. מחוץ לשעות העבודה: לא מעבר לתחילת השעה שבה מתחילה העבודה (העבודה מתחילה בשעה עגולה) */
function longWait(now: Date): number {
  if (isWorkTime(now)) return LEGACY_NEXT.work - LEGACY_NEXT.early;
  const toHour = 3600 - (now.getUTCMinutes() * 60 + now.getUTCSeconds());
  if (isWorkTime(new Date(now.getTime() + toHour * 1000))) return Math.min(LEGACY_NEXT.idle - LEGACY_NEXT.early, toHour + LEGACY_NEXT.margin);
  return LEGACY_NEXT.idle - LEGACY_NEXT.early;
}

const PULL_SOON = 120;

/** כמה שניות הסוכן מחכה עד הפנייה הבאה. box: התיבה המחוברת, או null כשאין */
export function legacyNextSeconds(now: Date, box: MailPull | null): number {
  const long = longWait(now);
  if (!box) return Math.max(LEGACY_NEXT.min, long);
  const toPull = Math.ceil((mailDueAt(box) - now.getTime()) / 1000) + LEGACY_NEXT.margin;
  // המשיכה בשלה מיד אחרי ההמתנה הארוכה (משיכה שעתית וקצב של רבע שעה): מחכים לה. אחרת הוא מגיע שניות לפני שהיא בשלה וחוזר דקה אחר כך, פנייה מיותרת בכל שעה
  if (toPull > long && toPull <= long + PULL_SOON) return toPull;
  return Math.max(LEGACY_NEXT.min, Math.min(long, toPull));
}

/** שניות מעבר להמתנה: דקה של המשימה, ומשיכת מיילים שרצה בתוך הפנייה (last_seen נרשם בתחילתה) */
const SLACK_SECONDS = 6 * 60;

/**
 * הסוכן לא פנה בזמן: עבר מה שאמרו לו בפנייה האחרונה (לפי השעה של אותה פנייה, לא של עכשיו), ועוד קצת.
 * בין פנייה לפנייה הוא לא "מאחר", ביום ובלילה. סוכן ישן, שפונה כל דקה, על אחת כמה וכמה.
 * פנייה בדקות האחרונות של יום העבודה: התשובה נכתבת אחרי המשיכה, ואולי כבר אמרה לו שעה. אז נותנים לה את ההמתנה הארוכה, ולא שולחים לבדוק שרת תקין.
 */
export function legacyAgentOverdue(lastSeen: Date | null, now: Date): boolean {
  if (!lastSeen) return false;
  const stillWork = isWorkTime(lastSeen) && isWorkTime(new Date(lastSeen.getTime() + SLACK_SECONDS * 1000));
  const allowed = (stillWork ? LEGACY_NEXT.work : LEGACY_NEXT.idle) + SLACK_SECONDS;
  return now.getTime() - lastSeen.getTime() > allowed * 1000;
}

/** מכמה כישלונות ברצף של שאלה לפעמון מספרים למנהל. אחד או שניים הם רעש ברשת */
export const BELL_POLL_WARN = 3;

/**
 * פעמון שנפל לא מעכב דבר, ולכן אף אחד לא מרגיש בו, ודווקא בשביל זה הוא נבנה: מה שעל המסך במערכת ישנה.
 * pollFails: כמה פעמים ברצף הסוכן לא הצליח לשאול (הוא שולח עם hello). ringError: מה שקרה לצלצול האחרון של האתר (ריק: עבר).
 */
export function legacyBellTrouble(pollFails: number, ringError: string, ringErrorAt: Date | null): string[] {
  const out: string[] = [];
  if (pollFails >= BELL_POLL_WARN) out.push(`הפעמון לא עונה ל־Gold-server (${pollFails} פעמים ברצף): הסוכן פונה לאתר כל דקה, כמו לפני הפעמון. שום דבר לא מתעכב, אבל אין חיסכון`);
  if (ringError) out.push(`הצלצול האחרון לפעמון נכשל (${ringError}${ringErrorAt ? `, ${fmtDateTime(ringErrorAt)}` : ""}): פקע שמבקשים מגיעה בפנייה הקבועה של הסוכן, עד כרבע שעה בשעות העבודה, עד כשעה מחוץ להן`);
  return out;
}
