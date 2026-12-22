import { useT } from "@/lib/i18n";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { CancelDialog } from "@/components/delivery-cancel";
import { copyMarks, download1255 } from "@/components/delivery-docs";
import { CocLine } from "@/components/coc-panel";
import { CocSheet } from "@/components/coc-sheet";
import type { CocData } from "@/lib/mes/rules/coc";
import { DeliverySheet } from "@/components/packing-list";
import { DraftDetails } from "@/components/delivery-details";
import { ShipToEdit } from "@/components/ship-to-edit";
import { PriceMissingNote } from "@/components/price-missing";
import { noPrice } from "@/lib/mes/rules/price-missing";
import { BarButton, Note, Shell, TextInput } from "@/components/mes-ui";
import { noteName } from "@/lib/mes/rules/delivery-pack";
import { getDelivery, issueDelivery, logDeliveryPrint, undoSignature, type DeliveryDoc } from "@/lib/mes/api";
import { NoteMail } from "@/components/note-mail";
import { NotePdfButton } from "@/components/note-pdf-button";
import { SignLinkBox } from "@/components/sign-link-box";
import { WaSignNoteBox } from "@/components/wa-sign-note";
import { SignedNoteDialog, SignedNotePanel } from "@/components/signed-note";
import { asStatus, docLabel, heDateTime, STATUS_HINT, STATUS_LABEL, STATUS_TONE } from "@/lib/mes/rules/delivery-status";
import { noteMailBlock } from "@/lib/mes/rules/note-mail";
import { DocDateEditor } from "@/components/delivery-date";
import { sheetsToPng } from "@/lib/mes/page-raster";
import { listFloorPrinters, officePrinter, printDocumentPages, printerOptionLabel, type StationPrinter } from "@/lib/mes/printer-api";
import { waitForPrint } from "@/lib/mes/print-status";
import { printAfterPaint } from "@/lib/next-paint";
import { addA4Page, useA4Print } from "@/lib/print-page";
import { safeLocal } from "@/lib/safe-storage";
import { HashZeroLines } from "@/components/hash-zero-lines";
import { HashFixedNotes } from "@/components/hash-fixed-notes";
import { HashPreviewBox } from "@/components/hash-preview";
import { splitGuardText } from "@/lib/mes/rules/hash-zero-price";

/** חתימה מהטלפון: מי, מתי, איפה, וביטול קבלה */
function PhoneSigned({ id, pod, canUndo, onDone }: { id: string; pod: NonNullable<DeliveryDoc["podPhone"]>; canUndo: boolean; onDone: () => unknown }) {
  const { t } = useT();
  return (
    <div className="no-print mb-2 grid gap-1 text-sm">
      <p>
        {pod.whatsapp ? <b>{t("ws.note.signedBy")} · </b> : pod.byLink ? <b>נחתם בקישור · </b> : null}התקבל ע״י <b>{pod.signer}</b> · {pod.at ? heDateTime(pod.at) : ""}
        {pod.typed ? " · בהקלדת מספר, בלי סריקה" : ""}
      </p>
      {pod.whatsapp ? (
        <p className="text-muted">{pod.whatsapp}</p>
      ) : pod.byLink ? (
        <p className="text-muted">חתימה בקישור: בלי מיקום ובלי סריקה של הנייר</p>
      ) : pod.warehouse ? (
        <p className="text-muted">נחתם בטלפון במחסן · {pod.warehouse}</p>
      ) : pod.lat !== null && pod.lng !== null ? (
        <a className="font-semibold text-action-ink" target="_blank" rel="noreferrer" href={`https://www.google.com/maps?q=${pod.lat},${pod.lng}`}>
          פתיחת המיקום במפה{pod.accuracy !== null ? ` · דיוק ${Math.round(pod.accuracy)} מ׳` : ""}
        </a>
      ) : (
        <p className="text-muted">בלי מיקום</p>
      )}
      {canUndo ? <UndoToIssued id={id} label={t("ship.undoPhone.btn")} ask={t("ship.undoPhone.ask")} onDone={onDone} /> : null}
    </div>
  );
}

/**
 * החזרה ל"הונפקה" עם סיבה, בתוך המסך (P00010/26, הבעלים 16.12: "לא חוזרת להונפקה"). עד אז חלון prompt של הדפדפן: דפדפן שחוסם
 * חלונות, או ביטול בלי סיבה, לא עשו כלום ולא אמרו כלום. עכשיו: שדה סיבה ליד הכפתור, ושגיאה מהשרת מוצגת מתחתיו.
 */
