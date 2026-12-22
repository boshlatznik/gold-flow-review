/**
 * מיון אוטומטי של תור הקליטה (CTO 24.11.2026, שלב 2), לבעלים בלבד: המתג (כבוי / צל / פעיל) והמפתח של בוט ההודעות לעובדת המשרד
 * (/api/intake-notices; נוצר ומוצג פעם אחת, כמו intake-bot-key.tsx). השרת בודק שהמשתמש הוא הבעלים; כאן רק מציגים.
 * ומתחת: המתג של תיעוד הזמנות שהוקלדו ביד (לולאת הלמידה, plants.intake_learning_capture; כבוי כברירת מחדל, רק מתעד).
 * הלוגיקה: mail/triage-shadow.server.ts, mail/intake-notices.server.ts
 */
import { useEffect, useState } from "react";
import { Bell, Filter, NotebookPen } from "lucide-react";
import { useT } from "@/lib/i18n";
import { BarButton } from "@/components/mes-ui";
import { intakeLearningCapture, intakeNoticesKey, intakeTriageMode } from "@/lib/mes/api";
import { plantTime } from "@/components/job-moves";

type Mode = "off" | "shadow" | "on";
type KeyStatus = { active: boolean; keyAt: string; seenAt: string; createdBy: string };

export function IntakeTriagePanel() {
  const { t } = useT();
  const [mode, setMode] = useState<Mode | null>(null);
  const [key, setKey] = useState<KeyStatus | null>(null);
  const [capture, setCapture] = useState<boolean | null>(null);
  const [token, setToken] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void intakeTriageMode({ data: {} }).then((r) => (r.ok ? setMode(r.data.mode) : undefined));
    void intakeNoticesKey({ data: { action: "status" } }).then((r) => (r.ok ? setKey(r.data) : undefined));
    void intakeLearningCapture({ data: {} }).then((r) => (r.ok ? setCapture(r.data) : undefined));
  }, []);

  async function record(on: boolean) {
    setBusy(true);
    setError("");
    const res = await intakeLearningCapture({ data: { on } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setCapture(res.data);
  }

  async function pick(next: Mode) {
    setBusy(true);
    setError("");
    const res = await intakeTriageMode({ data: { mode: next } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setMode(res.data.mode);
  }

  async function runKey(action: "create" | "revoke") {
    if (!window.confirm(t(action === "create" ? "noticesBot.confirmCreate" : "noticesBot.confirmRevoke"))) return;
    setBusy(true);
    setError("");
    const res = await intakeNoticesKey({ data: { action } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setKey(res.data);
    setToken(res.data.token);
    setCopied(false);
  }

  if (!mode || !key) return null;
  return (
    <section className="flex flex-col gap-2 rounded-xl border border-line bg-card px-3 py-2 text-sm" data-testid="intake-triage-panel">
      <p className="flex items-center gap-2 font-semibold">
        <Filter className="size-4" aria-hidden />
        {t("triage.title")}
      </p>
      <div className="flex flex-wrap gap-2" data-testid="intake-triage-mode" data-mode={mode}>
        {(["off", "shadow", "on"] as const).map((m) => (
          <BarButton key={m} tone={mode === m ? "action" : "ghost"} disabled={busy || mode === m} onClick={() => void pick(m)}>
            {t(m === "off" ? "triage.off" : m === "shadow" ? "triage.shadow" : "triage.on")}
          </BarButton>
        ))}
      </div>
      <p className="text-xs text-muted">{t("triage.hint")}</p>

      <p className="mt-1 flex items-center gap-2 font-semibold">
        <Bell className="size-4" aria-hidden />
        {t("noticesBot.title")}
      </p>
      <p className="text-muted">
        {key.active
          ? t("intakeBot.active", { by: key.createdBy || "—", at: key.keyAt ? plantTime(key.keyAt) : "—", seen: key.seenAt ? plantTime(key.seenAt) : t("intakeBot.never") })
          : t("intakeBot.none")}
      </p>
      <p className="text-xs text-muted">{t("noticesBot.hint")}</p>
      {token ? (
        <div className="flex flex-wrap items-center gap-2" data-testid="intake-notices-token">
          <input readOnly dir="ltr" value={token} aria-label={t("intakeBot.once")} className="min-h-11 min-w-0 flex-1 rounded-lg border border-line bg-paper px-2 font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
          <BarButton
            tone="ghost"
            onClick={() => {
              void navigator.clipboard?.writeText(token).then(() => setCopied(true));
            }}
          >
            {t(copied ? "intakeBot.copied" : "intakeBot.copy")}
          </BarButton>
          <span className="w-full text-xs font-semibold text-[#9f1239]">{t("intakeBot.once")}</span>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <BarButton tone="ghost" disabled={busy} onClick={() => void runKey("create")}>
          {t(key.active ? "intakeBot.replace" : "intakeBot.create")}
        </BarButton>
        {key.active ? (
          <BarButton tone="ghost" disabled={busy} onClick={() => void runKey("revoke")}>
            {t("intakeBot.revoke")}
          </BarButton>
        ) : null}
      </div>
      {capture !== null ? (
        <>
          <p className="mt-1 flex items-center gap-2 font-semibold">
            <NotebookPen className="size-4" aria-hidden />
            {t("capture.title")}
          </p>
          <div className="flex flex-wrap gap-2" data-testid="intake-learning-capture" data-on={capture ? "1" : "0"}>
            {([false, true] as const).map((on) => (
              <BarButton key={String(on)} tone={capture === on ? "action" : "ghost"} disabled={busy || capture === on} onClick={() => void record(on)}>
                {t(on ? "capture.on" : "capture.off")}
              </BarButton>
            ))}
          </div>
          <p className="text-xs text-muted">{t("capture.hint")}</p>
        </>
      ) : null}
      {error ? (
        <p className="text-sm text-[#9f1239]" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
