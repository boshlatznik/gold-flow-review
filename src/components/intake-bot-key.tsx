/**
 * מפתח הקריאה בלבד של בוט הקליטה (GET /api/intake-health). לבעלים בלבד: מצב, יצירה / החלפה (המפתח מוצג פעם אחת) וביטול.
 * השרת בודק שהמשתמש הוא הבעלים; כאן רק מציגים. הלוגיקה: src/lib/mes/mail/intake-bot.server.ts
 */
import { useEffect, useState } from "react";
import { KeyRound } from "lucide-react";
import { useT } from "@/lib/i18n";
import { BarButton } from "@/components/mes-ui";
import { intakeBotKey } from "@/lib/mes/api";
import { plantTime } from "@/components/job-moves";

type Status = { active: boolean; keyAt: string; seenAt: string; createdBy: string };

export function IntakeBotKey() {
  const { t } = useT();
  const [status, setStatus] = useState<Status | null>(null);
  const [token, setToken] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void intakeBotKey({ data: { action: "status" } }).then((r) => (r.ok ? setStatus(r.data) : undefined));
  }, []);

  async function run(action: "create" | "revoke") {
    if (!window.confirm(t(action === "create" ? "intakeBot.confirmCreate" : "intakeBot.confirmRevoke"))) return;
    setBusy(true);
    setError("");
    const res = await intakeBotKey({ data: { action } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setStatus(res.data);
    setToken(res.data.token);
    setCopied(false);
  }

  if (!status) return null;
  return (
    <section className="flex flex-col gap-2 rounded-xl border border-line bg-card px-3 py-2 text-sm" data-testid="intake-bot-key">
      <p className="flex items-center gap-2 font-semibold">
        <KeyRound className="size-4" aria-hidden />
        {t("intakeBot.title")}
      </p>
      <p className="text-muted">
        {status.active
          ? t("intakeBot.active", { by: status.createdBy || "—", at: status.keyAt ? plantTime(status.keyAt) : "—", seen: status.seenAt ? plantTime(status.seenAt) : t("intakeBot.never") })
          : t("intakeBot.none")}
      </p>
      <p className="text-xs text-muted">{t("intakeBot.hint")}</p>
      {token ? (
        <div className="flex flex-wrap items-center gap-2" data-testid="intake-bot-token">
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
        <BarButton tone="ghost" disabled={busy} onClick={() => void run("create")}>
          {t(status.active ? "intakeBot.replace" : "intakeBot.create")}
        </BarButton>
        {status.active ? (
          <BarButton tone="ghost" disabled={busy} onClick={() => void run("revoke")}>
            {t("intakeBot.revoke")}
          </BarButton>
        ) : null}
      </div>
      {error ? (
        <p className="text-sm text-[#9f1239]" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
