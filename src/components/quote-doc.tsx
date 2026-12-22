import { useLayoutEffect, useRef } from "react";
import { DIE_CSS } from "@/lib/mes/rules/pack";
import { fmtDate } from "@/lib/mes/rules/dates";
import type { QuoteDoc, QuoteDocItem } from "@/lib/mes/rules/quote-doc";
import { currencySymbolOf } from "@/lib/mes/rules/plant-locale";
import { useT } from "@/lib/i18n";
import { usePlantProfile } from "@/lib/mes/plant-profile-context";
import { docLine } from "@/lib/mes/rules/plant-profile";

/** פרטי החברה במכתב: plant_profile של המפעל (rules/plant-profile.ts). שדה ריק — לא מודפס */

function money(n: number, digits = 2, sym = "₪"): string {
  return `${sym}${n.toLocaleString("he-IL", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** מחיר ליחידה: 3 ספרות אחרי הנקודה כשיש שלישית (0.835 → ₪0.835), אחרת 2 (1.69 → ₪1.69) */
function unitMoney(n: number, sym = "₪"): string {
  const digits = Math.round(n * 1000) % 10 ? 3 : 2;
  return money(n, digits, sym);
}

/**
 * מכתב הצעת המחיר — אחד לכל ההצעות (מסך ההצעות ודף הסוכן; בעלים 25.10.2026). A4, להדפסה ול־PDF.
 * class quote-sheet — מה שה־PDF של המייל מצלם (page-raster). שדות ריקים לא מוצגים.
 */
/** המכתב לא יכול לגלוש מעמוד A4: כשגוף המכתב גבוה מהמקום שנשאר מעל הבאנר, הוא מוקטן (לא פחות מ־MIN_FIT) */
export const MIN_FIT = 0.6;

/** גוף המכתב בגודל שנכנס: מודדים בגובה מלא, ומקטינים מהפינה הימנית העליונה. מתעדכן כשתמונה נטענת או הטקסט משתנה */
function useFitToPage() {
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const outer = box.current;
    const el = inner.current;
    if (!outer || !el) return;
    const fit = () => {
      // מודדים ברוחב הטבעי: ברוחב המוגדל השורות נשברות אחרת, וההקטנה הייתה מתנדנדת
      el.style.width = "";
      const room = outer.clientHeight;
      const need = el.offsetHeight;
      if (!room || !need) return;
      const z = need > room ? Math.max(MIN_FIT, Math.floor((room / need) * 1000) / 1000) : 1;
      el.style.transform = z < 1 ? `scale(${z})` : "";
      el.style.width = z < 1 ? `${100 / z}%` : "";
      el.dataset.fit = String(z);
    };
    fit();
    // ההקטנה (transform) לא משנה את גובה הפריסה, ולכן אין לולאה
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    ro.observe(outer);
    return () => ro.disconnect();
  }, []);
  return { box, inner };
}

/** פריט במכתב: כרטיס המוצר, טבלת הכמויות והחיובים הנוספים שלו. כמה פריטים (בעלים 18.11) — ממוספרים, והשרטוט קטן יותר */
function DocItem({ item, n, many, vatRate, sym }: { item: QuoteDocItem; n: number; many: boolean; vatRate: number; sym: string }) {
  const { t } = useT();
  const p = item.product;
  const hasProduct = Boolean(p.title || p.spec || p.finishes || p.addons || p.dims || p.die || p.svg || p.image);
  const vatPct = Math.round(vatRate * 100);
  const doc = { rows: item.rows, charges: item.charges, vatRate };
  return (
    <section className={many ? "mt-[5mm]" : ""} aria-label={many ? `פריט ${n}` : undefined}>
      {hasProduct ? (
        <div className={`${many ? "py-[3mm]" : "mt-[6mm] py-[4mm]"} grid gap-[6mm] rounded-[2mm] bg-[#f7f4ee] px-[5mm] ${p.svg || p.image ? (many ? "grid-cols-[1fr_44mm]" : "grid-cols-[1fr_58mm]") : ""}`}>
          <div className="text-[10.5pt]">
            <p className="text-[9pt] font-bold text-[#8a6a22]">{many ? `פריט ${n}` : "המוצר"}</p>
            {p.title ? <p className="text-[13pt] font-bold leading-snug">{p.title}</p> : null}
            {p.spec ? <p>{p.spec}</p> : null}
            {p.finishes ? (
              <>
                <p className="mt-[3mm] text-[9pt] font-bold text-[#8a6a22]">{t("quoteDoc.finishes")}</p>
                <p>{p.finishes}</p>
              </>
            ) : null}
            {p.addons ? (
              <>
                <p className="mt-[3mm] text-[9pt] font-bold text-[#8a6a22]">{t("quoteDoc.addons")}</p>
                <p>{p.addons}</p>
              </>
            ) : null}
            {p.dims || p.blank ? (
              <>
                <p className="mt-[3mm] text-[9pt] font-bold text-[#8a6a22]">מידות</p>
                <p>
                  {p.dims ? (
                    <>
                      <bdi dir="ltr">{p.dims}</bdi> מ״מ (פנימי)
                    </>
                  ) : null}
                  {p.dims && p.blank ? " · " : null}
                  {p.blank ? (
                    <>
                      פריסה <bdi dir="ltr">{p.blank}</bdi> מ״מ
                    </>
                  ) : null}
                </p>
              </>
            ) : null}
            {p.die ? (
              <>
                <p className="mt-[3mm] text-[9pt] font-bold text-[#8a6a22]">מבלט</p>
                <p>
                  <bdi dir="ltr">{p.die}</bdi> (קיים)
                </p>
              </>
            ) : null}
          </div>
          {p.svg ? (
            <figure className="m-0 grid place-items-center rounded-[2mm] bg-white p-[2mm]">
              <span className={`grid w-full place-items-center ${many ? "[&_svg]:max-h-[34mm]" : "[&_svg]:max-h-[52mm]"} [&_svg]:w-full`} dangerouslySetInnerHTML={{ __html: p.svg }} />
              <figcaption className="mt-[1mm] text-[8pt] text-[#6b7280]">שרטוט קו הסכין (להמחשה)</figcaption>
            </figure>
          ) : p.image ? (
            <figure className="m-0 grid place-items-center rounded-[2mm] bg-white p-[2mm]">
              <img src={p.image} alt="" className={`${many ? "max-h-[34mm]" : "max-h-[52mm]"} w-full object-contain`} />
              <figcaption className="mt-[1mm] text-[8pt] text-[#6b7280]">סידור על הגיליון (להמחשה)</figcaption>
            </figure>
          ) : null}
        </div>
      ) : null}

      <table className={`${many ? "mt-[2mm]" : "mt-[6mm]"} w-full border-collapse text-[11pt]`}>
        <thead>
          <tr className="bg-[#1f2328] text-white">
            <th className="px-[3mm] py-[2mm] text-start">כמות</th>
            <th className="px-[3mm] py-[2mm] text-start">מחיר ליחידה</th>
            <th className="px-[3mm] py-[2mm] text-start">סה״כ{vatPct ? " לפני מע״מ" : ""}</th>
            {vatPct ? <th className="px-[3mm] py-[2mm] text-start">כולל מע״מ {vatPct}%</th> : null}
          </tr>
        </thead>
        <tbody>
          {doc.rows.map((r) => (
            <tr key={r.qty} className="border-b-[0.25mm] border-[#cfd5df]">
              <td className="px-[3mm] py-[2mm] font-bold">{r.qty.toLocaleString("he-IL")}</td>
              <td className="px-[3mm] py-[2mm]">{unitMoney(r.unit, sym)}</td>
              <td className="px-[3mm] py-[2mm] font-bold">{money(r.total, 2, sym)}</td>
              {vatPct ? <td className="px-[3mm] py-[2mm]">{money(Math.round(r.total * (1 + doc.vatRate) * 100) / 100, 2, sym)}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>

      {doc.charges?.length ? (
        // חיובים מחוץ למחיר היחידה (בעלים 12.11): המבלט בשורה נפרדת ותוספות. לא נכנסים לסה״כ למעלה (בעלים 18.11)
        <table className="mt-[3mm] w-full border-collapse text-[10pt]" aria-label="חיובים נוספים">
          <thead>
            <tr className="border-b-[0.35mm] border-[#1f2328] text-[#555]">
              <th className="px-[3mm] py-[1.2mm] text-start font-bold">חיובים נוספים (מחוץ למחיר ליחידה)</th>
              <th className="px-[3mm] py-[1.2mm] text-start font-bold">חיוב</th>
              <th className="px-[3mm] py-[1.2mm] text-start font-bold">מחיר{vatPct ? " לפני מע״מ" : ""}</th>
              {vatPct ? <th className="px-[3mm] py-[1.2mm] text-start font-bold">כולל מע״מ {vatPct}%</th> : null}
            </tr>
          </thead>
          <tbody>
            {doc.charges.map((c, i) => (
              <tr key={i} className="border-b-[0.25mm] border-[#cfd5df]">
                <td className="px-[3mm] py-[1.2mm] font-bold">{c.name}</td>
                <td className="px-[3mm] py-[1.2mm]">{c.per === "unit" ? "ליחידה" : "חד־פעמי"}</td>
                <td className="px-[3mm] py-[1.2mm]">{c.per === "unit" ? unitMoney(c.price, sym) : money(c.price, 2, sym)}</td>
                {vatPct ? <td className="px-[3mm] py-[1.2mm]">{c.per === "unit" ? unitMoney(Math.round(c.price * (1 + doc.vatRate) * 10000) / 10000, sym) : money(Math.round(c.price * (1 + doc.vatRate) * 100) / 100, 2, sym)}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

    </section>
  );
}

export function QuoteDocSheet({ doc }: { doc: QuoteDoc }) {
  const p = usePlantProfile(doc.plant);
  const web = docLine(p, "quote.web");
  const items: QuoteDocItem[] = [{ product: doc.product, rows: doc.rows, charges: doc.charges }, ...(doc.more ?? [])];
  const { box, inner } = useFitToPage();
  return (
    <article
      className="quote-sheet agent-quote die relative mx-auto flex h-[297mm] w-[210mm] flex-col overflow-hidden bg-white px-[16mm] pb-[10mm] pt-[12mm] text-[#1f2328]"
      dir="rtl"
      lang="he"
      // בהדפסה הדפדפן מוריד רקעים — כותרת הטבלה (לבן על כהה) נשארת כמו במסך
      style={{ fontFamily: "Heebo, Arial, sans-serif", printColorAdjust: "exact", WebkitPrintColorAdjust: "exact" }}
    >
      <style>{`${DIE_CSS} .agent-quote .r-cut,.agent-quote .r-crease{stroke-width:1.4}`}</style>
      {/* הגוף מתכווץ כדי שהכול ייכנס בעמוד A4 אחד (בעלים 17.11: "המכתב יוצא מגבולות ה A4"); הבאנר בתחתית נשאר בגודלו */}
      <div ref={box} className="min-h-0 flex-1 overflow-hidden">
        <div ref={inner} data-fit="1" style={{ transformOrigin: "top right" }}>
      <header className="flex items-start justify-between gap-[6mm]">
        <p className="pt-[2mm] text-[15pt] font-bold leading-snug">{p.nameHe}</p>
        {p.markUrl ? <img src={p.markUrl} alt={docLine(p, "mark.alt")} className="h-[16mm] w-auto" /> : null}
      </header>
      <p className="mt-[2mm] border-y border-[#1f2328] py-[1mm] text-center text-[8.5pt]">{docLine(p, "quote.address")}</p>

      <div className="mt-[6mm] flex items-end justify-between">
        <h2 className="text-[18pt] font-bold">
          הצעת מחיר
        </h2>
        <div className="grid grid-cols-[auto_auto] gap-x-[4mm] text-[10.5pt]">
          <span className="text-[#6b7280]">מס׳ הצעה</span>
          <bdi dir="ltr" className="font-bold">
            {doc.quoteNo}
          </bdi>
          <span className="text-[#6b7280]">תאריך</span>
          <span className="font-bold">{fmtDate(doc.date)}</span>
        </div>
      </div>

      <div className="mt-[5mm] text-[10.5pt]">
        <p className="text-[9pt] font-bold text-[#6b7280]">לכבוד</p>
        <p className="text-[14pt] font-bold">{doc.to.name}</p>
        {doc.to.contact ? <p className="text-[#555]">{doc.to.contact}</p> : null}
        {doc.to.address || doc.to.city || doc.to.phone ? (
          <p className="text-[#555]">{[[doc.to.address, doc.to.city].filter(Boolean).join(", "), doc.to.phone].filter(Boolean).join(" · ")}</p>
        ) : null}
      </div>

      {items.map((item, i) => (
        <DocItem key={i} item={item} n={i + 1} many={items.length > 1} vatRate={doc.vatRate} sym={currencySymbolOf(doc.currency)} />
      ))}

      <ul className="mt-[4mm] grid gap-[1mm] text-[9.5pt] text-[#555]">
        {doc.notes.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p className="mt-[6mm] text-[10.5pt] font-semibold">{doc.seller} — מכירות</p>
        </div>
      </div>
      <div className="shrink-0 pt-[4mm]">
        <p className="text-right text-[11pt] tracking-wide" dir="ltr">
          {web && p.email ? (
            <>
              {web} | e.mail: {p.email}
            </>
          ) : (
            web || (p.email ? `e.mail: ${p.email}` : "")
          )}
        </p>
        {p.bannerUrl ? (
          <div className="overflow-hidden">
            <img src={p.bannerUrl} alt="" className="w-full" style={{ marginTop: "-5.6%" }} />
          </div>
        ) : null}
      </div>
    </article>
  );
}
