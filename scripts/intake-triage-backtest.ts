/**
 * הבדיקה לאחור של המיון האוטומטי של תור הקליטה (CTO 24.11.2026, PR 1 של שלושה). קריאה בלבד.
 *
 *   DATABASE_URL=<חיבור> node --import ./_test/db/register.mjs scripts/intake-triage-backtest.ts [--days 28 | --since 2026-11-25T10:00] [--plant <id>] [--draft 0.85] [--recorded] [--ids]
 *   --recorded: ההחלטות כפי שנרשמו בזמן אמת במצב צל (payload.triage), להשוואה מול אנשים ומול הבוט. --ids: טבלה לפי הצעה (מזהים בלבד)
 *   ב־GitHub Actions: .github/workflows/intake-backtest.yml (הפעלה ידנית; הסיכום ב־step summary)
 *
 * מריץ את אותו כלל (rules/intake-triage.ts) על ההצעות של התקופה, מול מה שאנשים עשו (mail/triage-backtest.ts), ומדפיס:
 * דיוק הסגירה האוטומטית, דיוק הטיוטה, כיסוי, פירוק לפי קטגוריה, טבלת ספים לטיוטה, ומזהי הטעויות.
 *
 * בטיחות: DATABASE_URL נקרא מהסביבה בלבד ולא מודפס. הכול בתוך BEGIN READ ONLY שנגמר ב־ROLLBACK, וכל שאילתה נבדקת שהיא select אחת.
 * בלי קריאות AI, בלי קריאת קבצים (mail_files לא נקרא). הפלט: מספרים ומזהי הצעות — לא נושא, שולח, גוף או שמות קבצים.
 * הטוען ‎_test/db/register.mjs‎ רק פותר את "@/..." לקבצי ה־TS; הסקריפט לא משתמש במסד של הבדיקות.
 */
import fs from "node:fs";
import pg from "pg";
import { readConnection } from "./read-connection.mjs";
import { summarize, toMarkdown, type BacktestRow } from "@/lib/mes/mail/triage-backtest";

export function assertSelect(text: string): string {
  const t = String(text).trim().replace(/;\s*$/, "");
  if (!/^select\s/i.test(t) || t.includes(";")) throw new Error("intake-triage-backtest: only a single select statement is allowed");
  return t;
}

type Query = (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

/** fn מקבל פונקציה שמריצה רק select, בתוך BEGIN READ ONLY שמסתיים תמיד ב־ROLLBACK */
export async function readOnlySession<T>(query: Query, fn: (select: Query) => Promise<T>): Promise<T> {
  await query("begin read only", []);
  try {
    return await fn((text, params = []) => query(assertSelect(text), params));
  } finally {
    await query("rollback", []).catch(() => undefined);
  }
}

export const ROWS_SQL = `select p.id, p.kind, p.status, p.payload, p.decided_by_name, p.reason, m.subject, m.from_address, m.excerpt, m.attachments, r.role
  from mail_proposals p
  join mail_messages m on m.id = p.message_id
  left join mail_routes r on r.plant_id = p.plant_id and r.message_key = m.internet_message_id
  where p.created_at > $1::timestamptz and ($2::text = '' or p.plant_id = $2::text)
  order by p.created_at`;

export type BacktestArgs = { days: number; since: string; plant: string; draft: number | undefined; recorded: boolean; ids: boolean };

/** --since (תאריך / תאריך ושעה בשעון UTC, ISO) גובר על --days. --recorded: ההחלטות שנרשמו במצב צל. --ids: טבלה לפי הצעה (מזהים בלבד) */
export function parseArgs(argv: string[], now = new Date()): BacktestArgs {
  const get = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] ?? "" : "";
  };
  const days = Math.min(60, Math.max(1, Number(get("--days")) || 28));
  const plant = get("--plant").trim().slice(0, 80);
  const draftRaw = Number(get("--draft"));
  const draft = Number.isFinite(draftRaw) && draftRaw > 0 && draftRaw <= 1 ? draftRaw : undefined;
  const sinceRaw = get("--since").trim();
  const floor = now.getTime() - 60 * 86_400_000;
  const parsed = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?Z?)?$/.test(sinceRaw) ? Date.parse(sinceRaw.length === 10 ? `${sinceRaw}T00:00:00Z` : sinceRaw.endsWith("Z") ? sinceRaw : `${sinceRaw}Z`) : NaN;
  const sinceMs = Number.isFinite(parsed) ? Math.max(floor, Math.min(parsed, now.getTime())) : now.getTime() - days * 86_400_000;
  return { days, since: new Date(sinceMs).toISOString(), plant, draft, recorded: argv.includes("--recorded"), ids: argv.includes("--ids") };
}

async function main() {
  const databaseUrl = readConnection(process.env).url;
  if (!databaseUrl) {
    console.error("intake-triage-backtest: DATABASE_URL is not set");
    process.exit(2);
  }
  const { days, since, plant, draft, recorded, ids } = parseArgs(process.argv.slice(2));
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const query: Query = async (text, params = []) => (await client.query(text, params)).rows;
    const rows = await readOnlySession(query, (select) => select(ROWS_SQL, [since, plant]));
    const report = toMarkdown(summarize(rows as unknown as BacktestRow[], { draftScore: draft, recorded }), { days, since, plant, ids });
    console.log(report);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
  } finally {
    await client.end().catch(() => undefined);
  }
}

if (process.argv[1] && /intake-triage-backtest\.ts$/.test(process.argv[1])) {
  main().catch((error: unknown) => {
    // בלי DATABASE_URL בהודעה: רק הסוג וההודעה של השגיאה, בלי מחרוזת החיבור
    const message = error instanceof Error ? error.message : String(error);
    console.error(`intake-triage-backtest failed: ${message.replace(/postgres(?:ql)?:\/\/\S+/gi, "<db>")}`);
    process.exit(1);
  });
}
