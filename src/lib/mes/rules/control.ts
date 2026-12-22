/**
 * לוח הבקרה של הרצפה: כללים טהורים מעל אירועים שכבר נרשמים — בלי חיישן, בלי OEE, בלי מהירות.
 *
 * • timeline: לכל שלב בפקע — מתי נכנס (סיום התחנה הקודמת, או השחרור), מתי יצא (סיום אחרון), שהייה והמתנה לפני ריצה.
 * • readiness: רמזור למשמרת הבאה — רק לפי שדות שקיימים (שוחררה, חומר, סכין). חסר = צהוב, לא אדום.
 * • groupKey: קיבוץ להצעת סדר עבודה ידנית (מצע / פויל / לכה / סכין), כדי לקצר החלפות.
 *
 * לא עושה: לא קורא למסד (control-api.ts), לא משנה תור ולא משחרר.
 */
import type { OrderSpec } from "@/lib/mes/catalog";

const HOUR = 3_600_000;

export type StepIn = {
  stepId: string;
  woId: string;
  seq: number;
  centerId: string;
  status: string;
  rework: boolean;
  /** זמן השחרור (ms) */
  relAt: number | null;
  firstStart: number | null;
  lastFinish: number | null;
  runH: number;
  setupH: number;
  scrap: number;
  good: number;
};

export type StepT = StepIn & { entry: number | null; exit: number | null; dwellH: number | null; waitH: number | null };

/** כניסה ויציאה לכל שלב. כניסה = יציאה מהשלב הקודם; לשלב הראשון — השחרור (ואם אין — הריצה הראשונה) */
export function timeline(steps: StepIn[]): StepT[] {
  const byWo = new Map<string, StepIn[]>();
  for (const s of steps) byWo.set(s.woId, [...(byWo.get(s.woId) ?? []), s]);
  const out: StepT[] = [];
  for (const list of byWo.values()) {
    list.sort((a, b) => a.seq - b.seq);
    let prevExit: number | null = null;
    list.forEach((s, i) => {
      const entry = i === 0 ? s.relAt ?? s.firstStart : prevExit;
      const exit = s.status === "done" ? s.lastFinish : null;
      out.push({
        ...s,
        entry,
        exit,
        dwellH: entry !== null && exit !== null ? Math.max(0, (exit - entry) / HOUR) : null,
        waitH: entry !== null && s.firstStart !== null ? Math.max(0, (s.firstStart - entry) / HOUR) : null,
      });
      prevExit = exit;
    });
  }
  return out;
}

/** שעות מאז הכניסה, לשלב שעוד פעיל */
export function dwellNow(step: StepT, now: number): number | null {
  return step.entry === null ? null : Math.max(0, (now - step.entry) / HOUR);
}

/** תחנות גימור: הפחת שלהן מוצג בנפרד מפחת ההדפסה */
export const FINISHING = ["cut", "die", "paper", "pack"];
/** תחנות שהרמזור בודק לפני עלייה */
export const READY_STATIONS = ["print", "foil", "uv", "die"];

export type Check = { key: "released" | "material" | "die"; label: string; ok: boolean; note: string };

/** רמזור: רק מה שקיים במערכת. בדיקת אישור לקוח לא נכנסת — אין שדה כזה */
export function readiness(status: string, spec: Partial<OrderSpec>, route: string[]): Check[] {
  const checks: Check[] = [{ key: "released", label: "שוחררה", ok: status === "released", note: status === "released" ? "" : "עדיין בשחרור" }];
  const material = [spec.material, spec.gsm].filter(Boolean).join(" ");
  checks.push({
    key: "material",
    label: "חומר",
    ok: Boolean(material),
    note: material ? [material, spec.materialSource].filter(Boolean).join(" · ") : "חסר חומר במפרט",
  });
  if (route.includes("die")) {
    const tool = spec.dieTool || spec.die || "";
    checks.push({ key: "die", label: "סכין / מבלט", ok: Boolean(tool && tool !== "לא"), note: tool || "חסר סכין במפרט" });
  }
  return checks;
}

/** מפתח קיבוץ לסדר עבודה: מה שמחליפים בין עבודות בתחנה */
export function groupKey(centerId: string, spec: Partial<OrderSpec>): string {
  const pick = (...v: (string | undefined)[]) => v.map((x) => (x ?? "").trim()).filter(Boolean).join(" · ");
  if (centerId === "print") return pick(spec.material, spec.gsm ? `${spec.gsm} גר׳` : "", spec.sheetW && spec.sheetL ? `${spec.sheetW}×${spec.sheetL}` : "");
  if (centerId === "foil") return pick(spec.foil, spec.foilNote);
  if (centerId === "uv") return pick(spec.varnish);
  if (centerId === "die") return pick(spec.dieTool || spec.die);
  return "";
}

export function hoursText(h: number): string {
  if (h < 1) return `${Math.round(h * 60)} דק׳`;
  return `${h >= 10 ? Math.round(h) : Math.round(h * 10) / 10} ש׳`;
}
