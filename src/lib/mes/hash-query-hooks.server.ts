/**
 * מה שהכתובת של הסוכן (routes/api/hash-query/$.ts) נותנת לממסר של חשבשבת (hash-query.server.ts handleHashQuery): מה עושים עם התשובות
 * לבקשות של השרת עצמו. הממסר לא מייבא את זה בעצמו: הסימון "נמסרה" עובר דרך dispatch.server, שמגיע (דרך הרכש וחומרי הגלם) בחזרה לממסר
 * (hash-bell.test: "no import in a cycle"). את הכתובת אף קובץ לא מייבא, אז מכאן אין מעגל.
 */
import type { RelayHooks } from "@/lib/mes/hash-query.server";

export const relayHooks: RelayHooks = {
  // התעודות שמחכות למשלוח, מול חשבשבת פעם בשעה (הבעלים 14.12): מה שחויב מסומן "נמסרה"
  notesAnswer: async (plantId, params, raw, today) => (await import("@/lib/mes/note-hash-check-apply.server")).applyNotesAnswer(plantId, params, raw, today),
};
