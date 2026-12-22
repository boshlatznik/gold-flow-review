import { useEffect, useState } from "react";
import { BarButton, Note } from "@/components/mes-ui";
import {
  previewPurge,
  purgeOldOrders,
  type PurgeMode,
  type PurgePreview,
} from "@/lib/mes/api";
import { heNum } from "@/lib/mes/catalog";

/**
 * ניקוי הזמנות ישנות (בעלים בלבד): בוחרים עד איזו שנה, רואים בדיוק כמה יימחקו וכמה נשארות (יש להן היסטוריית ייצור),
 * ורק אז מוחקים — בלחיצה שנייה. המחיקה לצמיתות; הסנכרון מהמערכת הישנה לא מחזיר אותן.
 * מה מוחקים — בחירה (בעלים 25.10: "תאפשר את כל המצבים, יהיה בחירה"): בלי היסטוריה / עם היסטוריה בלי תעודות משלוח / הכל /
 * ארכיון בלבד (api/order-archive PurgeMode).
 * הגדרות ← מערכת ותחזוקה ← "ניקוי הזמנות ישנות" (הבעלים 14.12.2026, חלופה A שלב 4): היה חלון מתוך לשונית ההזמנות, עכשיו פריט משלו
 * (?tab=purge, בעלים בלבד — כמו הכפתור שהיה לבעלים בלבד). אותו טופס ואותן פונקציות בשרת.
 */
const PURGE_MODE_TEXT: Record<
  PurgeMode,
  { label: string; hint: string; verb: string; done: string; kept: string }
> = {
  free: {
    label: "רק בלי היסטוריית ייצור",
    hint: "פקע ששוחררה, נסגרה, דווחה או נשלחה — נשארת.",
    verb: "מחיקת",
    done: "נמחקו",
    kept: "נשארות (יש היסטוריית ייצור)",
  },
  history: {
    label: "גם עם היסטוריית ייצור — בלי תעודות משלוח",
    hint: "נמחקים גם הפקעות, הדיווחים, התנועות והמשטחים. הזמנה שיש לה תעודת משלוח — נשארת עם התעודה.",
    verb: "מחיקת",
    done: "נמחקו",
    kept: "נשארות (יש תעודת משלוח)",
  },
  all: {
    label: "הכל — גם תעודות המשלוח",
    hint: "נמחקים גם תעודות המשלוח של ההזמנות האלה. תעודה שיש בה גם הזמנה חדשה יותר — נשארת, עם ההזמנות שבה.",
    verb: "מחיקת",
    done: "נמחקו",
    kept: "נשארות",
  },
  archive: {
    label: "ארכיון בלבד (בלי מחיקה)",
    hint: "לא נמחק כלום: ההזמנות מוסתרות מהלשונית ומהרשימות, ואפשר להציג אותן שוב.",
    verb: "העברה לארכיון של",
    done: "הועברו לארכיון",
    kept: "כבר בארכיון",
  },
};

