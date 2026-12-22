import { memo } from "react";
import type { BoxSticker } from "@/lib/mes/box-api";
import { QR_QUIET, qrRows } from "@/lib/mes/box-qr";
import { heNum } from "@/lib/mes/catalog";
import { stationEn } from "@/lib/mes/rules/doc-lang";
import { barcodeKindOf, customLabelSizes, ean13Bits, ean13Digits, labelCarton, type CustomLabel } from "@/lib/mes/rules/custom-label";
import { code128 } from "@/lib/mes/rules/pallet-sign";

/**
 * תווית מיכל ל־Brother QL-820NWB/QL-800: גליל רציף 62 מ״מ, תווית לרוחב 120×62 מ״מ.
 * שם הלקוח בראש. שורות ממוסגרות עם הכותרת מימין, כמו בתבנית WH_LABEL_TEMPLATE_1.lbx.
 * משמאל QR קצר (קוד המיכל, פקע, מק״ט, כמות — box-qr.ts), ומתחתיו מספר המיכל ותאריך ההדפסה.
 */
export const BoxLabelSheet = memo(function BoxLabelSheet({ boxes }: { boxes: BoxSticker[] }) {
  return (
    <div className="box-sheet">
      {boxes.map((box) => (
        <BoxLabel key={box.id} box={box} />
      ))}
    </div>
  );
});

/** QR קצר של תווית מיכל או שלט משטח: רמה M (qrRows) ו־4 מודולים שוליים */
export function QrCode({ text, label }: { text: string; label: string }) {
  const rows = text ? qrRows(text) : [];
  const quiet = QR_QUIET;
  const size = rows.length;
  return (
    <svg
      viewBox={`${-quiet} ${-quiet} ${size + quiet * 2} ${size + quiet * 2}`}
      className="block h-full w-full"
      shapeRendering="crispEdges"
      role="img"
      aria-label={label}
    >
      <rect x={-quiet} y={-quiet} width={size + quiet * 2} height={size + quiet * 2} fill="#fff" />
      <path
        fill="#000"
        d={rows
          .flatMap((row, y) => [...row].map((bit, x) => (bit === "1" ? `M${x} ${y}h1v1h-1z` : "")))
          .join("")}
      />
    </svg>
  );
}

type CellProps = { label: string; children: React.ReactNode; size?: "lg" | "md" | "sm"; vary?: boolean };

function Cell({ label, children, size = "lg", vary = false }: CellProps) {
  const text = size === "lg" ? "text-[13pt]" : size === "md" ? "text-[9.5pt]" : "text-[8pt]";
  return (
    <div className="flex min-w-0 flex-1 items-stretch">
      <span className="flex w-[10.5mm] shrink-0 items-center justify-center border-l-[0.25mm] border-black text-[8pt] font-bold">{label}</span>
      <span {...(vary ? { "data-vary": true } : {})} className={`flex min-w-0 flex-1 items-center px-[1.4mm] font-bold leading-[1.1] ${text}`}>
        <span className="line-clamp-2 break-words">{children}</span>
      </span>
    </div>
  );
}

const ROW = "flex border-[0.25mm] border-black";
const DIVIDER = <span className="w-[0.25mm] shrink-0 bg-black" />;

/** הכיתוב בתווית בשתי השפות (שפת המסמכים של ההזמנה) */
const BT = {
  he: { box: (n: number, of: number) => `מיכל ${n} מתוך ${of}`, copy: "העתק", job: "פקע", qty: "כמות", item: "מק״ט", description: "תיאור", details: "פרטים", order: "הזמנה", station: "תחנה", qr: "קוד QR", carton: "קרטון" },
  en: { box: (n: number, of: number) => `Box ${n} of ${of}`, copy: "COPY", job: "Job", qty: "Qty", item: "Item", description: "Desc.", details: "LOT", order: "PO", station: "Stn.", qr: "QR code", carton: "Carton" },
} as const;

/**
 * הערכים הקבועים של טופס ההזמנה (ORDER_SOURCES, MATERIALS, VARNISHES, GLUES, PACKS) בתווית באנגלית; ערך שהוקלד ביד — כמו שהוזן.
 * טבלה כאן ולא ספר השפה: הספר נטען רק לעובד שבחר בו, והתווית הולכת לפי שפת ההזמנה.
 */
