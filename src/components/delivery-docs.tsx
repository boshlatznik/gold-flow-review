/**
 * המסמכים המודפסים של תעודת משלוח: תעודה (מקור/העתק), דף A4 של 210×297 מ״מ. ה־C.O.C — components/coc-sheet.tsx.
 * משותף למסך התעודה (ship.$id) ולהדפסה מרובה מהרשימה (ship.print).
 * תעודה מבוטלת מודפסת עם חותמת "מבוטלת" והסיבה.
 */
import { Fragment, type CSSProperties, type ReactNode } from "react";
import type { DeliveryDoc } from "@/lib/mes/api";
import { heNum, type OrderSpec } from "@/lib/mes/catalog";
import { encode1255 } from "@/lib/mes/hashavshevet";
import { addressOneLine, linePalletCell, packCounts, sharedPalletLines, signedReceipt } from "@/lib/mes/rules/delivery-pack";
import { docLabel, heDay, noteMarks } from "@/lib/mes/rules/delivery-status";
import { markLabel } from "@/lib/mes/rules/ship-to-edit";
import { fmtDate, fmtTime, israelYmd, toInstant } from "@/lib/mes/rules/dates";
import { qrRows } from "@/lib/mes/box-qr";
import { signUrl } from "@/lib/mes/rules/sign-code";
import { usePlantProfile } from "@/lib/mes/plant-profile-context";
import { docLine, phonesHe, shortNameHe, webLine } from "@/lib/mes/rules/plant-profile";


export function docDate(iso: string): string {
  return fmtDate(iso);
}

