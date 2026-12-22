/**
 * אישור פתיחת הזמנה להדפסה: אחרי "פתיחת הזמנה" — מסמך A4 עם פרטי הלקוח, הזמנת הלקוח והשורות (פקעות),
 * מודפס כמו תעודת משלוח: למדפסת משרד דרך סוכן ההדפסה, או מהדפדפן. שליחה ללקוח לאישור במייל (משתמש, 20.10.2026): "מצורפת
 * הזמנה לאישורך" + שם הלקוח — נא להחזיר חתום; המסמך מצורף כ־PDF.
 */
import { createFileRoute, Link } from "@tanstack/react-router";
import { Printer } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BarButton, Note, Shell } from "@/components/mes-ui";
import { BRAND, CardLabel, DocTitle, EnglishLetterhead, KeyValues, Letterhead, SheetFrame } from "@/components/delivery-docs";
import { approvalMail, getOrderConfirmation, sendOrderForApproval, type OrderConfirmation } from "@/lib/mes/api";
import { showToast } from "@/components/toast";
import { jpegsToPdf, toBase64 } from "@/lib/mes/jpeg-pdf";
import { heMoney, heNum, lineTotal } from "@/lib/mes/catalog";
import { fmtDate } from "@/lib/mes/rules/dates";
import { vatOf } from "@/lib/mes/rules/quote-doc";
import { sheetsToJpeg, sheetsToPng } from "@/lib/mes/page-raster";
import { listA4Printers, printDocumentPages, printerOptionLabel, type A4Printer } from "@/lib/mes/printer-api";
import { orderPrinter } from "@/lib/mes/rules/order-form";
import { waitForPrint } from "@/lib/mes/print-status";
import { printAfterPaint } from "@/lib/next-paint";
import { addA4Page, useA4Print } from "@/lib/print-page";

export const Route = createFileRoute("/_app/order-print/$code")({
  // send=1: נפתח עם תיבת השליחה לאישור (מחלון ההזמנה)
  validateSearch: (search: Record<string, unknown>): { send?: boolean } => (search.send ? { send: true } : {}),
  component: OrderPrintPage,
});

