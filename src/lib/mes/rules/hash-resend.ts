/**
 * שליחה חוזרת של תעודה אחת לחשבשבת (תיקון חירום 23.11, D): הקלט והמגבלות. טהור (בלי מסד): hash-resend.server.ts משתמש בו, והפעולה במסך
 * (api/hash-export) מאמתת איתו את הקלט. תעודה אחת בלבד בכל בקשה.
 */
import { MesError } from "@/lib/mes/api/core";

export const HASH_RESEND_PER_HOUR = 10;
export const HASH_RESEND_PER_NOTE = 3;
/** תעודה שנשלחה לקליטה לפני פחות מזה — הדיווח עוד לא חזר, שליחה נוספת הייתה כפילות */
export const HASH_RESEND_IN_FLIGHT_MINUTES = 20;

export type ResendInput = { id: string; docNo: string };
export type ResendResult = { id: string; docNo: string; state: "queued" | "already-queued"; note: string };

/** תעודה אחת בלבד: מזהה או מספר. רשימה / כמה מספרים — סירוב (בלי שליחה בכמות) */
export function resendInput(raw: unknown): ResendInput {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  for (const key of ["ids", "docNos", "notes", "all"]) if (o[key] !== undefined) throw new MesError("שליחה חוזרת היא לתעודה אחת בכל בקשה (id או docNo)");
  const id = typeof o.id === "string" ? o.id.trim().slice(0, 80) : "";
  const docNo = typeof o.docNo === "string" ? o.docNo.trim().slice(0, 40) : typeof o.doc_no === "string" ? o.doc_no.trim().slice(0, 40) : "";
  if (Array.isArray(o.id) || Array.isArray(o.docNo)) throw new MesError("שליחה חוזרת היא לתעודה אחת בכל בקשה (id או docNo)");
  if (!id && !docNo) throw new MesError("חסר id או docNo של התעודה");
  return { id, docNo };
}

