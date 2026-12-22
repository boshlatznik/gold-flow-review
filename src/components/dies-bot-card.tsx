/**
 * בוט קריאת מחסן המבלטים (Dies PR A2): מפתח (נוצר כאן, מוצג פעם אחת, אף פעם לא בצ'אט), מתי פנה לאחרונה, מה מותר לו (קריאה בלבד).
 * בעלים בלבד, במסך המבלטים. מפתח נפרד מבוט הלוגיסטיקה.
 */
import { useCallback, useEffect, useState } from "react";
import { createDiesBotKey, diesBotView, revokeDiesBotKey, type DiesBotView } from "@/lib/mes/api";
import { useT } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n/he";
import { fmtDateTime } from "@/lib/mes/rules/dates";

const SCOPE_KEY: Record<string, MessageKey> = { "dies:read": "dies.bot.scope.read" };

export function DiesBotCard() {
  const { t, server } = useT();
  const [view, setView] = useState<DiesBotView | null>(null);
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const r = await diesBotView();
    if (r.ok) setView(r.data);
    else setError(server(r.error));
  }, [server]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!view) return error ? <p className="font-semibold text-late-ink">{error}</p> : null;
  return (
    <section className="no-print grid gap-3 rounded-xl border border-line bg-card p-4" aria-label={t("dies.bot.title")}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-lg font-bold">{t("dies.bot.title")}</h3>
        <span className="flex flex-wrap items-center gap-2 text-sm">
          <span className={`rounded-full px-3 py-1 font-bold ${view.connected ? "bg-ok text-ok-ink" : "bg-soft text-muted"}`}>{view.connected ? t("dies.bot.connected") : t("dies.bot.off")}</span>
          {view.connected ? <span className="text-muted">{view.seenAt ? t("dies.bot.seen", { at: fmtDateTime(view.seenAt) }) : t("dies.bot.never")}</span> : null}
        </span>
      </div>
      <p className="text-sm text-muted">{t("dies.bot.desc")}</p>
      {view.connected ? (
        <p className="text-sm">
          {t("dies.bot.allowed")}: {view.scopes.map((s) => (SCOPE_KEY[s] ? t(SCOPE_KEY[s]) : s)).join(" · ")}
        </p>
      ) : null}
      {key ? (
        <div className="grid gap-2 rounded-lg border-2 border-[#D9AD4B] bg-[#FBF5E6] p-3 text-sm">
          <b>{t("dies.bot.keyOnce")}</b>
          <code dir="ltr" className="break-all rounded bg-card p-2 text-xs">
            {key}
          </code>
          <button type="button" className="h-11 rounded-lg border border-line bg-card px-3 font-semibold" onClick={() => void navigator.clipboard?.writeText(key)}>
            {t("dies.bot.copy")}
          </button>
        </div>
      ) : null}
      {error ? (
        <p className="font-semibold text-late-ink" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="h-11 rounded-lg bg-[#15324A] px-4 font-semibold text-white"
          onClick={async () => {
            setError("");
            const r = await createDiesBotKey();
            if (!r.ok) return setError(server(r.error));
            setKey(r.data.key);
            await load();
          }}
        >
          {view.connected ? t("dies.bot.rotate") : t("dies.bot.create")}
        </button>
        {view.connected ? (
          <button
            type="button"
            className="h-11 rounded-lg border border-line px-4 font-semibold text-late-ink"
            onClick={async () => {
              const r = await revokeDiesBotKey();
              if (!r.ok) return setError(server(r.error));
              setKey("");
              await load();
            }}
          >
            {t("dies.bot.revoke")}
          </button>
        ) : null}
      </div>
    </section>
  );
}
