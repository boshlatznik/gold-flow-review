import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { SignPad, type SignPadHandle } from "@/components/sign-pad";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { reportLinkProblem, signByLink, signLinkDoc, signLinkView, type DeliveryDoc, type SignLinkView } from "@/lib/mes/api";

/** התעודה המודפסת נטענת רק כשפותחים אותה */
const DeliverySheet = lazy(() => import("@/components/packing-list").then((m) => ({ default: m.DeliverySheet })));
/** רוחב דף A4 בפיקסלים (210mm) */
const A4_PX = 794;

/**
 * /s/<קוד> — הלקוח מאשר קבלת סחורה בטלפון שלו (בעלים 5.11). בלי התחברות, רק התעודה הזו ובלי מחירים.
 * הקישור נשרף בחתימה ולא בפתיחה. ההצהרה בשפת התעודה.
 */
export const Route = createFileRoute("/s/$token")({
  component: SignPage,
  head: () => ({ meta: [{ title: "אישור קבלת סחורה" }, { name: "robots", content: "noindex" }] }),
});

/** קישור משותף לכמה תעודות (בעלים 12.11.2026: "ניתן לחתום אחת אחת, או על כולן יחד") */
const MANY = {
  he: {
    pick: "מסמנים את התעודות שעליהן חותמים:",
    all: "סימון הכל",
    signed: "נחתמה",
    ok: (n: number) => (n === 1 ? "אישור התעודה המסומנת" : `אישור ${n} התעודות המסומנות`),
    confirm: (n: number) => (n === 1 ? "אני מאשר/ת קבלת הסחורה לפי התעודה שסומנה. נשמרים שם, חתימה, זמן ופרטי המכשיר." : `אני מאשר/ת קבלת הסחורה לפי ${n} התעודות שסומנו. נשמרים שם, חתימה, זמן ופרטי המכשיר.`),
    none: "מסמנים לפחות תעודה אחת",
    some: (list: string) => `נחתמו: ${list}. אפשר לחתום עכשיו על השאר.`,
    lines: (n: number) => (n === 1 ? "שורה אחת" : `${n} שורות`),
  },
  en: {
    pick: "Tick the delivery notes you are signing for:",
    all: "Select all",
    signed: "Signed",
    ok: (n: number) => (n === 1 ? "Confirm the selected note" : `Confirm ${n} selected notes`),
    confirm: (n: number) => (n === 1 ? "I confirm receipt of the goods on the selected delivery note. Name, signature, time and device details are saved." : `I confirm receipt of the goods on the ${n} selected delivery notes. Name, signature, time and device details are saved.`),
    none: "Please tick at least one note",
    some: (list: string) => `Signed: ${list}. You can sign the rest now.`,
    lines: (n: number) => (n === 1 ? "1 line" : `${n} lines`),
  },
};

const WORDS = {
  he: { title: "אישור קבלת סחורה", name: "שם מלא", sign: "חתימה (באצבע או בעכבר)", ok: "אישור", problem: "יש בעיה", confirm: (no: ReactNode) => <>אני מאשר/ת קבלת הסחורה לפי תעודה {no}. נשמרים שם, חתימה, זמן ופרטי המכשיר.</>, open: "פתיחת התעודה", back: "חזרה לאישור", done: "תודה, הקבלה נרשמה.", dead: "הקישור כבר לא פעיל", deadText: "אפשר לבקש קישור חדש מאות הזהב.", needName: "כותבים שם מלא", needSign: "צריך לחתום, באצבע או בעכבר", what: "מה הבעיה?", send: "שליחה", sent: "ההודעה נמסרה לאות הזהב. התעודה נשארת פתוחה.", failed: "השמירה לא הצליחה. מנסים שוב." },
  en: { title: "Confirm receipt of goods", name: "Full name", sign: "Sign with your finger or mouse", ok: "Confirm", problem: "Report a problem", confirm: (no: ReactNode) => <>I confirm receipt of the goods on delivery note {no}. Name, signature, time and device details are saved.</>, open: "Open the delivery note", back: "Back to confirm", done: "Thank you, the receipt was recorded.", dead: "This link is no longer active", deadText: "Please ask Gold Letter for a new link.", needName: "Please enter your full name", needSign: "Please sign with your finger or mouse", what: "What is the problem?", send: "Send", sent: "Your message reached Gold Letter. The note stays open.", failed: "Saving failed. Please try again." },
};
const BTN = "min-h-12 rounded-xl border border-line bg-card px-4 font-semibold";
const GOLD = "min-h-12 rounded-xl bg-action px-4 font-semibold text-action-on";

