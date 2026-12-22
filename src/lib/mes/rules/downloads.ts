/**
 * הורדות (הבעלים 2.12.2026: "כל ההורדות במקום אחד"): GOLD FLOW Server, אפליקציית הנהג ואפליקציית הטאבלט בעמוד אחד (/downloads),
 * לבעלים ולאדמיניסטרציה. כאן מה שהעמוד והשרת חולקים: איפה כל אפליקציה, איך קוראים את הגרסה שלה, ו"מה חדש".
 *
 * אפליקציית הנהג היא אפליקציית אנדרואיד (המאגר GoldFlowDriver/gold-flow-driver): מעקב מיקום בשירות חזית בשעות העבודה, תור חתימות
 * לא מקוון, עדכון עצמי. דף ההורדה שלה ו־version.json שלה באתר נפרד (GoldFlowDriver/driver-site), ולכן הגרסה נקראת בשרת.
 * אפליקציית הטאבלט היא האפליקציה שב־android/ (Device Owner, Lock Task): הקובץ ו־version.json שלה ב־public/tablet/ (rules/tablet).
 */

import type { ServerDownload } from "@/lib/mes/rules/gold-server-release";

/** מה שהשרת מחזיר לעמוד: החבילה של GOLD FLOW Server (null = עוד לא פורסמה) וגרסת אפליקציית הנהג (null = לא ידועה כרגע) */
export type Downloads = { server: ServerDownload; driverVersion: string | null };

export const DRIVER_SITE = "https://gold-flow-driver-site.vercel.app/";
export const DRIVER_VERSION_URL = `${DRIVER_SITE}version.json`;

/** הגרסה מ־version.json של דף ההורדה של הנהג ({ versionCode, versionName, sha256 }); null כשאין או שהיא לא תקינה */
export function readDriverVersion(v: unknown): string | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const { versionCode, versionName } = v as Record<string, unknown>;
  if (!Number.isInteger(versionCode) || (versionCode as number) < 1) return null;
  if (typeof versionName !== "string" || !/^\d{1,4}(\.\d{1,4}){1,3}$/.test(versionName)) return null;
  return versionName;
}

export type DownloadApp = "server" | "driver" | "tablet";

/**
 * "מה חדש" לכל אפליקציה: הגרסה שהרשימה מתארת, ומפתחות הטקסט (בכל ארבעת הספרים). כשהגרסה שבאוויר אחרת, העמוד כותב לאיזו גרסה
 * הרשימה שייכת במקום להציג אותה כאילו היא של הגרסה הנוכחית. בדיקה מחזיקה את הטאבלט ואת השרת שווים לקבצי הגרסה שלהם, כך
 * שגרסה חדשה בלי "מה חדש" מעודכן נעצרת ב־CI.
 */
export const WHATS_NEW = {
  server: { version: "0.28.7", keys: ["dls.new.server.printhost.1", "dls.new.server.selfdump.1", "dls.new.server.ciadmins.1", "dls.new.server.gate.1", "dls.new.server.bksite.1", "dls.new.server.wslsystem.1", "dls.new.server.wslkernel.1", "dls.new.server.rolemods.1", "dls.new.server.duty.1", "dls.new.server.duty.2", "dls.new.server.printbk.1", "dls.new.server.printbk.2", "dls.new.server.cilog.1", "dls.new.server.lumen.1", "dls.new.server.entrance.1", "dls.new.server.groups.1", "dls.new.server.nodown.1", "dls.new.server.setroles.1", "dls.new.server.ciwin.1", "dls.new.server.itemfull.1", "dls.new.server.one.1", "dls.new.server.auto.1", "dls.new.server.auto.2", "dls.new.server.roles.1", "dls.new.server.acct.1", "dls.new.server.qa.1", "dls.new.server.qa.2", "dls.new.server.qa.3", "dls.new.server.admin.1", "dls.new.server.ci.1", "dls.new.server.kiosk.1", "dls.new.server.kiosk.2", "dls.new.server.backup.1", "dls.new.server.backup.2", "dls.new.server.w19.1", "dls.new.server.w19.2", "dls.new.server.w19.3", "dls.new.server.study.1", "dls.new.server.local.1", "dls.new.server.local.2", "dls.new.server.local.3", "dls.new.server.int.1", "dls.new.server.int.2", "dls.new.server.int.3", "dls.new.server.key.1", "dls.new.server.off.1", "dls.new.server.off.2", "dls.new.server.off.3", "dls.new.server.imp.1", "dls.new.server.imp.2", "dls.new.server.q.1", "dls.new.server.q.2", "dls.new.server.q.3", "dls.new.server.print.1", "dls.new.server.print.2", "dls.new.server.print.3", "dls.new.server.main.1", "dls.new.server.main.2", "dls.new.server.erp.1", "dls.new.server.erp.2", "dls.new.server.1", "dls.new.server.2", "dls.new.server.3", "dls.new.server.p1", "dls.new.server.p2", "dls.new.server.p3"] },
  driver: { version: "1.0.16", keys: ["dls.new.driver.1", "dls.new.driver.2", "dls.new.driver.3"] },
  tablet: { version: "1.0.6", keys: ["dls.new.tablet.1", "dls.new.tablet.2"] },
} as const satisfies Record<DownloadApp, { version: string; keys: readonly string[] }>;

