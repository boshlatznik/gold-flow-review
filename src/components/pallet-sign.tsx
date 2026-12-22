/**
 * שלט משטח — מקור אחד לעיצוב, בשני גדלים:
 * • דף A4 (class "pallet-sign-page") למדפסת משרדית שמותקנת במחשב של הסוכן, דרך sheetsToPng.
 *   כמו בתבנית הישנה (TemplateV02): רצועת קיפול בראש הדף (מקפלים ומכניסים למשטח), ואחריה השלט.
 *   סקיצה שאושרה (משתמש, 20.10.2026): למעלה הלוגו (בצד ההתחלה) ומספר המשטח, בלי כותרת ובלי תאריך; הלקוח; תיבה גדולה —
 *   הכמות והפק״ע (מחולקת באמצע); מק״ט, הזמנה, תיאור, LOT; מתחנה / יעד עם המכונה (כשידועה), תאריך ושעה, העובד;
 *   ובתחתית QR + Code 128.
 *   שלט למשלוח — מהתחנה האחרונה, שמעבירה ל"ממתין למשלוח" (משם יוצאות התעודות): ענייני ומייצג — בלי תחנות, מכונה,
 *   שעה ועובד; ליד הכמות הקרטונים ויח׳ בקרטון; הפק״ע קטן ותאריך הייצור.
 *   באנגלית — כששפת המסמכים של ההזמנה אנגלית (rules/doc-lang): אותו סידור, משמאל לימין.
 *   withLogo=false: בלי לוגו ובלי פרטי אות הזהב (גם לא בברקוד). hide "logo" / "company" (בעלים 25.11) — כל אחד לבד, לכל ההזמנה.
 *   hide (בעלים 15.11, "השלט יהיה מודולרי"): לקוח, הזמנה, מק״ט, תיאור ופרטים שלא מודפסים — המקום שלהם נשאר ריק, כך שהשלט
 *   לא זז, וגם ב־QR הם לא נכנסים.
 * • תווית 120×62 מ״מ (class "pallet-sign") למדפסת מדבקות Brother QL, דרך labelsToRaster.
 */
import { QrCode } from "@/components/box-label";
import { heNum } from "@/lib/mes/catalog";
import type { MixedRow, PalletLabel } from "@/lib/mes/pallet-api";
import { mixedPages } from "@/lib/mes/rules/mixed-pallet";
import { fmtDate, fmtTime } from "@/lib/mes/rules/dates";
import { stationEn, type DocLang } from "@/lib/mes/rules/doc-lang";
import { signScanCode } from "@/lib/mes/rules/scan-code";
import { code128, destStation, palletBarcode, signBranded, signQrText, signShowsLogo, type SignData, type SignField } from "@/lib/mes/rules/pallet-sign";
import { flowUrl } from "@/lib/mes/rules/flow";
import { SIGN_FONT } from "@/lib/mes/sign-font";
import { usePlantProfile } from "@/lib/mes/plant-profile-context";
import { docLine, shortNameEn, signContactHe, type PlantDocProfile } from "@/lib/mes/rules/plant-profile";
import { cartonsSplit, type CartonCount } from "@/lib/mes/rules/carton-count";

/** השלט: המשטח, ובתחנה סופית — הקרטונים (מחושבים, אחרי תיקון של העובד) */
export type SignSlip = PalletLabel & { cartons?: CartonCount | null };

/** "11 קרטונים × 100 = 1,050 (אחרון 50)" */
export function cartonsText(c: CartonCount): string {
  return `קרטונים ${cartonsSplit(c)} = ${heNum(c.total)}`;
}

/** שורת המפעל בתחתית השלט, מ־plant_profile (rules/plant-profile.ts). השם האנגלי — כמו ב־Packing List */
function companyOf(p: PlantDocProfile, lang: DocLang): { name: string; address: string; contact: string } {
  return lang === "en"
    ? { name: p.nameEn, address: docLine(p, "sign.address_en"), contact: docLine(p, "sign.contact_en") }
    : { name: p.nameHe, address: docLine(p, "sign.address_he"), contact: signContactHe(p) };
}

