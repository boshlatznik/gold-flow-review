// כפתור החזרה בהדר: onBack מנצח; backTo — יעד קבוע; בלי backTo — צעד אחורה עם רשת ביטחון (לא זז / מסך כניסה → ברירת מחדל).
import assert from "node:assert/strict";
import { test } from "node:test";
import { backPlan, backWithFallback, resolvePath, showsBack } from "@/lib/nav/back";

test("back plan (without a screen you came from): onBack wins; a fixed backTo beats history (also when history exists); history only without backTo; shown only with backTo or onBack", () => {
  const onBack = () => {};
  assert.equal(backPlan({ onBack, backTo: "/release", canGoBack: true }), "custom");
  assert.equal(backPlan({ backTo: "/release", canGoBack: true }), "target", "deterministic even with history");
  assert.equal(backPlan({ backTo: "/release", canGoBack: false }), "target", "after refresh / direct entry");
  assert.equal(backPlan({ canGoBack: true }), "history");
  assert.equal(backPlan({ canGoBack: false }), "none");
  assert.equal(showsBack({ backTo: "/floor" }), true);
  assert.equal(showsBack({ onBack }), true);
  assert.equal(showsBack({}), false, "home: the logo, not a back button");
  assert.equal(resolvePath("/queue/$centerId", { centerId: "die" }), "/queue/die");
});

/** היסטוריה מזויפת: back() זז לכתובת הקודמת (או נשאר במקום כשאין) */
function fakeHistory(entries: string[]) {
  let at = entries.length - 1;
  let timer: (() => void) | null = null;
  let fellBack = 0;
  const run = () => {
    backWithFallback({
      back: () => {
        if (at > 0) at -= 1;
      },
      href: () => `http://x${entries[at]}`,
      path: () => entries[at]!,
      fallback: () => {
        fellBack += 1;
      },
      schedule: (fn) => {
        timer = fn;
      },
    });
    timer?.();
  };
  return { run, where: () => entries[at], fell: () => fellBack };
}

test("history back with a safety net: moved to an app screen — stays; did not move — fallback; landed on the login screen — fallback", () => {
  const moved = fakeHistory(["/lookup", "/station/1"]);
  moved.run();
  assert.equal(moved.where(), "/lookup");
  assert.equal(moved.fell(), 0);
  const stuck = fakeHistory(["/station/1"]);
  stuck.run();
  assert.equal(stuck.fell(), 1, "the URL did not change");
  const login = fakeHistory(["/login", "/floor"]);
  login.run();
  assert.equal(login.fell(), 1, "never left on the login screen");
});