function OrderPrintPage() {
  useA4Print();
  const { code } = Route.useParams();
  const { send: openSend } = Route.useSearch();
  const [sendOpen, setSendOpen] = useState(Boolean(openSend));
  const [to, setTo] = useState("");
  const [doc, setDoc] = useState<OrderConfirmation | null>(null);
  const [error, setError] = useState("");
  const [printers, setPrinters] = useState<A4Printer[]>([]);
  const [printerId, setPrinterId] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void getOrderConfirmation({ data: code }).then((res) => {
      if (!res.ok) return setError(res.error);
      setDoc(res.data);
      setTo((cur) => cur || res.data.email);
    });
    void listA4Printers().then((res) => {
      if (!res.ok) return;
      setPrinters(res.data);
      // בעלים 1.11: ברירת המחדל בהזמנה — משרד איש ה־IT לשעבר. לא זמינה: הראשונה שזמינה
      setPrinterId(orderPrinter(res.data));
    });
  }, [code]);

  async function toPrinter() {
    if (!doc || !sheetRef.current) return;
    setBusy(true);
    setNote("מכין את הדף להדפסה…");
    try {
      const pages = await sheetsToPng(sheetRef.current, ".order-sheet");
      // הזמנה לא הולכת לאיבוד (בעלים 1.11): בלי מדפסת זמינה היא נשמרת ויוצאת כשתתחבר מדפסת. אומרים לאן
      const res = await printDocumentPages({ data: { printerId, refId: `order-${doc.orderCode}`, title: `אישור הזמנה ${doc.orderCode}`, pages, keep: true } });
      if (!res.ok) setNote(res.error);
      else if (res.data.held) setNote(`אין מדפסת זמינה. ההזמנה נשמרה ותודפס כשתתחבר מדפסת (${res.data.printer}). רואים אותה בניהול ← מדפסות`);
      else await waitForPrint(res.data.jobId, (text) => setNote(`${res.data.printer}: ${text}`), 90_000);
    } catch (e) {
      setNote(e instanceof Error ? e.message : "לא הצלחתי להכין את הדף");
    }
    setBusy(false);
  }

  function inBrowser() {
    document.body.dataset.print = "order";
    const removePage = addA4Page();
    const done = () => {
      document.body.dataset.print = "";
      removePage();
      window.removeEventListener("afterprint", done);
    };
    window.addEventListener("afterprint", done);
    printAfterPaint();
  }

  async function sendMail() {
    if (!doc || !sheetRef.current) return;
    const list = to.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
    if (!list.length) return setNote("חסרה כתובת מייל של הלקוח");
    setBusy(true);
    setNote("מכין את ההזמנה כ־PDF ושולח…");
    try {
      const pdf = toBase64(jpegsToPdf(await sheetsToJpeg(sheetRef.current, ".order-sheet")));
      const res = await sendOrderForApproval({ data: { code: doc.orderCode, to: list, pdf } });
      if (!res.ok) {
        setNote(res.error);
        showToast(res.error, "error");
      } else {
        setNote(`ההזמנה נשלחה לאישור אל ${res.data.sentTo}`);
        showToast(`נשלחה לאישור אל ${res.data.sentTo}`);
        setSendOpen(false);
      }
    } catch (e) {
      setNote(e instanceof Error ? e.message : "לא הצלחתי להכין את ה־PDF");
    }
    setBusy(false);
  }

  const chosen = printers.find((p) => p.id === printerId);
  return (
    <Shell
      title={`אישור הזמנה ${code}`}
      backTo="/open"
      hint="אישור פתיחת ההזמנה: פרטי הלקוח, הזמנת הלקוח והשורות. מדפיסים למדפסת משרד (דרך מחשב ההדפסה) או מהדפדפן."
      actions={
        <div className="no-print flex flex-wrap items-center gap-2">
          <select className="h-12 min-w-56 rounded-lg border border-line bg-card px-2" value={printerId} onChange={(e) => setPrinterId(e.target.value)} aria-label="מדפסת">
            {!printers.some((p) => p.ready) ? <option value="">אין מדפסת זמינה: יישמר עד שתתחבר</option> : null}
            {printers.map((p) => (
              <option key={p.id} value={p.id} disabled={!p.ready}>
                {printerOptionLabel(p)}
                {p.ready ? "" : ` — לא זמינה: ${p.why}`}
              </option>
            ))}
          </select>
          <BarButton disabled={!doc || busy} onClick={() => void toPrinter()}>
            <Printer className="size-4" />
            {chosen?.ready ? "הדפסה למדפסת" : "שמירה להדפסה"}
          </BarButton>
          <BarButton tone="ghost" disabled={!doc} onClick={inBrowser}>
            הדפסה מהדפדפן
          </BarButton>
          <BarButton tone="ghost" disabled={!doc} onClick={() => setSendOpen((v) => !v)}>
            שליחה לאישור במייל
          </BarButton>
          <Link to="/open" search={{ jobs: "", q: "" }} className="grid h-12 place-items-center rounded-xl border border-line bg-card px-4 font-semibold">
            לפתיחת פקע
          </Link>
        </div>
      }
    >
      <div className="flex flex-1 flex-col items-center gap-3 p-3">
        <div className="no-print w-full max-w-3xl">
          <Note text={error || note} />
        </div>
        {doc && sendOpen ? (
          <section className="no-print grid w-full max-w-3xl gap-2 rounded-xl border border-line bg-card p-3" aria-label="שליחה לאישור במייל">
            <label className="grid gap-0.5 text-sm">
              אל (מייל הלקוח; כמה — מופרדים בפסיק)
              <input className="h-11 rounded-lg border border-line bg-card px-2" dir="ltr" value={to} onChange={(e) => setTo(e.target.value)} aria-label="מייל הלקוח" />
            </label>
            <div className="rounded-lg bg-paper p-2 text-sm">
              <p className="font-semibold">{approvalMail(doc.orderCode, doc.customer, "", doc.lang).subject}</p>
              <p className="whitespace-pre-line">{approvalMail(doc.orderCode, doc.customer, "", doc.lang).text.split(/\n\n(?:בברכה|Best regards)/)[0]}</p>
              <p className="text-xs text-muted">מצורף: הזמנה {doc.orderCode}.pdf · נשלח מתיבת המפעל, בחתימתך</p>
            </div>
            <div>
              <BarButton disabled={busy || !to.trim()} onClick={() => void sendMail()}>
                שליחה
              </BarButton>
            </div>
          </section>
        ) : null}
        {doc ? (
          <div ref={sheetRef} className="order-copy">
            <OrderSheet doc={doc} />
          </div>
        ) : null}
      </div>
    </Shell>
  );
}

