// the owner 2.12.2026: "הבוט צריך לענות בוואטסאפ כשהיה עדכון". A late meal added or cancelled by a manager queues exactly one short Hebrew message
// to the meals group (meal_auto_settings.team_chat) through the notify queue; never to the restaurant; nothing when the notify module / switch is off
// or no group is set. Fake names and group ids; nothing is really sent.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as meals from "@/modules/meals/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

process.env.NOTIFY_WA_ENABLED = "true";
const DAY = "2026-11-25";
const GROUP = "120363000000000001@g.us";
const RESTAURANT = "120363000000000002@g.us";

async function plant(name: string, o: { notify?: boolean; switchOn?: boolean; team?: string } = {}) {
  const uid = `mlg-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  const plantId = p.plantId as string;
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'meals', true) on conflict do nothing`, [plantId]);
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'notify', $2) on conflict (plant_id, module_id) do update set enabled = excluded.enabled`, [plantId, o.notify !== false]);
  await raw(`insert into notify_settings (plant_id, enabled, dry_run) values ($1, $2, false) on conflict (plant_id) do update set enabled = excluded.enabled`, [plantId, o.switchOn !== false]);
  await raw(`insert into meal_auto_settings (plant_id, enabled, dry_run, restaurant_chat, team_chat) values ($1, false, true, $2, $3)`, [plantId, RESTAURANT, o.team ?? GROUP]);
  for (const [i, n] of ["עובד א", "עובד ב"].entries())
    await raw(`insert into meal_orders (plant_id, user_id, day, user_name, items) values ($1, $2, $3, $4, '[]'::jsonb)`, [plantId, `on-${i}-${crypto.randomUUID().slice(0, 6)}`, DAY, n]);
  return { owner: uid, plantId };
}
const jobs = (plantId: string) => raw(`select chat, body, kind, idem, dry_run from meal_wa_jobs where plant_id = $1 order by created_at`, [plantId]) as Promise<{ chat: string; body: string; kind: string; idem: string; dry_run: boolean }[]>;
const other = async (plantId: string) => ({
  print: ((await raw(`select count(*)::int as n from print_jobs where plant_id = $1`, [plantId]))[0] as { n: number }).n,
  fax: ((await raw(`select count(*)::int as n from meal_fax_log where plant_id = $1`, [plantId]))[0] as { n: number }).n,
});

test("a late add queues one group message with the day's total, a cancel queues one, the restaurant gets nothing", async () => {
  const p = await plant("מפעל קבוצה א");
  const before = await other(p.plantId);
  asUser(p.owner);
  let v = must(await meals.addLateMeal({ day: DAY, userId: "", name: "אורח בדוי", note: "" }));
  assert.equal(v.group, "queued");
  let j = await jobs(p.plantId);
  assert.equal(j.length, 1);
  assert.equal(j[0]!.kind, "send_text");
  assert.equal(j[0]!.chat, GROUP);
  assert.notEqual(j[0]!.chat, RESTAURANT);
  assert.ok(j[0]!.idem.startsWith("ntf:"), "gated by the notify module in the relay");
  assert.match(j[0]!.body, /עודכן: נוספה ארוחה ל־אורח בדוי/);
  assert.match(j[0]!.body, /סה״כ ליום: 3$/);
  v = must(await meals.addLateMeal({ day: DAY, userId: "", name: "אורחת בדויה", note: "" }));
  j = await jobs(p.plantId);
  assert.equal(j.length, 2);
  assert.match(j[1]!.body, /סה״כ ליום: 4$/);
  const id = v.lines.find((l) => l.name === "אורחת בדויה")!.id;
  v = must(await meals.undoLateMeal(id));
  assert.equal(v.group, "queued");
  j = await jobs(p.plantId);
  assert.equal(j.length, 3, "one message per cancel");
  assert.match(j[2]!.body, /בוטלה ארוחה ל־אורחת בדויה/);
  assert.match(j[2]!.body, /סה״כ: 3$/);
  assert.ok(j.every((x) => x.chat === GROUP));
  assert.deepEqual(await other(p.plantId), before, "no PDF, fax or print to the restaurant");
  // a plain load never queues
  assert.equal(must(await meals.mealsLate(DAY)).group, undefined);
  assert.equal((await jobs(p.plantId)).length, 3);
});

test("no group set: the update is saved, nothing is queued, the screen is told 'no target'", async () => {
  const p = await plant("מפעל קבוצה ב", { team: "" });
  asUser(p.owner);
  const v = must(await meals.addLateMeal({ day: DAY, userId: "", name: "אורח בדוי", note: "" }));
  assert.equal(v.group, "no-target");
  assert.equal(v.lines.length, 1, "the meal itself is saved");
  assert.equal((await jobs(p.plantId)).length, 0);
});

test("notify module off, or the plant's WhatsApp switch off: nothing queued, the update still saved", async () => {
  const a = await plant("מפעל קבוצה ג", { notify: false });
  asUser(a.owner);
  assert.equal(must(await meals.addLateMeal({ day: DAY, userId: "", name: "אורח בדוי", note: "" })).group, "off");
  assert.equal((await jobs(a.plantId)).length, 0);
  const b = await plant("מפעל קבוצה ד", { switchOn: false });
  asUser(b.owner);
  const v = must(await meals.addLateMeal({ day: DAY, userId: "", name: "אורח בדוי", note: "" }));
  assert.equal(v.group, "off");
  assert.equal(v.lines.length, 1);
  assert.equal((await jobs(b.plantId)).length, 0);
  must(await meals.undoLateMeal(v.lines[0]!.id));
  assert.equal((await jobs(b.plantId)).length, 0);
});
