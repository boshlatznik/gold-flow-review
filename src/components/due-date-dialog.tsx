/**
 * "שנה תאריך אספקה" — אותו דיאלוג מההזמנה, משאילתת הפקע וממסך התראות האספקה.
 * 1. תאריך חדש, או "ממתין ללא תאריך" (בעלים 29.10.2026) + סיבה (בקשת לקוח / עיכוב ייצור / חומר חסר / תחנה תפוסה / אחר עם פירוט).
 * 2. "בדיקה": ישן, חדש, המקורי, ומה יושפע — פקעות פתוחות ויתרה בתור המשלוח יתעדכנו;
 *    תעודות שהופקו, פקעות שסופקו וכמות שנשלחה לא משתנות; ומה יקרה להתראה.
 * 3. שמירה. נרשם בשאילתא. מספור לא משתנה ותעודה לא נפתחת.
 */
import { AlertTriangle, CalendarClock, X } from "lucide-react";
import { useEffect, useState } from "react";
import { BarButton } from "@/components/mes-ui";
import { DUE_REASONS } from "@/lib/mes/brief";
import { changeDueDate, previewDueChange, type DuePreview } from "@/lib/mes/due-date-api";
import { heDate, heNum } from "@/lib/mes/catalog";
import { israelYmd } from "@/lib/mes/rules/dates";
import { dueLabel } from "@/lib/mes/rules/due-waiting";
import { useT } from "@/lib/i18n";
import { DateInput } from "@/components/date-input";

