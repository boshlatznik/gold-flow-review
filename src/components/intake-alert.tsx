/**
 * פס אדום מעל תור האישורים ובתיבת ההזמנות: הקליטה מהמייל נעצרה, או שה־AI של שער ההזמנות לא זמין והמיילים מחכים.
 * בלי זה תור ריק נראה כמו "אין הזמנות" (5–18.11.2026). הנתונים: mail/intake-health.server.ts. בלי תקלה — לא מצויר כלום.
 */
import { plantTime } from "@/components/job-moves";
import { useT } from "@/lib/i18n";
import { pullAge } from "@/lib/mes/rules/mail-stale";

export type IntakeAlertData = {
  stale: boolean;
  lastOkPullAt: string | null;
  lastError?: string;
  aiDown: { pulls: number; since: string; detail: string } | null;
  agentLastSeen?: string;
};

/** מכמה משיכות ברצף בלי AI הפס מופיע (כמו המשימה לבעלים, ai-down-alert.server.ts AI_DOWN_ALERT_AFTER) */
const AI_DOWN_SHOWN_FROM = 3;

export function IntakeAlert({ health }: { health: IntakeAlertData | null | undefined }) {
  const { t } = useT();
  if (!health) return null;
  const ai = health.aiDown && health.aiDown.pulls >= AI_DOWN_SHOWN_FROM ? health.aiDown : null;
  if (!health.stale && !ai) {
    // הכול תקין: שורה קטנה ושקטה — מתי הייתה המשיכה התקינה האחרונה (מי שרואה תור ריק יודע שהוא באמת ריק)
    const age = pullAge(new Date(), health.lastOkPullAt ? new Date(health.lastOkPullAt) : null);
    if (!age) return null;
    return (
      <p className="text-xs text-muted" data-testid="intake-last-ok" data-unit={age.unit}>
        {t(age.unit === "min" ? "mail.alert.lastOkMin" : age.unit === "hour" ? "mail.alert.lastOkHour" : "mail.alert.lastOkDay", { n: age.n })}
      </p>
    );
  }
  const lines: string[] = [];
  if (health.stale) {
    lines.push(health.lastOkPullAt ? t("mail.alert.stale", { when: plantTime(health.lastOkPullAt) }) : t("mail.alert.staleNever"));
    if (health.lastError) lines.push(t("mail.alert.error", { error: health.lastError.slice(0, 200) }));
    if (health.agentLastSeen) lines.push(t("mail.alert.agent", { when: plantTime(health.agentLastSeen) }));
  }
  if (ai) lines.push(t("mail.alert.ai", { when: ai.since ? plantTime(ai.since) : "—", detail: ai.detail.slice(0, 120) }));
  lines.push(t("mail.alert.where"));
  return (
    <div className="rounded-lg border border-[#b42318] bg-[#fef3f2] px-3 py-2 text-sm font-semibold text-[#b42318]" role="alert" data-testid="intake-alert">
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </div>
  );
}
