/** אבחון הקליטה לאדמין (hotfix-2): מה בתיקיית הקליטה, מה בקובץ ההפעלה ומה היומן המלא של Masofon2 בריצה האחרונה. נסגר כברירת מחדל */
import { useT } from "@/lib/i18n";
import type { HashCheck, HashDiag, HashRun } from "@/lib/mes/rules/hash-diag";
import { fmtDateTime } from "@/lib/mes/rules/dates";

function Files({ rows }: { rows: HashDiag["dir"] }) {
  return (
    <pre dir="ltr" className="overflow-x-auto rounded bg-paper p-2 text-xs">
      {rows.map((f) => `${f.name}  ${f.size < 0 ? "<dir>" : f.size}  ${f.mtime}`).join("\n")}
    </pre>
  );
}

export function HashDiagView({ diag }: { diag: HashDiag }) {
  const { t } = useT();
  return (
    <details className="rounded-md border border-line p-2">
      <summary className="cursor-pointer font-semibold">
        {t("hashdiag.title")} · {diag.at}
      </summary>
      <div className="mt-2 grid gap-2">
        <p className="text-xs text-muted" dir="ltr">
          {diag.computer} · {diag.importDir} · {diag.importShare}
        </p>
        <h4 className="font-semibold">{t("hashdiag.dir")}</h4>
        <Files rows={diag.dir} />
        <h4 className="font-semibold">{t("hashdiag.share")}</h4>
        <Files rows={diag.share} />
        <h4 className="font-semibold">{t("hashdiag.bat")}</h4>
        {diag.bat.length ? diag.bat.map((b) => (
          <div key={b.path}>
            <p className="text-xs text-muted" dir="ltr">{b.path} · {b.mtime}</p>
            <pre dir="ltr" className="overflow-x-auto rounded bg-paper p-2 text-xs whitespace-pre-wrap">{b.text}</pre>
          </div>
        )) : <p className="text-muted">{t("hashdiag.none")}</p>}
        <h4 className="font-semibold">{t("hashdiag.err")}</h4>
        {diag.err.length ? diag.err.map((e) => (
          <div key={e.name}>
            <p className="text-xs text-muted" dir="ltr">{e.name} · {e.mtime}</p>
            <pre dir="ltr" className="overflow-x-auto rounded bg-paper p-2 text-xs whitespace-pre-wrap">{e.text}</pre>
          </div>
        )) : <p className="text-muted">{t("hashdiag.none")}</p>}
      </div>
    </details>
  );
}

const PHASES = {
  cards: "hashdiag.phase.cards",
  accounts: "hashdiag.phase.accounts",
  notes: "hashdiag.phase.notes",
  orders: "hashdiag.phase.orders",
  probe: "hashdiag.phase.probe",
  dry: "hashdiag.phase.dry",
} as const;

/** הריצה האחרונה של קובץ ההפעלה (Masofon2) בשרת: שלב, משך, קוד יציאה; אדום כשנעצרה כי לא הסתיימה בזמן או לא רצה. ריצת בדיקה: מה היה נשלח */
export function HashRunLine({ run }: { run: HashRun }) {
  const { t } = useT();
  const key = PHASES[run.phase as keyof typeof PHASES];
  const phase = key ? t(key) : run.phase;
  if (run.phase === "dry") {
    return (
      <p className="text-muted" data-testid="hash-run">
        {t("hashdiag.runDry", { notes: run.notes.join(", ") || "—" })}
      </p>
    );
  }
  const bad = run.timedOut || Boolean(run.error);
  return (
    <p className={bad ? "text-[#b42318]" : "text-muted"} data-testid="hash-run">
      {t("hashdiag.run", { phase, seconds: run.seconds, code: run.exitCode })}
      {run.timedOut ? ` · ${t("hashdiag.runTimedOut")}` : ""}
      {run.error ? <bdi dir="ltr"> · {run.error}</bdi> : null}
    </p>
  );
}

/** בדיקת המוכנות של השרת (hash-sync.ps1 -Check): שורה לכל בדיקה, כמו שהסוכן הדפיס אותה (אנגלית). נסגר כברירת מחדל, נפתח כשיש FAIL */
export function HashCheckView({ check }: { check: HashCheck }) {
  const { t } = useT();
  const fails = check.rows.filter((r) => r.state === "FAIL").length;
  return (
    <details className="rounded-md border border-line p-2" open={fails > 0} data-testid="hash-check">
      <summary className="cursor-pointer font-semibold">
        {t("hashdiag.check")} · {fmtDateTime(check.at)} · <bdi dir="ltr">{fails} FAIL</bdi>
      </summary>
      <pre dir="ltr" className="mt-2 overflow-x-auto rounded bg-paper p-2 text-xs whitespace-pre-wrap">
        {check.rows.map((r) => `${r.state.padEnd(5)} ${r.name}: ${r.detail}`).join("\n")}
      </pre>
    </details>
  );
}
