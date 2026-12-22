/**
 * הודעת הפרטיות ותנאי הניסיון של מפעלי הניסיון (/trial/privacy) — אנגלית ועברית. הדלת מקשרת לכאן, והגרסה
 * (TRIAL_PRIVACY_VERSION ב־rules/trial.ts) נשמרת למפעל עם רגע הפתיחה (api/trial.ts startTrial).
 * מה כתוב כאן חייב להתאים למה שהקוד עושה: 8 קריאות, 30 יום, מחיקה 60 יום אחרי הנעילה, דיוור רק בהסכמה.
 *
 * TRIAL_OPERATOR — שם השירות; TRIAL_CONTROLLER — מי אחראי למידע (בעלים, 20.10.2026: "Gold letter Ltd, Israel, B/N 519000038")
 * ולאן פונים בשאלות על המידע ("כתובת מייל שלי user3@example.com").
 * לא עושה: לא ייעוץ משפטי (הנוסח עדיין לבדיקה משפטית — GDPR סעיף 13, תיקון 13). כל שינוי בתוכן אחרי פרסום = גרסה חדשה
 * ב־TRIAL_PRIVACY_VERSION.
 */
import type { TrialLang } from "./trial-text";
import { TRIAL_DAYS, TRIAL_DELETE_AFTER_DAYS, TRIAL_PRIVACY_VERSION, TRIAL_READINGS } from "./trial";

export const TRIAL_OPERATOR = "GOLD FLOW";
export const TRIAL_CONTROLLER = { name: "Gold Letter Ltd", country: "Israel", countryHe: "ישראל", companyNo: "519000038", email: "user3@example.com" };

export type PrivacySection = { title: string; items: string[] };
export type PrivacyDoc = { title: string; intro: string; version: string; privacy: PrivacySection[]; termsTitle: string; terms: PrivacySection[] };

export function trialPrivacy(lang: TrialLang): PrivacyDoc {
  return lang === "he" ? he() : en();
}

