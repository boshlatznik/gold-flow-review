/**
 * הגדרות ← בוטים ומפתחות (הבעלים 14.12.2026, הגדרות חלופה A שלב 7): כל מפתח של בוט שקיים היום, בטבלה אחת — שם, מצב, מי מנהל, ואיפה.
 * רשימה בלבד: אין כאן יצירה או ביטול של מפתח (העורך היחיד נשאר בכרטיס של כל בוט במקומו), רק קישור לשם. השורות ומי רואה כל שורה —
 * rules/manage-nav.ts BOT_KEYS / botKeysFor. המצב — מהקריאה הקיימת של אותו כרטיס (בלי נתון חדש בשרת); הארוחות — מהמודול (slots,
 * דרך החיבור הקיים של manage.tsx ל־meals/ui/admin).
 */
import { Link } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { diesBotView, intakeBotKey, intakeNoticesKey, logisticsBotView } from "@/lib/mes/api";
import { useProfile } from "@/components/mes-ui";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { botKeysFor, manageLinkOf, type BotKey, type BotKeyId, type InboxSection, type ManageTab } from "@/lib/mes/rules/manage-nav";
import { useT, type MessageKey } from "@/lib/i18n";

type State = { on: boolean; seenAt: string } | null;

/** המצב מהקריאה שהכרטיס עצמו עושה (רק קריאה: intakeBotKey / intakeNoticesKey עם action "status") */
const STATUS: Partial<Record<BotKeyId, () => Promise<State>>> = {
  intake: () => intakeBotKey({ data: { action: "status" } }).then((r) => (r.ok ? { on: r.data.active, seenAt: r.data.seenAt } : null)),
  intakeNotices: () => intakeNoticesKey({ data: { action: "status" } }).then((r) => (r.ok ? { on: r.data.active, seenAt: r.data.seenAt } : null)),
  logistics: () => logisticsBotView().then((r) => (r.ok ? { on: r.data.connected, seenAt: r.data.seenAt } : null)),
  dies: () => diesBotView().then((r) => (r.ok ? { on: r.data.connected, seenAt: r.data.seenAt } : null)),
};

export function BotStateText({ state }: { state: State | undefined }) {
  const { t } = useT();
  if (state === undefined) return <span className="text-muted">{t("bots.loading")}</span>;
  if (state === null) return <span className="text-muted">{t("bots.unknown")}</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${state.on ? "bg-run text-run-ink" : "bg-wait text-muted"}`}>{t(state.on ? "bots.active" : "bots.none")}</span>
      {state.on ? <span className="text-xs text-muted">{state.seenAt ? t("bots.seen", { at: fmtDateTime(state.seenAt) }) : t("bots.never")}</span> : null}
    </span>
  );
}

function BotState({ bot }: { bot: BotKey }) {
  const [state, setState] = useState<State | undefined>(undefined);
  useEffect(() => {
    const load = STATUS[bot.id];
    if (!load) return setState(null);
    let live = true;
    void load()
      .catch(() => null)
      .then((s) => live && setState(s));
    return () => {
      live = false;
    };
  }, [bot.id]);
  return <BotStateText state={state} />;
}

export function BotKeysPanel({ onOpen, slots = {} }: { onOpen: (tab: ManageTab, sec?: InboxSection) => void; slots?: Partial<Record<BotKeyId, ReactNode>> }) {
  const profile = useProfile();
  const { t } = useT();
  const bots = botKeysFor(profile);
  const cell = "min-w-0 md:px-3 md:py-2.5";
  return (
    <section className="grid gap-3" aria-labelledby="bots-title" data-testid="bot-keys">
      <div className="rounded-xl border border-line bg-card px-4 py-3">
        <h2 id="bots-title" className="text-lg font-bold text-title">
          {t("bots.title")}
        </h2>
        <p className="mt-1 text-sm text-muted">{t("bots.hint")}</p>
      </div>
      <div role="table" aria-labelledby="bots-title" className="grid gap-2 md:gap-0 md:overflow-hidden md:rounded-xl md:border md:border-line md:bg-card">
        <div role="row" className="hidden border-b border-line bg-paper text-xs font-bold text-muted md:grid md:grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,0.9fr)_minmax(0,1.7fr)]">
          {(["bots.col.name", "bots.col.status", "bots.col.who", "bots.col.where"] as MessageKey[]).map((key) => (
            <span key={key} role="columnheader" className="px-3 py-2 text-start">
              {t(key)}
            </span>
          ))}
        </div>
        {bots.map((bot) => {
          const inside = manageLinkOf(bot.to);
          const [path, query] = bot.to.split("?");
          const linkCls = "inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-line bg-card px-3 py-1.5 text-start text-sm font-semibold text-action-ink hover:bg-sand-soft";
          return (
            <div
              key={bot.id}
              role="row"
              data-bot={bot.id}
              className="grid gap-2 rounded-xl border border-line bg-card p-3 text-sm md:grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,0.9fr)_minmax(0,1.7fr)] md:items-center md:gap-0 md:rounded-none md:border-0 md:border-b md:p-0 md:last:border-b-0"
            >
              <div role="cell" className={cell}>
                <p className="font-semibold text-ink">{t(`bots.n.${bot.id}` as MessageKey)}</p>
                <p className="text-xs leading-snug text-muted">
                  {t(`bots.d.${bot.id}` as MessageKey)} · <bdi dir="ltr" className="font-mono">{bot.prefix}…</bdi>
                </p>
              </div>
              <div role="cell" className={cell}>
                <span className="me-2 text-xs font-semibold text-muted md:hidden">{t("bots.col.status")}:</span>
                {bot.id in slots ? slots[bot.id] : <BotState bot={bot} />}
              </div>
              <div role="cell" className={`${cell} text-ink`}>
                <span className="me-2 text-xs font-semibold text-muted md:hidden">{t("bots.col.who")}:</span>
                {t(bot.manages.includes("admin") ? "bots.who.admin" : "bots.who.owner")}
              </div>
              <div role="cell" className={`${cell} flex flex-wrap items-center gap-2`}>
                {inside ? (
                  <button type="button" className={linkCls} onClick={() => onOpen(inside.tab, inside.sec)}>
                    {t(`bots.w.${bot.id}` as MessageKey)}
                  </button>
                ) : (
                  <Link to={path as never} search={(query ? Object.fromEntries(new URLSearchParams(query)) : {}) as never} className={linkCls}>
                    {t(`bots.w.${bot.id}` as MessageKey)}
                    <ExternalLink className="size-4 shrink-0" aria-label={t("mng.external")} />
                  </Link>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