function UndoToIssued({ id, label, ask, onDone }: { id: string; label: string; ask: string; onDone: () => unknown }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!open)
    return (
      <button type="button" className="h-11 w-fit rounded-lg border border-line px-3" onClick={() => setOpen(true)} data-testid="undo-open">
        {label}
      </button>
    );
  return (
    <form
      className="grid max-w-xl gap-2 rounded-lg border border-line p-3"
      data-testid="undo-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!reason.trim()) {
          setError(t("ship.undo.needReason"));
          return;
        }
        setBusy(true);
        setError("");
        const res = await undoSignature({ data: { id, reason: reason.trim() } }).catch(() => ({ ok: false as const, error: t("ship.undo.network") }));
        setBusy(false);
        if (res.ok) void onDone();
        else setError(res.error);
      }}
    >
      <label className="grid gap-1">
        <span>{ask}</span>
        <TextInput value={reason} onChange={(e) => setReason(e.target.value)} autoFocus maxLength={300} data-testid="undo-reason" />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="h-11 rounded-lg bg-action px-3 font-semibold text-white disabled:opacity-60" disabled={busy} data-testid="undo-confirm">
          {busy ? t("ship.undo.working") : label}
        </button>
        <button type="button" className="h-11 rounded-lg border border-line px-3" disabled={busy} onClick={() => { setOpen(false); setError(""); }}>
          {t("ship.undo.cancel")}
        </button>
      </div>
      {error ? <p className="text-danger" role="alert" data-testid="undo-error">{error}</p> : null}
    </form>
  );
}

/** POD-UNDO (בעלים 29.11): תעודה שסומנה "נמסרה" בלי חתימה (ביד או לפי חשבשבת), או שצילום הנייר שלה אושר — מנהל מחזיר אותה ל"הונפקה" */
function MarkedDelivered({ id, how, onDone }: { id: string; how: Exclude<DeliveryDoc["podUndo"], "">; onDone: () => unknown }) {
  const { t } = useT();
  return (
    <div className="no-print mb-2 grid gap-1 text-sm" data-testid="pod-undo">
      <p>{t(`ship.undoMarked.${how}`)}</p>
      <UndoToIssued id={id} label={t("ship.undoMarked.btn")} ask={t("ship.undoMarked.ask")} onDone={onDone} />
      <p className="text-muted">{t("ship.undoMarked.hint")}</p>
    </div>
  );
}

export const Route = createFileRoute("/_app/ship/$id")({
  validateSearch: (search: Record<string, unknown>): { print?: string } => ("print" in search ? { print: search.print === "1" ? "1" : "" } : {}),
  component: DeliveryPage,
});

