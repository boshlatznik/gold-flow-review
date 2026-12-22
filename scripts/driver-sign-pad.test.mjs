// משטח החתימה של אפליקציית הנהג (public/driver-app/sign-pad.js) הוא אותו משטח כמו באתר (components/sign-pad.tsx): אותם מספרים בדיוק
// כמו ב־src/lib/mes/rules/sign-pad.ts — 75% מהגובה, מינימום דיו, שוליים, וגודל התמונה שנשמרת. ודף הנהג משתמש בו, עם נפילה למסך של האפליקציה.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const js = readFileSync("public/driver-app/sign-pad.js", "utf8");
const ts = readFileSync("src/lib/mes/rules/sign-pad.ts", "utf8");
const home = readFileSync("public/driver-app/home.html", "utf8");

test("the driver pad uses the same numbers as the site's pad", () => {
  for (const name of ["MIN_POINTS", "MIN_INK_W", "MIN_INK_H", "MARGIN", "MAX_OUT_W", "MAX_OUT_H", "PAD_VH", "PAD_MIN"]) {
    const inTs = ts.match(new RegExp(`export const ${name} = (\\d+);`))?.[1];
    const inJs = js.match(new RegExp(`\\b${name} = (\\d+)[,;]`))?.[1];
    assert.ok(inTs, `${name} in rules/sign-pad.ts`);
    assert.equal(inJs, inTs, `${name}: driver pad ${inJs}, site ${inTs}`);
  }
  assert.equal(ts.match(/export const PAD_VH = (\d+);/)?.[1], "75", "3/4 of the screen (the owner 2.12)");
});

test("the driver page signs with the shared pad only behind the new-app switch, through the server's sign action, and otherwise the app's own screen", () => {
  // CTO 2.12: the driver app stays as today until the plant's new_app switch is on (plan.newApp)
  assert.doesNotMatch(home, /<script src="sign-pad\.js"><\/script>/, "the pad is not loaded with the page");
  assert.match(home, /function webSign\(x, codes\) \{\n  if \(!\(plan && plan\.newApp\)\) \{ D\.sign\(JSON\.stringify\(codes\)\); return; \}/, "switch off: the app's own screen, as today");
  assert.match(home, /s\.src = "sign-pad\.js"/, "switch on: the pad is loaded then");
  assert.match(home, /api\("sign", body\)/, "the same /api/driver/sign as the app");
  assert.match(home, /queries: codes/, "several notes, one signature");
  assert.match(home, /if \(ok\) openPad\(x, codes\); else D\.sign\(JSON\.stringify\(codes\)\)/, "the pad did not load: the app's screen");
  assert.match(home, /r\.status === 0\) \{[^}]*D\.sign\(JSON\.stringify\(codes\)\)/, "no reception: the app's screen, which keeps it until there is");
});

test("the pad files parse", () => {
  new Function(js);
  for (const m of home.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(m[1]);
});

// הבעלים 16.12 (נהג בלקוח ח, M00480/26): "אישור" היה מתחת לתחתית המסך, החתימה צוירה ולא נשלחה. הכול במסך אחד, בלי גלילה,
// ואחרי האישור ישר לתחנה הבאה.
test("the pad fits one screen: the pad shrinks, the name and the buttons never leave the screen", () => {
  assert.match(js, /overflow:hidden;direction:rtl;font-family:inherit;display:flex;flex-direction:column/, "one screen, no scrolling");
  assert.doesNotMatch(js, /box0\.style\.height = /, "the pad is not a fixed 75% that pushes the buttons down");
  assert.match(js, /position:relative;width:100%;flex:1 1 0/, "the pad takes what is left");
  assert.match(js, /box0\.style\.maxHeight = padHeight\(vh\)/, "at most 3/4, like the site");
  for (const v of ["label", "row"]) assert.match(js, new RegExp(`var ${v} = el\\("[a-z]+", "flex:none;`), `${v} keeps its size`);
});

test("after a good signature the stop page closes and the next stop shows", () => {
  const pad = home.slice(home.indexOf("function openPad("), home.indexOf("function scanNote("));
  assert.match(pad, /toast\(failed\.length[^\n]*\n[^\n]*\n\s*stopSigned\(x\);/, "signed: the stop closes");
  assert.match(pad, /failed\.every\(function \(f\) \{ return f\.reason === "already"; \}\)\) \{[^}]*stopSigned\(x\)/, "already signed (an earlier signature went through): move on too");
  const fn = home.slice(home.indexOf("function stopSigned("), home.indexOf("function scanNote("));
  assert.match(fn, /x\.done = true;/);
  assert.match(fn, /\$\("stopPage"\)\.classList\.remove\("open"\);/);
  assert.match(fn, /render\(\)/);
  assert.doesNotMatch(fn, /lastPlanText = ""/, "the old plan in the phone must not be read again over the signed stop");
});
