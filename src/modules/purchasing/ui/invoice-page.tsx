import { Plus, Trash2 } from "lucide-react";
import { decimalOr } from "@/lib/decimal-text";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BarButton, Note, Shell } from "@/components/mes-ui";
import { fmtDate, fmtDateTime } from "@/lib/mes/rules/dates";
import { invoiceApprove, invoiceCancel, invoiceFile, invoiceGet, invoiceRematch, invoiceSave, type InvoicePage as Page } from "@/modules/purchasing/api";
import { CURRENCIES } from "@/modules/purchasing/rules/order";
import { DateInput } from "@/components/date-input";

/**
 * חשבונית ספק (מודול הרכש, חלק 6 — בעלים 16.11: "חשבונית ספק ... בצילום או סריקה וניתוח אוטומטי וקליטה"). בעלים ואדמיניסטרציה.
 * מה שנקרא מהקובץ ניתן לתיקון; כל שורה מקושרת לשורת ת.מ. בחשבשבת (חשבונית על תעודות) או לשורת הזמנה (חשבונית לבד).
 * הקישור עצמו נבנה בשרת מהקריאה האחרונה. אישור → קובץ חשבונית רכש (קוד 7) לחשבשבת — עוד לא נוסה שם.
 */
type Line = { itemKey: string; itemName: string; readText: string; qty: string; price: string; unit: string; base: string };
type Head = { kind: "notes" | "order"; supplierKey: string; invoiceNumber: string; invoiceDate: string; allocation: string; currency: string; subtotal: string; vat: string; total: string; note: string };