const SPEC_EN: Record<string, string> = {
  "הזמנת רכש": "Purchase order",
  "אישור לקוח": "Customer approval",
  "הוראה במייל": "Email instruction",
  "בריסטול אמריקאי": "American bristol",
  "בריסטול אמריקאי דו״צ": "American bristol 2-sided",
  "דופלקס גב לבן / מנילה": "Duplex white back / manila",
  "דופלקס גב אפור": "Duplex grey back",
  "דופלקס גב קראפט": "Duplex kraft back",
  בריסטול: "Bristol",
  "בריסטול דו״צ": "Bristol 2-sided",
  כרומו: "Chromo",
  "קרטון גלי לבן": "White corrugated",
  "מדבקה PP": "PP sticker",
  "מדבקה נייר": "Paper sticker",
  "לכה מים": "Water varnish",
  "UV סלקטיבי": "Selective UV",
  מט: "Matte",
  "הדבקה ישרה": "Straight line",
  אוטומטית: "Automatic",
  הקמה: "Erecting",
  "4 פינות": "4 corners",
  "4 פינות עם הקמה": "4 corners + erecting",
  "6 פינות": "6 corners",
  "שני כנפונים": "Two flaps",
  "הדבקת שפה": "Lip gluing",
  "בלי הדבקה": "No gluing",
  "עד 25 בחבילה": "Up to 25 per bundle",
  שרינק: "Shrink wrap",
  ארגז: "Carton",
  שקית: "Bag",
  משטח: "Pallet",
  צרור: "Bundle",
  מעורב: "Mixed",
};

const specEn = (value: string) => SPEC_EN[value] ?? value;

/**
 * שורת הפרטים (specSummary בשרת, נשמרת בעברית ב־orders.details) בתווית באנגלית: חלק חלק — הכיתוב הקבוע והערכים הקבועים.
 * מה שלא מזוהה (כותרת, הערה שהוקלדה, שם הלקוח הסופי) נשאר כמו שהוזן. לתצוגה בלבד; תווית בעברית לא עוברת כאן.
 */
export function detailsEn(details: string): string {
  return details
    .split(" · ")
    .map((part) => {
      const end = /^לקוח סופי: (.+)$/.exec(part);
      if (end) return `End customer: ${end[1]}`;
      const colors = /^הדפסה (.+\/.+)$/.exec(part);
      if (colors) return `Printing ${colors[1]}`;
      const die = /^שטאנץ(?: (.+))?$/.exec(part);
      if (die) return die[1] ? `Die-cut ${die[1]}` : "Die-cut";
      const glue = /^הדבקה: (.+)$/.exec(part);
      if (glue) return `Gluing: ${specEn(glue[1]!)}`;
      const pack = /^אריזה: (.+)$/.exec(part);
      if (pack) return `Packing: ${specEn(pack[1]!)}`;
      const gsm = /^(.*?) ?(\d[\d.]*) גרם$/.exec(part);
      if (gsm) return [specEn(gsm[1]!), `${gsm[2]} gsm`].filter(Boolean).join(" ");
      return specEn(part);
    })
    .join(" · ");
}

/** ברקוד של הלקוח: EAN-13 או Code 128, כ־SVG עם המספר מתחתיו */
export function CustomerBarcode({ value, kind }: { value: string; kind: "ean13" | "code128" }) {
  const bars: { x: number; w: number }[] = [];
  let total = 0;
  if (kind === "ean13") {
    const bits = ean13Bits(value);
    [...bits].forEach((b, i) => b === "1" && bars.push({ x: i + 9, w: 1 }));
    total = bits.length + 18;
  } else {
    let x = 10;
    code128(value).forEach((w, i) => {
      if (i % 2 === 0) bars.push({ x, w });
      x += w;
    });
    total = x + 10;
  }
  const shown = kind === "ean13" ? ean13Digits(value) : value;
  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-end">
      <svg viewBox={`0 0 ${total} 40`} preserveAspectRatio="none" className="block min-h-0 w-full flex-1" shapeRendering="crispEdges" role="img" aria-label={`ברקוד ${shown}`}>
        <rect width={total} height={40} fill="#fff" />
        {bars.map((b, i) => (
          <rect key={i} x={b.x} y={0} width={b.w} height={40} fill="#000" />
        ))}
      </svg>
      <span className="text-[10pt] font-bold leading-tight tracking-[0.12em]" dir="ltr">
        {shown}
      </span>
    </div>
  );
}

