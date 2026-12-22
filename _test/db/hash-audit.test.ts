// יומן שינויים בהגדרות הקליטה האוטומטית לחשבשבת (23.11: המצב עבר live → off → live ולא היה אפשר לדעת מי עשה).
// מצב, בדיקה לפני שליחה ומפתח חדש נרשמים ל־delivery_actions (before/after, בלי טבלה חדשה) באותה טרנזקציה; השורה האחרונה מוצגת על המסך.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { listDeliveryActions } from "@/lib/mes/delivery-actions.server";
import { getSql } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";
import { readFileSync } from "node:fs";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function owner(name: string) {
  const uid = `ha-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, name, `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל יומן" }));
  return { uid, plantId: p.plantId };
}
const rows = async (plantId: string) =>
  (await raw(`select actor_id, actor_name, action, input, before, after, at from delivery_actions where plant_id = $1 and action like 'hash.%' order by at, id`, [plantId])) as {
    actor_id: string; actor_name: string; action: string; input: { userAgent?: string }; before: { value: string }; after: { value: string }; at: string;
  }[];

test("every mode change, guard change and new key is logged with who, old → new and the browser; the token itself never is", async () => {
  const { uid, plantId } = await owner("הבעלים הבעלים");
  const { token } = must(await api.createHashToken());
  must(await api.setHashSyncMode({ mode: "live" }));
  must(await api.setHashSyncMode({ mode: "off" }));
  must(await api.setHashSyncMode({ mode: "live" }));
  must(await api.setHashGuardMode({ mode: "block" }));
  const log = await rows(plantId);
  assert.deepEqual(log.map((r) => r.action), ["hash.token", "hash.mode", "hash.mode", "hash.mode", "hash.guard"]);
  assert.deepEqual(log.slice(1, 4).map((r) => [r.before.value, r.after.value]), [["dry", "live"], ["live", "off"], ["off", "live"]]);
  assert.deepEqual([log[4]!.before.value, log[4]!.after.value], ["warn", "block"]);
  assert.ok(log.every((r) => r.actor_id === uid && r.actor_name.length > 0), "who: the user id and the display name");
  assert.ok(log.every((r) => "userAgent" in r.input), "the browser is part of every row (empty outside a real request)");
  assert.equal(JSON.stringify(log).includes(token), false, "the key's value is never written");
  assert.ok(log.every((r) => r.at), "when");
});

test("choosing the same mode again changes nothing and logs nothing; a change in another plant is not mixed in", async () => {
  const a = await owner("בעלים א");
  must(await api.createHashToken());
  must(await api.setHashSyncMode({ mode: "live" }));
  const before = (await rows(a.plantId)).length;
  must(await api.setHashSyncMode({ mode: "live" }));
  must(await api.setHashGuardMode({ mode: "warn" }));
  assert.equal((await rows(a.plantId)).length, before, "no change, no row");
  const b = await owner("בעלים ב");
  assert.equal((await rows(b.plantId)).length, 0);
});

test("the status carries the last change (who, when, what); the screen shows it under the mode dropdown, through t()", async () => {
  const { plantId } = await owner("דנה בעלים");
  assert.equal(must(await api.hashSyncStatus()).lastChange, null, "before any key: nothing changed yet");
  must(await api.createHashToken());
  must(await api.setHashSyncMode({ mode: "live" }));
  const last = must(await api.hashSyncStatus()).lastChange!;
  assert.equal(last.action, "hash.mode");
  assert.equal(last.by.length > 0, true);
  assert.match(last.at, /^\d{2}:\d{2}$/, "today: the hour only");
  assert.deepEqual([last.from, last.to], ["dry", "live"]);
  // an older change shows its date too
  await raw(`update delivery_actions set at = now() - interval '3 days' where plant_id = $1`, [plantId]);
  assert.match(must(await api.hashSyncStatus()).lastChange!.at, /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
  const panel = readFileSync("src/components/hash-export-panel.tsx", "utf8");
  assert.match(panel, /t\("hash\.lastChange", \{ name: status\.lastChange\.by, time: status\.lastChange\.at \}\)/);
  assert.match(readFileSync("src/lib/i18n/he.ts", "utf8"), /"hash\.lastChange": "שונה לאחרונה ע״י \{name\} ב־\{time\}"/);
});

test("the deliveries action log (dispatch screen) does not fill up with plant-wide Hashavshevet settings", async () => {
  const { plantId } = await owner("רות בעלים");
  must(await api.createHashToken());
  must(await api.setHashSyncMode({ mode: "live" }));
  assert.equal((await rows(plantId)).length >= 2, true);
  const sql = await getSql();
  assert.deepEqual(await listDeliveryActions(sql, plantId, israelYmd(), "all", false), []);
});

test("the logistics changes feed (screen and bot) shows no hash.* event after a mode change", async () => {
  const { plantId } = await owner("חנה בעלים");
  must(await api.createHashToken());
  must(await api.setHashSyncMode({ mode: "live" }));
  must(await api.setHashGuardMode({ mode: "block" }));
  assert.equal((await rows(plantId)).length >= 3, true, "the rows exist");
  const feed = must(await api.deliveriesChangesView({ day: israelYmd() } as never));
  assert.equal(feed.events.some((e) => /hash\./.test(e.detail) || e.type === "user.action"), false, "no hash.* event, and nothing from a plant-wide setting reaches the feed");
});

test("a stale cards-phase state (#119) is cleared by a mode change and a new key: switching back to live is not read as a stuck cards import", async () => {
  const { plantId } = await owner("אבי בעלים");
  must(await api.createHashToken());
  must(await api.setHashSyncMode({ mode: "live" }));
  const old = JSON.stringify({ cardsPhase: { at: Date.now() - 3600_000, raisedAt: Date.now() - 3600_000 } });
  await raw(`update hash_sync set last_report = $2 where plant_id = $1`, [plantId, old]);
  must(await api.setHashSyncMode({ mode: "off" }));
  const kept = JSON.parse(((await raw(`select last_report from hash_sync where plant_id = $1`, [plantId])) as { last_report: string }[])[0]!.last_report) as Record<string, unknown>;
  assert.equal("cardsPhase" in kept, false);
  await raw(`update hash_sync set last_report = $2 where plant_id = $1`, [plantId, old]);
  must(await api.createHashToken());
  assert.equal("cardsPhase" in (JSON.parse(((await raw(`select last_report from hash_sync where plant_id = $1`, [plantId])) as { last_report: string }[])[0]!.last_report) as Record<string, unknown>), false);
});