/** הכיתוב בשלט בשתי השפות */
const T = {
  he: {
    fold: "▲ אזור קיפול — מקפלים לאורך הקו ומכניסים למשטח ▲",
    pallet: "משטח",
    wholeJob: "כל הפקע",
    copy: "העתק",
    customer: "לקוח",
    qty: "כמות במשטח",
    job: "פק״ע",
    cartons: "קרטונים",
    perCarton: "יח׳ בקרטון",
    lastCarton: "אחרון",
    total: "סה״כ",
    item: "מק״ט",
    order: "מס׳ הזמנה",
    customerPo: "הזמנת לקוח",
    description: "תיאור",
    lot: "פרטים (LOT)",
    from: "מתחנה",
    to: "יעד",
    when: "תאריך ושעה",
    worker: "עובד",
    made: "תאריך ייצור",
    barcodes: "ברקודים",
    barcode: "ברקוד",
    qr: "קוד QR",
    mixed: "משטח מעורב",
    mixedTotal: "סה״כ יח׳",
    mixedTypes: "סוגים",
    mixedComb: "פקע מאוחדת",
    mixedItem: "מק״ט · תיאור",
    mixedLot: "פרטים",
    mixedOrder: "הזמנה",
    mixedSub: "תת־פקע",
    mixedQty: "כמות",
    page: (p: number, n: number) => `דף ${p} מתוך ${n}`,
    more: (n: number) => `עוד ${n} סוגים בדף הבא`,
    cont: (a: number, b: number, n: number, total: string) => `המשך: סוגים ${a}–${b} מתוך ${n} · סה״כ במשטח ${total} יח׳`,
  },
  en: {
    fold: "▼ Fold here — fold along the line and insert into the pallet ▼",
    pallet: "Pallet",
    wholeJob: "Whole job",
    copy: "COPY",
    customer: "Customer",
    qty: "Qty on pallet",
    job: "Job No.",
    cartons: "Cartons",
    perCarton: "Pcs / carton",
    lastCarton: "last",
    total: "total",
    item: "Item code",
    order: "Order No.",
    customerPo: "Customer PO",
    description: "Description",
    lot: "Details (LOT)",
    from: "From",
    to: "To",
    when: "Date & time",
    worker: "Operator",
    made: "Production date",
    barcodes: "Barcodes",
    barcode: "Barcode",
    qr: "QR code",
    mixed: "Mixed pallet",
    mixedTotal: "Total pcs",
    mixedTypes: "Items",
    mixedComb: "Combined job",
    mixedItem: "Item · description",
    mixedLot: "Details",
    mixedOrder: "Order",
    mixedSub: "Sub-job",
    mixedQty: "Qty",
    page: (p: number, n: number) => `Page ${p} of ${n}`,
    more: (n: number) => `${n} more items on the next page`,
    cont: (a: number, b: number, n: number, total: string) => `Continued: items ${a}–${b} of ${n} · pallet total ${total} pcs`,
  },
} as const;

/** מספר פקע עם אות עברית ("241102/מ1"): סימן כיוון בין האות לספרה, כדי שיוצג בסדר הנכון */
const ltrNo = (v: string) => v.replace(/([֐-׿])(\d)/g, "$1‎$2");

/** הפקע של המשטח עצמו — התת־פק״ע שהוא הולך אליה (245353/5); משטח למחסן (בלי תת־פק״ע) — הפקע שממנה יצא */
export function signJobNo(slip: Pick<PalletLabel, "woNo" | "destWoNo">): string {
  return slip.destWoNo || slip.woNo;
}

/**
 * שלט למשלוח: המשטח יוצא מהתחנה האחרונה אל "ממתין למשלוח" / המחסן (משתמש, 20.10.2026: "ממתין למשלוח היא התחנה שממנה
 * מוציאים את התעודות — התחנה האחרונה"). שלט פקע (קדם־דפוס) — תמיד בתהליך.
 */
export function shippingSign(slip: Pick<PalletLabel, "toCenter" | "kind" | "fromCenterId">): boolean {
  return (slip.kind !== "job" || slip.fromCenterId === "die") && Boolean(slip.toCenter.trim()) && !destStation(slip.toCenter);
}

/**
 * מה ה־QR והברקוד נושאים: פקע רגילה — מספרה; פקע מאוחדת — הקוד הקצר של האיחוד (COMB/0071[/1]) ולא מחרוזת החברים
 * (ארוכה, תלויה בסדר, ו־"+" שבר סריקה). החברים נשארים כטקסט בשלט. שלטים ישנים עם המחרוזת — עדיין נפתחים.
 */
export const signCode = (slip: Pick<PalletLabel, "woNo" | "destWoNo" | "combCode"> & { kind?: string }): string =>
  palletBarcode(signScanCode(signJobNo(slip), slip.combCode, slip.kind === "mixed"));

/** מספר המשטח בשלט. שלט של בן שיצא מהשטאנץ הוא על התת־פק״ע שלו: 192722/1 הוא משטח 1, לא "כל הפקע" */
function signPalletNo(slip: Pick<PalletLabel, "palletNo" | "shipNo" | "woNo" | "destWoNo">): string {
  return slip.shipNo || slip.palletNo || /\/מ?(\d+)$/.exec(signJobNo(slip))?.[1] || "";
}

/** תאריך בשלט: 20.10.2026 בעברית, 20/10/2026 באנגלית */
const dateOf = (iso: string, lang: DocLang) => (lang === "en" ? fmtDate(iso).replace(/\./g, "/") : fmtDate(iso));

/** תחנה · מכונה (באנגלית — שם התחנה באנגלית) */
function stationText(name: string, machine: string, lang: DocLang): string {
  const station = lang === "en" ? stationEn(name) : name;
  return [station, machine].filter(Boolean).join(" · ");
}

/**
 * מה ב־QR: בשלט עם הלוגו — הכתובת של מסלול המשטח באתר (בעלים 29.10: "שיוביל לתצוגה של מן flow… מה שעברה הפקע"); קצרה,
 * גרסה 3–4, ולכן גם ריבוע קטן נסרק. בשלט בלי הלוגו — הטקסט הקצר (signQrText), בלי כתובת שמזהה אותנו.
 */
