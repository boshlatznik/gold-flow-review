// מפרט 03b: כל מקום שיוצר עבודת הדפסה שאפשר לקחת (הוספה לתור, חזרה לתור) חייב להעלות את מונה העבודה (notePrintWork), אחרת סוכן שענה "אין עבודה"
// מהזיכרון לא ימצא אותה. הבדיקה בודקת קבצים, כמו check-auth-invariant: מי שמוסיף כתיבה חדשה בלי הדגל נכשל כאן.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

test("every file that adds a print job or returns one to the queue raises the work counter", () => {
  const writers = sources("src").filter((f) => !f.endsWith("print-wake.server.ts") && /insert\s+into\s+print_jobs|update\s+print_jobs\s+set\s+status\s*=\s*'queued'|set\s+status\s*=\s*'queued'/i.test(readFileSync(f, "utf8")));
  assert.ok(writers.length >= 4, `found ${writers.length} files that write print_jobs: ${writers.join(", ")}`);
  for (const f of writers) assert.match(readFileSync(f, "utf8"), /notePrintWork\(/, `${f} writes a claimable print job but never calls notePrintWork`);
});

test("every file that opens a print window for the agents (wake_until) says so to the memory flag", () => {
  const wakers = sources("src").filter((f) => /wake_until\s*=\s*now\(\)/i.test(readFileSync(f, "utf8")));
  assert.ok(wakers.length >= 2, wakers.join(", "));
  for (const f of wakers) assert.match(readFileSync(f, "utf8"), /noteAwake\(/, `${f} sets wake_until but never calls noteAwake`);
});

test("agent changes that must clear the memory do: revoke, backup, partner connection removal", () => {
  assert.match(readFileSync("src/lib/mes/print-agent.ts", "utf8"), /forgetAgent\(id\)/);
  assert.match(readFileSync("src/lib/mes/print-agent.ts", "utf8"), /forgetAgent\(data\.id\)/);
  assert.match(readFileSync("src/lib/mes/api/partner-printers.ts", "utf8"), /forgetAgent\(agentId\)/);
});

// P0 22.11: TanStack Start fails the whole production build when a .server module is imported at the top of a file the browser bundle reaches
// (printer-api.ts, print-agent.ts and api/partner-printers.ts hold server functions the screens import). Only .server.ts files may import it statically.
test("print-wake.server is imported statically only by .server.ts files; everything else imports it inside the handler", () => {
  const offenders = sources("src").filter(
    (f) => !f.endsWith(".server.ts") && !f.endsWith("print-wake.server.ts") && /^import [^\n]*print-wake\.server/m.test(readFileSync(f, "utf8")),
  );
  assert.deepEqual(offenders, [], `top-level import of print-wake.server breaks \`npm run build\`: ${offenders.join(", ")}`);
});
