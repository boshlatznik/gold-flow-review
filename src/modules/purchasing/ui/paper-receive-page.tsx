import { Link } from "@tanstack/react-router";
import { Camera, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BarButton, Note, Shell } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n";
import { fmtDate, fmtDateTime } from "@/lib/mes/rules/dates";
import { paperReceiveSubmit, paperReceiveToday, type PaperReceiveToday } from "@/modules/purchasing/api-paper";
import { poNumberText } from "@/modules/purchasing/rules/order";
import { checkPaperReceipt, parseSheetSize, paperSpec, toSheets, type PaperLineInput, type PaperPo, type PaperUnit } from "@/modules/purchasing/rules/paper";
import { pdfData, shrink } from "@/modules/purchasing/ui/receive-page";

/**
 * קליטת נייר במחסן (הבעלים 30.11.2026: "קליטת נייר"), בטלפון: בוחרים הזמנת נייר (או סורקים / מקלידים את המספר), או "בלי הזמנה";
 * לכל שורה — מה הגיע בגיליונות, בק״ג או בטון, גודל הגיליון והמשקל; צילום תעודת המשלוח של הספק. קבלה חלקית משאירה את השורה פתוחה.
 * פער מול ההזמנה (כמות, גודל, משקל, סוג) — אזהרה לפני האישור, ואחריו למנהל. מסך עובד: ארבע השפות (src/routes/_app.tsx WORKER).
 */
type Row = { key: string; poLineId: string | null; name: string; material: string; gsm: string; size: string; qty: string; unit: PaperUnit; open: number | null; ordered: number | null };

const UNIT_LABEL: Record<PaperUnit, MessageKey> = { sheets: "pin.unitSheets", kg: "pin.unitKg", ton: "pin.unitTon" };
const cm = (n: number) => String(n % 10 === 0 ? n / 10 : n / 10);
const numOf = (v: string) => Number(v.replace(",", "."));

function rowInput(r: Row): PaperLineInput {
  const size = parseSheetSize(r.size);
  return { poLineId: r.poLineId, material: r.material, gsm: numOf(r.gsm) || 0, w: size?.w ?? 0, l: size?.l ?? 0, qty: r.qty.trim() === "" ? 0 : numOf(r.qty), unit: r.unit };
}

const emptyRow = (): Row => ({ key: crypto.randomUUID(), poLineId: null, name: "", material: "", gsm: "", size: "", qty: "", unit: "sheets", open: null, ordered: null });

/** "26/R00012", "26200012", "R00012" → מתאים להזמנה */
function poMatches(p: PaperPo, q: string): boolean {
  const s = q.trim().toLowerCase().replace(/\s+/g, "");
  if (!s) return true;
  const text = poNumberText(p.number).toLowerCase();
  return String(p.number ?? "").includes(s) || text.includes(s) || text.replace("/", "").includes(s) || p.supplierName.toLowerCase().includes(s) || p.lines.some((l) => l.name.toLowerCase().includes(s));
}

