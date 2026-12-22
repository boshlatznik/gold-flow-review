/**
 * ארוחה שנוספה אחרי סגירה (הוראת CTO 2.12.2026) — ניהול → ארוחות, אדמיניסטרציה ובעלים.
 * רושם ארוחה שכבר הוגשה ונאכלה, ליום שעבר או להיום אחרי הסגירה: נספרת ביום ובדוחות, לא נשלחת למסעדה.
 * עובד מהרשימה או שם חופשי; מסומנת "נוסף אחרי סגירה"; אפשר לבטל, והיומן מראה מי ומתי.
 */
import { useCallback, useEffect, useState } from "react";
import { Undo2, X } from "lucide-react";
import { showToast } from "@/components/toast";
import { useT } from "@/lib/i18n";
import { addLateMeal, dismissLateQuestion, mealsLate, undoLateMeal, type LateView } from "@/modules/meals/api";
import { fmtDateTime, israelYmd } from "@/lib/mes/rules/dates";
import { DateInput } from "@/components/date-input";

type Reply = { ok: true; data: LateView } | { ok: false; error: string };

export function LateMeals() {
  const { t } = useT();
  const [day, setDay] = useState(israelYmd());
  const [view, setView] = useState<LateView | null>(null);
  const [userId, setUserId] = useState("");
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [groupNote, setGroupNote] = useState("");

  const load = useCallback(async (d: string) => {
    const res = await mealsLate({ data: d }).catch(() => null);
    if (!res) return setError(t("ml.offline"));
    if (res.ok) setView(res.data);
    else setError(res.error);
  }, [t]);
  useEffect(() => {
    void load(day);
  }, [day, load]);

  async function run(call: Promise<Reply>, done: string): Promise<boolean> {
    setBusy(true);
    setError("");
    const res = await call.catch(() => null);
    setBusy(false);
    if (!res) return (setError(t("ml.offline")), false);
    if (!res.ok) return (setError(res.error), false);
    setView(res.data);
    setGroupNote(res.data.group === "no-target" ? t("ml.groupNoTarget") : res.data.group === "off" ? t("ml.groupOff") : res.data.group === "queued" ? t("ml.groupQueued") : "");
    showToast(done);
    return true;
  }

  return (
    <section className="grid gap-3 rounded-xl border border-line bg-card p-4" aria-label={t("ml.title")}>
      <div>
        <h2 className="text-base font-bold text-title">{t("ml.title")}</h2>
        <p className="text-sm text-muted">{t("ml.help")}</p>
      </div>
      {error ? <p role="alert" className="rounded-lg bg-late px-3 py-2 text-sm font-semibold text-late-ink">{error}</p> : null}
      {view && view.restaurant.state === "mismatch" && view.restaurant.count !== null ? (
        <p role="alert" className="rounded-lg bg-late px-3 py-2 text-sm font-semibold text-late-ink">
          {t("mpc.line", { restaurant: view.restaurant.count, system: view.restaurant.system })}
        </p>
      ) : view && view.restaurant.state === "match" && view.restaurant.count !== null ? (
        <p className="text-sm text-muted">{t("mpc.match", { restaurant: view.restaurant.count, system: view.restaurant.system })}</p>
      ) : null}
      {view && view.questions.length ? (
        <div className="grid gap-2 rounded-lg border border-line p-3" aria-label={t("mpc.askTitle")}>
          <div>
            <h3 className="text-sm font-bold text-title">{t("mpc.askTitle")}</h3>
            <p className="text-xs text-muted">{t("mpc.askHelp")}</p>
          </div>
          <ul className="grid gap-2">
            {view.questions.map((q) => (
              <li key={q.id} className="flex items-start justify-between gap-2">
                <div className="min-w-0 text-sm">
                  <span className="block text-late-ink">{t(`mpc.reason.${q.reason}` as never) || q.reason}</span>
                  <span className="block text-muted" dir="auto">{q.sourceText}</span>
                  {q.senderName ? <span className="block text-xs text-muted">{t("mpc.from", { name: q.senderName })}</span> : null}
                </div>
                <button
                  type="button"
                  disabled={busy}
                  aria-label={t("mpc.dismiss")}
                  title={t("mpc.dismiss")}
                  onClick={() => void run(dismissLateQuestion({ data: q.id }), t("mpc.dismissed"))}
                  className="grid size-11 shrink-0 place-items-center rounded-lg border border-line bg-card text-late-ink hover:bg-late disabled:opacity-50"
                >
                  <X className="size-5" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <form
        className="grid gap-2 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          void run(addLateMeal({ data: { day, userId, name, note } }), t("ml.added")).then((ok) => {
            if (ok) {
              setUserId("");
              setName("");
              setNote("");
            }
          });
        }}
      >
        <label className="grid gap-1 text-sm font-semibold">
          {t("ml.day")}
          <DateInput value={day} max={israelYmd()} required onChange={(e) => e.target.value && setDay(e.target.value)} className="h-11 rounded-lg border border-line bg-card px-3 text-base font-normal" />
        </label>
        <label className="grid gap-1 text-sm font-semibold">
          {t("ml.employee")}
          <select value={userId} onChange={(e) => setUserId(e.target.value)} className="h-11 min-w-0 rounded-lg border border-line bg-card px-2 text-base font-normal">
            <option value="">{t("ml.pick")}</option>
            {view?.people.map((p) => (
              <option key={p.userId} value={p.userId}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        {userId ? null : (
          <label className="grid gap-1 text-sm font-semibold">
            {t("ml.freeName")}
            <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} className="h-11 rounded-lg border border-line bg-card px-3 text-base font-normal" />
          </label>
        )}
        <label className="grid gap-1 text-sm font-semibold">
          {t("ml.note")}
          <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} className="h-11 rounded-lg border border-line bg-card px-3 text-base font-normal" />
        </label>
        <div className="sm:col-span-2">
          <button type="submit" disabled={busy || (!userId && !name.trim())} className="inline-flex h-11 items-center justify-center rounded-lg bg-action px-4 text-sm font-semibold text-title hover:bg-action-deep disabled:opacity-50">
            {t("ml.add")}
          </button>
        </div>
      </form>
      {groupNote ? <p role="status" className="text-xs text-muted">{groupNote}</p> : null}
      {view && !view.lines.length ? <p className="text-sm text-muted">{t("ml.none")}</p> : null}
      <ul className="grid gap-2">
        {view?.lines.map((l) => (
          <li key={l.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-paper px-3 py-2 text-sm">
            <span className="font-semibold">{l.name}</span>
            <span className="rounded-full bg-risk px-2 py-0.5 text-xs font-semibold text-risk-ink">{t("ml.mark")}</span>
            {l.note ? <span className="text-muted">{l.note}</span> : null}
            <span className="text-xs text-muted">{t("ml.addedBy", { name: l.addedBy, at: fmtDateTime(l.addedAt) })}</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => window.confirm(t("ml.undoAsk", { name: l.name })) && void run(undoLateMeal({ data: l.id }), t("ml.undone"))}
              className="ms-auto inline-flex min-h-9 items-center gap-1 rounded-lg border border-line bg-card px-3 text-xs font-semibold"
            >
              <Undo2 className="h-3.5 w-3.5" aria-hidden />
              {t("ml.undo")}
            </button>
          </li>
        ))}
      </ul>
      {view?.log.length ? (
        <details className="text-xs text-muted">
          <summary className="cursor-pointer font-semibold">{t("ml.log")}</summary>
          <ul className="mt-1 grid gap-0.5">
            {view.log.map((r, i) => (
              <li key={i}>{t("ml.logRow", { action: t(r.action === "add" ? "ml.logAdd" : "ml.logUndo"), name: r.name, by: r.by, at: fmtDateTime(r.at) })}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
