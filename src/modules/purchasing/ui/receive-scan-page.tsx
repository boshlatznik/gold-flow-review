import { Link } from "@tanstack/react-router";
import { Camera, ScanLine, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CameraScan } from "@/components/camera-scan";
import { Shell } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import { fmtDate } from "@/lib/mes/rules/dates";
import { poNumberText } from "@/modules/purchasing/rules/order";
import { receiveScanHome, receiveScanResolve, receiveScanSubmit } from "@/modules/purchasing/api-v2";
import type { ExpectedPo } from "@/modules/purchasing/server/receive-scan.server";
import { shrink } from "@/modules/purchasing/ui/receive-page";

/**
 * PURCHASING-V2, קבלה בסריקה בטלפון (docs/specs/purchasing-v2.md §5.6): ההזמנות שצפויות (המאחרות קודם, עם הפקעות שמחכות),
 * סריקת ה־QR של ההזמנה, ואז סריקת התוויות של המשטחים — כל משטח שורה עם כמות (מהתווית, או הרגילה אצל הספק) ואצווה; תווית לא מוכרת —
 * בוחרים שורה, ומהפעם הבאה היא מזוהה. צילום תעודת המשלוח ומספרה, וסיום: קבלה (חלקית אם נשאר). בלי מחירים. מסך עובד: ארבע השפות.
 * הלשונית "קבלה" של אפליקציית התפקידים (/m, DISPATCH-V2 §4.3) מציגה את הרכיב הזה (ReceiveScan), בלי מעטפת משלה.
 */
type Pallet = { lineId: number; qty: string; label: string; lot: string };

