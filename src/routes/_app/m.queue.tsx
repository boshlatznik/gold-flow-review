/**
 * The one app (the owner 2.12; docs/specs/one-app.md §5, sketch docs/screens/one-app/queue.png): what the phone keeps until it is sent.
 * The queue itself lives in the Android shell (bridge §3.11–3.13); this screen only shows it, and asks the shell to retry / remove.
 * A worker screen (all four languages). Outside the app it says so, and nothing else.
 */
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Shell } from "@/components/mes-ui";
import { call, inApp, on, type QueueItem } from "@/lib/app-bridge";
import { fmtTime } from "@/lib/mes/rules/dates";
import { useT } from "@/lib/i18n";

export const Route = createFileRoute("/_app/m/queue")({ component: QueueScreen });

const TONE: Record<QueueItem["state"], string> = {
  waiting: "bg-[#FDF4E2] text-[#93650C]",
  sending: "bg-[#FDF4E2] text-[#93650C]",
  sent: "bg-ok text-ok-ink",
  refused: "bg-late text-late-ink",
};

function QueueScreen() {
  const { t } = useT();
  const [app, setApp] = useState<boolean | null>(null);
  const [items, setItems] = useState<QueueItem[]>([]);
  const [online, setOnline] = useState(true);
  const load = useCallback(async () => {
    try {
      setItems((await call("queue.list")).items);
    } catch {
      setItems([]);
    }
  }, []);
  useEffect(() => {
    const yes = inApp();
    setApp(yes);
    if (!yes) return;
    void load();
    void call("app.info").then((i) => setOnline(i.online)).catch(() => undefined);
    const offs = [on("queue.changed", () => void load()), on("network", (d) => setOnline(Boolean(d.online))), on("app.resume", () => void load())];
    return () => offs.forEach((f) => f());
  }, [load]);
  const waiting = items.filter((x) => x.state === "waiting" || x.state === "sending").length;
  return (
    <Shell title={t("mq.title")} backTo="/m/warehouse">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-3 p-3">
        {app === false ? <p className="rounded-xl bg-paper p-4 text-sm text-muted">{t("mq.onlyInApp")}</p> : null}
        {app ? (
          <>
            <p className="rounded-xl border border-line bg-card p-3 text-sm text-ink">{t("mq.explain")}</p>
            <p className="text-sm font-semibold text-muted">
              {online ? t("mq.online") : t("mq.offline")} · {t("mq.waiting", { n: waiting })}
            </p>
            {items.length === 0 ? <p className="text-sm text-muted">{t("mq.empty")}</p> : null}
            <ol className="flex flex-col gap-2">
              {items.map((x) => (
                <li key={x.clientId} className="flex items-center gap-2 rounded-xl border border-line bg-card p-3">
                  <div className="min-w-0 flex-1">
                    <b className="block truncate text-title">{x.label}</b>
                    <span className="text-xs text-muted">
                      {fmtTime(x.at)}
                      {x.error?.message ? ` · ${x.error.message}` : ""}
                    </span>
                  </div>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${TONE[x.state]}`}>{t(`mq.state.${x.state}` as never)}</span>
                  {x.state === "refused" ? (
                    <button type="button" className="text-xs font-semibold text-muted underline" onClick={() => void call("queue.remove", { clientId: x.clientId }).then(load).catch(() => undefined)}>
                      {t("mq.remove")}
                    </button>
                  ) : null}
                </li>
              ))}
            </ol>
            {waiting ? (
              <button type="button" className="h-12 rounded-xl bg-action font-bold text-action-on" onClick={() => void call("queue.retry", {}).catch(() => undefined)}>
                {t("mq.retry")}
              </button>
            ) : null}
          </>
        ) : null}
      </div>
    </Shell>
  );
}
