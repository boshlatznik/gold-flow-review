/**
 * מסמכים להורדה במפעל הניסיון (בעלים, 20.10.2026: "כל זה נועד לסביבת הניסיון — לקוח פוטנציאלי. תבדוק מה צריך ותיישם"):
 * • מכתב הצעת מחיר (PDF) מ־Price a pack — בשם המפעל של הקונה, לא אות הזהב; המחירים "Example mill. Not your price.";
 * • כרטיסי עבודה / אישור הזמנה (PDF) מ־Open an order — מספרי הפקעות של מפעל הניסיון;
 * • שלט משטח לדוגמה (PDF) לפקע הראשונה — אותו שלט כמו במפעל (PalletSignPage), עם שם המפעל של הקונה במקום הלוגו.
 * הכול בשפה שהקונה בחר (עברית / English), נבנה בדפדפן (תמונת הדף → PDF), בלי פונקציות מערכת — רק מה שכבר על המסך.
 */
import { useRef, useState, type ReactNode } from "react";
import { PalletSignPage, type SignSlip } from "@/components/pallet-sign";
import { jpegsToPdf } from "@/lib/mes/jpeg-pdf";
import { sheetsToJpeg } from "@/lib/mes/page-raster";
import { fmtDate } from "@/lib/mes/rules/dates";
import type { TrialLang } from "@/modules/trial_demo/rules/trial-text";

const D = {
  en: {
    quote: "Quotation",
    quoteNo: "Quote No.",
    date: "Date",
    to: "To",
    item: "Item",
    spec: "Specification",
    qty: "Quantity",
    unit: "Unit price",
    total: "Total",
    example: "Example mill. Not your price. Prices from the GOLD FLOW trial price list.",
    valid: "Prices in ILS, before VAT.",
    tickets: "Order confirmation & job tickets",
    order: "Order",
    customerPo: "Customer PO",
    machine: "Machine",
    job: "Job No.",
    itemCode: "Item code",
    description: "Description",
    due: "Delivery",
    made: "Made with GOLD FLOW · trial",
    downloadQuote: "Download quote (PDF)",
    downloadTickets: "Download job tickets (PDF)",
    sampleSign: "Sample pallet sign (PDF)",
    making: "Preparing the PDF…",
    sample: "SAMPLE",
  },
  he: {
    quote: "הצעת מחיר",
    quoteNo: "מס׳ הצעה",
    date: "תאריך",
    to: "לכבוד",
    item: "פריט",
    spec: "מפרט",
    qty: "כמות",
    unit: "מחיר ליחידה",
    total: "סה״כ",
    example: "מפעל לדוגמה. לא המחיר שלכם. המחירים מהמחירון של מפעל הניסיון ב־GOLD FLOW.",
    valid: "המחירים בש״ח, לפני מע״מ.",
    tickets: "אישור הזמנה וכרטיסי עבודה",
    order: "הזמנה",
    customerPo: "הזמנת לקוח",
    machine: "מכונה",
    job: "פקע",
    itemCode: "מק״ט",
    description: "תיאור",
    due: "אספקה",
    made: "הופק ב־GOLD FLOW · מפעל ניסיון",
    downloadQuote: "הורדת ההצעה (PDF)",
    downloadTickets: "הורדת כרטיסי העבודה (PDF)",
    sampleSign: "שלט משטח לדוגמה (PDF)",
    making: "מכין את ה־PDF…",
    sample: "דוגמה",
  },
} as const;

export const trialDocText = (lang: TrialLang) => D[lang === "he" ? "he" : "en"];

const dateIn = (iso: string, lang: TrialLang) => (lang === "he" ? fmtDate(iso) : fmtDate(iso).replace(/\./g, "/"));
const num = (n: number, lang: TrialLang) => n.toLocaleString(lang === "he" ? "he-IL" : "en-US");
const ils = (n: number, lang: TrialLang, digits = 2) =>
  new Intl.NumberFormat(lang === "he" ? "he-IL" : "en-US", { style: "currency", currency: "ILS", minimumFractionDigits: Math.min(2, digits), maximumFractionDigits: digits }).format(n);

