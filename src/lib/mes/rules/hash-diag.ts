/**
 * אבחון של הסוכן בשרת חשבשבת (hotfix-2): מה בתיקיית הקליטה (שמות, גדלים, זמנים), מה כתוב בקובץ ההפעלה, ומה היומן המלא של Masofon2 בכל ריצה.
 * נשלח עם הדיווח הרגיל, נשמר בתוך last_report ומוצג לאדמין במסך חשבשבת — כדי לראות למה Masofon2 אומרת "Itemin.prm קובץ לא קיים" כשהקובץ נכתב.
 * בלי סודות: הסוכן מחליף שורה שנראית כסיסמה / מפתח, והאתר מנקה שוב ומגביל גדלים (הקלט מגיע מהרשת). טהור, בלי מסד.
 */
export type HashDiag = {
  at: string;
  computer: string;
  importDir: string;
  importShare: string;
  dir: { name: string; size: number; mtime: string }[];
  share: { name: string; size: number; mtime: string }[];
  bat: { path: string; mtime: string; text: string }[];
  err: { name: string; mtime: string; text: string }[];
};

export const HIDDEN_LINE = "[שורה הוסתרה: ייתכן שיש בה סיסמה]";
const SECRET = /pass|pwd|סיסמ|secret|token|nhs_|\bkey\b|\s-p\s?\S|\/p[: ]/i;
const TEXT_MAX = 6000;

export function hideSecrets(text: string): string {
  const out = text
    .split(/\r?\n/)
    .map((l) => (SECRET.test(l) && l !== HIDDEN_LINE ? HIDDEN_LINE : l))
    .join("\n");
  return out.length > TEXT_MAX ? out.slice(0, TEXT_MAX) : out;
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const arr = (v: unknown, max: number): Record<string, unknown>[] => (Array.isArray(v) ? v.slice(0, max).filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === "object") : []);

/** הקלט מהסוכן → מה שנשמר. לא אובייקט תקין: null */
export function cleanDiag(raw: unknown): HashDiag | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const files = (v: unknown) => arr(v, 80).map((f) => ({ name: str(f.name, 200), size: Number.isFinite(Number(f.size)) ? Math.trunc(Number(f.size)) : -1, mtime: str(f.mtime, 40) }));
  const texts = (v: unknown, max: number) => arr(v, max).map((f) => ({ path: str(f.path, 260), name: str(f.name, 200), mtime: str(f.mtime, 40), text: hideSecrets(str(f.text, TEXT_MAX * 2)) }));
  return {
    at: str(r.at, 40),
    computer: str(r.computer, 80),
    importDir: str(r.importDir, 260),
    importShare: str(r.importShare, 260),
    dir: files(r.dir),
    share: files(r.share),
    bat: texts(r.bat, 4).map((b) => ({ path: b.path, mtime: b.mtime, text: b.text })),
    err: texts(r.err, 4).map((e) => ({ name: e.name, mtime: e.mtime, text: e.text })),
  };
}

/**
 * הריצה האחרונה של קובץ ההפעלה של Masofon2 בשרת (המעבר ל־MAIN_SERVER, 23.11): איזה שלב (cards / accounts / notes / orders / probe / dry),
 * כמה שניות, קוד היציאה, והאם נעצרה כי לא הסתיימה בזמן. נשלח עם report / error ונשמר ב־last_report.run — כך רואים במסך מה קרה גם כשלא נקלט כלום.
 */
export type HashRun = {
  phase: string;
  at: string;
  seconds: number;
  exitCode: number;
  timedOut: boolean;
  computer: string;
  runFile: string;
  runDir: string;
  error: string;
  /** ריצת בדיקה (dry): מה היה נשלח */
  notes: string[];
  newItems: string[];
  newAccounts: string[];
};

const list = (v: unknown, max: number, len: number): string[] => (Array.isArray(v) ? v.slice(0, max).map((x) => String(x ?? "").slice(0, len)).filter(Boolean) : []);
const int = (v: unknown, none: number) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Math.trunc(Number(v)) : none);

export function cleanRun(raw: unknown): HashRun | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const phase = str(r.phase, 20);
  if (!phase) return null;
  return {
    phase,
    at: str(r.at, 40),
    seconds: Math.max(0, int(r.seconds, 0)),
    exitCode: int(r.exitCode, -1),
    timedOut: r.timedOut === true,
    computer: str(r.computer, 80),
    runFile: str(r.runFile, 260),
    runDir: str(r.runDir, 260),
    error: hideSecrets(str(r.error, 400)),
    notes: list(r.notes, 60, 40),
    newItems: list(r.newItems, 60, 40),
    newAccounts: list(r.newAccounts, 60, 40),
  };
}

/** בדיקת המוכנות של השרת (hash-sync.ps1 -Check): שורה לכל בדיקה. נשמרת ב־last_report.check ומוצגת לאדמין */
export const CHECK_STATES = ["OK", "INFO", "WARN", "FAIL"] as const;
export type HashCheckRow = { state: (typeof CHECK_STATES)[number]; name: string; detail: string };
export type HashCheck = { at: string; rows: HashCheckRow[] };

export function cleanCheck(raw: unknown, at: string): HashCheck | null {
  const rows = arr(raw, 80)
    .map((r) => ({ state: str(r.state, 5).toUpperCase(), name: str(r.name, 80), detail: hideSecrets(str(r.detail, 600)) }))
    .filter((r): r is HashCheckRow => (CHECK_STATES as readonly string[]).includes(r.state) && Boolean(r.name));
  return rows.length ? { at, rows } : null;
}