/**
 * תווית לפי בקשת הלקוח (בעלים 6.11, rules/custom-label.ts): כותרת גדולה והשורות של הלקוח, בלי שם הלקוח כשביקש.
 * הברקוד: בברירת המחדל הקוד של תווית המיכל הרגילה, באותו מקום ובאותו גודל; או הברקוד של הלקוח למטה.
 * הכמות ו"מיכל N מתוך M" תמיד, כמו בתווית הרגילה. פקע ותאריך בקטן בצד, אלא אם כובו (ואז גם QR קטן למעקב נשאר רק איתם).
 */
function CustomBoxLabel({ box, custom }: { box: BoxSticker; custom: CustomLabel }) {
  const en = box.lang === "en";
  const t = BT[en ? "en" : "he"];
  const regular = custom.barcodeSource === "regular";
  const kind = barcodeKindOf(custom);
  const theirs = custom.barcodeSource === "image" ? Boolean(custom.barcodeImage) : custom.barcodeSource === "number" && Boolean(kind);
  const sizes = customLabelSizes({ title: custom.title, lines: custom.lines.length, hideCustomer: custom.hideCustomer || Boolean(box.noId), regularCode: regular, customerBarcode: theirs, carton: Boolean(labelCarton(custom, box.carton)), en });
  return (
    <article className="box-label relative flex h-[62mm] w-[120mm] gap-[3mm] overflow-hidden bg-white px-[2.5mm] py-[2.5mm] text-black" style={{ fontFamily: "Arial, 'Segoe UI', sans-serif" }} dir="ltr">
      <div className={`flex ${regular ? "w-[36mm]" : "w-[26mm]"} shrink-0 flex-col items-center`}>
        {regular || custom.showOurs ? (
          <div data-vary className={regular ? "h-[36mm] w-[36mm]" : "h-[22mm] w-[22mm]"}>
            <QrCode text={box.qr} label={t.qr} />
          </div>
        ) : null}
        <p data-vary className={`${regular || custom.showOurs ? "mt-[1mm]" : "mt-auto"} w-full text-center ${regular ? "text-[12pt]" : "text-[10.5pt]"} font-bold leading-tight`} dir={en ? "ltr" : "rtl"}>
          {t.box(box.boxNo, box.boxCount)}
        </p>
        {custom.showOurs ? (
          <>
            <p className="mt-auto w-full text-center text-[8pt] font-bold leading-tight" dir="ltr">
              {t.job} {box.woNo}
            </p>
            <p data-vary className="w-full text-center text-[8pt] font-bold" dir="ltr">
              {box.printedAt || box.date}
            </p>
          </>
        ) : null}
        {box.reprint ? <p className="mt-[0.5mm] rounded-[1mm] border-[0.4mm] border-black px-[1.5mm] text-[8pt] font-black leading-tight">{t.copy}</p> : null}
      </div>
      {/* העמודה בכיוון שפת התווית, וכל שורה של הלקוח בסדר שלה (עברית ואנגלית באותה תווית) — כולן מיושרות לאותו צד */}
      <div className={`flex min-w-0 flex-1 flex-col gap-[1mm] ${en ? "text-left" : "text-right"}`} dir={en ? "ltr" : "rtl"}>
        {!custom.hideCustomer && !box.noId ? <p className="truncate border-b-[0.6mm] border-black pb-[0.6mm] text-[13pt] font-black leading-tight [unicode-bidi:plaintext]">{box.customer}</p> : null}
        {custom.title ? <p data-label-title className="line-clamp-2 break-words font-black leading-[1.05] [unicode-bidi:plaintext]" style={{ fontSize: `${sizes.titlePt}pt` }}>{custom.title}</p> : null}
        {custom.lines.map((line, i) => (
          <p key={i} className="truncate text-[11.5pt] font-bold leading-tight [unicode-bidi:plaintext]">
            {line}
          </p>
        ))}
        <p className="flex flex-wrap items-baseline gap-x-[4mm] leading-tight">
          <span data-vary data-label-qty className="whitespace-nowrap font-black" style={{ fontSize: `${sizes.qtyPt}pt` }}>
            {t.qty}: <bdi dir="ltr">{heNum(box.qty)}</bdi>
          </span>
          {labelCarton(custom, box.carton) ? (
            <span className="text-[11.5pt] font-bold">
              {t.carton}: <bdi>{labelCarton(custom, box.carton)}</bdi>
            </span>
          ) : null}
        </p>
        {theirs ? (
          <div className="mt-auto h-[17mm] min-h-0 w-full">
            {custom.barcodeSource === "image" ? <img src={custom.barcodeImage} alt="ברקוד הלקוח" className="h-full w-full object-contain" /> : <CustomerBarcode value={custom.barcode} kind={kind as "ean13" | "code128"} />}
          </div>
        ) : null}
      </div>
    </article>
  );
}