/** הכיתוב של אישור ההזמנה בשתי השפות (שפת המסמכים של ההזמנה) */
const OT = {
  he: {
    title: "אישור הזמנה",
    revision: (n: number) => `אישור הזמנה — עדכון ${n}`,
    internal: "הזמנה פנימית",
    revisedOn: "עודכנה",
    to: "לכבוד",
    taxId: "ע.מ. / ח.פ. ",
    details: "פרטי ההזמנה",
    opened: "תאריך פתיחה",
    rev: "עדכון",
    customerPo: "הזמנת לקוח",
    shipTo: "מקום אספקה",
    pickup: "איסוף עצמי במפעל — הלקוח אוסף, אין משלוח במשאית",
    lines: "שורות",
    job: "פקע",
    item: "מק״ט",
    description: "תאור",
    qty: "כמות",
    due: "אספקה",
    dueLater: "ייקבע בהמשך",
    unitPrice: "מחיר יחידה",
    discount: (pct: string) => `הנחה ${pct}%`,
    amount: "סכום",
    total: "סה״כ",
    net: "סה״כ לפני מע״מ",
    vat: (pct: number) => `מע״מ ${pct}%`,
    gross: "סה״כ כולל מע״מ",
    cancelled: "בוטלה",
  },
  en: {
    title: "Order Confirmation",
    revision: (n: number) => `Order Confirmation — Revision ${n}`,
    internal: "Internal order",
    revisedOn: "revised",
    to: "To",
    taxId: "VAT / Reg. No. ",
    details: "Order details",
    opened: "Opened",
    rev: "Revision",
    customerPo: "Customer PO",
    shipTo: "Ship to",
    pickup: "Customer pickup at the plant — collected by the customer, no truck delivery",
    lines: "Lines",
    job: "Job No.",
    item: "Item code",
    description: "Description",
    qty: "Qty",
    due: "Delivery",
    dueLater: "To be set",
    unitPrice: "Unit price",
    discount: (pct: string) => `${pct}% off`,
    amount: "Amount",
    total: "Total",
    net: "Total before VAT",
    vat: (pct: number) => `VAT ${pct}%`,
    gross: "Total incl. VAT",
    cancelled: "Cancelled",
  },
} as const;

/**
 * מחיר היחידה על אישור ההזמנה (בעלים 12.11: "הזמנה מחויבת לפי מחיר יחידה — סה״כ = מחיר יחידה × כמות"):
 * המחיר המלא שנשמר (3 ספרות לפחות, עד 6), כי הסכום מחושב ממנו ונגבה לפיו (בחשבשבת: מחיר מעוגל מעלה + הנחה).
 * 0.087 על הדף מול סכום 87.20 על 1,000 היה נראה כטעות חשבון.
 */
function orderUnitPrice(price: number, currency: string): string {
  return new Intl.NumberFormat(currency === "ILS" ? "he-IL" : "en-US", { style: "currency", currency, minimumFractionDigits: 3, maximumFractionDigits: 6 }).format(price);
}

/** תאריך: 20.10.2026 בעברית, 20/10/2026 באנגלית */
const dateIn = (iso: string, lang: "he" | "en") => (lang === "en" ? fmtDate(iso).replace(/\./g, "/") : fmtDate(iso));

