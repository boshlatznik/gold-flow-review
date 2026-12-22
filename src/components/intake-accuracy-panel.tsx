/**
 * תיבת ההזמנות ← דיוק הקריאה (לולאת הלמידה שלב 2, docs/intake-learning-loop.md). לבעלים ולמנהל אדמיניסטרציה.
 * • תיקוני המשרד: components/intake-inbox-view.tsx (לפי לקוח / לפי כלל, חיפוש ומסננים; the owner 1.12). הלוח הזה רק פותח אותו.
 * • הכללים שנלמדו מתיקונים (שלב B) ומתג המצב שלהם.
 * • הזמנות שהוקלדו ביד (intake_learning), כשהבעלים הדליק את התיעוד.
 *
 * נטען רק כשפותחים אותו; הכללים וההזמנות שהוקלדו ביד בקריאה אחת (api/intake-digest.ts intakeAccuracy, lite), עם גבול; "עוד" מבקש עוד שורות.
 * לא עושה: לא משנה קריאה, לא פותח ולא שולח כלום.
 */
import { useState } from "react";
import { BarButton } from "@/components/mes-ui";
import { IntakeInboxView } from "@/components/intake-inbox-view";
import { useT, type MessageKey } from "@/lib/i18n";
import { intakeAccuracy, intakeRuleAct, intakeRulesMode } from "@/lib/mes/api";
import type { IntakeAccuracy } from "@/lib/mes/mail/intake-accuracy.server";
import type { RuleAction, RuleCard } from "@/lib/mes/mail/intake-rules.server";
import type { RulesMode } from "@/lib/mes/rules/intake-rules";
import { fmtDate } from "@/lib/mes/rules/dates";

const STEP = 10;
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

const th = "px-2 py-1.5 text-start text-xs font-semibold text-muted";
const td = "px-2 py-1.5 text-sm tabular-nums";
const bad = "font-semibold text-[#b42318]";

