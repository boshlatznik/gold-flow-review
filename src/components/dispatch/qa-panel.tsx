/**
 * LOGIX — אישור QA למשטחים שממתינים למשלוח (בעלים 22.11). הכללים: rules/pallet-qa.ts, השרת: api/logix-qa.ts.
 * בלי הגדרה במפעל (truck_settings.logix_qa ריק) הרכיב לא מציג כלום — כמו לפני שהיה QA.
 * האישור הוא מצב שרואים בלבד: לא עוצר תעודה ולא העמסה (הבעלים 26.11: QA רק להציג). אין ביטול אישור: בשרת אין כזה.
 * אותו רכיב בלשונית "שריון" (מנהלים) ובתור "ממתין למשלוח" (עובד המחסן), ולכן הטקסטים בארבע השפות.
 */
import { useCallback, useEffect, useState } from "react";
import { BarButton } from "@/components/mes-ui";
import { approvePalletQa, palletQaView, setQaScope, type QaView } from "@/lib/mes/api";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { useT } from "@/lib/i18n";

const CARD = "rounded-2xl border border-line bg-card p-4";

function useQaView(enabled: boolean) {
  const [view, setView] = useState<QaView | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    if (!enabled) return;
    const r = await palletQaView();
    if (r.ok) setView(r.data);
    else setError(r.error);
  }, [enabled]);
  useEffect(() => {
    void load();
  }, [load]);
  return { view, error, setError, load };
}

/** enabled = יש QA במפעל (הקריאה שהמסך כבר עושה נושאת את זה). כבוי: אפס קריאות לשרת והרכיב לא מציג כלום (LOGIX-4) */
export function QaPanel({ enabled }: { enabled: boolean }) {
  const { t } = useT();
  const { view, error, setError, load } = useQaView(enabled);
  const [busy, setBusy] = useState("");
  // בלי QA במפעל: שום דבר על המסך
  if (!enabled || !view?.scope) return null;
  const job = view.scope === "job";
  const pending = view.groups.filter((g) => g.state === "pending").length;
  const approve = async (woId: string) => {
    setBusy(woId);
    setError("");
    const r = await approvePalletQa({ data: { woId } });
    setBusy("");
    if (!r.ok) return setError(r.error);
    await load();
  };
  return (
    <section className={CARD} aria-label={t("lx.qa.title", { n: pending })} data-qa-panel>
      <h3 className="font-bold text-title">{t("lx.qa.title", { n: pending })}</h3>
      <p className="mb-2 text-sm text-muted">
        {t(job ? "lx.qa.hintJob" : "lx.qa.hintPallet")} {view.canApprove ? "" : t("lx.qa.noRight")}
      </p>
      {error ? <p className="font-semibold text-late-ink" role="alert">{error}</p> : null}
      {view.groups.length ? (
        <ul className="grid gap-2 text-sm">
          {view.groups.map((g) => (
            <li key={g.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-2 first:border-t-0 first:pt-0">
              <span className="min-w-0 flex-1">
                <b>{g.jobNo}</b> <span className="text-muted">{g.customer}</span> · {t(g.palletNos.length > 1 ? "lx.qa.pallets" : "lx.qa.pallet", { nos: g.palletNos.join(", ") })} ·{" "}
                <span className="tabular-nums">{t("lx.qa.units", { n: g.qty.toLocaleString("he-IL") })}</span>
              </span>
              {g.state === "ok" ? (
                <span className="rounded-full bg-soft px-3 py-1 text-xs">
                  {t("lx.qa.approved")}: {t("lx.qa.by", { name: g.by, at: fmtDateTime(g.at) })}
                </span>
              ) : (
                <>
                  <span className="rounded-full bg-late px-3 py-1 text-xs text-late-ink">{t("lx.qa.pending")}</span>
                  {view.canApprove ? (
                    <BarButton tone="action" disabled={busy === g.woId} onClick={() => void approve(g.woId)}>
                      {t(job ? "lx.qa.approveJob" : "lx.qa.approve")}
                    </BarButton>
                  ) : null}
                </>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">{t("lx.qa.none")}</p>
      )}
    </section>
  );
}

/** ניהול → משאית: היקף ה־QA במפעל. לבעלים בלבד; לאחרים הכרטיס לא מופיע */
export function QaScopeCard() {
  const { t } = useT();
  const { view, error, setError, load } = useQaView(true);
  const [saved, setSaved] = useState(false);
  if (!view?.owner) return null;
  const choose = async (scope: "pallet" | "job" | null) => {
    setSaved(false);
    setError("");
    const r = await setQaScope({ data: { scope } });
    if (!r.ok) return setError(r.error);
    await load();
    setSaved(true);
  };
  const options: [string, "pallet" | "job" | null][] = [
    ["lx.qa.set.off", null],
    ["lx.qa.set.pallet", "pallet"],
    ["lx.qa.set.job", "job"],
  ];
  return (
    <section className="grid gap-3 rounded-2xl border border-line bg-card p-4 sm:p-5" aria-label={t("lx.qa.set.title")}>
      <div>
        <h3 className="text-lg font-bold text-title">{t("lx.qa.set.title")}</h3>
        <p className="text-sm text-muted">{t("lx.qa.set.hint")}</p>
      </div>
      {error ? <p className="font-semibold text-late-ink" role="alert">{error}</p> : null}
      <div role="radiogroup" aria-label={t("lx.qa.set.aria")} className="flex flex-wrap items-center gap-2">
        {options.map(([key, scope]) => (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={view.scope === scope}
            onClick={() => void choose(scope)}
            className={`min-h-11 rounded-lg border px-4 text-sm font-bold ${view.scope === scope ? "border-action bg-action text-action-on" : "border-line text-muted"}`}
          >
            {t(key as "lx.qa.set.off")}
          </button>
        ))}
        {saved ? <span className="text-sm text-muted" role="status">{t("lx.qa.set.saved")}</span> : null}
      </div>
    </section>
  );
}