export function PaperReceivePage() {
  const { t, server, num } = useT();
  const [view, setView] = useState<PaperReceiveToday | null>(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [po, setPo] = useState<PaperPo | null>(null);
  const [free, setFree] = useState(false);
  const [supplier, setSupplier] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [photo, setPhoto] = useState("");
  const [noteNumber, setNoteNumber] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ warn: string[]; hash: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await paperReceiveToday();
    setLoading(false);
    if (res.ok) {
      setView(res.data);
      setError("");
    } else setError(res.error);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(() => (view?.pos ?? []).filter((p) => poMatches(p, search)), [view, search]);
  const materials = useMemo(() => [...new Set((view?.stock ?? []).map((s) => s.spec.material).filter(Boolean))], [view]);

  function reset() {
    setPhoto("");
    setNoteNumber("");
    setNote("");
    setDone(null);
    setError("");
  }
  function pick(p: PaperPo) {
    reset();
    setFree(false);
    setPo(p);
    setRows(
      p.lines
        .filter((l) => l.open > 0)
        .map((l) => ({ key: l.lineId, poLineId: l.lineId, name: l.name, material: l.spec.material, gsm: String(l.spec.gsm), size: `${cm(l.spec.w)}/${cm(l.spec.l)}`, qty: String(l.open), unit: "sheets" as const, open: l.open, ordered: l.ordered })),
    );
  }
  function startFree() {
    reset();
    setPo(null);
    setFree(true);
    setSupplier("");
    setRows([emptyRow()]);
  }
  const patch = (key: string, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));

  const input = rows.map(rowInput);
  const check = po || free ? checkPaperReceipt(po, input, Boolean(photo)) : null;

  async function submit() {
    if (!check || check.stop.length) return;
    setBusy(true);
    const res = await paperReceiveSubmit({ data: { poId: po?.id ?? null, supplierName: supplier, lines: input, noteNumber, photo, note } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setDone({ warn: res.data.warn, hash: res.data.hash });
    setPo(null);
    setFree(false);
    void load();
  }

  const form = po || free;
  return (
    <Shell
      title={t("pin.title")}
      backTo="/receive"
      actions={
        <BarButton tone="ghost" disabled={loading} onClick={() => void load()}>
          <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} aria-hidden /> {t("rcv.refresh")}
        </BarButton>
      }
    >
      <div className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-3 p-3">
        <Note text={server(error)} />
        {done ? (
          <section className="flex flex-col gap-2 rounded-xl border border-line bg-card p-3">
            <p className="text-lg font-bold text-run-ink">{t("pin.saved")}</p>
            {done.hash ? <p className="text-sm text-muted">{t("pin.hashReceipt", { number: done.hash })}</p> : null}
            {done.warn.length ? (
              <>
                <ul className="list-inside list-disc text-sm text-late-ink">
                  {done.warn.map((w) => (
                    <li key={w}>{server(w)}</li>
                  ))}
                </ul>
                <p className="text-xs text-muted">{t("pin.toManager")}</p>
              </>
            ) : (
              <p className="text-sm text-muted">{t("rcv.allArrived")}</p>
            )}
            <div className="flex flex-wrap gap-2">
              <BarButton onClick={() => setDone(null)}>{t("rcv.another")}</BarButton>
            </div>
          </section>
        ) : form && check ? (
          <section className="flex flex-col gap-3 rounded-xl border border-line bg-card p-3">
            {po ? (
              <div>
                <p className="text-lg font-bold text-title">{po.supplierName || po.supplierKey}</p>
                <p className="text-sm text-muted">
                  {t("rcv.po", { number: poNumberText(po.number) || "—" })}
                  {po.due ? ` · ${t("rcv.due", { date: fmtDate(po.due) })}` : ""}
                </p>
              </div>
            ) : (
              <>
                <p className="rounded-lg bg-risk px-3 py-2 text-sm font-semibold text-risk-ink">{t("pin.freeMark")}</p>
                <label className="flex flex-col gap-1 text-sm">
                  {t("pin.supplier")}
                  <input id="paper-supplier" className="h-11 rounded-lg border border-line bg-card px-2" value={supplier} onChange={(e) => setSupplier(e.target.value)} />
                </label>
              </>
            )}
            <ul className="flex flex-col divide-y divide-line">
              {rows.map((r, i) => {
                const c = check.lines[i];
                const spec = paperSpec(r.material, r.gsm, parseSheetSize(r.size)?.w, parseSheetSize(r.size)?.l);
                const sheets = spec && numOf(r.qty) > 0 ? toSheets(numOf(r.qty), r.unit, spec) : 0;
                return (
                  <li key={r.key} className="flex flex-col gap-2 py-3">
                    {r.poLineId ? (
                      <span>
                        <b className="block text-title">{r.name}</b>
                        <span className="text-xs text-muted">
                          {t("pin.orderedSheets", { n: num(r.ordered ?? 0) })} · {t("pin.openSheets", { n: num(r.open ?? 0) })}
                        </span>
                      </span>
                    ) : (
                      <div className="flex items-center justify-between gap-2">
                        <b className="text-title">{t("pin.line", { n: i + 1 })}</b>
                        {rows.length > 1 ? (
                          <button type="button" aria-label={t("pin.removeLine")} className="inline-flex size-11 items-center justify-center rounded-lg text-muted hover:bg-paper" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>
                            <Trash2 className="size-4" aria-hidden />
                          </button>
                        ) : null}
                      </div>
                    )}
                    <div className="grid grid-cols-2 gap-2">
                      <label className="col-span-2 flex flex-col gap-1 text-sm">
                        {t("pin.material")}
                        <input id={`material-${i}`} list="paper-materials" className="h-11 rounded-lg border border-line bg-card px-2" value={r.material} onChange={(e) => patch(r.key, { material: e.target.value })} />
                      </label>
                      <label className="flex flex-col gap-1 text-sm">
                        {t("pin.size")}
                        <input id={`size-${i}`} className="h-11 rounded-lg border border-line bg-card px-2" dir="ltr" inputMode="decimal" placeholder="70/100" value={r.size} onChange={(e) => patch(r.key, { size: e.target.value })} />
                      </label>
                      <label className="flex flex-col gap-1 text-sm">
                        {t("pin.gsm")}
                        <input id={`gsm-${i}`} className="h-11 rounded-lg border border-line bg-card px-2" inputMode="decimal" value={r.gsm} onChange={(e) => patch(r.key, { gsm: e.target.value })} />
                      </label>
                      <label className="flex flex-col gap-1 text-sm">
                        {t("rcv.arrived")}
                        <input id={`qty-${i}`} className="h-12 rounded-lg border border-line bg-card px-2 text-lg" inputMode="decimal" value={r.qty} onChange={(e) => patch(r.key, { qty: e.target.value })} />
                      </label>
                      <label className="flex flex-col gap-1 text-sm">
                        {t("pin.unit")}
                        <select id={`unit-${i}`} className="h-12 rounded-lg border border-line bg-card px-2" value={r.unit} onChange={(e) => patch(r.key, { unit: e.target.value as PaperUnit })}>
                          {(["sheets", "kg", "ton"] as const).map((u) => (
                            <option key={u} value={u}>
                              {t(UNIT_LABEL[u])}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    {r.unit !== "sheets" && sheets ? <span className="text-sm font-semibold text-title">{t("pin.isSheets", { n: num(sheets) })}</span> : null}
                    {c?.warn.map((w) => (
                      <span key={w} className="text-sm text-risk-ink">
                        ⚠ {server(w)}
                      </span>
                    ))}
                  </li>
                );
              })}
            </ul>
            <datalist id="paper-materials">
              {materials.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
            {free ? (
              <BarButton size="sm" tone="ghost" onClick={() => setRows((rs) => [...rs, emptyRow()])}>
                <Plus className="size-4" aria-hidden /> {t("pin.addLine")}
              </BarButton>
            ) : null}
            <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-line p-4 text-sm text-muted">
              {photo.startsWith("data:application/pdf") ? (
                <span className="font-semibold text-title">{t("rcv.scanAdded")}</span>
              ) : photo ? (
                <img src={photo} alt={t("rcv.photoAlt")} className="max-h-64 rounded-lg" />
              ) : (
                <Camera className="size-8" aria-hidden />
              )}
              {photo ? t("rcv.photoAgain") : t("rcv.photoTake")}
              <input
                id="paper-photo"
                type="file"
                accept="image/*"
                capture="environment"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void shrink(f).then(setPhoto, () => setError(t("rcv.photoFail")));
                }}
              />
            </label>
            <label className="cursor-pointer self-center text-sm font-semibold text-action-ink underline">
              {t("rcv.scanPdf")}
              <input
                id="paper-pdf"
                type="file"
                accept="application/pdf"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void pdfData(f).then(setPhoto, () => setError(t("rcv.photoFail")));
                }}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t("rcv.noteNumber")}
              <input id="paper-note-number" className="h-11 rounded-lg border border-line bg-card px-2" dir="ltr" value={noteNumber} onChange={(e) => setNoteNumber(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t("rcv.note")}
              <input id="paper-note" className="h-11 rounded-lg border border-line bg-card px-2" value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
            {check.stop.length || (!po && check.warn.length) ? (
              <div className="flex flex-col gap-1 text-sm">
                {check.stop.map((s) => (
                  <p key={s} className="font-semibold text-late-ink">
                    ⛔ {server(s)}
                  </p>
                ))}
                {po
                  ? null
                  : check.warn.map((s) => (
                      <p key={s} className="text-risk-ink">
                        ⚠ {server(s)}
                      </p>
                    ))}
              </div>
            ) : null}
            {po && check.warn.some((w) => !check.lines.some((l) => l.warn.includes(w))) ? (
              <div className="flex flex-col gap-1 text-sm">
                {check.warn
                  .filter((w) => !check.lines.some((l) => l.warn.includes(w)))
                  .map((s) => (
                    <p key={s} className="text-risk-ink">
                      ⚠ {server(s)}
                    </p>
                  ))}
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <BarButton disabled={busy || check.stop.length > 0} onClick={() => void submit()}>
                {busy ? t("rcv.saving") : t("rcv.confirm")}
              </BarButton>
              <BarButton
                tone="ghost"
                disabled={busy}
                onClick={() => {
                  setPo(null);
                  setFree(false);
                }}
              >
                {t("rcv.back")}
              </BarButton>
            </div>
          </section>
        ) : (
          <>
            <input id="paper-po-search" className="h-11 rounded-lg border border-line bg-card px-3" placeholder={t("pin.search")} value={search} onChange={(e) => setSearch(e.target.value)} />
            {!view ? <p className="text-sm text-muted">{t("rcv.loading")}</p> : null}
            {view && !shown.length ? <p className="text-sm text-muted">{search ? t("rcv.noneMatch") : t("pin.none")}</p> : null}
            <ul className="flex flex-col gap-2">
              {shown.map((p) => (
                <li key={p.id}>
                  <button type="button" onClick={() => pick(p)} className="flex w-full flex-col gap-0.5 rounded-xl border border-line bg-card p-3 text-start hover:bg-paper">
                    <b className="text-title">{p.supplierName || p.supplierKey}</b>
                    <span className="text-sm text-muted">
                      {t("rcv.po", { number: poNumberText(p.number) || "—" })}
                      {p.due ? ` · ${t("rcv.due", { date: fmtDate(p.due) })}` : ""} · {t("rcv.lines", { n: p.lines.filter((l) => l.open > 0).length })}
                    </span>
                    <span className="truncate text-xs text-muted">{p.lines.map((l) => l.name).join(" · ")}</span>
                  </button>
                </li>
              ))}
            </ul>
            <BarButton tone="ghost" onClick={startFree}>
              {t("pin.free")}
            </BarButton>
            <Link to="/receive" className="self-center text-sm font-semibold text-action-ink underline">
              {t("pin.otherGoods")}
            </Link>
          </>
        )}

        {view?.recent.length ? (
          <section className="flex flex-col gap-1">
            <h2 className="text-sm font-bold text-title">{t("pin.recent")}</h2>
            <ul className="flex flex-col divide-y divide-line rounded-xl border border-line bg-card">
              {view.recent.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span className="min-w-0 flex-1 truncate text-muted">
                    {r.supplierName || "—"} · {r.withoutPo ? t("pin.noPo") : t("rcv.po", { number: poNumberText(r.poNumber) || "—" })} · {t("pin.sheetsN", { n: num(r.sheets) })} · {fmtDateTime(r.at)} · {r.by}
                  </span>
                  {r.warn.length ? <span className="rounded-full bg-risk px-2 py-0.5 text-xs font-bold text-risk-ink">{r.reviewed ? t("pin.reviewed") : t("pin.toCheck")}</span> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </Shell>
  );
}
