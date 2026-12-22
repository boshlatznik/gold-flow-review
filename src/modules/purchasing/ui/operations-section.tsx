/**
 * קטלוג הפעולות לקבלני משנה (END166) — במסך רכש היום, ליד מחירון קבלני המשנה. רשימת הספקים (ניתנת להרחבה), הפעולות (מק"ט, שם, שלב,
 * מחיר אחרון, ספקים), וייבוא מהרכש בחשבשבת — קריאה בלבד מההזמנות שכבר נקראו. ובמסך ההזמנה: OpsDatalist לבחירת פעולה בשדה המק"ט.
 */
import { useEffect, useState } from "react";
import { BarButton } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { purchaseOpDelete, purchaseOpImport, purchaseOpPreview, purchaseOps, purchaseOpSave, purchaseOpSupplierSave, subPrices } from "@/modules/purchasing/api";
import { CURRENCIES } from "@/modules/purchasing/rules/order";
import type { OperationCandidate, PurchaseOperation } from "@/modules/purchasing/rules/operations";
import { sameKey } from "@/modules/purchasing/rules/status";

type View = { ops: PurchaseOperation[]; suppliers: { supplierKey: string; name: string }[] };
type Form = { id: string; code: string; name: string; supplierKeys: string[]; centerId: string; lastPrice: string; currency: string; active: boolean };
const EMPTY: Form = { id: "", code: "", name: "", supplierKeys: [], centerId: "", lastPrice: "", currency: 'ש"ח', active: true };

const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });

