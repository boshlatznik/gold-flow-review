/**
 * הגדרות ← תיבת הזמנות ← למידה ובוטים (הבעלים 14.12.2026, הגדרות חלופה A שלב 7): ארבעת הכרטיסים שהיו בראש /approvals לבעלים — מפתח בוט
 * הקליטה, מיון התור (עם מפתח בוט ההודעות ותיעוד הזמנות שהוקלדו), זיכרון הפריטים והמודל הזול שמספיק. אותם רכיבים בדיוק, באותו סדר;
 * בקובץ אחד כדי שייטענו יחד (קובץ אחד להורדה, לא ארבעה). מי רואה: inboxSectionsFor (בעלים), והשרת בודק בעלים בכל אחד.
 */
import { IntakeBotKey } from "@/components/intake-bot-key";
import { IntakeTriagePanel } from "@/components/intake-triage-panel";
import { IntakeMemoryPanel } from "@/components/intake-memory-panel";
import { IntakeModelPanel } from "@/components/intake-model-panel";

export function InboxLearningCards() {
  return (
    <>
      <IntakeBotKey />
      <IntakeTriagePanel />
      <IntakeMemoryPanel />
      <IntakeModelPanel />
    </>
  );
}
