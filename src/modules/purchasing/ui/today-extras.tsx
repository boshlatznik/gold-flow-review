import { Link, useNavigate } from "@tanstack/react-router";
import { decimalOr } from "@/lib/decimal-text";
import { FileUp } from "lucide-react";
import { useState } from "react";
import { BarButton } from "@/components/mes-ui";
import { fmtDate, fmtDateTime } from "@/lib/mes/rules/dates";
import { closureDecide, invoiceUpload, subForgetItem, subPriceDelete, subPriceSave, subPrices, type PurchaseToday } from "@/modules/purchasing/api";
import { CURRENCIES } from "@/modules/purchasing/rules/order";
import type { SubBasis, SubPrice } from "@/modules/purchasing/server/subcontract.server";

/**
 * "רכש היום", חלקים 6–7: חשבוניות ספק (העלאה וקריאה), בקשות לסגור יתרה, ומחירון קבלני משנה. בעלים ואדמיניסטרציה
 * (מנהל הייצור רואה את בקשות הסגירה בלי לאשר).
 */
const money = (n: number) => n.toLocaleString("he-IL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const INV_STATUS = { draft: "טיוטה", approved: "מאושרת", cancelled: "מבוטלת" } as const;
const INV_HASH: Record<string, string> = { "": "", file: "ירד קובץ", verified: "בחשבשבת", mismatch: "פער בחשבשבת" };
const CLOSE_STATUS = { pending: "ממתינה לאישור", approved: "אושרה — לסגור בחשבשבת", rejected: "נדחתה", done: "נסגרה בחשבשבת" } as const;
const BASIS: Record<SubBasis, string> = { unit: "ליחידה", thousand: "לאלף יחידות", sheet: "לגיליון" };

function Box({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-card">
      <h2 className="border-b border-line px-3 py-2 text-sm font-bold text-title">
        {title}
        {count !== undefined ? <span className="text-muted"> · {count.toLocaleString("he-IL")}</span> : null}
      </h2>
      {children}
    </section>
  );
}

/** קובץ → data URL. תמונה מוקטנת ל־2000px (חשבונית צריכה להיות קריאה), PDF כמו שהוא */
async function fileData(file: File): Promise<string> {
  if (file.type === "application/pdf") {
    if (file.size > 4_400_000) throw new Error("הקובץ גדול מדי (עד כ־4.5MB)");
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(new Error("הקובץ לא נקרא"));
      r.readAsDataURL(file);
    });
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("התמונה לא נטענה"));
      el.src = url;
    });
    const scale = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight, 1));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.85);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function InvoicesSection({ view, onError }: { view: PurchaseToday; onError: (msg: string) => void }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  async function upload(file: File) {
    setBusy(true);
    try {
      const data = await fileData(file);
      const res = await invoiceUpload({ data: { data, name: file.name } });
      if (!res.ok) return onError(res.error);
      void navigate({ to: "/purchasing/invoice/$id", params: { id: res.data.id } });
    } catch (e) {
      onError(e instanceof Error ? e.message : "הקובץ לא נקרא");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Box title="חשבוניות ספק" count={view.invoices.length}>
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <label className={`flex cursor-pointer items-center gap-1 rounded-lg bg-action px-3 py-2 text-sm font-semibold text-white ${busy ? "opacity-60" : ""}`}>
          <FileUp className="size-4" aria-hidden /> {busy ? "קורא את החשבונית…" : "העלאת חשבונית (צילום / סריקה / PDF)"}
          <input
            id="invoice-upload"
            type="file"
            accept="image/*,application/pdf"
            className="sr-only"
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void upload(f);
            }}
          />
        </label>
        <span className="text-xs text-muted">החשבונית נקראת אוטומטית ומותאמת לתעודות או להזמנה. בודקים ומאשרים במסך החשבונית.</span>
      </div>
      {view.invoices.length ? (
        <ul className="divide-y divide-line border-t border-line">
          {view.invoices.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
              <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${i.status === "approved" ? "bg-run text-run-ink" : i.status === "cancelled" ? "bg-paper text-muted" : "bg-wait text-ink"}`}>
                {INV_STATUS[i.status]}
              </span>
              <Link to="/purchasing/invoice/$id" params={{ id: i.id }} className="font-semibold text-action-ink underline">
                {i.numberText}
              </Link>
              <span className="text-muted">
                {i.supplierName || i.supplierKey || "ספק לא זוהה"} · חשבונית {i.invoiceNumber || "—"}
                {i.invoiceDate ? ` · ${fmtDate(i.invoiceDate)}` : ""}
                {i.total ? ` · ${money(i.total)} ${i.currency}` : ""}
                {INV_HASH[i.hashState] ? ` · ${INV_HASH[i.hashState]}` : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </Box>
  );
}

export function ClosuresSection({ view, onDone, onError }: { view: PurchaseToday; onDone: (msg: string) => void; onError: (msg: string) => void }) {
  const [busy, setBusy] = useState(false);
  if (!view.closures.length) return null;
  async function decide(id: string, approve: boolean) {
    setBusy(true);
    const res = await closureDecide({ data: { id, approve } });
    setBusy(false);
    if (!res.ok) return onError(res.error);
    onDone(approve ? "אושר — נפתחה משימה לסגור את היתרה בחשבשבת" : "הבקשה נדחתה");
  }
  return (
    <Box title="סגירת יתרה" count={view.closures.filter((c) => c.status === "pending").length}>
      <ul className="divide-y divide-line">
        {view.closures.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
            <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${c.status === "pending" ? "bg-wait text-ink" : c.status === "rejected" ? "bg-paper text-muted" : "bg-run text-run-ink"}`}>
              {CLOSE_STATUS[c.status]}
            </span>
            <span className="min-w-0 flex-1">
              הזמנה {c.poNumber ?? "—"} · {c.supplierName || c.supplierKey} · {c.itemKey} {c.itemName} · יתרה {c.openQty.toLocaleString("he-IL")}
              <span className="block text-xs text-muted">
                {c.by} · {fmtDateTime(c.at)}
                {c.reason ? ` · ${c.reason}` : ""}
                {c.decidedBy ? ` · ${c.decidedBy}` : ""}
              </span>
            </span>
            {c.status === "pending" && view.canLink ? (
              <span className="flex gap-2">
                <BarButton disabled={busy} onClick={() => void decide(c.id, true)}>
                  לסגור את היתרה
                </BarButton>
                <BarButton tone="ghost" disabled={busy} onClick={() => void decide(c.id, false)}>
                  לא
                </BarButton>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </Box>
  );
}

type SubItem = {
  partnerId: string;
  partnerName: string;
  centerId: string;
  centerName: string;
  itemKey: string;
  itemName: string;
  supplierKey: string;
  unit: string;
  price: number;
  currency: string;
  orderNumber: string;
  by: string;
  at: string;
};
type SubSetup = { rows: SubPrice[]; partners: { id: string; name: string }[]; centers: { id: string; name: string; partners: string[] }[]; items: SubItem[] };
type Form = { partnerId: string; centerId: string; supplierKey: string; supplierName: string; itemKey: string; itemName: string; basis: SubBasis; price: string; currency: string; active: boolean };
const EMPTY: Form = { partnerId: "", centerId: "", supplierKey: "", supplierName: "", itemKey: "", itemName: "", basis: "unit", price: "", currency: 'ש"ח', active: true };

export function SubcontractPrices({ onError, onDone }: { onError: (msg: string) => void; onDone: (msg: string) => void }) {
  const [open, setOpen] = useState(false);
  const [setup, setSetup] = useState<SubSetup | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [busy, setBusy] = useState(false);

  async function show() {
    setOpen((o) => !o);
    if (setup) return;
    const res = await subPrices();
    if (res.ok) setSetup(res.data);
    else onError(res.error);
  }
  async function save() {
    setBusy(true);
    const res = await subPriceSave({ data: { ...form, price: decimalOr(form.price, 0) } });
    setBusy(false);
    if (!res.ok) return onError(res.error);
    setSetup(res.data);
    setForm(EMPTY);
    onDone("המחירון נשמר");
  }
  async function forget(x: SubItem) {
    setBusy(true);
    const res = await subForgetItem({ data: { partnerId: x.partnerId, centerId: x.centerId, itemKey: x.itemKey } });
    setBusy(false);
    if (!res.ok) return onError(res.error);
    setSetup(res.data);
  }
  async function remove(id: string) {
    setBusy(true);
    const res = await subPriceDelete({ data: { id } });
    setBusy(false);
    if (!res.ok) return onError(res.error);
    setSetup(res.data);
  }
  const field = "h-10 rounded-lg border border-line bg-card px-2 text-sm";
  const centers = setup ? (form.partnerId ? setup.centers.filter((c) => c.partners.includes(form.partnerId)) : setup.centers) : [];

  return (
    <section className="rounded-xl border border-line bg-card">
      <button type="button" className="flex w-full items-center justify-between px-3 py-2 text-start text-sm font-bold text-title" onClick={() => void show()}>
        מחירון קבלני משנה (בעלים ואדמיניסטרציה)
        <span className="text-xs font-normal text-muted">{open ? "סגירה" : "פתיחה"}</span>
      </button>
      {open ? (
        <div className="flex flex-col gap-3 border-t border-line p-3 text-sm">
          <p className="text-xs text-muted">
            כשעבודה עוברת לשלב של ספק חיצוני (כל המכונות בשלב שייכות לאותו ספק — ניהול ← שלבים), נפתחת לבד טיוטת הזמנה לספק עם שורה לפקע. המחיר לפי הסדר: מה שאושר
            בפעם הקודמת לאותו מוצר · הרכש האחרון של המוצר מהספק בחשבשבת · המחירון לפי שלב שכאן · אחרת 0 לבדיקה (ובטיוטה: "מחיר מרכש אחרון בחשבשבת"). כל אישור של טיוטה
            כזו ממלא את המחיר למוצר לפעם הבאה. הטיוטה לא יוצאת לשום מקום עד האישור.
          </p>
          {setup?.items.length ? (
            <div className="flex flex-col gap-1">
              <b className="text-title">מחירים לפי מוצר (נלמדו באישור) · {setup.items.length.toLocaleString("he-IL")}</b>
              <ul className="max-h-72 divide-y divide-line overflow-y-auto rounded-lg border border-line">
                {setup.items.map((x) => (
                  <li key={`${x.partnerId}|${x.centerId}|${x.itemKey}`} className="flex flex-wrap items-center gap-2 px-2 py-1.5">
                    <span className="min-w-0 flex-1">
                      <b>{x.itemKey}</b> {x.itemName} · {money(x.price)} {x.currency}
                      {x.unit ? ` ל${x.unit}` : ""}
                      <span className="block text-xs text-muted">
                        {x.partnerName || x.partnerId} · {x.centerName} · ספק בחשבשבת {x.supplierKey}
                        {x.orderNumber ? ` · הזמנה ${x.orderNumber}` : ""} · {x.by} {fmtDate(x.at.slice(0, 10))}
                      </span>
                    </span>
                    <button type="button" className="text-xs font-semibold text-late-ink underline" disabled={busy} onClick={() => void forget(x)}>
                      מחיקה
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <b className="text-title">מחירון לפי שלב (שירות כללי, ומפתח הספק כשאין רכש קודם)</b>
          {!setup ? <p className="text-muted">טוען…</p> : null}
          {setup && !setup.centers.length ? <p className="text-risk-ink">אין עדיין שלב עם מכונה של ספק חיצוני (ניהול ← שלבים ← "ספק חיצוני").</p> : null}
          {setup?.rows.length ? (
            <ul className="divide-y divide-line rounded-lg border border-line">
              {setup.rows.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-2 px-2 py-1.5">
                  <span className="min-w-0 flex-1">
                    <b>{r.partnerName || r.partnerId}</b> · {r.centerName} · {r.itemKey} {r.itemName} · {money(r.price)} {r.currency} {BASIS[r.basis]}
                    <span className="block text-xs text-muted">
                      ספק בחשבשבת {r.supplierKey}
                      {r.supplierName ? ` (${r.supplierName})` : ""}
                      {r.active ? "" : " · כבוי"} · {r.updatedBy}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="text-xs font-semibold text-action-ink underline"
                    onClick={() =>
                      setForm({
                        partnerId: r.partnerId,
                        centerId: r.centerId,
                        supplierKey: r.supplierKey,
                        supplierName: r.supplierName,
                        itemKey: r.itemKey,
                        itemName: r.itemName,
                        basis: r.basis,
                        price: String(r.price),
                        currency: r.currency,
                        active: r.active,
                      })
                    }
                  >
                    עריכה
                  </button>
                  <button type="button" className="text-xs font-semibold text-late-ink underline" disabled={busy} onClick={() => void remove(r.id)}>
                    מחיקה
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {setup ? (
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              <label className="flex flex-col gap-1">
                ספק חיצוני
                <select id="sub-partner" className={field} value={form.partnerId} onChange={(e) => setForm({ ...form, partnerId: e.target.value, centerId: "" })}>
                  <option value="">— בחירה —</option>
                  {setup.partners.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                שלב
                <select id="sub-center" className={field} value={form.centerId} onChange={(e) => setForm({ ...form, centerId: e.target.value })}>
                  <option value="">— בחירה —</option>
                  {centers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                מפתח הספק בחשבשבת
                <input id="sub-key" className={field} dir="ltr" value={form.supplierKey} onChange={(e) => setForm({ ...form, supplierKey: e.target.value })} />
              </label>
              <label className="flex flex-col gap-1">
                שם הספק (להזמנה)
                <input id="sub-name" className={field} value={form.supplierName} onChange={(e) => setForm({ ...form, supplierName: e.target.value })} />
              </label>
              <label className="flex flex-col gap-1">
                מק"ט השירות בחשבשבת
                <input id="sub-item" className={field} dir="ltr" value={form.itemKey} onChange={(e) => setForm({ ...form, itemKey: e.target.value })} />
              </label>
              <label className="flex flex-col gap-1">
                שם השירות
                <input id="sub-item-name" className={field} value={form.itemName} onChange={(e) => setForm({ ...form, itemName: e.target.value })} />
              </label>
              <label className="flex flex-col gap-1">
                מחיר
                <span className="flex gap-2">
                  <input id="sub-price" className={`${field} min-w-0 flex-1`} inputMode="decimal" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
                  <select id="sub-currency" className={field} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>
                    {CURRENCIES.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </span>
              </label>
              <label className="flex flex-col gap-1">
                לפי
                <select id="sub-basis" className={field} value={form.basis} onChange={(e) => setForm({ ...form, basis: e.target.value as SubBasis })}>
                  {(Object.keys(BASIS) as SubBasis[]).map((b) => (
                    <option key={b} value={b}>
                      {BASIS[b]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-2 self-end pb-2">
                <input type="checkbox" className="size-5" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> פעיל
              </label>
              <div className="flex gap-2 sm:col-span-2 lg:col-span-3">
                <BarButton disabled={busy} onClick={() => void save()}>
                  שמירה במחירון
                </BarButton>
                {form !== EMPTY ? (
                  <BarButton tone="ghost" disabled={busy} onClick={() => setForm(EMPTY)}>
                    ניקוי
                  </BarButton>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
