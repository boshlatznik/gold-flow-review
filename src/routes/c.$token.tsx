import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { answerStopConfirm, stopConfirmView, type ConfirmPublic } from "@/lib/mes/api";
import { clockInput, fromClockInput } from "@/lib/mes/rules/receiving-hours";
import { dayText } from "@/lib/mes/rules/stop-confirm";
import { TimeInput } from "@/components/date-input";

/**
 * /c/<קוד> — הלקוח מאשר אספקה (בעלים 10.11): הגעה, כתובת, איש קשר, טלפון ובין אילו שעות.
 * בלי התחברות, בלי מחירים. אפשר לשנות תשובה עד סוף היום המתוכנן.
 */
export const Route = createFileRoute("/c/$token")({
  component: ConfirmPage,
  head: () => ({ meta: [{ title: "תיאום אספקה · אות הזהב" }, { name: "robots", content: "noindex" }] }),
});

const FIELD = "h-12 rounded-lg border border-line bg-card px-3 text-base";
const CHOICES = [
  ["confirm", "מאשר/ת את ההגעה"],
  ["change", "מבקש/ת שינוי"],
  ["decline", "לא ביום הזה"],
] as const;

function ConfirmPage() {
  const { token } = Route.useParams();
  const [view, setView] = useState<ConfirmPublic | null | undefined>(undefined);
  const [form, setForm] = useState({ answer: "confirm", address: "", contact: "", phone: "", from: 420, to: 840, note: "" });
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void stopConfirmView({ data: { token } })
      .then((r) => {
        const v = r.ok ? r.data : null;
        setView(v);
        if (v) setForm({ answer: v.answer || "confirm", address: v.address, contact: v.contact, phone: v.phone, from: v.fromMinute ?? 420, to: v.toMinute ?? 840, note: v.note });
      })
      .catch(() => setView(null));
  }, [token]);
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));

  if (view === undefined) return <main dir="rtl" className="grid min-h-screen place-items-center bg-background p-6 text-sm text-muted">…</main>;
  if (view === null || done) {
    return (
      <main dir="rtl" className="grid min-h-screen place-items-center bg-background p-6 text-center">
        <div className="grid max-w-sm gap-2">
          <h1 className="text-xl font-bold">{done ? "תודה, התשובה נשלחה לאות הזהב." : "הקישור כבר לא פעיל"}</h1>
          <p className="text-sm text-muted">{done ? "אפשר לפתוח את הקישור שוב ולשנות עד סוף היום המתוכנן." : "אפשר לבקש קישור חדש מאות הזהב."}</p>
        </div>
      </main>
    );
  }
  return (
    <main dir="rtl" className="mx-auto grid min-h-screen max-w-lg content-start gap-3 bg-background p-4">
      <h1 className="text-xl font-bold">תיאום אספקה מאות הזהב</h1>
      <p className="text-lg font-bold">{view.customer}</p>
      <p className="rounded-lg bg-soft p-3 text-base">
        {view.label} מוכנה. האספקה מתוכננת ל{dayText(view.day)}
        {view.around ? `, בסביבות ${view.around}` : ""}.
      </p>
      <fieldset className="grid gap-2">
        <legend className="mb-1 font-semibold">התשובה</legend>
        {CHOICES.map(([id, label]) => (
          <label key={id} className="flex min-h-12 items-center gap-3 rounded-lg border border-line bg-card px-3">
            <input type="radio" name="answer" className="size-5" checked={form.answer === id} onChange={() => set({ answer: id })} />
            {label}
          </label>
        ))}
      </fieldset>
      {form.answer !== "decline" ? (
        <>
          <label className="grid gap-1 text-sm font-semibold">
            כתובת לאספקה
            <input className={FIELD} value={form.address} onChange={(e) => set({ address: e.target.value })} autoComplete="street-address" />
          </label>
          <label className="grid gap-1 text-sm font-semibold">
            איש קשר
            <input className={FIELD} value={form.contact} onChange={(e) => set({ contact: e.target.value })} autoComplete="name" />
          </label>
          <label className="grid gap-1 text-sm font-semibold">
            טלפון
            <input className={FIELD} dir="ltr" value={form.phone} onChange={(e) => set({ phone: e.target.value })} inputMode="tel" autoComplete="tel" />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="grid gap-1 text-sm font-semibold">
              אפשר לקבל משעה
              <TimeInput step={900} className={FIELD} value={clockInput(form.from)} onChange={(e) => e.target.value && set({ from: fromClockInput(e.target.value) })} />
            </label>
            <label className="grid gap-1 text-sm font-semibold">
              עד שעה
              <TimeInput step={900} className={FIELD} value={clockInput(form.to)} onChange={(e) => e.target.value && set({ to: fromClockInput(e.target.value) })} />
            </label>
          </div>
        </>
      ) : null}
      <label className="grid gap-1 text-sm font-semibold">
        הערה (לא חובה)
        <textarea className="min-h-20 rounded-lg border border-line bg-card p-2 text-base" value={form.note} onChange={(e) => set({ note: e.target.value })} />
      </label>
      <button
        type="button"
        disabled={busy}
        className="min-h-12 rounded-xl bg-action px-4 font-semibold text-action-on disabled:opacity-50"
        onClick={async () => {
          setError("");
          setBusy(true);
          const r = await answerStopConfirm({
            data: { token, answer: form.answer, address: form.address, contact: form.contact, phone: form.phone, fromMinute: form.answer === "decline" ? null : form.from, toMinute: form.answer === "decline" ? null : form.to, note: form.note },
          }).catch(() => null);
          setBusy(false);
          if (r?.ok) setDone(true);
          else setError(r ? r.error : "השליחה לא הצליחה. מנסים שוב.");
        }}
      >
        שליחה
      </button>
      {error ? <p className="font-semibold text-late-ink" role="alert">{error}</p> : null}
    </main>
  );
}
