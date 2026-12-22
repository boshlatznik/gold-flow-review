/**
 * מסלול הפקע — מה שה־QR בשלט המשטח ובתווית המיכל פותח (בעלים 29.10.2026: "flow יפה וציורי שמראה את מה שעברה הפקע /
 * הקרטון… שמות של עובדים, זמנים למכונות"). כאן החלק הטהור: חיתוך התחנות לפי רגע (משטח שיצא / מיכל שנסגר), משכים,
 * והכתובת שב־QR. השרת: api/flow.ts; המסך: routes/_app/f.tsx.
 *
 * לא עושה: לא ניגש למסד ולא מצייר.
 */

export type FlowRun = {
  machine: string;
  operator: string;
  startedAt: string;
  setupDoneAt: string;
  finishedAt: string;
  good: number;
  scrap: number;
  phase: string;
};

export type FlowStep = {
  centerId: string;
  center: string;
  /** done — עברה; active — כאן עכשיו; pending — עוד לא (בהמשך הדרך) */
  status: "done" | "active" | "pending";
  woNo: string;
  runs: FlowRun[];
};

/** משטח שעבר בין פקע לתת־פקע, או גיליון משותף (קומבינציה) שממנו נפתחה */
export type FlowHop = {
  kind: "pallet" | "combo";
  palletNo: string;
  fromWoNo: string;
  toWoNo: string;
  qty: number;
  from: string;
  to: string;
  by: string;
  machine: string;
  at: string;
};

export type FlowNode = { type: "step"; step: FlowStep } | { type: "hop"; hop: FlowHop };

export type FlowView = {
  /** pallet — שלט משטח; box — תווית מיכל; job — פקע */
  kind: "pallet" | "box" | "job";
  code: string;
  woNo: string;
  palletNo: string;
  customer: string;
  itemCode: string;
  description: string;
  lot: string;
  qty: number;
  /** מיכל: מספרו מתוך כמה, ומתי נסגר */
  boxNo: number;
  boxCount: number;
  closedAt: string;
  nodes: FlowNode[];
};

type StepRow = { id: string; seq: number; centerId: string; status: string };
type RunRow = FlowRun & { stepId: string };

/**
 * התחנות של פקע אחת במסלול. cutoff — הרגע שבו המשטח / המיכל יצא ממנה: רק ריצות שהתחילו עד אז, והתחנות עד זו שבה
 * הייתה אז (מה שאחריה — של הפקע, לא של המשטח). בלי cutoff — כל הדרך, כולל מה שעוד לפניה.
 */
export function flowSteps(woNo: string, steps: StepRow[], runs: RunRow[], cutoff: string, nameOf: (id: string) => string): FlowStep[] {
  const sorted = [...steps].sort((a, b) => a.seq - b.seq);
  const before = cutoff ? runs.filter((r) => r.startedAt && r.startedAt <= cutoff) : runs;
  let kept = sorted;
  if (cutoff) {
    const ran = new Set(before.map((r) => r.stepId));
    const last = sorted.reduce((max, s) => (ran.has(s.id) ? Math.max(max, s.seq) : max), -1);
    // אין ריצות לפני הרגע (פקע ישנה / יבוא): התחנות שכבר נסגרו
    kept = last >= 0 ? sorted.filter((s) => s.seq <= last) : sorted.filter((s) => s.status === "done");
  }
  return kept.map((s) => {
    // ריצה שהמשיכה אחרי שהמשטח יצא — עד הרגע שיצא
    const mine = before
      .filter((r) => r.stepId === s.id)
      .map(({ stepId: _stepId, ...run }) => (cutoff && (!run.finishedAt || run.finishedAt > cutoff) ? { ...run, finishedAt: cutoff } : run));
    // עד הרגע — כל מה שנשאר בדרך כבר עבר
    const status: FlowStep["status"] = cutoff || s.status === "done" ? "done" : s.status === "active" ? "active" : "pending";
    return { centerId: s.centerId, center: nameOf(s.centerId), status, woNo, runs: mine };
  });
}

/** "1:25 ש׳" / "40 דק׳" — משך בין שני רגעים; ריק כשחסר אחד מהם */
export function spanText(from: string, to: string): string {
  if (!from || !to) return "";
  const min = Math.round((Date.parse(to) - Date.parse(from)) / 60000);
  if (!Number.isFinite(min) || min < 1) return "";
  if (min < 60) return `${min} דק׳`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h >= 48 ? `${Math.round(h / 24)} ימים` : `${h}:${String(m).padStart(2, "0")} ש׳`;
}

/**
 * הכתובת שב־QR: קצרה (גרסה 3–4 של QR, מודולים גדולים), נפתחת במצלמה של כל טלפון. c — המשטח / הפקע (בלי האות מ),
 * b — קוד המיכל. גם במיכל יש c: סריקה בתחנה נכנסת לפקע כמו קודם (jobFromScan).
 */
export function flowUrl(origin: string, target: { code: string; box?: string }): string {
  const base = origin.replace(/\/+$/, "");
  // רק ה־"+" מקודד: ב־query "+" הוא רווח, ומספר של פקע מאוחדת (A+B+C) הגיע לדף כ"A B C" (29.11). שאר המספר (245353/2) כמו שהיה — אותו QR
  const code = target.code.replace(/\+/g, "%2B");
  return target.box ? `${base}/f?b=${target.box}&c=${code}` : `${base}/f?c=${code}`;
}

/** מסריקה: הכתובת של המסלול → המשטח / הפקע (c) והמיכל (b). null — לא כתובת מסלול */
export function flowFromScan(text: string): { code: string; box: string } | null {
  const t = text.trim();
  if (!/^https?:\/\/[^\s/]+\/f\?/i.test(t)) return null;
  // שלט ישן: "+" גולמי; שלט חדש: %2B (ו־%2F ל־/) — מפוענח כאן
  const raw = t.match(/[?&]c=([A-Za-z0-9/+%-]{3,120})/)?.[1] ?? "";
  let code = raw;
  try {
    code = decodeURIComponent(raw);
  } catch {
    code = raw;
  }
  code = code.slice(0, 80);
  const box = t.match(/[?&]b=([A-Za-z0-9-]{3,40})/)?.[1] ?? "";
  return code || box ? { code: code.toUpperCase(), box: box.toUpperCase() } : null;
}
