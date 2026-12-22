/**
 * סיכום קליטת ההזמנות (תוכנית קליטת ההזמנות P3): בניהול ← תיבת ההזמנות, מתחת לתיבה. נטען רק כשפותחים אותו — קריאה אחת לשרת.
 *
 * • סיכום יומי: כמה נמשך מהמייל, מה נכנס לתור (לפי סוג), מה סונן ולמה, מה נכשל, ומה הוחלט. ומעליו: כמה מחכה בתור ומאז מתי.
 * • דיוק הקריאה: לכל שדה בהזמנות שנשמרו ממסמך — כמה פעמים הקורא צדק, תוקן ביד, מולא ביד או נשאר ריק; לכל הלקוחות או ללקוח אחד,
 *   ולפי מי שקרא (תבנית / AI). מספרים בלבד: בלי מחירים ובלי תוכן ההזמנות.
 *
 * הנתונים: api/intake-digest.ts (intakeReport). לא עושה: לא מושך, לא פותח ולא שולח כלום.
 */
import { useState } from "react";
import { intakeReport, type IntakeReport } from "@/lib/mes/api";
import { plantTime } from "@/components/job-moves";
import { useT, type MessageKey } from "@/lib/i18n";
import { CATEGORY_LABEL, isMailCategory } from "@/lib/mes/mail/catalog/categories";
import { fmtDate } from "@/lib/mes/rules/dates";
import { AUDIT_HEAD_FIELDS, AUDIT_LINE_FIELDS, rightPct, type FieldTally } from "@/lib/mes/rules/order-audit";

// דיוק הקריאה לפי לקוח ופורמט: באותו קובץ JS של הסיכום (שניהם באותה לשונית), כדי לא להוסיף קובץ לדפדפן
export { IntakeAccuracyPanel } from "@/components/intake-accuracy-panel";

const FIELD_ORDER: string[] = [...AUDIT_HEAD_FIELDS, ...AUDIT_LINE_FIELDS.filter((f) => f !== "customerPo")];
const FIELD_KEY: Record<string, MessageKey> = {
  customer: "intake.field.customer",
  taxId: "intake.field.taxId",
  orderNo: "intake.field.orderNo",
  customerPo: "intake.field.customerPo",
  reference: "intake.field.reference",
  requestedDate: "intake.field.requestedDate",
  dueDate: "intake.field.dueDate",
  line: "intake.field.line",
  itemCode: "intake.field.itemCode",
  description: "intake.field.description",
  qty: "intake.field.qty",
  unitPrice: "intake.field.unitPrice",
  due: "intake.field.due",
  spec: "intake.field.spec",
  deliveryPlace: "intake.field.deliveryPlace",
  notes: "intake.field.notes",
  details: "intake.field.details",
};
const KIND_KEY: Record<string, MessageKey> = { new_order: "intake.kind.new_order", update: "intake.kind.update", already_open: "intake.kind.already_open" };
const READER_KEY: Record<string, MessageKey> = { ai: "intake.reader.ai", text: "intake.reader.text", layout: "intake.reader.layout" };

const th = "px-2 py-1.5 text-start text-xs font-semibold text-muted";
const td = "px-2 py-1.5 text-sm tabular-nums";