function signQr(slip: SignSlip): string {
  // משטח מעורב בלי לוגו: הקוד עצמו (סריקה בתחנה מוצאת את המשטח ומציגה את הסוגים), בלי כתובת שמזהה אותנו
  if (slip.mixed?.length && !signBranded(slip)) return signCode(slip);
  if (!signBranded(slip)) return signQrText(signData(slip));
  const origin = typeof window === "undefined" ? "https://gold-mes.vercel.app" : window.location.origin;
  return flowUrl(origin, { code: signCode(slip) });
}

/** שדה שמודפס בשלט: הערך, או ריק כשהוסר (hide) */
function shown(slip: SignSlip, field: SignField, value: string): string {
  return slip.hide?.includes(field) ? "" : value;
}
const off = (slip: SignSlip, field: SignField) => Boolean(slip.hide?.includes(field));

function signData(slip: SignSlip): SignData {
  return {
    woNo: slip.woNo,
    palletNo: signPalletNo(slip),
    qty: slip.qty,
    customer: shown(slip, "customer", slip.customer),
    itemCode: shown(slip, "itemCode", slip.itemCode),
    orderNo: shown(slip, "orderNo", slip.orderNo),
    description: shown(slip, "description", slip.description),
    lot: shown(slip, "lot", slip.lot),
    dest: [slip.destWoNo, destStation(slip.toCenter)].filter(Boolean).join(" · ") || slip.toCenter,
    from: slip.fromCenter,
    date: fmtDate(slip.createdAt),
    cartons: slip.cartons ? cartonsText(slip.cartons) : "",
  };
}

/** Code 128 כ־SVG: קווים שחורים לפי רוחבי המודולים, עם שוליים שקטים */
function Barcode({ text, label, className }: { text: string; label: string; className?: string }) {
  const widths = code128(text);
  const quiet = 10;
  const total = widths.reduce((a, b) => a + b, 0) + quiet * 2;
  let x = quiet;
  const bars: { x: number; w: number }[] = [];
  widths.forEach((w, i) => {
    if (i % 2 === 0) bars.push({ x, w });
    x += w;
  });
  return (
    <svg viewBox={`0 0 ${total} 50`} preserveAspectRatio="none" className={className} shapeRendering="crispEdges" role="img" aria-label={`${label} ${text}`}>
      <rect width={total} height={50} fill="#fff" />
      {bars.map((b, i) => (
        <rect key={i} x={b.x} y={0} width={b.w} height={50} fill="#000" />
      ))}
    </svg>
  );
}

/** small — שורה נמוכה (14 מ״מ): הכותרת והערך בשורה אחת. hidden: שדה שהוסר מהשלט — המקום נשאר, ריק */
function Cell({ k, children, className = "", small = false, hidden = false }: { k: string; children: React.ReactNode; className?: string; small?: boolean; hidden?: boolean }) {
  if (hidden) return <div className={className.replace(/text-\S+|border\S*/g, "")} aria-hidden />;
  return (
    <div className={`flex min-w-0 ${small ? "items-center gap-[2.5mm]" : "flex-col justify-center"} overflow-hidden rounded-[1.5mm] border-[0.5mm] border-black px-[3mm] py-[1.5mm] ${className}`}>
      <span className={`${small ? "shrink-0 text-[10pt]" : "text-[11.5pt]"} font-bold leading-none text-[#333]`}>{k}</span>
      <span className={`${small ? "" : "mt-[1mm]"} min-w-0 break-words font-black leading-[1.1]`}>{children}</span>
    </div>
  );
}

/** תיבה בתוך התיבה הגדולה (כמות / פק״ע / קרטונים) */
/** כותרת תיבת הקרטונים בדף A4: "קרטונים · 4×100 - 1×50" (קרטון אחרון חלקי), והסה״כ כשהוא לא כמות המשטח */
function CartonsKey({ t, slip }: { t: { cartons: string; total: string }; slip: SignSlip }) {
  const c = slip.cartons!;
  return (
    <>
      {t.cartons}
      {c.last ? (
        <>
          {" · "}
          <bdi dir="ltr">{cartonsSplit(c)}</bdi>
        </>
      ) : null}
      {c.total !== slip.qty ? ` · ${t.total} ${heNum(c.total)}` : null}
    </>
  );
}

function Big({ k, children, size }: { k: React.ReactNode; children: React.ReactNode; size: string }) {
  return (
    <div className="flex min-w-0 flex-col justify-center px-[4mm]">
      <span className="text-[13pt] font-bold leading-none">{k}</span>
      <span className={`${size} min-w-0 truncate font-black leading-none`}>{children}</span>
    </div>
  );
}

