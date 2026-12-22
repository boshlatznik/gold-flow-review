/**
 * חלון הדפסת תוויות מיכל (מסך התחנה, והדפסה חוזרת מהשאילתא): מדפסת המדבקות דרך סוכן ההדפסה, או מהדפדפן.
 * במסך תווית אחת לדוגמה (בעלים 3.11: "אין צורך להציג את כל המדבקות - רק אחת דוגמא").
 * התוויות מצוירות לרסטר של Brother QL ברקע כבר כשהחלון נפתח, על עותק מחוץ ל־React: הציור לא תלוי במסך שפתח אותו.
 * בלחיצה על הדפסה החלון נסגר ("בסיום ולחיצה על כפתור ההדפסה החלון ייסגר"), והשאר רץ ברקע: קבוצות של 15 נכנסות לתור ברצף, בלי לחכות
 * שהקודמת תודפס (הסוכן לוקח אותן לפי הסדר), ומה שיצא מהמדפסת מגיע ל־onNote. מה שלא הודפס חוזר ב־onFailed: התוויות האלה בלבד, בלי "העתק".
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { BoxLabelSheet } from "@/components/box-label";
import { BarButton } from "@/components/mes-ui";
import type { BoxSticker } from "@/lib/mes/box-api";
import { labelsToRaster, type RasterPage } from "@/lib/mes/label-raster";
import { wakePrintAgents } from "@/lib/mes/print-agent";
import { printOutcome } from "@/lib/mes/print-status";
import { showToast } from "@/components/toast";
import { rememberSheetNext, sheetStart } from "@/lib/mes/sheet-next-memory";
import { listFloorPrinters, printerIn, printerOptionLabel, printersFor, printLabelPages, setSheetNext, type StationPrinter } from "@/lib/mes/printer-api";
import { BrowserPrintPreview } from "@/components/browser-print-preview";
import { printInBrowser, sourcesIn } from "@/lib/mes/browser-print-dom";
import { isBrowserKind, perSheet, readSheet } from "@/lib/mes/rules/browser-print";
import { printAfterPaint } from "@/lib/next-paint";
import { useT, type T } from "@/lib/i18n";
import { holdReload } from "@/lib/new-version";

/** עד 15 תוויות בבקשה: בענן יש מגבלת גודל לבקשה (4.5MB) */
const BATCH = 15;

export type StickerNote = (text: string, finished?: boolean) => void;

/** מכאן לא צריך את החלון: גם מי שעובר מסך לא עוצר את ההדפסה */
async function sendStickers(input: {
  boxes: BoxSticker[];
  raster: Promise<RasterPage[]>;
  printer: StationPrinter;
  centerId: string;
  tr: Pick<T, "t" | "server">;
  onNote?: StickerNote;
  onFailed?: (boxes: BoxSticker[], why: string) => void;
}) {
  const { boxes, printer, centerId, tr, onNote, onFailed } = input;
  let last = "";
  const note = (text: string, finished = false) => {
    if (text === last) return;
    last = text;
    onNote?.(text, finished);
  };
  note(tr.t("st.labelsSending", { n: boxes.length, printer: printer.name }));
  const jobs: { id: string; from: number; to: number }[] = [];
  const notPrinted: BoxSticker[] = [];
  let why = "";
  const failed = (list: BoxSticker[], text: string) => {
    notPrinted.push(...list);
    why ||= text;
    note(text);
  };
  // עד שכל המנות בתור, מסך שמתעדכן לגרסה חדשה לא נטען מחדש
  const release = holdReload();
  try {
    const pages = await input.raster;
    for (let i = 0; i < pages.length; i += BATCH) {
      const part = pages.slice(i, i + BATCH);
      const res = await printLabelPages({ data: { printerId: printer.id, centerId, refId: boxes[0]?.id ?? "", pages: part } });
      if (!res.ok) {
        // מה שכבר בתור נשאר בתור, ומה שלא נשלח חוזר לחלון
        failed(boxes.slice(i), tr.server(res.error));
        break;
      }
      jobs.push({ id: res.data.jobId, from: i, to: i + part.length });
    }
  } catch (e) {
    failed(boxes.slice(jobs.at(-1)?.to ?? 0), e instanceof Error ? tr.server(e.message) : tr.t("st.labelsFail"));
  } finally {
    release();
  }
  // עד הסוף גם אם אחת נכשלה: הבאה בתור עדיין תודפס אם המדפסת חזרה, וחשוב לדעת בדיוק מה לא יצא
  let waiting = false;
  let cancelled = false;
  for (const job of jobs) {
    const out = await printOutcome(job.id, (text) => note(`${printer.name}: ${tr.server(text)}`));
    if (out === "failed") failed(boxes.slice(job.from, job.to), last);
    if (out === "waiting") waiting = true;
    if (out === "cancelled") cancelled = true;
  }
  // גם אחרי שעברו מסך (משטח שמרוקן את התחנה חוזר לרשימה): העובד חייב לדעת שהמדבקות לא יצאו (בעלים 8.11, 191892/1)
  if (notPrinted.length) showToast(`${notPrinted.length} מדבקות לא הודפסו. ${why}`, "error");
  else if (cancelled) note(tr.t("st.labelsCancelled"), true);
  else if (waiting) showToast(`המדבקות עדיין לא הודפסו. ${last}`, "error");
  if (notPrinted.length) onFailed?.(notPrinted, why);
  else if (!waiting && !cancelled) note(tr.t("st.labelsPrinted", { n: boxes.length, printer: printer.name }), true);
}

