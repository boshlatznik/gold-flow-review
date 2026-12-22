/**
 * הדפסת שלט משטח (חדש או שחזור): בחירת השלט כשיש יותר מאחד (גם מנות תוויות מיכל), בחירת מדפסת ועותקים.
 * השלט מצויר במסך ונשלח לסוכן ההדפסה במפעל, לפי סוג הנייר של המדפסת: מדבקות — תווית 62 מ״מ;
 * A4 — דף שלט מלא (דרך Windows במחשב הסוכן). מה שרואים כאן זה מה שיוצא.
 */
import { useEffect, useRef, useState } from "react";
import { BarButton, Note } from "@/components/mes-ui";
import { PalletSignLabel, PalletSignPage } from "@/components/pallet-sign";
import { listLabelBatches, logSignReprint, palletBoxLabels, reprintLabel, type BoxSticker, type LabelBatch } from "@/lib/mes/box-api";
import type { PalletLabel } from "@/lib/mes/pallet-api";
import { printDocumentPages, printerIn, printerOptionLabel, printersFor, printLabelPages, setSheetNext, type StationPrinter } from "@/lib/mes/printer-api";
import { rememberSheetNext, sheetStart } from "@/lib/mes/sheet-next-memory";
import { labelsToRaster } from "@/lib/mes/label-raster";
import { sheetsToPng } from "@/lib/mes/page-raster";
import { waitForPrint } from "@/lib/mes/print-status";
import { signFontCss } from "@/lib/mes/sign-font";
import { heNum, stageHasBoxLabels } from "@/lib/mes/catalog";
import { cartonsEdited, cartonsFor, palletLabelCover } from "@/lib/mes/rules/carton-count";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { signIsCopy } from "@/lib/mes/rules/pallet-sign";
import { useT } from "@/lib/i18n";
import { printInBrowser, sourcesIn } from "@/lib/mes/browser-print-dom";
import { isBrowserKind } from "@/lib/mes/rules/browser-print";

type Pick = { kind: "pallet"; id: string } | { kind: "batch"; id: string };

/** לפי סוג הנייר שנקבע למדפסת (ניהול ← מדפסות): A4 — דף שלט מלא; מדבקות — תווית 62 מ״מ */
const isOffice = (p: StationPrinter | undefined) => p?.paper !== "label";

const when = (iso: string) => fmtDateTime(iso);

