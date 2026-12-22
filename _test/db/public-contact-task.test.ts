// טופס יצירת הקשר של האתר הציבורי: פנייה תקינה נכנסת כמשימה לבעלים של מפעל הבית (לא מייל), honeypot ושדה לא תקין לא יוצרים כלום.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleContactRequest } from "@/lib/mes/mail/contact-form.server";

const post = (body: unknown) =>
  new Request("https://gold-flow.test/api/public/contact", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const VALID = { name: "דנה לוי", company: "מפעל קרטון לדוגמה", phone: "050-1234567", email: "dana@example.test", message: "נשמח לשמוע על חבילה למפעל שלנו", consent: true, website: "", lang: "he" };

/** מפעל הבית = הראשון שאינו מפעל ניסיון (כמו createContactTask). בבסיס הבדיקה אין מפעל: פותחים אחד כמו בשאר הבדיקות */
async function homePlant(): Promise<string> {
  if (!(await raw(`select 1 from plants p where not exists (select 1 from trial_plants t where t.plant_id = p.id) limit 1`)).length) {
    const uid = `site-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
    asUser(uid);
    const r = await api.bootstrap({ plantName: "מפעל הבית לבדיקה" });
    if (!r.ok) throw new Error(`bootstrap: ${r.error}`);
  }
  const rows = (await raw(`select p.id from plants p where not exists (select 1 from trial_plants t where t.plant_id = p.id) order by p.created_at, p.id limit 1`)) as { id: string }[];
  if (!rows[0]) throw new Error("no home plant in the test database");
  return rows[0].id;
}

async function siteTasks(plantId: string): Promise<{ title: string; description: string; assignee_role: string; created_by: string; status: string }[]> {
  return (await raw(`select title, description, assignee_role, created_by, status from tasks where plant_id = $1 and created_by = 'site' order by created_at`, [plantId])) as never;
}

test("a valid contact message becomes one open task for the owner of the home plant (no mail)", async () => {
  const plant = await homePlant();
  assert.equal((await siteTasks(plant)).length, 0, "nothing from the site yet");
  const res = await handleContactRequest(post(VALID));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  const tasks = await siteTasks(plant);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0]!.assignee_role, "owner", "the platform owner sees it in the tasks screen");
  assert.equal(tasks[0]!.status, "todo");
  assert.equal(tasks[0]!.created_by, "site");
  assert.match(tasks[0]!.title, /פנייה מהאתר: דנה לוי · מפעל קרטון לדוגמה/);
  assert.match(tasks[0]!.description, /נשמח לשמוע על חבילה למפעל שלנו/);
  assert.match(tasks[0]!.description, /dana@example\.test/);
});

test("honeypot and an invalid address create nothing", async () => {
  const plant = await homePlant();
  const before = (await siteTasks(plant)).length;
  const bot = await handleContactRequest(post({ ...VALID, website: "http://spam.test" }));
  assert.equal(bot.status, 200, "a bot gets the same answer as a person");
  const bad = await handleContactRequest(post({ ...VALID, email: "not-an-email" }));
  assert.equal(bad.status, 400);
  assert.equal((await siteTasks(plant)).length, before);
});
