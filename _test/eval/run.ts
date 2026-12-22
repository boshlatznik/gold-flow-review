/**
 * npm run eval:intake -- [--dir <תיקיית המיילים>] [--manifest <קובץ>] [--ai on|off] [--out <קובץ JSON>] [--only id,id]
 *                        [--min-class 0.95] [--min-fields 0.9] [--max-missing 0] [--verbose]
 *
 * --dir         תיקיית המיילים הפרטית. ברירת המחדל: משתנה הסביבה INTAKE_EVAL_DIR. בלי שניהם — הדוגמאות הבדויות (synthetic).
 * --manifest    הרשימה. ברירת המחדל: manifest.json בתיקיית המיילים, אחרת _test/eval/manifest.seed.json.
 * --ai on       שואל את המודל שמוגדר בסביבה (עולה כסף). צריך KEEP_XAI=1 ומפתח בסביבה; המפתח לא מודפס. ברירת המחדל: off.
 * --min-*       ספים: מתחת להם ההרצה נגמרת בקוד יציאה 1 (שער לפני מיזוג).
 * פלט: טבלה למסך, והתוצאה המלאה ב־JSON (ברירת המחדל: _test/.out/intake-eval.json, לא נשמר בגיט).
 */
import fs from "node:fs";
import path from "node:path";
import { assertPrivateDir, belowThresholds, loadManifest, renderTable } from "./lib.ts";
import { evaluate } from "./evaluate.ts";

const ROOT = process.cwd();
const SYNTHETIC = path.join(ROOT, "_test/eval/synthetic");

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);
const numArg = (name: string) => {
  const v = arg(name);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`--${name}: not a number`);
  return n;
};

async function main(): Promise<number> {
  const dir = path.resolve(arg("dir") ?? process.env.INTAKE_EVAL_DIR ?? SYNTHETIC);
  if (!fs.existsSync(dir)) throw new Error(`תיקיית המיילים לא נמצאה: ${dir}`);
  assertPrivateDir(dir, ROOT, [SYNTHETIC]);
  const own = path.join(dir, "manifest.json");
  const manifestFile = path.resolve(arg("manifest") ?? (fs.existsSync(own) ? own : path.join(ROOT, "_test/eval/manifest.seed.json")));
  const manifest = loadManifest(manifestFile);
  const ai = arg("ai") === "on";
  if (ai && !process.env.XAI_API_KEY && !process.env.AI_GATEWAY_API_KEY) {
    throw new Error("--ai on: אין מפתח AI בסביבה. מריצים עם KEEP_XAI=1 והמפתח במשתנה הסביבה (לא בפקודה ולא בקובץ בגיט)");
  }
  const only = arg("only")?.split(",").map((s) => s.trim()).filter(Boolean);
  console.log(`manifest: ${path.relative(ROOT, manifestFile) || manifestFile} · mails: ${dir === SYNTHETIC ? "synthetic examples (committed)" : "private directory"} · AI ${ai ? "on" : "off"}`);
  const { summary, results } = await evaluate(manifest, {
    dir,
    ai,
    only,
    onCase: flag("verbose") ? (r) => console.log(`  ${r.gotClass === r.expectedClass ? "ok " : "BAD"} ${r.id}: ${r.gotClass || (r.needsAi ? "(needs AI)" : "(none)")}${r.error ? ` — ${r.error.slice(0, 120)}` : ""}`) : undefined,
  });
  console.log("");
  console.log(renderTable(summary, ai ? "on" : "off"));
  const out = path.resolve(arg("out") ?? path.join(ROOT, "_test/.out/intake-eval.json"));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  // בלי תוכן המיילים: רק מזהים, סוגים, שדות שנקראו ומספרים
  fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), ai, manifest: path.basename(manifestFile), summary, results }, null, 2));
  console.log(`\nJSON: ${out}`);
  const fail = belowThresholds(summary, { minClass: numArg("min-class"), minFields: numArg("min-fields"), maxMissing: numArg("max-missing") });
  if (fail.length) {
    console.error(`\nBELOW THRESHOLD:\n  ${fail.join("\n  ")}`);
    return 1;
  }
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  });
