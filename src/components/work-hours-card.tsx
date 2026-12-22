/**
 * שעות עבודה ושחרור מכונות של המפעל (migration 0353): ימי עבודה, הפסקת צהריים (כבויה / שעה), סוף יום, ו"בלי שחרור אוטומטי" למשמרת לילה.
 * ברירת המחדל: המפעל המקורי — ראשון–חמישי, 13:00, 17:00. משמש את מסך השלבים ואת אשף ההקמה.
 */
import { useEffect, useState } from "react";
import { getWorkHours, saveWorkHours } from "@/lib/mes/api/machine-break";
import { DEFAULT_HOURS, type WorkHours } from "@/lib/mes/rules/machine-break";
import { useT } from "@/lib/i18n";
import { TimeInput } from "@/components/date-input";

const DAY_KEYS = ["wh.day0", "wh.day1", "wh.day2", "wh.day3", "wh.day4", "wh.day5", "wh.day6"] as const;
const hhmm = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
const minuteOf = (text: string, fallback: number) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text);
  return m ? Math.min(1439, Number(m[1]) * 60 + Number(m[2])) : fallback;
};

export function WorkHoursCard({ onSaved }: { onSaved?: (message: string) => void }) {
  const { t } = useT();
  const [hours, setHours] = useState<WorkHours>(DEFAULT_HOURS);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void getWorkHours().then((r) => r.ok && setHours(r.data));
  }, []);
  const toggleDay = (day: number) => setHours((h) => ({ ...h, days: h.days.includes(day) ? h.days.filter((d) => d !== day) : [...h.days, day].sort() }));
  const save = async () => {
    setBusy(true);
    setError("");
    const r = await saveWorkHours({ data: hours });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setHours(r.data);
    onSaved?.(t("wh.saved"));
  };
  return (
    <section className="grid gap-3 rounded-xl border border-line bg-card p-3" aria-label={t("wh.title")}>
      <h3 className="font-semibold">{t("wh.title")}</h3>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" className="size-5" checked={hours.autoRelease} onChange={(e) => setHours({ ...hours, autoRelease: e.target.checked })} />
        {t("wh.auto")}
      </label>
      {hours.autoRelease ? (
        <>
          <fieldset className="grid gap-1 text-sm">
            <legend className="mb-1">{t("wh.days")}</legend>
            <div className="flex flex-wrap gap-1">
              {DAY_KEYS.map((key, d) => (
                <button key={key} type="button" aria-pressed={hours.days.includes(d)} onClick={() => toggleDay(d)} className={`h-11 min-w-12 rounded-lg border px-3 text-sm ${hours.days.includes(d) ? "border-action bg-action/10 font-semibold" : "border-line"}`}>
                  {t(key)}
                </button>
              ))}
            </div>
          </fieldset>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" className="size-5" checked={hours.lunchOn} onChange={(e) => setHours({ ...hours, lunchOn: e.target.checked })} />
            {t("wh.lunchOn")}
          </label>
          {hours.lunchOn ? (
            <label className="grid gap-1 text-sm">
              {t("wh.lunchAt")}
              <TimeInput value={hhmm(hours.lunchMinute)} onChange={(e) => setHours({ ...hours, lunchMinute: minuteOf(e.target.value, hours.lunchMinute) })} className="h-11 w-32 rounded-lg border border-line bg-card px-2" />
            </label>
          ) : null}
          <label className="grid gap-1 text-sm">
            {t("wh.eod")}
            <TimeInput value={hhmm(hours.eodMinute)} onChange={(e) => setHours({ ...hours, eodMinute: minuteOf(e.target.value, hours.eodMinute) })} className="h-11 w-32 rounded-lg border border-line bg-card px-2" />
          </label>
        </>
      ) : (
        <p className="text-sm text-muted">{t("wh.autoOff")}</p>
      )}
      {error ? (
        <p className="text-sm text-[#b42318]" role="alert">
          {error}
        </p>
      ) : null}
      <div>
        <button type="button" disabled={busy} onClick={() => void save()} className="h-11 rounded-lg bg-action px-4 text-sm font-semibold text-white disabled:opacity-50">
          {t("wh.save")}
        </button>
      </div>
    </section>
  );
}