export function SignPrintDialog({
  woId,
  centerId,
  pallets,
  printers,
  defaultPrinterId,
  fresh,
  pickId,
  onStickers,
  onClose,
}: {
  woId: string;
  centerId: string;
  pallets: PalletLabel[];
  printers: StationPrinter[];
  defaultPrinterId: string;
  /** משטח שנוצר עכשיו: נבחר ומודפס מיד (בלי "העתק") */
  fresh?: { pallet: PalletLabel; copies: number; printerId: string };
  /** השלט שנבחר כשהחלון נפתח (מהשאילתא) */
  pickId?: string;
  onStickers: (boxes: BoxSticker[]) => void;
  /** printed — השלט יצא מהמדפסת: החלון נסגר וחוזרים למסך העובד, וההודעה מוצגת שם. used: במה הודפס, בשביל השלט הבא */
  onClose: (printed?: string, used?: { printerId: string; copies: number; withLogo: boolean }) => void;
}) {
  const { t, server, dir } = useT();
  const [batches, setBatches] = useState<LabelBatch[]>([]);
  const [pick, setPick] = useState<Pick | null>(fresh ? { kind: "pallet", id: fresh.pallet.id } : pickId ? { kind: "pallet", id: pickId } : pallets[0] ? { kind: "pallet", id: pallets[0].id } : null);
  // שלט — רק מדפסות A4 (בעלים 1.11); תוויות מיכל ("מנות") עוברות למסך המדבקות
  const a4 = printersFor(printers, "sign");
  const [printerId, setPrinterId] = useState(printerIn(a4, fresh?.printerId, defaultPrinterId));
  const [copies, setCopies] = useState(fresh?.copies ?? 1);
  /** לוגו ופרטי אות הזהב על השלט. ברירת המחדל: מה שנבחר כשהמשטח נוצר */
  const [logo, setLogo] = useState<boolean | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const sheet = useRef<HTMLDivElement>(null);
  const started = useRef(false);
  // החלון נסגר בזמן שההדפסה בתור: כשהיא תצא היא לא פותחת שוב את מה שכבר נסגר
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const all = fresh && !pallets.some((p) => p.id === fresh.pallet.id) ? [fresh.pallet, ...pallets] : pallets;
  const chosen = pick?.kind === "pallet" ? all.find((p) => p.id === pick.id) : undefined;
  // מה לא מודפס בשלט נקבע בחלון "תווית לפי בקשת הלקוח", לשונית "שילוט משטח" (בעלים 15.11), ונשמר להזמנה
  const pallet = chosen ? { ...chosen, withLogo: logo ?? chosen.withLogo, hide: chosen.hide ?? [] } : undefined;
  const printer = a4.find((p) => p.id === printerId);
  // תחנה סופית (מדפיסה תוויות מיכל): יח׳ בקרטון וקרטונים — מחושבים, העובד יכול לתקן לפני ההדפסה
  const boxStation = Boolean(pallet && stageHasBoxLabels(pallet.fromCenterId));
  const [per, setPer] = useState("");
  const [cartonsIn, setCartonsIn] = useState("");
  useEffect(() => {
    if (!chosen) return;
    setPer(chosen.perCarton ? String(chosen.perCarton) : "");
    setCartonsIn(String(cartonsFor(chosen.qty, chosen.perCarton)?.cartons ?? ""));
  }, [chosen?.id]);
  const count = boxStation && pallet ? (cartonsEdited(pallet.qty, Number(per), Number(cartonsIn)) ?? cartonsFor(pallet.qty, Number(per))) : null;
  const missingCartons = boxStation && !count;
  const slip = pallet ? { ...pallet, cartons: count } : undefined;
  const copy = signIsCopy(Boolean(fresh), pallet);
  // שחזור למשטח: השלט בלבד, או רק התוויות שלו (בעלים 8.11). התוויות — לפי סדר המשטחים של הפקע, והעובד יכול לתקן את הטווח
  const [what, setWhat] = useState<"sign" | "labels">("sign");
  const [fromIn, setFromIn] = useState("");
  const [toIn, setToIn] = useState("");
  const labelCount = batches.reduce((sum, b) => sum + b.boxes, 0);
  // גם משטח שלא הודפסו לו תוויות (בעלים 16.11): תוויות חדשות לפי כמות המשטח והיח׳ בקרטון שבחלון
  const canLabels = !fresh && boxStation;
  const [ownRange, setOwnRange] = useState(false);
  // התוויות שהודפסו מכסות רק חלק מהמשטח (the owner 8.12, 191728/1/1): סט מתוקן לכל המשטח, והחלון אומר את זה
  const [shortLabels, setShortLabels] = useState(false);
  const onLabels = canLabels && pick?.kind === "pallet" && what === "labels";
  const from = Number(fromIn);
  const to = Number(toIn);
  const rangeOk = from >= 1 && to >= from && to <= labelCount;
  useEffect(() => {
    if (!chosen || !canLabels) return;
    const same = all.filter((p) => p.woNo === chosen.woNo && stageHasBoxLabels(p.fromCenterId));
    const cover = labelCount > 0 ? palletLabelCover(same, chosen.id, chosen.perCarton, labelCount) : { range: null, short: false };
    const range = cover.range;
    setOwnRange(Boolean(range));
    setShortLabels(cover.short);
    setFromIn(range ? String(range.from) : "");
    setToIn(range ? String(range.to) : "");
  }, [chosen?.id, canLabels, labelCount]);

  useEffect(() => {
    if (fresh) return;
    void listLabelBatches({ data: woId }).then((res) => {
      if (!res.ok) return;
      setBatches(res.data);
      setPick((cur) => cur ?? (res.data[0] ? { kind: "batch", id: res.data[0].batchId } : null));
    });
  }, [woId, fresh]);

  async function print() {
    if (!pick) return;
    setNote("");
    if (pick.kind === "batch") {
      // תוויות מיכל: חלון התוויות הקיים (בחירת מדפסת המדבקות שם)
      setBusy(true);
      const res = await reprintLabel({ data: { woId, spool: false, batchId: pick.id } });
      setBusy(false);
      if (!res.ok) setNote(server(res.error));
      else if ("boxes" in res.data && res.data.boxes.length) onStickers(res.data.boxes);
      return;
    }
    if (onLabels && !ownRange) {
      // לא הודפסו למשטח תוויות: חדשות, לפי הכמות והיח׳ בקרטון (בעלים 16.11)
      if (!chosen || !(Number(per) > 0)) return setNote(t("sp.noPerCarton"));
      setBusy(true);
      const res = await palletBoxLabels({ data: { palletId: chosen.id, unitsPerBox: Number(per) } });
      setBusy(false);
      if (!res.ok) setNote(server(res.error));
      else if (res.data.boxes.length) onStickers(res.data.boxes);
      return;
    }
    if (onLabels) {
      if (!rangeOk) return setNote(t("sg.badRange", { n: labelCount }));
      setBusy(true);
      const res = await reprintLabel({ data: { woId, spool: false, from, to, palletNo: chosen?.palletNo ?? "" } });
      setBusy(false);
      if (!res.ok) setNote(server(res.error));
      else if ("boxes" in res.data && res.data.boxes.length) onStickers(res.data.boxes);
      return;
    }
    if (!pallet || !sheet.current) return;
    if (!printer) {
      setNote(t("sg.choosePrinter"));
      return;
    }
    // מדפסת דפדפן: אותו שלט, בחלון ההדפסה של הדפדפן, בלי סוכן (the owner 9.12)
    if (isBrowserKind(printer.kind)) {
      const items = sourcesIn(sheet.current, isOffice(printer) ? ".pallet-sign-page" : ".pallet-sign", copies);
      const from = sheetStart(printer);
      const pages = await printInBrowser(items, printer.kind, printer.layout ?? {}, from);
      if (!pages) return setNote(t("bp.failed"));
      // a sign on an A4 label sheet uses cells too: move the sheet's next cell like the box labels do (release-1209 review of #475)
      if (printer.kind === "a4-label-sheet") {
        const moved = await setSheetNext({ data: { printerId: printer.id, start: from, count: items.length } }).catch(() => null);
        if (moved?.ok) rememberSheetNext(printer.id, moved.data.next);
      }
      if (!fresh) await logSignReprint({ data: { woId, palletId: pallet.id, printer: printer.name } });
      if (alive.current) onClose(t("bp.signOpened", { printer: printer.name }), { printerId: printer.id, copies, withLogo: pallet.withLogo });
      return;
    }
    setBusy(true);
    try {
      setNote(t("sg.preparing"));
      let jobId = "";
      if (isOffice(printer)) {
        const pages = await sheetsToPng(sheet.current, ".pallet-sign-page", 200, { fontCss: await signFontCss() });
        const res = await printDocumentPages({ data: { printerId: printer.id, refId: pallet.id, title: t("sg.docTitle", { pallet: pallet.palletNo, no: pallet.woNo }), copies, pages } });
        if (!res.ok) {
          setNote(server(res.error));
          return;
        }
        jobId = res.data.jobId;
      } else {
        const one = await labelsToRaster(sheet.current, ".pallet-sign", true, await signFontCss());
        const pages = Array.from({ length: Math.max(1, copies) }, () => one[0]!).filter(Boolean);
        const res = await printLabelPages({ data: { printerId: printer.id, centerId, refId: pallet.id, pages } });
        if (!res.ok) {
          setNote(server(res.error));
          return;
        }
        jobId = res.data.jobId;
      }
      if (!fresh) await logSignReprint({ data: { woId, palletId: pallet.id, printer: printer.name } });
      const printed = await waitForPrint(jobId, (text) => setNote(`${printer.name}: ${server(text)}`));
      // הודפס — חוזרים למסך העובד (ההודעה שם). לא הודפס — החלון נשאר עם הסיבה
      if (printed && alive.current) onClose(t("sg.printedAt", { printer: printer.name }), { printerId: printer.id, copies, withLogo: pallet.withLogo });
    } catch (e) {
      setNote(e instanceof Error ? server(e.message) : t("sg.fail"));
    } finally {
      setBusy(false);
    }
  }

  // משטח חדש: מדפיסים מיד, בלי לחיצה נוספת (פעם אחת, אחרי שהשלט צויר במסך)
  const printRef = useRef(print);
  printRef.current = print;
  useEffect(() => {
    if (!fresh || started.current) return;
    // תחנה סופית בלי יח׳ בקרטון — לא מדפיסים לבד: שואלים קודם (השדה למטה)
    if (fresh.pallet.perCarton === 0 && stageHasBoxLabels(fresh.pallet.fromCenterId)) return;
    started.current = true;
    window.setTimeout(() => void printRef.current(), 50);
  }, [fresh]);

  const options = all.length + batches.length;

  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-auto bg-ink/40 p-3" role="dialog" aria-label={t("sg.printSign")}>
      <div className="grid w-full max-w-xl gap-3 rounded-2xl bg-card p-4">
        <h2 className="text-lg font-bold">{fresh ? t("sg.signN", { n: fresh.pallet.shipNo || fresh.pallet.palletNo || fresh.pallet.woNo }) : t("sg.restore")}</h2>
        {!fresh && options === 0 ? <p className="text-sm text-muted">{t("sg.none")}</p> : null}
        {!fresh && options > 1 ? (
          <div className="grid max-h-64 gap-1 overflow-auto" role="radiogroup" aria-label={t("sg.which")}>
            {all.map((p) => (
              <label key={p.id} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm ${pick?.kind === "pallet" && pick.id === p.id ? "border-action bg-action/5" : "border-line"}`}>
                <input type="radio" checked={pick?.kind === "pallet" && pick.id === p.id} onChange={() => setPick({ kind: "pallet", id: p.id })} />
                <span className="font-semibold">{p.shipNo || p.palletNo ? t("sg.palletLine", { n: p.shipNo || p.palletNo }) : p.woNo}</span>
                {p.mixed?.length ? <span className="rounded bg-action/10 px-1.5 text-xs font-semibold">{t("sg.mixedLine", { n: p.mixed.length })}</span> : null}
                <span>{t("sg.units", { n: heNum(p.qty) })}</span>
                <span className="text-muted">→ {p.destWoNo || server(p.toCenter)}</span>
                <span className="ms-auto text-xs text-muted">{when(p.createdAt)}</span>
              </label>
            ))}
            {batches.map((b) => (
              <label key={b.batchId} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm ${pick?.kind === "batch" && pick.id === b.batchId ? "border-action bg-action/5" : "border-line"}`}>
                <input type="radio" checked={pick?.kind === "batch" && pick.id === b.batchId} onChange={() => setPick({ kind: "batch", id: b.batchId })} />
                <span className="font-semibold">{t("sg.boxesLine", { boxes: heNum(b.boxes) })}</span>
                <span>{t("sg.units", { n: heNum(b.qty) })}</span>
                <span className="text-muted">{server(b.center)}</span>
                <span className="ms-auto text-xs text-muted">{when(b.createdAt)}</span>
              </label>
            ))}
          </div>
        ) : null}
        {canLabels && pick?.kind === "pallet" ? (
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t("sg.what")}>
            {(["sign", "labels"] as const).map((w) => (
              <label key={w} className={`flex min-h-12 cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm font-semibold ${what === w ? "border-action bg-action-tint" : "border-line"}`}>
                <input type="radio" checked={what === w} onChange={() => setWhat(w)} disabled={busy} />
                {w === "sign" ? t("sg.signOnly") : t("sg.palletLabels")}
              </label>
            ))}
          </div>
        ) : null}
        {onLabels && !ownRange ? <p className="text-sm font-semibold">{t(shortLabels ? "sg.shortLabels" : "sg.newLabels", { n: heNum(Math.ceil((pallet?.qty ?? 0) / Math.max(1, Number(per) || 1))) })}</p> : null}
        {onLabels && ownRange ? (
          <div className="flex flex-wrap items-end gap-2 rounded-lg border border-line p-2">
            <label className="grid w-28 gap-1 text-sm font-semibold">
              {t("sg.fromLabel")}
              <input type="number" inputMode="numeric" min={1} className="h-12 rounded-lg border border-line bg-card px-2" value={fromIn} onChange={(e) => setFromIn(e.target.value)} disabled={busy} />
            </label>
            <label className="grid w-28 gap-1 text-sm font-semibold">
              {t("sg.toLabel")}
              <input type="number" inputMode="numeric" min={1} className="h-12 rounded-lg border border-line bg-card px-2" value={toIn} onChange={(e) => setToIn(e.target.value)} disabled={busy} />
            </label>
            <p className="pb-3 text-sm font-semibold">{rangeOk ? t("sg.labelsCount", { n: heNum(to - from + 1), all: heNum(labelCount) }) : t("sg.badRange", { n: labelCount })}</p>
          </div>
        ) : null}
        {pick?.kind === "pallet" && !onLabels ? (
          <div className="flex flex-wrap items-end gap-2">
            {/* בטלפון המדפסת בשורה משלה: שם ארוך לא עולה על הלוגו והעותקים (בעלים 2.11: "לא ניתן לקרוא במסך טלפון") */}
            <label className="grid min-w-0 flex-1 basis-56 grid-cols-[minmax(0,1fr)] gap-1 text-sm font-semibold">
              {t("common.printer")}
              <select className="h-12 w-full rounded-lg border border-line bg-card px-2" value={printerId} onChange={(e) => setPrinterId(e.target.value)} disabled={busy}>
                {a4.length === 0 ? <option value="">{t("st.noPrinters")}</option> : null}
                {a4.map((p) => (
                  <option key={p.id} value={p.id}>
                    {printerOptionLabel(p, t("sg.a4"))}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex h-12 cursor-pointer items-center gap-2 rounded-lg border border-line px-3 text-sm font-semibold">
              <input type="checkbox" className="size-5" checked={pallet?.withLogo ?? true} onChange={(e) => setLogo(e.target.checked)} disabled={busy} />
              {t("sg.logo")}
            </label>
            <label className="grid w-24 gap-1 text-sm font-semibold">
              {t("sg.copies")}
              <input type="number" min={1} max={10} className="h-12 rounded-lg border border-line bg-card px-2" value={copies} onChange={(e) => setCopies(Math.min(10, Math.max(1, Number(e.target.value) || 1)))} disabled={busy} />
            </label>
          </div>
        ) : null}
        {boxStation && (!onLabels || !ownRange) ? (
          <div className="grid gap-2 rounded-lg border border-line p-2" aria-label={t("sp.cartonsAria")}>
            <div className="flex flex-wrap items-end gap-2">
              <label className="grid w-32 grid-cols-[minmax(0,1fr)] gap-1 text-sm font-semibold">
                {t("sp.perCarton")}
                <input
                  type="number"
                  inputMode="numeric"
                  className="h-12 w-full rounded-lg border border-line bg-card px-2"
                  value={per}
                  onChange={(e) => {
                    setPer(e.target.value);
                    setCartonsIn(String(cartonsFor(pallet?.qty ?? 0, Number(e.target.value))?.cartons ?? ""));
                  }}
                  disabled={busy}
                />
              </label>
              <label className="grid w-32 grid-cols-[minmax(0,1fr)] gap-1 text-sm font-semibold">
                {t("sp.cartons")}
                <input type="number" inputMode="numeric" className="h-12 w-full rounded-lg border border-line bg-card px-2" value={cartonsIn} onChange={(e) => setCartonsIn(e.target.value)} disabled={busy} />
              </label>
              <p className="pb-3 text-sm font-semibold">
                {count ? `${t("sp.total", { n: heNum(count.total) })}${count.last ? ` · ${t("sp.lastCarton", { n: heNum(count.last) })}` : ""}` : t("sp.noPerCarton")}
              </p>
            </div>
            {count?.warning ? (
              <p className="text-sm font-semibold text-late-ink" role="alert">
                {server(count.warning)}
              </p>
            ) : null}
            {fresh && missingCartons ? <p className="text-sm text-muted">{t("sp.notPrinted")}</p> : null}
          </div>
        ) : null}
        {/* השלט שיודפס — בגודל של המדפסת שנבחרה */}
        {pallet && !onLabels ? (
          // translate="no": תרגום הדפדפן נכנס לתמונה שמודפסת ("burst" במקום פקע על השלט, בעלים 2.11)
          <div ref={sheet} translate="no" className="notranslate max-h-[50vh] overflow-auto rounded-lg border border-line bg-paper p-2">
            {/* התצוגה מוקטנת מהפינה שבה הדף מתחיל: מימין בעברית, משמאל במסך משמאל לימין — אחרת היא בורחת מהמסך */}
            <div className={isOffice(printer) ? `${dir === "rtl" ? "origin-top-right" : "origin-top-left"} scale-[0.35]` : ""} style={isOffice(printer) ? { height: "105mm" } : undefined}>
              {isOffice(printer) ? <PalletSignPage slip={slip!} copy={copy} /> : <PalletSignLabel slip={slip!} copy={copy} />}
            </div>
          </div>
        ) : null}
        <Note text={note} />
        <div className="flex gap-2">
          {/* משטח בלי תוויות: אין טווח — תוויות חדשות לפי היח׳ בקרטון (בעלים 17.11, 190397C/3: הכפתור היה נעול) */}
          <BarButton disabled={busy || !pick || (onLabels ? (ownRange ? !rangeOk : !(Number(per) > 0)) : pick.kind === "pallet" && !printerId)} onClick={() => void print()}>
            {busy ? t("sg.printing") : pick?.kind === "batch" || onLabels ? t("sg.toStickers") : t("sg.print")}
          </BarButton>
          <BarButton tone="ghost" onClick={() => onClose()}>
            {t("common.close")}
          </BarButton>
        </div>
      </div>
    </div>
  );
}