function en(): PrivacyDoc {
  return {
    title: "Trial terms and privacy notice",
    intro: `This page explains what ${TRIAL_OPERATOR} collects when you open a trial plant, why, and what you can ask for.`,
    version: `Version ${TRIAL_PRIVACY_VERSION}`,
    privacy: [
      {
        title: "Who we are",
        items: [
          `${TRIAL_OPERATOR} and this trial are run by ${TRIAL_CONTROLLER.name} (${TRIAL_CONTROLLER.country}, company no. ${TRIAL_CONTROLLER.companyNo}), which is responsible for the data you give here.`,
          `To ask anything about your data, write to ${TRIAL_CONTROLLER.email}, or reply to any email you got from the trial.`,
        ],
      },
      {
        title: "What we collect",
        items: [
          "What you type at the door: your name, email, plant name, country and a password (we keep only a scrambled form of it).",
          "Your machines, the quotes and job tickets you save, and the files you upload for reading, with what was read from them.",
          "A scrambled form of your IP address, only to limit how many trials are opened from one place.",
        ],
      },
      {
        title: "Why",
        items: [
          "To run your trial plant: work out prices on your machines, open job tickets, and keep what you saved.",
          "To send you the emails the trial needs: confirming your email, setting a new password, and reminders before the trial locks and before it is deleted.",
          "To see how the trial is used, so the GOLD FLOW team can follow up with you about it.",
          "To send you news about GOLD FLOW, only if you ticked that box. You can stop it any time by replying to one of those emails.",
        ],
      },
      {
        title: "What you must give, and what is up to you",
        items: [
          "Name, email, plant name, country and a password are needed to open a trial. Without them we can't open one.",
          "Uploading files is up to you: the example works without them. News emails are up to you.",
          "Upload only files you are allowed to share. A customer's order carries your customer's details: they are used only to show you the job ticket in your own trial plant.",
        ],
      },
      {
        title: "Who else handles it",
        items: [
          "Hosting and database: Vercel and Neon. Files you upload for reading are sent to an AI model through the Vercel AI Gateway. Emails go out through Google (Gmail).",
          "These services may process data outside your country, including in the United States.",
          "Other trial plants never see your data. The board the GOLD FLOW team uses shows your contact details and how you used the trial (counts), not the content of your files.",
        ],
      },
      {
        title: "How long we keep it",
        items: [
          `The trial runs ${TRIAL_DAYS} days, then it is read-only. ${TRIAL_DELETE_AFTER_DAYS} days after that, your trial plant and everything in it is deleted. We email you before both, if your email was confirmed.`,
          'You can delete it yourself any time: "Delete my trial plant" on the home screen of your trial.',
          "Database backups may keep a copy for a short time after deletion.",
        ],
      },
      {
        title: "Your rights",
        items: [
          `You can ask to see the data we hold about you, to correct it, or to delete it, and you can stop news emails: write to ${TRIAL_CONTROLLER.email}.`,
          "You can also complain to a data protection authority: in Israel, the Privacy Protection Authority; in the EU, the authority of your country.",
        ],
      },
    ],
    termsTitle: "Trial terms",
    terms: [
      {
        title: "A demo, not an offer",
        items: [
          "The numbers come from an example mill's price list. They are not your prices and not a price offer.",
          `A trial plant has ${TRIAL_READINGS} file readings and ${TRIAL_DAYS} days. It sends no email in your name, prints nothing and connects to no other system.`,
        ],
      },
      {
        title: "Fair use",
        items: [
          "One trial per person. Don't upload files you have no right to share, don't try to reach other plants' data, and don't run the trial with scripts or bots.",
          "We may close a trial that breaks these terms.",
        ],
      },
      {
        title: "No charge, no warranty",
        items: ["The trial is free. It is given as it is, without a promise that it fits a purpose or never fails."],
      },
    ],
  };
}