/** דף A4 של מסמך ניסיון: שם המפעל של הקונה למעלה, "הופק ב־GOLD FLOW" למטה */
function Sheet({ lang, plant, title, children }: { lang: TrialLang; plant: string; title: string; children: ReactNode }) {
  return (
    <article className="trial-doc relative flex h-[297mm] w-[210mm] flex-col bg-white px-[16mm] pb-[20mm] pt-[14mm] text-[#1f2328]" dir={lang === "he" ? "rtl" : "ltr"} lang={lang} style={{ fontFamily: "Heebo, Arial, sans-serif" }}>
      <header className="flex items-end justify-between border-b-[0.8mm] border-[#1f2a44] pb-[3mm]">
        <p className="text-[20pt] font-black leading-tight">{plant}</p>
        <p className="text-[16pt] font-bold text-[#1f2a44]">{title}</p>
      </header>
      {children}
      <footer className="absolute inset-x-[16mm] bottom-[8mm] border-t-[0.3mm] border-[#cfd5df] pt-[2mm] text-center text-[8pt] text-[#6b7280]">{trialDocText(lang).made}</footer>
    </article>
  );
}

export type QuoteDoc = {
  quoteNo: string;
  date: string;
  customer: string;
  description: string;
  spec: string[];
  tiers: { qty: number; unit: number; total: number }[];
};

