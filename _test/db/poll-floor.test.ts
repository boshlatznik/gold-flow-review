// מפרט 06 (Neon egress): שום מסך לא שואל את השרת יותר מפעם ב־30 שניות, וכל מי שמרענן עושה את זה דרך startPolling (רק כשהמסך מוצג).
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { LIVE_POLL_MS, MIN_POLL_MS, startPolling } from "@/lib/poll";

test("startPolling never polls faster than 30 s, whatever the caller asked for, and still loads at once and only while visible", () => {
  const seen: number[] = [];
  const doc = { visibilityState: "visible", addEventListener: () => undefined, removeEventListener: () => undefined } as unknown as Document;
  const timers = { setInterval: (_: () => void, ms: number) => (seen.push(ms), 1), clearInterval: () => undefined };
  let loads = 0;
  startPolling(() => loads++, 8000, doc, timers)();
  startPolling(() => loads++, 45_000, doc, timers)();
  assert.deepEqual(seen, [MIN_POLL_MS, 45_000], "8 s becomes 30 s; 45 s stays");
  assert.equal(loads, 2, "each loaded immediately");
  assert.ok(LIVE_POLL_MS >= 30_000);
});

/** כל setInterval ב־src שקורא לשרת עם פחות מ־30 שניות הוא באג — מותר רק מה שלא נוגע בשרת (שעון, בדיקת גרסה כל 10 דקות) */
test("no raw setInterval under 30 s calls a server function in a screen (clocks and local timers excepted)", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? walk(p) : /\.(tsx?|ts)$/.test(f) ? [p] : [];
    });
  const offenders: string[] = [];
  for (const file of [...walk("src/components"), ...walk("src/routes"), ...walk("src/modules")]) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/(?:window\.)?setInterval\(([\s\S]{0,400}?)\},\s*([0-9_]+)\)/g)) {
      const ms = Number(m[2]!.replace(/_/g, ""));
      if (ms >= 30_000) continue;
      if (/\bsetNow\b|Date\.now\(\)\)|setTick|performance\.now/.test(m[1]!) && !/await |\.then\(|void load|void reload/.test(m[1]!)) continue;
      offenders.push(`${file}: ${ms} ms`);
    }
  }
  assert.deepEqual(offenders, []);
});

/** a screen that refreshes from the server goes through startPolling, whatever its interval: a raw setInterval keeps asking from a
 * background tab or a desktop left open all night (code review 13.12: the dispatch board, the owner and dispatcher phone homes, the
 * warehouse phone) */
test("no screen reloads from the server with a raw setInterval: startPolling (visible tabs only) does it", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? walk(p) : /\.(tsx?|ts)$/.test(f) ? [p] : [];
    });
  const offenders: string[] = [];
  for (const file of [...walk("src/components"), ...walk("src/routes"), ...walk("src/modules")]) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/setInterval\(\(\) => (?:void )?(?:load|reload|refresh)[A-Za-z]*\(/g)) offenders.push(`${file}: ${m[0]}`);
  }
  assert.deepEqual(offenders, []);
});
