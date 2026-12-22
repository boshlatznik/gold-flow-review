// קבוצת המשלוחים לבוט הלוגיסטיקה (הבעלים 15.12.2026: "האם יש אפשרות שתעביר הודעות מקבוצת המשלוחים לבוט המשלוחים לביצוע הסידור",
// ובכרטיס "כן, קריאה + תשובה בקבוצה"). הוכחות: הבעלים בוחר קבוצה (מזהה לא תקין נדחה); הטיק שם קריאה של הקבוצה רק בשעות הקבוצה,
// רק כשיש מפתח לבוט, לא יותר מפעם ב־4 דקות; ה־worker מקבל אותה גם כשמודול הארוחות כבוי; ההודעות מגיעות לבוט ב־GET group עם סמן,
// ולא נוגעות בלוגיקת הארוחות; כתיבה בקבוצה רק עם הרשאת הבעלים, בשעות הקבוצה ועד 12 בשעה, והבוט רואה אם יצאה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleLogisticsBot } from "@/lib/mes/logistics-bot.server";
import { handleMealsRelay } from "@/modules/meals/server/relay.server";
import { queueGroupReads, requestGroupList } from "@/lib/mes/dispatch-group.server";
import { checkGroupSend, groupChatOf, groupReadTime, GROUP_SENDS_PER_HOUR, GROUPS_CHAT } from "@/lib/mes/rules/dispatch-group";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const TOKEN = "d".repeat(40);
process.env.MEALS_WA_RELAY_TOKEN = TOKEN;
const GROUP = "120363900000000001@g.us";
/** Israel = UTC+2 in December. 14.12.2026 is a Monday */
const at = (hm: string, day = "2026-12-14") => new Date(`${day}T${hm}:00+02:00`);

/** the bot's own clock (group-send checks the hours with new Date()): pinned to Monday 14.12.2026 10:00 Israel, running on */
{
  const RealDate = Date;
  const offset = at("10:00").getTime() - RealDate.now();
  class PinnedDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...(args as [number]));
    }
    static override now() {
      return RealDate.now() + offset;
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
}

