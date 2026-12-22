/**
 * תעודת משלוח באנגלית — Packing List (סדרה P), בעיצוב של ה־Packing List מחשבשבת (PKL_80289, 14.10.2026):
 * כותרת החברה, ORIGINAL / COPY, "Packing List No:", To / Ship To / פרטי המסמך, טבלת Quantity · Item Key · Item Description,
 * ומתחת: No of boxes, Quantity per Box, No. of Pallets, Total Weight (kg), וחתימות.
 * DeliverySheet — התעודה לפי השפה שלה (עברית / אנגלית), למסך התעודה ולהדפסה מרובה.
 */
import { englishMarkLabel } from "@/lib/mes/rules/ship-to-edit";
import type { DeliveryDoc } from "@/lib/mes/api";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { packingLineViews, packingSummary } from "@/lib/mes/rules/packing-list";
import { BRAND, CompanySignature, DeliveryLetter, docClock, LetterMark, NoteQr, sameDay, SheetFrame, SignatureImage } from "./delivery-docs";
import { PlantProfileProvider, usePlantProfile } from "@/lib/mes/plant-profile-context";
import { docLine } from "@/lib/mes/rules/plant-profile";
import { signedReceipt } from "@/lib/mes/rules/delivery-pack";

const enNum = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });

/** 11/10/2026 */
function enDate(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : ymd;
}

/** עותק: "מקור" → ORIGINAL, "העתק" → COPY */
export function englishMark(mark: "מקור" | "העתק" | "טיוטה"): string {
  return mark === "מקור" ? "ORIGINAL" : mark === "טיוטה" ? "DRAFT" : "COPY";
}

/** A public note (signing link, WhatsApp page) brings its plant's profile with it (doc.plant); a signed-in screen has it from bootstrap */
export function DeliverySheet({ doc, mark }: { doc: DeliveryDoc; mark: "מקור" | "העתק" | "טיוטה" }) {
  const plant = usePlantProfile(doc.plant);
  return <PlantProfileProvider value={plant}>{doc.lang === "en" ? <PackingList doc={doc} mark={mark} /> : <DeliveryLetter doc={doc} mark={mark} />}</PlantProfileProvider>;
}

