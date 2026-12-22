// משתמש, 19.10.2026: "משום מה כל אחד יכול לפתוח מפעל. תחסום אפשרות זו — רק אני יכול לפתוח".
// כל חשבון חדש (גם כניסה עם Google) קיבל מפעל משלו כבעלים. עכשיו: מפעל חדש רק כשאין עדיין אף מפעל, או בהגדרה מפורשת.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };

test("a new account cannot open a plant once there is one; the owner and existing members are not affected", async () => {
  const owner = `ps-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "תם", `${owner}@t.test`]);
  asUser(owner);
  const first = (await api.bootstrap({ plantName: "אות הזהב" })) as R<{ plantId: string }>;
  assert.equal(first.ok, true, "with signup open (tests) a plant opens");
  const saved = process.env.PLANT_SIGNUP;
  delete process.env.PLANT_SIGNUP;
  try {
    const stranger = `ps-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [stranger, "זר", `${stranger}@gmail.com`]);
    asUser(stranger);
    const refused = (await api.bootstrap({ plantName: "מפעל של מישהו" })) as R<unknown>;
    assert.equal(refused.ok, false);
    assert.match((refused as { error: string }).error, /אין לחשבון הזה גישה למפעל/);
    const plants = (await raw(`select count(*)::int as n from members where user_id = $1`, [stranger])) as { n: number }[];
    assert.equal(plants[0]!.n, 0, "no plant, no membership");
    // הבעלים — נכנס כרגיל למפעל שלו
    asUser(owner);
    const again = (await api.bootstrap({ plantName: "" })) as R<{ plantId: string }>;
    assert.equal(again.ok, true);
    assert.equal((again as { data: { plantId: string } }).data.plantId, (first as { data: { plantId: string } }).data.plantId);
  } finally {
    process.env.PLANT_SIGNUP = saved;
  }
});
