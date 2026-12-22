/**
 * במסך התעודה: "קישור חתימה ללקוח" (בעלים 5.11). נשלח ב־WhatsApp או בהעתקה, אחרי המסירה. הקישור המלא מוצג פעם אחת, כי במסד נשמר רק ה־hash.
 */
import { useCallback, useEffect, useState } from "react";
import { createSignLink, deliveryMailInfo, revokeSignLink, signLinkState, type SignLinkState } from "@/lib/mes/api";
import { heDateTime } from "@/lib/mes/rules/delivery-status";
import { signLinkMail, whatsappLink } from "@/lib/mes/rules/sign-link";

const BTN = "min-h-11 rounded-xl border border-line bg-card px-4 text-sm font-semibold";

export function SignLinkBox({ id, docNo, phone }: { id: string; docNo: string; phone: string }) {
  const [state, setState] = useState<SignLinkState | null>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [mails, setMails] = useState<string[]>([]);
  const load = useCallback(async () => {
    const r = await signLinkState({ data: { id } });
    if (r.ok) setState(r.data);
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  const text = `אות הזהב: לאישור קבלת הסחורה לפי תעודה ${docNo}, נא לחתום כאן: ${url}`;
  return (
    <div className="grid gap-2 text-sm">
      <p className="text-muted">שולחים רק אחרי שהסחורה נמסרה. מי שמחזיק בקישור יכול לחתום, והחתימה סוגרת את התעודה מיד.</p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={BTN}
          onClick={async () => {
            setError("");
            const r = await createSignLink({ data: { id, sentTo: phone } });
            if (!r.ok) return setError(r.error);
            setUrl(`${window.location.origin}/s/${r.data.token}`);
            const info = await deliveryMailInfo({ data: { id } });
            if (info.ok) setMails(info.data.to);
            await load();
          }}
        >
          {state?.status === "active" ? "קישור חדש (מבטל את הקודם)" : "קישור חתימה ללקוח"}
        </button>
        {state?.status === "active" ? (
          <button
            type="button"
            className={`${BTN} text-late-ink`}
            onClick={async () => {
              await revokeSignLink({ data: { id } });
              setUrl("");
              await load();
            }}
          >
            ביטול הקישור
          </button>
        ) : null}
      </div>
      {url ? (
        <div className="flex flex-wrap items-center gap-2">
          <a className={`${BTN} inline-flex items-center`} href={whatsappLink(phone, text)} target="_blank" rel="noreferrer">
            שליחה ב־WhatsApp
          </a>
          <a className={`${BTN} inline-flex items-center`} href={signLinkMail(mails, docNo, url)} title={mails.length > 0 ? mails.join(", ") : "אין בכרטיס מיילים לתעודות"}>
            שליחה במייל
          </a>
          <button type="button" className={BTN} onClick={() => void navigator.clipboard?.writeText(url)}>
            העתקת הקישור
          </button>
          <bdi dir="ltr" className="min-w-0 break-all text-xs" data-testid="sign-link-url">{url}</bdi>
        </div>
      ) : null}
      {state ? (
        <p>
          {state.status === "active" ? `פעיל עד ${heDateTime(state.expiresAt)}` : state.status === "expired" ? "הקישור פג. אפשר ליצור חדש." : "הקישור נחתם."}
          {state.status === "active" ? (state.openedAt ? ` · נפתח ${heDateTime(state.openedAt)}` : " · עוד לא נפתח") : ""}
        </p>
      ) : null}
      {state?.problem ? <p className="font-semibold text-late-ink">הלקוח דיווח על בעיה: {state.problem}</p> : null}
      {error ? <p className="font-semibold text-late-ink" role="alert">{error}</p> : null}
    </div>
  );
}
