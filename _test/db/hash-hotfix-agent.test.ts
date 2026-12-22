// הסוכן בשרת חשבשבת (public/hashavshevet/hash-sync.ps1), תיקון חירום 23.11 — בקומיט נפרד, ויוצא רק באישור מפורש של הבעלים: הוא מתעדכן מהאתר
// לפני כל ריצה. הצד של האתר (hash-hotfix.test.ts) עובד גם בלעדיו.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
// הכתיבה היחידה של הסוכן (כרטיסי פריט ב־dbo.Items, the owner 25.11) מסומנת בקובץ; הבדיקות כאן על כל השאר
import { withoutItemCards } from "./hash-agent-script.ts";

test("agent script (hash-sync.ps1, separate commit): still SELECT only; asks for the two-step run, reads the cards back before the note, sends the Masofon2 log with a failure, and checks for an existing document with Status<>0", () => {
  const script = withoutItemCards(readFileSync("public/hashavshevet/hash-sync.ps1", "utf8").replace(/\r\n/g, "\n"));
  assert.match(script, /cardsFirst = \$true/);
  assert.match(script, /\[string\]\$files\.phase -eq "cards"/);
  assert.match(script, /function Get-Have/);
  assert.match(script, /function Invoke-Import/);
  // the cards are read back from Items (SELECT) after the import ran and before the note is asked for again
  const loop = script.slice(script.indexOf('while ([string]$files.phase -eq "cards"'));
  assert.ok(loop.indexOf("$got = Get-Have $codes") > loop.indexOf("$run = Invoke-Import $phase $dir"));
  assert.ok(loop.indexOf("$files = Ask-Files") > loop.indexOf("$got = Get-Have $codes"));
  assert.match(script, /errLog = \$errLog/);
  // the existing-document check: by number in every account, issued, delivery-note types (CTO 24.11; until then AccountKey = @key was part of it)
  assert.match(script, /where s\.DocNumber = @doc and isnull\(s\.Status, 1\) <> 0 and s\.DocumentID in \(4, 10, 119, 135\)/);
  assert.doesNotMatch(script, /\b(insert|update|delete)\s+(into\s+)?dbo\./i, "nothing is written to Hashavshevet's SQL");
  assert.ok(!/^\s*\$files\.phase/m.test(script));
  // "no notes" is decided only after the card / customer phases ended: it can't swallow them
  assert.ok(script.indexOf("if (-not @($files.notes).Count) {") > script.indexOf('while ([string]$files.phase -eq "cards"'));
});
