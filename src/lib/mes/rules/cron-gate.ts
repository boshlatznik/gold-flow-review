/**
 * Cron של משיכת המייל (`/api/control/mail-pull`, כל 10 דקות) — מחוץ לשעות העבודה רץ רק פעם בשעה (מפרט 03a, 22.11.2026).
 * הסיבה: כל ריצה פותחת חיבור למסד, ו־Neon נרדם אחרי 5 דקות בלי שאילתות; פעם ב־10 דקות המסד ער כל הלילה וכל סוף שבוע.
 * שעה בלילה עדיין מבטיחה שמייל לא נתקע ימים (18.11) ושהתראת "אין משיכה" (stale-alert) נבדקת.
 * בשעות העבודה (isWorkTime: א׳–ה׳ 05:00–23:00, ו׳ 05:00–15:00, שעון ישראל) — כל 10 דקות, בלי שינוי.
 *
 * טהור: מקבל את הזמן ואת מועד הריצה האחרונה. לא קורא למסד ולא לזיכרון הזמני (cron-gate.server.ts).
 */
import { isWorkTime } from "@/lib/mes/rules/agent-wait";

/**
 * מחוץ לשעות העבודה: שעה בין ריצות של ה־gate (החלטת ה־CTO על #88). ה־gate מסומן בכל ריצה שעברה אותו, גם כשהמשיכה "עוד לא בשלה" או נכשלה:
 * ריצה אחת בשעה פותחת את המסד, והמשיכה עצמה בשלה כבר אחרי 50 דקות (CRON_PULL_DUE_AFTER_MIN), כך שכל מעבר הוא גם משיכה.
 */
export const OFF_HOURS_MAIL_PULL_MS = 60 * 60_000;

/**
 * הטיק של Vercel Cron מגיע בסטייה של שניות ואף אלפיות מול הקודם: ב־23.11 הטיק של 00:20:17 דולג כי הגיע אלפיות לפני שעה מהסימון (23:20:17.774),
 * והמשיכה נדחתה ל־00:30 (70 דקות). דקה סבלנות מונעת את זה בלי לשנות את הקצב: הטיק שלפניו הוא 10 דקות מוקדם יותר.
 */
export const CRON_JITTER_MS = 60_000;

/**
 * ה־cron בלבד מבקש מהמשיכה להיות בשלה כבר אחרי 50 דקות (pullGmailIfDue → dueAfterMinutes), לא אחרי שעה: הטיק שעבר את ה־gate אחרי ~60 דקות
 * מגיע ~40 שניות אחרי שהשעה נספרה מסוף המשיכה הקודמת, ובלי זה הוא נתקל ב"עוד לא בשלה" ומחכה סבב שלם (כ־100 דקות). משיכה ידנית, הסוכן וה־UI נשארים על שעה.
 */
export const CRON_PULL_DUE_AFTER_MIN = 50;

/** בשעות העבודה (isWorkTime) ה־cron מושך כל רבע שעה (בעלים 25.11.2026: הקליטה עוברת לאתר, במקום הביקורת השעתית של הבוט) */
export const CRON_PULL_DUE_AFTER_WORK_MIN = 15;

/** אחרי כמה דקות המשיכה של ה־cron בשלה: 15 בשעות העבודה, 50 בלילה (שם שער השעה קובע). רק מסלול ה־cron */
export function cronPullDueAfterMin(now: Date = new Date()): number {
  return isWorkTime(now) ? CRON_PULL_DUE_AFTER_WORK_MIN : CRON_PULL_DUE_AFTER_MIN;
}

/** lastAt: מתי הריצה האחרונה (ms), או null כשלא ידוע (אין זיכרון זמני, או שפג) — אז רצים, כמו היום */
export function shouldRunMailPull(now: Date, lastAt: number | null): boolean {
  if (isWorkTime(now)) return true;
  if (lastAt == null || !Number.isFinite(lastAt)) return true;
  return now.getTime() - lastAt >= OFF_HOURS_MAIL_PULL_MS - CRON_JITTER_MS;
}

/**
 * שורת היומן של ריצה שדולגה מחוץ לשעות העבודה: באותה צורה של tickLine (mail/cron-pull.server.ts), כדי שאפשר יהיה להבדיל ביומן
 * "דולגה בכוונה" מ"ה־cron לא רץ". בלי תיבה, בלי מסד, בלי תוכן מיילים.
 */
export function skipLine(now: Date): string {
  return `[mail-pull] ${JSON.stringify({ at: now.toISOString(), plants: 0, results: [], skipped: "off-hours" })}`;
}