function BoxLabel({ box }: { box: BoxSticker }) {
  if (box.custom) return <CustomBoxLabel box={box} custom={box.custom} />;
  const en = box.lang === "en";
  const t = BT[en ? "en" : "he"];
  return (
    <article
      className="box-label relative flex h-[62mm] w-[120mm] gap-[3mm] overflow-hidden bg-white px-[2.5mm] py-[2.5mm] text-black"
      style={{ fontFamily: "Arial, 'Segoe UI', sans-serif" }}
      dir="ltr"
    >
      {/* צד שמאל: QR, מספר המיכל ותאריך ההדפסה */}
      <div className="flex w-[36mm] shrink-0 flex-col items-center">
        {/* data-vary: מה שמשתנה בין תוויות באותה מנה, בלי לשנות את הגודל (label-raster.ts) */}
        <div data-vary className="h-[36mm] w-[36mm]">
          <QrCode text={box.qr} label={t.qr} />
        </div>
        <p data-vary className="mt-auto w-full text-center text-[12pt] font-bold leading-tight" dir={en ? "ltr" : "rtl"}>
          {t.box(box.boxNo, box.boxCount)}
        </p>
        <p data-vary className="mt-[1mm] w-full text-center text-[8pt] font-bold" dir="ltr">
          {box.printedAt || box.date}
        </p>
        {/* הדפסה חוזרת: אותה תווית, מסומנת כעותק */}
        {box.reprint ? <p className="mt-[0.5mm] rounded-[1mm] border-[0.4mm] border-black px-[1.5mm] text-[8pt] font-black leading-tight">{t.copy}</p> : null}
      </div>

      {/* צד ימין: לקוח בראש, ואחריו השורות של התבנית */}
      <div className="flex min-w-0 flex-1 flex-col gap-[1mm]" dir={en ? "ltr" : "rtl"} lang={en ? "en" : "he"}>
        {box.noId ? null : <p className="truncate border-b-[0.6mm] border-black pb-[0.6mm] text-[15pt] font-black leading-tight">{box.customer}</p>}
        <div className={`${ROW} h-[8mm]`}>
          <Cell label={t.job}>
            <bdi dir="ltr">{box.woNo}</bdi>
          </Cell>
          {DIVIDER}
          <Cell label={t.qty} vary>
            {heNum(box.qty)}
          </Cell>
        </div>
        <div className={`${ROW} h-[8mm]`}>
          <Cell label={t.item}>
            <bdi dir="ltr">{box.itemCode}</bdi>
          </Cell>
        </div>
        <div className={`${ROW} h-[9mm]`}>
          <Cell label={t.description} size="md">
            {box.description}
          </Cell>
        </div>
        <div className={`${ROW} h-[9mm]`}>
          <Cell label={t.details} size="sm">
            {(en ? detailsEn(box.details) : box.details) || "—"}
          </Cell>
        </div>
        <div className={`${ROW} h-[7mm]`}>
          <Cell label={t.order} size="md">
            <bdi dir="ltr">{box.orderNo}</bdi>
          </Cell>
          {DIVIDER}
          <Cell label={t.station} size="md">
            {en ? stationEn(box.center) : box.center}
          </Cell>
        </div>
      </div>
    </article>
  );
}
