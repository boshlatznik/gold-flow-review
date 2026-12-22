/**
 * כללי הסינון של הדואר (mail/mail-rules.ts): רשימה, הוספה, עריכה, כיבוי והיסטוריית גרסאות.
 * כלל שתפס מייל סוגר אותו לפני ה־AI, והמייל נרשם בקטלוג הדואר עם הקטגוריה — לא נכנס לתור. כלל שתפס הזמנה מסומן כאן באדום.
 * עריכה — לאדמיניסטרציה ולבעלים; השרת מסרב לאחרים. הכללים הקבועים שבקוד אינם כאן.
 */
import { useCallback, useEffect, useState } from "react";
import { BarButton, Note, TextInput, useProfile } from "@/components/mes-ui";
import { plantTime } from "@/components/job-moves";
import { listMailRules, mailRuleHistory, reenableMailRule, saveMailRule, type MailRuleRow, type MailRuleVersion } from "@/lib/mes/api";
import { useT } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n";
import { hasRole } from "@/lib/mes/rules/roles";
import { RULE_CATEGORIES, RULE_MATCHES, RULE_SIGNALS, type RuleCategory, type RuleMatch, type RuleSignal } from "@/lib/mes/mail/mail-rules";

const CATEGORY: Record<RuleCategory, MessageKey> = {
  our_purchase_order: "mailRules.cat.ourPo",
  supplier_document: "mailRules.cat.supplier",
  delivery_invoice: "mailRules.cat.delivery",
  report_status: "mailRules.cat.report",
  graphics_prepress: "mailRules.cat.graphics",
  quote: "mailRules.cat.quote",
  internal: "mailRules.cat.internal",
};
const SIGNAL: Record<RuleSignal, MessageKey> = { subject: "mailRules.sig.subject", file: "mailRules.sig.file", sender: "mailRules.sig.sender", body: "mailRules.sig.body" };
const MATCH: Record<RuleMatch, MessageKey> = { contains: "mailRules.match.contains", starts: "mailRules.match.starts", glob: "mailRules.match.glob" };

type Draft = { id: string; category: RuleCategory; signal: RuleSignal; match: RuleMatch; pattern: string; note: string; enabled: boolean };
const BLANK: Draft = { id: "", category: "graphics_prepress", signal: "subject", match: "contains", pattern: "", note: "", enabled: true };
const select = "h-11 rounded-lg border border-line bg-card px-2 text-ink";

