/**
 * GOLD FLOW Server, שלב 18 (offline 7a, docs/specs/gold-flow-server.md §12, gold-server-host.md §8): התמונה של מה שהמפעל עובד עליו,
 * לקריאה בלבד, שהשרת במפעל מושך כל 5 דקות בשעות העבודה ומציג בדף ברשת המקומית כשאין אינטרנט.
 * GET /api/server/offline — מחשב של המפעל שהמודול `offline` דולק בו בלבד (serverMayCall). טהור, בלי מסד: השרת והבדיקות משתמשים כאן.
 *
 * מה יש בתמונה, ורק זה (רשימת שדות סגורה; שום שורה לא יוצאת כמו שהיא במסד):
 *   • התחנות הפעילות של המפעל, בסדר שלהן;
 *   • הפקעות שברצפה (released / held) עם המסלול שלהן — מזה התור של כל תחנה;
 *   • תעודות המשלוח של היום (לא טיוטה, לא מבוטלת) עם השורות שלהן.
 * אין מחירים, אין סכומים, אין מספור חדש ואין שום דבר של חשבשבת (7c: אלה תמיד רק באתר), ואין סיסמאות או קודים של עובדים.
 */

export const OFFLINE_JOBS_MAX = 2000;
export const OFFLINE_NOTES_MAX = 500;
/** טקסט חופשי ארוך (פרטים, הערות) נחתך: הדף מציג, לא שומר ארכיון */
export const OFFLINE_TEXT_MAX = 2000;
/** סדר גרסת התמונה: הסוכן בודק אותה ומסרב לגרסה שהוא לא מכיר */
export const OFFLINE_SNAPSHOT_V = 1;

export type OfflineStage = { id: string; name: string };
export type OfflineStep = { seq: number; center: string; status: string };
export type OfflineJob = {
  wo: string;
  jobNo: string;
  orderNo: string;
  customer: string;
  itemCode: string;
  description: string;
  details: string;
  qty: number;
  dueDate: string;
  jobType: string;
  status: string;
  steps: OfflineStep[];
  /** התחנה שהפקע נמצאת בה עכשיו (השלב הפעיל הראשון), או "" */
  at: string;
};
export type OfflineNoteLine = { jobNo: string; orderNo: string; itemCode: string; description: string; qty: number };
export type OfflineNote = { docNo: string; customer: string; address: string; method: string; status: string; lines: OfflineNoteLine[] };
export type OfflineSnapshot = {
  ok: true;
  v: number;
  at: string;
  day: string;
  plant: string;
  stages: OfflineStage[];
  jobs: OfflineJob[];
  /** תור לכל תחנה: מספרי הפקעות שהשלב הפעיל שלהן שם, לפי תאריך אספקה */
  queues: Record<string, string[]>;
  notes: OfflineNote[];
  truncated: { jobs: boolean; notes: boolean };
};

const text = (v: unknown, max = 300) => (typeof v === "string" ? v : v == null ? "" : String(v)).slice(0, max);
const int = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
};
const ymd = (v: unknown) => {
  const s = text(v, 40);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : "";
};

export type JobRow = { id: string; wo_no: unknown; job_no: unknown; order_no: unknown; customer: unknown; item_code: unknown; description: unknown; details: unknown; qty: unknown; due_date: unknown; job_type: unknown; status: unknown };
export type StepRow = { work_order_id: string; seq: unknown; center_id: unknown; status: unknown };
export type NoteRow = { id: string; doc_no: unknown; customer: unknown; ship_address: unknown; delivery_method: unknown; status: unknown };
export type NoteLineRow = { delivery_id: string; job_no: unknown; order_no: unknown; item_code: unknown; description: unknown; qty: unknown };

/** בונה את התמונה מהשורות שנקראו. רק השדות שברשימה; שאר העמודות של השורה (אם נשלחו) לא עוברות */
export function buildOfflineSnapshot(input: {
  at: Date;
  day: string;
  plant: string;
  stages: { id: unknown; name: unknown }[];
  jobs: JobRow[];
  steps: StepRow[];
  notes: NoteRow[];
  lines: NoteLineRow[];
}): OfflineSnapshot {
  const stepsOf = new Map<string, OfflineStep[]>();
  for (const s of input.steps) {
    const list = stepsOf.get(s.work_order_id) ?? [];
    list.push({ seq: int(s.seq), center: text(s.center_id, 60), status: text(s.status, 20) });
    stepsOf.set(s.work_order_id, list);
  }
  const jobRows = input.jobs.slice(0, OFFLINE_JOBS_MAX);
  const jobs: OfflineJob[] = jobRows.map((r) => {
    const steps = (stepsOf.get(r.id) ?? []).sort((a, b) => a.seq - b.seq);
    return {
      wo: text(r.wo_no, 40),
      jobNo: text(r.job_no, 40),
      orderNo: text(r.order_no, 40),
      customer: text(r.customer),
      itemCode: text(r.item_code, 80),
      description: text(r.description),
      details: text(r.details, OFFLINE_TEXT_MAX),
      qty: int(r.qty),
      dueDate: ymd(r.due_date),
      jobType: text(r.job_type, 40),
      status: text(r.status, 20),
      steps,
      at: steps.find((s) => s.status === "active")?.center ?? "",
    };
  });
  const queues: Record<string, string[]> = {};
  for (const j of [...jobs].sort((a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999") || a.wo.localeCompare(b.wo))) {
    if (!j.at) continue;
    (queues[j.at] ??= []).push(j.wo);
  }
  const linesOf = new Map<string, OfflineNoteLine[]>();
  for (const l of input.lines) {
    const list = linesOf.get(l.delivery_id) ?? [];
    list.push({ jobNo: text(l.job_no, 40), orderNo: text(l.order_no, 40), itemCode: text(l.item_code, 80), description: text(l.description), qty: int(l.qty) });
    linesOf.set(l.delivery_id, list);
  }
  const notes = input.notes.slice(0, OFFLINE_NOTES_MAX).map((n) => ({
    docNo: text(n.doc_no, 40),
    customer: text(n.customer),
    address: text(n.ship_address),
    method: text(n.delivery_method, 20),
    status: text(n.status, 20),
    lines: linesOf.get(n.id) ?? [],
  }));
  return {
    ok: true,
    v: OFFLINE_SNAPSHOT_V,
    at: input.at.toISOString(),
    day: input.day,
    plant: text(input.plant, 120),
    stages: input.stages.map((s) => ({ id: text(s.id, 60), name: text(s.name, 120) })).filter((s) => s.id),
    jobs,
    queues,
    notes,
    truncated: { jobs: input.jobs.length > OFFLINE_JOBS_MAX, notes: input.notes.length > OFFLINE_NOTES_MAX },
  };
}

/** המפתחות של כל רמה בתמונה — הבדיקה מוודאת ששום שדה אחר (מחיר, סוד, קוד) לא נכנס */
export const OFFLINE_KEYS = {
  job: ["wo", "jobNo", "orderNo", "customer", "itemCode", "description", "details", "qty", "dueDate", "jobType", "status", "steps", "at"],
  note: ["docNo", "customer", "address", "method", "status", "lines"],
  line: ["jobNo", "orderNo", "itemCode", "description", "qty"],
} as const;
