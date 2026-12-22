/**
 * אישור QA למשטח (תשובת בעלים 22.11): מאשרים הבעלים, עובד המחסן (מכונה בתחנת "ממתין למשלוח"), מנהל ייצור או אדמיניסטרציה.
 * ברירת המחדל לכל משטח; הגדרה למפעל הופכת את זה לאישור אחד לכל הפקע. בלי הגדרה (null) — אין QA במפעל, לא עוצר.
 */
import { hasRole, isPartner, type Who } from "@/lib/mes/rules/roles";

export const QA_SCOPES = ["pallet", "job"] as const;
export type QaScope = (typeof QA_SCOPES)[number];
export const isQaScope = (v: unknown): v is QaScope => typeof v === "string" && (QA_SCOPES as readonly string[]).includes(v);

export function canApproveQa(who: Who & { trial?: unknown }, machines: { centerId: string }[]): boolean {
  if (isPartner(who) || who.trial) return false;
  if (hasRole(who, "owner", "admin", "production")) return true;
  return who.role === "operator" && machines.some((m) => m.centerId === "ship");
}

/** מצב ה־QA של משטח לפי ההגדרה והאישורים */
export function qaOf(scope: QaScope | null, palletOk: boolean, jobOk: boolean): "ok" | "pending" | "none" {
  if (!scope) return "none";
  return (scope === "pallet" ? palletOk : jobOk) ? "ok" : "pending";
}

/** משטח שממתין למשלוח, עם האישור שחל עליו (אם יש) */
export type QaPallet = { woId: string; woNo: string; orderId: string; jobNo: string; customer: string; qty: number; by: string; at: string };
/** שורה במסך: משטח אחד (לכל משטח) או פקע שלם (לפקע). woId = משטח ששולחים לאישור */
export type QaGroup = { key: string; woId: string; jobNo: string; customer: string; palletNos: string[]; qty: number; state: "ok" | "pending"; by: string; at: string };

/** מה מציגים: לכל משטח שורה, או שורה אחת לפקע. הממתינים קודם. בלי הגדרה — כלום */
export function qaGroups(scope: QaScope | null, pallets: QaPallet[]): QaGroup[] {
  if (!scope) return [];
  const out = new Map<string, QaGroup>();
  for (const p of pallets) {
    const key = scope === "pallet" ? p.woId : p.orderId;
    const g = out.get(key);
    if (g) {
      g.palletNos.push(p.woNo);
      g.qty += p.qty;
    } else out.set(key, { key, woId: p.woId, jobNo: p.jobNo, customer: p.customer, palletNos: [p.woNo], qty: p.qty, state: p.at ? "ok" : "pending", by: p.by, at: p.at });
  }
  return [...out.values()].sort((a, b) => Number(a.state === "ok") - Number(b.state === "ok"));
}
