import { useEffect, useState } from "react";
import { BellOff } from "lucide-react";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { useT } from "@/lib/i18n";
import { safeCall } from "@/lib/safe-call";
import { getMyNotify, optOutMyNotify, type MyNotify } from "@/modules/notify/api";

/**
 * A manager's own WhatsApp alerts switch (the owner 2.12.2026), on the home screen: only for a manager the owner chose as a recipient.
 * It can only stop (as answering "stop"); turning it back on is the owner's, in ניהול → התראות וואטסאפ. Reads and writes only the
 * signed-in member's own row.
 */
export function MyNotifyCard() {
  const { t } = useT();
  const [me, setMe] = useState<MyNotify | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void safeCall(() => getMyNotify(), { label: "getMyNotify" }).then((res) => res.ok && setMe(res.data));
  }, []);
  if (!me?.recipient) return null;
  async function stop() {
    setBusy(true);
    const res = await safeCall(() => optOutMyNotify(), { label: "optOutMyNotify" });
    setBusy(false);
    if (res.ok) {
      setMe(res.data);
      setError("");
    } else setError(res.error);
  }
  return (
    <section className="grid gap-2 rounded-xl border border-line bg-card p-3 text-sm" aria-label={t("ntf.my.title")} data-testid="my-notify">
      <h2 className="flex items-center gap-2 font-semibold">
        <BellOff className="size-4" aria-hidden />
        {t("ntf.my.title")}
      </h2>
      {me.optedOutAt ? (
        <p className="text-muted">{t("ntf.my.stopped", { at: fmtDateTime(me.optedOutAt) })}</p>
      ) : (
        <>
          <p className="text-muted">{t("ntf.my.hint")}</p>
          <button type="button" disabled={busy} onClick={() => void stop()} data-testid="my-notify-stop" className="inline-flex h-10 w-fit items-center rounded-lg border border-line bg-paper px-3 hover:bg-late/20">
            {t("ntf.my.stop")}
          </button>
        </>
      )}
      {error ? <p className="text-late-ink">{error}</p> : null}
    </section>
  );
}
