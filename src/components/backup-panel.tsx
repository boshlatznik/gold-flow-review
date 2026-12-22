/**
 * ניהול ← גיבוי (בעלים בלבד; משתמש, 19.10.2026: "דף גיבוי עם מידע רלוונטי, הורדות של קבצים כשצריך").
 * מה מצב הגיבוי הלילי (ענן + העותק ב־GOLD-SERVER), מה דורש טיפול, הורדה של גיבוי, קבצי ההתקנה, ואיך משחזרים.
 */
import { useCallback, useEffect, useState } from "react";
import { Download, ExternalLink, HardDrive, Cloud, AlertTriangle, CheckCircle2, RotateCcw, X } from "lucide-react";
import { BarButton, Note, TextInput } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import { backupStatus, restoreBackup, setRestorePassword, type BackupRun, type BackupStatus } from "@/lib/mes/api";
import { runSaved } from "@/lib/mes/rules/backup-health";
import { fmtDateTime, fmtDate } from "@/lib/mes/rules/dates";

const mb = (bytes: number) => (bytes ? `${(bytes / 1024 ** 2).toLocaleString("he-IL", { maximumFractionDigits: 1 })} MB` : "—");
const gb = (bytes: number) => (bytes ? `${(bytes / 1024 ** 3).toLocaleString("he-IL", { maximumFractionDigits: 1 })} GB` : "—");

