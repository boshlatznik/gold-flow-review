/**
 * משטח שנסגר בתנועת תיקון ידנית (fix) ולא בתעודת משלוח (CTO 23.11: 1003424/15 ו־/16 של לקוח א, הזמנה 26/00070, נסגרו בתיקון ה־SQL
 * fix-ship-q-2211 סומנו נשלחו וסגורים, אף שלא יצאו באף תעודה). הכללים כאן, בלי מסד:
 * • closedByFix: האם המשטח סגור בגלל תיקון (התנועה האחרונה שמשנה מצב היא fix) — ואז אפשר להחזיר אותו לממתין למשלוח.
 * • reopenPlan: מה משחזרים — מהצילום שבתנועה, ואם התיקון נכתב בלי צילום ('{}', כמו כל תיקוני ה־SQL) — מחשבים מהמסלול.
 * • lateRemainders: סגירת יתרה / שארית לא סוגרת משטח שנוצר אחרי התעודה האחרונה של ההזמנה (הם מדלגים עליו, ואומרים איזה).
 * • reportRow: מוכן מול מונפק לדוח (מספרים וקוד, בלי טקסט: המסך מתרגם). המלאי עצמו לא משתנה כאן — תיקון מלאי (stock_fixes) הוא הדרך היחידה לתקן.
 * לא עושה: לא כותב ולא קורא מהמסד.
 */

/** תנועות שלא משנות את מצב המשטח: לא נחשבות כ"התנועה האחרונה" */
export const NEUTRAL_MOVE_KINDS = ["reprint", "trait", "order", "mail", "stock", "undo"] as const;

export type MoveRow = { id: string; kind: string; summary: string; at: string; snapshot: string; undone?: boolean };
export type PalletState = { status: string; legacyShipped: boolean };

/**
 * צילום מצב שאפשר לשחזר ממנו (לפני הסגירה). שני צורות: הצילום המלא של captureSnap (steps עם seq, runs) והצילום הרזה שתיקון 22.11 כתב:
 * {"status","legacyShipped","steps":[{"id","centerId","status"}]} — שם משחזרים את הסטטוס של כל שלב לפי המזהה שלו. תיקוני SQL ישנים כתבו '{}': אין צילום.
 */
export type SnapStep = { id: string; centerId?: string; status: string; seq?: number; queuePos?: number | null; rework?: boolean; split?: boolean; cutMult?: boolean };
export type UsableSnap = { status: string; legacyShipped?: boolean; qty?: number; steps: SnapStep[]; runs?: unknown[] };

export function usableSnap(text: string): UsableSnap | null {
  try {
    const snap = JSON.parse(text || "{}") as Partial<UsableSnap>;
    if (!snap || typeof snap.status !== "string" || !Array.isArray(snap.steps) || !snap.steps.length) return null;
    if (!snap.steps.every((s) => s && typeof s.id === "string" && s.id && typeof s.status === "string")) return null;
    return snap as UsableSnap;
  } catch {
    return null;
  }
}

/** הצילום המלא (כל שלב עם seq, ויש runs) משוחזר בשלמותו; הרזה — רק הסטטוסים לפי מזהה */
export const fullSnap = (snap: UsableSnap): boolean => Array.isArray(snap.runs) && snap.steps.every((s) => typeof s.seq === "number" && typeof s.centerId === "string");

/** תיקון החירום של 22.11 (המשטחים שנסגרו "נשלחו" בלי תעודה): התג שמזהה את התנועה שלו (במזהה או בטקסט) */
export const FIX_TAG = "fix-ship-q-2211";

/** תנועות שמוכיחות שהמשטח יצא באמת: משטח שיש עליו כזו לא נחשב "נסגר בתיקון", גם בלי קישור לתעודה */
export const SHIPMENT_KINDS = ["shipped", "delivered"] as const;

/**
 * הוכחה שהתנועה היא זו שסגרה את המשטח (ולא תיקון אחר, שלא קשור): הוא נושא את התג של התיקון, או שהצילום שבו הוא המצב שלפני הסגירה (לא סגור, ויש שלב פעיל).
 * צילום שכבר סגור — התיקון בא אחרי הסגירה ולא סגר אותה: אין הוכחה, גם עם תג.
 */
export function closureProof(move: MoveRow, tag = FIX_TAG): "tag" | "snapshot" | null {
  const snap = usableSnap(move.snapshot);
  if (snap && snap.status === "done") return null;
  if (`${move.id} ${move.summary}`.toLowerCase().includes(tag.toLowerCase())) return "tag";
  if (snap && snap.steps.some((st) => st.status === "active")) return "snapshot";
  return null;
}