export function download1255(name: string, text: string) {
  const raw = encode1255(text);
  const bytes = new Uint8Array(raw);
  const blob = new Blob([bytes.buffer]);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/** האם רגע היצירה (ISO) נופל ביום YYYY-MM-DD לפי שעון ישראל */
export function sameDay(iso: string, ymd: string): boolean {
  const date = toInstant(iso);
  return date ? israelYmd(date) === ymd : false;
}

export function docClock(iso: string): string {
  return fmtTime(iso);
}

export function sheetSize(spec: OrderSpec): string {
  const w = spec.sheetW.trim();
  const l = spec.sheetL.trim();
  if (!w || !l) return "";
  return `${w}X${l}`;
}

export function packLine(spec: OrderSpec | undefined): string {
  if (!spec) return "";
  const bundles = spec.packBundles.trim();
  const units = spec.packUnits.trim();
  if (bundles && units) return `${bundles}X${units}`;
  return sheetSize(spec);
}

/* ── מסמכים להדפסה: תעודת משלוח ו־C.O.C. אותה כותרת, אותה תחתית, דף A4 של 210×297 מ״מ ── */

export const BRAND = {
  ink: "var(--doc-ink, #1d2a44)",
  gold: "var(--doc-gold, #c9a227)",
  soft: "var(--doc-soft, #f6f4ee)",
  tint: "var(--doc-tint, #fbf3d5)",
  line: "var(--doc-line, #d9d3c2)",
  muted: "var(--doc-muted, #6b7280)",
};

/**
 * תעודת משלוח, בשתי השפות (בעלים 5.11, צילום של M00024/26: "תהפוך את כל הטקסט האפור לשחור. לא רואים את פסי ההפרדה. צריך להדגיש את הכל. לא יוצא מספיק ברור מהמדפסת").
 * אפור, זהב ורקע בהיר יוצאים דהויים במדפסת של המשרד: הכל שחור על לבן ומודגש. שאר המסמכים נשארים בצבעים שלהם.
 */
const STRONG_SHEET = { "--doc-ink": "#000", "--doc-gold": "#000", "--doc-soft": "#fff", "--doc-tint": "#fff", "--doc-line": "#000", "--doc-muted": "#000" } as CSSProperties;

export const FONT = { fontFamily: "Arial, 'Segoe UI', 'Helvetica Neue', Helvetica, sans-serif" };

/** דף A4 קבוע: שוליים 15 מ״מ בצדדים, תחתית קבועה בתחתית הדף. english — דף משמאל לימין (Packing List). strong — שחור ומודגש */
export function SheetFrame({ className, children, english, strong }: { className: string; children: ReactNode; english?: boolean; strong?: boolean }) {
  return (
    <article
      className={`${className} relative mx-auto flex h-[297mm] w-[210mm] shrink-0 flex-col overflow-hidden bg-white px-[15mm] pb-[24mm] pt-[12mm] shadow-sm ${strong ? "font-bold text-black" : "text-[#1f2328]"}`}
      style={{ ...FONT, ...(strong ? STRONG_SHEET : {}), printColorAdjust: "exact", WebkitPrintColorAdjust: "exact" }}
      dir={english ? "ltr" : "rtl"}
      lang={english ? "en" : "he"}
    >
      {children}
      {english ? <EnglishFooter /> : <SheetFooter />}
    </article>
  );
}

function EnglishFooter() {
  const p = usePlantProfile();
  return (
    <footer className="absolute inset-x-[15mm] bottom-[9mm] border-t-[0.3mm] pt-[2mm] text-center text-[6.5pt]" style={{ borderColor: BRAND.line, color: BRAND.muted }}>
      {p.footerEn || "Computerized document · Issued by GOLD FLOW"}
    </footer>
  );
}

/** הסיכום בתעודה העברית: משקל כללי. משטחים, קרטונים ויח׳ בקרטון ליד כל פריט (LinePack); בתעודה מלפני 2.11 — כאן, כמו שהודפסו */
export function PackSummary({ doc }: { doc: DeliveryDoc }) {
  const rows = [
    ...(doc.lines.some((line) => line.packByLine)
      ? []
      : [
          { label: "משטחים", value: doc.pallets ? heNum(doc.pallets) : "" },
          { label: "קרטונים", value: doc.cartons ? heNum(doc.cartons) : "" },
          { label: "יח׳ בקרטון", value: doc.perCarton ? heNum(doc.perCarton) : "" },
        ]),
    { label: "משקל כללי", value: doc.weightKg ? `${heNum(doc.weightKg)} ק״ג` : "" },
  ].filter((row) => row.value);
  if (!rows.length) return null;
  return (
    <div className="mt-[3mm] flex flex-wrap gap-x-[8mm] gap-y-[1mm] rounded-[2mm] border-[0.6mm] px-[4.5mm] py-[2mm] text-[9.5pt]" style={{ borderColor: BRAND.line }} aria-label="פירוט האריזה">
      {rows.map((row) => (
        <span key={row.label}>
          <span style={{ color: BRAND.muted }}>{row.label}: </span>
          <span className="font-bold">{row.value}</span>
        </span>
      ))}
    </div>
  );
}

/** The mark at the head of a letter (plant_profile.mark_url); none set — no image */
export function LetterMark({ className }: { className?: string }) {
  const p = usePlantProfile();
  return p.markUrl ? <img src={p.markUrl} alt={docLine(p, "mark.alt")} className={className} /> : null;
}

export function Letterhead() {
  const p = usePlantProfile();
  return (
    <header className="flex items-end justify-between gap-[8mm] border-b-[0.7mm] pb-[3mm]" style={{ borderColor: BRAND.gold }} dir="ltr">
      <LetterMark className="h-[13mm] w-auto shrink-0 object-contain" />
      <div className="text-right" dir="rtl">
        <p className="text-[15pt] font-bold leading-tight" style={{ color: BRAND.ink }}>
          {docLine(p, "delivery.name")}
        </p>
        <p className="mt-[1mm] text-[8pt] leading-snug" style={{ color: BRAND.muted }}>
          {p.addressHe}
        </p>
      </div>
    </header>
  );
}

/** The English head of the order confirmation: the mark and the English name, as on the Packing List */
export function EnglishLetterhead() {
  const p = usePlantProfile();
  return (
    <header className="flex items-end justify-between gap-[8mm] border-b-[0.7mm] pb-[3mm]" style={{ borderColor: BRAND.gold }}>
      <LetterMark className="h-[13mm] w-auto shrink-0 object-contain" />
      <div className="text-right">
        <p className="text-[15pt] font-bold leading-tight" style={{ color: BRAND.ink }}>
          {p.nameEn}
        </p>
        <p className="mt-[1mm] text-[8pt] leading-snug" style={{ color: BRAND.muted }}>
          {docLine(p, "order.address_en")}
        </p>
      </div>
    </header>
  );
}

export function SheetFooter() {
  const p = usePlantProfile();
  return (
    <footer className="absolute inset-x-[15mm] bottom-[9mm] border-t-[0.3mm] pt-[2mm] text-[7.5pt] leading-snug" style={{ borderColor: BRAND.line, color: BRAND.muted }}>
      <div className="flex justify-between gap-[4mm]" dir="rtl">
        <span>{phonesHe(p)}</span>
        <span dir="ltr">{webLine(p)}</span>
        {p.taxId ? (
          <span>
            ח.פ. <bdi dir="ltr">{p.taxId}</bdi>
          </span>
        ) : (
          <span />
        )}
      </div>
      <p className="mt-[1mm] text-center text-[6.5pt]">{p.footerHe || "מסמך ממוחשב · הופק ע״י GOLD FLOW"}</p>
    </footer>
  );
}

/** כותרת המסמך: שם המסמך ומספרו מימין, תגית בצד שמאל. */
export function DocTitle({ title, sub, tag, faded }: { title: string; sub: ReactNode; tag?: string; faded?: boolean }) {
  return (
    <div className="mt-[7mm] flex items-start justify-between gap-[6mm]">
      <div>
        <h2 className="text-[22pt] font-bold leading-none" style={{ color: BRAND.ink }}>
          {title}
        </h2>
        <p className="mt-[2mm] text-[12pt] leading-none" style={{ color: BRAND.ink }}>
          {sub}
        </p>
      </div>
      {tag ? (
        <span
          className="rounded-[1.5mm] border-[0.6mm] px-[5mm] py-[1.6mm] text-[13pt] font-bold leading-none"
          style={{ borderColor: faded ? BRAND.muted : BRAND.ink, color: faded ? BRAND.muted : BRAND.ink }}
        >
          {tag}
        </span>
      ) : null}
    </div>
  );
}

export function CardLabel({ children }: { children: ReactNode }) {
  return (
    <p className="mb-[1.5mm] text-[7.5pt] font-bold tracking-wide" style={{ color: BRAND.gold }}>
      {children}
    </p>
  );
}

/** שורות מפתח-ערך: הכותרת מימין, הערך משמאל לה, מיושר לימין. */
export function KeyValues({ rows }: { rows: { label: string; value: ReactNode; strong?: boolean }[] }) {
  return (
    <dl className="grid grid-cols-[24mm_1fr] gap-x-[3mm] gap-y-[1.3mm] text-[9pt] leading-tight">
      {rows.map((row) => (
        <Fragment key={row.label}>
          <dt style={{ color: BRAND.muted }}>{row.label}</dt>
          <dd className={row.strong ? "font-bold" : ""}>{row.value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/**
 * אילו עותקים יוצאים בהדפסה: בפעם הראשונה מקור (ללקוח) + העתק (לתיק).
 * הדפסה חוזרת: שני עותקים מסומנים "העתק", כדי שלא יסתובבו שני מקורות.
 */
export function copyMarks(doc: DeliveryDoc): ("מקור" | "העתק" | "טיוטה")[] {
  // טיוטה שבוטלה לפני שהונפקה: אין לה מקור (בעלים 16.11: "בכניסה רשום מקור במקום טיוטה")
  return noteMarks(doc.status, doc.wasIssued, doc.printed);
}

export function DeliveryLetter({ doc, mark }: { doc: DeliveryDoc; mark: "מקור" | "העתק" | "טיוטה" }) {
  const p = usePlantProfile();
  const cancelled = doc.status === "cancelled";
  // הבעלים 2.12: תעודה שנחתמה בטלפון / בוואטסאפ — השם, הרגע והחתימה בתוך התיבות שלה. לא נחתמה / ביטול קבלה — ריקות
  const signed = signedReceipt(doc);
  const first = doc.lines[0];
  const spec = first?.spec;
  // האריזה מההזמנה — רק בלי פירוט לפי פריט (גם תעודה מלפני 2.11, שנשארת כמו שהייתה)
  const size = doc.lines.some((line) => line.perCarton > 0) ? "" : packLine(spec);
  const phone = doc.phone || spec?.phone || spec?.shipToPhone || "";
  const contact = doc.contact || spec?.shipToContact || spec?.contact || "";
  const tax = doc.taxId || spec?.taxId || "";
  const city = doc.city || spec?.city || spec?.shipToCity || "";
  // בעלים 24.11: הכתובת יכולה להיות בכמה שורות; בשורת "פרטי אספקה" הן מופרדות בפסיק
  const address = doc.shipAddress || spec?.shipAddress || "";
  // מאז 2.11 (בעלים 3.11: "הוספת פרטי אספקה - בשורה למטה"): "לכבוד" הוא הלקוח, ולאן מספקים — בשורה מעל הפריטים. תעודה ישנה נשארת כמו שהודפסה
  const placeLine = doc.lines.some((line) => line.packByLine);
  const supply = placeLine
    ? [spec?.shipToName, addressOneLine(address), spec?.shipToCity && !address.includes(spec.shipToCity) ? spec.shipToCity : "", contact, phone, doc.shipInfo, doc.shipNote].filter((part): part is string => Boolean(part))
    : [[spec?.shipToName, spec?.shipToCity, spec?.shipToContact, spec?.shipToPhone].filter(Boolean).join(" · ") || doc.shipNote].filter(Boolean);
  // מקום האספקה שנבחר: שעות קבלה, תיאום מראש, עם תעודה של הלקוח — לנהג
  const driver = placeLine ? "" : (doc.shipInfo ?? "");
  const total = doc.lines.reduce((sum, line) => sum + Number(line.qty || 0), 0);
  // אותו מספר משטח בשתי שורות = משטח פיזי אחד לשני הפריטים (the owner 1.12): מסומן "משותף" בשתיהן
  const shared = sharedPalletLines(doc.lines);
  const cell = "px-[2mm] py-[1.8mm]";

  return (
    <SheetFrame className="delivery-sheet" strong>
      <Letterhead />
      <DocTitle
        title="תעודת משלוח"
        sub={
          <>
            מס׳ <bdi dir="ltr" className="font-bold">{docLabel(doc.docNo)}</bdi>
          </>
        }
        tag={cancelled ? `מבוטלת · ${mark}` : markLabel(mark, Boolean(doc.reissued))}
        faded={cancelled || mark !== "מקור"}
      />
      {cancelled ? <CancelledStamp doc={doc} /> : null}

      <div className="mt-[6mm] grid grid-cols-[1.25fr_1fr] gap-[5mm]">
        <section className="rounded-[2mm] border-[0.6mm] px-[4.5mm] py-[3.5mm]" style={{ background: BRAND.soft, borderColor: BRAND.line }}>
          <CardLabel>לכבוד</CardLabel>
          <p className="text-[12pt] font-bold leading-tight">{doc.customer}</p>
          <div className="mt-[1.5mm] text-[9.5pt] leading-snug">
            {placeLine ? (
              <>
                {doc.billAddress || address ? <p className="whitespace-pre-line [overflow-wrap:anywhere]">{doc.billAddress || address}</p> : null}
                {doc.billCity || city ? <p>{doc.billCity || city}</p> : null}
                {doc.billPhone ? (
                  <p>
                    <bdi dir="ltr">{doc.billPhone}</bdi>
                  </p>
                ) : null}
              </>
            ) : (
              <>
                {address ? <p className="whitespace-pre-line [overflow-wrap:anywhere]">{address}</p> : null}
                {city ? <p>{city}</p> : null}
                {driver ? <p className="font-bold">{driver}</p> : null}
                {phone || contact ? (
                  <p>
                    {contact ? `${contact} · ` : ""}
                    <bdi dir="ltr">{phone || "—"}</bdi>
                  </p>
                ) : null}
              </>
            )}
            <p className="mt-[1mm]">
              <span style={{ color: BRAND.muted }}>ע.מ. / ח.פ. </span>
              <bdi dir="ltr" className="font-bold">{tax || "—"}</bdi>
            </p>
          </div>
        </section>
        <section className="rounded-[2mm] border-[0.6mm] px-[4.5mm] py-[3.5mm]" style={{ borderColor: BRAND.line }}>
          <CardLabel>פרטי המסמך</CardLabel>
          <KeyValues
            rows={[
              { label: "תאריך", value: heDay(doc.docDate), strong: true },
              // תאריך מוקדם (חודש קודם): שעת ההפקה של היום לא שייכת לתאריך הזה
              { label: "שעה", value: sameDay(doc.createdAt, doc.docDate) ? docClock(doc.createdAt) || "—" : "—" },
              { label: "הזמנה פנימית", value: <bdi dir="ltr">{first?.orderCode || "—"}</bdi> },
              { label: "הזמנת לקוח", value: <bdi dir="ltr">{first?.orderNo || spec?.poRef || "—"}</bdi> },
              { label: "סוכן", value: spec?.salesperson || "—" },
              { label: "מפתח לקוח", value: <bdi dir="ltr">{doc.customerNo || spec?.customerNo || "—"}</bdi> },
            ]}
          />
        </section>
      </div>

      {doc.deliveryMethod === "pickup" ? (
        <p className="mt-[3mm] rounded-[2mm] border-[0.6mm] px-[4.5mm] py-[2mm] text-[9pt] font-bold" style={{ borderColor: BRAND.line }}>
          {doc.lang === "en" ? "Customer pickup at the plant — collected by the customer, no truck delivery" : "איסוף עצמי במפעל — הלקוח אוסף, אין משלוח במשאית"}
          {doc.shipNote ? <span className="font-normal"> · <bdi>{doc.shipNote}</bdi></span> : null}
        </p>
      ) : supply.length ? (
        <p className="mt-[3mm] rounded-[2mm] border-[0.6mm] px-[4.5mm] py-[2mm] text-[9pt]" style={{ borderColor: BRAND.line }}>
          <span className="font-bold">פרטי אספקה: </span>
          {supply.map((part, i) => (
            <Fragment key={part}>
              {i ? " · " : ""}
              <bdi>{part}</bdi>
            </Fragment>
          ))}
        </p>
      ) : null}

      <table className="mt-[6mm] w-full table-fixed border-collapse text-[9.5pt] leading-tight">
        <colgroup>
          <col style={{ width: "9mm" }} />
          <col style={{ width: "30mm" }} />
          <col />
          <col style={{ width: "34mm" }} />
          <col style={{ width: "24mm" }} />
          {placeLine ? <col style={{ width: "18mm" }} /> : null}
        </colgroup>
        <thead>
          <tr className="text-white" style={{ background: BRAND.ink }}>
            <th className={`${cell} text-center font-bold`}>#</th>
            <th className={`${cell} text-right font-bold`}>מק״ט</th>
            <th className={`${cell} text-right font-bold`}>תאור פריט</th>
            <th className={`${cell} text-right font-bold`}>פרטים</th>
            <th className={`${cell} text-center font-bold`}>כמות</th>
            {/* the owner 1.12, M00317/26: "רשום בשמאל את כמות המשטחים לכל שורה" — המשטחים של השורה בלבד, לא סכום */}
            {placeLine ? <th className={`${cell} text-center font-bold`}>משטחים</th> : null}
          </tr>
        </thead>
        <tbody>
          {doc.lines.map((line, index) => (
            <tr key={`${line.jobNo}-${line.itemCode}`} className="border-b-[0.6mm]" style={{ borderColor: BRAND.line, background: index % 2 ? BRAND.soft : "#fff" }}>
              <td className={`${cell} text-center`} style={{ color: BRAND.muted }}>{index + 1}</td>
              <td className={`${cell} truncate font-bold`}>
                <bdi dir="ltr">{line.itemCode}</bdi>
              </td>
              <td className={cell}>
                {line.description}
                <LinePack line={line} shared={shared[index]} countInColumn={placeLine} />
              </td>
              <td className={`${cell} break-words`}>{line.details || line.spec.productKind || ""}</td>
              <td className={`${cell} text-center font-bold`}>{heNum(line.qty)}</td>
              {placeLine ? <td className={`${cell} text-center font-bold`} aria-label="משטחים בשורה">{linePalletCell(line)}</td> : null}
            </tr>
          ))}
        </tbody>
        {/* בעלים 2.11: לא מסכמים כמות בין שורות. תעודה מלפני כן נשארת כמו שהודפסה */}
        {doc.lines.some((line) => line.packByLine) ? null : (
          <tfoot>
            <tr className="border-t-[0.5mm]" style={{ borderColor: BRAND.ink }}>
              <td colSpan={4} className={`${cell} text-left font-bold`}>
                סה״כ כמות
              </td>
              <td className={`${cell} text-center font-bold`}>{heNum(total)}</td>
            </tr>
          </tfoot>
        )}
      </table>
      {size ? (
        <p className="mt-[2mm] text-[9pt]" style={{ color: BRAND.muted }}>
          אריזה: <bdi dir="ltr" className="font-bold text-black">{size}</bdi>
        </p>
      ) : null}
      <PackSummary doc={doc} />

      <div className="flex-1" />

      <SignedBottom code={cancelled ? "" : doc.signCode}>
      <div className="grid grid-cols-3 gap-[6mm] text-[8.5pt]">
        <div>
          <CardLabel>פרטי המקבל</CardLabel>
          <p className="flex items-end gap-[2mm]">
            <span>שם:</span>
            <span className="h-[5mm] min-w-0 flex-1 truncate border-b leading-[5mm]-[0.25mm] border-black" data-signed="name">
              {signed?.name}
            </span>
          </p>
          <p className="mt-[3mm] flex items-end gap-[2mm]">
            <span>תאריך:</span>
            <span className="h-[5mm] min-w-0 flex-1 truncate border-b leading-[5mm]-[0.25mm] border-black" data-signed="at">
              {signed ? <bdi dir="ltr">{signed.at}</bdi> : null}
            </span>
          </p>
        </div>
        <div>
          <CardLabel>חתימת המקבל</CardLabel>
          <div className="flex h-[13mm] items-center justify-center overflow-hidden rounded-[1.5mm] border-[0.3mm] border-dashed p-[0.5mm]" style={{ borderColor: BRAND.muted }}>
            {signed ? <SignatureImage src={signed.image} alt="חתימת המקבל" /> : null}
          </div>
        </div>
        <div>
          <CardLabel>{`בשם ${shortNameHe(p)}`.trim()}</CardLabel>
          <CompanySignature src={p.signatureUrl} />
        </div>
      </div>

      <CocStatement />
      </SignedBottom>
    </SheetFrame>
  );
}

/**
 * ה־QR בפינה השמאלית התחתונה, 26 מ״מ, ליד שורות החתימה וה־C.O.C (בעלים 4.11, סקיצה שאושרה: "מתאים"). על כל עותק.
 * תעודה בלי קוד (מלפני 4.11, או מבוטלת) נשארת בדיוק כמו שהודפסה.
 */
function SignedBottom({ code, children }: { code: string; children: ReactNode }) {
  if (!code) return <>{children}</>;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_29mm] items-end gap-[5mm]">
      <div>{children}</div>
      <NoteQr code={code} caption="סריקה לחתימה" />
    </div>
  );
}

export function NoteQr({ code, caption }: { code: string; caption: string }) {
  const rows = qrRows(signUrl(code));
  const path = rows.map((row, y) => [...row].map((on, x) => (on === "1" ? `M${x} ${y}h1v1h-1z` : "")).join("")).join("");
  return (
    <div className="grid justify-items-center gap-[0.8mm]" aria-label="קוד QR של התעודה">
      <span className="whitespace-nowrap text-[7.5pt] font-bold" style={{ color: BRAND.ink }}>{caption}</span>
      <svg className="block h-[26mm] w-[26mm]" viewBox={`0 0 ${rows.length} ${rows.length}`} shapeRendering="crispEdges" role="img">
        <path d={path} fill="#000" />
      </svg>
      <span dir="ltr" className="text-[7pt] tracking-[.03em]" style={{ fontFamily: "Consolas, 'Courier New', monospace" }}>{code}</span>
    </div>
  );
}

/** צמוד לפריט: "102*320 + 1*230", ומתחת "103 קרטונים · 5 משטחים"; מסריקה של כמה משטחים אפשר כמה שורות פירוט. תעודה מלפני 2.11 — כלום */
function LinePack({ line, shared, countInColumn }: { line: DeliveryDoc["lines"][number]; shared?: boolean; countInColumn?: boolean }) {
  // מספר המשטחים בעמודה משלו (the owner 1.12): כאן רק הקרטונים ומספר משטח שהוקלד
  const counts = packCounts({ ...line, pallets: countInColumn ? 0 : line.pallets, shared }, "he");
  if (!line.packByLine || !counts) return null;
  const rows = line.packSplit ? line.packSplit.split("\n") : [];
  return (
    <span className="block text-[8.5pt] font-bold" aria-label="פירוט קרטונים">
      {rows.map((row) => (
        <span key={row} className="block">
          <bdi dir="ltr">{row}</bdi>
        </span>
      ))}
      {counts}
    </span>
  );
}

/**
 * חתימת החברה: קובץ public/brand/signature.png אם קיים, אחרת קו חתימה.
 * ב־Packing List: החתימה של סוכן א מהחשבונית בחשבשבת (Invoice 10343, בעלים 24.11), public/brand/signature-en.png.
 */
/** חתימת המקבל בתוך התיבה שלה: מוקטנת עד שנכנסת, באותו יחס, ולא יוצאת מהתיבה */
export function SignatureImage({ src, alt }: { src: string; alt: string }) {
  return <img src={src} alt={alt} data-signed="image" className="block h-full max-h-full w-full max-w-full object-contain" />;
}

/** The plant's signature over the line (plant_profile.signature_url / signature_en_url); none set — the line alone */
export function CompanySignature({ src, center }: { src: string; center?: boolean }) {
  return (
    <div className="relative h-[13mm] border-b-[0.25mm] border-black">
      {src ? (
        <img
          src={src}
          alt=""
          className={`absolute inset-0 h-full w-full object-contain ${center ? "object-bottom" : "object-right"}`}
          onError={(e) => {
            e.currentTarget.style.display = "none";
          }}
        />
      ) : null}
    </div>
  );
}

export function CocStatement() {
  return (
    <p
      className="mt-[5mm] rounded-[1.5mm] border-r-[1.4mm] px-[4mm] py-[2.2mm] text-[8.5pt] font-bold leading-snug"
      style={{ background: BRAND.tint, borderColor: BRAND.gold, color: BRAND.ink }}
    >
      C.O.C · הפריטים המסופקים בתעודה זו יוצרו עפ״י המפרטים הישימים, שרטוטים, אישורים ומפרט הלקוח.
    </p>
  );
}

/** תעודה מבוטלת: חותמת אלכסונית על הדף ושורה עם תאריך וסיבה. נשארת קריאה, ברור שאינה בתוקף. */
export function CancelledStamp({ doc }: { doc: DeliveryDoc }) {
  return (
    <>
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 z-10 grid place-items-center"
        style={{ transform: "rotate(-24deg)" }}
      >
        <span className="rounded-[3mm] border-[1.2mm] px-[10mm] py-[3mm] text-[54pt] font-black tracking-wider" style={{ borderColor: "#b42318", color: "#b4231833" }}>
          מבוטלת
        </span>
      </div>
      <p className="mt-[3mm] rounded-[2mm] border-[0.4mm] px-[4mm] py-[2mm] text-[9pt] font-bold" style={{ borderColor: "#b42318", color: "#b42318" }}>
        התעודה בוטלה{doc.cancelledAt ? ` ב־${docDate(doc.cancelledAt)}` : ""}{doc.cancelledBy ? ` ע״י ${doc.cancelledBy}` : ""}
        {doc.cancelReason ? ` · סיבה: ${doc.cancelReason}` : ""}. אינה בתוקף.
      </p>
    </>
  );
}
