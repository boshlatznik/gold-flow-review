/**
 * תיבת ההזמנות ב־Gmail: חיבור (כתובת + App Password) ומסך בקרה.
 * חיבור פעיל / מנותק, משיכה אחרונה, כמה נקלטו, כמה ממתינים לאישור, כמה נכשלו, השגיאה האחרונה,
 * "משוך עכשיו" לבדיקה, וניתוק שעוצר את המשיכה בלי למחוק את התור. הסיסמה לא מוצגת אחרי החיבור.
 * למידה: רשימת מה שסונן כ"לא הזמנה" עם "זו הזמנה, פספסת" (דוגמה חיובית + חזרה לתור). דחייה בתור = דוגמה שלילית.
 */
import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { BarButton, Note, TextInput, useProfile } from "@/components/mes-ui";
import { hasRole } from "@/lib/mes/rules/roles";
import { plantTime } from "@/components/job-moves";
import { connectGmail, disconnectGmail, gmailStatus, listFilteredMail, markMissedOrder, pullGmailNow, type FilteredMail, type GmailStatus } from "@/lib/mes/api";
import { heNum } from "@/lib/mes/catalog";
import { useT } from "@/lib/i18n";
import { IntakeAlert } from "@/components/intake-alert";

export function GmailInboxPanel() {
  // חיבור / ניתוק התיבה — הגדרה ראשונית, לבעלים בלבד (16.10.2026). המיילים שסוננו — לכל מי שרואה את הלשונית
  const owner = hasRole(useProfile(), "owner");
  const { t } = useT();
  const [status, setStatus] = useState<GmailStatus | null>(null);
  const [address, setAddress] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [filtered, setFiltered] = useState<FilteredMail[]>([]);
  const [marking, setMarking] = useState("");

  const load = useCallback(async () => {
    const res = await gmailStatus();
    if (!res.ok) setError(res.error);
    else {
      setStatus(res.data);
      setAddress((cur) => cur || res.data.address);
    }
  }, []);
  const loadFiltered = useCallback(async () => {
    const res = await listFilteredMail();
    if (res.ok) setFiltered(res.data);
  }, []);
  useEffect(() => {
    void load();
    void loadFiltered();
  }, [load, loadFiltered]);

  async function missed(mail: FilteredMail) {
    if (!window.confirm(`לסמן "${mail.subject || "(בלי נושא)"}" כהזמנה? המסנן ילמד מהשולח, הנושא וצורת הקבצים, והמייל יעבור ל"ממתין לאישור".`)) return;
    setMarking(mail.id);
    setError("");
    const res = await markMissedOrder({ data: mail.id });
    setMarking("");
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setInfo(res.data.requeued ? `למדתי: "${res.data.subject}" היא הזמנה. המייל עבר ל"ממתין לאישור".` : `למדתי: "${res.data.subject}" היא הזמנה. המייל כבר לא בתיבה, אז נשמרה רק הלמידה.`);
    void loadFiltered();
    void load();
  }

  async function connect() {
    setBusy(true);
    setError("");
    setInfo("");
    const res = await connectGmail({ data: { address, password } });
    setBusy(false);
    // הסיסמה לא נשארת על המסך, גם אם החיבור נכשל
    setPassword("");
    if (!res.ok) {
      setError(res.error);
      void load();
      return;
    }
    setStatus(res.data);
    setEditing(false);
    setInfo(`מחובר ל־${res.data.address}. ההזמנות נמשכות פעם בשעה.`);
  }

  async function pull() {
    setBusy(true);
    setError("");
    const res = await pullGmailNow();
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatus(res.data.status);
    void loadFiltered();
    if (!res.data.ran) setInfo("משיכה אחרת כבר רצה, או שהתיבה מנותקת.");
    else setInfo(`נמשכו ${heNum(res.data.read)} הודעות · ${heNum(res.data.saved)} הזמנות לתור · ${heNum(res.data.notOrders)} לא הזמנה (נשארו בתיבה) · ${heNum(res.data.duplicates)} כפולות · ${heNum(res.data.failed)} נכשלו${res.data.reviewed ? ` · ${heNum(res.data.reviewed)} מהתור נבדקו מחדש` : ""}`);
  }

  async function disconnect() {
    if (!window.confirm("לנתק את תיבת ההזמנות? המשיכה תיעצר והסיסמה תימחק. מה שכבר בתור נשאר.")) return;
    setBusy(true);
    const res = await disconnectGmail();
    setBusy(false);
    if (!res.ok) setError(res.error);
    else {
      setStatus(res.data);
      setInfo("התיבה נותקה. התור נשאר.");
    }
  }

  const connected = status?.connected ?? false;
  const showForm = !connected || editing;

  return (
    <section className="grid gap-3 rounded-xl border border-line bg-card p-4" aria-label="תיבת הזמנות">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-bold">תיבת ההזמנות (Gmail)</h2>
          <p className="text-sm text-muted">תיבה אחת שמרכזת הזמנות. תיבות העובדים לא נסרקות. xAI בודק כל מייל: רק הזמנה (לקוח, פריט וכמות או מספר הזמנה) מגיעה ל"ממתין לאישור", ושום הזמנה לא נפתחת בלי מנהל. השאר נשאר בתיבה. מייל שנקלט מקבל תווית "נקלט" ונשאר בתיבה שבוע לפני שהוא עובר לאשפה.</p>
        </div>
        <span className={`rounded-full px-3 py-1 text-sm font-semibold ${connected ? "bg-run text-run-ink" : "bg-hold text-hold-ink"}`}>
          {connected ? "מחובר" : status?.status === "disconnected" ? "מנותק" : "לא מחובר"}
        </span>
      </div>
      <Note text={error || info} />

      {connected && status ? <IntakeAlert health={{ stale: status.stale, lastOkPullAt: status.lastOkPullAt, aiDown: status.aiDown }} /> : null}

      {status && status.status !== "none" ? (
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
          <Stat k="תיבה" v={status.address || "—"} />
          <Stat k="משיכה אחרונה" v={status.lastPullAt ? plantTime(status.lastPullAt) : "עוד לא"} />
          <Stat k={t("mail.lastOkPull")} v={status.lastOkPullAt ? plantTime(status.lastOkPullAt) : t("mail.neverOk")} bad={connected && !status.lastOkPullAt} />
          <Stat k="נקלטו" v={heNum(status.pulledTotal)} />
          <Stat k="ממתינים לאישור" v={heNum(status.pending)} link />
          <Stat k="לא הזמנה" v={heNum(status.notOrders)} />
          <Stat k="נכשלו" v={heNum(status.failedTotal)} />
          <Stat k="שגיאה אחרונה" v={status.lastError || "אין"} bad={Boolean(status.lastError)} />
        </dl>
      ) : null}

      {connected && !editing ? (
        <div className="flex flex-wrap gap-2">
          <BarButton tone="deep" disabled={busy} onClick={() => void pull()}>
            {busy ? "מושך…" : "משוך עכשיו"}
          </BarButton>
          {owner ? (
            <>
              <BarButton tone="ghost" disabled={busy} onClick={() => setEditing(true)}>
                החלפת סיסמה / תיבה
              </BarButton>
              <BarButton tone="ghost" disabled={busy} onClick={() => void disconnect()}>
                ניתוק
              </BarButton>
            </>
          ) : null}
        </div>
      ) : null}

      {connected && filtered.length ? (
        <details className="rounded-lg border border-line" open={filtered.length <= 8}>
          <summary className="cursor-pointer px-3 py-2 font-semibold">
            סוננו כ"לא הזמנה" בשבועיים האחרונים ({heNum(filtered.length)}) — הזמנה שפספסתי? לחצו "זו הזמנה" ואלמד
          </summary>
          <ul className="divide-y divide-line">
            {filtered.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold" title={m.subject}>
                    {m.subject || "(בלי נושא)"}
                  </p>
                  <p className="truncate text-xs text-muted" title={m.reason}>
                    <bdi dir="ltr">{m.from}</bdi>
                    {m.receivedAt ? ` · ${plantTime(m.receivedAt)}` : ""}
                    {m.reason ? ` · ${m.reason}` : ""}
                  </p>
                </div>
                <BarButton tone="ghost" disabled={Boolean(marking)} onClick={() => void missed(m)}>
                  {marking === m.id ? "לומד…" : "זו הזמנה, פספסת"}
                </BarButton>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {showForm && !owner ? <p className="text-sm text-muted">חיבור תיבת המייל נעשה על ידי הבעלים.</p> : null}
      {showForm && owner ? (
        <form
          className="grid gap-3 rounded-lg border border-line bg-paper p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void connect();
          }}
        >
          <label className="grid gap-1 text-sm font-semibold">
            כתובת Gmail
            <TextInput type="email" dir="ltr" autoComplete="username" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="user4@example.com" />
          </label>
          <label className="grid gap-1 text-sm font-semibold">
            סיסמת אפליקציה (App Password)
            <TextInput type="password" dir="ltr" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="xxxx xxxx xxxx xxxx" />
          </label>
          <div className="rounded-lg bg-card p-3 text-sm">
            <p className="font-semibold">Gmail לא מקבל את סיסמת החשבון הרגילה מתוכנה חיצונית. צריך סיסמת אפליקציה:</p>
            <ol className="mt-1 list-decimal ps-5 text-muted">
              <li>בחשבון גוגל של התיבה: אבטחה ← אימות דו־שלבי (חייב להיות פעיל).</li>
              <li>
                נכנסים ל־
                <a className="font-semibold text-action-ink underline" href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer">
                  סיסמאות אפליקציה
                </a>
                , נותנים שם (למשל "GOLD FLOW") ולוחצים "יצירה".
              </li>
              <li>מעתיקים לכאן את 16 התווים שגוגל מציג (הרווחים לא משנים).</li>
              <li>ב־Gmail: הגדרות ← העברה ו־POP/IMAP ← IMAP מופעל.</li>
            </ol>
            <p className="mt-1 text-muted">הסיסמה נבדקת מול גוגל לפני השמירה, נשמרת מוצפנת, ולא מוצגת שוב.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <BarButton type="submit" tone="deep" disabled={busy || !address.trim() || !password.trim()}>
              {busy ? "בודק מול גוגל…" : "חיבור ובדיקה"}
            </BarButton>
            {editing ? (
              <BarButton tone="ghost" disabled={busy} onClick={() => setEditing(false)}>
                ביטול
              </BarButton>
            ) : null}
          </div>
        </form>
      ) : null}
    </section>
  );
}

function Stat({ k, v, bad = false, link = false }: { k: string; v: string; bad?: boolean; link?: boolean }) {
  return (
    <div className={`min-w-0 rounded-lg border p-2 ${bad ? "border-hold-ink/40 bg-hold" : "border-line"}`}>
      <dt className="text-xs text-muted">{k}</dt>
      <dd className="truncate font-semibold" title={v}>
        {link ? (
          <Link to="/approvals" className="text-action-ink underline">
            {v}
          </Link>
        ) : (
          v
        )}
      </dd>
    </div>
  );
}