/** דף A4. brand — שם מפעל אחר במקום הלוגו (שלט לדוגמה במפעל ניסיון), עם תווית ("דוגמה") */
export function PalletSignPage({ slip, copy, brand }: { slip: SignSlip; copy: boolean; brand?: { name: string; tag?: string } }) {
  return slip.mixed?.length ? <MixedSignPages slip={slip} copy={copy} /> : <OneSignPage slip={slip} copy={copy} brand={brand} />;
}

function OneSignPage({ slip, copy, brand }: { slip: SignSlip; copy: boolean; brand?: { name: string; tag?: string } }) {
  const lang: DocLang = slip.lang === "en" ? "en" : "he";
  const t = T[lang];
  const logo = signShowsLogo(slip);
  // שורת אות הזהב והכתובת ב־QR (בעלים 25.11: אפשר להוריד כל אחד מהם לבד)
  const branded = signBranded(slip);
  const jobNo = ltrNo(signJobNo(slip));
  const shipping = shippingSign(slip);
  const plant = usePlantProfile();
  const company = companyOf(plant, lang);
  const toName = destStation(slip.toCenter) || slip.toCenter || "—";
  // כתובת (עם הלוגו) — 26 מ״מ מספיקים (0.6 מ״מ למודול); הטקסט (בלי לוגו) נשאר 30 — לא פחות מ־0.5 מ״מ למודול
  const qr = (
    <div className={`${branded ? "h-[26mm] w-[26mm]" : "h-[30mm] w-[30mm]"} shrink-0`}>
      <QrCode text={signQr(slip)} label={t.qr} />
    </div>
  );
  return (
    <article
      className="pallet-sign-page flex h-[297mm] w-[210mm] flex-col bg-white text-black"
      dir={lang === "en" ? "ltr" : "rtl"}
      lang={lang}
      data-sign={shipping ? "shipping" : "process"}
      style={{ fontFamily: SIGN_FONT }}
    >
      {/* רצועת קיפול: מקפלים לאורך הקו ומכניסים למשטח. 34 מ״מ (היה 20 — בעלים 29.10: "איזור מעל קו הקיפול אינו מספיק") */}
      <div className="flex h-[34mm] shrink-0 items-end justify-center border-b-[0.6mm] border-dashed border-black bg-[#f2f2f2] px-[8mm] pb-[2mm] text-[9pt] font-bold text-[#555]">
        <span>{t.fold}</span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-[3.5mm] px-[8mm] pb-[6mm] pt-[5mm]">
        {/* שורה עליונה: הלוגו בצד ההתחלה (ימין בעברית), מספר המשטח בצד השני; בלי כותרת ובלי תאריך */}
        {/* הלוגו גדול (בעלים 29.10: "הלוגו הרבה יותר משמעותי"): 26 מ״מ גובה, עד 110 רוחב (היה 18 × 60) */}
        <header className="flex h-[34mm] shrink-0 items-center gap-[4mm] border-b-[0.8mm] border-black pb-[3mm]">
          {logo && plant.logoUrl ? <img src={plant.logoUrl} alt={shortNameEn(plant)} className="h-[26mm] w-auto max-w-[110mm] shrink-0 object-contain" /> : null}
          {brand ? <span className="min-w-0 truncate text-[20pt] font-black leading-tight">{brand.name}</span> : null}
          <div className="flex-1" />
          {brand?.tag ? <span className="rounded-[1mm] border-[0.6mm] border-black px-[2mm] text-[11pt] font-black">{brand.tag}</span> : null}
          {copy ? <span className="rounded-[1mm] border-[0.6mm] border-black px-[2mm] text-[11pt] font-black">{t.copy}</span> : null}
          <div className="flex h-full shrink-0 flex-col items-center justify-center rounded-[2mm] border-[0.8mm] border-black px-[5mm]" aria-label={t.pallet}>
            <span className="text-[11pt] font-bold leading-none">{t.pallet}</span>
            <span className={`${signPalletNo(slip) ? "text-[36pt]" : "text-[16pt]"} font-black leading-none`}>{signPalletNo(slip) || t.wholeJob}</span>
          </div>
        </header>

        {off(slip, "customer") ? (
          <div className="h-[18mm] shrink-0" aria-hidden />
        ) : (
          <div className="flex h-[18mm] shrink-0 items-center gap-[4mm] border-b-[0.5mm] border-black">
            <span className="text-[13pt] font-bold">{t.customer}</span>
            <span className="min-w-0 truncate text-[28pt] font-black leading-tight">{slip.customer}</span>
          </div>
        )}

        {shipping ? (
          /* למשלוח: הכמות, ולידה הקרטונים ויח׳ בקרטון */
          <div className={`grid h-[32mm] shrink-0 rounded-[2mm] border-[2mm] border-black ${slip.cartons ? "grid-cols-[1.2fr_1fr_1fr] [&>*+*]:border-s-[1mm] [&>*+*]:border-black" : "grid-cols-1"}`} aria-label={t.qty}>
            <Big k={t.qty} size="text-[40pt]">
              {heNum(slip.qty)}
            </Big>
            {slip.cartons ? (
              <>
                <Big k={<CartonsKey t={t} slip={slip} />} size="text-[30pt]">
                  {heNum(slip.cartons.cartons)}
                </Big>
                <Big k={t.perCarton} size="text-[30pt]">
                  {heNum(slip.cartons.perCarton)}
                </Big>
              </>
            ) : null}
          </div>
        ) : (
          /* בתהליך: הכמות והפק״ע — תיבה אחת מחולקת באמצע; תחנה שמדפיסה תוויות מיכל — גם הקרטונים ויח׳ בקרטון */
          <div
            className={`grid h-[32mm] shrink-0 rounded-[2mm] border-[2mm] border-black [&>*+*]:border-s-[1mm] [&>*+*]:border-black ${slip.cartons ? "grid-cols-[1.1fr_0.8fr_0.8fr_1.3fr]" : "grid-cols-2"}`}
            aria-label={`${t.qty} · ${t.job}`}
          >
            <Big k={t.qty} size={slip.cartons ? "text-[32pt]" : "text-[40pt]"}>
              {heNum(slip.qty)}
            </Big>
            {slip.cartons ? (
              <>
                <Big k={<CartonsKey t={t} slip={slip} />} size="text-[26pt]">
                  {heNum(slip.cartons.cartons)}
                </Big>
                <Big k={t.perCarton} size="text-[26pt]">
                  {heNum(slip.cartons.perCarton)}
                </Big>
              </>
            ) : null}
            <Big k={t.job} size={slip.cartons ? "text-[24pt] tracking-tight" : "text-[34pt] tracking-tight"}>
              <bdi dir="ltr">{jobNo}</bdi>
            </Big>
          </div>
        )}

        {/* מזהים ופרטים — גובה קבוע לכל שורה, שום דבר לא עולה על השכן */}
        <div className={`grid shrink-0 grid-cols-2 gap-[2.5mm] ${shipping ? "grid-rows-[22mm_24mm_21mm_14mm]" : "grid-rows-[20mm_22mm_17mm_21mm_14mm]"}`}>
          <Cell k={t.item} className={shipping ? "text-[24pt]" : "text-[22pt]"} hidden={off(slip, "itemCode")}>
            <bdi dir="ltr" className="line-clamp-1">
              {slip.itemCode || "—"}
            </bdi>
          </Cell>
          <Cell k={shipping ? t.customerPo : t.order} className={shipping ? "text-[24pt]" : "text-[22pt]"} hidden={off(slip, "orderNo")}>
            <bdi dir="ltr" className="line-clamp-1">
              {slip.orderNo || "—"}
            </bdi>
          </Cell>
          <Cell k={t.description} className={`col-span-2 ${shipping ? "text-[22pt]" : "text-[20pt]"}`} hidden={off(slip, "description")}>
            <span className="line-clamp-2">{slip.description || "—"}</span>
          </Cell>
          <Cell k={t.lot} className={`col-span-2 text-[18pt] ${slip.lot ? "border-[0.9mm]" : ""}`} hidden={off(slip, "lot")}>
            <span className="line-clamp-2">{slip.lot || "—"}</span>
          </Cell>
          {shipping ? (
            <>
              {/* הפק״ע ותאריך הייצור — קטנים (בעלים 29.10) */}
              <Cell k={t.job} className="text-[13pt]" small>
                <bdi dir="ltr" className="line-clamp-1">
                  {jobNo}
                </bdi>
              </Cell>
              <Cell k={t.made} className="text-[13pt]" small>
                <span className="line-clamp-1">{dateOf(slip.createdAt, lang)}</span>
              </Cell>
            </>
          ) : (
            <>
              <Cell k={t.from} className="text-[17pt]">
                <span className="line-clamp-1">{stationText(slip.fromCenter, slip.machineName, lang) || "—"}</span>
              </Cell>
              <Cell k={t.to} className="text-[17pt]">
                <span className="line-clamp-1">{stationText(toName, slip.destMachine, lang) || "—"}</span>
              </Cell>
              <Cell k={t.when} className="text-[13pt]" small>
                <span className="line-clamp-1">
                  {dateOf(slip.createdAt, lang)} · {fmtTime(slip.createdAt)}
                </span>
              </Cell>
              <Cell k={t.worker} className="text-[13pt]" small>
                <span className="line-clamp-1">{slip.operatorName || "—"}</span>
              </Cell>
            </>
          )}
        </div>

        {/* ברקודים בתחתית: QR קטן עם כל הנתונים, Code 128 של המשטח (התת־פק״ע שהוא הולך אליה) — לסריקה בתחנה הבאה ובמחסן */}
        {/* קטנים יותר (בעלים 29.10): QR 26 (היה 32), Code 128 בגובה 16 ועד 110 רוחב (היה 24 × כל השורה) */}
        <div className={`mt-auto flex ${branded ? "h-[30mm]" : "h-[34mm]"} shrink-0 items-end justify-between gap-[6mm] border-t-[0.8mm] border-black pt-[3mm]`} aria-label={t.barcodes}>
          {lang === "he" ? qr : null}
          <Barcode text={signCode(slip)} label={t.barcode} className="h-[16mm] w-[110mm] min-w-0" />
          {lang === "en" ? qr : null}
        </div>

        {branded ? (
          <footer className="shrink-0 border-t-[0.4mm] border-black pt-[2mm] text-center leading-tight">
            <p className="text-[13pt] font-black">{company.name}</p>
            <p className="text-[9.5pt] font-bold">{company.address}</p>
            <p className="text-[9.5pt] font-bold" dir="ltr">
              {company.contact}
            </p>
          </footer>
        ) : null}
      </div>
    </article>
  );
}

