/**
 * הדפסת תעודה למדפסת המשרד בלי לעזוב את המסך (בעלים 9.11: "הפקת תעודה תשלח ישירות למדפסת המשרד").
 * מסך הסריקה בטלפון: הדפים נבנים מחוץ למסך, מצטלמים ונשלחים לסוכן, ובינתיים ממשיכים לסרוק. כמה תעודות ברצף — בתור.
 * כל עותק (מקור, העתק) עבודת הדפסה משלו, כמו במסך התעודה. בלי מדפסת זמינה התעודה נשמרת ויוצאת כשתתחבר.
 */
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { copyMarks } from "@/components/delivery-docs";
import { DeliverySheet } from "@/components/packing-list";
import { useT } from "@/lib/i18n";
import { logDeliveryPrint, type DeliveryDoc } from "@/lib/mes/api";
import { sheetsToPng } from "@/lib/mes/page-raster";
import { holdReload } from "@/lib/new-version";
import { officePrinter, printDocumentPages } from "@/lib/mes/printer-api";
import { waitForPrint } from "@/lib/mes/print-status";
import { noteName } from "@/lib/mes/rules/delivery-pack";
import { docLabel } from "@/lib/mes/rules/delivery-status";

export function useNoteOfficePrint() {
  const { t, server } = useT();
  const holder = useRef<HTMLDivElement>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const [doc, setDoc] = useState<DeliveryDoc | null>(null);
  const [note, setNote] = useState("");
  /** נשלחה או נשמרה למדפסת: מהתעודה לא צריך להדפיס שוב */
  const [sent, setSent] = useState(false);

  async function run(current: DeliveryDoc) {
    setNote(t("ss.printing"));
    setSent(false);
    const release = holdReload();
    try {
      const plant = await officePrinter();
      if (!plant.ok) return setNote(server(plant.error));
      if (!plant.data) return setNote(t("ss.noOfficePrinter"));
      flushSync(() => setDoc(current));
      if (!holder.current) return setNote(t("ss.noOfficePrinter"));
      await Promise.all(Array.from(holder.current.querySelectorAll("img")).map((img) => img.decode().catch(() => undefined)));
      const pages = await sheetsToPng(holder.current, ".delivery-sheet");
      const title = `${noteName(current.lang)} ${docLabel(current.docNo)}`;
      const jobs: { printer: string; jobId: string; held: boolean }[] = [];
      for (const [i, page] of pages.entries()) {
        const res = await printDocumentPages({ data: { keep: true, printerId: plant.data.id, refId: current.id, title: pages.length > 1 ? `${title} (${i + 1}/${pages.length})` : title, pages: [page] } });
        if (!res.ok) return setNote(server(res.error));
        jobs.push(res.data);
      }
      setSent(true);
      void logDeliveryPrint({ data: { ids: [current.id], what: copyMarks(current).join(" + ") } });
      if (jobs.some((job) => job.held)) return setNote(t("ss.printHeld", { printer: jobs[0]!.printer }));
      for (const job of jobs) await waitForPrint(job.jobId, (text) => setNote(`${job.printer}: ${server(text)}`), 90_000);
    } catch (e) {
      setNote(e instanceof Error ? server(e.message) : t("sg.fail"));
    } finally {
      release();
      setDoc(null);
    }
  }

  const print = (current: DeliveryDoc) => {
    queue.current = queue.current.then(() => run(current));
  };

  // מחוץ למסך ולא מוסתר: צריך מידות אמיתיות לצילום. translate="no": תרגום הדפדפן נכנס לתמונה שמודפסת
  const stage = doc ? (
    <div ref={holder} aria-hidden translate="no" className="notranslate" style={{ position: "fixed", left: "-100000px", top: 0, width: "210mm" }}>
      {copyMarks(doc).map((mark, index) => (
        <div key={index} className="delivery-copy">
          <DeliverySheet doc={doc} mark={mark} />
        </div>
      ))}
    </div>
  ) : null;

  return { print, note, sent, stage };
}
