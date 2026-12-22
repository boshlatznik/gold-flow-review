import { useCallback, useEffect, useState } from "react";
import { useT, type MessageKey } from "@/lib/i18n";
import { useProfile } from "@/components/mes-ui";
import { hasRole } from "@/lib/mes/rules/roles";
import { fmtDate } from "@/lib/mes/rules/dates";
import { purchaseJobBoard, purchaseReqPress } from "@/modules/purchasing/api-v2";
import type { JobBoard as JobBoardView } from "@/modules/purchasing/server/requisitions.server";

/**
 * PURCHASING-V2, שקע בכרטיס הפקע (components/job-card.tsx, lazy, רק כשמודול הרכש דולק): הח״צ להצמדה של הפקע — צריך, במלאי,
 * והדרישה ומצבה; ו"להזמין ח״צ לפקע" לעובדי ההצמדה, למנהל הדפוס, למנהל הייצור ולמשרד. בלי מחיר ובלי ספק.
 * נראה גם בחלון שבמסך התחנה: ארבע השפות.
 */
const TONE: Record<string, string> = {
  stock: "bg-run text-run-ink",
  short: "bg-late text-late-ink",
  nodata: "bg-hold text-hold-ink",
  proposed: "bg-risk text-risk-ink",
  confirmed: "bg-risk text-risk-ink",
  drafted: "bg-wait text-ink",
  ordered: "bg-wait text-ink",
  arrived: "bg-run text-run-ink",
  not_needed: "bg-paper text-muted",
};
const LABEL: Record<string, MessageKey> = {
  stock: "jb.st.stock",
  short: "jb.st.short",
  nodata: "jb.st.nodata",
  proposed: "jb.st.proposed",
  confirmed: "jb.st.confirmed",
  drafted: "jb.st.drafted",
  ordered: "jb.st.ordered",
  arrived: "jb.st.arrived",
  not_needed: "jb.st.not_needed",
};

export function JobBoard({ woId }: { woId: string }) {
  const { t, num, server } = useT();
  const profile = useProfile();
  const [b, setB] = useState<JobBoardView | null>(null);
  const [open, setOpen] = useState(false);
  const [qty, setQty] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const r = await purchaseJobBoard({ data: woId });
    if (r.ok) setB(r.data);
  }, [woId]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!b || b.state === "none") return null;
  const canPress =
    !profile.partnerId && (hasRole(profile, "print", "production", "admin") || (profile.role === "operator" && profile.machines.some((m) => m.centerId === "mount")));
  const label = b.state === "stock" && b.req ? "jb.st.stockSaid" : LABEL[b.state];
  const pressable = canPress && (b.state === "short" || b.state === "proposed" || b.state === "confirmed");
  const send = async () => {
    setBusy(true);
    setError("");
    const n = qty.trim() ? Number(qty.replace(/,/g, "")) : undefined;
    const r = await purchaseReqPress({ data: { woId, qty: n, note, source: "station" } });
    setBusy(false);
    if (!r.ok) return setError(server(r.error));
    setOpen(false);
    setMsg(t("jb.sent"));
    void load();
  };
  return (
    <div className="grid gap-2 rounded-xl border border-line bg-card px-3 py-2 text-sm" role="status">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-bold text-title">{t("jb.title")}</span>
        {label ? <span className={`rounded-full px-2.5 py-0.5 font-bold ${TONE[b.state] ?? ""}`}>{t(label)}</span> : null}
        {b.name ? <span className="font-semibold text-title">{b.name}</span> : null}
        {b.need ? <span className="text-ink">{t("jb.need", { n: num(b.need) })}</span> : null}
        {b.need ? <span className="text-muted">{t("jb.stockN", { n: num(b.inStock) })}</span> : null}
        {b.req?.needBy ? <span className="text-muted">{t("pv2.req.needBy", { date: fmtDate(b.req.needBy) })}</span> : null}
        {pressable && !open ? (
          <button type="button" className="ms-auto rounded-lg bg-action px-3 py-1.5 font-bold text-title hover:bg-action-deep" onClick={() => {
            setQty(String(b.req?.qty ?? b.need));
            setOpen(true);
          }}>
            {t("jb.order")}
          </button>
        ) : null}
      </p>
      {open ? (
        <div className="grid gap-2 sm:grid-cols-[auto_1fr_auto] sm:items-end">
          <label className="grid gap-1 text-xs font-bold text-muted">
            {t("jb.qty")}
            <input inputMode="numeric" className="h-10 w-32 rounded-lg border border-line px-2 text-base text-title" value={qty} onChange={(e) => setQty(e.target.value)} />
          </label>
          <label className="grid gap-1 text-xs font-bold text-muted">
            {t("jb.note")}
            <input className="h-10 rounded-lg border border-line px-2 text-base text-title" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="flex gap-2">
            <button type="button" disabled={busy} className="h-10 rounded-lg bg-action px-4 font-bold text-title disabled:opacity-50" onClick={() => void send()}>
              {t("jb.send")}
            </button>
            <button type="button" className="h-10 rounded-lg border border-line px-3 font-bold text-muted" onClick={() => setOpen(false)}>
              {t("pv2.cancel")}
            </button>
          </div>
          <p className="text-xs text-muted sm:col-span-3">{t("jb.hint")}</p>
        </div>
      ) : null}
      {msg ? <p className="text-xs font-bold text-run-ink">{msg}</p> : null}
      {error ? <p className="text-xs font-bold text-late-ink">{error}</p> : null}
    </div>
  );
}