function DeliveryPage() {
  const { t } = useT();
  const { id } = Route.useParams();
  const [doc, setDoc] = useState<DeliveryDoc | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [askPrint, setAskPrint] = useState(false);
  const [cocOpen, setCocOpen] = useState(false);
  // דפי ה־C.O.C שיוצאים בהדפסה הבאה: מה שהונפק עכשיו, או מהדורה שנשמרה (הדפסה חוזרת)
  const [cocPages, setCocPages] = useState<CocData[]>([]);
  // מדפסות משרד שהסוכן מצא (win:...). "" = הדפסה מהדפדפן, כמו קודם
  const [docPrinters, setDocPrinters] = useState<StationPrinter[]>([]);
  const [docPrinterId, setDocPrinterId] = useState("");
  const [printNote, setPrintNote] = useState("");
  const [cancelOpen, setCancelOpen] = useState(false);
  const [podOpen, setPodOpen] = useState(false);
  // טיוטת סריקה בלי משקל קרטון או HS CODE: מה לשאול לפני ההפקה
  const [need, setNeed] = useState<{ weights: { itemCode: string; description: string }[]; hsCode: boolean } | null>(null);
  const [info, setInfo] = useState("");
  const [mailWarn, setMailWarn] = useState("");
  const printRef = useRef<HTMLDivElement>(null);
  useA4Print();
  const cocRef = useRef<HTMLDivElement>(null);
  const search = Route.useSearch();
  const askedFromLink = useRef(false);
  const draftSave = useRef<(() => Promise<boolean>) | null>(null);

  // הגעה מהרשימה עם ?print=1 (כפתור "הדפסה" או מיד אחרי הפקה): חלון ההדפסה נפתח פעם אחת
  useEffect(() => {
    if (doc && search.print === "1" && !askedFromLink.current) {
      askedFromLink.current = true;
      setAskPrint(true);
    }
  }, [doc, search.print]);

  useEffect(() => {
    // מה שנבחר בדפדפן הזה, ואם לא — מדפסת התעודות של המפעל (בעלים 1.11: "בהפקת תעודה צריכה לצאת הדפסה אוטומטית - למשרד")
    void Promise.all([listFloorPrinters(), officePrinter()]).then(([res, plant]) => {
      if (!res.ok) return;
      const office = res.data.filter((printer) => printer.paper === "a4");
      setDocPrinters(office);
      const saved = typeof window === "undefined" ? "" : (() => { try { return safeLocal.getItem("nativ-doc-printer") ?? ""; } catch { return ""; } })();
      const fallback = plant.ok && plant.data && office.some((p) => p.id === plant.data!.id) ? plant.data.id : "";
      setDocPrinterId(office.some((p) => p.id === saved) ? saved : fallback);
    });
  }, []);

  function pickDocPrinter(value: string) {
    setDocPrinterId(value);
    try {
      safeLocal.setItem("nativ-doc-printer", value);
    } catch {
      // בלי שמירה מקומית: הבחירה נשארת רק עד רענון
    }
  }

  /** תעודה של ספק חיצוני (בעלים 10.11): יוצאת תמיד במדפסת שלו, בלי בחירה. "" = אין לו מדפסת דפים מחוברת */
  const atSupplier = (current: DeliveryDoc) => (current.partner ? (current.partner.printer?.id ?? "") : null);

  /** שליחת דפים לסוכן ההדפסה: העותקים להדפסה (מקור+העתק) או דפי ה־C.O.C */
  async function printViaAgent(kind: "note" | "coc", current: DeliveryDoc): Promise<boolean> {
    const container = kind === "note" ? printRef.current : cocRef.current;
    if (!container) return false;
    const supplierPrinter = kind === "note" ? atSupplier(current) : null;
    const printerId = supplierPrinter ?? docPrinterId;
    setPrintNote("מכין את הדפים להדפסה…");
    try {
      const pages = await sheetsToPng(container, kind === "note" ? ".delivery-sheet" : ".coc-sheet");
      const base = kind === "note" ? `${noteName(current.lang)} ${docLabel(current.docNo)}` : `C.O.C ${docLabel(current.docNo)}`;
      // אצל ספק: שם העותק בכותרת — המחשב שלו מדווח עליו, ו"הודפסה" נרשם רק כשהמקור יצא
      const marks = copyMarks(current);
      const titleOf = (i: number, n: number) => (supplierPrinter ? `${base} · ${marks[i] ?? "העתק"}` : n > 1 ? `${base} (${i + 1}/${n})` : base);
      const title = base;
      // תעודה: כל עותק (מקור, העתק) עבודת הדפסה משלו — במדפסת דו־צדדית הם לא יוצאים על שני צדי אותו דף (בעלים 1.11)
      const jobs = kind === "note" ? pages.map((page) => [page]) : [pages];
      // תעודה לא הולכת לאיבוד (בעלים 1.11): קודם כל העותקים בתור, ורק אז מחכים. בלי מדפסת זמינה הם נשמרים ויוצאים כשתתחבר מדפסת
      const sent: { printer: string; jobId: string; held: boolean }[] = [];
      for (const [i, part] of jobs.entries()) {
        const res = await printDocumentPages({ data: { keep: true, printerId, refId: current.id, title: titleOf(i, jobs.length), pages: part } });
        if (!res.ok) {
          setPrintNote(res.error);
          return false;
        }
        sent.push(res.data);
      }
      if (sent.some((s) => s.held)) {
        setPrintNote(
          supplierPrinter
            ? `המחשב של ${current.partner?.name ?? "הספק"} לא מחובר. ${title} נשמרה ותצא אצלו (${sent[0]!.printer}) כשהמחשב יתחבר`
            : `אין מדפסת זמינה. ${title} נשמרה ותודפס כשתתחבר מדפסת (${sent[0]!.printer}). רואים אותה בניהול ← מדפסות`,
        );
        return true;
      }
      for (const [i, job] of sent.entries()) {
        const prefix = sent.length > 1 ? `${i + 1}/${sent.length} · ` : "";
        if (!(await waitForPrint(job.jobId, (text) => setPrintNote(`${prefix}${job.printer}: ${text}`), 90_000))) return false;
      }
      return true;
    } catch (e) {
      setPrintNote(e instanceof Error ? e.message : "לא הצלחתי להכין את הדפים");
      return false;
    }
  }

  function reload() {
    return getDelivery({ data: id }).then((res) => {
      if (!res.ok) setError(res.error);
      else setDoc(res.data);
      return res;
    });
  }

  useEffect(() => {
    void reload();
  }, [id]);

  function openCoc(_current: DeliveryDoc) {
    setCocOpen(true);
  }

  /** הדפסת דפי C.O.C: נכנסים לסט ההדפסה, ואחרי שצוירו — לסוכן ההדפסה או מהדפדפן */
  async function printCocPages(pages: CocData[], current: DeliveryDoc) {
    setCocPages(pages);
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    if (docPrinterId) {
      await printViaAgent("coc", current);
      return;
    }
    printCoc();
  }

  function printCopies(current: DeliveryDoc) {
    document.body.dataset.print = "note";
    const removePage = addA4Page();
    const done = () => {
      document.body.dataset.print = "";
      removePage();
      window.removeEventListener("afterprint", done);
      // אחרי ההדפסה הראשונה המקור כבר יצא: הדפסה נוספת תסומן "העתק"
      void reload();
      openCoc(current);
    };
    window.addEventListener("afterprint", done);
    printAfterPaint();
  }

  async function confirmPrint(weights: Record<string, number> = {}, hsCode = "") {
    if (!doc) return;
    setAskPrint(false);
    setBusy(true);
    setError("");
    let current = doc;
    if (doc.status === "draft") {
      // מה שהוקלד בטיוטה ועוד לא נשמר נכנס לתעודה לפני שהיא יוצאת
      if (draftSave.current && !(await draftSave.current())) {
        setBusy(false);
        return;
      }
      const issued = await issueDelivery({ data: { id, weights, hsCode } });
      if (!issued.ok) {
        // בלי לפתוח שוב את חלון ההדפסה: הוא מסתיר את ההודעה ואת רשימת המשטחים שמהם מסירים (בעלים 5.11)
        setBusy(false);
        setError(issued.error);
        void reload();
        return;
      }
      if (issued.data !== true && issued.data.kind === "need") {
        setBusy(false);
        setNeed(issued.data);
        return;
      }
      setNeed(null);
      // הונפקה, אבל המייל האוטומטי ללקוח לא יצא (audit 10.12 #11): המנפיק רואה, ולא רק ההיסטוריה
      setMailWarn(issued.data === true ? "" : issued.data.autoMail === "no-address" ? t("ship.autoMail.noAddress") : t("ship.autoMail.failed"));
      const next = await reload();
      if (next.ok) {
        current = next.data;
        if (next.data.hashDoc) download1255("IMOVEIN.DOC", next.data.hashDoc);
        window.setTimeout(() => {
          if (next.data.hashPrm) download1255("IMOVEIN.PRM", next.data.hashPrm);
        }, 400);
      }
    }
    setBusy(false);
    const supplierPrinter = atSupplier(current);
    if (supplierPrinter === "") {
      setError(`ל${current.partner?.name ?? "ספק"} אין מדפסת דפים מחוברת, ולכן התעודה לא הודפסה אצלו. בניהול ← מדפסות מחברים לו מדפסת, ואז «הדפסה»`);
      void reload();
      return;
    }
    const marks = copyMarks(current).join(" + ");
    // אצל ספק "הודפסה" נרשם מהדיווח של המחשב שלו, לא כאן
    if (!supplierPrinter) void logDeliveryPrint({ data: { ids: [current.id], what: current.status === "cancelled" ? `מבוטלת · ${marks}` : current.printed ? `הדפסה חוזרת · ${marks}` : marks } });
    if (supplierPrinter || docPrinterId) {
      await printViaAgent("note", current);
      void reload();
      openCoc(current);
      return;
    }
    window.setTimeout(() => printCopies(current), 300);
  }

  function printCoc() {
    document.body.dataset.print = "coc";
    // דף A4 בלי שוליים לכל העמוד (lib/print-page): הדפים יושבים במיכל ממוקם (absolute), ושם page: a4-sheet לא חל
    const removePage = addA4Page();
    const done = () => {
      document.body.dataset.print = "";
      removePage();
      window.removeEventListener("afterprint", done);
    };
    window.addEventListener("afterprint", done);
    printAfterPaint();
  }

  return (
    <Shell
      title={doc ? `${noteName(doc.lang)} ⁦${docLabel(doc.docNo)}⁩` : "תעודת משלוח"}
      backTo="/ship"
      actions={
        <div className="no-print grid grid-cols-3 gap-2">
          <BarButton tone="ghost" onClick={() => setAskPrint(true)}>
            הדפסה
          </BarButton>
          <BarButton tone="ghost" disabled={!doc || doc.status === "cancelled" || doc.status === "shipped" || Boolean(doc.podName)} onClick={() => setCancelOpen(true)}>
            ביטול תעודה
          </BarButton>
          {doc?.status === "draft" ? (
            <BarButton disabled={busy || Boolean(doc.partner && !doc.partner.sentAt)} onClick={() => (doc.scanning ? setAskPrint(true) : void confirmPrint())}>
              {doc.partner ? "אישור והדפסה אצל הספק" : "הנפקה"}
            </BarButton>
          ) : doc?.status === "issued" ? (
            <BarButton disabled={busy} onClick={() => setPodOpen(true)}>
              קליטת חתומה
            </BarButton>
          ) : (
            <BarButton disabled>{doc ? STATUS_LABEL[asStatus(doc.status)] : ""}</BarButton>
          )}
        </div>
      }
    >
      <div className="mx-auto flex w-full max-w-[220mm] flex-1 flex-col gap-4 p-4">
        <Note text={error || printNote || info} />
        <Note text={mailWarn} />
        {doc?.partner ? (
          <p className="no-print rounded-lg border border-line border-s-4 border-s-action bg-card px-3 py-2 text-sm" role="status">
            <span className="font-semibold">תעודה של {doc.partner.name}</span>
            {doc.status === "draft"
              ? doc.partner.sentAt
                ? ` · נשלחה למשרד ${heDateTime(doc.partner.sentAt)}. באישור, מקור + העתק יוצאים אצל הספק${doc.partner.printer ? ` במדפסת ${doc.partner.printer.name}` : ""}.`
                : " · הספק עוד סורק. מאשרים אחרי שהוא לוחץ «סיימתי, שלח למשרד»."
              : doc.partner.printer
                ? ` · מודפסת אצל הספק במדפסת ${doc.partner.printer.name}${doc.printed ? " · המקור יצא" : " · המקור עוד לא יצא"}.`
                : " · "}
            {doc.partner.printer ? null : <span className="font-semibold text-[#b42318]"> לספק אין מדפסת דפים מחוברת (ניהול ← מדפסות).</span>}
          </p>
        ) : null}
        {doc?.status === "draft" && doc.scanning && !doc.partner ? (
          <p className="no-print rounded-lg border border-line border-s-4 border-s-action bg-card px-3 py-2 text-sm" role="status">
            <span className="font-semibold">בסריקת משטחים אצל {doc.scanning}</span> — השורות מתעדכנות עם כל משטח שנסרק. אפשר להנפיק גם מכאן: ההנפקה סוגרת את הסריקה עם מה שנסרק עד עכשיו.
          </p>
        ) : null}
        {doc?.status === "cancelled" ? (
          <p className="no-print rounded-lg border border-line border-s-4 border-s-[#b42318] bg-card px-3 py-2 text-sm" role="status">
            <span className="font-semibold">{t("ship.cancelled.title")}</span>
            {doc.cancelledAt ? ` · ${heDateTime(doc.cancelledAt)}` : ""}
            {doc.cancelledBy ? ` · ${t("ship.cancelled.by", { name: doc.cancelledBy })}` : ""}
            {doc.cancelReason ? ` · ${t("ship.cancelled.reason", { reason: doc.cancelReason })}` : ""}.{" "}
            {/* טיוטה שבוטלה לפני הנפקה (the owner 2.12, M00324/26): לא פעולת מלאי ולא פעולה בחשבשבת — שום כמות לא "חזרה למחסן" */}
            {doc.wasIssued ? t("ship.cancelled.issued") : t("ship.cancelled.draft")}
          </p>
        ) : null}
        {doc?.status === "issued" ? (
          <section className="no-print rounded-xl border-2 border-action bg-card p-4" aria-labelledby="next-step">
            <h2 id="next-step" className="text-base font-bold">
              התעודה הונפקה ויצאה עם הסחורה. מה הלאה?
            </h2>
            <p className="mt-1 text-sm text-muted">כשהתעודה חוזרת חתומה מהלקוח, קולטים אותה כאן. אם התעודה יצאה בטעות, מבטלים.</p>
            <div className="mt-3">
              <SignedNotePanel
                id={doc.id}
                label={docLabel(doc.docNo)}
                onDone={(summary) => {
                  setInfo(summary);
                  void reload();
                }}
              />
            </div>
            <div className="mt-3 border-t border-line pt-3">
              <button type="button" className="text-sm font-semibold text-[#b42318] hover:underline" onClick={() => setCancelOpen(true)}>
                התעודה יצאה בטעות? ביטול התעודה
              </button>
            </div>
          </section>
        ) : null}
        {/* כתובת המשלוח בתעודה שכבר הונפקה (CTO 26.11): רק לתעודה הזו, בלי שליחה חוזרת לחשבשבת, ואחריה "מקור מתוקן" פעם אחת */}
        {doc ? <ShipToEdit doc={doc} onSaved={async () => void (await reload())} onReprint={() => setAskPrint(true)} /> : null}
        {doc?.status === "issued" && !doc.podName ? (
          <section className="no-print rounded-xl border border-line bg-card p-4" aria-label="קישור חתימה ללקוח">
            <SignLinkBox id={doc.id} docNo={doc.docNo} phone={doc.phone ?? ""} />
          </section>
        ) : null}
        {/* חתימה בוואטסאפ (הבעלים 2.12): מה נשלח ומי חתם, ושליחה מכאן */}
        {doc && !doc.docNo.startsWith("H") ? <WaSignNoteBox id={doc.id} open={doc.status === "issued" && !doc.podName} onChanged={() => void reload()} /> : null}
        {doc && !noteMailBlock(doc.status, "note", doc.docNo) ? (
          <section className="no-print rounded-xl border border-line bg-card p-4" aria-label="שליחה במייל">
            <NoteMail id={doc.id} status={doc.status} docNo={doc.docNo} />
          </section>
        ) : null}
        {/* תעודת ייצוא: PDF עם טקסט ושדות לעריכה (הבעלים 17.12) */}
        {doc?.lang === "en" ? (
          <section className="no-print rounded-xl border border-line bg-card p-4" aria-label="PDF">
            <NotePdfButton id={doc.id} draft={doc.status === "draft"} />
          </section>
        ) : null}
        {/* טיוטה עם שורה בלי מחיר: יוצאת לחשבשבת ב־0 (CTO 24.11). אומרים את זה לפני ההנפקה, ושום דבר לא נעצר */}
        {doc?.status === "draft" ? <PriceMissingNote lines={doc.lines.filter((l) => noPrice(l.spec.unitPrice))} /> : null}
        {/* לפני ההנפקה: מה ייעצר ומה יתוקן בשליחה לחשבשבת, ואיזה חשבון / כרטיס פריט ייפתחו שם (CTO 24.11, תוכנית C) */}
        {doc?.status === "draft" ? <HashPreviewBox preview={doc.hashPreview} /> : null}
        {doc?.status === "draft" ? (
          <DraftDetails
            doc={doc}
            saveRef={draftSave}
            onSaved={() => {
              setError("");
              return reload();
            }}
          />
        ) : null}
        {doc ? (
          <>
            {/* הדף ברוחב A4 (210 מ״מ) — בטלפון נגלל לצד בתוך המסגרת שלו. בלי זה כל העמוד התרחב, וחלון "הדפסת תעודת משלוח"
                נפתח חתוך בפינה (בעלים 29.10, מהטלפון אחרי סריקת משטחים) */}
            <div className="screen-only min-w-0 max-w-full overflow-x-auto">
              <DeliverySheet doc={doc} mark={copyMarks(doc)[0]!} />
            </div>
            <div className="print-only" ref={printRef}>
              {copyMarks(doc).map((mark, index) => (
                <div key={index} className="delivery-copy">
                  <DeliverySheet doc={doc} mark={mark} />
                </div>
              ))}
            </div>
            <section className="no-print rounded-xl border border-line bg-card p-4">
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <span className={`rounded-md px-2 py-0.5 font-semibold ${STATUS_TONE[asStatus(doc.status)]}`}>{STATUS_LABEL[asStatus(doc.status)]}</span>
                <span className="text-muted">{doc.status === "cancelled" ? (doc.wasIssued ? t("ship.cancelled.issued") : t("ship.cancelled.draft")) : STATUS_HINT[asStatus(doc.status)]}</span>
              </p>
              <div className="mt-3 border-t border-line pt-3">
                <DocDateEditor
                  id={doc.id}
                  docDate={doc.docDate}
                  changedBy={doc.docDateChangedBy}
                  changedAt={doc.docDateChangedAt}
                  block={doc.status === "draft" ? "" : doc.status === "cancelled" ? "התעודה מבוטלת. תאריך של תעודה מבוטלת לא משנים" : "התעודה כבר הונפקה וקובץ חשבשבת שלה נבנה עם התאריך הזה, לכן אי אפשר לשנות אותו"}
                  onSaved={(text) => {
                    setInfo(text);
                    void reload();
                  }}
                />
              </div>
              {doc.podName ? (
                <div className="mt-3 border-t border-line pt-3">
                  <p className="mb-1 text-sm font-semibold">התעודה החתומה</p>
                  {doc.podPhone ? <PhoneSigned id={doc.id} pod={doc.podPhone} canUndo={doc.canUndo} onDone={reload} /> : doc.podUndo ? <MarkedDelivered id={doc.id} how={doc.podUndo} onDone={reload} /> : null}
                  {doc.podGaps.length > 0 ? (
                    <div className="rounded-lg border border-late-ink p-2 text-sm" data-testid="pod-gaps">
                      <b>פער בקבלה. הפקע נשארה פתוחה.</b>
                      <ul>
                        {doc.podGaps.map((g) => (
                          <li key={g.item}><bdi dir="ltr">{g.item}</bdi>: נשלחו {g.sent.toLocaleString("he-IL")}, התקבלו {g.received.toLocaleString("he-IL")} · {g.reason}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {doc.podPhotos.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      {doc.podPhotos.map((p) => (
                        <a key={p.url} href={p.url} target="_blank" rel="noreferrer"><img src={p.url} alt="צילום מהטלפון" className="h-24 rounded border border-line" /></a>
                      ))}
                    </div>
                  ) : null}
                  <a
                    className="text-sm font-semibold text-action-ink"
                    href={doc.podUrl}
                    download={doc.podName}
                  >
                    {doc.podName}
                  </a>
                  {doc.podMime.startsWith("image/") ? (
                    <img src={doc.podUrl} alt={t("ship.podAlt")} className="mt-2 max-h-64 rounded-lg border border-line" />
                  ) : null}
                </div>
              ) : null}
              {/* שורה במחיר 0 אינה סיבה לאי־שליחה (בעלים 24.11): היא מסומנת בנפרד, על השורה, ולא בהתראה הזו */}
              {doc.hashOn && (doc.hashStatus === "" || doc.hashStatus === "failed") && (splitGuardText(doc.hashGuard).rest || doc.hashError) && (doc.status === "issued" || doc.status === "shipped") ? (
                <p role="alert" className="mt-3 rounded-lg border border-[#e7c9a2] bg-[#fff6ea] p-3 text-sm text-[#7a4a0c]">
                  <strong>לא נשלחה לחשבשבת:</strong> {[splitGuardText(doc.hashGuard).rest, doc.hashError].filter(Boolean).join(" · ")}
                </p>
              ) : null}
              {doc.hashOn && (doc.status === "issued" || doc.status === "shipped") ? <HashZeroLines guard={doc.hashGuard} hashStatus={doc.hashStatus} lines={doc.lines} /> : null}
              {/* מה תוקן בדרך לחשבשבת (rules/hash-fit, CTO 24.11): הערה, לא סיבה לאי־שליחה */}
              {doc.hashOn && (doc.status === "issued" || doc.status === "shipped") ? <HashFixedNotes guard={doc.hashGuard} hashStatus={doc.hashStatus} /> : null}
              {/* הונפקה ועוד לא נבדקה בריצה: אותה תצוגה מקדימה. אחרי ריצה — מה שהריצה אמרה (למעלה) */}
              {(doc.status === "issued" || doc.status === "shipped") && !doc.hashGuard && !doc.hashError ? <HashPreviewBox preview={doc.hashPreview} /> : null}
              {doc.hashDoc ? (
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
                  <p className="text-sm text-muted">קובץ חשבשבת מוכן: תעודת משלוח סוכן (לכמה תעודות יחד — לשונית חשבשבת).</p>
                  <button type="button" className="h-11 rounded-lg border border-line px-3 text-sm" onClick={() => download1255("IMOVEIN.DOC", doc.hashDoc)}>
                    IMOVEIN.DOC
                  </button>
                  <button type="button" className="h-11 rounded-lg border border-line px-3 text-sm" onClick={() => download1255("IMOVEIN.PRM", doc.hashPrm)}>
                    IMOVEIN.PRM
                  </button>
                </div>
              ) : null}
            </section>
            {cocOpen ? (
              <div className="flex flex-col gap-6">
                {doc.lines.map((line) => (
                  <CocLine
                    key={`${line.jobNo}-${line.itemCode}`}
                    deliveryId={doc.id}
                    jobNo={line.jobNo}
                    title={[`פקע ${line.jobNo}`, line.description, line.itemCode].filter(Boolean).join(" · ")}
                    onPrint={(pages) => printCocPages(pages, doc)}
                  />
                ))}
                <span className="no-print text-sm text-muted">{docPrinterId ? `הדפסה למדפסת: ${docPrinters.find((p) => p.id === docPrinterId)?.name ?? ""}` : "הדפסה מהדפדפן"}</span>
              </div>
            ) : null}
            {/* סט ההדפסה של ה־C.O.C: מוסתר במסך, מודפס ב־data-print=coc ומצולם לסוכן ההדפסה */}
            <div className="coc-print" ref={cocRef} style={{ display: "none" }}>
              {cocPages.map((page, index) => (
                <div key={index} className="coc-copy">
                  <CocSheet data={page} />
                </div>
              ))}
            </div>
          </>
        ) : null}
        {askPrint && doc ? (
          <div className="no-print fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4">
            <section className="w-full max-w-md rounded-xl border border-line bg-card p-4">
              <h2 className="text-lg font-bold">הדפסת {noteName(doc.lang)}</h2>
              <p className="mt-2 text-sm">
                {doc.status === "cancelled"
                  ? "התעודה מבוטלת: העותקים יודפסו עם חותמת \"מבוטלת\" והסיבה."
                  : doc.printed
                    ? "התעודה כבר הודפסה, לכן זו הדפסה חוזרת: שני העותקים יסומנו \"העתק\". אחרי האישור ייפתח ה־C.O.C (תעודת התאמה) להנפקה."
                    : "יודפסו שני עותקים: 1 מקור, 2 העתק. אחרי האישור ייפתח ה־C.O.C (תעודת התאמה) להנפקה."}
              </p>
              {doc.status === "draft" && doc.scanning ? (
                <p className="mt-2 text-sm font-semibold" role="status">
                  הסריקה של {doc.scanning} תיסגר, והתעודה תצא עם מה שנסרק עד עכשיו.
                </p>
              ) : null}
              {doc.partner ? (
                <p className="mt-3 text-sm font-semibold" role="status">
                  {doc.partner.printer ? `מודפסת אצל ${doc.partner.name}, במדפסת ${doc.partner.printer.name}` : `ל${doc.partner.name} אין מדפסת דפים מחוברת: התעודה לא תודפס`}
                </p>
              ) : null}
              <label className={`mt-3 grid gap-1 text-sm font-semibold ${doc.partner ? "hidden" : ""}`}>
                מדפסת
                <select
                  className="h-11 rounded-md border border-line bg-card px-2 text-base font-normal"
                  value={docPrinterId}
                  onChange={(e) => pickDocPrinter(e.target.value)}
                >
                  <option value="">מהדפדפן (במחשב הזה)</option>
                  {docPrinters.map((printer) => (
                    <option key={printer.id} value={printer.id}>
                      {printer.remote ? printerOptionLabel(printer) : `${printer.name} · דרך סוכן ההדפסה`}
                    </option>
                  ))}
                </select>
              </label>
              {docPrinters.length === 0 ? (
                <p className="mt-1 text-xs text-muted">למדפסות המשרד דרך הענן: מחברים סוכן הדפסה בניהול → מדפסות.</p>
              ) : null}
              <div className="mt-4 flex gap-2">
                <BarButton disabled={busy} onClick={() => void confirmPrint()}>
                  {doc.status === "draft" ? "הנפקה והדפסה" : "אישור הדפסה"}
                </BarButton>
                <BarButton
                  tone="ghost"
                  onClick={() => {
                    setAskPrint(false);
                    if (doc) openCoc(doc);
                  }}
                >
                  בלי הדפסה
                </BarButton>
              </div>
            </section>
          </div>
        ) : null}
        {need ? (
          <div className="no-print fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" role="dialog" aria-label="חסר להפקת התעודה">
            <form
              className="grid w-full max-w-md gap-3 rounded-xl border border-line bg-card p-4"
              onSubmit={(e) => {
                e.preventDefault();
                const form = new FormData(e.currentTarget);
                const weights: Record<string, number> = {};
                for (const w of need.weights) weights[w.itemCode] = Number(String(form.get(`kg-${w.itemCode}`) ?? "").replace(",", "."));
                void confirmPrint(weights, String(form.get("hs") ?? ""));
              }}
            >
              <h2 className="text-lg font-bold">חסר להפקת התעודה</h2>
              {need.weights.map((w) => (
                <label key={w.itemCode} className="grid gap-1 text-sm">
                  <span className="font-semibold">
                    משקל קרטון בק"ג · <bdi>{w.itemCode}</bdi> {w.description}
                  </span>
                  <TextInput name={`kg-${w.itemCode}`} inputMode="decimal" required aria-label={`משקל קרטון של ${w.itemCode}`} />
                </label>
              ))}
              {need.hsCode ? (
                <label className="grid gap-1 text-sm">
                  <span className="font-semibold">HS CODE</span>
                  <TextInput name="hs" dir="ltr" required aria-label="HS CODE" />
                </label>
              ) : null}
              <p className="text-xs text-muted">נשמר לפעם הבאה של אותו מק"ט.</p>
              <div className="grid grid-cols-2 gap-2">
                <BarButton type="submit" disabled={busy}>
                  הנפקה
                </BarButton>
                <BarButton tone="ghost" onClick={() => setNeed(null)}>
                  ביטול
                </BarButton>
              </div>
            </form>
          </div>
        ) : null}
        {podOpen && doc ? (
          <SignedNoteDialog
            id={doc.id}
            label={docLabel(doc.docNo)}
            customer={doc.customer}
            onClose={() => setPodOpen(false)}
            onDone={(summary) => {
              setPodOpen(false);
              setInfo(summary);
              void reload();
            }}
          />
        ) : null}
        {cancelOpen && doc ? (
          <CancelDialog
            ids={[doc.id]}
            onClose={() => setCancelOpen(false)}
            onDone={(summary) => {
              setCancelOpen(false);
              setInfo(summary);
              void reload();
            }}
          />
        ) : null}
      </div>
    </Shell>
  );
}
