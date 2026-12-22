/**
 * DISPATCH-V2 (CTO 2.12): תחנה של משימה בלבד בטלפון של הנהג — הכפתור הראשי פותח את דף התחנה (בוצע / לא בוצע), לא "חתימה" (שענה "אין לתחנה תעודה לחתימה").
 * הדף הוא JavaScript רגיל בלי מסגרת בדיקה: נטענת הפונקציה עצמה ונבדקת, והחיווט של הכפתור נבדק במקור.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const html = readFileSync("public/driver-app/home.html", "utf8");

test("a stop with tasks and no notes is task-only; a note stop or a supplier stop is not", () => {
  const src = /function taskOnlyStop\(x\) \{[^\n]*\}/.exec(html)?.[0];
  assert.ok(src, "taskOnlyStop exists in the driver app");
  const taskOnlyStop = new Function(`${src}; return taskOnlyStop;`)() as (x: object) => boolean;
  assert.equal(taskOnlyStop({ tasks: [{ id: "t" }] }), true);
  assert.equal(taskOnlyStop({ tasks: [{ id: "t" }], docs: [] }), true);
  assert.equal(taskOnlyStop({ tasks: [{ id: "t" }], docs: [{ no: "1" }] }), false, "a note to sign: the signing button stays");
  assert.equal(taskOnlyStop({ tasks: [{ id: "t" }], ext: { pallets: 1 } }), false, "a supplier stop keeps its own button");
  assert.equal(taskOnlyStop({ docs: [{ no: "1" }] }), false);
  assert.equal(taskOnlyStop({}), false);
});

test("the next-stop sheet: a task-only stop's main button opens the stop; a note stop still signs", () => {
  assert.match(html, /taskOnlyStop\(x\) \? '<button class="btn gold" type="button" onclick="openStop\(' \+ nextIndex/);
  assert.match(html, /onclick="signStop\(' \+ nextIndex \+ '\)">' \+ ICON\.pen \+ "הגעתי, לחתימה/);
});
