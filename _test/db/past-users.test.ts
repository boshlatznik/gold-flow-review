// משתמשי עבר: טבלה נעולה ואינפורמטיבית. עובד שמוסר נכנס אליה, והשם שלו נשאר בהיסטוריה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, "expected failure, got ok");
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

test("removing a worker: moved to the locked past-users table, name stays in history, sign-in blocked, username freed", async () => {
  const uid = `pu-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל עבר" }));
  const name = `pw${crypto.randomUUID().slice(0, 6)}`;
  must(await api.createOperator({ name: "יגאל", username: name, password: "12345678", role: "operator" }));
  const worker = must(await api.listPeople()).people.find((x) => x.displayName === "יגאל")!;

  // היסטוריה על שמו: פתח פקע ורשם תנועה
  const wo = (await raw(`select id from work_orders where plant_id = $1 and wo_no = '241101'`, [p.plantId]))[0] as any;
  await raw(`update work_orders set created_by = $1 where id = $2`, [worker.userId, wo.id]);
  await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ($1, $2, $3, 'legacy', 'קידום', $4, '{}')`, [crypto.randomUUID(), p.plantId, wo.id, worker.userId]);

  fails(await api.removeMember({ userId: uid }), /את עצמך/);
  must(await api.removeMember({ userId: worker.userId }));

  // יצא מהעובדים, נכנס למשתמשי עבר
  assert.ok(!must(await api.listPeople()).people.some((x) => x.userId === worker.userId));
  const past = (await raw(`select display_name, username, source from past_users where user_id = $1`, [worker.userId]))[0] as any;
  assert.deepEqual(past, { display_name: "יגאל", username: name, source: "removed" });
  // השם נשאר בשאילתה
  const card = must(await api.getJobCard(wo.id));
  assert.equal(card.createdBy, "יגאל");
  assert.ok(card.movements.some((m) => m.kind === "legacy" && m.actor === "יגאל"));
  // הכניסה נחסמה
  assert.equal(((await raw(`select count(*)::int as n from "account" where "userId" = $1`, [worker.userId]))[0] as any).n, 0);
  // שם המשתמש התפנה לעובד חדש
  must(await api.createOperator({ name: "יגאל החדש", username: name, password: "12345678", role: "operator" }));

  // הטבלה נעולה: רק הוספה
  await assert.rejects(raw(`update past_users set display_name = 'x' where user_id = $1`, [worker.userId]), /locked/);
  await assert.rejects(raw(`delete from past_users where user_id = $1`, [worker.userId]), /locked/);

  // המנהל האחרון לא מוסר
  must(await api.createOperator({ name: "מנהל ב", email: `b-${name}@t.test`, password: "12345678", role: "manager", roles: ["owner"] }));
  const second = must(await api.listPeople()).people.find((x) => x.displayName === "מנהל ב")!;
  asUser(second.userId);
  must(await api.removeMember({ userId: uid }));
  fails(await api.removeMember({ userId: second.userId }), /את עצמך/);
});