/** "מה חדש" שייך לגרסה שבאוויר? (null = הגרסה לא ידועה כרגע) */
export const newsMatches = (app: DownloadApp, live: string | null) => live !== null && WHATS_NEW[app].version === live;

/**
 * המדריך בתמונות להתקנה מ־Chrome (הבעלים 2.12.2026: בלי Google Play; components/install-guide.tsx): לכל שלב — הכיתוב, ומה מצויר
 * בטלפון (כותרת, הסבר, מתג, והכפתור שלוחצים עליו). מפתחות טקסט בכל ארבעת הספרים; בדיקה מחזיקה 4–5 שלבים ואת כל המפתחות.
 */
export type GuideStep = { caption: string; mock: { title: string; body?: string; toggle?: string; other?: string; tap?: string } };
export const INSTALL_GUIDE: readonly GuideStep[] = [
  { caption: "dlg.s1", mock: { title: "dlg.s1.title", body: "dlg.s1.body", tap: "dlg.s1.tap" } },
  { caption: "dlg.s2", mock: { title: "dlg.s2.title", body: "dlg.s2.body", other: "dlg.cancel", tap: "dlg.s2.tap" } },
  { caption: "dlg.s3", mock: { title: "dlg.s3.title", body: "dlg.s3.body", toggle: "dlg.s3.toggle" } },
  { caption: "dlg.s4", mock: { title: "dlg.s4.title", other: "dlg.cancel", tap: "dlg.s4.tap" } },
  { caption: "dlg.s5", mock: { title: "dlg.s5.title", body: "dlg.s5.body", other: "dlg.s5.other", tap: "dlg.s5.tap" } },
];

/**
 * The picture guide for GOLD FLOW Server on Windows (spec §8, the owner 7.12: "פשוט מפעילים למרות אזהרה"): download, SHA-256, trust the
 * certificate once, SmartScreen "Run anyway", the installer, the first-run wizard. Same drawn style as INSTALL_GUIDE, never real
 * screenshots. It never tells anyone to turn Smart App Control off (the Store-signed package passes it; `sgd.after`).
 */
export const SERVER_GUIDE: readonly GuideStep[] = [
  { caption: "sgd.s1", mock: { title: "sgd.s1.title", body: "sgd.s1.body", other: "sgd.s1.other", tap: "sgd.s1.tap" } },
  { caption: "sgd.s2", mock: { title: "sgd.s2.title", body: "sgd.s2.body", tap: "sgd.s2.tap" } },
  { caption: "sgd.s3", mock: { title: "sgd.s3.title", body: "sgd.s3.body", tap: "sgd.s3.tap" } },
  { caption: "sgd.s4", mock: { title: "sgd.s4.title", body: "sgd.s4.body", other: "sgd.s4.other", tap: "sgd.s4.tap" } },
  { caption: "sgd.s5", mock: { title: "sgd.s5.title", other: "sgd.s5.other", tap: "sgd.s5.tap" } },
  { caption: "sgd.s6", mock: { title: "sgd.s6.title", body: "sgd.s6.body", tap: "sgd.s6.tap" } },
];