function SignPage() {
  const { token } = Route.useParams();
  const [view, setView] = useState<SignLinkView | null | undefined>(undefined);
  const [name, setName] = useState("");
  const [state, setState] = useState<"form" | "done" | "problem" | "reported">("form");
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pad = useRef<SignPadHandle>(null);
  // התעודה עצמה (בעלים 11.11): נפתחת מעל הדף, כך שהשם והחתימה שכבר נכתבו נשארים
  const [sheet, setSheet] = useState<DeliveryDoc | "loading" | null>(null);
  const [width, setWidth] = useState(0);
  // קישור משותף: התעודות המסומנות לחתימה (בהתחלה — כל מה שעוד פתוח), ומה כבר נחתם בדף הזה
  const [picked, setPicked] = useState<string[]>([]);
  const [signedNow, setSignedNow] = useState("");
  async function openNote(id = "") {
    setError("");
    setSheet("loading");
    setWidth(Math.min(window.innerWidth, A4_PX));
    const r = await signLinkDoc({ data: { token, id } }).catch(() => null);
    if (r?.ok && r.data) return setSheet(r.data);
    setSheet(null);
    setError(r?.ok ? t.dead : r ? r.error : t.failed);
  }

  async function loadView() {
    const r = await signLinkView({ data: { token } }).catch(() => null);
    const next = r?.ok ? r.data : null;
    setView(next);
    setPicked(next?.notes?.filter((n) => !n.signed).map((n) => n.id) ?? []);
  }
  useEffect(() => {
    void loadView();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const t = WORDS[view?.lang === "en" ? "en" : "he"];
  const m = MANY[view?.lang === "en" ? "en" : "he"];
  const notes = view?.notes;
  const dir = view?.lang === "en" ? "ltr" : "rtl";
  const clear = () => pad.current?.clear();
  async function submit() {
    setError("");
    if (notes && !picked.length) return setError(m.none);
    if (!name.trim()) return setError(t.needName);
    const png = pad.current?.png();
    if (!png) return setError(t.needSign);
    setBusy(true);
    const r = await signByLink({ data: { token, signer: name.trim(), png, ids: notes ? picked : [] } }).catch(() => null);
    setBusy(false);
    if (!r?.ok) return setError(r ? r.error : t.failed);
    // קישור משותף שנשארו בו תעודות פתוחות: נשארים בדף, עם מה שנחתם עכשיו
    const left = notes?.filter((n) => !n.signed && !picked.includes(n.id)).length ?? 0;
    if (!left) return setState("done");
    setSignedNow(r.data.signed.join(", "));
    clear();
    await loadView();
  }
  async function report() {
    if (!text.trim()) return;
    setBusy(true);
    const r = await reportLinkProblem({ data: { token, text: text.trim() } }).catch(() => null);
    setBusy(false);
    if (r?.ok) setState("reported");
    else setError(r ? r.error : t.failed);
  }

  if (view === undefined) return <main dir="rtl" className="grid min-h-screen place-items-center bg-background p-6 text-sm text-muted">…</main>;
  if (view === null || state === "done" || state === "reported") {
    const line = state === "done" ? t.done : state === "reported" ? t.sent : t.dead;
    return (
      <main dir={dir} className="grid min-h-screen place-items-center bg-background p-6 text-center">
        <div className="grid max-w-sm gap-2">
          <h1 className="text-xl font-bold">{line}</h1>
          {view === null && state === "form" ? <p className="text-sm text-muted">{t.deadText}</p> : null}
        </div>
      </main>
    );
  }
  return (
    <main dir={dir} className="mx-auto grid min-h-screen max-w-lg content-start gap-3 bg-background p-4">
      <h1 className="text-xl font-bold">{t.title}</h1>
      <p className="text-lg font-bold">{view.customer}</p>
      {signedNow ? (
        <p role="status" className="rounded-lg bg-soft p-2 text-sm font-semibold">
          {m.some(signedNow)}
        </p>
      ) : null}
      {notes ? (
        <>
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="font-semibold">{m.pick}</span>
            <button type="button" className="font-semibold text-action-ink underline underline-offset-2" onClick={() => setPicked(notes.filter((n) => !n.signed).map((n) => n.id))}>
              {m.all}
            </button>
          </div>
          <ul className="grid gap-2" data-testid="sign-notes">
            {notes.map((n) => (
              <li key={n.id} className={`grid gap-1 rounded-lg border p-3 text-sm ${picked.includes(n.id) ? "border-action bg-card" : "border-line bg-card"}`}>
                <div className="flex items-center gap-3">
                  {n.signed ? (
                    <span className="rounded-full bg-soft px-2 py-0.5 text-xs font-semibold">{m.signed}</span>
                  ) : (
                    <input
                      type="checkbox"
                      className="size-6"
                      aria-label={n.docNo}
                      checked={picked.includes(n.id)}
                      onChange={(e) => setPicked((cur) => (e.target.checked ? [...cur, n.id] : cur.filter((x) => x !== n.id)))}
                    />
                  )}
                  <NoteLink no={n.docNo} title={t.open} onOpen={() => void openNote(n.id)} />
                  <span className="ms-auto text-xs text-muted">{m.lines(n.lines.length)}</span>
                </div>
                <ul className={`grid gap-0.5 ${n.signed ? "text-muted" : ""}`}>
                  {n.lines.map((l, i) => (
                    <li key={i} className="flex justify-between gap-3">
                      <span className="min-w-0">{l.description || l.item}</span>
                      <b dir="ltr">{l.qty.toLocaleString("he-IL")}</b>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <p className="text-sm">
            <NoteLink no={view.docNo} title={t.open} onOpen={() => void openNote()} />
          </p>
          <ul className="grid gap-1 rounded-lg border border-line bg-card p-3 text-sm">
            {view.lines.map((l, i) => (
              <li key={i} className="flex justify-between gap-3">
                <span className="min-w-0">{l.description || l.item}</span>
                <b dir="ltr">{l.qty.toLocaleString("he-IL")}</b>
              </li>
            ))}
          </ul>
        </>
      )}
      {state === "problem" ? (
        <>
          <label className="grid gap-1 text-sm font-semibold">
            {t.what}
            <textarea className="min-h-24 rounded-lg border border-line bg-card p-2 text-base" value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <button type="button" className={GOLD} disabled={busy} onClick={() => void report()}>{t.send}</button>
        </>
      ) : (
        <>
          <label className="grid gap-1 text-sm font-semibold">
            {t.name}
            <input className="h-12 rounded-lg border border-line bg-card px-3 text-base" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          </label>
          <div className="grid gap-1 text-sm font-semibold">
            <span>{t.sign}</span>
            <SignPad ref={pad} lang={view.lang === "en" ? "en" : "he"} label={t.sign} />
          </div>
          <p className="rounded-lg bg-soft p-2 text-sm">{notes ? m.confirm(picked.length) : t.confirm(<NoteLink no={view.docNo} title={t.open} onOpen={() => void openNote()} />)}</p>
          <button type="button" className={GOLD} disabled={busy || Boolean(notes && !picked.length)} onClick={() => void submit()}>{notes ? m.ok(picked.length) : t.ok}</button>
          <button type="button" className={`${BTN} text-late-ink`} onClick={() => setState("problem")}>{t.problem}</button>
        </>
      )}
      {error ? <p className="font-semibold text-late-ink" role="alert">{error}</p> : null}
      {sheet ? (
        <div role="dialog" aria-label={sheet === "loading" ? view.docNo : docLabel(sheet.docNo)} className="fixed inset-0 z-50 overflow-auto bg-background">
          <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-line bg-card p-2">
            <b dir="ltr">{sheet === "loading" ? view.docNo : docLabel(sheet.docNo)}</b>
            <button type="button" className={BTN} onClick={() => setSheet(null)}>{t.back}</button>
          </div>
          {sheet === "loading" ? (
            <p className="p-6 text-center text-sm text-muted">…</p>
          ) : (
            <Suspense fallback={<p className="p-6 text-center text-sm text-muted">…</p>}>
              {/* דף A4 שלם, מוקטן לרוחב הטלפון; אפשר להגדיל באצבעות */}
              <div data-testid="note-sheet" style={{ zoom: width / A4_PX }}>
                <DeliverySheet doc={sheet} mark="העתק" />
              </div>
            </Suspense>
          )}
        </div>
      ) : null}
    </main>
  );
}

/** מספר התעודה כקישור שפותח את התעודה עצמה */
function NoteLink({ no, title, onOpen }: { no: string; title: string; onOpen: () => void }) {
  return (
    <button type="button" title={title} onClick={onOpen} className="font-semibold text-action-ink underline underline-offset-2">
      <bdi dir="ltr">{no}</bdi>
    </button>
  );
}
