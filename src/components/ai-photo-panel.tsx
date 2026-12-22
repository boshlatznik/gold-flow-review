/**
 * ניהול → השוואת מודלים → זיהוי קופסה מתמונה (בעלים, 20.10.2026). הבדיקה ההפוכה: קודם כל המודלים עונים מהתמונות בלבד; אחר
 * כך נפתח קובץ הסכין של היצרן (PDF / CF2, חובה לכל תמונת בדיקה) וקובע — הכי קרוב, ובשוויון המהיר, מנצח והופך למודל של
 * האתר. כל מודל מקבל SKILL מהפספוסים שלו מול הקבצים. פעם בחודש — לבד (המשימה הלילית), ומחליפים רק כשיש טוב יותר בבירור.
 */
import { useEffect, useRef, useState } from "react";
import { asBase64, downscale } from "@/components/die-layout-tool";
import { addPhotoRef, attachPhotoRefDie, finishPhotoBench, photoBenchState, removePhotoRef, runPhotoBenchModel, setPhotoModelManual, startPhotoBench, type PhotoRefView, type SkillView } from "@/lib/mes/api/ai-photo";
import type { PhotoModelChoice, PhotoRun, RefTruth } from "@/lib/mes/ai/photo-bench.server";
import { fmtDateTime, fmtTime } from "@/lib/mes/rules/dates";
import { runBatch } from "@/lib/batch-run";
import { useT } from "@/lib/i18n";

type State = { route: string; models: string[]; current: PhotoModelChoice; refs: PhotoRefView[]; runs: PhotoRun[]; skills: SkillView[]; styles: { id: string; name: string }[] };

const FIELD = "h-10 w-full min-w-0 rounded-md border border-line bg-card px-2 text-sm text-ink outline-none focus:border-action";
const HOW: Record<PhotoModelChoice["how"], string> = { auto: "נבחר בהשוואה", manual: "נבחר ידנית", default: "ברירת מחדל (עוד לא הייתה השוואה)" };
const ROLES: [string, string][] = [
  ["cut", "חיתוך"],
  ["crease", "ביג"],
  ["rcrease", "ביג הפוך"],
  ["perf", "פרפורציה"],
  ["partial", "ריץ"],
  ["ignore", "התעלם"],
];
const DIE_ACCEPT = "application/pdf,.pdf,.cf2";
const pct = (v: number | null) => (v == null ? "—" : `${Math.round(v * 1000) / 10}%`);
const secs = (ms: number | null | undefined) => (ms ? `${Math.round(ms / 100) / 10} ש׳` : "—");