/**
 * שלט משטח מעורב (הבעלים 13.12, סקיצה 1 עם התיקונים שלו): הלוגו, "משטח מעורב" ומספר המשטח; תיבה — סה״כ יח׳, סוגים, הפקע המאוחדת;
 * טבלה — מק״ט · תיאור, פרטים, הזמנה, תת־פקע, כמות (בלי לקוח); מתחנה / אל / מתי / עובד; ברקוד אחד. מה שלא נכנס בדף הראשון
 * עובר לדפי המשך עם אותו מספר משטח ואותו ברקוד (mixedPages). כל דף הוא "pallet-sign-page", כך שההדפסה שולחת את כולם.
 */
function MixedSignPages({ slip, copy }: { slip: SignSlip; copy: boolean }) {
  const lang: DocLang = slip.lang === "en" ? "en" : "he";
  const t = T[lang];
  const rows = slip.mixed ?? [];
  const pages = mixedPages(rows);
  const logo = signShowsLogo(slip);
  const branded = signBranded(slip);
  const plant = usePlantProfile();
  const company = companyOf(plant, lang);
  const toName = destStation(slip.toCenter) || slip.toCenter || "—";
  const total = heNum(rows.reduce((sum, r) => sum + r.qty, 0));
  const code = signCode(slip);
  const hidden = (r: MixedRow, f: SignField) => r.hide.includes(f);
  let at = 0;
  return (
    <>
      {pages.map((part, p) => {
        const first = at;
        at += part.length;
        return (
          <article
            key={p}
            className="pallet-sign-page flex h-[297mm] w-[210mm] flex-col bg-white text-black"
            dir={lang === "en" ? "ltr" : "rtl"}
            lang={lang}
            data-sign="mixed"
            style={{ fontFamily: SIGN_FONT }}
          >
            <div className="flex h-[34mm] shrink-0 items-end justify-center border-b-[0.6mm] border-dashed border-black bg-[#f2f2f2] px-[8mm] pb-[2mm] text-[9pt] font-bold text-[#555]">
              <span>{t.fold}</span>
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-[3mm] px-[8mm] pb-[5mm] pt-[4mm]">
              <header className="flex h-[30mm] shrink-0 items-center gap-[4mm] border-b-[0.8mm] border-black pb-[3mm]">
                {logo && plant.logoUrl ? <img src={plant.logoUrl} alt={shortNameEn(plant)} className="h-[20mm] w-auto max-w-[80mm] shrink-0 object-contain" /> : null}
                <span className="min-w-0 flex-1 truncate text-center text-[24pt] font-black leading-tight">{t.mixed}</span>
                {pages.length > 1 ? <span className="shrink-0 rounded-[1mm] border-[0.6mm] border-black px-[2mm] text-[11pt] font-black">{t.page(p + 1, pages.length)}</span> : null}
                {copy ? <span className="shrink-0 rounded-[1mm] border-[0.6mm] border-black px-[2mm] text-[11pt] font-black">{t.copy}</span> : null}
                <div className="flex h-full shrink-0 flex-col items-center justify-center rounded-[2mm] border-[0.8mm] border-black px-[5mm]" aria-label={t.pallet}>
                  <span className="text-[11pt] font-bold leading-none">{t.pallet}</span>
                  <span className="text-[34pt] font-black leading-none">{signPalletNo(slip)}</span>
                </div>
              </header>

              {p === 0 ? (
                <div className="grid h-[27mm] shrink-0 grid-cols-[1fr_0.6fr_1.3fr] rounded-[2mm] border-[2mm] border-black [&>*+*]:border-s-[1mm] [&>*+*]:border-black">
                  <Big k={t.mixedTotal} size="text-[32pt]">
                    {total}
                  </Big>
                  <Big k={t.mixedTypes} size="text-[32pt]">
                    {heNum(rows.length)}
                  </Big>
                  <Big k={t.mixedComb} size="text-[22pt] tracking-tight">
                    <bdi dir="ltr">{slip.combCode || ltrNo(slip.woNo)}</bdi>
                  </Big>
                </div>
              ) : (
                <div className="shrink-0 rounded-[1.5mm] border-[0.6mm] border-dashed border-black px-[3mm] py-[1.5mm] text-center text-[12pt] font-black">
                  {t.cont(first + 1, first + part.length, rows.length, total)}
                </div>
              )}

              <table className="w-full shrink-0 border-collapse text-[13pt] leading-[1.15]">
                <thead>
                  <tr className="bg-black text-[10.5pt] text-white">
                    <th className="px-[2mm] py-[1.2mm] text-start">#</th>
                    <th className="px-[2mm] py-[1.2mm] text-start">{t.mixedItem}</th>
                    <th className="px-[2mm] py-[1.2mm] text-start">{t.mixedLot}</th>
                    <th className="px-[2mm] py-[1.2mm] text-start">{t.mixedOrder}</th>
                    <th className="px-[2mm] py-[1.2mm] text-start">{t.mixedSub}</th>
                    <th className="px-[2mm] py-[1.2mm] text-start">{t.mixedQty}</th>
                  </tr>
                </thead>
                <tbody>
                  {part.map((r, i) => (
                    <tr key={r.woNo} className="[&>td]:border-[0.5mm] [&>td]:border-black [&>td]:px-[2mm] [&>td]:py-[1.3mm] [&>td]:align-middle [&>td]:font-black">
                      <td className="w-[7mm] text-center">{first + i + 1}</td>
                      <td>
                        <bdi dir="ltr" className="line-clamp-1">
                          {hidden(r, "itemCode") ? "" : r.itemCode}
                        </bdi>
                        <span className="line-clamp-1 block text-[10pt] font-bold">{hidden(r, "description") ? "" : r.description}</span>
                      </td>
                      <td className="text-[10.5pt] font-bold">
                        <span className="line-clamp-2">{hidden(r, "lot") ? "" : r.lot}</span>
                      </td>
                      <td>
                        <bdi dir="ltr">{hidden(r, "orderNo") ? "" : r.orderNo}</bdi>
                      </td>
                      <td className="text-[11.5pt]">
                        <bdi dir="ltr">{ltrNo(r.woNo)}</bdi>
                      </td>
                      <td className="text-center text-[18pt]">{heNum(r.qty)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {p === 0 && pages.length > 1 ? (
                <div className="shrink-0 rounded-[1.5mm] border-[0.6mm] border-dashed border-black px-[3mm] py-[1.5mm] text-center text-[12pt] font-black">{t.more(rows.length - part.length)}</div>
              ) : null}

              {p === 0 ? (
                <div className="grid shrink-0 grid-cols-4 gap-[2mm]">
                  <Cell k={t.from} className="text-[11.5pt]" small>
                    <span className="line-clamp-1">{stationText(slip.fromCenter, slip.machineName, lang) || "—"}</span>
                  </Cell>
                  <Cell k={t.to} className="text-[11.5pt]" small>
                    <span className="line-clamp-1">{stationText(toName, slip.destMachine, lang) || "—"}</span>
                  </Cell>
                  <Cell k={t.when} className="text-[11.5pt]" small>
                    <span className="line-clamp-1">
                      {dateOf(slip.createdAt, lang)} · {fmtTime(slip.createdAt)}
                    </span>
                  </Cell>
                  <Cell k={t.worker} className="text-[11.5pt]" small>
                    <span className="line-clamp-1">{slip.operatorName || "—"}</span>
                  </Cell>
                </div>
              ) : null}

              <div className={`mt-auto flex ${branded ? "h-[30mm]" : "h-[34mm]"} shrink-0 items-end justify-between gap-[6mm] border-t-[0.8mm] border-black pt-[3mm]`} aria-label={t.barcodes}>
                {lang === "he" ? (
                  <div className={`${branded ? "h-[26mm] w-[26mm]" : "h-[30mm] w-[30mm]"} shrink-0`}>
                    <QrCode text={signQr(slip)} label={t.qr} />
                  </div>
                ) : null}
                <Barcode text={code} label={t.barcode} className="h-[16mm] w-[110mm] min-w-0" />
                {lang === "en" ? (
                  <div className={`${branded ? "h-[26mm] w-[26mm]" : "h-[30mm] w-[30mm]"} shrink-0`}>
                    <QrCode text={signQr(slip)} label={t.qr} />
                  </div>
                ) : null}
              </div>

              {branded ? (
                <footer className="shrink-0 border-t-[0.4mm] border-black pt-[2mm] text-center leading-tight">
                  <p className="text-[13pt] font-black">{company.name}</p>
                  <p className="text-[9.5pt] font-bold">{company.address}</p>
                  <p className="text-[9.5pt] font-bold" dir="ltr">
                    {company.contact}
                  </p>
                </footer>
              ) : null}
            </div>
          </article>
        );
      })}
    </>
  );
}

/** תווית 62 מ״מ של משטח מעורב: הסוגים בקצרה (מק״ט · כמות), כמה שנכנס, והשאר "+N" — השלט המלא הוא דף A4 */
function MixedSignLabel({ slip, copy }: { slip: SignSlip; copy: boolean }) {
  const lang: DocLang = slip.lang === "en" ? "en" : "he";
  const t = T[lang];
  const rows = slip.mixed ?? [];
  const shown4 = rows.slice(0, 4);
  return (
    <article
      className="pallet-sign relative flex h-[62mm] w-[120mm] gap-[2.5mm] overflow-hidden bg-white px-[2.5mm] py-[2mm] text-black"
      dir={lang === "en" ? "ltr" : "rtl"}
      lang={lang}
      style={{ fontFamily: SIGN_FONT }}
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center justify-between border-b-[0.7mm] border-black pb-[0.5mm]">
          <p className="truncate text-[13pt] font-black leading-tight">{t.mixed}</p>
          <p className="shrink-0 text-[10pt] font-black">{`${t.pallet} ${signPalletNo(slip)}`}</p>
        </div>
        {shown4.map((r) => (
          <div key={r.woNo} className="flex min-w-0 items-baseline justify-between gap-[1.5mm] border-b-[0.3mm] border-black py-[0.5mm]">
            <bdi dir="ltr" className="min-w-0 truncate text-[9.5pt] font-black">
              {r.hide.includes("itemCode") ? r.woNo : r.itemCode}
            </bdi>
            <span className="shrink-0 text-[11pt] font-black">{heNum(r.qty)}</span>
          </div>
        ))}
        {rows.length > shown4.length ? <p className="text-[9pt] font-black">+{rows.length - shown4.length}</p> : null}
        <p className="mt-auto text-[10pt] font-black">
          {t.mixedTotal} {heNum(rows.reduce((sum, r) => sum + r.qty, 0))}
        </p>
      </div>
      <div className="flex w-[30mm] shrink-0 flex-col items-center">
        <div className="h-[30mm] w-[30mm]">
          <QrCode text={signQr(slip)} label={t.qr} />
        </div>
        <p className="mt-auto text-[8pt] font-bold">
          {dateOf(slip.createdAt, lang)} {fmtTime(slip.createdAt)}
        </p>
        {copy ? <p className="mt-[0.5mm] rounded-[1mm] border-[0.4mm] border-black px-[1.5mm] text-[8pt] font-black">{t.copy}</p> : null}
      </div>
    </article>
  );
}

/** תווית 62 מ״מ: אותו סדר בקטן, עם QR לסריקה בתחנה */
export function PalletSignLabel({ slip, copy }: { slip: SignSlip; copy: boolean }) {
  return slip.mixed?.length ? <MixedSignLabel slip={slip} copy={copy} /> : <OneSignLabel slip={slip} copy={copy} />;
}

function OneSignLabel({ slip, copy }: { slip: SignSlip; copy: boolean }) {
  const lang: DocLang = slip.lang === "en" ? "en" : "he";
  const t = T[lang];
  const shipping = shippingSign(slip);
  const field = (k: string, v: React.ReactNode, big = false) => (
    <div className="flex min-w-0 items-baseline gap-[1.5mm] border-b-[0.3mm] border-black py-[0.5mm]">
      <span className="shrink-0 text-[7.5pt] font-bold">{k}</span>
      <span className={`min-w-0 truncate font-black leading-tight ${big ? "text-[14pt]" : "text-[9.5pt]"}`}>{v || "—"}</span>
    </div>
  );
  const toName = destStation(slip.toCenter) || slip.toCenter;
  return (
    <article
      className="pallet-sign relative flex h-[62mm] w-[120mm] gap-[2.5mm] overflow-hidden bg-white px-[2.5mm] py-[2mm] text-black"
      dir={lang === "en" ? "ltr" : "rtl"}
      lang={lang}
      style={{ fontFamily: SIGN_FONT }}
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center justify-between border-b-[0.7mm] border-black pb-[0.5mm]">
          <p className="truncate text-[13pt] font-black leading-tight">{shown(slip, "customer", slip.customer)}</p>
          <p className="shrink-0 text-[10pt] font-black">{signPalletNo(slip) ? `${t.pallet} ${signPalletNo(slip)}` : t.wholeJob}</p>
        </div>
        {field(t.job, ltrNo(signJobNo(slip)), true)}
        {field(t.qty, heNum(slip.qty), true)}
        {/* הקרטון האחרון גם בתווית: "5 × 100" לבד נקרא כמו 500 כשבמשטח 450 (כמו בדף A4) */}
        {slip.cartons ? field(t.cartons, <bdi dir="ltr">{cartonsSplit(slip.cartons)}</bdi>) : null}
        {off(slip, "itemCode") ? null : field(t.item, slip.itemCode)}
        {off(slip, "orderNo") ? null : field(shipping ? t.customerPo : t.order, slip.orderNo)}
        {off(slip, "description") ? null : field(t.description, slip.description)}
        {slip.lot && !off(slip, "lot") ? field(t.lot, slip.lot) : null}
        {shipping ? null : field(t.to, stationText(toName, slip.destMachine, lang))}
      </div>
      <div className="flex w-[30mm] shrink-0 flex-col items-center">
        <div className="h-[30mm] w-[30mm]">
          <QrCode text={signQr(slip)} label={t.qr} />
        </div>
        <p className="mt-auto text-[8pt] font-bold">
          {dateOf(slip.createdAt, lang)}
          {shipping ? "" : ` ${fmtTime(slip.createdAt)}`}
        </p>
        {copy ? <p className="mt-[0.5mm] rounded-[1mm] border-[0.4mm] border-black px-[1.5mm] text-[8pt] font-black">{t.copy}</p> : null}
      </div>
    </article>
  );
}