async function plant() {
  const uid = `dg-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@x.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל קבוצה" }));
  await raw(`update meal_wa_jobs set status = 'done' where status in ('pending', 'taken')`);
  return { uid, plantId: p.plantId as string };
}

const bot = async (key: string, action: string, query = "", body?: object) => {
  const res = await handleLogisticsBot(
    new Request(`http://x/api/bot/${action}${query ? `?${query}` : ""}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }),
    action,
  );
  return { status: res.status, body: (await res.json()) as any };
};
const relay = async (action: string, now: Date, body?: unknown, caps = "") => {
  const res = await handleMealsRelay(
    new Request(`http://x/api/meals-relay/${action}${action === "jobs" ? `?max=10&worker=bot-box&wa=connected${caps ? `&caps=${caps}` : ""}` : ""}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    action,
    now,
  );
  return { status: res.status, body: (await res.json()) as any };
};

test("rules: a group id is digits@g.us; group hours are Sun–Thu 06–21 and Fri 06–14, never Saturday; a post needs text, hours and room in the hour", () => {
  assert.equal(groupChatOf(" 120363900000000001@g.us "), "120363900000000001@g.us");
  assert.equal(groupChatOf("972580000001-1500000001@g.us"), "972580000001-1500000001@g.us");
  assert.equal(groupChatOf(""), "");
  assert.equal(groupChatOf("https://chat.whatsapp.com/AbCdEf"), null);
  assert.equal(groupChatOf("972580000001@c.us"), null, "a person's chat is not a group");
  assert.equal(groupReadTime(at("05:59")), false);
  assert.equal(groupReadTime(at("06:00")), true);
  assert.equal(groupReadTime(at("20:59")), true);
  assert.equal(groupReadTime(at("21:00")), false);
  assert.equal(groupReadTime(at("13:59", "2026-12-18")), true, "Friday morning");
  assert.equal(groupReadTime(at("14:00", "2026-12-18")), false, "Friday afternoon");
  assert.equal(groupReadTime(at("10:00", "2026-12-19")), false, "Saturday");
  assert.deepEqual(checkGroupSend("  מחר יוצאים ב־6:30  ", 0, at("10:00")), { ok: true, text: "מחר יוצאים ב־6:30" });
  assert.equal(checkGroupSend("", 0, at("10:00")).ok, false);
  assert.equal(checkGroupSend("x".repeat(2001), 0, at("10:00")).ok, false);
  assert.equal(checkGroupSend("שלום", 0, at("22:00")).ok, false);
  assert.equal(checkGroupSend("שלום", GROUP_SENDS_PER_HOUR, at("10:00")).ok, false);
});

test("the group's messages reach the bot: the owner picks the group, the tick reads it in group hours, the worker takes it without the meals module, the bot reads with a cursor", async () => {
  const { plantId } = await plant();
  const sql = await getSql();
  // a link or a person's chat is refused with what to do; no key yet = nothing is read
  const bad = await api.setLogisticsBotGroup({ chat: "https://chat.whatsapp.com/AbCdEf" } as never);
  assert.equal(bad.ok, false);
  assert.match((bad as { error: string }).error, /@g\.us/);
  must(await api.setLogisticsBotGroup({ chat: GROUP } as never));
  assert.equal(await queueGroupReads(sql, at("10:00")), 0, "no bot key: the group is not read");
  const { key } = must(await api.createLogisticsBotKey());
  const view = must(await api.logisticsBotView());
  assert.equal(view.groupChat, GROUP, "the group stays when the key is made after it");
  assert.equal(view.groupReadAt, "");

  // only in group hours, once per 4 minutes, never two waiting
  assert.equal(await queueGroupReads(sql, at("22:00")), 0);
  assert.equal(await queueGroupReads(sql, at("10:00")), 1);
  assert.equal(await queueGroupReads(sql, at("10:02")), 0, "4 minutes between reads");
  assert.equal(await queueGroupReads(sql, at("10:05")), 0, "the first read still waits: no second one");

  // the meals module is off in this plant: the read still goes to the worker
  const jobs = await relay("jobs", at("10:05"));
  assert.equal(jobs.status, 200);
  const read = jobs.body.jobs.find((j: any) => j.chat === GROUP);
  assert.ok(read, "the group read is handed to the worker");
  assert.equal(read.kind, "read");
  const res = await relay("result", at("10:05"), {
    id: read.id,
    ok: true,
    messages: [
      { id: "m1", fromMe: false, sender: "972501111111", senderName: "עובד", kind: "text", body: "מחר יוצא לקוח יא ואלבר, 12 משטחים", at: at("09:58").toISOString() },
      { id: "m2", fromMe: false, sender: "972502222222", senderName: "מוטי", kind: "image", body: "", at: at("09:59").toISOString() },
      { id: "m3", fromMe: false, sender: "972501111111", senderName: "עובד", kind: "text", body: "שלח שוב", at: at("10:00").toISOString() },
    ],
  });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.wantMedia, [], "no image upload for the group");
  const handled = (await raw(`select distinct handled from meal_wa_messages where plant_id = $1 and chat = $2`, [plantId, GROUP])) as { handled: string }[];
  assert.deepEqual(handled.map((h) => h.handled), ["dispatch"], "the lunch automation never acts on the group's messages");

  const first = await bot(key, "group");
  assert.equal(first.status, 200);
  assert.equal(first.body.configured, true);
  assert.deepEqual(first.body.messages.map((m: any) => m.id), ["m1", "m2", "m3"]);
  assert.equal(first.body.messages[0].senderName, "עובד");
  assert.equal(first.body.messages[0].text, "מחר יוצא לקוח יא ואלבר, 12 משטחים");
  const again = await bot(key, "group", `since=${encodeURIComponent(first.body.next)}`);
  assert.deepEqual(again.body.messages, [], "the cursor moves on: nothing twice");
  assert.ok(must(await api.logisticsBotView()).groupReadAt, "the card shows when the group was last read");

  // stopping: no more reads, the bot is told no group is set
  must(await api.setLogisticsBotGroup({ chat: "" } as never));
  assert.equal(await queueGroupReads(sql, at("10:30")), 0);
  assert.equal((await bot(key, "group")).body.configured, false);
});

test("the bot posts in the group only with the owner's permission, in group hours and up to 12 an hour; it sees whether the post went out", async () => {
  await plant();
  const { key } = must(await api.createLogisticsBotKey());
  const noGroup = await bot(key, "group-send", "", { text: "שלום" });
  assert.equal(noGroup.status, 403, "no permission yet");
  must(await api.setLogisticsBotGroup({ chat: GROUP } as never));
  assert.equal((await bot(key, "group-send", "", { text: "שלום" })).status, 403);
  const scopes = must(await api.setLogisticsBotGroupSend({ on: true } as never));
  assert.ok(scopes.includes("group:send"));
  assert.ok((await bot(key, "whoami")).body.scopes.includes("group:send"));

  const sent = await bot(key, "group-send", "", { text: "הסידור למחר: משאית 1 יוצאת 06:30, לקוח יא ואז אלבר. עובד, לאשר באתר" });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.status, "waiting");
  const job = (await raw(`select kind, chat, body, dry_run, idem from meal_wa_jobs where id = $1`, [sent.body.id]))[0] as any;
  assert.equal(job.kind, "send_text");
  assert.equal(job.chat, GROUP);
  assert.equal(job.dry_run, false, "a real post: the owner said yes on 15.12");
  assert.match(job.idem, /^dlv:send:/);

  // the worker sends it and reports back; the bot sees "sent"
  const jobs = await relay("jobs", new Date());
  const handed = jobs.body.jobs.find((j: any) => j.id === sent.body.id);
  assert.ok(handed, "the post is handed to the worker");
  assert.equal(handed.dryRun, false);
  await relay("result", new Date(), { id: sent.body.id, ok: true, waMessageId: "wa-1" });
  const feed = await bot(key, "group");
  assert.equal(feed.body.sends[0].id, sent.body.id);
  assert.equal(feed.body.sends[0].status, "sent");

  assert.equal((await bot(key, "group-send", "", { text: "" })).status, 400);
  for (let i = 1; i < 12; i++) assert.equal((await bot(key, "group-send", "", { text: `תזכורת ${i}` })).status, 200);
  const over = await bot(key, "group-send", "", { text: "עוד אחת" });
  assert.equal(over.status, 400);
  assert.match(over.body.error, /12 group messages an hour/);

  // the owner takes it back
  must(await api.setLogisticsBotGroupSend({ on: false } as never));
  assert.equal((await bot(key, "group-send", "", { text: "שלום" })).status, 403);
});

test("the group picker (the owner 15.12, server 0.25.0): the site asks the server for its groups, only a server that can answer gets the ask, the list shows on the card and picking saves the group", async () => {
  const { plantId } = await plant();
  const sql = await getSql();
  must(await api.createLogisticsBotKey());
  const first = must(await api.refreshLogisticsBotGroups());
  assert.equal(first.queued, true);
  assert.equal(must(await api.refreshLogisticsBotGroups()).queued, false, "one ask waiting at most");
  assert.equal(must(await api.logisticsBotView()).groupList.waiting, true);

  // host 1.2.3 / wa.py (no caps=groups) never gets it; GOLD FLOW Server 0.25.0 (caps=groups) does
  const old = await relay("jobs", new Date());
  assert.ok(!old.body.jobs.some((j: any) => j.chat === GROUPS_CHAT), "an old worker never gets the groups ask");
  const now = await relay("jobs", new Date(), undefined, "groups");
  const ask = now.body.jobs.find((j: any) => j.chat === GROUPS_CHAT);
  assert.ok(ask, "the server that can list groups gets the ask");
  assert.equal(ask.kind, "read");
  const res = await relay("result", new Date(), {
    id: ask.id,
    ok: true,
    messages: [
      { id: GROUP, kind: "text", body: "משלוחים אות הזהב", at: new Date().toISOString() },
      { id: "972580000001-1500000001@g.us", kind: "text", body: "אות הזהב צוות", at: new Date().toISOString() },
      { id: "972501111111@s.whatsapp.net", kind: "text", body: "not a group" },
    ],
  });
  assert.deepEqual(res.body.wantMedia, []);
  const view = must(await api.logisticsBotView());
  assert.equal(view.groupList.waiting, false);
  assert.deepEqual(
    view.groupList.groups.map((g) => g.name),
    ["אות הזהב צוות", "משלוחים אות הזהב"],
    "groups only, by name",
  );
  assert.ok(view.groupList.listedAt);
  // the list is not a chat: nothing in it is handled by the lunch automation, and the group reads skip it
  const handled = (await raw(`select distinct handled from meal_wa_messages where plant_id = $1 and chat = $2`, [plantId, GROUPS_CHAT])) as { handled: string }[];
  assert.deepEqual(handled.map((h) => h.handled), ["dispatch"]);
  await queueGroupReads(sql, at("10:00"));
  const reads = (await raw(`select count(*)::int as n from meal_wa_jobs where plant_id = $1 and kind = 'read' and chat <> $2`, [plantId, GROUPS_CHAT]))[0] as { n: number };
  assert.equal(reads.n, 0, "no group picked yet: nothing is read in this plant");
  // picking from the list = saving that id
  must(await api.setLogisticsBotGroup({ chat: view.groupList.groups.find((g) => g.name === "משלוחים אות הזהב")!.id } as never));
  assert.equal(must(await api.logisticsBotView()).groupChat, GROUP);
  // a second answer replaces the list
  assert.equal(must(await api.refreshLogisticsBotGroups()).queued, true);
  const again = (await relay("jobs", new Date(), undefined, "groups")).body.jobs.find((j: any) => j.chat === GROUPS_CHAT);
  await relay("result", new Date(), { id: again.id, ok: true, messages: [{ id: GROUP, body: "משלוחים" }] });
  assert.deepEqual(must(await api.logisticsBotView()).groupList.groups, [{ id: GROUP, name: "משלוחים" }]);
});

test("the group picker: no server answers in 3 minutes (WhatsApp down or older than 0.25.0) = the card says so, and a new ask can go", async () => {
  await plant();
  const sql = await getSql();
  must(await api.createLogisticsBotKey());
  const plantId = ((await raw(`select plant_id from logistics_bot order by key_at desc limit 1`))[0] as any).plant_id as string;
  assert.equal(await requestGroupList(sql, plantId, new Date(Date.now() - 4 * 60_000)), true);
  const view = must(await api.logisticsBotView());
  assert.equal(view.groupList.waiting, false);
  assert.equal(view.groupList.failed, "no answer");
  assert.equal(must(await api.refreshLogisticsBotGroups()).queued, true, "the late ask is dropped and a new one goes");
});