function he(): PrivacyDoc {
  return {
    title: "תנאי הניסיון והודעת הפרטיות",
    intro: `בדף הזה: מה ${TRIAL_OPERATOR} אוסף כשפותחים מפעל ניסיון, למה, ומה אפשר לבקש.`,
    version: `גרסה ${TRIAL_PRIVACY_VERSION}`,
    privacy: [
      {
        title: "מי אנחנו",
        items: [
          `את ${TRIAL_OPERATOR} ואת הניסיון מפעילה ${TRIAL_CONTROLLER.name} (${TRIAL_CONTROLLER.countryHe}, ח״פ ${TRIAL_CONTROLLER.companyNo}), והיא האחראית למידע שאתם מוסרים כאן.`,
          `לכל שאלה על המידע שלכם — כתבו אל ${TRIAL_CONTROLLER.email}, או השיבו לכל מייל שקיבלתם מהניסיון.`,
        ],
      },
      {
        title: "מה נאסף",
        items: [
          "מה שמקלידים בדלת: שם, אימייל, שם המפעל, מדינה וסיסמה (נשמרת רק בצורה מוצפנת חד־כיוונית).",
          "המכונות, ההצעות והפקעות שנשמרו, והקבצים שהעליתם לקריאה — עם מה שנקרא מהם.",
          "צורה מוצפנת חד־כיוונית של כתובת ה־IP, רק כדי להגביל כמה ניסיונות נפתחים ממקום אחד.",
        ],
      },
      {
        title: "למה",
        items: [
          "כדי להפעיל את מפעל הניסיון: לחשב מחירים על המכונות שלכם, לפתוח פקעות ולשמור את מה ששמרתם.",
          "כדי לשלוח את המיילים שהניסיון צריך: אישור המייל, קביעת סיסמה חדשה, ותזכורות לפני הנעילה ולפני המחיקה.",
          "כדי לראות איך משתמשים בניסיון, כך שצוות GOLD FLOW יוכל לחזור אליכם לגביו.",
          "כדי לשלוח עדכונים על GOLD FLOW — רק אם סימנתם את התיבה. אפשר להפסיק בכל רגע בתשובה לאחד המיילים.",
        ],
      },
      {
        title: "מה חובה למסור ומה לפי בחירתכם",
        items: [
          "שם, אימייל, שם המפעל, מדינה וסיסמה נדרשים לפתיחת ניסיון. בלעדיהם אי אפשר לפתוח.",
          "העלאת קבצים — לפי בחירתכם: הדוגמה עובדת גם בלעדיהם. גם עדכונים במייל — לפי בחירתכם.",
          "העלו רק קבצים שמותר לכם לשתף. בהזמנה של לקוח יש פרטים של הלקוח שלכם: הם משמשים רק להצגת הפקע במפעל הניסיון שלכם.",
        ],
      },
      {
        title: "מי עוד מטפל במידע",
        items: [
          "אחסון ומסד נתונים: Vercel ו־Neon. קבצים שמועלים לקריאה נשלחים למודל AI דרך Vercel AI Gateway. מיילים יוצאים דרך Google (Gmail).",
          "השירותים האלה עשויים לעבד מידע מחוץ למדינה שלכם, כולל בארצות הברית.",
          "מפעלי ניסיון אחרים לא רואים את המידע שלכם. הלוח שצוות GOLD FLOW משתמש בו מציג את פרטי הקשר ואיך השתמשתם בניסיון (מספרים) — לא את תוכן הקבצים.",
        ],
      },
      {
        title: "כמה זמן נשמר",
        items: [
          `הניסיון נמשך ${TRIAL_DAYS} יום, ואחר כך הוא לקריאה בלבד. ${TRIAL_DELETE_AFTER_DAYS} יום אחר כך מפעל הניסיון וכל מה שבו נמחקים. לפני כל אחד מהם נשלח מייל, אם המייל אושר.`,
          'אפשר למחוק בעצמכם בכל רגע: "מחיקת מפעל הניסיון שלי" במסך הבית של הניסיון.',
          "גיבויים של מסד הנתונים עשויים לשמור עותק לזמן קצר אחרי המחיקה.",
        ],
      },
      {
        title: "הזכויות שלכם",
        items: [
          `אפשר לבקש לראות את המידע שנשמר עליכם, לתקן אותו או למחוק אותו, ולהפסיק עדכונים במייל: כתבו אל ${TRIAL_CONTROLLER.email}.`,
          "אפשר גם להתלונן לרשות להגנת הפרטיות בישראל, או לרשות הגנת המידע במדינה שלכם באיחוד האירופי.",
        ],
      },
    ],
    termsTitle: "תנאי הניסיון",
    terms: [
      {
        title: "הדגמה, לא הצעת מחיר",
        items: [
          "המספרים מהמחירון של מפעל לדוגמה. הם לא המחירים שלכם ולא הצעת מחיר.",
          `למפעל ניסיון ${TRIAL_READINGS} קריאות קבצים ו־${TRIAL_DAYS} יום. הוא לא שולח מייל בשמכם, לא מדפיס ולא מתחבר למערכת אחרת.`,
        ],
      },
      {
        title: "שימוש הוגן",
        items: [
          "ניסיון אחד לאדם. לא מעלים קבצים שאין לכם זכות לשתף, לא מנסים להגיע למידע של מפעלים אחרים, ולא מפעילים את הניסיון בסקריפטים או ברובוטים.",
          "ניסיון שמפר את התנאים האלה עשוי להיסגר.",
        ],
      },
      {
        title: "בלי תשלום, בלי אחריות",
        items: ["הניסיון בחינם. הוא ניתן כמו שהוא, בלי התחייבות שיתאים למטרה מסוימת או שלא יהיו בו תקלות."],
      },
    ],
  };
}