export function StickerPrintDialog({
  boxes,
  centerId,
  reprint = false,
  labelPrinters,
  defaultPrinterId,
  why = "",
  autoSend = false,
  onClose,
  onNote,
  onFailed,
}: {
  /** משטח חדש לפי נתוני המשטח: לחיצה אחת במסך העובד — המדבקות נשלחות מיד למדפסת של התחנה, בלי לחיצה נוספת כאן */
  autoSend?: boolean;
  boxes: BoxSticker[];
  centerId: string;
  /** הדפסה חוזרת מהשאילתא: כותרת שאומרת שהתוויות מסומנות "העתק" */
  reprint?: boolean;
  /** מדפסות המדבקות, כשהמסך כבר טען אותן */
  labelPrinters?: StationPrinter[];
  /** מדפסת המדבקות של התחנה */
  defaultPrinterId?: string;
  /** החלון חזר אחרי הדפסה שלא יצאה: הסיבה */
  why?: string;
  onClose: () => void;
  /** מה קורה בהדפסה אחרי שהחלון נסגר */
  onNote?: StickerNote;
  /** תוויות שלא הודפסו: לפתוח את החלון שוב, עליהן בלבד */
  onFailed?: (boxes: BoxSticker[], why: string) => void;
}) {
  const [printers, setPrinters] = useState<StationPrinter[]>(labelPrinters ?? []);
  const [printerId, setPrinterId] = useState(() => printerIn(labelPrinters ?? [], defaultPrinterId));
  const [note, setNote] = useState(why);
  const ref = useRef<HTMLDivElement>(null);
  const raster = useRef<Promise<RasterPage[]> | null>(null);
  /** נשלח כבר (autoSend רץ פעם אחת גם כש־React מריץ את הפתיחה פעמיים) */
  const sent = useRef(false);
  const { t, server, dir } = useT();
  const sample = useMemo(() => boxes.slice(0, 1), [boxes]);
  const chosen = printers.find((p) => p.id === printerId);
  const browser = isBrowserKind(chosen?.kind);
  // גיליון מדבקות: "להתחיל מתווית n" — ממה שנזכר במדפסת, והעובד יכול לשנות (גיליון שחציו נוצל)
  const [start, setStart] = useState(() => sheetStart(chosen));
  useEffect(() => setStart(sheetStart(chosen)), [chosen?.id, chosen?.next]); // eslint-disable-line react-hooks/exhaustive-deps
  const per = chosen?.kind === "a4-label-sheet" ? perSheet(readSheet(chosen.layout?.sheet)) : 0;

  useEffect(() => {
    void wakePrintAgents().catch(() => undefined);
    if (!labelPrinters?.length) {
      void listFloorPrinters()
        .then((res) => {
          if (!res.ok) return setNote(server(res.error));
          // תווית מיכל — רק מדפסות מדבקות (בעלים 1.11)
          const labels = printersFor(res.data, "label");
          setPrinters(labels);
          setPrinterId(printerIn(labels, defaultPrinterId));
        })
        .catch(() => setNote(t("st.labelsFail")));
    }
    const holder = ref.current;
    if (holder && !raster.current) {
      // עותק מחוץ ל־React: אם החלון נסגר או שעוברים מסך באמצע, הציור ממשיך
      const stage = holder.cloneNode(true) as HTMLElement;
      stage.classList.add("sticker-stage", "no-print");
      document.body.appendChild(stage);
      const drawing = labelsToRaster(stage);
      raster.current = drawing;
      void drawing.catch(() => undefined).finally(() => stage.remove());
    }
    // יש מדפסת לתחנה: שולחים מיד, פעם אחת. אין — החלון נשאר, ובוחרים בו
    if (autoSend && !sent.current && printerIn(labelPrinters ?? [], defaultPrinterId)) print();
  }, []);

  function print() {
    const printer = printers.find((p) => p.id === printerId);
    if (!printer) return;
    // מדפסת דפדפן (גיליון A4 / גליל / A4): חלון ההדפסה של הדפדפן עם הדף הנכון, בלי סוכן (the owner 9.12)
    if (isBrowserKind(printer.kind) && ref.current) {
      sent.current = true;
      const items = sourcesIn(ref.current, ".box-label");
      const from = start;
      void printInBrowser(items, printer.kind, printer.layout ?? {}, from).then(async (pages) => {
        if (!pages) return onNote?.(t("bp.failed"), true);
        if (printer.kind === "a4-label-sheet") {
          const moved = await setSheetNext({ data: { printerId: printer.id, start: from, count: items.length } }).catch(() => null);
          if (moved?.ok) rememberSheetNext(printer.id, moved.data.next);
        }
        onNote?.(t("bp.opened", { n: items.length, printer: printer.name }), true);
      });
      onClose();
      return;
    }
    if (!raster.current) return;
    sent.current = true;
    onClose();
    void sendStickers({ boxes, raster: raster.current, printer, centerId, tr: { t, server }, onNote, onFailed });
  }

  return (
    <>
      <div className="pallet-print fixed inset-0 z-[70] overflow-auto bg-ink/40 p-4">
        <div className="no-print mx-auto mb-3 flex max-w-[120mm] flex-col gap-2 rounded-md border border-line bg-card p-3" dir={dir}>
          {reprint ? <p className="text-sm font-semibold">{t("sg.reprintLabels", { n: boxes.length })}</p> : null}
          <label className="grid gap-1 text-sm font-semibold">
            {t("common.printer")}
            <select className="h-11 rounded-md border border-line bg-card px-2 text-base font-normal" value={printerId} onChange={(e) => setPrinterId(e.target.value)}>
              {printers.length === 0 ? <option value="">{t("st.noLabelPrinter")}</option> : null}
              {printers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.remote ? printerOptionLabel(p) : `${p.name} · ${p.queueName}`}
                </option>
              ))}
            </select>
          </label>
          {per ? (
            <label className="grid w-40 gap-1 text-sm font-semibold">
              {t("bp.start")}
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={per}
                className="h-11 rounded-md border border-line bg-card px-2 text-base font-normal"
                value={start}
                onChange={(e) => setStart(Math.min(per, Math.max(1, Math.round(Number(e.target.value) || 1))))}
              />
              <span className="text-xs font-normal text-muted">{t("bp.startHint", { n: start, of: per })}</span>
            </label>
          ) : null}
          {boxes.length > 1 ? <p className="text-sm text-muted">{t("st.sampleNote", { n: boxes.length })}</p> : null}
          {note ? <p className="text-sm font-semibold">{note}</p> : null}
          <div className="flex flex-wrap gap-2">
            <BarButton disabled={!printerId} onClick={print}>
              {t("st.printN", { n: boxes.length })}
            </BarButton>
            <BarButton tone="ghost" onClick={printAfterPaint}>
              {t("st.browserPrint")}
            </BarButton>
            <BarButton tone="ghost" onClick={onClose}>
              {t("common.close")}
            </BarButton>
          </div>
        </div>
        {browser && chosen ? (
          <div className="mx-auto max-w-[120mm]">
            <BrowserPrintPreview holder={ref} selector=".box-label" kind={chosen.kind ?? ""} layout={chosen.layout ?? {}} start={start} label={t("bp.preview")} />
          </div>
        ) : (
          <div translate="no" className="no-print notranslate" aria-label={t("st.sampleLabel")}>
            <BoxLabelSheet boxes={sample} />
          </div>
        )}
      </div>
      {/* כל התוויות, בלי להופיע במסך: להדפסה מהדפדפן, וממנן העותק שמצויר למדפסת */}
      <div ref={ref} translate="no" className="notranslate sticker-holder">
        <BoxLabelSheet boxes={boxes} />
      </div>
    </>
  );
}
