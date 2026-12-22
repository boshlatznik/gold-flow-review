/**
 * כפתור "שליחה במייל" של תעודת משלוח (בעלים 4.11: "כפתור שליחה ישירה למייל שמוגדר כמייל קבלת תעודות משלוח (ניתן גם לכמה מיילים יחד)"):
 * לחיצה אחת שולחת לכתובות שבכרטיס הלקוח, והן כתובות ליד הכפתור. אין כתובות: הלחיצה פותחת שדה שנשמר בכרטיס. כבר נשלחה: שואלים לפני שליחה נוספת.
 * התעודה מצוירת בדפדפן בלי להראות אותה, מסומנת "העתק" (המקור נשאר להדפסה), ונשלחת כ־PDF.
 * הקוד הכבד של הציור נטען רק בלחיצה, כדי שמסך התעודות לא יגדל.
 */
import { Link } from "@tanstack/react-router";
import { Mail } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { BarButton, TextInput } from "@/components/mes-ui";
import { showToast } from "@/components/toast";
import { deliveryMailInfo, deliveryPdf, getDelivery, saveNoteMails, sendDeliveryMail, type NoteMailInfo } from "@/lib/mes/api";
import { heDateTime } from "@/lib/mes/rules/delivery-status";
import { noteMailBlock } from "@/lib/mes/rules/note-mail";

const SEND = "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-line bg-card px-4 text-sm font-semibold hover:bg-paper disabled:cursor-not-allowed disabled:opacity-50";
const LINK = "font-semibold text-action-ink hover:underline";