export function BackupPanel() {
  const { t } = useT();
  const [data, setData] = useState<BackupStatus | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  /** הגיבוי שבוחרים לשחזר — פותח את חלון האישור עם הסיסמה */
  const [restoring, setRestoring] = useState<BackupRun | null>(null);
  const load = useCallback(async () => {
    const res = await backupStatus();
    if (res.ok) setData(res.data);
    else setError(res.error);
  }, []);
  useEffect(() => void load(), [load]);
  if (error) return <Note text={error} />;
  if (!data) return <p className="min-h-dvh text-sm text-muted">טוען…</p>;
  const lastOk = data.runs.find((r) => runSaved(r.status));
  const actions = `https://github.com/${data.repo}/actions/workflows/backup.yml`;
  return (
    <div className="grid gap-3">
      <Note text={note} />
      <section className="rounded-xl border border-line bg-card p-4" aria-label="מצב הגיבוי">
        <h2 className="text-base font-bold text-title">גיבוי האתר</h2>
        <p className="mt-1 text-sm text-muted">
          כל לילה מ־23:30 נשמר גיבוי מלא בענן: מסד הנתונים והקבצים (והקוד — פעם בשבוע, ביום ראשון). בענן נשמרים {data.keep.cloudDays} ימים אחורה. ב־00:45 המחשב במפעל מוריד עותק ושומר {data.keep.serverDays} יום.
        </p>
        {data.warnings.length ? (
          <ul className="mt-3 grid gap-1 rounded-lg border border-hold-ink/30 bg-hold px-3 py-2 text-sm text-hold-ink" aria-label="דורש טיפול">
            {data.warnings.map((w) => (
              <li key={w} className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden /> {w}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 flex items-center gap-2 rounded-lg bg-run px-3 py-2 text-sm font-semibold text-run-ink">
            <CheckCircle2 className="size-4" aria-hidden /> הגיבוי תקין: גיבוי של הלילה בענן ועותק במחשב במפעל
          </p>
        )}
      </section>

      <div className="grid gap-3 xl:grid-cols-2">
        <section className="rounded-xl border border-line bg-card p-4" aria-label="גיבוי בענן">
          <h3 className="flex items-center gap-2 font-bold text-title">
            <Cloud className="size-5" aria-hidden /> בענן (GitHub, הריפו הפרטי)
          </h3>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
            <Fact k="גיבוי אחרון" v={lastOk ? fmtDateTime(lastOk.madeAt) : "—"} />
            <Fact k="מסד הנתונים" v={lastOk ? mb(lastOk.dbBytes) : "—"} />
            <Fact k="הבא" v="הלילה מ־23:30" />
            <Fact k="נשמר" v={`${data.keep.cloudDays} ימים`} />
          </dl>
          <a href={actions} target="_blank" rel="noopener" className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-action-ink">
            <ExternalLink className="size-4" aria-hidden /> כל הריצות ב־GitHub (שם גם "Run workflow" — גיבוי עכשיו)
          </a>
        </section>

        <section className="rounded-xl border border-line bg-card p-4" aria-label="עותק במחשב במפעל">
          <h3 className="flex items-center gap-2 font-bold text-title">
            <HardDrive className="size-5" aria-hidden /> עותק במחשב במפעל
          </h3>
          {data.copies.length ? (
            data.copies.map((c) => (
              <dl key={c.computer} className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
                <Fact k="מחשב" v={c.computer} />
                <Fact k="דיווח אחרון" v={fmtDateTime(c.reportedAt)} />
                <Fact k="הגיבוי האחרון אצלו" v={c.latestDay ? fmtDate(c.latestDay) : "—"} />
                <Fact k="גיבויים שמורים" v={`${c.kept} · ${gb(c.totalBytes)}`} />
                <Fact k="תיקייה" v={c.dir} ltr />
                <Fact k="מקום פנוי בדיסק" v={gb(c.freeBytes)} />
                <Fact k="נשמר" v={`${data.keep.serverDays} יום`} />
              </dl>
            ))
          ) : (
            <p className="mt-3 text-sm text-muted">עוד לא הותקן. ההתקנה למטה, בחלק "התקנה ב־GOLD-SERVER".</p>
          )}
        </section>
      </div>

      {data.hash || data.hashWarnings.length ? (
        <section className="rounded-xl border border-line bg-card p-4" aria-label="גיבוי חשבשבת">
          <h3 className="flex items-center gap-2 font-bold text-title">
            <HardDrive className="size-5" aria-hidden /> גיבוי חשבשבת (MAIN_SERVER)
          </h3>
          <p className="mt-1 text-sm text-muted">עותק מלא של החברה כל שעה בשעות העבודה ובלילה. נשמר הכל ל־3 ימים, ואז גיבוי אחד לכל יום ל־30 יום. השחזור נעשה בשרת, ומחזיר את כל החברה לאותו רגע.</p>
          {data.hashWarnings.length ? (
            <ul className="mt-3 grid gap-1 rounded-lg border border-hold-ink/30 bg-hold px-3 py-2 text-sm text-hold-ink" aria-label="חשבשבת דורש טיפול">
              {data.hashWarnings.map((w) => (
                <li key={w} className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden /> {w}
                </li>
              ))}
            </ul>
          ) : null}
          {data.hash ? (
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
              <Fact k="דיווח אחרון" v={fmtDateTime(data.hash.at)} />
              <Fact k="קובץ אחרון" v={data.hash.file || "—"} ltr />
              <Fact k="גודל" v={mb(data.hash.bytes)} />
              <Fact k="גיבויים שמורים" v={`${data.hash.kept} · ${gb(data.hash.totalBytes)}`} />
              <Fact k="מקום פנוי בדיסק" v={gb(data.hash.freeBytes)} />
              <Fact k="שחזור ניסיון" v={data.hash.restoreTest ? `${data.hash.restoreTest.ok ? "הצליח" : "נכשל"} · ${fmtDateTime(data.hash.restoreTest.at)}` : "—"} />
              <Fact k="עותק במחשב אחר" v={data.hash.secondCopy ? `${data.hash.secondCopy.computer} · ${fmtDateTime(data.hash.secondCopy.at)} · ${data.hash.secondCopy.kept} גיבויים` : "—"} />
            </dl>
          ) : null}
        </section>
      ) : null}

      <section className="rounded-xl border border-line bg-card p-4" aria-label="הגיבויים">
        <h3 className="font-bold text-title">הגיבויים</h3>
        <p className="mt-1 text-xs text-muted">
          הורדה מהענן — דרך GitHub (צריך להיות מחובר ל־GitHub): בדף הריצה, בתחתית, הקובץ gold-flow-backup-… . גיבוי ישן מ־{data.keep.cloudDays} ימים — רק בעותק במחשב במפעל.
        </p>
        {data.runs.length ? (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[640px] border-collapse text-sm">
              <thead>
                <tr className="bg-paper text-muted">
                  <th className="px-2 py-2 text-right">לילה</th>
                  <th className="px-2 py-2 text-right">נעשה</th>
                  <th className="px-2 py-2 text-right">מצב</th>
                  <th className="px-2 py-2 text-right">מסד נתונים</th>
                  <th className="px-2 py-2 text-right">קוד</th>
                  <th className="px-2 py-2 text-right">קבצים</th>
                  <th className="px-2 py-2 text-right" />
                  <th className="px-2 py-2 text-right" />
                </tr>
              </thead>
              <tbody>
                {data.runs.map((r) => (
                  <tr key={r.id} className="border-t border-line">
                    <td className="px-2 py-2 font-semibold">{fmtDate(r.day)}</td>
                    <td className="px-2 py-2">{fmtDateTime(r.madeAt)}</td>
                    <td className="px-2 py-2">
                      {r.status === "ok" ? (
                        <span className="rounded bg-run px-1.5 text-xs font-semibold text-run-ink">הצליח</span>
                      ) : r.status === "no-files" ? (
                        <span className="rounded bg-setup px-1.5 text-xs font-semibold text-title">מסד בלי קבצים</span>
                      ) : r.status === "server" ? (
                        <span className="rounded bg-run px-1.5 text-xs font-semibold text-run-ink">{t("backup.run.server")}</span>
                      ) : r.status === "server-making" ? (
                        <span className="rounded bg-setup px-1.5 text-xs font-semibold text-title">{t("backup.run.making")}</span>
                      ) : (
                        <span className="rounded bg-hold px-1.5 text-xs font-semibold text-hold-ink">נכשל</span>
                      )}
                    </td>
                    <td className="px-2 py-2">{mb(r.dbBytes)}</td>
                    <td className="px-2 py-2">{r.codeBytes ? mb(r.codeBytes) : "—"}</td>
                    <td className="px-2 py-2">{r.files || "—"}</td>
                    <td className="px-2 py-2">
                      {r.inCloud ? (
                        <button
                          type="button"
                          onClick={() => setRestoring(r)}
                          aria-label={`שחזור הגיבוי של ${fmtDate(r.day)}`}
                          className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-xs font-semibold text-title hover:border-action"
                        >
                          <RotateCcw className="size-3.5" aria-hidden /> שחזור
                        </button>
                      ) : null}
                    </td>
                    <td className="px-2 py-2">
                      {r.runUrl ? (
                        <a href={r.runUrl} target="_blank" rel="noopener" className="inline-flex items-center gap-1 font-semibold text-action-ink" aria-label={`הורדת הגיבוי של ${fmtDate(r.day)}`}>
                          {r.inCloud ? <Download className="size-4" aria-hidden /> : <ExternalLink className="size-4" aria-hidden />}
                          {r.inCloud ? "הורדה" : "פרטי הריצה"}
                        </a>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="mt-3 text-sm text-muted">עוד לא נרשם גיבוי. אחרי הלילה הראשון הוא יופיע כאן.</p>
        )}
      </section>

      {restoring ? <RestoreDialog run={restoring} onClose={() => setRestoring(null)} onDone={(text) => (setRestoring(null), setNote(text), void load())} /> : null}
      <div className="grid gap-3 xl:grid-cols-2">
        <section className="rounded-xl border border-line bg-card p-4" aria-label="התקנה ב־GOLD-SERVER">
          <h3 className="font-bold text-title">התקנה ב־GOLD-SERVER</h3>
          <ol className="mt-2 grid list-decimal gap-1.5 ps-5 text-sm">
            <li>
              במחשב במפעל מורידים קובץ אחד:{" "}
              <a href="/backup/install-backup.cmd" download className="inline-flex items-center gap-1 font-semibold text-action-ink underline">
                <Download className="size-3.5" aria-hidden />
                <bdi dir="ltr">install-backup.cmd</bdi>
              </a>{" "}
              ולוחצים עליו לחיצה כפולה. הוא מריץ תמיד את הגרסה האחרונה מהאתר.
            </li>
            <li>
              בחלון: "יוצרים מפתח ב־GitHub" פותח טופס ממולא (קריאה בלבד, <b>Actions: Read-only</b>). בוחרים Only select repositories ← <bdi dir="ltr">{data.repo}</bdi> ← Generate token, מעתיקים ומדביקים בחלון ← התקנה. עדיף ליצור את המפתח בדפדפן של המחשב במפעל: בשליטה מרחוק ההדבקה לפעמים לא עוברת. מתקינים כשמחוברים למשתמש Windows שבו רץ סוכן ההדפסה: הדיווח לדף הזה עובר דרכו.
            </li>
            <li>אם משהו לא בסדר, החלון אומר בדיוק מה ומה לתקן, וחוזר. העותקים שכבר בענן יורדים מיד בסיום.</li>
            <li>המחשב מדווח לכאן דרך סוכן ההדפסה שלו — אותו משתמש Windows שבו מותקן הסוכן.</li>
          </ol>
        </section>

        <RestoreArea data={data} onChanged={(text) => (setNote(text), void load())} />
      </div>
    </div>
  );
}

/**
 * שחזור (משתמש, 19.10.2026: "שחזור בלחיצת כפתור אחת על כל אחד מהגיבויים — אישור נוסף עם סיסמה"):
 * הגיבוי נבנה בענף נפרד ב־Neon — האתר החי לא נוגע. המעבר אליו — ב־Neon, אחרי שבודקים.
 */
function RestoreArea({ data, onChanged }: { data: BackupStatus; onChanged: (text: string) => void }) {
  const [password, setPassword] = useState("");
  const [current, setCurrent] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [changing, setChanging] = useState(false);
  async function save() {
    setBusy(true);
    setError("");
    const res = await setRestorePassword({ data: { password, current } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setPassword("");
    setCurrent("");
    setChanging(false);
    onChanged("סיסמת השחזור נשמרה");
  }
  const STATUS: Record<string, [string, string]> = {
    requested: ["רץ ב־GitHub…", "bg-setup text-title"],
    ready: ["מוכן לבדיקה", "bg-run text-run-ink"],
    failed: ["נכשל", "bg-hold text-hold-ink"],
  };
  return (
    <section className="rounded-xl border border-line bg-card p-4" aria-label="שחזור">
      <h3 className="font-bold text-title">שחזור</h3>
      <p className="mt-1 text-sm text-muted">
        "שחזור" ליד גיבוי בונה אותו <b>בעותק נפרד</b> (ענף חדש ב־Neon) — האתר החי ממשיך לעבוד ולא נוגע. אחרי שבודקים שזה המצב הרצוי, מעבירים את האתר
        אליו ב־Neon: הענף הראשי ← Restore ← מהענף המשוחזר (Neon שומר את המצב הקודם כגיבוי).
      </p>
      {!data.restore.ready ? (
        <p className="mt-2 rounded-md bg-paper px-3 py-2 text-xs text-muted">השחזור עוד לא חובר: צריך GITHUB_RESTORE_TOKEN ב־Vercel, ו־NEON_API_KEY + NEON_PROJECT_ID ב־GitHub.</p>
      ) : null}
      {!data.restore.passwordSet || changing ? (
        <form
          className="mt-3 grid gap-2 rounded-lg border border-line bg-paper p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <p className="text-sm font-semibold">{data.restore.passwordSet ? "החלפת סיסמת השחזור" : "קביעת סיסמת שחזור (פעם אחת)"}</p>
          {data.restore.passwordSet ? <TextInput type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} placeholder="הסיסמה הנוכחית" aria-label="הסיסמה הנוכחית" /> : null}
          <TextInput type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="סיסמה חדשה — לפחות 8 תווים" aria-label="סיסמת שחזור חדשה" />
          {error ? <p className="text-sm text-hold-ink">{error}</p> : null}
          <div className="flex gap-2">
            <BarButton type="submit" disabled={busy || password.length < 8}>
              שמירת הסיסמה
            </BarButton>
            {changing ? (
              <BarButton tone="ghost" onClick={() => setChanging(false)}>
                ביטול
              </BarButton>
            ) : null}
          </div>
        </form>
      ) : (
        <p className="mt-2 text-sm">
          סיסמת שחזור קבועה ·{" "}
          <button type="button" className="font-semibold text-action-ink" onClick={() => setChanging(true)}>
            החלפה
          </button>
        </p>
      )}
      {data.restore.history.length ? (
        <ul className="mt-3 grid gap-2 text-sm" aria-label="שחזורים">
          {data.restore.history.map((h) => {
            const [label, tone] = STATUS[h.status] ?? [h.status, "bg-paper text-ink"];
            return (
              <li key={h.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line px-3 py-2">
                <span className="font-semibold">גיבוי {h.day ? fmtDate(h.day) : "—"}</span>
                <span className={`rounded px-1.5 text-xs font-semibold ${tone}`}>{label}</span>
                <span className="text-xs text-muted">
                  {fmtDateTime(h.requestedAt)}
                  {h.requestedBy ? ` · ${h.requestedBy}` : ""}
                  {h.status === "ready" && h.orders ? ` · ${h.orders} הזמנות בעותק` : ""}
                </span>
                {h.branchUrl ? (
                  <a href={h.branchUrl} target="_blank" rel="noopener" className="inline-flex items-center gap-1 text-xs font-semibold text-action-ink">
                    <ExternalLink className="size-3.5" aria-hidden /> <bdi dir="ltr">{h.branchName}</bdi> ב־Neon
                  </a>
                ) : null}
                {h.runUrl ? (
                  <a href={h.runUrl} target="_blank" rel="noopener" className="text-xs text-muted underline">
                    פרטי הריצה
                  </a>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

/** חלון האישור: מה קורה, והסיסמה. שחזור — ענף חדש ב־Neon, האתר החי לא נוגע */
function RestoreDialog({ run, onClose, onDone }: { run: BackupRun; onClose: () => void; onDone: (text: string) => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function go() {
    setBusy(true);
    setError("");
    const res = await restoreBackup({ data: { id: run.id, password } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    onDone(`השחזור של הגיבוי מ־${fmtDate(run.day)} התחיל. בעוד כ־5 דקות העותק יופיע למטה, באזור השחזור, עם קישור אליו ב־Neon`);
  }
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-header/50 p-4" role="dialog" aria-modal="true" aria-label={`שחזור הגיבוי של ${fmtDate(run.day)}`}>
      <form
        className="w-full max-w-md rounded-xl border border-line bg-card p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void go();
        }}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold">שחזור הגיבוי של {fmtDate(run.day)}</h2>
          <button type="button" aria-label="סגירה" className="grid size-9 place-items-center rounded-md text-muted hover:bg-paper" onClick={onClose}>
            <X className="size-5" />
          </button>
        </div>
        <p className="mt-2 text-sm">
          הגיבוי מ־{fmtDateTime(run.madeAt)} ייבנה <b>בעותק נפרד</b> של המסד. האתר החי ממשיך לעבוד כרגיל ולא משתנה. כשהעותק מוכן — בודקים אותו, ואם צריך
          מעבירים אליו את האתר ב־Neon.
        </p>
        <TextInput type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} placeholder="סיסמת השחזור" aria-label="סיסמת השחזור" />
        {error ? <p className="mt-2 text-sm text-hold-ink">{error}</p> : null}
        <div className="mt-3 grid grid-cols-2 gap-2">
          <BarButton type="submit" disabled={busy || !password}>
            {busy ? "מפעיל…" : "שחזור לעותק נפרד"}
          </BarButton>
          <BarButton tone="ghost" onClick={onClose}>
            ביטול
          </BarButton>
        </div>
      </form>
    </div>
  );
}

function Fact({ k, v, ltr }: { k: string; v: string; ltr?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{k}</dt>
      <dd className="truncate font-semibold text-title" dir={ltr ? "ltr" : undefined} title={v}>
        {v}
      </dd>
    </div>
  );
}