export function DueDateDialog({
  target,
  onClose,
  onDone,
  openCalendar = false,
}: {
  /** waiting: ההזמנה ממתינה עכשיו ללא תאריך */
  target: { woId?: string; orderId?: string; label: string; current: string; original?: string; waiting?: boolean };
  onClose: () => void;
  onDone: (text: string) => void;
  /** נפתח מלחיצה על התאריך: היומן נפתח מיד */
  openCalendar?: boolean;
}) {
  const { t, server, value: valueText } = useT();
  const today = israelYmd();
  const [date, setDate] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<DuePreview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);
  // כל שינוי בטופס מבטל את הבדיקה הקודמת
  useEffect(() => setPreview(null), [date, waiting, reason, note]);

  const input = { woId: target.woId ?? "", orderId: target.orderId ?? "", dueDate: waiting ? "" : date, waiting, reason, note };
  /** התאריך, או "ממתין ללא תאריך" בשפת המסך */
  const whenText = (day: string, isWaiting: boolean) => server(dueLabel(day, isWaiting));

  async function check() {
    setBusy(true);
    setError("");
    const res = await previewDueChange({ data: input });
    setBusy(false);
    if (!res.ok) setError(server(res.error));
    else setPreview(res.data);
  }
  async function save() {
    setBusy(true);
    setError("");
    const res = await changeDueDate({ data: input });
    setBusy(false);
    if (!res.ok) {
      setError(server(res.error));
      return;
    }
    const label = whenText(res.data.current, res.data.currentWaiting);
    const was = res.data.original !== res.data.current ? t("dd.wasOrig", { label, date: heDate(res.data.original) }) : t("dd.was", { label });
    const alert = server(res.data.alertAfter);
    onDone(res.data.nextWaiting ? t("dd.doneWaiting", { label: t("jc.dueWaiting"), was, alert }) : t("dd.doneDate", { date: heDate(res.data.next), was, alert }));
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-3" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <section role="dialog" aria-modal="true" aria-labelledby="due-title" className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-line bg-card shadow-lg">
        <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h2 id="due-title" className="flex items-center gap-2 text-lg font-bold">
            <CalendarClock className="size-5" aria-hidden />
            {t("dd.title", { label: target.label })}
          </h2>
          <button type="button" aria-label={t("common.closeIcon")} className="grid size-10 place-items-center rounded-lg hover:bg-paper" onClick={onClose} disabled={busy}>
            <X className="size-5" />
          </button>
        </header>
        <div className="grid gap-3 overflow-y-auto px-4 py-3 text-sm">
          <p className="text-muted">
            {target.waiting ? t("dd.nowWaiting", { label: t("jc.dueWaiting") }) : target.current ? t("dd.nowDate", { date: heDate(target.current) }) : t("dd.nowUnknown")}
            {target.original && target.original !== target.current ? t("dd.origTail", { date: heDate(target.original) }) : ""}
            {t("dd.neverChanges")}
          </p>
          <label className="grid gap-1 font-semibold">
            {t("dd.newDate")}
            <DateInput
              autoOpen={openCalendar}
             
              min={today}
              value={waiting ? "" : date}
              disabled={waiting}
              onChange={(e) => setDate(e.target.value)}
              className="h-12 rounded-lg border border-line bg-card px-3 font-normal disabled:opacity-50"
            />
          </label>
          {/* ממתין ללא תאריך: הלקוח עוד לא נתן תאריך — בלי התראות איחור. הזמנה שכבר ממתינה: בוחרים תאריך */}
          {target.waiting ? null : (
            <label className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 ${waiting ? "border-action bg-action/10 font-semibold" : "border-line hover:bg-paper"}`}>
              <input type="checkbox" className="size-4" checked={waiting} onChange={(e) => setWaiting(e.target.checked)} />
              {t("jc.dueWaiting")}
              <span className="text-xs font-normal text-muted">{t("dd.waitingHint")}</span>
            </label>
          )}
          <fieldset>
            <legend className="font-semibold">{t("dd.reason")}</legend>
            <div className="mt-1 flex flex-wrap gap-1">
              {DUE_REASONS.map((r) => (
                <label key={r} className={`cursor-pointer rounded-full border px-3 py-1.5 ${reason === r ? "border-action bg-action/10 font-semibold" : "border-line hover:bg-paper"}`}>
                  <input type="radio" name="due-reason" className="sr-only" checked={reason === r} onChange={() => setReason(r)} />
                  {valueText(r)}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="grid gap-1">
            {reason === "אחר" ? t("dd.noteRequired") : t("dd.noteOptional")}
            <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} className="rounded-lg border border-line bg-card px-3 py-2 outline-none focus:border-action" />
          </label>

          {preview ? (
            <div className="grid gap-2 rounded-lg border border-line p-3">
              <p>
                <span className="text-muted">{t("dd.old")}</span> {whenText(preview.current, preview.currentWaiting)} → <span className="font-semibold">{t("dd.new", { label: whenText(preview.next, preview.nextWaiting) })}</span>
                {preview.nextWaiting ? (
                  <span className="text-muted">{t("dd.origTail", { date: heDate(preview.original) })}</span>
                ) : (
                  <span className="text-muted">{t("dd.origGap", { date: heDate(preview.original), gap: `${preview.gapDays >= 0 ? "+" : ""}${preview.gapDays}` })}</span>
                )}
              </p>
              <div>
                <p className="font-semibold">{t("dd.willUpdate")}</p>
                <ul className="list-disc ps-5">
                  {preview.openJobs.length ? <li>{t("dd.openJobs", { list: preview.openJobs.join(", ") })}</li> : null}
                  {preview.waitingQty ? <li>{t("dd.waitingQty", { qty: heNum(preview.waitingQty) })}</li> : null}
                </ul>
              </div>
              {preview.untouched.length ? (
                <div>
                  <p className="font-semibold">{t("dd.wontUpdate")}</p>
                  <ul className="list-disc ps-5 text-muted">
                    {preview.untouched.map((u) => (
                      <li key={u}>{server(u)}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <p className="flex gap-2 rounded bg-setup/60 px-2 py-1">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                {server(preview.alertAfter)}
              </p>
            </div>
          ) : null}
          {error ? (
            <p className="rounded-lg bg-hold px-3 py-2" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <footer className="flex flex-wrap gap-2 border-t border-line px-4 py-3">
          {preview ? (
            <BarButton disabled={busy} onClick={() => void save()}>
              {preview.nextWaiting ? t("dd.saveWaiting", { label: t("jc.dueWaiting") }) : t("dd.saveDate")}
            </BarButton>
          ) : (
            <BarButton disabled={busy || (!date && !waiting) || !reason || (reason === "אחר" && note.trim().length < 2)} onClick={() => void check()}>
              {t("dd.check")}
            </BarButton>
          )}
          <BarButton tone="ghost" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </BarButton>
        </footer>
      </section>
    </div>
  );
}

/** תאריך אספקה להצגה: המעודכן, והמקורי לידו כשהתאריך שונה */
export function DueText({ due, original, waiting = false }: { due: string; original?: string; waiting?: boolean }) {
  const { t } = useT();
  if (waiting) {
    return (
      <span>
        <span className="font-semibold">{t("jc.dueWaiting")}</span>
        {original ? (
          <span className="ms-1 text-xs text-muted" title={t("dd.originalTitle")}>
            {t("dd.origParen", { date: heDate(original) })}
          </span>
        ) : null}
      </span>
    );
  }
  if (!due) return <>—</>;
  const changed = Boolean(original && original !== due);
  const gap = changed ? Math.round((Date.parse(`${due}T12:00:00Z`) - Date.parse(`${original}T12:00:00Z`)) / 86400000) : 0;
  return (
    <span>
      <span className="font-semibold">{heDate(due)}</span>
      {changed ? (
        <span className="ms-1 text-xs text-muted" title={t("dd.originalTitle")}>
          {t("dd.origParenGap", { date: heDate(original!), gap: `${gap > 0 ? "+" : ""}${gap}` })}
        </span>
      ) : null}
    </span>
  );
}