export function NoteMail({ id, status, docNo, onSent, children }: { id: string; status: string; docNo: string; onSent?: () => void; children?: ReactNode }) {
  const [info, setInfo] = useState<NoteMailInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [again, setAgain] = useState(false);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [sheet, setSheet] = useState<ReactNode>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const canSend = !noteMailBlock(status, "note", docNo);

  const refresh = useCallback(async () => {
    try {
      const res = await deliveryMailInfo({ data: id });
      if (!res.ok) return setError(res.error);
      setInfo(res.data);
    } catch {
      setError("לא הצלחתי לבדוק לאן נשלחת התעודה. בודקים את החיבור ומרעננים");
    }
  }, [id]);

  useEffect(() => {
    setInfo(null);
    setError("");
    setNote("");
    setAgain(false);
    setEditing(false);
    if (canSend) void refresh();
  }, [canSend, refresh]);

  function edit() {
    // השדה כבר פתוח: לחיצה נוספת לא מוחקת את מה שהוקלד
    if (editing) return;
    setAgain(false);
    setError("");
    setText(info?.to.length ? info.to.join(", ") : (info?.general ?? ""));
    setEditing(true);
  }

  async function save() {
    setBusy(true);
    setError("");
    try {
      const res = await saveNoteMails({ data: { id, mails: text } });
      if (!res.ok) return setError(res.error);
      setEditing(false);
      setNote("הכתובות נשמרו בכרטיס הלקוח");
      await refresh();
    } catch {
      setError("הכתובות לא נשמרו. בודקים את החיבור ומנסים שוב");
    } finally {
      setBusy(false);
    }
  }

  async function send(resend: boolean) {
    if (!info) return;
    setAgain(false);
    setError("");
    setBusy(true);
    setNote("מכין את התעודה…");
    try {
      const res = await getDelivery({ data: id });
      if (!res.ok) throw new Error(res.error);
      // תעודת ייצוא: PDF עם טקסט ושדות לעריכה מהשרת (הבעלים 17.12). לא הצליח — הצילום של הדף, כמו קודם
      const textPdf = res.data.lang === "en" ? await deliveryPdf({ data: { id, mark: "העתק" } }).catch(() => null) : null;
      if (textPdf?.ok) {
        setNote("שולח…");
        const sentText = await sendDeliveryMail({ data: { id, to: info.to, pdf: textPdf.data.base64, again: resend } });
        if (!sentText.ok) throw new Error(sentText.error);
        setNote("");
        if (sentText.data.refused.length) showToast(`התעודה נשלחה אל ${sentText.data.sentTo}. השרת סירב ל־${sentText.data.refused.join(", ")}`, "error");
        else showToast(`התעודה נשלחה אל ${sentText.data.sentTo}`);
        onSent?.();
        setBusy(false);
        await refresh();
        return;
      }
      const [{ DeliverySheet }, { sheetsClipped, sheetsToJpeg }, { jpegsToPdf, toBase64 }] = await Promise.all([import("@/components/packing-list"), import("@/lib/mes/page-raster"), import("@/lib/mes/jpeg-pdf")]);
      flushSync(() => setSheet(<DeliverySheet doc={res.data} mark="העתק" />));
      const box = sheetRef.current;
      if (!box) throw new Error("החלון נסגר באמצע");
      // אין עמוד שני: סוף התעודה היה נחתך, ומי ששולח בלחיצה אחת לא רואה את הדף
      if (sheetsClipped(box, ".delivery-sheet")) throw new Error("התעודה ארוכה מעמוד אחד, וסופה היה נחתך");
      const pages = await sheetsToJpeg(box, ".delivery-sheet");
      setNote("שולח…");
      const sent = await sendDeliveryMail({ data: { id, to: info.to, pdf: toBase64(jpegsToPdf(pages)), again: resend } });
      if (!sent.ok) throw new Error(sent.error);
      setNote("");
      if (sent.data.refused.length) showToast(`התעודה נשלחה אל ${sent.data.sentTo}. השרת סירב ל־${sent.data.refused.join(", ")}`, "error");
      else showToast(`התעודה נשלחה אל ${sent.data.sentTo}`);
      onSent?.();
    } catch (e) {
      setNote("");
      // גם בהודעה כללית: אם החלון נסגר בינתיים, השורה כאן כבר לא על המסך
      const text = `התעודה לא נשלחה: ${e instanceof Error ? e.message : "שגיאה לא ידועה"}`;
      setError(text);
      showToast(text, "error");
    }
    setSheet(null);
    setBusy(false);
    await refresh();
  }

  function press() {
    if (!info) return;
    if (!info.to.length) return edit();
    if (info.last) return setAgain(true);
    void send(false);
  }

  if (!canSend) return children ? <div className="flex flex-wrap gap-2">{children}</div> : null;
  const to = info?.to ?? [];
  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="flex flex-wrap gap-2">
        {children}
        <button type="button" className={SEND} disabled={!info || busy || editing || Boolean(info.block) || (!info.hasCard && !to.length)} onClick={press}>
          <Mail className="size-4" />
          {busy ? "שולח…" : info?.last ? "שליחה שוב במייל" : "שליחה במייל"}
        </button>
      </div>
      {/* גובה קבוע מראש: השורה לא מזיזה את הכפתורים כשהכתובות נטענות */}
      <div className="min-h-5 min-w-0 text-xs text-muted [overflow-wrap:anywhere]">
        {!info ? null : info.block ? (
          <span>{info.block}</span>
        ) : !info.hasCard ? (
          <span>
            ל{info.customer} אין כרטיס לקוח, ולכן אין לאן לשמור מייל.{" "}
            <Link to="/customers/new" search={{ name: info.customer } as never} className={LINK}>
              פתיחת כרטיס
            </Link>
          </span>
        ) : to.length ? (
          <span>
            אל <bdi dir="ltr">{to.join(", ")}</bdi> ·{" "}
            <button type="button" className={LINK} onClick={edit}>
              שינוי
            </button>
          </span>
        ) : (
          <span>
            ל{info.customer} עוד לא הוגדר מייל לקבלת תעודות משלוח ·{" "}
            <button type="button" className={LINK} onClick={edit}>
              הגדרה
            </button>
          </span>
        )}
        {info?.last ? (
          <span className="block">
            {info.last.detail} · {heDateTime(info.last.at)}
            {info.last.by ? ` · ${info.last.by}` : ""}
          </span>
        ) : null}
      </div>
      {again && info?.last ? (
        <div className="grid gap-2 rounded-lg bg-hold p-2 text-sm" role="alertdialog" aria-label="שליחה נוספת במייל">
          <p className="min-w-0 [overflow-wrap:anywhere]">
            התעודה כבר נשלחה ב־{heDateTime(info.last.at)}. לשלוח שוב אל <bdi dir="ltr">{to.join(", ")}</bdi>?
          </p>
          <div className="flex flex-wrap gap-2">
            <BarButton onClick={() => void send(true)}>כן, לשלוח שוב</BarButton>
            <BarButton tone="ghost" onClick={() => setAgain(false)}>
              ביטול
            </BarButton>
          </div>
        </div>
      ) : null}
      {editing ? (
        <form
          className="grid gap-2 rounded-lg bg-paper p-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          onKeyDown={(e) => {
            // Esc סוגר את השדה, לא את כל המגירה
            if (e.key !== "Escape") return;
            e.stopPropagation();
            setEditing(false);
          }}
        >
          <label className="grid gap-1 text-sm font-semibold">
            מיילים לקבלת תעודות משלוח (כמה: מופרדים בפסיק)
            <TextInput dir="ltr" value={text} onChange={(e) => setText(e.target.value)} placeholder="user5@example.com, user6@example.com" autoFocus />
          </label>
          <div className="flex flex-wrap gap-2">
            <BarButton type="submit" disabled={busy}>
              שמירה בכרטיס
            </BarButton>
            <BarButton tone="ghost" onClick={() => setEditing(false)}>
              ביטול
            </BarButton>
          </div>
        </form>
      ) : null}
      {error ? (
        <p className="text-sm font-semibold text-late-ink [overflow-wrap:anywhere]" role="alert">
          {error}
        </p>
      ) : note ? (
        <p className="text-sm text-muted" role="status">
          {note}
        </p>
      ) : null}
      {/* מצויר מחוץ למסך, לא display:none: צריך למדוד אם הוא נכנס בעמוד */}
      {sheet ? (
        <div ref={sheetRef} style={{ position: "fixed", left: "-100000px", top: 0, width: "210mm" }} aria-hidden="true">
          {sheet}
        </div>
      ) : null}
    </div>
  );
}