export function TrialQuoteSheet({ lang, plant, doc }: { lang: TrialLang; plant: string; doc: QuoteDoc }) {
  const t = trialDocText(lang);
  return (
    <Sheet lang={lang} plant={plant} title={t.quote}>
      <div className="mt-[6mm] grid grid-cols-2 gap-[6mm] text-[10.5pt]">
        <div>
          <p className="text-[9pt] font-bold text-[#6b7280]">{t.to}</p>
          <p className="text-[14pt] font-bold">{doc.customer || "—"}</p>
        </div>
        <div className="grid grid-cols-[auto_1fr] gap-x-[4mm] gap-y-[1mm]">
          <span className="text-[#6b7280]">{t.quoteNo}</span>
          <bdi dir="ltr" className="font-bold">
            {doc.quoteNo}
          </bdi>
          <span className="text-[#6b7280]">{t.date}</span>
          <span className="font-bold">{dateIn(doc.date, lang)}</span>
        </div>
      </div>
      <div className="mt-[6mm] rounded-[2mm] bg-[#f4f6fa] px-[4mm] py-[3mm] text-[10.5pt]">
        <p className="text-[9pt] font-bold text-[#6b7280]">{t.item}</p>
        <p className="text-[13pt] font-bold">{doc.description || "—"}</p>
        <p className="mt-[2mm] text-[9pt] font-bold text-[#6b7280]">{t.spec}</p>
        <p>{doc.spec.filter(Boolean).join(" · ")}</p>
      </div>
      <table className="mt-[6mm] w-full border-collapse text-[11pt]">
        <thead>
          <tr className="bg-[#1f2a44] text-white">
            <th className="px-[3mm] py-[2mm] text-start">{t.qty}</th>
            <th className="px-[3mm] py-[2mm] text-start">{t.unit}</th>
            <th className="px-[3mm] py-[2mm] text-start">{t.total}</th>
          </tr>
        </thead>
        <tbody>
          {doc.tiers.map((tier) => (
            <tr key={tier.qty} className="border-b-[0.25mm] border-[#cfd5df]">
              <td className="px-[3mm] py-[2mm] font-bold">{num(tier.qty, lang)}</td>
              <td className="px-[3mm] py-[2mm]">{ils(tier.unit, lang, 3)}</td>
              <td className="px-[3mm] py-[2mm] font-bold">{ils(tier.total, lang)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-[4mm] text-[10pt] font-bold text-[#b42318]">{t.example}</p>
      <p className="mt-[1mm] text-[9.5pt] text-[#6b7280]">{t.valid}</p>
    </Sheet>
  );
}

export type TicketDoc = {
  orderCode: string;
  date: string;
  customer: string;
  orderNo: string;
  machine: string;
  lines: { jobNo: string; itemCode: string; description: string; qty: number; due: string }[];
};

export function TrialTicketSheet({ lang, plant, doc }: { lang: TrialLang; plant: string; doc: TicketDoc }) {
  const t = trialDocText(lang);
  const cell = "px-[2.5mm] py-[2mm]";
  return (
    <Sheet lang={lang} plant={plant} title={t.tickets}>
      <div className="mt-[6mm] grid grid-cols-2 gap-[6mm] text-[10.5pt]">
        <div>
          <p className="text-[9pt] font-bold text-[#6b7280]">{t.to}</p>
          <p className="text-[14pt] font-bold">{doc.customer || "—"}</p>
        </div>
        <div className="grid grid-cols-[auto_1fr] gap-x-[4mm] gap-y-[1mm]">
          <span className="text-[#6b7280]">{t.order}</span>
          <bdi dir="ltr" className="font-bold">
            {doc.orderCode}
          </bdi>
          <span className="text-[#6b7280]">{t.customerPo}</span>
          <bdi dir="ltr" className="font-bold">
            {doc.orderNo || "—"}
          </bdi>
          <span className="text-[#6b7280]">{t.date}</span>
          <span className="font-bold">{dateIn(doc.date, lang)}</span>
          <span className="text-[#6b7280]">{t.machine}</span>
          <span className="font-bold">{doc.machine}</span>
        </div>
      </div>
      <table className="mt-[6mm] w-full table-fixed border-collapse text-[10pt]">
        <colgroup>
          <col style={{ width: "26mm" }} />
          <col style={{ width: "30mm" }} />
          <col />
          <col style={{ width: "22mm" }} />
          <col style={{ width: "24mm" }} />
        </colgroup>
        <thead>
          <tr className="bg-[#1f2a44] text-white">
            <th className={`${cell} text-start`}>{t.job}</th>
            <th className={`${cell} text-start`}>{t.itemCode}</th>
            <th className={`${cell} text-start`}>{t.description}</th>
            <th className={`${cell} text-center`}>{t.qty}</th>
            <th className={`${cell} text-center`}>{t.due}</th>
          </tr>
        </thead>
        <tbody>
          {doc.lines.map((l) => (
            <tr key={l.jobNo} className="border-b-[0.25mm] border-[#cfd5df]">
              <td className={`${cell} font-bold`}>
                <bdi dir="ltr">{l.jobNo}</bdi>
              </td>
              <td className={`${cell} truncate`}>
                <bdi dir="ltr">{l.itemCode || "—"}</bdi>
              </td>
              <td className={cell}>{l.description || "—"}</td>
              <td className={`${cell} text-center font-bold`}>{num(l.qty, lang)}</td>
              <td className={`${cell} text-center`}>{l.due ? dateIn(l.due, lang) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Sheet>
  );
}

/** שלט משטח לדוגמה לפקע: אותו שלט כמו במפעל, בשפת הקונה, עם שם המפעל שלו במקום הלוגו */
export function sampleSlip(lang: TrialLang, o: { jobNo: string; customer: string; orderNo: string; itemCode: string; description: string; qty: number; machine: string; operator: string }): SignSlip {
  return {
    id: "sample",
    palletNo: "1",
    qty: o.qty,
    copies: 1,
    hide: [],
    withLogo: false,
    woNo: o.jobNo,
    destWoNo: `${o.jobNo}/1`,
    customer: o.customer,
    orderNo: o.orderNo,
    itemCode: o.itemCode,
    description: o.description,
    fromCenter: "הדפסה",
    toCenter: "שטאנץ",
    machineName: o.machine,
    operatorName: o.operator,
    printerName: "",
    createdAt: new Date().toISOString(),
    remain: 0,
    kind: "pallet",
    printError: "",
    lot: "",
    fromCenterId: "print",
    perCarton: 0,
    destMachine: "",
    lang: lang === "he" ? "he" : "en",
  };
}

export function TrialSignSheet({ lang, plant, slip }: { lang: TrialLang; plant: string; slip: SignSlip }) {
  return <PalletSignPage slip={slip} copy={false} brand={{ name: plant, tag: trialDocText(lang).sample }} />;
}

/**
 * כפתור הורדה: מצייר את המסמך מחוץ למסך, הופך כל דף A4 לתמונה ואת התמונות ל־PDF, ומוריד. selector — הדפים בתוך המסמך.
 */
export function PdfButton({ label, making, fileName, selector, render }: { label: string; making: string; fileName: string; selector: string; render: () => ReactNode }) {
  const [node, setNode] = useState<ReactNode>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const box = useRef<HTMLDivElement>(null);
  async function go() {
    setBusy(true);
    setError("");
    setNode(render());
    await new Promise((r) => window.setTimeout(r, 80));
    try {
      if (!box.current) throw new Error("no sheet");
      const pdf = jpegsToPdf(await sheetsToJpeg(box.current, selector));
      const url = URL.createObjectURL(new Blob([pdf as Uint8Array<ArrayBuffer>], { type: "application/pdf" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "PDF");
    } finally {
      setNode(null);
      setBusy(false);
    }
  }
  return (
    <>
      <button type="button" disabled={busy} onClick={() => void go()} className="min-h-12 rounded-lg border border-line bg-card px-4 font-semibold text-action-ink hover:bg-paper disabled:opacity-50">
        {busy ? making : label}
      </button>
      {error ? <span className="text-sm text-late-ink">{error}</span> : null}
      {node ? (
        <div ref={box} aria-hidden className="pointer-events-none fixed -left-[10000px] top-0">
          {node}
        </div>
      ) : null}
    </>
  );
}
