// כניסת עובד עם שם משתמש וסיסמה, בלי אימייל. מנהל ממשיך עם אימייל.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { isWorkerEmail, passwordProblem, usernameProblem, workerEmail } from "@/lib/mes/rules/worker-login";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, `expected failure, got ok`);
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

test("worker login address: fixed per username, case-insensitive, Hebrew allowed, never a real mailbox", () => {
  assert.equal(workerEmail("Matan"), "matan@workers.nativ.invalid");
  assert.equal(workerEmail("  MATAN "), workerEmail("matan"));
  const he = workerEmail("משה");
  assert.match(he, /^u-[0-9a-f]+@workers\.nativ\.invalid$/);
  assert.notEqual(workerEmail("u-d79e"), "u-d79e@workers.nativ.invalid", "a typed 'u-' name cannot collide with an encoded Hebrew one");
  assert.ok(isWorkerEmail(he));
  assert.ok(!isWorkerEmail("user87@example.com"));
  assert.equal(usernameProblem("matan"), "");
  assert.equal(usernameProblem("משה.כהן"), "");
  assert.match(usernameProblem("a"), /לפחות 2/);
  assert.match(usernameProblem("two words"), /בלי רווחים/);
  assert.match(usernameProblem("x".repeat(31)), /עד 30/);
});

test("a worker is created with a username and no email; a manager still needs an email", async () => {
  const uid = `wl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל כניסה" }));
  const name = `w${crypto.randomUUID().slice(0, 6)}`;

  must(await api.createOperator({ name: "עובד חדש", username: name.toUpperCase(), password: "12345678", role: "operator" }));
  const row = (await raw(`select m.username, u.email, m.role from members m join "user" u on u.id = m.user_id where m.plant_id = $1 and m.display_name = 'עובד חדש'`, [p.plantId]))[0] as any;
  assert.equal(row.username, name, "stored lower-case");
  assert.equal(row.email, workerEmail(name), "internal address, not a real email");
  assert.equal(row.role, "operator");
  const person = must(await api.listPeople()).people.find((x) => x.displayName === "עובד חדש")!;
  assert.equal(person.username, name);
  assert.equal(person.email, "", "the internal address is not shown as an email");

  // שם תפוס (גם באותיות אחרות), שם לא תקין, ועובד בלי שם משתמש ובלי אימייל
  fails(await api.createOperator({ name: "עוד", username: name, password: "12345678", role: "operator" }), /תפוס/);
  fails(await api.createOperator({ name: "עוד", username: "a b", password: "12345678", role: "operator" }), /בלי רווחים/);
  fails(await api.createOperator({ name: "עוד", password: "12345678", role: "operator" }), /שם משתמש/);
  // מנהל: רק אימייל
  fails(await api.createOperator({ name: "מנהל ב", username: "boss", password: "12345678", role: "manager" }), /אימייל/);
  fails(await api.createOperator({ name: "מנהל ב", password: "12345678", role: "manager" }), /אימייל/);
  must(await api.createOperator({ name: "מנהל ב", email: `boss-${name}@t.test`, password: "12345678", role: "manager", roles: ["owner"] }));
  // עובד עם אימייל, כמו קודם, ממשיך לעבוד
  must(await api.createOperator({ name: "עובד ותיק", email: `old-${name}@t.test`, password: "12345678", role: "operator" }));
  // עובד בלי אימייל הופך למנהל רק עם אימייל לכניסה (תקין ולא תפוס); התפקידים נקבעים באותו צעד, הסיסמה נשארת
  const hashBefore = ((await raw(`select password from account where "userId" = $1`, [person.userId]))[0] as any).password;
  fails(await api.setMemberRole({ userId: person.userId, role: "manager" }), /אימייל/);
  fails(await api.setMemberRole({ userId: person.userId, role: "manager", email: "not-an-email" }), /אימייל תקין/);
  fails(await api.setMemberRole({ userId: person.userId, role: "manager", email: `BOSS-${name}@t.test` }), /כבר רשום/);
  must(await api.setMemberRole({ userId: person.userId, role: "manager", email: ` Zoran-${name}@T.test `.trim(), roles: ["production", "print"] }));
  const after = (await raw(`select m.username, m.role, m.roles, u.email, a.password from members m join "user" u on u.id = m.user_id join account a on a."userId" = u.id where m.user_id = $1`, [person.userId]))[0] as any;
  assert.deepEqual([after.username, after.role, after.roles, after.email], [null, "manager", "print,production", `zoran-${name}@t.test`]);
  assert.equal(after.password, hashBefore, "same password, now with the email");
  const now = must(await api.listPeople()).people.find((x) => x.userId === person.userId)!;
  assert.deepEqual([now.role, now.email, now.username, now.roles], ["manager", `zoran-${name}@t.test`, "", ["print", "production"]]);
});

// משתמש, 31.10.2026: "תאפשר סיסמא פשוטה לעובד. אפשר 4 מספרים" — עובד: 4 תווים לפחות; מנהל נשאר 8
test("a worker may have a simple 4-digit password; a manager still needs 8", async () => {
  assert.equal(passwordProblem("1234", "operator"), "");
  assert.match(passwordProblem("123", "operator"), /לפחות 4/);
  assert.match(passwordProblem("1234", "manager"), /לפחות 8/);
  assert.equal(passwordProblem("12345678", "manager"), "");

  const uid = `wp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל סיסמה פשוטה" }));
  const name = `p${crypto.randomUUID().slice(0, 6)}`;
  must(await api.createOperator({ name: "עובד ארבע", username: name, password: "4821", role: "operator" }));
  fails(await api.createOperator({ name: "עובד שלוש", username: `${name}x`, password: "482", role: "operator" }), /לפחות 4/);
  fails(await api.createOperator({ name: "מנהל קצר", email: `short-${name}@t.test`, password: "4821", role: "manager", roles: ["owner"] }), /לפחות 8/);
  must(await api.createOperator({ name: "מנהל ארוך", email: `long-${name}@t.test`, password: "12345678", role: "manager", roles: ["owner"] }));

  const people = must(await api.listPeople()).people;
  const worker = people.find((x) => x.displayName === "עובד ארבע")!;
  const boss = people.find((x) => x.displayName === "מנהל ארוך")!;
  const { hashPassword } = await import("better-auth/crypto");
  const hashOf = async (id: string) => ((await raw(`select password from account where "userId" = $1`, [id]))[0] as any).password as string;
  assert.equal(await hashOf(worker.userId), await hashPassword("4821"), "the 4 digits are the worker's password");

  // החלפת סיסמה במסך העובדים: לעובד 4 ספרות, למנהל עדיין 8
  must(await api.resetPassword({ userId: worker.userId, password: "9090" }));
  assert.equal(await hashOf(worker.userId), await hashPassword("9090"));
  fails(await api.resetPassword({ userId: worker.userId, password: "909" }), /לפחות 4/);
  fails(await api.resetPassword({ userId: boss.userId, password: "9090" }), /לפחות 8/);
});
