/**
 * הדף הטכני: עמוד A4 אחד לשליפה מהמחסן (בעלים 2.11.2026). בשחור-לבן — חלק ממדפסות המפעל לא מדפיסות צבע.
 * גודל הכתב יורד לפי כמות התוכן עד שהכל נכנס בעמוד (fitTechSheet).
 * useTechSheetPrint: הכפתור בכרטיס הפקע — בלי חלון הדפסה, דרך סוכן ההדפסה למדפסת המשרד (כמו אישור הזמנה).
 */
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { getTechSheet } from "@/lib/mes/api/tech-sheet";
import { qrRows } from "@/lib/mes/box-qr";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { orderPrinter } from "@/lib/mes/rules/order-form";
import { techSheetLink, type TechPantones, type TechParts, type TechRow, type TechSheet } from "@/lib/mes/rules/tech-sheet";
import { sheetsToPng } from "@/lib/mes/page-raster";
import { listA4Printers, printDocumentPages } from "@/lib/mes/printer-api";
import { waitForPrint } from "@/lib/mes/print-status";
import { SIGN_FONT, signFontCss } from "@/lib/mes/sign-font";
import { useT } from "@/lib/i18n";
import { usePlantProfile } from "@/lib/mes/plant-profile-context";
import { shortNameEn } from "@/lib/mes/rules/plant-profile";

const Box = () => <span className="tech-box" />;

function PantonesRow({ row }: { row: TechPantones }) {
  return (
    <tr>
      <td className="tech-c-box" />
      <td className="tech-c-lab">{row.label}</td>
      <td>
        <div className="tech-pms">
          {row.items.map((p) => (
            <div key={p.code} className="tech-pm">
              <Box />
              <span className="tech-pm-n">
                <bdi dir="ltr">{p.code}</bdi>
              </span>
              <span className={`tech-pm-d${p.none ? " is-none" : ""}`}>{p.note}</span>
            </div>
          ))}
        </div>
        {row.more ? <p className="tech-s">עוד {row.more} פנטונים בכרטיס הפקע</p> : null}
      </td>
    </tr>
  );
}

