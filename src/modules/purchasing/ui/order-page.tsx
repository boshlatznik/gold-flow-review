import { Link, useNavigate } from "@tanstack/react-router";
import { DecimalInput } from "@/components/decimal-input";
import { useT } from "@/lib/i18n";
import { Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { BarButton, Note, Shell } from "@/components/mes-ui";
import { fmtDate, fmtDateTime } from "@/lib/mes/rules/dates";
import {
  purchaseApprove,
  purchaseCancel,
  purchaseMarkSent,
  purchaseOrder,
  purchaseOrderFile,
  purchaseHashSend,
  purchaseOrderPdf,
  purchaseChooseItem,
  purchaseOrderSave,
  purchaseSearchItems,
  purchaseSend,
  purchaseSupplierDate,
  subRefreshPrices,
  type OrderPage,
} from "@/modules/purchasing/api";
import type { LineOption } from "@/modules/purchasing/server/orders.server";
import { SENT_VIA_HE, type SendAttempt, type SentVia } from "@/modules/purchasing/rules/send";
import { OpsDatalist, useSupplierOps } from "@/modules/purchasing/ui/operations-section";
import { CURRENCIES, poNumberText, priceRise, supplierDateLate, URGENCY_HE, type OrderHeaderInput, type OrderLineInput } from "@/modules/purchasing/rules/order";
import { DateInput } from "@/components/date-input";

/**
 * הזמנת רכש אחת (מודול הרכש, חלק 2): טיוטה → אישור (בעלים או אדמיניסטרציה). שינוי אחרי אישור מחזיר לטיוטה.
 * עדיין בלי שליחה לחשבשבת ולספק (חלקים 3–4) — המסך אומר את זה.
 */
type Line = OrderLineInput & { id?: string; options?: LineOption[]; typo?: { labelCode: string; itemKey: string } };

const emptyLine = (currency: string): Line => ({
  itemKey: "",
  itemName: "",
  details: "",
  qty: 1,
  unit: "",
  price: 0,
  currency,
  due: null,
  jobNo: "",
  requestId: null,
  lastPrice: null,
  lastCurrency: null,
  lastNumber: null,
  lastDate: null,
});

const num = (n: number) => n.toLocaleString("he-IL", { maximumFractionDigits: 3 });
const input = "h-10 w-full rounded-lg border border-line bg-card px-2 text-sm";

/** אפשרויות מהבקשה בלחיצה אחת; כשאין, תיבת חיפוש בפריטים שהוזמנו. הבחירה נשמרת לזיכרון ("להבא שמור") */
function LinePicker({ line, onChoose, busy }: { line: Line; onChoose: (itemKey: string, save: boolean) => void; busy: boolean }) {
  const { t } = useT();
  const [q, setQ] = useState("");
  const [found, setFound] = useState<LineOption[] | null>(null);
  const [save, setSave] = useState(true);
  const options = line.options ?? [];
  useEffect(() => {
    if (q.trim().length < 2) return setFound(null);
    const h = setTimeout(() => void purchaseSearchItems({ data: { q } }).then((r) => setFound(r.ok ? r.data : [])), 250);
    return () => clearTimeout(h);
  }, [q]);
  const shown = options.length ? options : (found ?? []);
  return (
    <div className="mt-1 flex flex-col gap-1 text-xs">
      {options.length ? <span className="font-bold text-muted">{t("po.opt.title")}</span> : (
        <input className={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("po.search.label")} aria-label={t("po.search.label")} />
      )}
      {shown.map((o) => (
        <button key={o.itemKey} type="button" disabled={busy} className="rounded-lg border border-line bg-paper p-1 text-start hover:bg-card" onClick={() => onChoose(o.itemKey, save)} aria-label={`${t("po.opt.pick")} ${o.itemKey}`}>
          <b dir="ltr">{o.itemKey}</b> {o.itemName}
          <br />
          {[o.accountName, `${o.price} ${o.currency}`, t("po.opt.last", { number: o.number })].filter(Boolean).join(" · ")}
        </button>
      ))}
      {!options.length && found && !found.length ? <span className="text-muted">{t("po.search.none")}</span> : null}
      <label className="flex items-center gap-1">
        <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
        {t("po.opt.save")}
      </label>
    </div>
  );
}

/** יומן השליחה לספק: כל ניסיון — מתי, איך, למי, מי, הצליח או נכשל (rules/send.ts sendLog) */
function SendLog({ sends, failed }: { sends: SendAttempt[]; failed: boolean }) {
  const { t } = useT();
  const via = (v: string) => (v === "mail" || v === "phone" || v === "whatsapp" || v === "other" ? t(`po.sends.via.${v}`) : v);
  return (
    <div className="flex flex-col gap-1 border-t border-line pt-2" data-testid="po-send-log">
      <h3 className="text-xs font-bold text-title">{t("po.sends.title")}</h3>
      {failed ? <p className="text-xs font-semibold text-late-ink">{t("po.sends.lastFailed")}</p> : null}
      {sends.length ? (
        <ul className="flex flex-col gap-0.5 text-xs">
          {sends.map((s, i) => (
            <li key={i} className={s.ok ? "text-muted" : "text-late-ink"}>
              {s.ok ? "✓" : "✗"} {s.ok ? t("po.sends.ok") : t("po.sends.failed")} · {fmtDateTime(s.at)} · {via(s.via)}
              {s.to.length ? <span dir="ltr"> · {s.to.join(", ")}</span> : null} · {s.by || "—"}
              {s.rejected.length ? ` · ${t("po.sends.rejected", { list: s.rejected.join(", ") })}` : ""}
              {s.why ? ` · ${s.why}` : ""}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted">{t("po.sends.none")}</p>
      )}
    </div>
  );
}

export function OrderEditPage({ id }: { id: string }) {
  const { t } = useT();
  const navigate = useNavigate();
  const [page, setPage] = useState<OrderPage | null>(null);
  const [head, setHead] = useState<OrderHeaderInput | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [emails, setEmails] = useState<string | null>(null);
  // קטלוג הפעולות לקבלני משנה (END166): בחירת פעולה בשדה המק"ט ממלאת שם ומחיר אחרון
  const supplierOps = useSupplierOps(head?.supplierKey ?? "");

  const take = useCallback((p: OrderPage) => {
    setPage(p);
    setEmails((e) => e ?? p.send.emails);
    setHead(p.head);
    setLines(p.lines);
    setDirty(false);
  }, []);

  useEffect(() => {
    void purchaseOrder({ data: id }).then((res) => (res.ok ? take(res.data) : setError(res.error)));
  }, [id, take]);

  // נמצאה בחשבשבת: נעולה כאן (שינוי וביטול — בחשבשבת עצמה)
  const inHash = page?.hashState === "verified" || page?.hashState === "mismatch";
  // בדרך לחשבשבת (בתור / בתיקיית הקליטה): גם נעולה — שינוי עכשיו היה יוצא שונה ממה שנקלט
  const onTheWay = page?.hashState === "queued" || page?.hashState === "sent";
  const editable = page?.status !== "cancelled" && !inHash && !onTheWay;

  /** בחירה בשורה (אפשרות או חיפוש): נשמר מיד בשרת, כולל "להבא שמור". לא נשלח כלום לספק */
  async function choose(l: Line, itemKey: string, save: boolean) {
    if (!l.id) return;
    if (dirty && !window.confirm(t("po.opt.save") + "?")) return;
    setBusy(true);
    const res = await purchaseChooseItem({ data: { id, lineId: l.id, itemKey, save } });
    setBusy(false);
    if (res.ok) take(res.data);
    else setError(res.error);
  }

  async function openPdf() {
    setBusy(true);
    const res = await purchaseOrderPdf({ data: { id } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    const bytes = Uint8Array.from(atob(res.data.pdf), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = res.data.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  async function sendMail() {
    if (!window.confirm(`לשלוח את ההזמנה ${page?.numberText} במייל אל: ${emails}?`)) return;
    setBusy(true);
    const res = await purchaseSend({ data: { id, emails: emails ?? "" } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setError("");
    setInfo(`נשלחה לספק: ${res.data.sentTo}`);
    take(res.data);
  }

  async function mark(via: "phone" | "whatsapp") {
    const note = window.prompt(`${SENT_VIA_HE[via]} — למי / הערה (לא חובה)`, "");
    if (note === null) return;
    setBusy(true);
    const res = await purchaseMarkSent({ data: { id, via, note } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setError("");
    setInfo(SENT_VIA_HE[via]);
    take(res.data);
  }

  async function hashSend() {
    if (!window.confirm(`לשדר את ההזמנה ${page?.numberText} לחשבשבת? זה מסמך אמיתי בחשבשבת (הזמנת רכש), כמו קליטה למאגר הקבוע.`)) return;
    setBusy(true);
    const res = await purchaseHashSend({ data: { id } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setError("");
    setInfo("ההזמנה בתור לשידור — הסוכן בשרת חשבשבת לוקח אותה בדקות הקרובות");
    take(res.data);
  }

  const [supplierDate, setSupplierDate] = useState("");
  useEffect(() => setSupplierDate(page?.supplierDate ?? ""), [page?.supplierDate]);
  async function saveSupplierDate() {
    setBusy(true);
    const res = await purchaseSupplierDate({ data: { id, date: supplierDate } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setError("");
    setInfo(supplierDate ? "התאריך שאישר הספק נשמר" : "התאריך שאישר הספק בוטל");
    take(res.data);
  }

  async function downloadFile() {
    setBusy(true);
    const res = await purchaseOrderFile({ data: { id } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setError("");
    // שני קבצים לאותה תיקייה: IMOVEIN.DOC ו־IMOVEIN.PRM (cp1255, כמו שחלון היבוא מצפה)
    for (const [name, b64] of [["IMOVEIN.DOC", res.data.doc], ["IMOVEIN.PRM", res.data.prm]] as const) {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    }
    setInfo(`ירדו IMOVEIN.DOC ו־IMOVEIN.PRM להזמנה ${res.data.number}`);
    const again = await purchaseOrder({ data: id });
    if (again.ok) take(again.data);
  }
  const setLine = (i: number, patch: Partial<Line>) => {
    setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)));
    setDirty(true);
  };

  async function save(): Promise<boolean> {
    if (!head) return false;
    if (page?.status === "approved" && !window.confirm("ההזמנה כבר אושרה. שמירה תחזיר אותה לטיוטה, והיא תצטרך אישור מחדש. להמשיך?")) return false;
    setBusy(true);
    const res = await purchaseOrderSave({ data: { id, head, lines } });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return false;
    }
    setError("");
    setInfo(res.data.reapprove ? "נשמר — ההזמנה חזרה לטיוטה וממתינה לאישור מחדש" : "נשמר");
    take(res.data);
    return true;
  }

  async function approve() {
    if (dirty && !(await save())) return;
    setBusy(true);
    const res = await purchaseApprove({ data: { id } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setError("");
    setInfo(`אושרה · ${res.data.numberText}`);
    take(res.data);
  }

  /** קבלן משנה (חלק 7): שורות בלי מחיר ← הרכש האחרון של המוצר בחשבשבת (רק מאותו ספק) */
  async function refreshPrices() {
    if (dirty && !(await save())) return;
    setBusy(true);
    const res = await subRefreshPrices({ data: { id } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setError("");
    setInfo(res.data.asked ? `עודכנו ${res.data.updated} מתוך ${res.data.asked} שורות בלי מחיר` : "אין שורות בלי מחיר");
    take(res.data);
  }

  async function cancel() {
    const draft = page?.status === "draft" && !page.number;
    const reason = window.prompt(draft ? "למחוק את הטיוטה? (סיבה, לא חובה)" : "לבטל את ההזמנה? (סיבה)", "");
    if (reason === null) return;
    setBusy(true);
    const res = await purchaseCancel({ data: { id, reason } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    void navigate({ to: "/purchasing" });
  }

  if (!page || !head)
    return (
      <Shell title="הזמנת רכש" backTo="/purchasing">
        <div className="p-3">
          <Note text={error} />
          {!error ? <p className="text-sm text-muted">טוען…</p> : null}
        </div>
      </Shell>
    );

  const title = page.number ? `הזמנת רכש ${page.numberText}` : "טיוטת הזמנת רכש";
  return (
    <Shell
      title={title}
      backTo="/purchasing"
      hint="טיוטה → אישור (בעלים או אדמיניסטרציה). שליחה לחשבשבת ולספק — בשלב הבא; כרגע לא יוצא כלום החוצה."
      actions={
        editable ? (
          <span className="flex flex-wrap gap-2">
            <BarButton tone="ghost" disabled={busy || !dirty} onClick={() => void save()}>
              שמירה
            </BarButton>
            {page.status === "draft" && page.auto === "subcontract" && page.lines.some((l) => !(Number(l.price) > 0)) ? (
              <BarButton tone="ghost" disabled={busy} onClick={() => void refreshPrices()}>
                מחיר מרכש אחרון בחשבשבת
              </BarButton>
            ) : null}
            {page.status === "draft" ? (
              <BarButton disabled={busy || page.check.stop.length > 0 && !dirty} onClick={() => void approve()}>
                אישור ההזמנה
              </BarButton>
            ) : null}
          </span>
        ) : null
      }
    >
      <div className="flex flex-1 flex-col gap-3 p-3">
        <Note text={error || info} />
        <p className="text-sm text-muted">
          <span className={`me-2 rounded-full px-2 py-0.5 text-xs font-bold ${page.status === "approved" ? "bg-run text-run-ink" : page.status === "cancelled" ? "bg-paper text-muted" : "bg-wait text-ink"}`}>
            {page.statusText}
          </span>
          {page.auto === "subcontract" ? <span className="me-2 rounded-full bg-paper px-2 py-0.5 text-xs font-bold text-title ring-1 ring-line">קבלן משנה · נפתחה לבד</span> : null}
          {page.auto === "paper" ? (
            <Link to="/purchasing/paper" className="me-2 rounded-full bg-paper px-2 py-0.5 text-xs font-bold text-title ring-1 ring-line">
              {t("pneed.orderBadge")}
            </Link>
          ) : null}
          נוצרה {fmtDateTime(page.createdAt)} · {page.createdBy || "—"}
          {page.approvedAt ? ` · אושרה ${fmtDateTime(page.approvedAt)} · ${page.approvedBy}` : ""}
          {page.docDate ? ` · תאריך ההזמנה ${fmtDate(page.docDate)}` : ""}
          {page.version > 1 ? ` · גרסה ${page.version}` : ""}
        </p>

        <section className="grid gap-2 rounded-xl border border-line bg-card p-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm">
            מפתח הספק בחשבשבת
            <input className={input} dir="ltr" value={head.supplierKey} disabled={!editable} onChange={(e) => (setHead({ ...head, supplierKey: e.target.value }), setDirty(true))} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            שם הספק
            <input className={input} value={head.supplierName} disabled={!editable} onChange={(e) => (setHead({ ...head, supplierName: e.target.value }), setDirty(true))} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            תאריך אספקה (לכל השורות)
            <DateInput className={input} value={head.due ?? ""} disabled={!editable} onChange={(e) => (setHead({ ...head, due: e.target.value || null }), setDirty(true))} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            דחיפות (מודפסת; הספק מתבקש לאשר תאריך אספקה לפיה)
            <select
              className={input}
              data-testid="po-urgency"
              value={head.urgency}
              disabled={!editable}
              onChange={(e) => (setHead({ ...head, urgency: e.target.value === "urgent" ? "urgent" : "regular" }), setDirty(true))}
            >
              <option value="regular">{URGENCY_HE.regular}</option>
              <option value="urgent">{URGENCY_HE.urgent}</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            הערה לספק (מודפסת)
            <input className={input} value={head.note} disabled={!editable} onChange={(e) => (setHead({ ...head, note: e.target.value }), setDirty(true))} />
          </label>
          <label className="flex flex-col gap-1 text-sm sm:col-span-2">
            הערה פנימית
            <input className={input} value={head.internalNote} disabled={!editable} onChange={(e) => (setHead({ ...head, internalNote: e.target.value }), setDirty(true))} />
          </label>
        </section>

        <section className="overflow-x-auto rounded-xl border border-line bg-card">
          <table className="w-full min-w-[900px] text-sm">
            <thead>
              <tr className="bg-paper text-xs text-muted">
                <th className="px-2 py-2 text-start">#</th>
                <th className="px-2 py-2 text-start">מק"ט</th>
                <th className="px-2 py-2 text-start">שם / פרטים</th>
                <th className="px-2 py-2 text-start">כמות</th>
                <th className="px-2 py-2 text-start">מחיר</th>
                <th className="px-2 py-2 text-start">מטבע</th>
                <th className="px-2 py-2 text-start">אספקה</th>
                <th className="px-2 py-2 text-start">פקע</th>
                <th className="px-2 py-2" />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const rise = priceRise(l);
                return (
                  <tr key={l.id ?? `new-${i}`} className="border-t border-line align-top">
                    <td className="px-2 py-2 text-muted">{i + 1}</td>
                    <td className="w-36 px-2 py-2">
                      <input
                        className={input}
                        dir="ltr"
                        list={supplierOps.length ? "po-ops" : undefined}
                        value={l.itemKey}
                        disabled={!editable}
                        onChange={(e) => {
                          const op = supplierOps.find((o) => o.code === e.target.value);
                          setLine(i, op ? { itemKey: op.code, itemName: op.name || l.itemName, ...(l.price > 0 ? {} : { price: op.lastPrice, currency: op.currency }) } : { itemKey: e.target.value });
                        }}
                        aria-label={`מק"ט שורה ${i + 1}`}
                      />
                      {l.requestId ? <span className="text-xs text-muted">מבקשה של תחנה</span> : null}
                      {l.typo ? <span className="block text-xs font-semibold text-hold-ink">{t("mat.typo", { label: l.typo.labelCode, item: l.typo.itemKey })}</span> : null}
                      {editable && page?.status === "draft" && l.requestId && l.id ? <LinePicker line={l} onChoose={(k, save) => void choose(l, k, save)} busy={busy} /> : null}
                    </td>
                    <td className="px-2 py-2">
                      <input className={input} value={l.itemName} disabled={!editable} onChange={(e) => setLine(i, { itemName: e.target.value })} aria-label={`שם שורה ${i + 1}`} />
                      <input className={`${input} mt-1`} placeholder="פרטים" value={l.details} disabled={!editable} onChange={(e) => setLine(i, { details: e.target.value })} aria-label={`פרטים שורה ${i + 1}`} />
                    </td>
                    <td className="w-24 px-2 py-2">
                      <DecimalInput className={input} value={l.qty} disabled={!editable} onValue={(n) => setLine(i, { qty: n })} aria-label={`כמות שורה ${i + 1}`} />
                    </td>
                    <td className="w-28 px-2 py-2">
                      <DecimalInput className={input} value={l.price} disabled={!editable} onValue={(n) => setLine(i, { price: n })} aria-label={`מחיר שורה ${i + 1}`} />
                      {l.lastPrice ? (
                        <span className={`text-xs ${rise !== null && rise > 0.05 ? "font-bold text-late-ink" : "text-muted"}`}>
                          אחרון {num(l.lastPrice)}
                          {l.lastNumber ? ` · ${poNumberText(l.lastNumber)}` : ""}
                          {rise !== null && rise > 0.05 ? ` · +${num(rise)}%` : ""}
                        </span>
                      ) : null}
                    </td>
                    <td className="w-24 px-2 py-2">
                      <select className={input} value={l.currency} disabled={!editable} onChange={(e) => setLine(i, { currency: e.target.value })} aria-label={`מטבע שורה ${i + 1}`}>
                        {CURRENCIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="w-36 px-2 py-2">
                      <DateInput className={input} value={l.due ?? ""} disabled={!editable} onChange={(e) => setLine(i, { due: e.target.value || null })} aria-label={`אספקה שורה ${i + 1}`} />
                    </td>
                    <td className="w-28 px-2 py-2">
                      <input className={input} dir="ltr" value={l.jobNo} disabled={!editable} onChange={(e) => setLine(i, { jobNo: e.target.value })} aria-label={`פקע שורה ${i + 1}`} />
                    </td>
                    <td className="px-2 py-2">
                      {editable ? (
                        <button
                          type="button"
                          className="rounded-lg p-2 text-muted hover:bg-paper"
                          aria-label={`הסרת שורה ${i + 1}`}
                          onClick={() => {
                            setLines((ls) => ls.filter((_, k) => k !== i));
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
          <OpsDatalist id="po-ops" ops={supplierOps} />
          {editable ? (
            <div className="border-t border-line p-2">
              <BarButton size="sm" tone="ghost" onClick={() => (setLines((ls) => [...ls, emptyLine(ls[ls.length - 1]?.currency ?? 'ש"ח')]), setDirty(true))}>
                <Plus className="size-4" aria-hidden /> שורה
              </BarButton>
            </div>
          ) : null}
        </section>

        <p className="text-sm text-title">
          סה"כ לפני מע"מ: {page.totals.length ? page.totals.map((t) => `${num(t.total)} ${t.currency}`).join(" + ") : "—"}
          {dirty ? <span className="ms-2 text-xs text-muted">(לפני שמירה)</span> : null}
        </p>

        {page.check.stop.length || page.check.warn.length ? (
          <section className="flex flex-col gap-1 rounded-xl border border-line bg-card p-3 text-sm">
            {page.check.stop.map((s) => (
              <p key={s} className="font-semibold text-late-ink">
                ⛔ {s}
              </p>
            ))}
            {page.check.warn.map((s) => (
              <p key={s} className="text-risk-ink">
                ⚠ {s}
              </p>
            ))}
            {dirty ? <p className="text-xs text-muted">הבדיקות מתעדכנות אחרי שמירה.</p> : null}
          </section>
        ) : null}

        {/* תאריך שאישר הספק: נקבע ומתבטל בלי אישור מחדש ובלי גרסה חדשה; לא משנה את ההזמנה ולא את הקובץ לחשבשבת; האיחור נמדד מולו */}
        {page.status === "approved" ? (
          <section className="flex flex-col gap-2 rounded-xl border border-line bg-card p-3 text-sm" data-testid="po-supplier-date">
            <h2 className="font-bold text-title">תאריך שאישר הספק</h2>
            <div className="flex flex-wrap items-center gap-2">
              <DateInput
                className={input}
                aria-label="תאריך שאישר הספק"
                value={supplierDate}
                min={page.docDate ?? undefined}
                onChange={(e) => setSupplierDate(e.target.value)}
              />
              <BarButton disabled={busy || supplierDate === page.supplierDate} onClick={() => void saveSupplierDate()}>
                {supplierDate ? "שמירת התאריך" : "ביטול התאריך"}
              </BarButton>
              {page.supplierDate ? (
                <span className={`font-semibold ${supplierDateLate(page.supplierDate, page.head.due) ? "text-late-ink" : "text-run-ink"}`} data-testid="po-supplier-date-status">
                  {supplierDateLate(page.supplierDate, page.head.due) ? "מאוחר מהתאריך המבוקש" : "בתאריך המבוקש או לפניו"}
                  {page.supplierDateBy ? ` · ${page.supplierDateBy}` : ""}
                  {page.supplierDateAt ? ` · ${fmtDateTime(page.supplierDateAt)}` : ""}
                </span>
              ) : null}
            </div>
            <p className="text-xs text-muted">תאריך האספקה שבהזמנה וקובץ חשבשבת לא משתנים. איחור הספק נמדד מול התאריך הזה, והמבוקש נשאר מוצג לידו.</p>
          </section>
        ) : null}

        {page.status === "approved" ? (
          <section className="flex flex-col gap-2 rounded-xl border border-line bg-card p-3 text-sm">
            <h2 className="font-bold text-title">חשבשבת</h2>
            {page.hashState === "verified" ? (
              <p className="font-semibold text-run-ink">✓ נמצאה בחשבשבת וזהה{page.hashCheckedAt ? ` · נבדק ${fmtDateTime(page.hashCheckedAt)}` : ""}. ההזמנה נעולה כאן; שינוי — בחשבשבת (פ. נוספות ← שינוי הזמנות).</p>
            ) : page.hashState === "mismatch" ? (
              <p className="font-semibold text-late-ink">נמצאה בחשבשבת עם פער: {page.hashDiff}. ההזמנה נעולה כאן; מתקנים בחשבשבת.</p>
            ) : page.hashState === "queued" ? (
              <p className="font-semibold text-title">
                ⏳ בתור לשידור לחשבשבת{page.hashQueuedAt ? ` מ־${fmtDateTime(page.hashQueuedAt)}` : ""}. הסוכן בשרת חשבשבת לוקח אותה אחרי תעודות המשלוח שמחכות. עד שהקליטה תסתיים
                ההזמנה נעולה כאן.
              </p>
            ) : page.hashState === "sent" ? (
              <p className="font-semibold text-title">
                ⏳ נכתבה לתיקיית הקליטה של חשבשבת{page.hashSentAt ? ` ב־${fmtDateTime(page.hashSentAt)}` : ""}. המחשב של איש ה־IT לשעבר קולט תוך כמה דקות כשהוא דולק, והסוכן בודק מה נוצר.
              </p>
            ) : (
              <>
                {page.hashState === "failed" ? (
                  <p className="font-semibold text-late-ink">
                    ✗ לא נקלטה בחשבשבת: {page.hashError || "בלי סיבה מהסוכן"}. מתקנים (בהזמנה כאן — שמירה מחזירה לאישור; או בחשבשבת) ומשדרים שוב.
                  </p>
                ) : null}
                <p className="text-muted">
                  {page.fileAt
                    ? `הקובץ ירד ${fmtDateTime(page.fileAt)} · ${page.fileBy}. ${page.fileCurrent ? "מחכים לקליטה — אחרי קליטה למאגר הקבוע, רענון ב\"רכש היום\" מוצא אותה ומשווה." : "ההזמנה שונתה אחרי שהקובץ ירד: להוריד שוב, ולא לקלוט את הישן."}`
                    : "עוד לא נשלחה לחשבשבת."}
                </p>
                <p className="text-xs text-muted">
                  קליטה בחשבשבת: כללי ← ממשקים - יבוא נתוני מלאי ← "יבוא מסמכים למאגר זמני" לניסיון, או "יבוא תנועות מלאי" למסמך אמיתי ← יבוא מקובץ טקסט ← התיקייה
                  עם שני הקבצים ← תצוגה מקדימה ← הפעלה. "הדפסה לאחר ההפקה" כבוי, "פסילת מסמכים שיגרמו לכפילות" דלוק. מסמך אמיתי ראשון — רק במילה של הבעלים.
                </p>
                <div className="flex flex-wrap gap-2">
                  {page.hashAuto ? (
                    <BarButton disabled={busy || dirty} onClick={() => void hashSend()}>
                      {page.hashState === "failed" ? "שידור לחשבשבת שוב" : "שידור לחשבשבת"}
                    </BarButton>
                  ) : null}
                  <BarButton tone={page.hashAuto ? "ghost" : undefined} disabled={busy || dirty} onClick={() => void downloadFile()}>
                    {page.fileAt ? "קובץ לחשבשבת שוב" : "קובץ לחשבשבת (IMOVEIN)"}
                  </BarButton>
                </div>
                {page.hashAuto ? (
                  <p className="text-xs text-muted">
                    שידור = הסוכן כותב את הקובץ לתיקיית הקליטה והמחשב של איש ה־IT לשעבר קולט לבד (מסמך אמיתי). הקובץ ביד — רק אם השידור לא מתאים; לא שניהם.
                  </p>
                ) : null}
              </>
            )}
          </section>
        ) : null}

        {page.status === "approved" ? (
          <section className="flex flex-col gap-2 rounded-xl border border-line bg-card p-3 text-sm">
            <h2 className="font-bold text-title">לספק</h2>
            {page.sentAt ? (
              <p className="font-semibold text-run-ink">
                ✓ {SENT_VIA_HE[page.sentVia as SentVia] ?? page.sentVia} · {fmtDateTime(page.sentAt)} · {page.sentBy}
                {page.sentTo ? ` · ${page.sentTo}` : ""}
                {page.sentNote ? ` · ${page.sentNote}` : ""}
              </p>
            ) : (
              <p className="text-muted">עוד לא נמסרה לספק.</p>
            )}
            <div className="flex flex-wrap gap-2">
              <BarButton tone="ghost" disabled={busy || dirty} onClick={() => void openPdf()}>
                PDF של ההזמנה
              </BarButton>
            </div>
            <label className="flex flex-col gap-1">
              כתובות מייל של הספק (אפשר כמה, מופרדות בפסיק)
              <input className={input} dir="ltr" value={emails ?? ""} onChange={(e) => setEmails(e.target.value)} />
            </label>
            {page.send.blockers.length ? (
              <ul className="list-inside list-disc text-xs text-muted">
                {page.send.blockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <BarButton disabled={busy || dirty || !(emails ?? "").trim() || page.send.blockers.some((b) => !b.startsWith("אין כתובת"))} onClick={() => void sendMail()}>
                {page.sentVia === "mail" ? "שליחה שוב במייל" : "שליחה לספק במייל"}
              </BarButton>
              <BarButton tone="ghost" disabled={busy} onClick={() => void mark("phone")}>
                נמסרה בטלפון
              </BarButton>
              <BarButton tone="ghost" disabled={busy} onClick={() => void mark("whatsapp")}>
                נמסרה ב־WhatsApp
              </BarButton>
            </div>
            <SendLog sends={page.sends} failed={page.sendFailed} />
          </section>
        ) : (
          <p className="text-xs text-muted">{page.status === "draft" ? "טיוטה: לא נשלחת לשום מקום." : "בוטלה."}</p>
        )}

        {editable ? (
          <div>
            <BarButton tone="ghost" disabled={busy} onClick={() => void cancel()}>
              {page.status === "draft" && !page.number ? "מחיקת הטיוטה" : "ביטול ההזמנה"}
            </BarButton>
          </div>
        ) : null}

        <section className="rounded-xl border border-line bg-card p-3">
          <h2 className="mb-1 text-sm font-bold text-title">יומן</h2>
          <ol className="list-inside list-decimal text-xs text-muted">
            {page.events.map((e, i) => (
              <li key={i}>
                {fmtDateTime(e.at)} · {e.by || "—"} · {e.text}
              </li>
            ))}
          </ol>
        </section>
        <Link to="/purchasing" className="text-sm font-semibold text-action-ink underline">
          חזרה לרכש היום
        </Link>
      </div>
    </Shell>
  );
}