export function MailRulesPanel() {
  const { t } = useT();
  // עריכה, הדלקה וכיבוי: בעלים בלבד (מנהל הקליטה, 22.11). אחרים רואים את הכללים, הספירות וההיסטוריה
  const canEdit = hasRole(useProfile(), "owner");
  const [rules, setRules] = useState<MailRuleRow[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [history, setHistory] = useState<{ id: string; rows: MailRuleVersion[] } | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await listMailRules();
    if (res.ok) setRules(res.data);
    else setError(res.error);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function save(input: Draft) {
    setBusy(true);
    setError("");
    const res = await saveMailRule({ data: input });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setDraft(null);
    setInfo(t("mailRules.saved", { no: res.data.no }));
    void load();
  }
  async function reenable(id: string) {
    setBusy(true);
    setError("");
    const res = await reenableMailRule({ data: id });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setInfo(t("mailRules.reenabled", { no: res.data.no }));
    void load();
  }
  async function showHistory(id: string) {
    if (history?.id === id) return setHistory(null);
    const res = await mailRuleHistory({ data: id });
    if (res.ok) setHistory({ id, rows: res.data });
  }

  if (!rules) return null;
  return (
    <section className="flex flex-col gap-2 rounded-xl border border-line bg-card p-3 text-sm" data-testid="mail-rules">
      <h2 className="font-bold text-title">{t("mailRules.title")}</h2>
      <p className="text-xs text-muted">{t("mailRules.help")}</p>
      {error ? (
        <p className="rounded-lg border-2 border-[#b42318] bg-[#fde2e2] px-3 py-2 font-semibold text-[#9f1239]" role="alert">
          {error}
        </p>
      ) : null}
      <Note text={info} />
      <ul className="flex flex-col gap-1">
        {rules.map((r) => (
          <li key={r.id} className={`rounded-lg border px-2 py-1 ${r.flagged ? "border-[#b42318]/60 bg-[#fde2e2]" : "border-line"}`} data-testid="mail-rule" data-flagged={r.flagged ? "1" : "0"}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-semibold">#{r.no}</span>
              <span>{t(CATEGORY[r.category])}</span>
              <span className="text-muted">
                {t(SIGNAL[r.signal])} · {t(MATCH[r.match])}
              </span>
              <bdi dir="ltr" className="font-mono">
                {r.pattern}
              </bdi>
              {!r.enabled ? <span className="rounded bg-wait px-1.5 py-0.5 text-xs font-semibold">{t("mailRules.off")}</span> : null}
              <span className="text-xs text-muted">
                {t("mailRules.hits", { n: r.hits })}
                {r.lastHitAt ? ` · ${plantTime(r.lastHitAt)}` : ""} · {t("mailRules.version", { n: r.version })}
              </span>
              <span className="ms-auto flex flex-wrap gap-1">
                <BarButton tone="ghost" size="sm" onClick={() => void showHistory(r.id)}>
                  {t("mailRules.history")}
                </BarButton>
                {canEdit ? (
                  <>
                    <BarButton tone="ghost" size="sm" disabled={busy} onClick={() => setDraft({ id: r.id, category: r.category, signal: r.signal, match: r.match, pattern: r.pattern, note: r.note, enabled: r.enabled })}>
                      {t("mailRules.edit")}
                    </BarButton>
                    {r.enabled ? (
                      <BarButton tone="ghost" size="sm" disabled={busy} onClick={() => void save({ id: r.id, category: r.category, signal: r.signal, match: r.match, pattern: r.pattern, note: r.note, enabled: false })}>
                        {t("mailRules.turnOff")}
                      </BarButton>
                    ) : (
                      <BarButton tone="ghost" size="sm" disabled={busy} onClick={() => void reenable(r.id)} data-testid="mail-rule-reenable">
                        {t("mailRules.reenable")}
                      </BarButton>
                    )}
                  </>
                ) : null}
              </span>
            </div>
            {r.note ? <p className="text-xs text-muted">{r.note}</p> : null}
            {r.autoDisabled ? (
              <p className="text-xs font-semibold text-[#9f1239]" data-testid="mail-rule-auto-off">
                {r.flagNote} · {t("mailRules.autoOffHint")}
              </p>
            ) : r.flagged ? (
              <p className="text-xs font-semibold text-[#9f1239]">{t("mailRules.flagged", { note: r.flagNote, n: r.misses })}</p>
            ) : null}
            {history?.id === r.id ? (
              <ul className="mt-1 border-t border-line pt-1 text-xs text-muted" data-testid="mail-rule-history">
                {history.rows.length ? (
                  history.rows.map((v) => (
                    <li key={v.version}>
                      {t("mailRules.version", { n: v.version })} · {plantTime(v.at)} · {v.by} ·{" "}
                      <bdi dir="ltr" className="font-mono">
                        {v.pattern}
                      </bdi>
                      {v.enabled ? "" : ` · ${t("mailRules.off")}`}
                      {v.reason ? ` · ${v.reason}` : ""}
                    </li>
                  ))
                ) : (
                  <li>{t("mailRules.noHistory")}</li>
                )}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
      {canEdit && !draft ? (
        <div>
          <BarButton tone="ghost" onClick={() => setDraft(BLANK)}>
            {t("mailRules.add")}
          </BarButton>
        </div>
      ) : null}
      {canEdit && draft ? (
        <div className="flex flex-col gap-2 rounded-lg border border-line bg-paper p-2" data-testid="mail-rule-form">
          <div className="flex flex-wrap gap-2">
            <select className={select} aria-label={t("mailRules.field.category")} value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value as RuleCategory })}>
              {RULE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {t(CATEGORY[c])}
                </option>
              ))}
            </select>
            <select className={select} aria-label={t("mailRules.field.signal")} value={draft.signal} onChange={(e) => setDraft({ ...draft, signal: e.target.value as RuleSignal })}>
              {RULE_SIGNALS.map((s) => (
                <option key={s} value={s}>
                  {t(SIGNAL[s])}
                </option>
              ))}
            </select>
            <select className={select} aria-label={t("mailRules.field.match")} value={draft.match} onChange={(e) => setDraft({ ...draft, match: e.target.value as RuleMatch })}>
              {RULE_MATCHES.map((m) => (
                <option key={m} value={m}>
                  {t(MATCH[m])}
                </option>
              ))}
            </select>
          </div>
          <TextInput dir="ltr" aria-label={t("mailRules.field.pattern")} placeholder={t("mailRules.field.pattern")} value={draft.pattern} onChange={(e) => setDraft({ ...draft, pattern: e.target.value })} />
          <TextInput aria-label={t("mailRules.field.note")} placeholder={t("mailRules.field.note")} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
          <p className="text-xs text-muted">{t("mailRules.globHelp")}</p>
          <div className="flex flex-wrap gap-2">
            <BarButton disabled={busy || draft.pattern.trim().length < 3} onClick={() => void save(draft)}>
              {t("mailRules.save")}
            </BarButton>
            <BarButton tone="ghost" onClick={() => setDraft(null)}>
              {t("mailRules.cancel")}
            </BarButton>
          </div>
        </div>
      ) : null}
    </section>
  );
}
