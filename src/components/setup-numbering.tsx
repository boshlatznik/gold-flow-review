/**
 * מסך "מספור" (/setup/numbering, CTO 9.12.2026): איפה כל סדרה ממשיכה — הזמנה, פקע, תעודות משלוח (M / P / A) ומק״ט.
 * לכל סדרה: המספר הבא, תצוגה מקדימה ("התעודה הבאה: 26/M00412"), הרצפה (לא יורדים מתחת למה שכבר קיים) והצעה מחשבשבת אם נקלטו נתונים.
 * שמירה מבקשת אישור, ואחריו השרת בודק שוב (api/numbering-settings.ts). אפשר גם כשלב באשף ההתקנה (setup/numbering-step.tsx).
 *
 * לא עושה: לא משנה מספרים שכבר הונפקו, ולא כותב לחשבשבת.
 */
import { useEffect, useState } from "react";
import { BarButton, Note, TextInput } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n/he";
import { getNumbering, setNumbering, type NumberingRow, type NumberingState } from "@/lib/mes/api";
import { formatNumber, formatProblem, previewThree, PRESETS, SEPARATORS, sameFormat, type FormatSeries, type NumberFormat, type YearPart } from "@/lib/mes/rules/numbering-format";
import { previewNumber, type NumberingSeries } from "@/lib/mes/rules/numbering-settings";
import { safeCall } from "@/lib/safe-call";

const LABEL: Record<NumberingSeries, MessageKey> = {
  order: "num.series.order",
  job: "num.series.job",
  note: "num.series.note",
  noteEn: "num.series.noteEn",
  noteAux: "num.series.noteAux",
  item: "num.series.item",
};
const RULE: Record<NumberingSeries, MessageKey> = { order: "num.rule.year", job: "num.rule.run", note: "num.rule.year", noteEn: "num.rule.year", noteAux: "num.rule.year", item: "num.rule.run" };