export function IntakeAccuracyPanel() {
  const { t } = useT();
  const [report, setReport] = useState<IntakeAccuracy | null>(null);
  const [limit, setLimit] = useState(STEP);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState(false);

  async function load(next: number) {
    if (busy) return;
    setBusy(true);
    setError("");
    const res = await intakeAccuracy({ data: { limit: next, lite: true } }).catch(() => null);
    setBusy(false);
    if (!res || !res.ok) return setError(res && !res.ok ? res.error : t("accuracy.failed"));
    setLimit(next);
    setReport(res.data);
  }

  /** פעולה על כלל או שינוי המצב, ואחריה אותה קריאה אחת מחדש */
  async function act(run: () => Promise<{ ok: true } | { ok: false; error: string }>) {
    if (busy) return;
    setBusy(true);
    setError("");
    const res = await run().catch(() => null);
    setBusy(false);
    if (!res || !res.ok) return setError(res && !res.ok ? res.error : t("accuracy.failed"));
    await load(limit);
  }
  const onRule = (rule: RuleCard, action: RuleAction) => {
    const value = action === "edit" ? (window.prompt(t("rules.editPrompt"), rule.value) ?? "").trim() : "";
    if (action === "edit" && (!value || value === rule.value)) return;
    void act(() => intakeRuleAct({ data: { id: rule.id, action, value } }));
  };
  const ruleText = (r: RuleCard) =>
    t(r.kind === "constant" ? "rules.kind.constant" : r.kind === "map" ? "rules.kind.map" : r.kind === "source" ? "rules.kind.source" : "rules.kind.date-offset", {
      value: r.value,
      pattern: r.kind === "source" ? fieldName(r.pattern) : r.pattern,
    });
  const STATE_KEY: Record<string, MessageKey> = { trial: "rules.state.trial", on: "rules.state.on", off: "rules.state.off", proposed: "rules.state.proposed", rejected: "rules.state.rejected" };
  const MODES: RulesMode[] = ["off", "shadow", "on"];

  const fieldName = (field: string) => (FIELD_KEY[field] ? t(FIELD_KEY[field]) : field);
  const who = (customer: string) => customer || t("accuracy.noCustomer");
  const more = report ? report.moreLearning > 0 || report.rules.more > 0 : false;

  return (
    <details
      className="rounded-xl border border-line bg-card"
      data-testid="intake-accuracy"
      onToggle={(e) => {
        if (!(e.currentTarget as HTMLDetailsElement).open) return;
        setOpened(true);
        if (!report) void load(STEP);
      }}
    >
      <summary className="cursor-pointer px-4 py-3">
        <span className="text-lg font-bold">{t("accuracy.title")}</span>
        <span className="block text-sm text-muted">{t("accuracy.hint")}</span>
      </summary>
      <div className="grid gap-4 px-4 pb-4">
        {opened ? <IntakeInboxView /> : null}
        {busy && !report ? <p className="text-sm text-muted">{t("accuracy.loading")}</p> : null}
        {error ? (
          <p className={`text-sm ${bad}`} role="alert">
            {error}
          </p>
        ) : null}
        {report ? (
          <>
            <div className="grid gap-2" data-testid="accuracy-rules">
              <h3 className="font-bold">{t("rules.title")}</h3>
              <p className="text-sm text-muted">{t("rules.hint")}</p>
              <div className="flex flex-wrap gap-2" data-testid="rules-mode" data-mode={report.rules.mode}>
                {MODES.map((m) => (
                  <BarButton key={m} tone={report.rules.mode === m ? "action" : "ghost"} disabled={busy || report.rules.mode === m} onClick={() => void act(() => intakeRulesMode({ data: { mode: m } }))}>
                    {t(m === "off" ? "rules.mode.off" : m === "shadow" ? "rules.mode.shadow" : "rules.mode.on")}
                  </BarButton>
                ))}
              </div>
              <p className="text-xs text-muted">{t("rules.mode.hint")}</p>
              {report.rules.rules.length === 0 ? <p className="text-sm text-muted">{t("rules.none")}</p> : null}
              {report.rules.rules.map((r) => (
                <div key={r.id} className="grid min-w-0 gap-1 rounded-lg border border-line px-3 py-2 text-sm" data-rule={r.id} data-state={r.state}>
                  <p className="flex flex-wrap items-baseline gap-x-2">
                    <span className={`rounded-md px-2 py-0.5 text-xs font-semibold ${r.state === "trial" ? "bg-wait" : r.state === "on" ? "bg-run text-run-ink" : "border border-line text-muted"}`}>
                      {STATE_KEY[r.state] ? t(STATE_KEY[r.state]) : r.state}
                      {r.pinned ? ` · ${t("rules.pinned")}` : ""}
                    </span>
                    <span className="font-bold">{fieldName(r.field)}</span>
                    <span className="min-w-0 truncate">{who(r.customer)}</span>
                  </p>
                  <p className="break-words">
                    <bdi>{ruleText(r)}</bdi>
                    <span className={`ms-2 tabular-nums ${r.misses ? bad : "text-muted"}`}>{t("rules.score", { hits: r.hits, misses: r.misses })}</span>
                  </p>
                  {r.note ? <p className="text-xs text-muted">{r.note}</p> : null}
                  <div className="flex flex-wrap gap-2">
                    {r.state === "trial" || r.state === "on" ? (
                      <BarButton tone="ghost" disabled={busy} onClick={() => onRule(r, "off")}>
                        {t("rules.act.off")}
                      </BarButton>
                    ) : (
                      <BarButton tone="ghost" disabled={busy} onClick={() => onRule(r, "on")}>
                        {t("rules.act.on")}
                      </BarButton>
                    )}
                    <BarButton tone="ghost" disabled={busy} onClick={() => onRule(r, r.pinned ? "unpin" : "pin")}>
                      {t(r.pinned ? "rules.act.unpin" : "rules.act.pin")}
                    </BarButton>
                    {r.kind !== "source" ? (
                      <BarButton tone="ghost" disabled={busy} onClick={() => onRule(r, "edit")}>
                        {t("rules.act.edit")}
                      </BarButton>
                    ) : null}
                    {r.state === "proposed" ? (
                      <BarButton tone="ghost" disabled={busy} onClick={() => onRule(r, "reject")}>
                        {t("rules.act.reject")}
                      </BarButton>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>

            <div className="grid gap-2" data-testid="accuracy-learning">
              <h3 className="font-bold">{t("accuracy.learning.title")}</h3>
              {report.learning.length === 0 ? (
                <p className="text-sm text-muted">{t(report.capture ? "accuracy.learning.none" : "accuracy.learning.off")}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[520px] border-collapse">
                    <thead>
                      <tr className="border-b border-line">
                        <th className={th}>{t("accuracy.col.customer")}</th>
                        <th className={th}>{t("accuracy.col.week")}</th>
                        <th className={th}>{t("accuracy.col.checked")}</th>
                        <th className={th}>{t("accuracy.col.clean")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.learning.map((l) => (
                        <tr key={`${l.customer}|${l.formatKey}|${l.week}`} className="border-b border-line">
                          <td className="px-2 py-1.5 text-sm font-semibold">{who(l.customer)}</td>
                          <td className={td}>{fmtDate(l.week)}</td>
                          <td className={td}>{l.reads}</td>
                          <td className={`${td} ${l.clean < l.reads ? bad : ""}`}>{l.clean}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {more ? (
              <div>
                <BarButton tone="ghost" disabled={busy} onClick={() => void load(limit + STEP)}>
                  {t("accuracy.more")}
                </BarButton>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </details>
  );
}
