// בדיקה לא שואלת את רשם החברות האמיתי (data.gov.il): בלי זה intake/observability הייתה ירוקה בלי רשת ואדומה ב־CI, שם הרשם ענה בשם האמיתי של הח.פ.
import assert from "node:assert/strict";
import { test } from "node:test";

test("a DB test never reaches the real company registry: data.gov.il answers 'no records' here, network or not", async () => {
  const res = await fetch("https://data.gov.il/api/3/action/datastore_search?resource_id=x&q=519000129");
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { success: true, result: { records: [] } });
});
