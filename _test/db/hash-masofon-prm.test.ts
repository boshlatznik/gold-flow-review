// Masofon2 קוראת את IMOVEIN.PRM מתיקיית הממשקים של חשבשבת (H:\rep = \\main_server\hash\rep), לא מהנתיב שבקובץ ההפעלה (25.11, 26/P00005):
// ביומן goldflow.bat.err.DMY-24.11.26.HMS-22.24.20.LOG מטבע המסמך נקרא "1$" — עמודות 472–475, כמו ב־H:\rep\imovein.prm מ־1.11 (854, תעודה מקומית),
// בעוד שה־PRM של הקובץ שלנו (1011) שם אותו ב־473–476. תעודה מקומית עוברת רק כי המבנה שלה זהה במקרה. הסוכן כותב לכן את ה־PRM של כל קליטה אמיתית גם שם
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildHashMove } from "../../src/lib/mes/hashavshevet.ts";

const script = readFileSync("public/hashavshevet/hash-sync.ps1", "utf8").replace(/\r\n/g, "\n");
const body = (name: string) => {
  const at = script.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} exists`);
  return script.slice(at, script.indexOf("\n}\n", at));
};

test("agent: the import's IMOVEIN.PRM is also written to Hashavshevet's interfaces folder (C:\\hash\\rep), live imports only, old file kept once", () => {
  assert.match(script, /\[string\]\$MasofonPrmDir = "C:\\hash\\rep"/);
  const mirror = body("Mirror-Prm");
  // only IMOVEIN (the cards are a separate decision), only the live import folder (not dry), one backup, never a delete
  assert.match(mirror, /\$name -notmatch '\^IMOVEIN\\\.'/);
  assert.match(mirror, /GetFullPath\(\$dir\)[^\n]*-ne[^\n]*GetFullPath\(\$ImportDir\)/);
  assert.match(mirror, /before-goldflow/);
  assert.match(mirror, /\[System\.IO\.File\]::Copy\(\$target, \$backup, \$false\)/);
  assert.doesNotMatch(mirror, /Remove-Item|Move-Item|Copy-Item/);
  assert.match(mirror, /catch \{ Log /, "a failure here is logged, the run goes on");
  // every place that writes a PRM next to the data mirrors it: Put-File and the notes' Put
  assert.match(body("Put-File"), /Mirror-Prm \$dir \$name \$prm/);
  const put = script.slice(script.indexOf("  function Put([string]$name"), script.indexOf("\n  }\n", script.indexOf("  function Put([string]$name")));
  assert.match(put, /Mirror-Prm \$dir \$name \$prm/);
  // the data is written before the PRM in both, so the PRM is in place before Masofon2 runs
  assert.ok(body("Put-File").indexOf("WriteAllBytes") < body("Put-File").indexOf("Mirror-Prm"));
});

// #208 הוסיף את Mirror-Prm בלי להעלות את הגרסה: השרת דיווח 2026.11.25.2 גם לפני וגם אחרי, ומהאתר אי אפשר היה לראות אם הסקריפט החדש רץ.
// run.ps1 מוריד את הסקריפט מהאתר לפני כל ריצה, אז המספר הוא הדרך היחידה לדעת (the owner 25.11: "מאשר להעלות את גרסת הסוכן")
test("agent: the script that mirrors the PRM says so in its version — later than 2026.11.25.2, the version from before Mirror-Prm", () => {
  assert.match(script, /function Mirror-Prm\(/);
  const version = /^\$AgentVersion = "(\d{4})\.(\d{2})\.(\d{2})\.(\d+)"/m.exec(script)!.slice(1).map(Number);
  const before = [2026, 11, 25, 2];
  const at = version.findIndex((n, i) => n !== before[i]);
  assert.ok(at >= 0 && version[at]! > before[at]!, `agent ${version.join(".")} is later than 2026.11.25.2`);
});

test("why: an export record read with the old local PRM gives exactly the logged value (1$, 24.11 22:24:20); with its own PRM, the currency", () => {
  const line = { customerKey: "12009", docNo: 26100005, customerName: "CUSTR", address: "", city: "", orderRef: 154333, date: "2026-11-24", details: "", itemCode: "254994-524464", qty: 60000, price: 0.15, itemName: "label", altKey: "", phone: "", customerOrder: "0154333", lineNo: 1, email: "", contact: "", jobNo: "193001", foreign: true, currency: "USD", rate: 3.7 };
  const local = buildHashMove([{ ...line, foreign: false, currency: "ILS" }], "2026-11-24");
  const exp = buildHashMove([line], "2026-11-24");
  const at = (prm: string, row: number) => prm.split("\r\n")[row - 1]!.trim().split(/\s+/).map(Number) as [number, number];
  const record = exp.doc.split("\r\n")[0]!;
  const [lf, lt] = at(local.prm, 20);
  const [ef, et] = at(exp.prm, 20);
  assert.deepEqual([lf, lt], [472, 475], "the old H:\\rep\\imovein.prm (854) has the currency at 472-475");
  assert.deepEqual([ef, et], [473, 476], "the export file's own PRM: one later, document type 135 is 3 wide");
  assert.equal(record.slice(lf - 1, lt).trim(), "1$", "what Masofon2 logged on 24.11 22:24:20 (and 1ש\"ח on 25.11 17:37, when the file was in shekels)");
  assert.equal(record.slice(ef - 1, et).trim(), "$");
});
