// the owner 13.12.2026: "למה צריך להכניס בנפרד את המספר בבוט הארוחות - תייצר מקום אוניברסלי ... עם מספר חירום - זה יתפקד לכל המודולים להתראות".
// One emergency WhatsApp per plant (ניהול → פרטי המפעל, plant_profile.recipients.alerts_whatsapp, no migration): typed as a phone in any
// common form, saved as 9725XXXXXXXX, a wrong number refused; the meals alerts read it first, before their own owner chat.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { alertMobile, cleanAlertPhones } from "@/lib/mes/rules/plant-profile";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
process.env.MEALS_AUTOMATION_ENABLED = "true";
process.env.MEALS_AUTOMATION_DRY_RUN = "false";

async function plant(name: string) {
  const uid = `ew-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@x.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name } as never));
  return { uid, plantId: p.plantId as string };
}

test("the number: any common form of an Israeli mobile, nothing else", () => {
  for (const v of ["+972580000005", "+972 58-000-9000", "058-0000005", "00972580000005", "972580000005@c.us"]) assert.equal(alertMobile(v), "972580000005", v);
  for (const v of ["", "03-1234567", "+1 555 123 4567", "abc"]) assert.equal(alertMobile(v), null, v);
  assert.deepEqual(cleanAlertPhones("058-0000005, +972580000005; 050-1234567, 03-1234567"), { phones: ["972580000005", "972501234567"], bad: ["03-1234567"] });
});

test("one emergency WhatsApp for the plant: saved on the plant's identity screen, a wrong number refused, and the meals alert goes there first", async () => {
  const { plantId } = await plant("מפעל חירום");
  const view = must(await api.plantProfileGet());
  const bad = await api.plantProfileSave({ ...view.profile, recipients: { alerts_whatsapp: "03-1234567" } } as never);
  assert.equal(bad.ok, false, "a landline is refused, not silently dropped");
  const saved = must(await api.plantProfileSave({ ...view.profile, recipients: { alerts_whatsapp: "+972 58-000-9000" } } as never));
  assert.deepEqual(saved.profile.recipients.alerts_whatsapp, ["972580000005"]);

  const sql = await getSql();
  const { emergencyChats } = await import("@/lib/mes/emergency-contact.server");
  assert.deepEqual(await emergencyChats(sql, plantId), ["972580000005@c.us"]);

  // meals: the emergency number wins over the meals owner chat (before: only the owner chat, then the owner's member phone)
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'meals', true) on conflict do nothing`, [plantId]);
  await raw(`insert into meal_auto_settings (plant_id, enabled, dry_run, owner_chat, relay_seen_at) values ($1, true, false, 'old@c.us', now())`, [plantId]);
  const { alertTom, autoSettings, tomChat } = await import("@/modules/meals/server/automation.server");
  let s = await autoSettings(sql, plantId);
  assert.equal(await tomChat(sql, s), "972580000005@c.us");
  assert.equal(await alertTom(sql, s, "2026-12-13", "ew:1", "תקלה", new Date()), "whatsapp");
  const jobs = (await raw(`select chat from meal_wa_jobs where plant_id = $1 and idem = 'owner:ew:1:2026-12-13'`, [plantId])) as { chat: string }[];
  assert.deepEqual(jobs, [{ chat: "972580000005@c.us" }]);

  // no emergency number: a phone typed in the meals owner chat ("+972 50-…") is a chat too (before: sent to "+972 50-…", nowhere)
  must(await api.plantProfileSave({ ...saved.profile, recipients: {} } as never));
  await raw(`update meal_auto_settings set owner_chat = '+97250765432' || '1' where plant_id = $1`, [plantId]);
  s = await autoSettings(sql, plantId);
  assert.equal(await tomChat(sql, s), "972507654321@c.us");
});
