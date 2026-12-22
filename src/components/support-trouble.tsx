/**
 * שלב באשף /start שנכשל (הבעלים 9.12.2026: "האשף צריך ... לדעת להתמודד עם מצבים לא צפויים"): התקלה במילים פשוטות, "נסו שוב",
 * "שאלו את העוזר" (אבחון ההתקנה), "פתיחת פנייה", ו"להמשיך לשלב הבא" כשמותר (onNext). הפנייה נפתחת לבד — פעם אחת לכל תקלה
 * (reportSupportEvent, wizard_step — חמורה: מייל מיד לבעל הפלטפורמה). guest — לפני ההרשמה: אין למי לשייך, לא מדווח.
 */
import { useEffect, useRef } from "react";
import { TriangleAlert } from "lucide-react";
import { useT } from "@/lib/i18n";
import { reportSupportEvent } from "@/lib/mes/api";
import { openSupportPanel } from "@/components/support-help";

const BTN = "inline-flex min-h-11 items-center justify-center rounded-lg border px-3 text-sm font-semibold";

export function StepTrouble({ error, step, screen = "/start", guest = false, onRetry, onNext }: { error: string; step: number; screen?: string; guest?: boolean; onRetry?: () => void; onNext?: (() => void) | null }) {
  const { t, lang } = useT();
  const sent = useRef("");
  useEffect(() => {
    const key = `${step}|${error}`;
    if (!error || guest || sent.current === key) return;
    sent.current = key;
    void reportSupportEvent({ data: { kind: "wizard_step", screen, step: String(step), what: error, lang } }).catch(() => undefined);
  }, [error, step, screen, guest, lang]);
  if (!error) return null;
  return (
    <div className="grid gap-2 rounded-lg border border-line border-s-4 border-s-late bg-card px-3 py-3 text-sm" role="alert" data-testid="step-trouble">
      <p className="flex items-center gap-2 font-bold text-late-ink">
        <TriangleAlert className="size-5 shrink-0" aria-hidden />
        {t("trouble.title")}
      </p>
      <p className="break-words">{error}</p>
      {guest ? null : <p className="text-xs text-muted">{t("trouble.auto")}</p>}
      <div className="flex flex-wrap gap-2">
        {onRetry ? (
          <button type="button" onClick={onRetry} className={`${BTN} border-action bg-action text-title`}>
            {t("trouble.retry")}
          </button>
        ) : null}
        <button type="button" onClick={() => openSupportPanel({ mode: guest ? undefined : "diagnose" })} className={`${BTN} border-line bg-card text-action-ink`}>
          {t("support.ask")}
        </button>
        {guest ? null : (
          <button type="button" onClick={() => openSupportPanel({ form: true, prefill: error, urgent: true })} className={`${BTN} border-line bg-card text-action-ink`}>
            {t("support.open")}
          </button>
        )}
        {onNext ? (
          <button type="button" onClick={onNext} className={`${BTN} border-line bg-card text-action-ink`}>
            {t("trouble.next")}
          </button>
        ) : null}
      </div>
      {onNext ? <p className="text-xs text-muted">{t("trouble.later")}</p> : null}
    </div>
  );
}