export function AiPhotoPanel() {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [die, setDie] = useState<File | null>(null);
  const [expect, setExpect] = useState("none");
  const [note, setNote] = useState("");
  const [added, setAdded] = useState<RefTruth | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const dieRef = useRef<HTMLInputElement>(null);

  async function load() {
    const res = await photoBenchState();
    if (!res.ok) return setError(res.error);
    setState(res.data);
  }
  const { t } = useT();
  const stop = useRef(false);
  const [stopping, setStopping] = useState(false);
  useEffect(() => {
    void load();
    return () => {
      stop.current = true;
    };
  }, []);

  const styleName = (id: string) => (id === "none" ? "לא אחד הסגנונות" : (state?.styles.find((s) => s.id === id)?.name ?? id));

  async function add() {
    if (!file) return setError("בוחרים תמונה");
    setError("");
    setAdded(null);
    setBusy(die ? "שומר את התמונה ובודק את קובץ הסכין…" : "שומר את התמונה…");
    const blob = await downscale(file);
    const res = await addPhotoRef({ data: { data: await asBase64(blob), type: "image/jpeg", expectStyle: expect, note, die: die ? { name: die.name, data: await asBase64(die) } : null } });
    setBusy("");
    if (!res.ok) {
      setError(res.error);
      return load();
    }
    setAdded(res.data.truth);
    setFile(null);
    setDie(null);
    setNote("");
    if (fileRef.current) fileRef.current.value = "";
    if (dieRef.current) dieRef.current.value = "";
    await load();
  }

  async function attach(id: string, f: File | null, roles: Record<string, string>) {
    setError("");
    setBusy("בודק את קובץ הסכין…");
    const res = await attachPhotoRefDie({ data: { id, name: f?.name ?? "", data: f ? await asBase64(f) : "", roles } });
    setBusy("");
    if (!res.ok) return setError(res.error);
    await load();
  }

  async function remove(id: string) {
    const res = await removePhotoRef({ data: { id } });
    if (!res.ok) return setError(res.error);
    await load();
  }

  async function run() {
    setError("");
    if (!window.confirm(t("batch.confirmModels", { n: state?.models.length ?? 0, p: withDie }))) return;
    const start = await startPhotoBench();
    if (!start.ok) return setError(start.error);
    const { runId, models } = start.data;
    stop.current = false;
    setStopping(false);
    const batch = await runBatch(models, stop, async (model, i) => {
      setBusy(`שלב 1 — תשובות מהתמונות בלבד: ${model} (${i + 1}/${models.length}), עד כדקה וחצי…`);
      // בקשה שנפלה (רשת, זמן) לא עוצרת את ההשוואה: המודל נשאר בלי תשובות וממשיכים לבא
      const res = await runPhotoBenchModel({ data: { runId, model } }).catch(() => ({ ok: false as const, error: "הבקשה לא הסתיימה" }));
      if (!res.ok) setError(`${model}: ${res.error}`);
    });
    if (batch.stopped) {
      setStopping(false);
      setBusy("");
      return setError(t("batch.stoppedAfter", { n: batch.done, m: batch.total }));
    }
    setBusy("שלב 2 — בדיקה מול קבצי הסכין…");
    const done = await finishPhotoBench({ data: { runId } }).catch(() => ({ ok: false as const, error: "הבדיקה מול קבצי הסכין לא הסתיימה" }));
    setBusy("");
    if (!done.ok) return setError(done.error);
    await load();
  }

  async function choose(model: string) {
    const res = await setPhotoModelManual({ data: { model } });
    if (!res.ok) return setError(res.error);
    await load();
  }

  const withDie = state?.refs.filter((r) => r.truth).length ?? 0;
  const last = state?.runs[0];

  return (
    <section className="grid gap-3 rounded-xl border border-line bg-card p-3" aria-label="זיהוי קופסה מתמונה">
      <div className="grid gap-1">
        <h2 className="text-lg font-bold text-title">זיהוי קופסה מתמונה — איזה מודל</h2>
        <p className="text-sm text-muted">
          הבדיקה ההפוכה: קודם כל המודלים עונים מהתמונות בלבד (סגנון ומידות, עם הזמן); רק אחר כך נפתח קובץ הסכין של היצרן וקובע — מי שהיה הכי קרוב, ובשוויון המהיר, מנצח והופך למודל של האתר. בלי קובץ סכין אין השוואה. כל מודל מקבל SKILL מהפספוסים שלו מול הקבצים: הערות לפרומפט שלו ותיקון של החטאה קבועה במידות. פעם בחודש ההשוואה רצה לבד, ומחליפה רק כשיש טוב יותר בבירור.
        </p>
      </div>
      {error ? (
        <p className="rounded-md bg-late px-3 py-2 text-sm font-semibold text-late-ink" role="alert">
          {error}
        </p>
      ) : null}
      {state ? (
        <>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" aria-label="המודל לתמונות">
            <span className="font-semibold text-title">המודל עכשיו: {state.current.model}</span>
            <span className="text-muted">
              {HOW[state.current.how]}
              {state.current.chosenAt ? ` · ${fmtDateTime(state.current.chosenAt)}` : ""}
            </span>
            {state.current.how === "manual" ? (
              <button type="button" className="text-sm font-semibold text-action-ink" onClick={() => void choose("")}>
                חזרה לבחירה האוטומטית
              </button>
            ) : null}
          </p>

          <div className="grid gap-2">
            <h3 className="font-semibold text-title">
              תמונות בדיקה ({state.refs.length}) · {withDie} עם קובץ סכין
            </h3>
            {state.refs.length ? (
              <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {state.refs.map((r, i) => (
                  <RefCard key={r.id} r={r} n={i + 1} styleName={styleName} busy={Boolean(busy)} onAttach={(f, roles) => void attach(r.id, f, roles)} onRemove={() => void remove(r.id)} />
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">עוד אין תמונות בדיקה. מוסיפים כאן — תמונה וקובץ הסכין של היצרן — או ב״שמור כתמונת בדיקה״ אחרי צילום בכלי סידור הסכינים.</p>
            )}
            <div className="grid gap-2 rounded-md border border-dashed border-line p-2 sm:grid-cols-2" aria-label="תמונת בדיקה חדשה">
              <label className="grid gap-0.5 text-xs text-muted">
                תמונה של קופסה פרוסה (עם סרגל)
                <input ref={fileRef} type="file" accept="image/*" className="text-sm" aria-label="תמונת בדיקה" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              </label>
              <label className="grid gap-0.5 text-xs text-muted">
                קובץ הסכין של היצרן (PDF / CF2) — חובה להשוואה
                <input ref={dieRef} type="file" accept={DIE_ACCEPT} className="text-sm" aria-label="קובץ הסכין של תמונת הבדיקה" onChange={(e) => setDie(e.target.files?.[0] ?? null)} />
              </label>
              <label className="grid gap-0.5 text-xs text-muted">
                מה זה לדעתך (הקובץ קובע; סתירה תוצג)
                <select className={FIELD} value={expect} onChange={(e) => setExpect(e.target.value)} aria-label="סגנון נכון">
                  <option value="none">לא אחד הסגנונות</option>
                  {state.styles.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-0.5 text-xs text-muted">
                הערה
                <input className={FIELD} value={note} onChange={(e) => setNote(e.target.value)} aria-label="הערה לתמונה" />
              </label>
              <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
                <button type="button" className="h-10 rounded-md border border-line bg-card px-3 text-sm font-semibold text-action-ink disabled:opacity-50" disabled={!file || Boolean(busy)} onClick={() => void add()}>
                  הוספה
                </button>
                {file && !die ? <span className="text-xs text-hold-ink">בלי קובץ הסכין התמונה נשמרת, אבל לא נכנסת להשוואה עד שמצרפים אותו</span> : null}
              </div>
              {added ? (
                <p className="text-xs sm:col-span-2" role="status">
                  נוספה. <TruthLine t={added} styleName={styleName} />
                </p>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="h-10 rounded-md bg-action px-4 text-sm font-bold text-header disabled:opacity-50" disabled={!withDie || Boolean(busy)} onClick={() => void run()}>
              הרץ השוואה עכשיו ({state.models.length} מודלים · {withDie} תמונות)
            </button>
            {!withDie && state.refs.length ? <span className="text-sm font-semibold text-late-ink">אין השוואה בלי קובץ סכין: מצרפים לכל תמונה את קובץ ה־PDF / CF2 של היצרן</span> : null}
            {withDie && withDie < state.refs.length ? <span className="text-xs text-muted">{state.refs.length - withDie} תמונות בלי קובץ סכין לא נכנסות</span> : null}
            {busy ? (
              <button
                type="button"
                className="h-10 rounded-md border border-line bg-card px-3 text-sm font-semibold text-late-ink disabled:opacity-50"
                disabled={stopping}
                onClick={() => {
                  stop.current = true;
                  setStopping(true);
                }}
              >
                {stopping ? t("batch.stopping") : t("batch.stop")}
              </button>
            ) : null}
            {busy ? (
              <span className="text-sm text-muted" role="status">
                {busy}
              </span>
            ) : null}
          </div>

          {last ? <LastRun run={last} current={state.current.model} styleName={styleName} onChoose={(m) => void choose(m)} /> : null}
        </>
      ) : (
        <p className="text-sm text-muted">טוען…</p>
      )}
    </section>
  );
}

/** מה קובץ הסכין אומר: הסגנון והמידות שבונים אותו, או "לא אחד הסגנונות" עם הגודל והקרוב; סתירה מול מה שסומן */
function TruthLine({ t, styleName }: { t: RefTruth; styleName: (id: string) => string }) {
  const size = `${t.size[0]} × ${t.size[1]} מ״מ`;
  const params = t.params ? Object.entries(t.params).map(([k, v]) => `${k} ${v}`).join(" · ") : "";
  const near = t.fits[0];
  return (
    <span className="grid gap-0.5">
      <span>
        לפי הקובץ: {t.match === "structure" ? "התאמה מבנית ל־" : ""}<b>{styleName(t.style)}</b>
        {t.style === "none" ? ` · ${size}${near ? ` (הקרוב: ${styleName(near.style)}, ${near.mean} מ״מ)` : ""}` : ` · ${params} · סטייה ${t.mean} מ״מ`}
      </span>
      {t.match === "structure" && t.note ? <span className="text-muted">{t.note}</span> : null}
      {t.conflict ? <span className="font-semibold text-late-ink">{t.conflict}</span> : null}
      {t.warning ? <span className="text-muted">{t.warning}</span> : null}
    </span>
  );
}

function RefCard({ r, n, styleName, busy, onAttach, onRemove }: { r: PhotoRefView; n: number; styleName: (id: string) => string; busy: boolean; onAttach: (f: File | null, roles: Record<string, string>) => void; onRemove: () => void }) {
  const [roles, setRoles] = useState<Record<string, string>>(r.dieRoles);
  useEffect(() => setRoles(r.dieRoles), [r.dieRoles]);
  return (
    <li className="grid content-start gap-1 rounded-md border border-line bg-paper p-1 text-xs" aria-label={`תמונת בדיקה ${n}`}>
      <img src={r.url} alt={`תמונת בדיקה ${n}`} className="h-24 w-full rounded object-cover" />
      <span className="text-muted">סומן: {styleName(r.expectStyle)}</span>
      {r.note ? <span className="text-muted">{r.note}</span> : null}
      {r.truth ? (
        <>
          <a className="font-semibold text-action-ink" href={r.dieUrl} target="_blank" rel="noreferrer">
            {r.dieName || "קובץ הסכין"}
          </a>
          <TruthLine t={r.truth} styleName={styleName} />
          {r.truth.colors.length ? (
            <details>
              <summary className="cursor-pointer text-muted">תפקידי צבעים בקובץ</summary>
              <div className="mt-1 grid gap-1">
                {r.truth.colors.map((c) => (
                  <label key={c.color} className="flex items-center gap-1">
                    <span className="inline-block size-3 rounded border border-line" style={{ background: c.color }} />
                    <span dir="ltr" className="w-16 text-muted">
                      {c.color}
                    </span>
                    <select className="h-8 min-w-0 flex-1 rounded border border-line bg-card px-1" value={roles[c.color] ?? c.role} onChange={(e) => setRoles((cur) => ({ ...cur, [c.color]: e.target.value }))} aria-label={`תפקיד ${c.color}`}>
                      {ROLES.map(([id, name]) => (
                        <option key={id} value={id}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
                <button type="button" className="justify-self-start font-semibold text-action-ink disabled:opacity-50" disabled={busy} onClick={() => onAttach(null, roles)}>
                  בדוק שוב את הקובץ לפי התפקידים
                </button>
              </div>
            </details>
          ) : null}
        </>
      ) : (
        <>
          <span className="justify-self-start rounded bg-late px-1.5 py-0.5 font-bold text-late-ink">חסר PDF</span>
          <label className="grid gap-0.5 text-muted">
            קובץ הסכין של היצרן (PDF / CF2)
            <input type="file" accept={DIE_ACCEPT} className="text-xs" aria-label={`קובץ סכין לתמונה ${n}`} disabled={busy} onChange={(e) => e.target.files?.[0] && onAttach(e.target.files[0], {})} />
          </label>
        </>
      )}
      <button type="button" className="justify-self-start text-muted hover:text-late-ink" onClick={onRemove} aria-label={`מחיקת תמונת בדיקה ${n}`}>
        מחיקה
      </button>
    </li>
  );
}

/** ההשוואה האחרונה: מתי ענו ומתי נבדק מול הקבצים, הדירוג, ומה כל מודל למד */
function LastRun({ run, current, styleName, onChoose }: { run: PhotoRun; current: string; styleName: (id: string) => string; onChoose: (model: string) => void }) {
  if (run.legacy)
    return <p className="text-sm text-muted">השוואה קודמת ({fmtDateTime(run.runAt)}) — מלפני הבדיקה מול קובץ הסכין, ולא נספרת. מריצים השוואה חדשה עם קבצי הסכין.</p>;
  const answers = Object.values(run.results);
  const started = answers.map((a) => a.startedAt).sort()[0];
  const answered = answers.map((a) => a.answeredAt ?? "").filter(Boolean).sort().at(-1);
  const check = run.checked;
  return (
    <div className="grid gap-2" aria-label="השוואה אחרונה">
      <h3 className="font-semibold text-title">
        השוואה אחרונה · {fmtDateTime(run.runAt)} · {run.trigger === "monthly" ? "חודשית" : "ידנית"}
        {run.finishedAt ? "" : " · עוד רצה"}
      </h3>
      <p className="text-xs text-muted">
        תשובות מהתמונות: {started ? fmtTime(started) : "—"}–{answered ? fmtTime(answered) : "—"}
        {check ? ` · בדיקה מול קבצי הסכין: ${fmtTime(check.at)} (${secs(check.ms)})` : ""}
      </p>
      {run.note ? <p className="text-sm text-ink">{run.note}</p> : null}
      {check ? (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="text-xs text-muted">
                  <th className="p-1 text-start">מודל</th>
                  <th className="p-1 text-start">ציון</th>
                  <th className="p-1 text-start">סגנון נכון</th>
                  <th className="p-1 text-start">סטיית מידות</th>
                  <th className="p-1 text-start">מרחק מהקובץ</th>
                  <th className="p-1 text-start">זמן (חציון · 90%)</th>
                  <th className="p-1 text-start">יציבות</th>
                  <th className="p-1 text-start">״בטוח״ צדק</th>
                  <th className="p-1 text-start">שגיאות</th>
                  <th className="p-1" />
                </tr>
              </thead>
              <tbody>
                {check.lines.map((l) => (
                  <tr key={l.model} className={`border-t border-line ${l.model === current ? "bg-run" : ""}`}>
                    <td className="p-1 font-semibold">
                      {l.model}
                      {l.model === check.winner ? <span className="ms-1 text-xs text-run-ink">מנצח</span> : null}
                    </td>
                    <td className="p-1 tabular-nums">{l.score}</td>
                    <td className="p-1 tabular-nums">
                      {l.styleOk}/{l.tries}
                    </td>
                    <td className="p-1 tabular-nums">{pct(l.sizeErr)}</td>
                    <td className="p-1 tabular-nums">{l.dieMean == null ? "—" : `${l.dieMean} מ״מ`}</td>
                    <td className="p-1 tabular-nums">
                      {secs(l.medianMs)} · {secs(l.p90Ms)}
                    </td>
                    <td className="p-1 tabular-nums">{l.stable}</td>
                    <td className="p-1 tabular-nums">{l.highOk}</td>
                    <td className="p-1 tabular-nums">{l.errors}</td>
                    <td className="p-1">
                      {l.model === current ? (
                        <span className="text-xs font-semibold text-run-ink">בשימוש</span>
                      ) : (
                        <button type="button" className="text-xs font-semibold text-action-ink" onClick={() => onChoose(l.model)}>
                          לעבוד עם זה
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="grid gap-1" aria-label="מה כל מודל למד">
            {check.lines.map((l) => {
              const sk = check.skills[l.model];
              if (!sk) return null;
              return (
                <details key={l.model} className="rounded-md border border-line bg-paper px-2 py-1 text-xs">
                  <summary className="cursor-pointer font-semibold">{l.model} — מה למד (SKILL)</summary>
                  <ul className="mt-1 list-disc ps-5">
                    {sk.summary.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                  {sk.notes.length ? (
                    <>
                      <p className="mt-1 font-semibold">הוראות שנכנסות לפרומפט שלו:</p>
                      <ul className="list-disc ps-5" dir="ltr">
                        {sk.notes.map((line) => (
                          <li key={line}>{line}</li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                </details>
              );
            })}
          </div>
          <p className="text-xs text-muted">
            האמת מהקבצים:{" "}
            {Object.values(check.truths)
              .map((t) => `${styleName(t.style)} ${t.size[0]}×${t.size[1]}`)
              .join(" · ")}
          </p>
        </>
      ) : null}
    </div>
  );
}