export function PackingList({ doc, mark }: { doc: DeliveryDoc; mark: "מקור" | "העתק" | "טיוטה" }) {
  const p = usePlantProfile();
  const cancelled = doc.status === "cancelled";
  const qrCode = cancelled ? "" : doc.signCode;
  // הבעלים 2.12: נחתמה בטלפון / בוואטסאפ — החתימה מעל הקו, השם והרגע מתחת. לא נחתמה / ביטול קבלה — הקו ריק
  const signed = signedReceipt(doc);
  const first = doc.lines[0];
  const spec = first?.spec;
  // בעלים 24.11: כתובת אספקה בכמה שורות, כמו ב־Ship To של החשבונית; כל שורה כמו שהוקלדה
  // כתובת שתוקנה אחרי ההנפקה (rules/ship-to-edit.ts) היא הכתובת כולה: בלי העיר מההזמנה (P00005/26: מצרים, לא כרמיאל)
  const shipTo = [...(doc.shipAddress ?? "").split("\n"), doc.reissued ? "" : (spec?.shipToCity ?? "")].map((part) => part.trim()).filter(Boolean);
  const contact = doc.contact || spec?.shipToContact || "";
  const distinct = (values: string[]) => [...new Set(values.filter(Boolean))].join(", ");
  const facts: [string, string][] = [
    ["Date", enDate(doc.docDate)],
    ["Hour", sameDay(doc.createdAt, doc.docDate) ? docClock(doc.createdAt) : ""],
    ["Cust. Order #", distinct(doc.lines.map((line) => line.orderNo)) || spec?.poRef || ""],
    // בעלים 5.11: "אין INTERNAL ORDER אלא WORK ORDER": הפקעות שבתעודה
    ["Work Order", distinct(doc.lines.map((line) => line.jobNo))],
    ["Customer ID", doc.customerNo || ""],
    ["Inco Terms", doc.incoterms],
    ["HS #", doc.hsCode],
    // הבעלים 17.12 (תכנית תעודות ייצוא): ארץ המקור, ממדינת המפעל
    // ריק (תעודה בלי מדינה) — בלי השורה, כמו קודם
    ...(doc.originCountry ? ([["Country of Origin", doc.originCountry]] as [string, string][]) : []),
  ];
  // משטחים וקרטונים ליד כל פריט, בלי סיכום בין שורות; בתעודה מלפני 2.11 — כאן, כמו שהודפסו. מה שסומן "לא להציג" בטיוטה (הבעלים 17.12, note_hide) לא מודפס
  const summary = packingSummary({ lines: doc.lines, cartons: doc.cartons, perCarton: doc.perCarton, pallets: doc.pallets, weightKg: doc.weightKg, hide: doc.noteHide });
  // מספר לכל משטח פיזי בתעודה, גם שני משטחים של אותו מק״ט: מה שהוקלד בשורה קובע, אחרת רצף לפי סדר השורות (rules/packing-list.ts)
  const views = packingLineViews(doc.lines, doc.perCarton);

  return (
    <SheetFrame className="delivery-sheet" english strong>
      <header className="border-b-[0.6mm] pb-[2mm]" style={{ borderColor: "#000" }}>
        <div className="flex items-end justify-between gap-[8mm]">
          <LetterMark className="h-[13mm] w-auto shrink-0 object-contain" />
          {/* בעלים 5.11: "בכותרת המסמך רשום בעברית - צריך לתקן" */}
          <p className="text-[16pt] font-bold italic leading-tight" style={{ color: BRAND.ink }}>
            {p.nameEn}
          </p>
        </div>
      </header>
      <div className="mt-[1.5mm] text-center text-[7.5pt] italic leading-snug" style={{ color: BRAND.ink }}>
        <p>{p.addressEn}</p>
        <p className="mt-[0.5mm]">{docLine(p, "packing.contact")}</p>
      </div>
      <p className="mt-[2mm] text-[8.5pt]">{p.taxId ? `B.N. ${p.taxId}` : ""}</p>

      <p className="mt-[3mm] text-right text-[12pt] font-bold" style={{ color: "#000" }}>
        {cancelled ? `CANCELLED · ${englishMark(mark)}` : englishMarkLabel(mark, Boolean(doc.reissued))}
      </p>
      <h2 className="mt-[3mm] text-center text-[19pt] font-bold leading-none" style={{ color: "#000" }}>
        Packing List <span className="text-[16pt]">No:</span> <span className="ms-[2mm]">{docLabel(doc.docNo)}</span>
      </h2>
      {cancelled ? <CancelledEnglish doc={doc} /> : null}

      {/* בעלים 24.11: "שלא יגיע עד לעמודות מימין, אם צריך יבצע ירידת שורה" — כל עמודה נשברת בתוך הרוחב שלה */}
      <div className="mt-[7mm] grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.9fr)] gap-[5mm] text-[9.5pt] leading-snug">
        <section className="min-w-0 [overflow-wrap:anywhere]">
          <p className="mb-[1mm] font-bold">To:</p>
          <p className="font-bold">{doc.customer}</p>
          {doc.billAddress ? <p>{doc.billAddress}</p> : null}
          {doc.billCity ? <p>{doc.billCity}</p> : null}
          {doc.billPhone ? <p className="mt-[1mm]">Tel: {doc.billPhone}</p> : null}
        </section>
        <section className="min-w-0 [overflow-wrap:anywhere]">
          <p className="mb-[1mm] font-bold">Ship To :</p>
          {shipTo.map((line) => (
            <p key={line}>{line}</p>
          ))}
          {contact ? <p>Att: {contact}</p> : null}
          {/* הטלפון של הלקוח נשאר ב־To (PKL_80300): לא מתחת למקום אספקה אחר */}
          {doc.phone && doc.phone !== doc.billPhone ? <p>Tel: {doc.phone}</p> : null}
          {doc.shipInfo ? <p className="font-bold">{doc.shipInfo}</p> : null}
        </section>
        <dl className="grid grid-cols-[auto_1fr] gap-x-[2mm] gap-y-[0.6mm] self-start">
          {facts.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-right">{label} :</dt>
              <dd>{value || "—"}</dd>
            </div>
          ))}
        </dl>
      </div>

      <table className="mt-[5mm] w-full table-fixed border-collapse text-[9.5pt] leading-tight">
        <colgroup>
          <col style={{ width: "23mm" }} />
          <col style={{ width: "42mm" }} />
          <col />
        </colgroup>
        <thead>
          <tr className="border-b-[0.5mm] border-black" style={{ background: "transparent" }}>
            <th className="py-[1.5mm] text-left font-bold" style={{ background: "transparent", color: "#000" }}>Quantity</th>
            <th className="py-[1.5mm] text-left font-bold" style={{ background: "transparent", color: "#000" }}>Item Key</th>
            <th className="py-[1.5mm] text-left font-bold" style={{ background: "transparent", color: "#000" }}>Item Description</th>
          </tr>
        </thead>
        <tbody>
          {doc.lines.map((line, index) => {
            const { pallets, rows, counts, before } = views[index]!;
            return (
              <tr key={`${line.jobNo}-${line.itemCode}`} className="align-top">
                <td className="py-[1.5mm]">{enNum(line.qty)}</td>
                <td className="truncate py-[1.5mm]">{line.itemCode}</td>
                <td className="py-[1.5mm]">
                  {line.description}
                  {line.details ? ` - ${line.details}` : ""}
                  {rows.map((row) => (
                    <span key={row} className="block font-bold">{row}</span>
                  ))}
                  {pallets ? <span className="block whitespace-pre-wrap font-bold">{pallets}</span> : null}
                  {counts ? <span className="block font-bold">{counts}</span> : null}
                  {before ? <span className="block">{before}</span> : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="border-t-[0.5mm] border-black" />

      <dl className="mt-[4mm] grid w-[70mm] grid-cols-[auto_1fr] gap-x-[3mm] gap-y-[1.5mm] text-[9.5pt]" aria-label="Packing summary">
        {summary.map(([label, value]) => (
          <div key={label} className="contents">
            <dt>{label}</dt>
            <dd>{value || "—"}</dd>
          </div>
        ))}
      </dl>

      {/* בעלים 24.11: החתימות בתחתית הדף כמו בתעודה בעברית, שני הקווים באותו גובה והשם מתחת לכל קו; מעל הקו של החברה החתימה של סוכן א.
          ה־QR לחתימה באפליקציה באותה פינה כמו בעברית, רק כשיש קוד: הוא נוצר בהנפקה, ולכן אין בטיוטה ובתעודה מבוטלת */}
      <div className="mt-auto flex items-end justify-between gap-[6mm] pt-[10mm] text-[10pt]" aria-label="Signatures">
        {qrCode ? <NoteQr code={qrCode} caption="Scan to sign" /> : null}
        <div className="w-[55mm] text-center">
          <div className="flex h-[13mm] items-end justify-center overflow-hidden border-b-[0.25mm] border-black">
            {signed ? <SignatureImage src={signed.image} alt="Signature of Recipient" /> : null}
          </div>
          <p className="mt-[1mm] font-bold">Signature of Recipient</p>
          {signed ? (
            <p className="truncate text-[8.5pt]" data-signed="name">
              {signed.name} · <bdi data-signed="at">{signed.at}</bdi>
            </p>
          ) : null}
        </div>
        <div className="w-[60mm] text-center">
          <CompanySignature src={p.signatureEnUrl} center />
          <p className="mt-[1mm] font-bold italic">{p.nameEn}</p>
        </div>
      </div>
    </SheetFrame>
  );
}

function CancelledEnglish({ doc }: { doc: DeliveryDoc }) {
  return (
    <>
      <div aria-hidden className="pointer-events-none absolute inset-0 z-10 grid place-items-center" style={{ transform: "rotate(-24deg)" }}>
        <span className="rounded-[3mm] border-[1.2mm] px-[10mm] py-[3mm] text-[54pt] font-black tracking-wider" style={{ borderColor: "#b42318", color: "#b4231833" }}>
          CANCELLED
        </span>
      </div>
      <p className="mt-[3mm] rounded-[2mm] border-[0.4mm] px-[4mm] py-[2mm] text-[9pt] font-bold" style={{ borderColor: "#b42318", color: "#b42318" }}>
        This packing list was cancelled{doc.cancelledAt ? ` on ${enDate(doc.cancelledAt.slice(0, 10))}` : ""}. Not valid.
      </p>
    </>
  );
}