/**
 * המשטח סגור בגלל תיקון שזוהה? מחזיר את התנועה שסגרה אותו. שלושה תנאים: (1) התנועה האחרונה שמשנה מצב היא fix, (2) יש הוכחה שהיא הסוגרת (closureProof),
 * (3) אין על המשטח תנועת משלוח אמיתית (shipped / delivered, לא מבוטלת) — משטח שיצא, גם אם הקישור שלו לתעודה חסר (תעודות ישנות), לא חוזר, ותיקון מאוחר לא הופך אותו לחוזר.
 */
export function closedByFix(moves: MoveRow[], state: PalletState, tag = FIX_TAG): MoveRow | null {
  if (state.status !== "done") return null;
  const live = moves.filter((m) => !m.undone && !(NEUTRAL_MOVE_KINDS as readonly string[]).includes(m.kind));
  if (live.some((m) => (SHIPMENT_KINDS as readonly string[]).includes(m.kind))) return null;
  const last = [...live].sort((x, y) => x.at.localeCompare(y.at) || x.id.localeCompare(y.id)).at(-1);
  return last && last.kind === "fix" && closureProof(last, tag) ? last : null;
}

export type StepRow = { id: string; seq: number; center_id: string; status: string };

/** מה משחזרים: מהצילום (הצילום הוא המצב שלפני הסגירה) או — בלעדיו — המסלול כמו שהוא עם שלב המשלוח האחרון פעיל */
export type ReopenPlan = { from: "snapshot"; snap: UsableSnap; full: boolean } | { from: "derived"; activate: string | null; addShipSeq: number | null };

export function reopenPlan(move: MoveRow, steps: StepRow[]): ReopenPlan {
  const snap = usableSnap(move.snapshot);
  // צילום שבו המשטח כבר סגור אינו "לפני הסגירה"
  if (snap && snap.status !== "done" && snap.steps.some((s) => s.status === "active")) return { from: "snapshot", snap, full: fullSnap(snap) };
  const ship = [...steps].filter((s) => s.center_id === "ship").sort((a, b) => a.seq - b.seq).at(-1);
  if (ship) return { from: "derived", activate: ship.id, addShipSeq: null };
  return { from: "derived", activate: null, addShipSeq: Math.max(0, ...steps.map((s) => s.seq)) + 1 };
}

/** החזרה אפשרית רק לשורה שאינה בתעודה ולא בסריקה */
export function onNoteText(docNos: string[]): string {
  return `המשטח מופיע בתעודה ${docNos.join(", ")} — אי אפשר להחזיר אותו לממתין למשלוח`;
}

export const REOPEN_NEEDS_REASON = "צריך לכתוב סיבה להחזרה";

export function reopenReasonOk(reason: string): string | null {
  const text = reason.trim();
  return text.length >= 3 ? text.slice(0, 300) : null;
}

/** יתרה / שארית: משטח שנוצר אחרי התעודה האחרונה של ההזמנה לא נסגר. אין תעודה בכלל — הכל נסגר כמו קודם */
export type LatePallet = { woId: string; woNo: string; createdAt: string };

export type LateSplit<T> = { close: T[]; skipped: T[]; /** תאריך שלא ניתן לקרוא: לא סוגרים כלום, ובודקים ידנית */ problem?: "last-note-date" | "pallet-date" };

/** אין תעודה בכלל — הכל נסגר כמו קודם. תאריך תעודה שלא ניתן לקרוא, או משטח בלי תאריך יצירה תקין — לא נסגר (דילוג והודעה), אף פעם לא ברירת מחדל הרסנית */
export function lateRemainders<T extends LatePallet>(pallets: T[], lastNoteAt: string | null): LateSplit<T> {
  if (!lastNoteAt) return { close: pallets, skipped: [] };
  const limit = Date.parse(lastNoteAt);
  if (!Number.isFinite(limit)) return { close: [], skipped: pallets, problem: pallets.length ? "last-note-date" : undefined };
  const late = (p: T) => !(Date.parse(p.createdAt) <= limit);
  const skipped = pallets.filter(late);
  const unreadable = pallets.some((p) => !Number.isFinite(Date.parse(p.createdAt)));
  return { close: pallets.filter((p) => !late(p)), skipped, ...(unreadable ? { problem: "pallet-date" as const } : {}) };
}

/** שורת הדוח: מוכן מול מונפק (כמו המחסן: כולל תיקוני מלאי), וההפרש. fix = "לבדוק ולתקן בתיקון מלאי"; המסך מתרגם, וכאן רק מספרים */
export type ReportInput = { orderNo: string; orderCode: string; pallets: number; ready: number; issued: number };
export type ReportRow = ReportInput & { available: number; hidden: number; suggest: "stock-fix" | "none" };

export function reportRow(r: ReportInput): ReportRow {
  const raw = r.ready - r.issued;
  const hidden = raw < 0 ? -raw : 0;
  return { ...r, available: Math.max(0, raw), hidden, suggest: hidden > 0 ? "stock-fix" : "none" };
}
