/**
 * הגדרות ← חשבשבת → החיבור (הבעלים 14.12.2026, חלופה A שלב 2): האם הסוכן בשרת חשבשבת פונה, מאיזה מחשב ובאיזו גרסה, וקוד הצימוד
 * (PairCard) לבעלים כשאין חיבור — אותו כרטיס שבדוחות (/hash). רק מציג: hashInfo({ quiet }) לא מעיר את הסוכן ולא מנפיק אסימון "ער".
 * מי רואה: אדמיניסטרציה ובעלים (rules/manage-nav.ts HASH_PANELS); את הקוד מאשר הבעלים בלבד, כמו ב־/hash (השרת: hashPairApprove).
 */
import { useEffect, useState } from "react";
import { Server } from "lucide-react";
import { hashInfo, hashPairApprove, type HashInfo } from "@/lib/mes/api";
import { useProfile } from "@/components/mes-ui";
import { showToast } from "@/components/toast";
import { safeCall } from "@/lib/safe-call";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { hasRole } from "@/lib/mes/rules/roles";
import { useT } from "@/lib/i18n";

export function HashConnectionPanel() {
  const { t, server } = useT();
  const profile = useProfile();
  const [info, setInfo] = useState<HashInfo | null>(null);
  const [error, setError] = useState("");
  const load = () =>
    void safeCall(() => hashInfo({ data: { quiet: true } }), { label: "hashInfo" }).then((res) => {
      if (res.ok) setInfo(res.data);
      else setError(res.error ? server(res.error) : t("hconn.loadFail"));
    });
  useEffect(load, []);
  const owner = hasRole(profile);
  return (
    <section className="grid gap-2 rounded-xl border border-line bg-card p-4" aria-label={t("hconn.title")}>
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <Server className="size-4 text-action-ink" aria-hidden />
        {t("hconn.title")}
      </h2>
      {error ? <p className="text-sm text-late-ink">{error}</p> : null}
      {!info && !error ? <span className="h-6 w-40 animate-pulse rounded-full bg-wait" /> : null}
      {info ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" data-testid="hash-connection">
          <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${info.online ? "bg-run text-run-ink" : "bg-hold text-hold-ink"}`}>
            <span className={`size-1.5 rounded-full ${info.online ? "bg-run-ink" : "bg-hold-ink"}`} aria-hidden />
            {info.online ? t("hconn.online") : info.seenAt ? t("hconn.offline") : t("hconn.never")}
          </span>
          {info.seenAt ? <span className="text-muted">{t("hconn.seen", { time: fmtDateTime(info.seenAt) })}</span> : null}
          {info.computer ? (
            <bdi dir="ltr" className="text-muted">
              {info.computer}
            </bdi>
          ) : null}
          {info.version ? <span className="text-muted">{t("hconn.version", { v: info.version })}</span> : null}
        </div>
      ) : null}
      {owner && info && !info.online ? <PairCard onConnected={load} bare /> : null}
      {!owner && info && !info.online ? <p className="text-sm text-muted">{t("hconn.ownerPairs")}</p> : null}
    </section>
  );
}

/**
 * ההתקנה בשרת מציגה קוד בן 6 ספרות; הבעלים מקליד אותו כאן — בלי להעתיק מפתח. אין רשימה של בקשות ממתינות: בקשה עוד לא שייכת
 * לאף מפעל, ורשימה כזו הציגה לכל מפעל את הקודים של כל המפעלים (#158, RISK-01). הקוד מהמסך של השרת הוא ההוכחה.
 * בשימוש גם בדוחות חשבשבת (components/hash-reports.tsx).
 */
export function PairCard({ onConnected, bare = false }: { onConnected: () => void; /** בתוך כרטיס אחר (הגדרות): בלי מסגרת משלו */ bare?: boolean }) {
  const { t } = useT();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const approve = async () => {
    setBusy(true);
    const r = await hashPairApprove({ data: code });
    setBusy(false);
    if (!r.ok) return showToast(r.error, "error");
    showToast(t("hash.pair.done", { computer: r.data.computer || t("hash.pair.server") }));
    setCode("");
    window.setTimeout(onConnected, 6000);
  };
  return (
    <form
      className={bare ? "grid gap-2 border-t border-line pt-3" : "grid gap-2 rounded-xl border border-line bg-card p-3"}
      onSubmit={(e) => {
        e.preventDefault();
        if (code.length === 6 && !busy) void approve();
      }}
    >
      <p className="flex items-center gap-2 font-bold text-title">
        <Server className="size-4 text-action-ink" aria-hidden /> {t("hash.pair.title")}
      </p>
      <p className="text-sm text-muted">{t("hash.pair.hint")}</p>
      <div className="flex flex-wrap items-center gap-3">
        <input
          aria-label={t("hash.pair.codeLabel")}
          placeholder={t("hash.pair.codeLabel")}
          inputMode="numeric"
          autoComplete="off"
          maxLength={6}
          dir="ltr"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          className="h-10 w-36 rounded-lg border border-line bg-paper px-3 text-center text-lg tracking-widest text-title"
        />
        <button type="submit" disabled={busy || code.length !== 6} className="h-10 rounded-lg bg-action px-4 text-sm font-bold text-title disabled:opacity-50">
          {busy ? t("hash.pair.approving") : t("hash.pair.approve")}
        </button>
      </div>
    </form>
  );
}
