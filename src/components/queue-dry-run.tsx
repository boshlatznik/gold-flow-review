/**
 * "בדיקה בלי לסגור" של התור (מנהל הקליטה, 22.11): מה היה נסגר כפילות אם מדליקים את הסגירה האוטומטית, פריט אחרי פריט — מייל, שולח,
 * תאריך, ההזמנה שנמצאה (מספר אצלנו, פקעות, לקוח) ולמה היא ודאית — ורשימה שנייה למה שרק יקבל הערה. recheckQueue עם dryRun: לא נכתב כלום.
 * הרשימה ניתנת להעתקה כטקסט, להדבקה בצ׳אט.
 */
import { useState } from "react";
import { BarButton } from "@/components/mes-ui";
import { plantTime } from "@/components/job-moves";
import { useT } from "@/lib/i18n";
import type { QueueRecheck } from "@/lib/mes/api";
import { canApplyRecheck, counts, dryRunText, FROM, order, why, type T } from "@/lib/mes/mail/dry-run";

type Item = QueueRecheck["items"][number];

function List({ items, t, testId }: { items: Item[]; t: T; testId: string }) {
  if (!items.length) return <p className="text-xs text-muted">{t("approvals.dry.none")}</p>;
  return (
    <ul className="grid gap-1" data-testid={testId}>
      {items.map((i) => (
        <li key={i.id} className="rounded-lg border border-line px-2 py-1 text-sm" data-testid="dry-run-item">
          <p className="font-semibold [overflow-wrap:anywhere]">{i.subject || "—"}</p>
          <p className="text-xs text-muted [overflow-wrap:anywhere]">
            <bdi dir="ltr">{i.sender || "—"}</bdi>
            {i.receivedAt ? ` · ${plantTime(i.receivedAt)}` : ""}
          </p>
          <p className="text-xs [overflow-wrap:anywhere]">
            → {order(t, i)} · <span className="font-semibold">{why(t, i)}</span> ({t(FROM[i.numberFrom] ?? "approvals.dry.from.document")}: <bdi dir="ltr">{i.number || "—"}</bdi>)
          </p>
        </li>
      ))}
    </ul>
  );
}

export function QueueDryRun({ result, onClose, onApply, applying }: { result: QueueRecheck; onClose: () => void; onApply: (includeWeak: boolean) => void; applying: boolean }) {
  const { t } = useT();
  const [copied, setCopied] = useState(false);
  // ברירת המחדל: "החל" נוגע רק בודאיים; חלשות רק בסימון מפורש
  const [includeWeak, setIncludeWeak] = useState(false);
  const sure = result.items.filter((i) => i.sure);
  const weak = result.items.filter((i) => !i.sure);

  async function copy() {
    const text = dryRunText(t, result);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // בלי הרשאת לוח: בוחרים טקסט בשדה זמני
      const area = document.createElement("textarea");
      area.value = text;
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand("copy");
      } finally {
        area.remove();
      }
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2500);
  }

  return (
    <section className="grid gap-2 rounded-xl border-2 border-line bg-card p-3 text-sm" data-testid="queue-dry-run" aria-label={t("approvals.dry.title")}>
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="font-bold text-title">{t("approvals.dry.title")}</h2>
        <span className="rounded bg-wait px-1.5 py-0.5 text-xs font-semibold">{t("approvals.dry.nothingWritten")}</span>
        <span className="ms-auto flex gap-1">
          <BarButton tone="ghost" size="sm" onClick={() => void copy()}>
            {t(copied ? "approvals.dry.copied" : "approvals.dry.copy")}
          </BarButton>
          {canApplyRecheck(result, includeWeak) ? (
            <BarButton size="sm" disabled={applying} onClick={() => onApply(includeWeak)} data-testid="dry-run-apply">
              {applying ? t("approvals.recheck.busy") : includeWeak ? t("approvals.dry.apply", { n: sure.length + weak.length }) : t("approvals.dry.applySure", { n: sure.length })}
            </BarButton>
          ) : null}
          <BarButton tone="ghost" size="sm" onClick={onClose}>
            {t("approvals.dry.close")}
          </BarButton>
        </span>
      </header>
      {weak.length ? (
        <label className="flex items-center gap-2" data-testid="dry-run-include-weak">
          <input type="checkbox" className="size-5" checked={includeWeak} onChange={(e) => setIncludeWeak(e.target.checked)} />
          {t("approvals.dry.includeWeak", { n: weak.length })}
        </label>
      ) : null}
      <p data-testid="dry-run-counts">{t("approvals.dry.counts", { checked: result.checked, sure: sure.length, weak: weak.length })}</p>
      <h3 className="font-semibold">
        {t("approvals.dry.sureList")} ({sure.length})
      </h3>
      <List items={sure} t={t} testId="dry-run-sure" />
      <h3 className="font-semibold">
        {t("approvals.dry.weakList")} ({weak.length})
      </h3>
      <List items={weak} t={t} testId="dry-run-weak" />
    </section>
  );
}
