/**
 * "בדיקה בלי לסגור" של התור, החלק הטהור (מנהל הקליטה, 22.11): הנימוק לכל פריט, טקסט ההעתקה, ותנאי הכפתור "החל". המסך: components/queue-dry-run.tsx.
 */
import type { MessageKey } from "@/lib/i18n";
import type { QueueRecheck } from "@/lib/mes/api";
import { fmtDateTime } from "@/lib/mes/rules/dates";

export type Item = QueueRecheck["items"][number];
export type T = (key: MessageKey, vars?: Record<string, string | number>) => string;


/** התוויות של reconcile.ts (matched) → מפתחות תרגום */
const MATCHED: Record<string, MessageKey> = {
  "מספר הזמנה": "approvals.dry.m.number",
  "מספר הזמנה (כתיב קרוב)": "approvals.dry.m.numberLoose",
  "לקוח": "approvals.dry.m.customer",
  "מק״ט": "approvals.dry.m.item",
};
export const FROM: Record<string, MessageKey> = { document: "approvals.dry.from.document", subject: "approvals.dry.from.subject", body: "approvals.dry.from.body" };

export const why = (t: T, i: Item) => i.matched.map((m) => (MATCHED[m] ? t(MATCHED[m]) : m)).join(" + ");
export const order = (t: T, i: Item) => [i.orderCode || t("approvals.dry.order", { no: i.orderNo }), i.customer, i.jobs.length ? t("approvals.dry.jobs", { jobs: i.jobs.join(", ") }) : ""].filter(Boolean).join(" · ");

/** כמה ודאיים וכמה חלשים בתוצאה */
export const counts = (r: QueueRecheck) => {
  const sure = r.items.filter((i) => i.sure).length;
  return { sure, weak: r.items.length - sure };
};

/** "החל" זמין רק כשיש תוצאת בדיקה על המסך ויש מה לגעת בו: ודאיים, או חלשים כשסומן "כלול גם חלשות" (הצעד השני, אחרי הבדיקה) */
export const canApplyRecheck = (r: QueueRecheck | null | undefined, includeWeak = false): r is QueueRecheck => {
  if (!r || r.items.length === 0) return false;
  const c = counts(r);
  return includeWeak ? c.sure + c.weak > 0 : c.sure > 0;
};

/** טקסט האישור של "החל": שני המספרים בנפרד, ומה באמת יקרה — תלוי במתג של הסגירה האוטומטית ובסימון "כלול גם חלשות" */
export function applyConfirmText(t: T, r: QueueRecheck, includeWeak = false): string {
  const { sure, weak } = counts(r);
  if (r.autoClose) return includeWeak ? t("approvals.dry.confirmOnWeak", { sure, weak }) : t("approvals.dry.confirmOn", { sure, weak });
  return includeWeak ? t("approvals.dry.confirmOffWeak", { sure, weak }) : t("approvals.dry.confirmOff", { sure, weak });
}

/** הרשימה כטקסט להדבקה: ספירות, ואז כל פריט בשורה אחת */
export function dryRunText(t: T, r: QueueRecheck): string {
  const line = (i: Item) =>
    `• ${i.subject || "—"} · ${i.sender || "—"} · ${i.receivedAt ? fmtDateTime(i.receivedAt) : "—"} → ${order(t, i)} · ${why(t, i)} (${t(FROM[i.numberFrom] ?? "approvals.dry.from.document")}: ${i.number || "—"})`;
  const sure = r.items.filter((i) => i.sure);
  const weak = r.items.filter((i) => !i.sure);
  return [
    t("approvals.dry.counts", { checked: r.checked, sure: sure.length, weak: weak.length }),
    "",
    `${t("approvals.dry.sureList")} (${sure.length})`,
    ...(sure.length ? sure.map(line) : [t("approvals.dry.none")]),
    "",
    `${t("approvals.dry.weakList")} (${weak.length})`,
    ...(weak.length ? weak.map(line) : [t("approvals.dry.none")]),
  ].join("\n");
}