export function SetupNumberingPage({ onSkip, onDone }: { onSkip?: () => void; onDone?: () => void } = {}) {
  const { t } = useT();
  const [state, setState] = useState<NumberingState | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<{ series: NumberingSeries; label: string } | null>(null);

  useEffect(() => {
    let live = true;
    void safeCall(() => getNumbering(), { label: "getNumbering" }).then((res) => {
      if (!live) return;
      if (res.ok) setState(res.data);
      else setError(res.error || t("num.loadFailed"));
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!state) return error ? <Note text={error} /> : <p className="text-sm text-muted">{t("num.loading")}</p>;
  return (
    <div className="grid min-w-0 gap-3" data-testid="setup-numbering">
      {state.rows.map((row) => (
        <SeriesCard
          key={row.series}
          row={row}
          year={state.year}
          onSaved={(next) => {
            setState(next);
            const fresh = next.rows.find((r) => r.series === row.series);
            setSaved({ series: row.series, label: fresh ? fresh.shown : "" });
            onDone?.();
          }}
        />
      ))}
      {saved && <Note text={t("num.saved", { label: saved.label })} />}
      <p className="text-xs text-muted">{t("num.noteFixed")}</p>
      {onSkip && (
        <div>
          <BarButton tone="ghost" onClick={onSkip}>
            {t("num.skip")}
          </BarButton>
        </div>
      )}
    </div>
  );
}

function SeriesCard({ row, year, onSaved }: { row: NumberingRow; year: number; onSaved: (state: NumberingState) => void }) {
  const { t } = useT();
  const series = row.series;
  const [next, setNext] = useState(String(row.next));
  const [fmt, setFmt] = useState<NumberFormat | null>(row.format);
  const [custom, setCustom] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // מה שבשרת השתנה (אחרי שמירה): ההזנה חוזרת אליו
  useEffect(() => {
    setNext(String(row.next));
    setFmt(row.format);
    setCustom(false);
  }, [row.next, row.format]);

  const n = Math.trunc(Number(next));
  // המספר הנוכחי תקף גם אם הוא מתחת לרצפה (מק״ט: המונה רק מדלג על קוד שקיים); מספר חדש — לא מתחת לרצפה
  const numberOk = Number.isInteger(n) && n >= 1 && n <= row.max && (n >= row.floor || n === row.next);
  const formatOk = !fmt || !formatProblem(fmt);
  const valid = numberOk && formatOk;
  const formatChanged = fmt !== null && row.format !== null && !sameFormat(fmt, row.format);
  const changed = n !== row.next || formatChanged;
  const base = numberOk ? n : row.next;
  const three = fmt && formatOk ? previewThree(fmt, base, year) : [0, 1, 2].map((i) => previewNumber(series, base + i, year));
  const presets = series === "order" || series === "job" || series === "note" || series === "item" ? PRESETS[series as FormatSeries] : [];
  const onPreset = presets.some((p) => fmt && sameFormat(p.format, fmt));

  async function save() {
    setBusy(true);
    setError("");
    const res = await safeCall(() => setNumbering({ data: { series, next: n, format: row.applies && formatChanged ? fmt : null } }), { label: "setNumbering" });
    setBusy(false);
    setAsking(false);
    if (res.ok) onSaved(res.data);
    else setError(res.error || t("num.loadFailed"));
  }

  return (
    <section className="grid min-w-0 gap-2 rounded-lg border border-line bg-card p-3" aria-label={t(LABEL[series])} data-testid={`numbering-${series}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-bold">{t(LABEL[series])}</h2>
        <span className="text-xs text-muted">{t(RULE[series])}</span>
      </div>
      <label className="grid gap-1 text-sm">
        {t("num.next")}
        <div className="w-40">
          <TextInput inputMode="numeric" value={next} onChange={(e) => setNext(e.target.value.replace(/\D/g, ""))} aria-invalid={!numberOk} data-testid={`numbering-next-${series}`} />
        </div>
      </label>
      {presets.length > 0 && fmt && (
        <div className="grid gap-2">
          <h3 className="text-sm font-semibold">{t("num.fmt.title")}</h3>
          <div className="flex flex-wrap gap-2" role="group" aria-label={t("num.fmt.title")}>
            {presets.map((p) => {
              const on = sameFormat(p.format, fmt) && !custom;
              const locked = !row.applies && p.id !== "current";
              return (
                <button
                  key={p.id}
                  type="button"
                  disabled={locked}
                  aria-pressed={on}
                  data-testid={`numbering-preset-${series}-${p.id}`}
                  onClick={() => {
                    setFmt(p.format);
                    setCustom(false);
                  }}
                  className={`min-h-11 rounded-lg border px-3 text-start text-sm disabled:opacity-50 ${on ? "border-action bg-action-tint font-semibold" : "border-line bg-card hover:bg-paper"}`}
                >
                  <span className="block text-xs text-muted">{p.id === "current" ? t("num.fmt.current") : ""}</span>
                  <span dir="ltr" className="block">{formatNumber(p.format, base, year)}</span>
                </button>
              );
            })}
            {row.applies && (
              <button
                type="button"
                aria-pressed={custom || !onPreset}
                data-testid={`numbering-custom-${series}`}
                onClick={() => setCustom(true)}
                className={`min-h-11 rounded-lg border px-3 text-sm ${custom || !onPreset ? "border-action bg-action-tint font-semibold" : "border-line bg-card hover:bg-paper"}`}
              >
                {t("num.fmt.custom")}
              </button>
            )}
          </div>
          {!row.applies && <p className="text-xs text-muted">{t("num.fmt.later")}</p>}
          {row.applies && (custom || !onPreset) && <CustomFields fmt={fmt} onChange={setFmt} />}
          {!formatOk && <Note text={t("num.fmt.bad")} />}
        </div>
      )}
      <p className="text-sm font-semibold" data-testid={`numbering-preview-${series}`} dir="ltr" style={{ textAlign: "start" }}>
        {numberOk ? t("num.next3", { list: three.join("  ·  ") }) : t("num.badNumber")}
      </p>
      {row.floor > 1 && <p className="text-xs text-muted">{t("num.floor", { n: row.floor })}</p>}
      {row.suggested !== null && (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span>{t("num.suggest", { n: row.suggested })}</span>
          <BarButton tone="ghost" size="sm" onClick={() => setNext(String(row.suggested))}>
            {t("num.useSuggest")}
          </BarButton>
        </p>
      )}
      {error && <Note text={error} />}
      {asking ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm" dir="ltr">{t("num.confirm", { value: three[0] ?? "" })}</span>
          <BarButton disabled={busy} onClick={() => void save()}>
            {t("num.confirmYes")}
          </BarButton>
          <BarButton tone="ghost" disabled={busy} onClick={() => setAsking(false)}>
            {t("num.cancel")}
          </BarButton>
        </div>
      ) : (
        <div>
          <BarButton disabled={!valid || !changed} onClick={() => setAsking(true)}>
            {t("num.save")}
          </BarButton>
        </div>
      )}
    </section>
  );
}

/** התאמה אישית: תחילית, חלק שנה, איפוס שנתי, ספרות, מפריד, מיקום השנה */
function CustomFields({ fmt, onChange }: { fmt: NumberFormat; onChange: (next: NumberFormat) => void }) {
  const { t } = useT();
  const set = (patch: Partial<NumberFormat>) => onChange({ ...fmt, ...patch });
  const select = "h-11 rounded-lg border border-line bg-card px-3 text-ink";
  return (
    <div className="flex flex-wrap items-end gap-3" data-testid="numbering-custom-fields">
      <label className="grid gap-1 text-sm">
        {t("num.prefix")}
        <div className="w-32">
          <TextInput value={fmt.prefix} maxLength={6} dir="ltr" onChange={(e) => set({ prefix: e.target.value.replace(/[^A-Za-z0-9\-._/]/g, "") })} data-testid="numbering-fmt-prefix" />
        </div>
      </label>
      <label className="grid gap-1 text-sm">
        {t("num.fmt.year")}
        <select className={select} value={fmt.year} onChange={(e) => set({ year: e.target.value as YearPart, reset: e.target.value === "none" ? false : fmt.reset })} data-testid="numbering-fmt-year">
          <option value="none">{t("num.fmt.year.none")}</option>
          <option value="yy">{t("num.fmt.year.yy")}</option>
          <option value="yyyy">{t("num.fmt.year.yyyy")}</option>
        </select>
      </label>
      <label className="grid gap-1 text-sm">
        {t("num.fmt.sep")}
        <select className={select} value={fmt.sep} onChange={(e) => set({ sep: e.target.value })} data-testid="numbering-fmt-sep">
          {SEPARATORS.map((s) => (
            <option key={s} value={s}>
              {s === "" ? t("num.fmt.sep.none") : s}
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1 text-sm">
        {t("num.fmt.digits")}
        <div className="w-24">
          <TextInput inputMode="numeric" value={String(fmt.digits)} onChange={(e) => set({ digits: Math.min(9, Number(e.target.value.replace(/\D/g, "")) || 0) })} data-testid="numbering-fmt-digits" />
        </div>
      </label>
      {fmt.year !== "none" && (
        <>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={fmt.reset} onChange={(e) => set({ reset: e.target.checked })} data-testid="numbering-fmt-reset" />
            {t("num.fmt.reset")}
          </label>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={fmt.yearFirst} onChange={(e) => set({ yearFirst: e.target.checked })} />
            {t("num.fmt.yearFirst")}
          </label>
        </>
      )}
    </div>
  );
}