function PartsRow({ row }: { row: TechParts }) {
  return (
    <tr>
      <td className="tech-c-box">
        <Box />
      </td>
      <td className="tech-c-lab">{row.label}</td>
      <td>
        <table className="tech-parts">
          <colgroup>
            <col style={{ width: "17mm" }} />
            <col style={{ width: "41mm" }} />
            <col style={{ width: "16mm" }} />
            <col style={{ width: "13mm" }} />
            <col style={{ width: "14mm" }} />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th>פקע</th>
              <th>מק״ט</th>
              <th>כמות</th>
              <th>בגיליון</th>
              <th>קרטון</th>
              <th>קרטונים</th>
            </tr>
          </thead>
          <tbody>
            {row.parts.map((p) => (
              <tr key={`${p.no}-${p.item}`}>
                <td className="tech-num">{p.no}</td>
                <td className="tech-ltr">
                  <bdi dir="ltr">{p.item}</bdi>
                </td>
                <td className="tech-num">{p.qty}</td>
                <td>{p.ups}</td>
                <td className="tech-num">{p.missing && !p.carton ? <span className="tech-miss">חסר</span> : <bdi>{p.carton}</bdi>}</td>
                <td className="tech-ltr">{p.split ? <bdi dir="ltr">{p.split}</bdi> : p.carton ? <span className="tech-miss">חסר</span> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {row.more ? <p className="tech-s">עוד {row.more} בנים בכרטיס הפקע</p> : null}
      </td>
    </tr>
  );
}

function Row({ row }: { row: TechRow }) {
  if (row.kind === "pantones") return <PantonesRow row={row} />;
  if (row.kind === "parts") return <PartsRow row={row} />;
  return (
    <tr className={row.missing.length ? "is-miss" : ""}>
      <td className="tech-c-box">
        <Box />
      </td>
      <td className="tech-c-lab">{row.label}</td>
      <td>
        {row.v.length ? (
          <p className="tech-v">
            {row.v.map((x, i) => (
              <span key={x}>
                {i ? " · " : ""}
                <bdi>{x}</bdi>
              </span>
            ))}
          </p>
        ) : null}
        {row.s.length ? (
          <p className="tech-s">
            {row.s.map((x, i) => (
              <span key={x.k}>
                {i ? " · " : ""}
                {x.k}: <b>{x.ltr ? <bdi dir="ltr">{x.v}</bdi> : <bdi>{x.v}</bdi>}</b>
              </span>
            ))}
          </p>
        ) : null}
        {row.missing.length ? (
          <p className="tech-miss-line">
            {row.missing.map((m) => (
              <span key={m} className="tech-miss">
                חסר: {m}
              </span>
            ))}
          </p>
        ) : null}
      </td>
    </tr>
  );
}

/** סריקה בטלפון נכנסת לכרטיס הפקע */
function JobQr({ no }: { no: string }) {
  const origin = typeof window === "undefined" ? "https://gold-mes.vercel.app" : window.location.origin;
  const link = techSheetLink(origin, no);
  const rows = qrRows(link);
  const path = rows.map((row, y) => [...row].map((on, x) => (on === "1" ? `M${x} ${y}h1v1h-1z` : "")).join("")).join("");
  return (
    <div className="tech-qr" data-link={link} aria-label="קוד QR לכניסה לפקע">
      <svg viewBox={`0 0 ${rows.length} ${rows.length}`} shapeRendering="crispEdges" role="img">
        <path d={path} fill="#000" />
      </svg>
      <span>סריקה לפקע</span>
    </div>
  );
}

export function TechSheetPage({ sheet, printedAt }: { sheet: TechSheet; printedAt: string }) {
  const plant = usePlantProfile();
  return (
    <article className="tech-sheet" dir="rtl" lang="he" style={{ fontFamily: SIGN_FONT }}>
      <header className="tech-top">
        <div className="tech-no">
          <small>פקע</small>
          <bdi>{sheet.no}</bdi>
          {sheet.tag ? <span className="tech-kind">{sheet.tag}</span> : null}
        </div>
        <JobQr no={sheet.no} />
        <div className="tech-doc">
          {plant.logoUrl ? <img src={plant.logoUrl} alt={shortNameEn(plant)} className="tech-logo" /> : null}
          <b>דף טכני · שליפה למחסן</b>
          {sheet.missing ? <span className="tech-short">{sheet.missing === 1 ? "חסר נתון אחד" : `חסרים ${sheet.missing} נתונים`}</span> : null}
        </div>
      </header>
      <h2 className="tech-name">{sheet.name}</h2>
      <p className="tech-who">
        {sheet.who.map((w, i) => (
          <span key={w}>
            {i ? " · " : ""}
            <bdi>{w}</bdi>
          </span>
        ))}
      </p>
      <dl className="tech-keys">
        {sheet.keys.map((k) => (
          <div key={k.k}>
            <dt>{k.k}</dt>
            <dd className={k.v.length > 12 ? "is-long" : ""}>
              <bdi>{k.v}</bdi>
            </dd>
          </div>
        ))}
      </dl>
      {sheet.route.map((r) => (
        <p key={r} className="tech-route">
          <b>מסלול:</b> {r}
        </p>
      ))}
      <div className="tech-sec">
        <span>נבדק</span>
        <span>חומר</span>
        <span>מה לשלוף ולבדוק</span>
      </div>
      <table className="tech-table">
        <tbody>
          {sheet.rows.map((row) => (
            <Row key={row.label} row={row} />
          ))}
        </tbody>
      </table>
      {sheet.notes.length ? (
        <div className="tech-notes">
          {sheet.notes.map((n) => (
            <p key={n.text}>
              <b>{n.station}:</b> <bdi>{n.text}</bdi>
            </p>
          ))}
        </div>
      ) : null}
      <div className="tech-hand">הערות מחסן, בכתב יד</div>
      <footer className="tech-foot">
        <span className="tech-sign">
          נבדק ע״י
          <i />
          תאריך
          <i className="is-short" />
        </span>
        <span>
          הודפס <bdi dir="ltr">{printedAt}</bdi>
          {sheet.by ? (
            <>
              {" · "}
              <bdi>{sheet.by}</bdi>
            </>
          ) : null}
          {" · GOLD FLOW"}
        </span>
      </footer>
    </article>
  );
}

/** מהגדול לקטן: הגודל הגדול ביותר שנכנס בעמוד אחד, עם מקום לכתב יד. tight — בלי מקום לכתב יד. מחזיר את הגודל */
export function fitTechSheet(page: HTMLElement): string {
  const hand = page.querySelector<HTMLElement>(".tech-hand");
  for (const size of ["", "normal", "dense", "denser", "tight"]) {
    page.dataset.fit = size;
    if (page.scrollHeight <= page.clientHeight + 1 && (size === "tight" || (hand?.offsetHeight ?? 99) >= 30)) return size;
  }
  return "tight";
}

/** שהלוגו והגופן יהיו טעונים לפני המדידה והציור */
export async function readyTechSheet(holder: HTMLElement): Promise<void> {
  await Promise.all(Array.from(holder.querySelectorAll("img")).map((img) => img.decode().catch(() => undefined)));
  holder.querySelectorAll<HTMLElement>(".tech-sheet").forEach(fitTechSheet);
}

export const techPrintedAt = () => fmtDateTime(new Date());

/** הדפסה מיידית למדפסת המשרד: מכינים את הדף מחוץ למסך ושולחים. אין מדפסת זמינה — נשמר ויוצא כשתתחבר (keep) */
export function useTechSheetPrint() {
  const { t, server } = useT();
  const holder = useRef<HTMLDivElement>(null);
  const [sheet, setSheet] = useState<TechSheet | null>(null);
  const [busy, setBusy] = useState(false);

  async function print(woId: string, onInfo: (text: string) => void, onError: (text: string) => void) {
    if (busy) return;
    setBusy(true);
    onInfo(t("jc.techPreparing"));
    try {
      const [res, printers, fontCss] = await Promise.all([getTechSheet({ data: woId }), listA4Printers(), signFontCss()]);
      if (!res.ok) return onError(server(res.error));
      if (!printers.ok) return onError(server(printers.error));
      flushSync(() => setSheet(res.data));
      if (!holder.current) throw new Error(t("jc.techFailed"));
      await readyTechSheet(holder.current);
      const pages = await sheetsToPng(holder.current, ".tech-sheet", 200, { fontCss });
      const sent = await printDocumentPages({ data: { printerId: orderPrinter(printers.data), refId: `tech-${res.data.no}`, title: `דף טכני ${res.data.no}`, pages, keep: true } });
      if (!sent.ok) return onError(server(sent.error));
      if (sent.data.held) return onInfo(t("jc.techHeld", { printer: sent.data.printer }));
      await waitForPrint(sent.data.jobId, (text) => onInfo(`${sent.data.printer}: ${text}`), 90_000);
    } catch (e) {
      onError(e instanceof Error ? e.message : t("jc.techFailed"));
    } finally {
      setBusy(false);
      setSheet(null);
    }
  }

  // מחוץ למסך ולא מוסתר: צריך מידות אמיתיות למדידה ולציור
  const stage = sheet ? (
    <div ref={holder} aria-hidden style={{ position: "fixed", left: "-100000px", top: 0, width: "210mm" }}>
      <TechSheetPage sheet={sheet} printedAt={techPrintedAt()} />
    </div>
  ) : null;

  return { print, busy, stage };
}
