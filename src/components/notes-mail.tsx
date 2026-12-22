/**
 * "שליחה במייל" לתעודות המסומנות (בעלים 12.11.2026: "בסימון מספר תעודות משלוח, להוסיף כפתור שליחה במייל. המערכת תציג למי נשלח, ניתן
 * להוריד או להוסיף נמענים. לינק לחתימה במייל ללקוח עם התעודות"; "גם בסימון אחת בלבד").
 *
 * לכל לקוח בסימון — מייל משלו: הנמענים מהכרטיס (מוסיפים או מורידים לשליחה הזו; "לשמור גם בכרטיס" — לפעמים הבאות), התעודות, ומה עוצר.
 * התעודות מצוירות בדפדפן (העתק, כמו בתעודה אחת — components/note-mail) ונשלחות כ־PDF, עם קישור חתימה משותף למה שעוד לא נחתם.
 * הקוד הכבד של הציור נטען רק בשליחה.
 */
import { Mail, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { BarButton } from "@/components/mes-ui";
import { deliveryPdf, getDelivery, notesMailInfo, sendNotesMail, type NotesMailGroup, type NotesMailInfo } from "@/lib/mes/api";
import { heDateTime } from "@/lib/mes/rules/delivery-status";
import { MAX_NOTE_MAILS, parseMails } from "@/lib/mes/rules/note-mail";

const MAX_PER_MAIL = 12;

type Draft = { to: string[]; adding: string; save: boolean; again: boolean; result: string; error: string; done: boolean };

export function NotesMailDialog({ ids, onClose, onDone }: { ids: string[]; onClose: () => void; onDone: (summary: string) => void }) {
  const [info, setInfo] = useState<NotesMailInfo | null>(null);
  const [loadError, setLoadError] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [sheet, setSheet] = useState<ReactNode>(null);
  const sheetRef = useRef<HTMLDivElement>(null);

  const idsKey = ids.join(",");
  useEffect(() => {
    void notesMailInfo({ data: { ids: idsKey.split(",") } })
      .then((res) => {
        if (!res.ok) return setLoadError(res.error);
        setInfo(res.data);
        setDrafts(Object.fromEntries(res.data.groups.map((g) => [g.customer, { to: g.to.length ? g.to : parseMails(g.general).mails, adding: "", save: !g.to.length && g.hasCard, again: false, result: "", error: "", done: false }])));
      })
      .catch(() => setLoadError("לא הצלחתי לבדוק לאן נשלחות התעודות. בודקים את החיבור ומנסים שוב"));
  }, [idsKey]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const patch = (customer: string, p: Partial<Draft>) => setDrafts((cur) => ({ ...cur, [customer]: { ...cur[customer]!, ...p } }));

  function add(customer: string) {
    const d = drafts[customer]!;
    const { mails, bad } = parseMails(d.adding);
    if (bad.length) return patch(customer, { error: `כתובת לא תקינה: ${bad[0]}` });
    const to = [...new Set([...d.to, ...mails])];
    if (to.length > MAX_NOTE_MAILS) return patch(customer, { error: `עד ${MAX_NOTE_MAILS} נמענים` });
    patch(customer, { to, adding: "", error: "" });
  }

  /** מה עוצר את המייל של הלקוח הזה. ריק = אפשר */
  function groupBlock(g: NotesMailGroup, d: Draft): string {
    const stop = g.notes.find((n) => n.block);
    if (stop) return `${stop.label}: ${stop.block}. מורידים אותה מהסימון`;
    if (g.notes.length > MAX_PER_MAIL) return `עד ${MAX_PER_MAIL} תעודות במייל אחד. מסמנים פחות`;
    if (!d.to.length && !parseMails(d.adding).mails.length) return "אין נמענים";
    if (d.save && !g.hasCard) return `ל${g.customer} אין כרטיס לקוח, ולכן אין לאן לשמור`;
    if (g.notes.some((n) => n.last) && !d.again) return "חלק מהתעודות כבר נשלחו. מסמנים \"לשלוח שוב\"";
    return "";
  }

  /** תעודה אחת כ־PDF (base64), מצוירת מחוץ למסך */
  async function pdfOf(id: string): Promise<string> {
    const res = await getDelivery({ data: id });
    if (!res.ok) throw new Error(res.error);
    // תעודת ייצוא: PDF עם טקסט ושדות לעריכה מהשרת (הבעלים 17.12). לא הצליח — הצילום של הדף, כמו קודם
    if (res.data.lang === "en") {
      const textPdf = await deliveryPdf({ data: { id, mark: "העתק" } }).catch(() => null);
      if (textPdf?.ok) return textPdf.data.base64;
    }
    const [{ DeliverySheet }, { sheetsClipped, sheetsToJpeg }, { jpegsToPdf, toBase64 }] = await Promise.all([import("@/components/packing-list"), import("@/lib/mes/page-raster"), import("@/lib/mes/jpeg-pdf")]);
    flushSync(() => setSheet(<DeliverySheet doc={res.data} mark="העתק" />));
    const box = sheetRef.current;
    if (!box) throw new Error("החלון נסגר באמצע");
    if (sheetsClipped(box, ".delivery-sheet")) throw new Error(`התעודה ${res.data.docNo} ארוכה מעמוד אחד, וסופה היה נחתך`);
    const pages = await sheetsToJpeg(box, ".delivery-sheet");
    flushSync(() => setSheet(null));
    return toBase64(jpegsToPdf(pages));
  }

  async function sendAll() {
    if (!info) return;
    setBusy(true);
    const sent: string[] = [];
    for (const g of info.groups) {
      const d = drafts[g.customer]!;
      if (d.done || groupBlock(g, d)) continue;
      // כתובת שהוקלדה ולא נוספה בלחיצה — נכנסת גם היא
      const to = [...new Set([...d.to, ...parseMails(d.adding).mails])];
      patch(g.customer, { error: "", result: "" });
      try {
        const pdfs: { id: string; pdf: string }[] = [];
        for (const [i, n] of g.notes.entries()) {
          setProgress(`${g.customer}: מכין תעודה ${i + 1} מתוך ${g.notes.length}…`);
          pdfs.push({ id: n.id, pdf: await pdfOf(n.id) });
        }
        setProgress(`${g.customer}: שולח…`);
        const res = await sendNotesMail({ data: { customer: g.customer, ids: g.notes.map((n) => n.id), to, save: d.save, again: d.again, pdfs } });
        if (!res.ok) throw new Error(res.error);
        const link = res.data.linked ? ` · קישור חתימה ל־${res.data.linked === 1 ? "תעודה אחת" : `${res.data.linked} תעודות`}` : "";
        const refused = res.data.refused.length ? ` · השרת סירב ל־${res.data.refused.join(", ")}` : "";
        patch(g.customer, { done: true, adding: "", result: `נשלח אל ${res.data.sentTo}${link}${refused}` });
        sent.push(g.customer);
      } catch (e) {
        setSheet(null);
        patch(g.customer, { error: `לא נשלח: ${e instanceof Error ? e.message : "שגיאה לא ידועה"}` });
      }
    }
    setProgress("");
    setBusy(false);
    if (sent.length && sent.length === info.groups.length) onDone(sent.length > 1 ? `נשלחו ${sent.length} מיילים (${sent.join(", ")})` : `המייל נשלח ל${sent[0]}`);
  }

  const ready = info ? info.groups.filter((g) => !drafts[g.customer]?.done && !groupBlock(g, drafts[g.customer]!)) : [];
  const total = info?.groups.reduce((n, g) => n + g.notes.length, 0) ?? ids.length;
  return (
    <div className="no-print fixed inset-0 z-[60] grid place-items-center bg-ink/40 p-3" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <section role="dialog" aria-modal="true" aria-labelledby="notes-mail-title" className="flex max-h-[92vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-line bg-card shadow-lg">
        <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h2 id="notes-mail-title" className="flex items-center gap-2 text-lg font-bold">
            <Mail className="size-5" aria-hidden />
            {total === 1 ? "שליחת תעודה במייל" : `שליחת ${total} תעודות במייל`}
          </h2>
          <button type="button" aria-label="סגירה" className="grid size-10 place-items-center rounded-lg hover:bg-paper" onClick={onClose} disabled={busy}>
            <X className="size-5" />
          </button>
        </header>
        <div className="grid gap-3 overflow-y-auto px-4 py-3">
          {loadError ? <p role="alert" className="text-sm font-semibold text-late-ink">{loadError}</p> : null}
          {!info && !loadError ? <p className="text-sm text-muted">בודק למי נשלח…</p> : null}
          {info?.block ? <p role="alert" className="rounded-lg bg-late px-3 py-2 text-sm font-semibold text-late-ink">{info.block}</p> : null}
          {info && info.groups.length > 1 ? <p className="text-sm text-muted">התעודות של {info.groups.length} לקוחות: לכל לקוח יוצא מייל משלו, עם התעודות שלו בלבד.</p> : null}
          {info?.groups.map((g) => {
            const d = drafts[g.customer];
            if (!d) return null;
            const block = groupBlock(g, d);
            const signable = g.notes.filter((n) => !n.signed && !n.block).length;
            const sentBefore = g.notes.filter((n) => n.last);
            return (
              <fieldset key={g.customer} data-mail-group={g.customer} className="grid gap-2 rounded-lg border border-line p-3" disabled={busy || d.done}>
                <legend className="px-1 text-base font-bold">{g.customer}</legend>
                <p className="text-sm">
                  {g.notes.map((n, i) => (
                    <span key={n.id}>
                      {i ? ", " : ""}
                      <bdi dir="ltr" className={n.block ? "text-late-ink line-through" : "font-semibold"}>{n.label}</bdi>
                      {n.signed && !n.block ? <span className="text-muted"> (נחתמה)</span> : null}
                    </span>
                  ))}
                </p>
                <p className="text-xs text-muted">
                  {signable ? (signable === 1 ? "במייל קישור לחתימה על התעודה." : `במייל קישור אחד לחתימה על ${signable} התעודות, אחת אחת או כולן יחד.`) : "כל התעודות כבר נחתמו: נשלחות בלי קישור חתימה."}
                </p>
                <div className="grid gap-1">
                  <span className="text-sm font-semibold">נשלח אל</span>
                  <ul className="flex flex-wrap gap-1.5" aria-label={`נמענים · ${g.customer}`}>
                    {d.to.map((mail) => (
                      <li key={mail} className="inline-flex items-center gap-1 rounded-full bg-paper py-1 ps-3 pe-1 text-sm">
                        <bdi dir="ltr">{mail}</bdi>
                        <button type="button" aria-label={`הסרת ${mail}`} className="grid size-7 place-items-center rounded-full hover:bg-line" onClick={() => patch(g.customer, { to: d.to.filter((m) => m !== mail), error: "" })}>
                          <X className="size-3.5" aria-hidden />
                        </button>
                      </li>
                    ))}
                    {!d.to.length ? <li className="text-sm text-muted">{g.hasCard ? "לא הוגדר מייל לקבלת תעודות. מוסיפים כתובת:" : `ל${g.customer} אין כרטיס לקוח. מוסיפים כתובת לשליחה הזו:`}</li> : null}
                  </ul>
                  <form
                    className="flex flex-wrap gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      add(g.customer);
                    }}
                  >
                    <input
                      dir="ltr"
                      value={d.adding}
                      onChange={(e) => patch(g.customer, { adding: e.target.value, error: "" })}
                      placeholder="user7@example.com"
                      aria-label={`הוספת נמען · ${g.customer}`}
                      className="h-11 min-w-0 flex-1 rounded-lg border border-line bg-card px-3 text-sm"
                    />
                    <BarButton type="submit" tone="ghost" disabled={!d.adding.trim()}>
                      הוספה
                    </BarButton>
                  </form>
                  <label className={`inline-flex items-center gap-2 text-sm ${g.hasCard ? "" : "text-muted"}`}>
                    <input type="checkbox" className="size-4" checked={d.save} disabled={!g.hasCard} onChange={(e) => patch(g.customer, { save: e.target.checked })} />
                    לשמור את הנמענים גם בכרטיס הלקוח
                  </label>
                </div>
                {sentBefore.length ? (
                  <label className="grid gap-1 rounded-lg bg-hold p-2 text-sm">
                    <span>
                      כבר נשלחו: {sentBefore.map((n) => `${n.label} (${heDateTime(n.last!.at)})`).join(", ")}
                    </span>
                    <span className="inline-flex items-center gap-2 font-semibold">
                      <input type="checkbox" className="size-4" checked={d.again} onChange={(e) => patch(g.customer, { again: e.target.checked })} />
                      לשלוח שוב
                    </span>
                  </label>
                ) : null}
                {d.result ? <p role="status" className="text-sm font-semibold text-run-ink">{d.result}</p> : d.error ? <p role="alert" className="text-sm font-semibold text-late-ink">{d.error}</p> : block && !info.block ? <p className="text-sm text-late-ink">{block}</p> : null}
              </fieldset>
            );
          })}
          {progress ? <p role="status" className="text-sm text-muted">{progress}</p> : null}
        </div>
        <footer className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">
          <BarButton disabled={busy || !info || Boolean(info.block) || !ready.length} onClick={() => void sendAll()}>
            <Mail className="size-4" />
            {busy ? "שולח…" : info && info.groups.length > 1 ? `שליחה (${ready.length} מיילים)` : "שליחה"}
          </BarButton>
          <BarButton tone="ghost" disabled={busy} onClick={onClose}>
            {info?.groups.some((g) => drafts[g.customer]?.done) ? "סגירה" : "ביטול"}
          </BarButton>
        </footer>
        {/* מצויר מחוץ למסך, לא display:none: צריך למדוד אם הוא נכנס בעמוד */}
        {sheet ? (
          <div ref={sheetRef} style={{ position: "fixed", left: "-100000px", top: 0, width: "210mm" }} aria-hidden="true">
            {sheet}
          </div>
        ) : null}
      </section>
    </div>
  );
}
