/**
 * חתימה על כמה תעודות בטלפון של מנהל המחסן (בעלים 12.11.2026: "מנהל המחסן סורק מספר תעודות משלוח (סורק את הברקוד שלהם)
 * לצורך חתימה במסך הטלפון שלו. חתימה עוברת למסך התעודות החתומות עבור כל תעודה (חתימה אחת מרוכזת)").
 * 1. סורקים את ה־QR שבתחתית כל תעודה (או מקלידים מספר) לרשימה אחת, של לקוח אחד. מה שלא נחתם (טיוטה, מבוטלת, כבר חתומה, לקוח אחר) לא נכנס.
 * 2. מי שמקבל כותב שם וחותם פעם אחת. 3. השרת (api/sign-many) סוגר כל תעודה כמו חתימה בודדת, הכל או כלום.
 */
import { Link } from "@tanstack/react-router";
import { CheckCircle2, Keyboard, PenLine, X, XCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { SignPad, type SignPadHandle } from "@/components/sign-pad";
import { BarButton, Note, TextInput } from "@/components/mes-ui";
import { CameraScan } from "@/components/camera-scan";
import { noteToSign, signNotesTogether, type SignListNote } from "@/lib/mes/api";
import { heNum } from "@/lib/mes/catalog";
import { MAX_SIGN_NOTES, otherCustomerProblem } from "@/lib/mes/rules/sign-many";


type Flash = { ok: boolean; text: string } | null;

function buzz(ok: boolean) {
  try {
    navigator.vibrate?.(ok ? 60 : [80, 60, 80]);
  } catch {
    // בלי רטט
  }
}

/**
 * הרשימה והחתימה. camera — המצלמה של הרשימה (במסך הסריקה: המצלמה היחידה כשהלשונית פתוחה).
 * incoming — קוד של תעודה שנסרק בלשונית אחרת של מסך הסריקה: נכנס לרשימה כאן.
 */
export function SignNotes({ camera = true, incoming }: { camera?: boolean; incoming?: { code: string; at: number } | null }) {
  const [list, setList] = useState<SignListNote[]>([]);
  const [flash, setFlash] = useState<Flash>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [signing, setSigning] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ notes: SignListNote[]; closedJobs: string[] } | null>(null);
  const listRef = useRef(list);
  listRef.current = list;
  const busyRef = useRef(false);
  const seen = useRef(0);
  useEffect(() => {
    if (!incoming || incoming.at === seen.current) return;
    seen.current = incoming.at;
    void add(incoming.code);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incoming?.at]);

  async function add(text: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    const res = await noteToSign({ data: { query: text } }).catch(() => ({ ok: false as const, error: "אין חיבור. סורקים שוב" }));
    busyRef.current = false;
    setBusy(false);
    const show = (ok: boolean, msg: string) => {
      buzz(ok);
      setFlash({ ok, text: msg });
    };
    if (!res.ok) return show(false, res.error);
    const n = res.data;
    const now = listRef.current;
    if (now.some((x) => x.id === n.id)) return show(false, `${n.docNo} כבר ברשימה`);
    if (n.problem) return show(false, n.problem);
    const other = otherCustomerProblem(now, n);
    if (other) return show(false, other);
    if (now.length >= MAX_SIGN_NOTES) return show(false, `עד ${MAX_SIGN_NOTES} תעודות בחתימה אחת`);
    setList([...now, n]);
    setDone(null);
    show(true, `${n.docNo} נוספה · ${n.customer}`);
  }

  async function sign(signer: string, png: string) {
    setBusy(true);
    setError("");
    const res = await signNotesTogether({ data: { ids: list.map((n) => n.id), signer, png } }).catch(() => ({ ok: false as const, error: "אין חיבור. שום דבר לא נחתם, נסו שוב" }));
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setDone({ notes: list, closedJobs: res.data.closedJobs });
    setList([]);
    setSigning(false);
    setFlash(null);
  }

  const customer = list[0]?.customer ?? "";
  return (
    <div className="flex flex-col gap-3">
        {done ? (
          <div className="grid gap-2 rounded-xl border border-run-ink/30 bg-run p-4 text-run-ink" role="status">
            <p className="text-lg font-bold">
              {done.notes.length === 1 ? "התעודה נחתמה ונמסרה" : `${done.notes.length} תעודות נחתמו בחתימה אחת ונמסרו`}
            </p>
            <ul className="grid gap-1 text-sm">
              {done.notes.map((n) => (
                <li key={n.id}>
                  <Link to="/ship/$id" params={{ id: n.id }} className="font-semibold underline">
                    <bdi dir="ltr">{n.docNo}</bdi>
                  </Link>{" "}
                  · {n.customer}
                </li>
              ))}
            </ul>
            {done.closedJobs.length ? <p className="text-sm">יצאו מ״ממתין למשלוח״: {done.closedJobs.join(", ")}</p> : null}
            <p className="text-sm">כל תעודה נמצאת עכשיו ב״ארכיון חתומות״ עם החתימה.</p>
          </div>
        ) : null}

        {!signing ? (
          <>
            {camera ? <CameraScan onCode={(code) => void add(code)} paused={busy} /> : null}
            {flash ? (
              <p role="status" className={`flex items-center gap-2 rounded-xl px-4 py-3 text-lg font-bold ${flash.ok ? "bg-run text-run-ink" : "bg-hold text-hold-ink"}`}>
                {flash.ok ? <CheckCircle2 className="size-6 shrink-0" aria-hidden /> : <XCircle className="size-6 shrink-0" aria-hidden />}
                {flash.text}
              </p>
            ) : null}
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (typed.trim()) void add(typed.trim());
                setTyped("");
              }}
            >
              <TextInput dir="ltr" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="M00123" aria-label="מספר תעודה או הקוד שמתחת ל־QR" />
              <BarButton type="submit" disabled={!typed.trim() || busy}>
                <Keyboard className="size-5" aria-hidden /> הוספה
              </BarButton>
            </form>
          </>
        ) : null}

        {list.length ? (
          <section className="grid gap-2 rounded-xl border border-line bg-card p-3" aria-label="התעודות לחתימה">
            <p className="text-xl font-bold">{customer}</p>
            <ul className="grid gap-2">
              {list.map((n) => (
                <li key={n.id} className="flex items-start justify-between gap-2 rounded-lg border border-line px-3 py-2">
                  <div className="min-w-0">
                    <p className="font-bold">
                      <bdi dir="ltr">{n.docNo}</bdi>
                    </p>
                    {n.address ? <p className="text-sm text-muted">{n.address}</p> : null}
                    <ul className="text-sm">
                      {n.lines.map((l, i) => (
                        <li key={i}>
                          {l.description || l.item} · <b>{heNum(l.qty)}</b>
                        </li>
                      ))}
                    </ul>
                  </div>
                  {!signing ? (
                    <button type="button" aria-label={`הוצאת ${n.docNo} מהרשימה`} className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-paper" onClick={() => setList(list.filter((x) => x.id !== n.id))}>
                      <X className="size-5" />
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
            {!signing ? (
              <BarButton onClick={() => setSigning(true)}>
                <PenLine className="size-5" aria-hidden /> {list.length === 1 ? "לחתימה על התעודה" : `לחתימה על ${list.length} התעודות`}
              </BarButton>
            ) : null}
          </section>
        ) : !done ? (
          <p className="text-center text-sm text-muted">סורקים את התעודה הראשונה. אחריה סורקים עוד תעודות של אותו לקוח.</p>
        ) : null}

        {signing && list.length ? <SignPanel count={list.length} busy={busy} error={error} onBack={() => setSigning(false)} onSign={(s, png) => void sign(s, png)} /> : null}
    </div>
  );
}

/** שם וחתימה באצבע, פעם אחת לכל הרשימה */
function SignPanel({ count, busy, error, onBack, onSign }: { count: number; busy: boolean; error: string; onBack: () => void; onSign: (signer: string, png: string) => void }) {
  const [name, setName] = useState("");
  const [local, setLocal] = useState("");
  const pad = useRef<SignPadHandle>(null);
  function submit() {
    if (!name.trim()) return setLocal("כותבים את השם המלא של מי שמקבל");
    const png = pad.current?.png();
    if (!png) return setLocal("צריך לחתום באצבע");
    setLocal("");
    onSign(name.trim(), png);
  }
  return (
    <section className="grid gap-2 rounded-xl border-2 border-action/50 bg-card p-3" aria-label="חתימה">
      <p className="rounded-lg bg-setup/60 px-3 py-2 text-sm">
        החתימה נרשמת על {count === 1 ? "התעודה" : `כל ${count} התעודות`} שברשימה. כל תעודה מסומנת <b>נשלחה · נמסרה ללקוח</b>, ופקע שכל הכמות שלה יצאה נסגרת.
      </p>
      <label className="grid gap-1 text-sm font-semibold">
        שם מלא של מי שמקבל
        <input className="h-12 rounded-lg border border-line bg-card px-3 text-base" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
      </label>
      <SignPad ref={pad} disabled={busy} />
      <Note text={local || error} />
      <BarButton disabled={busy} onClick={submit}>
        {busy ? "שומר…" : count === 1 ? "אישור קבלה" : `אישור קבלה על ${count} תעודות`}
      </BarButton>
      <BarButton tone="ghost" disabled={busy} onClick={onBack}>
        חזרה לרשימה
      </BarButton>
    </section>
  );
}
