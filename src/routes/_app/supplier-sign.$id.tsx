/**
 * חתימה על תעודת משלוח אצל ספק חיצוני (בעלים 10.11: "סריקה של התעודה פותחת חתימה, כמו היום אצל הנהג. ניתן לשלוח חתום כקובץ, ניתן לסמן נחתם פיזית").
 * מגיעים מסריקת ה־QR שבתחתית התעודה (/n/<קוד>), או מרשימת התעודות במסך הסריקה. רק תעודה שיצאה אצל הספק הזה.
 * שלוש דרכים: חתימה באצבע של מי שמקבל, צילום / PDF של התעודה החתומה, או "נחתם פיזית" (המקור החתום על הנייר).
 * כל אחת סוגרת את התעודה כמו חתימה אצל הנהג (api/supplier-notes closeSigned).
 */
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { SignPad, type SignPadHandle } from "@/components/sign-pad";
import { Note, Shell } from "@/components/mes-ui";
import { supplierNoteView, supplierSign, supplierSignFile, supplierSignPaper, type SupplierNoteView } from "@/lib/mes/api";

export const Route = createFileRoute("/_app/supplier-sign/$id")({
  component: SupplierSignPage,
});

const BTN = "min-h-12 rounded-xl border border-line bg-card px-4 font-semibold";
const GOLD = "min-h-12 rounded-xl bg-action px-4 font-semibold text-action-on";

function readFile(file: File): Promise<string> {
  return new Promise((done, fail) => {
    const r = new FileReader();
    r.onload = () => done(String(r.result).split(",")[1] ?? "");
    r.onerror = () => fail(new Error("לא הצלחתי לקרוא את הקובץ"));
    r.readAsDataURL(file);
  });
}

function SupplierSignPage() {
  const { id } = Route.useParams();
  const [view, setView] = useState<SupplierNoteView | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [mode, setMode] = useState<"finger" | "file" | "paper">("finger");
  const pad = useRef<SignPadHandle>(null);

  useEffect(() => {
    void supplierNoteView({ data: id }).then((r) => (r.ok ? setView(r.data) : setError(r.error)));
  }, [id]);

  async function finish(run: () => Promise<{ ok: true; data: { docNo: string; closedJobs: string[] } } | { ok: false; error: string }>) {
    setError("");
    setBusy(true);
    const r = await run().catch(() => ({ ok: false as const, error: "אין חיבור. נסו שוב" }));
    setBusy(false);
    if (r.ok) setDone(`תעודה ${r.data.docNo} נחתמה ונסגרה`);
    else setError(r.error);
  }

  function signFinger() {
    if (!name.trim()) return setError("כותבים את השם של מי שחותם");
    const png = pad.current?.png();
    if (!png) return setError("צריך לחתום באצבע");
    void finish(() => supplierSign({ data: { id, signer: name.trim(), png } }));
  }

  async function signFile(file: File | undefined) {
    if (!file) return;
    const data = await readFile(file).catch(() => "");
    if (!data) return setError("לא הצלחתי לקרוא את הקובץ");
    void finish(() => supplierSignFile({ data: { id, name: file.name, mime: file.type, data } }));
  }

  const open = view?.status === "issued";
  return (
    <Shell title={view ? `חתימה · ${view.docNo}` : "חתימה על תעודה"} backTo="/ship-scan">
      <div className="mx-auto grid w-full max-w-lg content-start gap-3 p-4">
        <Note text={error} />
        {done ? (
          <div className="grid gap-2 rounded-xl border border-run-ink/30 bg-run p-4 text-run-ink" role="status">
            <p className="text-lg font-bold">{done}</p>
            <Link to="/ship-scan" className="font-semibold underline">
              חזרה לסריקה
            </Link>
          </div>
        ) : null}
        {view ? (
          <>
            <p className="text-lg font-bold">{view.customer}</p>
            {view.address ? <p className="text-sm text-muted">{view.address}</p> : null}
            <ul className="grid gap-1 rounded-lg border border-line bg-card p-3 text-sm">
              {view.lines.map((l, i) => (
                <li key={i} className="flex justify-between gap-3">
                  <span className="min-w-0">{l.description || l.item}</span>
                  <b dir="ltr">{l.qty.toLocaleString("he-IL")}</b>
                </li>
              ))}
            </ul>
            {!open && !done ? (
              <p className="rounded-lg bg-hold p-3 font-semibold text-hold-ink" role="status">
                {view.status === "cancelled" ? "התעודה בוטלה: לא שולחים את הסחורה איתה" : view.status === "shipped" ? `התעודה כבר נחתמה (${view.signedBy})` : "המשרד עוד לא אישר את התעודה"}
              </p>
            ) : null}
            {open && !done ? (
              <>
                <div className="grid grid-cols-3 gap-2" role="tablist" aria-label="איך נחתמה">
                  {(
                    [
                      ["finger", "חתימה באצבע"],
                      ["file", "קובץ חתום"],
                      ["paper", "נחתם פיזית"],
                    ] as const
                  ).map(([key, label]) => (
                    <button key={key} type="button" role="tab" aria-selected={mode === key} className={mode === key ? GOLD : BTN} onClick={() => setMode(key)}>
                      {label}
                    </button>
                  ))}
                </div>
                {mode === "finger" || mode === "paper" ? (
                  <label className="grid gap-1 text-sm font-semibold">
                    {mode === "finger" ? "שם מלא של מי שמקבל" : "מי חתם (לא חובה)"}
                    <input className="h-12 rounded-lg border border-line bg-card px-3 text-base" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
                  </label>
                ) : null}
                {mode === "finger" ? (
                  <>
                    <SignPad ref={pad} disabled={busy} />
                    <button type="button" className={GOLD} disabled={busy} onClick={signFinger}>
                      אישור קבלה
                    </button>
                  </>
                ) : mode === "file" ? (
                  <label className={`${GOLD} grid cursor-pointer place-items-center`}>
                    צילום או PDF של התעודה החתומה
                    <input type="file" accept="image/*,application/pdf" capture="environment" className="sr-only" disabled={busy} onChange={(e) => void signFile(e.target.files?.[0])} />
                  </label>
                ) : (
                  <>
                    <p className="rounded-lg bg-soft p-2 text-sm">המקור החתום נשאר על הנייר. התעודה נסגרת עכשיו כנמסרה.</p>
                    <button type="button" className={GOLD} disabled={busy} onClick={() => void finish(() => supplierSignPaper({ data: { id, signer: name.trim() } }))}>
                      סימון: נחתם פיזית
                    </button>
                  </>
                )}
              </>
            ) : null}
          </>
        ) : null}
      </div>
    </Shell>
  );
}
