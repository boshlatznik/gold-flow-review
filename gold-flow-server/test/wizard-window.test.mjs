// The first-run window on GOLD SERVER, 13.12.2026 (the owner): "בחרתי עברית ומיד התוכנה נסגרה", and a page that scrolled sideways because one
// checkbox line ran past the window ("החץ לא מקצועי לצדדים"). A shown modal window can't change RightToLeftLayout (WinForms recreates
// its handle and that ends ShowDialog), so a language that turns the direction reopens the wizard; long checkbox and radio lines wrap.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const code = (f) => readFileSync(join(root, "host", "src", f), "utf8").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
const wizard = code("Ui/SetupWizard.cs");
const program = code("Program.cs");

test("choosing a language never rebuilds or re-mirrors the shown window inside the radio's own click", () => {
  const page = wizard.slice(wizard.indexOf("void LanguagePage"), wizard.indexOf("void PairPage"));
  assert.doesNotMatch(page.slice(0, page.indexOf("void Pick")), /Show\(0\)/, "the radio handlers only call Pick");
  const pick = page.slice(page.indexOf("void Pick"));
  assert.match(pick, /BeginInvoke\(/);
  assert.match(pick, /ReopenIn = lang;\s*DialogResult = DialogResult\.Retry;\s*Close\(\);/);
});

test("Program reopens the wizard in the picked language, a bounded number of times", () => {
  const wiz = program.slice(program.indexOf("static bool Wizard("), program.indexOf("static void Utf8Console"));
  assert.match(wiz, /for \(var i = 0; i < 3; i\+\+\)/);
  assert.match(wiz, /r != DialogResult\.Retry \|\| w\.ReopenIn == null\) return r == DialogResult\.OK;/);
  assert.match(wiz, /lang = w\.ReopenIn;/);
});

test("every page's long checkbox or radio line wraps at the line width instead of scrolling sideways", () => {
  assert.match(wizard, /public const int LineWidth = 680;/);
  assert.match(wizard, /MaximumSize = new Size\(LineWidth, 0\)/, "paragraphs use the same width");
  const show = wizard.slice(wizard.indexOf("void Show(int p)"), wizard.indexOf("static Label Para"));
  assert.match(show, /Wrap\(flow\);\s*\}\s*$/);
  const wrap = wizard.slice(wizard.indexOf("public static void Wrap"));
  assert.match(wrap, /TextFormatFlags\.WordBreak/);
  assert.match(wrap, /c\.AutoSize = false;/);
});

test("the status window shows the release the service runs, not only the installed host's version (the owner 13.12: 0.17.0 ran, it said 0.13.0)", () => {
  const status = code("Ui/StatusWindow.cs");
  const refresh = status.slice(status.indexOf("void Refresh2()"), status.indexOf("public static string RunningRelease"));
  assert.ok(refresh.indexOf('StatusPipe.Query(o.PipeName, "state"') < refresh.indexOf('"status.versionHost"'), "asks the service first");
  assert.match(refresh, /T\.S\("status\.versionHost", running, HostRuntime\.Version\)/);
  const re = /(?:^|;)release=(\d+\.\d+\.\d+)(?:\/|;|$)/;
  assert.ok(status.includes(String.raw`@"(?:^|;)release=(\d+\.\d+\.\d+)(?:/|;|$)"`), "the same pattern as here");
  assert.equal("print=running;red=0;release=0.17.0/good;diskLow=0".match(re)?.[1], "0.17.0");
  assert.equal("red=0;release=0.13.0/".match(re)?.[1], "0.13.0");
  const strings = JSON.parse(readFileSync(join(root, "host", "src", "strings.json"), "utf8"));
  assert.match(strings["status.versionHost"].he, /\{0\}.*\{1\}/);
  assert.match(strings["status.versionHost"].en, /\{0\}.*\{1\}/);
});

test("the Hashavshevet page takes the local Administrator, which runs the Hashavshevet tasks (the owner 14.12, MAIN SERVER: '.\\Administrator' was refused)", () => {
  const src = readFileSync(join(root, "host/src/Erp/ErpSetup.cs"), "utf8");
  const builtIn = src.match(/static readonly string\[\] BuiltIn = \{([^}]*)\}/)?.[1] ?? "";
  assert.ok(builtIn.includes('"system"') && builtIn.includes('"local service"'), "Windows' service accounts stay refused");
  assert.doesNotMatch(builtIn, /"administrator"/);
});

test("on a connected computer, 'שינוי תפקידים' opens at the roles page in the saved language (GOLD SERVER 14.12: page 0 + code box read as a new install)", () => {
  const ctor = wizard.slice(wizard.indexOf("public SetupWizard(HostOptions o, string lang)"), wizard.indexOf("void Show(int p)"));
  assert.match(ctor, /Show\(pair != null && pair\.Kept \? 2 : 0\);/);
  assert.ok(ctor.indexOf("var saved = SetupRun.Saved(o);") < ctor.indexOf("T.Lang ="), "the saved setup is read before the language is set");
  assert.match(ctor, /T\.NormalizeLang\(saved != null \? Json\.Str\(saved, "lang"\) : null\)/);
  const pairPage = wizard.slice(wizard.indexOf("void PairPage"), wizard.indexOf("static string PairName"));
  assert.match(pairPage, /pair\.Kept \? "wiz\.pair\.keptTitle" : "wiz\.pair\.title"/);
  const strings = JSON.parse(readFileSync(join(root, "host", "src", "strings.json"), "utf8"));
  assert.ok(strings["wiz.pair.keptTitle"]?.he && strings["wiz.pair.keptTitle"]?.en);
});