export function IntakeDigestPanel() {
  const { t, lang } = useT();
  const [report, setReport] = useState<IntakeReport | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [customer, setCustomer] = useState("");

  async function load() {
    if (busy) return;
    setBusy(true);
    setError("");
    const res = await intakeReport({ data: {} }).catch(() => null);
    setBusy(false);
    if (!res || !res.ok) return setError(res && !res.ok ? res.error : t("intake.failed"));
    setReport(res.data);
  }

  const kinds = (by: Record<string, number>) =>
    Object.entries(by)
      .sort((a, b) => b[1] - a[1])
      .map(([kind, n]) => `${KIND_KEY[kind] ? t(KIND_KEY[kind]) : t("intake.kind.other")} ${n}`)
      .join(" · ");
  const categories = (by: Record<string, number>) =>
    Object.entries(by)
      .sort((a, b) => b[1] - a[1])
      .map(([c, n]) => `${isMailCategory(c) ? CATEGORY_LABEL[c][lang === "he" ? "he" : "en"] : c} ${n}`)
      .join(" · ");
  const pct = (tally: FieldTally) => {
    const p = rightPct(tally);
    return p === null ? "—" : `${p}%`;
  };

  const digest = report?.digest;
  const audit = report?.audit;
  const shown = audit ? (customer ? (audit.customers.find((c) => c.customer === customer)?.fields ?? []) : audit.fields) : [];
  const ordered = [...shown].sort((a, b) => (FIELD_ORDER.indexOf(a.field) + 1 || 99) - (FIELD_ORDER.indexOf(b.field) + 1 || 99));

  return (
    <details
      className="rounded-xl border border-line bg-card"
      data-testid="intake-digest"
      onToggle={(e) => {
        if ((e.currentTarget as HTMLDetailsElement).open && !report) void load();
      }}
    >
      <summary className="cursor-pointer px-4 py-3">
        <span className="text-lg font-bold">{t("intake.title")}</span>
        <span className="block text-sm text-muted">{t("intake.hint")}</span>
      </summary>
      <div className="grid gap-4 px-4 pb-4">
        {busy ? <p className="text-sm text-muted">{t("intake.loading")}</p> : null}
        {error ? (
          <p className="text-sm font-semibold text-[#b42318]" role="alert">
            {error}
          </p>
        ) : null}
        {digest ? (
          <>
            <p className="text-sm font-semibold" data-testid="intake-queue">
              {digest.queue.pending + digest.queue.blocked === 0
                ? t("intake.queueEmpty")
                : [
                    t("intake.queue", { pending: digest.queue.pending, blocked: digest.queue.blocked }),
                    digest.queue.oldestAt ? t("intake.queueOldest", { days: digest.queue.oldestDays ?? 0, when: plantTime(digest.queue.oldestAt) }) : "",
                    kinds(digest.queue.byKind),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
            </p>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] border-collapse" data-testid="intake-days">
                <thead>
                  <tr className="border-b border-line">
                    <th className={th}>{t("intake.col.day")}</th>
                    <th className={th}>{t("intake.col.pulls")}</th>
                    <th className={th}>{t("intake.col.mails")}</th>
                    <th className={th}>{t("intake.col.ordersIn")}</th>
                    <th className={th}>{t("intake.col.notOrders")}</th>
                    <th className={th}>{t("intake.col.unchecked")}</th>
                    <th className={th}>{t("intake.col.duplicates")}</th>
                    <th className={th}>{t("intake.col.failed")}</th>
                    <th className={th}>{t("intake.col.approved")}</th>
                    <th className={th}>{t("intake.col.rejected")}</th>
                  </tr>
                </thead>
                <tbody>
                  {digest.days.map((d) => {
                    const bad = [d.pullsFailed ? t("intake.pullsBad", { n: d.pullsFailed }) : "", d.aiDownPulls ? t("intake.aiDown", { n: d.aiDownPulls }) : ""].filter(Boolean).join(" · ");
                    return (
                      <tr key={d.day} className="border-b border-line align-top">
                        <td className={td}>{fmtDate(d.day)}</td>
                        <td className={td}>
                          {d.pulls}
                          {bad ? <span className="block text-xs font-semibold text-[#b42318]">{bad}</span> : null}
                        </td>
                        <td className={td}>{d.mails}</td>
                        <td className={td}>
                          {d.ordersIn}
                          {Object.keys(d.proposals).length ? <span className="block text-xs text-muted">{kinds(d.proposals)}</span> : null}
                        </td>
                        <td className={td}>
                          {d.notOrders}
                          {Object.keys(d.notOrderBy).length ? <span className="block text-xs text-muted">{categories(d.notOrderBy)}</span> : null}
                        </td>
                        <td className={`${td} ${d.unchecked ? "font-semibold text-[#b42318]" : ""}`}>{d.unchecked}</td>
                        <td className={td}>{d.duplicates}</td>
                        <td className={`${td} ${d.failed ? "font-semibold text-[#b42318]" : ""}`}>{d.failed}</td>
                        <td className={td}>{d.approved}</td>
                        <td className={td}>{d.rejected}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
        {audit ? (
          <div className="grid gap-2" data-testid="intake-audit">
            <h3 className="font-bold">{t("intake.audit.title", { days: audit.days, orders: audit.orders })}</h3>
            {audit.orders === 0 ? (
              <p className="text-sm text-muted">{t("intake.audit.none")}</p>
            ) : (
              <>
                <label className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                  {t("intake.audit.customer")}
                  <select className="h-11 min-w-0 max-w-full rounded-lg border border-line bg-white px-2" value={customer} onChange={(e) => setCustomer(e.target.value)}>
                    <option value="">{t("intake.audit.all")}</option>
                    {audit.customers
                      .filter((c) => c.customer)
                      .map((c) => (
                        <option key={c.customer} value={c.customer}>
                          {c.customer} ({c.orders})
                        </option>
                      ))}
                  </select>
                </label>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] border-collapse" data-testid="intake-audit-fields">
                    <thead>
                      <tr className="border-b border-line">
                        <th className={th}>{t("intake.audit.field")}</th>
                        <th className={th}>{t("intake.audit.same")}</th>
                        <th className={th}>{t("intake.audit.changed")}</th>
                        <th className={th}>{t("intake.audit.filled")}</th>
                        <th className={th}>{t("intake.audit.empty")}</th>
                        <th className={th}>{t("intake.audit.pct")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ordered.map((f) => (
                        <tr key={f.field} className="border-b border-line" data-field={f.field}>
                          <td className="px-2 py-1.5 text-sm font-semibold">{FIELD_KEY[f.field] ? t(FIELD_KEY[f.field]) : f.field}</td>
                          <td className={td}>{f.same}</td>
                          <td className={`${td} ${f.changed ? "font-semibold text-[#b42318]" : ""}`}>{f.changed}</td>
                          <td className={td}>{f.filled}</td>
                          <td className={td}>{f.empty}</td>
                          <td className={td}>{f.field === "line" ? "—" : pct(f)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="text-sm text-muted" data-testid="intake-audit-readers">
                  {t("intake.audit.readers")}{" "}
                  {audit.readers
                    .map((r) => {
                      const name = r.reader === "template" ? t("intake.reader.template", { name: r.template || "—" }) : READER_KEY[r.reader] ? t(READER_KEY[r.reader]) : t("intake.reader.unknown");
                      return `${name}: ${t("intake.audit.orders", { n: r.orders })}, ${pct(r)}`;
                    })
                    .join(" · ")}
                </p>
              </>
            )}
          </div>
        ) : null}
      </div>
    </details>
  );
}