export function OperationsCatalog({ onError, onDone }: { onError: (msg: string) => void; onDone: (msg: string) => void }) {
  const { t, server } = useT();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View | null>(null);
  const [centers, setCenters] = useState<{ id: string; name: string }[]>([]);
  const [form, setForm] = useState<Form>(EMPTY);
  const [sup, setSup] = useState({ supplierKey: "", name: "" });
  const [preview, setPreview] = useState<{ candidates: OperationCandidate[]; at: string | null } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  async function show() {
    setOpen((o) => !o);
    if (view) return;
    const [res, sp] = await Promise.all([purchaseOps(), subPrices()]);
    if (res.ok) setView(res.data);
    else onError(server(res.error));
    if (sp.ok) setCenters(sp.data.centers);
  }
  async function run<T>(fn: () => Promise<{ ok: true; data: T } | { ok: false; error: string }>, done?: (d: T) => void) {
    setBusy(true);
    const res = await fn();
    setBusy(false);
    if (!res.ok) return onError(server(res.error));
    done?.(res.data);
  }
  const save = () =>
    run(
      () => purchaseOpSave({ data: { ...form, lastPrice: Number(form.lastPrice || 0) } }),
      (d) => {
        setView(d);
        setForm(EMPTY);
        onDone(t("ops.saved"));
      },
    );
  const loadPreview = () =>
    run(
      () => purchaseOpPreview(),
      (d) => {
        setPreview(d);
        setPicked(new Set(d.candidates.filter((c) => !c.known).map((c) => c.code)));
      },
    );
  const doImport = () =>
    run(
      () => purchaseOpImport({ data: { codes: [...picked] } }),
      (d) => {
        setView({ ops: d.ops, suppliers: d.suppliers });
        setPreview(null);
        onDone(t("ops.imported", { n: d.imported }));
      },
    );
  const field = "h-10 rounded-lg border border-line bg-card px-2 text-sm";
  const supName = (k: string) => view?.suppliers.find((s) => sameKey(s.supplierKey, k))?.name || k;

  return (
    <section className="rounded-xl border border-line bg-card">
      <button type="button" className="flex w-full items-center justify-between px-3 py-2 text-start text-sm font-bold text-title" onClick={() => void show()}>
        {t("ops.title")}
        <span className="text-xs font-normal text-muted">{open ? t("ops.close") : t("ops.open")}</span>
      </button>
      {open ? (
        <div className="flex flex-col gap-3 border-t border-line p-3 text-sm">
          <p className="text-xs text-muted">{t("ops.hint")}</p>
          {!view ? <p className="text-muted">{t("ops.loading")}</p> : null}
          {view ? (
            <>
              <b className="text-title">{t("ops.suppliers")}</b>
              <ul className="divide-y divide-line rounded-lg border border-line">
                {view.suppliers.map((s) => (
                  <li key={s.supplierKey} className="flex items-center gap-2 px-2 py-1.5">
                    <span className="min-w-0 flex-1">
                      <b dir="ltr">{s.supplierKey}</b> {s.name}
                    </span>
                    <button
                      type="button"
                      className="text-xs font-semibold text-late-ink underline"
                      disabled={busy}
                      onClick={() => void run(() => purchaseOpSupplierSave({ data: { ...s, remove: true } }), setView)}
                    >
                      {t("ops.remove")}
                    </button>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap items-end gap-2">
                <label className="flex flex-col gap-1">
                  {t("ops.supplierKey")}
                  <input id="ops-sup-key" className={field} dir="ltr" value={sup.supplierKey} onChange={(e) => setSup({ ...sup, supplierKey: e.target.value })} />
                </label>
                <label className="flex flex-col gap-1">
                  {t("ops.supplierName")}
                  <input id="ops-sup-name" className={field} value={sup.name} onChange={(e) => setSup({ ...sup, name: e.target.value })} />
                </label>
                <BarButton
                  size="sm"
                  tone="ghost"
                  disabled={busy || !sup.supplierKey.trim()}
                  onClick={() =>
                    void run(
                      () => purchaseOpSupplierSave({ data: { ...sup, remove: false } }),
                      (d) => {
                        setView(d);
                        setSup({ supplierKey: "", name: "" });
                      },
                    )
                  }
                >
                  {t("ops.addSupplier")}
                </BarButton>
              </div>

              <b className="text-title">{t("ops.list", { n: view.ops.length })}</b>
              {!view.ops.length ? <p className="text-muted">{t("ops.none")}</p> : null}
              {view.ops.length ? (
                <ul className="max-h-72 divide-y divide-line overflow-y-auto rounded-lg border border-line">
                  {view.ops.map((o) => (
                    <li key={o.id} className="flex flex-wrap items-center gap-2 px-2 py-1.5">
                      <span className="min-w-0 flex-1">
                        <b>{o.code}</b> {o.name} · {money(o.lastPrice)} {o.currency}
                        <span className="block text-xs text-muted">
                          {o.supplierKeys.length ? o.supplierKeys.map(supName).join(", ") : t("ops.allSuppliers")} ·{" "}
                          {o.centerId ? (centers.find((c) => c.id === o.centerId)?.name ?? o.centerId) : t("ops.anyCenter")}
                          {o.lastOrder ? ` · ${t("ops.lastOrder", { order: o.lastOrder })}` : ""}
                          {o.source === "import" ? ` · ${t("ops.fromImport")}` : ""}
                          {o.active ? "" : ` · ${t("ops.off")}`}
                        </span>
                      </span>
                      <button
                        type="button"
                        className="text-xs font-semibold text-action-ink underline"
                        onClick={() => setForm({ ...o, lastPrice: String(o.lastPrice) })}
                      >
                        {t("ops.edit")}
                      </button>
                      <button type="button" className="text-xs font-semibold text-late-ink underline" disabled={busy} onClick={() => void run(() => purchaseOpDelete({ data: { id: o.id } }), setView)}>
                        {t("ops.delete")}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}

              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                <label className="flex flex-col gap-1">
                  {t("ops.code")}
                  <input id="ops-code" className={field} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} />
                </label>
                <label className="flex flex-col gap-1">
                  {t("ops.name")}
                  <input id="ops-name" className={field} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </label>
                <label className="flex flex-col gap-1">
                  {t("ops.center")}
                  <select id="ops-center" className={field} value={form.centerId} onChange={(e) => setForm({ ...form, centerId: e.target.value })}>
                    <option value="">{t("ops.anyCenter")}</option>
                    {centers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  {t("ops.price")}
                  <input id="ops-price" className={field} inputMode="decimal" value={form.lastPrice} onChange={(e) => setForm({ ...form, lastPrice: e.target.value })} />
                </label>
                <label className="flex flex-col gap-1">
                  {t("ops.currency")}
                  <select id="ops-currency" className={field} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>
                    {CURRENCIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
                <fieldset className="flex flex-col gap-1">
                  <legend>{t("ops.forSuppliers")}</legend>
                  {view.suppliers.map((s) => (
                    <label key={s.supplierKey} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={form.supplierKeys.some((k) => sameKey(k, s.supplierKey))}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            supplierKeys: e.target.checked ? [...form.supplierKeys, s.supplierKey] : form.supplierKeys.filter((k) => !sameKey(k, s.supplierKey)),
                          })
                        }
                      />
                      {s.name || s.supplierKey}
                    </label>
                  ))}
                  <span className="text-xs text-muted">{t("ops.noneMeansAll")}</span>
                </fieldset>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />
                  {t("ops.active")}
                </label>
              </div>
              <div className="flex flex-wrap gap-2">
                <BarButton size="sm" disabled={busy || !form.code.trim()} onClick={() => void save()}>
                  {t("ops.save")}
                </BarButton>
                {form.id || form.code ? (
                  <BarButton size="sm" tone="ghost" onClick={() => setForm(EMPTY)}>
                    {t("ops.cancel")}
                  </BarButton>
                ) : null}
              </div>

              <b className="text-title">{t("ops.import")}</b>
              <div>
                <BarButton size="sm" tone="ghost" disabled={busy} onClick={() => void loadPreview()}>
                  {t("ops.importLoad")}
                </BarButton>
              </div>
              {preview ? (
                <div className="flex flex-col gap-2">
                  <p className="text-xs text-muted">{t("ops.importHint", { at: preview.at ? fmtDateTime(preview.at) : "—" })}</p>
                  {!preview.candidates.length ? <p className="text-risk-ink">{t("ops.importNone")}</p> : null}
                  {preview.candidates.length ? (
                    <ul className="max-h-72 divide-y divide-line overflow-y-auto rounded-lg border border-line">
                      {preview.candidates.map((c) => (
                        <li key={c.code} className="flex items-center gap-2 px-2 py-1.5">
                          <input
                            type="checkbox"
                            aria-label={c.code}
                            checked={picked.has(c.code)}
                            onChange={(e) =>
                              setPicked((p) => {
                                const n = new Set(p);
                                if (e.target.checked) n.add(c.code);
                                else n.delete(c.code);
                                return n;
                              })
                            }
                          />
                          <span className="min-w-0 flex-1">
                            <b>{c.code}</b> {c.name} · {money(c.lastPrice)} {c.currency}
                            <span className="block text-xs text-muted">
                              {c.supplierKeys.map(supName).join(", ")} · {t("ops.times", { n: c.times })} · {t("ops.lastOrder", { order: c.lastOrder })}
                              {c.known ? ` · ${t("ops.known")}` : ""}
                            </span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {preview.candidates.length ? (
                    <div>
                      <BarButton size="sm" disabled={busy || !picked.size} onClick={() => void doImport()}>
                        {t("ops.importSelected", { n: picked.size })}
                      </BarButton>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** הפעולות של ספק ההזמנה, לבחירה בשדה המק"ט (datalist). ספק שלא ברשימת הקטלוג — אין הצעות */
export function useSupplierOps(supplierKey: string): PurchaseOperation[] {
  const [view, setView] = useState<View | null>(null);
  useEffect(() => {
    let live = true;
    void purchaseOps().then((res) => {
      if (live && res.ok) setView(res.data);
    });
    return () => {
      live = false;
    };
  }, []);
  if (!view || !supplierKey || !view.suppliers.some((s) => sameKey(s.supplierKey, supplierKey))) return [];
  return view.ops.filter((o) => o.active && (o.supplierKeys.length === 0 || o.supplierKeys.some((k) => sameKey(k, supplierKey))));
}

export function OpsDatalist({ id, ops }: { id: string; ops: PurchaseOperation[] }) {
  if (!ops.length) return null;
  return (
    <datalist id={id}>
      {ops.map((o) => (
        <option key={o.id} value={o.code}>
          {o.name}
        </option>
      ))}
    </datalist>
  );
}