export function ReceiveScan() {
  const { t, num, server } = useT();
  const [pos, setPos] = useState<ExpectedPo[] | null>(null);
  const [po, setPo] = useState<ExpectedPo | null>(null);
  const [pallets, setPallets] = useState<Pallet[]>([]);
  const [code, setCode] = useState("");
  const [camera, setCamera] = useState(false);
  const [photo, setPhoto] = useState("");
  const [noteNumber, setNoteNumber] = useState("");
  const [msg, setMsg] = useState<{ tone: "ok" | "warn" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const load = useCallback(async () => {
    const r = await receiveScanHome();
    if (r.ok) setPos(r.data);
    else setMsg({ tone: "bad", text: server(r.error) });
  }, [server]);
  useEffect(() => {
    void load();
  }, [load]);

  const lineName = (id: number) => po?.lines.find((l) => l.lineId === id)?.itemName ?? "";
  const scanned = useMemo(() => {
    const m = new Map<number, number>();
    for (const p of pallets) m.set(p.lineId, (m.get(p.lineId) ?? 0) + (Number(p.qty.replace(/,/g, "")) || 0));
    return m;
  }, [pallets]);
  const openTotal = po ? po.lines.reduce((s, l) => s + l.open, 0) : 0;
  const got = [...scanned.values()].reduce((s, q) => s + q, 0);

  const onCode = async (raw: string) => {
    const text = raw.trim();
    if (!text || busyRef.current) return;
    busyRef.current = true;
    setCode("");
    const r = await receiveScanResolve({ data: { code: text, poNumber: po?.number, supplierKey: po?.supplierKey } });
    busyRef.current = false;
    if (!r.ok) return setMsg({ tone: "bad", text: server(r.error) });
    const s = r.data;
    if (s.kind === "po") {
      const found = pos?.find((p) => p.number === s.po.number && p.supplierKey === s.po.supplierKey) ?? { ...s.po, late: false, jobs: [] };
      setPo(found);
      setPallets([]);
      setPhoto("");
      setNoteNumber("");
      return setMsg(null);
    }
    if (s.kind === "unknown" || !po) return setMsg({ tone: "bad", text: po ? t("rs.notThis") : t("rs.unknownPo") });
    if (s.label && pallets.some((p) => p.label && p.label.toUpperCase() === s.label.toUpperCase())) return setMsg({ tone: "warn", text: t("rs.dup") });
    const lineId = s.lineId ?? 0;
    setPallets((list) => [...list, { lineId, qty: s.qty ? String(s.qty) : "", label: s.label, lot: s.lot }]);
    setMsg(s.known && lineId ? { tone: "ok", text: t("rs.added", { name: lineName(lineId), qty: s.qty ? num(s.qty) : "?" }) } : { tone: "warn", text: t("rs.unknownLabel") });
  };

  const finish = async () => {
    if (!po) return;
    setBusy(true);
    const r = await receiveScanSubmit({
      data: { poNumber: po.number, supplierKey: po.supplierKey, pallets: pallets.map((p) => ({ lineId: p.lineId, qty: Number(p.qty.replace(/,/g, "")), label: p.label, lot: p.lot })), noteNumber, photo, note: "" },
    });
    setBusy(false);
    if (!r.ok) return setMsg({ tone: "bad", text: server(r.error) });
    setMsg({ tone: r.data.warn.length ? "warn" : "ok", text: [t("rs.done", { number: r.data.number }), ...r.data.warn.map(server)].join(" · ") });
    setPo(null);
    setPallets([]);
    void load();
  };

  const banner = msg ? (
    <p className={`rounded-xl px-3 py-2 text-sm font-bold ${msg.tone === "ok" ? "bg-run text-run-ink" : msg.tone === "warn" ? "bg-risk text-risk-ink" : "bg-late text-late-ink"}`} role="status">
      {msg.text}
    </p>
  ) : null;

  const scanBox = (
    <div className="grid gap-2">
      {camera ? <CameraScan onCode={(c) => void onCode(c)} paused={busy} /> : null}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void onCode(code);
        }}
      >
        <input className="h-12 min-w-0 flex-1 rounded-xl border border-line bg-card px-3 text-base" dir="ltr" placeholder={t("rs.code")} value={code} autoFocus onChange={(e) => setCode(e.target.value)} />
        <button type="submit" className="h-12 rounded-xl bg-header px-4 font-bold text-card">
          {t("rs.go")}
        </button>
        <button type="button" aria-label={t("rs.title")} className={`h-12 rounded-xl px-3 ${camera ? "bg-action text-title" : "border border-line bg-card text-title"}`} onClick={() => setCamera((c) => !c)}>
          <ScanLine size={22} />
        </button>
      </form>
    </div>
  );

  if (!po) {
    const late = (pos ?? []).filter((p) => p.late).length;
    return (
      <div className="mx-auto grid w-full max-w-md gap-3 p-3">
        <div className="grid grid-cols-2 gap-2">
          <div className="grid rounded-2xl border border-line bg-card px-3 py-2">
            <span className="text-2xl font-extrabold text-title">{num(pos?.length ?? 0)}</span>
            <span className="text-xs font-bold text-muted">{t("rs.tile.open")}</span>
          </div>
          <div className="grid rounded-2xl border border-line bg-card px-3 py-2">
            <span className={`text-2xl font-extrabold ${late ? "text-late-ink" : "text-title"}`}>{num(late)}</span>
            <span className="text-xs font-bold text-muted">{t("rs.tile.late")}</span>
          </div>
        </div>
        <p className="text-sm text-muted">{t("rs.scanHint")}</p>
        {scanBox}
        {banner}
        <h2 className="text-base font-bold text-title">{t("rs.expected")}</h2>
        {!pos ? <p className="text-sm text-muted">{t("rs.loading")}</p> : null}
        {pos && !pos.length ? <p className="text-sm text-muted">{t("rs.none")}</p> : null}
        {(pos ?? []).slice(0, 40).map((p) => (
          <button
            key={`${p.supplierKey}-${p.number}`}
            type="button"
            className={`grid gap-1 rounded-2xl border border-line bg-card px-3 py-2 text-start ${p.late ? "border-s-4 border-s-late-ink" : ""}`}
            onClick={() => {
              setPo(p);
              setPallets([]);
              setMsg(null);
            }}
          >
            <span className="flex items-center gap-2">
              <b className="text-title">{p.supplierName || p.supplierKey}</b>
              <span className="ms-auto text-xs text-muted" dir="ltr">
                {poNumberText(p.number)}
              </span>
            </span>
            <span className="text-sm text-ink">
              {p.lines
                .slice(0, 2)
                .map((l) => `${l.itemName} · ${num(l.open)}`)
                .join(" | ")}
              {p.lines.length > 2 ? ` · ${t("rs.lines", { n: p.lines.length })}` : ""}
            </span>
            <span className={`text-xs ${p.late ? "font-bold text-late-ink" : "text-muted"}`}>
              {p.due ? (p.late ? t("rs.lateDue", { date: fmtDate(p.due) }) : t("rs.due", { date: fmtDate(p.due) })) : ""}
              {p.jobs.length ? ` · ${t("rs.jobs", { list: p.jobs.join(", ") })}` : ""}
            </span>
          </button>
        ))}
      </div>
    );
  }

  const partial = got < openTotal;
  return (
    <div className="mx-auto grid w-full max-w-md gap-3 p-3">
      <div className="grid gap-1 rounded-2xl bg-header px-3 py-3 text-card">
        <button type="button" className="justify-self-start text-sm text-card/80" onClick={() => setPo(null)}>
          → {t("rs.back")}
        </button>
        <div className="flex items-center gap-2">
          <b className="text-lg">{po.supplierName || po.supplierKey}</b>
          <span className="ms-auto text-sm" dir="ltr">
            {poNumberText(po.number)}
          </span>
        </div>
        <span className="h-2 overflow-hidden rounded-full bg-card/20">
          <span className="block h-full bg-run-ink" style={{ width: `${openTotal ? Math.min(100, (got / openTotal) * 100) : 0}%` }} />
        </span>
        <span className="text-sm">{t("rs.progress", { n: pallets.length, got: num(got), open: num(openTotal) })}</span>
      </div>
      {scanBox}
      {banner}
      <ul className="grid gap-1 rounded-2xl border border-line bg-card px-3 py-2 text-sm">
        {po.lines.map((l) => (
          <li key={l.lineId} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-semibold text-title">{l.itemName}</span>
            <span className="text-muted">
              {num(scanned.get(l.lineId) ?? 0)} / {num(l.open)}
            </span>
          </li>
        ))}
      </ul>
      {pallets.length ? (
        <ul className="grid gap-2">
          {pallets.map((p, i) => (
            <li key={`${p.label}-${i}`} className={`grid gap-1 rounded-2xl border bg-card px-3 py-2 text-sm ${p.lineId ? "border-line" : "border-risk-ink"}`}>
              <div className="flex items-center gap-2">
                <b className="text-title">{t("rs.pallet", { n: i + 1 })}</b>
                {p.label ? (
                  <span className="truncate text-xs text-muted" dir="ltr">
                    {p.label}
                  </span>
                ) : null}
                {p.lot ? <span className="text-xs text-muted">{t("rs.lot", { lot: p.lot })}</span> : null}
                <button type="button" aria-label={t("rs.remove")} className="ms-auto text-muted" onClick={() => setPallets((list) => list.filter((_, j) => j !== i))}>
                  <Trash2 size={18} />
                </button>
              </div>
              <div className="flex items-center gap-2">
                <select
                  className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-card px-2"
                  value={p.lineId || ""}
                  aria-label={t("rs.chooseLine")}
                  onChange={(e) => setPallets((list) => list.map((x, j) => (j === i ? { ...x, lineId: Number(e.target.value) } : x)))}
                >
                  <option value="">{t("rs.chooseLine")}</option>
                  {po.lines.map((l) => (
                    <option key={l.lineId} value={l.lineId}>
                      {l.itemName}
                    </option>
                  ))}
                </select>
                <input
                  className="h-10 w-28 rounded-lg border border-line px-2 text-base"
                  inputMode="numeric"
                  aria-label={t("rs.qty")}
                  placeholder={t("rs.qty")}
                  value={p.qty}
                  onChange={(e) => setPallets((list) => list.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))}
                />
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="grid gap-2 rounded-2xl border border-line bg-card px-3 py-2">
        <label className="flex items-center gap-2 text-sm font-bold text-action-ink">
          <Camera size={18} /> {photo ? t("rs.photoDone") : t("rs.photo")}
          <input
            type="file"
            accept="image/*,application/pdf"
            capture="environment"
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void shrink(f).then(setPhoto, () => setMsg({ tone: "bad", text: t("rcv.photoFail") }));
            }}
          />
        </label>
        <input className="h-10 rounded-lg border border-line px-2 text-base" dir="ltr" placeholder={t("rs.noteNumber")} value={noteNumber} maxLength={40} onChange={(e) => setNoteNumber(e.target.value)} />
      </div>
      <button
        type="button"
        disabled={busy || !pallets.length || pallets.some((p) => !p.lineId || !(Number(p.qty) > 0))}
        className="h-14 rounded-2xl bg-action text-base font-bold text-title disabled:opacity-50"
        onClick={() => void finish()}
      >
        {partial ? t("rs.finishPartial") : t("rs.finish")}
      </button>
      <p className="text-center text-xs text-muted">{t("rs.finishHint")}</p>
    </div>
  );
}

export function ReceiveScanPage() {
  const { t } = useT();
  return (
    <Shell title={t("rs.title")} backTo="/receive" actions={<Link to="/receive" className="text-sm font-bold text-action-ink">{t("rcv.title")}</Link>}>
      <ReceiveScan />
    </Shell>
  );
}