export function PurgeOrdersPanel() {
  const [info, setInfo] = useState("");
  const [rev, setRev] = useState(0);
  const [through, setThrough] = useState(2019);
  const [mode, setMode] = useState<PurgeMode>("free");
  const [preview, setPreview] = useState<PurgePreview | null>(null);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    setPreview(null);
    setSure(false);
    void previewPurge({ data: { through, mode } }).then((r) =>
      r.ok ? (setPreview(r.data), setError("")) : setError(r.error),
    );
  }, [through, mode, rev]);
  const txt = PURGE_MODE_TEXT[mode];
  const forever = mode !== "archive";
  async function run() {
    if (!preview) return;
    setBusy(true);
    const r = await purgeOldOrders({
      data: { through, mode, confirm: preview.delete },
    });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setRev((n) => n + 1);
    setInfo(
      `${txt.done} ${heNum(r.data.deleted)} הזמנות עד ${through}${r.data.deliveries ? ` · ${heNum(r.data.deliveries)} תעודות משלוח נמחקו` : ""}${r.data.kept ? ` · ${heNum(r.data.kept)} ${txt.kept}` : ""}`,
    );
  }
  const years = Array.from(
    { length: new Date().getFullYear() - 2 - 2016 + 1 },
    (_, i) => 2016 + i,
  );
  return (
    <section
      className="grid w-full max-w-2xl gap-3 rounded-xl border border-line bg-card p-4"
      aria-label="ניקוי הזמנות ישנות"
    >
      <h2 className="text-lg font-bold">ניקוי הזמנות ישנות</h2>
      <label className="grid gap-1 text-sm font-semibold">
        הזמנות שתאריך האספקה שלהן עד סוף
        <select
          className="h-12 rounded-lg border border-line bg-card px-2"
          value={through}
          onChange={(e) => setThrough(Number(e.target.value))}
        >
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="grid gap-1.5" aria-label="מה לעשות בהן">
        <legend className="mb-1 text-sm font-semibold">מה לעשות בהן</legend>
        {(Object.keys(PURGE_MODE_TEXT) as PurgeMode[]).map((m) => (
          <label
            key={m}
            className={`flex cursor-pointer items-start gap-2 rounded-lg border p-2 text-sm ${mode === m ? "border-action bg-action-tint" : "border-line"}`}
          >
            <input
              type="radio"
              name="purge-mode"
              className="mt-0.5 size-4"
              checked={mode === m}
              onChange={() => setMode(m)}
            />
            <span className="grid">
              <b>{PURGE_MODE_TEXT[m].label}</b>
              <span className="text-xs text-muted">
                {PURGE_MODE_TEXT[m].hint}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      {preview ? (
        <>
          <table className="text-sm">
            <thead>
              <tr className="text-muted">
                <th className="text-right">שנה</th>
                <th className="text-right">{forever ? "יימחקו" : "לארכיון"}</th>
                <th className="text-right">{txt.kept}</th>
              </tr>
            </thead>
            <tbody>
              {preview.byYear.map((y) => (
                <tr key={y.year}>
                  <td>{y.year}</td>
                  <td>{heNum(y.delete)}</td>
                  <td>{heNum(y.keep)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-sm">
            {forever ? (
              <>
                יימחקו <b>{heNum(preview.delete)}</b> הזמנות
                {mode === "free" ? " (והטיוטות שלהן)" : " עם כל ההיסטוריה שלהן"}
                {preview.deliveries ? (
                  <>
                    {" "}
                    ו־<b>{heNum(preview.deliveries)}</b> תעודות משלוח
                  </>
                ) : null}{" "}
                — לצמיתות, בלי אפשרות לשחזר (רק מגיבוי). {heNum(preview.keep)}{" "}
                {txt.kept}.
              </>
            ) : (
              <>
                <b>{heNum(preview.delete)}</b> הזמנות יוסתרו (ארכיון).{" "}
                {heNum(preview.keep)} כבר בארכיון.
              </>
            )}
          </p>
        </>
      ) : (
        <p className="text-sm text-muted">בודק…</p>
      )}
      {error ? (
        <p className="text-sm font-semibold text-late-ink" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {!sure ? (
          <BarButton
            disabled={!preview || !preview.delete || busy}
            onClick={() => setSure(true)}
          >
            {txt.verb} {heNum(preview?.delete ?? 0)} הזמנות
          </BarButton>
        ) : (
          <BarButton tone="deep" disabled={busy} onClick={() => void run()}>
            {forever
              ? `כן, למחוק לצמיתות ${heNum(preview?.delete ?? 0)} הזמנות${preview?.deliveries ? ` ו־${heNum(preview.deliveries)} תעודות` : ""}`
              : `כן, להעביר לארכיון ${heNum(preview?.delete ?? 0)} הזמנות`}
          </BarButton>
        )}
        {sure ? (
          <BarButton tone="ghost" onClick={() => setSure(false)}>
            ביטול
          </BarButton>
        ) : null}
      </div>
      <Note text={info} />
    </section>
  );
}