const STATUS_HE = { draft: "טיוטה", approved: "מאושרת", cancelled: "מבוטלת" } as const;
const HASH_HE: Record<string, string> = { "": "עוד לא בחשבשבת", file: "ירד קובץ — מחכים לקליטה", verified: "✓ נמצאה בחשבשבת וזהה", mismatch: "נמצאה בחשבשבת עם פער" };
const money = (n: number) => n.toLocaleString("he-IL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const isPdf = (url: string, name: string) => url.startsWith("data:application/pdf") || /\.pdf($|\?)/i.test(url) || /\.pdf$/i.test(name);

function headOf(p: Page): Head {
  return {
    kind: p.kind,
    supplierKey: p.supplierKey,
    invoiceNumber: p.invoiceNumber,
    invoiceDate: p.invoiceDate,
    allocation: p.allocation,
    currency: p.currency,
    subtotal: String(p.subtotal || ""),
    vat: String(p.vat || ""),
    total: String(p.total || ""),
    note: p.note,
  };
}
function linesOf(p: Page): Line[] {
  return p.lines.map((l) => ({
    itemKey: l.itemKey,
    itemName: l.itemName,
    readText: l.readText,
    qty: String(l.qty),
    price: String(l.price),
    unit: l.unit,
    base: l.baseKind && l.baseLineId ? `${l.baseKind}:${l.baseLineId}` : "",
  }));
}

export function InvoicePage({ id }: { id: string }) {
  const [p, setP] = useState<Page | null>(null);
  const [head, setHead] = useState<Head | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");

  const take = useCallback((x: Page) => {
    setP(x);
    setHead(headOf(x));
    setLines(linesOf(x));
    setDirty(false);
  }, []);

  useEffect(() => {
    void invoiceGet({ data: id }).then((res) => (res.ok ? take(res.data) : setError(res.error)));
  }, [id, take]);

  const draft = p?.status === "draft";
  const cands = useMemo(() => (p?.candidates ?? []).filter((c) => (head?.kind === "order" ? c.kind === "order" : c.kind === "receipt")), [p, head?.kind]);

  async function run<T extends Page>(fn: () => Promise<{ ok: true; data: T } | { ok: false; error: string }>, ok?: (d: T) => string) {
    setBusy(true);
    const res = await fn();
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      setInfo("");
      return null;
    }
    setError("");
    take(res.data);
    setInfo(ok ? ok(res.data) : "");
    return res.data;
  }

  const payload = () => ({
    id,
    head: head!,
    lines: lines.map((l) => ({ ...l, qty: decimalOr(l.qty, 0), price: decimalOr(l.price, 0) })),
  });
  const save = () => run(() => invoiceSave({ data: payload() }), () => "נשמר");

  async function approve() {
    if (dirty && !(await save())) return;
    await run(() => invoiceApprove({ data: { id } }), () => "החשבונית אושרה");
  }

  async function download() {
    setBusy(true);
    const res = await invoiceFile({ data: { id } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    for (const [name, b64] of [["IMOVEIN.DOC", res.data.doc], ["IMOVEIN.PRM", res.data.prm]] as const) {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    }
    setError("");
    setInfo(`ירדו IMOVEIN.DOC ו־IMOVEIN.PRM לחשבונית ${res.data.number}`);
    const again = await invoiceGet({ data: id });
    if (again.ok) take(again.data);
  }

  const setH = (patch: Partial<Head>) => {
    setHead((h) => (h ? { ...h, ...patch } : h));
    setDirty(true);
  };
  const setL = (i: number, patch: Partial<Line>) => {
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
    setDirty(true);
  };
  const field = "h-10 rounded-lg border border-line bg-card px-2 text-sm disabled:bg-paper";

  return (
    <Shell title={p ? `חשבונית ספק ${p.numberText}` : "חשבונית ספק"} backTo="/purchasing">
      <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-3 p-3">
        <Note text={error || info} />
        {!p && !error ? <p className="text-sm text-muted">טוען…</p> : null}
        {p && head ? (
          <>
            <section className="flex flex-wrap items-center gap-2 text-sm">
              <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${p.status === "approved" ? "bg-run text-run-ink" : p.status === "cancelled" ? "bg-paper text-muted" : "bg-wait text-ink"}`}>
                {STATUS_HE[p.status]}
              </span>
              <span className="text-muted">
                הועלתה {fmtDateTime(p.at)} · {p.by}
                {p.approvedBy ? ` · אישר/ה ${p.approvedBy} ${p.approvedAt ? fmtDateTime(p.approvedAt) : ""}` : ""}
              </span>
              <span className={`font-semibold ${p.hashState === "verified" ? "text-run-ink" : p.hashState === "mismatch" ? "text-late-ink" : "text-muted"}`}>
                · {HASH_HE[p.hashState] ?? p.hashState}
                {p.hashDiff ? `: ${p.hashDiff}` : ""}
              </span>
            </section>
            {p.readHow ? <p className="text-xs text-muted">קריאה: {p.readHow}</p> : null}

            <div className="grid gap-3 lg:grid-cols-[1fr_1.3fr]">
              <section className="rounded-xl border border-line bg-card p-2">
                {p.file && isPdf(p.file, p.fileName) ? (
                  <iframe title="החשבונית" src={p.file} className="h-[70vh] w-full rounded-lg" />
                ) : p.file ? (
                  <img src={p.file} alt="החשבונית" className="w-full rounded-lg" />
                ) : (
                  <p className="p-3 text-sm text-muted">אין קובץ.</p>
                )}
              </section>

              <section className="flex flex-col gap-2 rounded-xl border border-line bg-card p-3 text-sm">
                <label className="flex flex-col gap-1">
                  ספק (מפתח בחשבשבת)
                  <span className="flex gap-2">
                    <select
                      id="inv-supplier"
                      className={`${field} min-w-0 flex-1`}
                      disabled={!draft}
                      value={p.suppliers.some((s) => s.key === head.supplierKey) ? head.supplierKey : ""}
                      onChange={(e) => setH({ supplierKey: e.target.value })}
                    >
                      <option value="">— בחירה —</option>
                      {p.suppliers.map((s) => (
                        <option key={s.key} value={s.key}>
                          {s.name || s.key} ({s.key})
                        </option>
                      ))}
                    </select>
                    <input id="inv-supplier-key" className={`${field} w-28`} dir="ltr" disabled={!draft} value={head.supplierKey} onChange={(e) => setH({ supplierKey: e.target.value })} />
                  </span>
                  {p.supplierName ? <span className="text-xs text-muted">{p.supplierName}</span> : null}
                </label>
                <fieldset className="flex flex-wrap gap-3" disabled={!draft}>
                  <label className="flex items-center gap-1">
                    <input type="radio" name="inv-kind" checked={head.kind === "notes"} onChange={() => setH({ kind: "notes" })} /> על תעודות משלוח (ת.מ.)
                  </label>
                  <label className="flex items-center gap-1">
                    <input type="radio" name="inv-kind" checked={head.kind === "order"} onChange={() => setH({ kind: "order" })} /> חשבונית לבד, על ההזמנה
                  </label>
                </fieldset>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  <label className="flex flex-col gap-1">
                    מספר חשבונית
                    <input id="inv-number" className={field} dir="ltr" disabled={!draft} value={head.invoiceNumber} onChange={(e) => setH({ invoiceNumber: e.target.value })} />
                  </label>
                  <label className="flex flex-col gap-1">
                    תאריך
                    <DateInput id="inv-date" className={field} disabled={!draft} value={head.invoiceDate} onChange={(e) => setH({ invoiceDate: e.target.value })} />
                  </label>
                  <label className="flex flex-col gap-1">
                    מספר הקצאה
                    <input id="inv-alloc" className={field} dir="ltr" disabled={!draft} value={head.allocation} onChange={(e) => setH({ allocation: e.target.value })} />
                  </label>
                  <label className="flex flex-col gap-1">
                    מטבע
                    <select id="inv-currency" className={field} disabled={!draft} value={head.currency} onChange={(e) => setH({ currency: e.target.value })}>
                      {CURRENCIES.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    לפני מע"מ
                    <input id="inv-subtotal" className={field} inputMode="decimal" disabled={!draft} value={head.subtotal} onChange={(e) => setH({ subtotal: e.target.value })} />
                  </label>
                  <label className="flex flex-col gap-1">
                    מע"מ
                    <input id="inv-vat" className={field} inputMode="decimal" disabled={!draft} value={head.vat} onChange={(e) => setH({ vat: e.target.value })} />
                  </label>
                  <label className="flex flex-col gap-1">
                    סה"כ
                    <input id="inv-total" className={field} inputMode="decimal" disabled={!draft} value={head.total} onChange={(e) => setH({ total: e.target.value })} />
                  </label>
                </div>
                {p.noteRefs || p.orderRefs ? (
                  <p className="text-xs text-muted">
                    {p.noteRefs ? `תעודות בחשבונית: ${p.noteRefs}` : ""}
                    {p.noteRefs && p.orderRefs ? " · " : ""}
                    {p.orderRefs ? `הזמנות: ${p.orderRefs}` : ""}
                  </p>
                ) : null}
                <label className="flex flex-col gap-1">
                  הערה פנימית
                  <input id="inv-note" className={field} disabled={!draft} value={head.note} onChange={(e) => setH({ note: e.target.value })} />
                </label>
              </section>
            </div>

            <section className="overflow-x-auto rounded-xl border border-line bg-card">
              <table className="w-full min-w-[56rem] text-sm">
                <thead className="bg-paper text-xs text-muted">
                  <tr>
                    <th className="p-2 text-start">כמו שנקרא</th>
                    <th className="p-2 text-start">מק"ט</th>
                    <th className="p-2 text-start">שם</th>
                    <th className="p-2 text-start">כמות</th>
                    <th className="p-2 text-start">מחיר</th>
                    <th className="p-2 text-start">יח'</th>
                    <th className="p-2 text-start">{head.kind === "order" ? "שורה בהזמנה" : "שורה בתעודה"}</th>
                    <th className="p-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {lines.map((l, i) => {
                    const saved = p.lines[i];
                    return (
                      <tr key={i} className="align-top">
                        <td className="max-w-[12rem] p-2 text-xs text-muted">{l.readText}</td>
                        <td className="p-2">
                          <input className={`${field} w-28`} dir="ltr" disabled={!draft} value={l.itemKey} onChange={(e) => setL(i, { itemKey: e.target.value })} />
                        </td>
                        <td className="p-2">
                          <input className={`${field} w-44`} disabled={!draft} value={l.itemName} onChange={(e) => setL(i, { itemName: e.target.value })} />
                        </td>
                        <td className="p-2">
                          <input className={`${field} w-20`} inputMode="decimal" disabled={!draft} value={l.qty} onChange={(e) => setL(i, { qty: e.target.value })} />
                        </td>
                        <td className="p-2">
                          <input className={`${field} w-24`} inputMode="decimal" disabled={!draft} value={l.price} onChange={(e) => setL(i, { price: e.target.value })} />
                        </td>
                        <td className="p-2">
                          <input className={`${field} w-14`} disabled={!draft} value={l.unit} onChange={(e) => setL(i, { unit: e.target.value })} />
                        </td>
                        <td className="p-2">
                          {draft ? (
                            <select
                              className={`${field} w-64`}
                              value={l.base}
                              onChange={(e) => {
                                const c = cands.find((x) => x.ref === e.target.value);
                                setL(i, { base: e.target.value, ...(c && !l.itemKey ? { itemKey: c.itemKey, itemName: c.itemName } : {}) });
                              }}
                            >
                              <option value="">— לא מקושרת —</option>
                              {cands.map((c) => (
                                <option key={c.ref} value={c.ref}>
                                  {c.docText} · {c.itemKey} · {c.qty.toLocaleString("he-IL")}
                                </option>
                              ))}
                              {l.base && !cands.some((c) => c.ref === l.base) ? <option value={l.base}>{l.base}</option> : null}
                            </select>
                          ) : null}
                          {saved && saved.baseKind ? (
                            <span className="block text-xs text-muted">
                              {saved.baseKind === "receipt" ? "ת.מ." : "הזמנה"} {saved.baseDocNumber ?? ""} · {saved.baseKind === "receipt" ? "התקבל" : "נשאר"} {saved.baseQty?.toLocaleString("he-IL") ?? "—"}
                              {saved.basePrice !== null ? ` · מחיר בהזמנה ${money(saved.basePrice)} ${saved.baseCurrency}` : ""}
                            </span>
                          ) : null}
                        </td>
                        <td className="p-2">
                          {draft ? (
                            <button
                              type="button"
                              aria-label="מחיקת שורה"
                              className="rounded p-1 text-muted hover:text-late-ink"
                              onClick={() => {
                                setLines((ls) => ls.filter((_, j) => j !== i));
                                setDirty(true);
                              }}
                            >
                              <Trash2 className="size-4" aria-hidden />
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {draft ? (
                <button
                  type="button"
                  className="m-2 flex items-center gap-1 text-sm font-semibold text-action-ink"
                  onClick={() => {
                    setLines((ls) => [...ls, { itemKey: "", itemName: "", readText: "", qty: "", price: "", unit: "", base: "" }]);
                    setDirty(true);
                  }}
                >
                  <Plus className="size-4" aria-hidden /> שורה
                </button>
              ) : null}
            </section>

            {p.status !== "cancelled" && (p.check.stop.length || p.check.warn.length) ? (
              <section className="flex flex-col gap-1 rounded-xl border border-line bg-card p-3 text-sm">
                {dirty ? <p className="text-xs text-muted">הבדיקות לפי מה שנשמר — שומרים כדי לבדוק שוב.</p> : null}
                {p.check.stop.map((s) => (
                  <p key={s} className="font-semibold text-late-ink">
                    ⛔ {s}
                  </p>
                ))}
                {p.check.warn.map((s) => (
                  <p key={s} className="text-risk-ink">
                    ⚠ {s}
                  </p>
                ))}
              </section>
            ) : null}

            {draft ? (
              <div className="flex flex-wrap gap-2">
                <BarButton disabled={busy || !dirty} onClick={() => void save()}>
                  שמירה
                </BarButton>
                <BarButton disabled={busy || (!dirty && p.check.stop.length > 0)} onClick={() => void approve()}>
                  אישור החשבונית
                </BarButton>
                <BarButton tone="ghost" disabled={busy} onClick={() => void run(() => invoiceRematch({ data: { id, reread: false } }), (d) => d.how)}>
                  התאמה מחדש
                </BarButton>
                <BarButton tone="ghost" disabled={busy} onClick={() => void run(() => invoiceRematch({ data: { id, reread: true } }), (d) => d.how)}>
                  קריאה מחדש של הקובץ
                </BarButton>
                <BarButton tone="ghost" disabled={busy} onClick={() => void run(() => invoiceCancel({ data: { id } }), () => "החשבונית בוטלה")}>
                  ביטול
                </BarButton>
              </div>
            ) : null}

            {p.status === "approved" && p.hashState !== "verified" && p.hashState !== "mismatch" ? (
              <section className="flex flex-col gap-2 rounded-xl border border-line bg-card p-3 text-sm">
                <p className="font-semibold text-late-ink">
                  חשבונית רכש (קוד 7) עוד לא נוסתה בחשבשבת: הקובץ הראשון — רק "יבוא מסמכים למאגר זמני". חשבונית אמיתית רק במילה של הבעלים.
                </p>
                <p className="text-xs text-muted">
                  כללי ← ממשקים - יבוא נתוני מלאי ← "יבוא מסמכים למאגר זמני" ← יבוא מקובץ טקסט ← התיקייה עם שני הקבצים. המסמך נקלט במספר החשבונית של הספק ({p.invoiceNumber || "—"}), תאריך {p.invoiceDate ? fmtDate(p.invoiceDate) : "—"}
                  {p.allocation ? `, מספר הקצאה ${p.allocation}` : ""}. השורות מקושרות {p.kind === "notes" ? "לשורות ה־ת.מ." : "לשורות ההזמנה"} (שורות 61/55).
                </p>
                <div className="flex flex-wrap gap-2">
                  <BarButton disabled={busy} onClick={() => void download()}>
                    {p.fileAt ? "קובץ לחשבשבת שוב (חשבונית רכש)" : "קובץ לחשבשבת (חשבונית רכש)"}
                  </BarButton>
                  <BarButton tone="ghost" disabled={busy} onClick={() => void run(() => invoiceCancel({ data: { id } }), () => "החשבונית בוטלה")}>
                    ביטול
                  </BarButton>
                </div>
              </section>
            ) : null}
          </>
        ) : null}
      </div>
    </Shell>
  );
}