function OrderSheet({ doc }: { doc: OrderConfirmation }) {
  const lang = doc.lang === "en" ? "en" : "he";
  const t = OT[lang];
  const start = lang === "en" ? "text-left" : "text-right";
  const cell = "px-[2mm] py-[1.8mm]";
  // שורה שבוטלה נשארת על המסמך (מסומנת), בלי להיכנס לסכומים
  const live = doc.lines.filter((l) => !l.cancelled);
  const priced = doc.lines.some((l) => Number(l.unitPrice) > 0);
  const total = live.reduce((sum, l) => sum + (Number(l.unitPrice) > 0 ? lineTotal(l.qty, l.unitPrice, l.discountPct) : 0), 0);
  // מע״מ רק כשיש מחירים, ולא בהזמנה מחו״ל (בעלים 8.11)
  const vatShown = priced && doc.vatRate > 0;
  const { vat, gross } = vatOf(total, doc.vatRate);
  const footLabel = `${cell} ${lang === "en" ? "text-right" : "text-left"} font-bold`;
  const shipTo = [doc.shipTo.name, doc.shipTo.address, doc.shipTo.city, doc.shipTo.contact, doc.shipTo.phone].filter(Boolean);
  return (
    <SheetFrame className="order-sheet" english={lang === "en"}>
      {lang === "en" ? <EnglishLetterhead /> : <Letterhead />}
      <DocTitle
        title={doc.revision ? t.revision(doc.revision) : t.title}
        sub={
          <>
            {t.internal} <bdi dir="ltr" className="font-bold">{doc.orderCode}</bdi>
            {doc.revision ? ` · ${t.revisedOn} ${dateIn(doc.revisedAt, lang)}` : ""}
          </>
        }
      />
      <div className="mt-[6mm] grid grid-cols-[1.25fr_1fr] gap-[5mm]">
        <section className="rounded-[2mm] px-[4.5mm] py-[3.5mm]" style={{ background: BRAND.soft }}>
          <CardLabel>{t.to}</CardLabel>
          <p className="text-[12pt] font-bold leading-tight">{doc.customer}</p>
          <div className="mt-[1.5mm] text-[9.5pt] leading-snug">
            {doc.address ? <p>{doc.address}</p> : null}
            {doc.city ? <p>{doc.city}</p> : null}
            {doc.contact || doc.phone ? (
              <p>
                {doc.contact ? `${doc.contact} · ` : ""}
                <bdi dir="ltr">{doc.phone || "—"}</bdi>
              </p>
            ) : null}
            {doc.email ? (
              <p>
                <bdi dir="ltr">{doc.email}</bdi>
              </p>
            ) : null}
            <p className="mt-[1mm]">
              <span style={{ color: BRAND.muted }}>{t.taxId}</span>
              <bdi dir="ltr" className="font-bold">{doc.taxId || "—"}</bdi>
            </p>
          </div>
        </section>
        <section className="rounded-[2mm] border-[0.3mm] px-[4.5mm] py-[3.5mm]" style={{ borderColor: BRAND.line }}>
          <CardLabel>{t.details}</CardLabel>
          <KeyValues
            rows={[
              { label: t.opened, value: dateIn(doc.openedAt, lang), strong: true },
              ...(doc.revision ? [{ label: t.rev, value: `${doc.revision} · ${dateIn(doc.revisedAt, lang)}`, strong: true }] : []),
              { label: t.internal, value: <bdi dir="ltr">{doc.orderCode}</bdi> },
              { label: t.customerPo, value: <bdi dir="ltr">{doc.customerPo || "—"}</bdi> },
              { label: t.lines, value: heNum(live.length) },
            ]}
          />
        </section>
      </div>
      {doc.deliveryMethod === "pickup" ? (
        <section className="mt-[4mm] rounded-[2mm] border-[0.3mm] px-[4.5mm] py-[3mm]" style={{ borderColor: BRAND.line }}>
          <CardLabel>{t.shipTo}</CardLabel>
          <p className="text-[10.5pt] font-bold leading-snug">{t.pickup}</p>
          {shipTo.length ? (
            <p className="text-[10pt] leading-snug">
              {[doc.shipTo.name, doc.shipTo.contact, doc.shipTo.phone].filter(Boolean).map((part, i) => (
                <span key={part}>
                  {i ? " · " : ""}
                  <bdi>{part}</bdi>
                </span>
              ))}
            </p>
          ) : null}
        </section>
      ) : shipTo.length ? (
        <section className="mt-[4mm] rounded-[2mm] border-[0.3mm] px-[4.5mm] py-[3mm]" style={{ borderColor: BRAND.line }}>
          <CardLabel>{t.shipTo}</CardLabel>
          <p className="text-[10.5pt] leading-snug">
            {shipTo.map((part, i) => (
              <span key={part}>
                {i ? " · " : ""}
                <bdi className={i === 0 && doc.shipTo.name ? "font-bold" : ""}>{part}</bdi>
              </span>
            ))}
          </p>
        </section>
      ) : null}
      <table className="mt-[6mm] w-full table-fixed border-collapse text-[9.5pt] leading-tight">
        <colgroup>
          <col style={{ width: "9mm" }} />
          <col style={{ width: priced ? "18mm" : "20mm" }} />
          <col style={{ width: priced ? "26mm" : "28mm" }} />
          <col />
          <col style={{ width: "18mm" }} />
          <col style={{ width: "21mm" }} />
          {priced ? <col style={{ width: "20mm" }} /> : null}
          {priced ? <col style={{ width: "24mm" }} /> : null}
        </colgroup>
        <thead>
          <tr className="text-white" style={{ background: BRAND.ink }}>
            <th className={`${cell} text-center font-bold`}>#</th>
            <th className={`${cell} ${start} font-bold`}>{t.job}</th>
            <th className={`${cell} ${start} font-bold`}>{t.item}</th>
            <th className={`${cell} ${start} font-bold`}>{t.description}</th>
            <th className={`${cell} text-center font-bold`}>{t.qty}</th>
            <th className={`${cell} text-center font-bold`}>{t.due}</th>
            {priced ? <th className={`${cell} text-center font-bold`}>{t.unitPrice}</th> : null}
            {priced ? <th className={`${cell} text-center font-bold`}>{t.amount}</th> : null}
          </tr>
        </thead>
        <tbody>
          {doc.lines.map((line, i) => (
            <tr key={line.jobNo} className={`border-b-[0.25mm] ${line.cancelled ? "line-through" : ""}`} style={{ borderColor: BRAND.line, background: i % 2 ? BRAND.soft : "#fff", color: line.cancelled ? BRAND.muted : undefined }}>
              <td className={`${cell} text-center`} style={{ color: BRAND.muted }}>
                {i + 1}
              </td>
              <td className={`${cell} font-bold`}>{line.aux ? "—" : line.jobNo}</td>
              <td className={`${cell} truncate font-bold`}>
                <bdi dir="ltr">{line.itemCode}</bdi>
              </td>
              <td className={cell}>
                {line.description}
                {line.details ? <span className="block text-[8.5pt]" style={{ color: BRAND.muted }}>{line.details}</span> : null}
                {line.cancelled ? (
                  <span className="block text-[8.5pt] font-bold no-underline" style={{ color: BRAND.ink, textDecoration: "none" }}>
                    {t.cancelled}
                    {line.cancelReason ? ` — ${line.cancelReason}` : ""}
                  </span>
                ) : null}
              </td>
              <td className={`${cell} text-center font-bold`}>{heNum(line.qty)}</td>
              <td className={`${cell} text-center`}>{line.aux ? "—" : line.dueWaiting ? t.dueLater : line.due ? dateIn(line.due, lang) : "—"}</td>
              {priced ? (
                <td className={`${cell} text-center`}>
                  {Number(line.unitPrice) > 0 ? <bdi dir="ltr">{orderUnitPrice(Number(line.unitPrice), doc.currency)}</bdi> : "—"}
                  {Number(line.unitPrice) > 0 && Number(line.discountPct) > 0 ? (
                    <span className="block text-[8pt]" style={{ color: BRAND.muted }}>
                      {t.discount(line.discountPct)}
                    </span>
                  ) : null}
                </td>
              ) : null}
              {priced ? <td className={`${cell} text-center`}>{Number(line.unitPrice) > 0 ? heMoney(lineTotal(line.qty, line.unitPrice, line.discountPct), doc.currency) : "—"}</td> : null}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t-[0.5mm]" style={{ borderColor: BRAND.ink }}>
            <td colSpan={4} className={footLabel}>
              {vatShown ? t.net : t.total}
            </td>
            <td className={`${cell} text-center font-bold`}>{live.some((l) => !l.aux) ? heNum(live.filter((l) => !l.aux).reduce((sum, l) => sum + l.qty, 0)) : "—"}</td>
            <td />
            {priced ? <td /> : null}
            {priced ? <td className={`${cell} text-center font-bold`}>{heMoney(total, doc.currency)}</td> : null}
          </tr>
          {vatShown ? (
            <>
              <tr>
                <td colSpan={7} className={footLabel}>
                  {t.vat(Math.round(doc.vatRate * 100))}
                </td>
                <td className={`${cell} text-center font-bold`}>{heMoney(vat, doc.currency)}</td>
              </tr>
              <tr className="border-t-[0.3mm]" style={{ borderColor: BRAND.ink }}>
                <td colSpan={7} className={footLabel}>
                  {t.gross}
                </td>
                <td className={`${cell} text-center font-bold`}>{heMoney(gross, doc.currency)}</td>
              </tr>
            </>
          ) : null}
        </tfoot>
      </table>
      <div className="flex-1" />
    </SheetFrame>
  );
}
