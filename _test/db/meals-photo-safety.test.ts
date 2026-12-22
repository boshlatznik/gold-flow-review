// Incident 10.12.2026 (the owner: "אסור שדבר כזה יקרה"): the menu photo arrived, both readings returned null, and the only trace was one owner
// line — no menu, nothing in the team group, no retry, no reason anywhere. Here: a cut answer keeps its complete dishes, a realistic 30-line
// answer fits, a failed reading logs its reason, retries every 10 minutes, tells the owner AND the team group once, puts the photo itself in
// the team group 30 minutes before closing, and the health check mails MEALS_ALERT_EMAIL when a photo came and no menu followed in 15 minutes.
// Simulated clock, simulated worker, mail into a sink: nothing goes out for real.
import assert from "node:assert/strict";
import { test } from "node:test";
import jpeg from "jpeg-js";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { useBlobStore as setBlobStore, type BlobStore } from "@/lib/mes/files/blob.server";
import { PROMPT, READ_TOKENS, readingOf, useMealsVision as setVision } from "@/modules/meals/server/vision.server";
import { handleMealsRelay } from "@/modules/meals/server/relay.server";
import { tick } from "@/modules/meals/server/automation.server";
import { menuJsonOf, parseTranscription, texts } from "@/modules/meals/rules/automation";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const TOKEN = "p".repeat(40);
process.env.MEALS_AUTOMATION_ENABLED = "true";
process.env.MEALS_WA_RELAY_TOKEN = TOKEN;
// live mode: the menu reaches meal_menu_items (test mode keeps it on the automation row only)
process.env.MEALS_AUTOMATION_DRY_RUN = "false";
process.env.BLOB_STORE_ID = "test";
const objects = new Map<string, { bytes: Buffer; contentType: string }>();
const store: BlobStore = { put: async (p, b, t) => (objects.set(p, { bytes: b, contentType: t }), p), get: async (p) => objects.get(p) ?? null, remove: async (p) => void objects.delete(p) };
setBlobStore(store);
type Mail = { to: string[]; subject: string; text: string };
const sink: Mail[] = [];
(globalThis as { __nativMailSink__?: unknown[] }).__nativMailSink__ = sink;

const RESTAURANT = "120363900000000002@g.us";
const TEAM = "972580000001-1500000001@g.us";
/** 26.11.2026 (Thursday), Israel = UTC+2 */
const at = (hm: string, day = "2026-11-26") => new Date(`${day}T${hm}:00+02:00`);
const whiteJpeg = (w = 200, h = 150) => Buffer.from(jpeg.encode({ width: w, height: h, data: Buffer.alloc(w * h * 4, 255) }, 90).data);

// today's photo (10.12.2026), as the CTO read it; two lines were crossed out on the page
const MAINS = ["עוף בגריל", "עוף קבב", "פרגיות", "חזה עוף", "שניצל", "קבב", "מוקפץ צ'ילי מתוק", "מוקפץ אסייתי", "טורטיה עוף", "טורטיה בקר", "מפרום", "כבד בצל", "כרוב ממולא ופלפל ממולא", "סלמון", "מושט מרוקאי"];
const SIDES = ["אורז לבן", "קוסקוס", "מרק לקוסקוס", "פירה", "תפוח אדמה בתנור", "פסטה", "נודלס", "אורז מג'דרה", "חציל מטוגן", "פתיתים"];
const line = (he: string, i: number, x = 0.52) => ({ he, written: he, box: { x, y: Math.round((0.08 + i * 0.054) * 1000) / 1000, w: 0.4, h: 0.045 } });
/** the compact answer the new prompt asks for, written the way a model writes it */
const answer10_12 = () =>
  JSON.stringify({ categories: [{ key: "mains", items: MAINS.map((d, i) => line(d, i)) }, { key: "sides", items: SIDES.map((d, i) => line(d, i, 0.05)) }], unclear: [] });

async function plant(name: string) {
  const uid = `ps-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'meals', true) on conflict do nothing`, [p.plantId]);
  await raw(`insert into meal_settings (plant_id, cutoff_minute) values ($1, 660) on conflict (plant_id) do update set cutoff_minute = 660`, [p.plantId]);
  const { sealSecret } = await import("@/lib/mes/mail/secret.server");
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values ($1, $2, 'gmail', 'office@gold.test', 'connected', 'gmail', $3)`, [`gmail-${p.plantId}`, p.plantId, sealSecret("abcdabcdabcdabcd")]);
  await raw(`update meal_auto_settings set enabled = false`);
  await raw(`update meal_wa_jobs set status = 'done' where status in ('pending', 'taken')`);
  await raw(`insert into meal_auto_settings (plant_id, enabled, dry_run, owner_chat) values ($1, true, false, 'owner@c.us')`, [p.plantId]);
  return p.plantId as string;
}

const relay = async (action: string, now: Date, init: { method?: string; body?: unknown; bytes?: Buffer; query?: string } = {}) =>
  (await (
    await handleMealsRelay(
      new Request(`http://x/api/meals-relay/${action}${init.query ?? ""}`, {
        method: init.method ?? "GET",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": init.bytes ? "application/octet-stream" : "application/json" },
        body: init.bytes ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
      }),
      action,
      now,
    )
  ).json()) as any;

type Job = { kind: string; chat: string; body: string; file_kind: string; idem: string };
const jobs = async (plantId: string) => (await raw(`select kind, chat, body, file_kind, idem from meal_wa_jobs where plant_id = $1 order by created_at, idem`, [plantId])) as Job[];
const actions = async (plantId: string, like: string) => (await raw(`select action, detail from meal_auto_actions where plant_id = $1 and action like $2 order by at, action`, [plantId, like])) as { action: string; detail: string }[];
const menuItems = async (plantId: string) => ((await raw(`select name from meal_menu_items where plant_id = $1`, [plantId])) as { name: string }[]).map((r) => r.name);

/** the worker keeps reading (so the owner's WhatsApp counts as alive), and at 09:41 brings Doron's photo */
async function photoArrives(plantId: string, id: string) {
  await relay("jobs", at("09:28"));
  await tick(at("09:30"));
  const handed = (await relay("jobs", at("09:41"), { query: "?max=10" })).jobs as { id: string; kind: string; chat: string }[];
  const readRest = handed.find((j) => j.kind === "read" && j.chat === RESTAURANT)!;
  await relay("result", at("09:41"), { method: "POST", body: { id: readRest.id, ok: true, messages: [{ id, fromMe: false, sender: "972580000002", senderName: "דורון", kind: "image", at: at("09:40").toISOString() }] } });
  await relay("media", at("09:41"), { method: "POST", bytes: whiteJpeg(), query: `?job=${readRest.id}&msg=${id}` });
  void plantId;
}
const tickAt = async (hm: string) => {
  await relay("jobs", at(hm), { query: "?max=1" });
  await raw(`update meal_wa_jobs set status = 'done' where status in ('pending', 'taken')`);
  return (await tick(at(hm)))[0];
};

// ─────────────── the reading ───────────────

test("a cut answer (max_tokens reached mid-item) keeps every complete dish and says it was cut; before: null, no menu", () => {
  const full = answer10_12();
  const cut = full.slice(0, full.indexOf("מפרום") + 3); // inside the 11th main's "he"
  const j = menuJsonOf(cut);
  assert.equal(j.truncated, true);
  const read = readingOf({ text: cut, finish: "length" });
  assert.equal(read.truncated, true);
  assert.deepEqual(read.categories[0]!.items.map((i) => i.he), MAINS.slice(0, 10), "the 10 complete mains, nothing half");
  assert.ok(read.categories[0]!.items.every((i) => i.box && i.written), "every kept dish has its line");
  // a whole answer parses as is, and is not marked cut
  assert.equal(readingOf({ text: full, finish: "stop" }).truncated, undefined);
  // a code fence or a word around the JSON changes nothing
  assert.equal(readingOf({ text: "```json\n" + full + "\n```", finish: "stop" }).categories[1]!.items.length, SIDES.length);
  // cut before the first dish: a thrown reason (never null without a why)
  assert.throws(() => readingOf({ text: '{"categories":[{"key":"mains","items":[{"he":"עוף', finish: "length" }), /cut off before the first complete dish.*finish=length/);
  assert.throws(() => readingOf({ text: "I can't read this image", finish: "stop" }), /no JSON in the answer/);
});

test("a realistic 30-line answer (10.12's photo, 25 dishes + 5 unclear) fits the reading's output room with a wide margin", () => {
  const unclear = [0, 1, 2, 3, 4].map((i) => ({ category: "mains", before: MAINS[i]!, after: MAINS[i + 1]!, written: "מוקפץ אסי", box: { x: 0.5, y: 0.1 + i * 0.05, w: 0.4, h: 0.045 } }));
  const text = JSON.stringify({ ...JSON.parse(answer10_12()), unclear });
  // a token is at least one character in every tokenizer used here; Hebrew runs ~2 characters a token
  assert.ok(text.length < READ_TOKENS / 2, `${text.length} characters for 30 lines vs ${READ_TOKENS} tokens`);
  const read = readingOf({ text, finish: "stop" });
  assert.equal(read.categories.reduce((n, c) => n + c.items.length, 0), 25);
  assert.equal(read.unclear.length, 5);
  // the old form (en + th + hi for every dish, pretty-printed) of the same page, against the old room of 4000 tokens
  const old = JSON.stringify(
    { categories: [{ key: "mains", items: MAINS.map((d, i) => ({ ...line(d, i), en: "Grilled chicken with onions", th: "ไก่ย่างกับหัวหอมทอด", hi: "प्याज़ के साथ ग्रिल्ड चिकन" })) }, { key: "sides", items: SIDES.map((d, i) => ({ ...line(d, i), en: "White rice", th: "ข้าวสวยหอมมะลิ", hi: "सफ़ेद चावल" })) }], unclear },
    null,
    2,
  );
  assert.ok(old.length > 2 * text.length, `the old form is ${old.length} characters`);
  // the prompt asks for the compact fields only, and a crossed-out line is not a dish
  assert.match(PROMPT, /crossed out/);
  assert.doesNotMatch(PROMPT, /"en"|Thai|Hindi/);
  assert.equal(parseTranscription(JSON.parse(text))!.categories[0]!.items[0]!.en, "", "no names yet: the Hebrew shows until the second call adds them");
});

// ─────────────── never silent ───────────────

test("a failed reading: the reason is logged and kept, the owner AND the team group hear once, it retries every 10 minutes, and the 3rd try's menu goes up", async () => {
  const plantId = await plant("מפעל תמונה");
  let calls = 0;
  setVision({
    transcribe: async () => {
      calls++;
      if (calls <= 4) throw new Error("שירות ה־AI החזיר 404: model_not_found (מודל spacexai/x)");
      return readingOf({ text: answer10_12(), finish: "stop" });
    },
    toHebrew: async () => "",
    translateDish: async () => ({}),
  });
  const errors: string[] = [];
  const err = console.error;
  console.error = (...a: unknown[]) => void errors.push(a.map(String).join(" "));
  try {
    await photoArrives(plantId, "photo-x");
    assert.equal(calls, 2, "two readings at once, as before");
    const fail1 = await actions(plantId, "photo-fail:%");
    assert.equal(fail1.length, 1);
    assert.equal(fail1[0]!.action, "photo-fail:1:photo-x");
    assert.match(fail1[0]!.detail, /404: model_not_found/, "the real reason is kept");
    assert.ok(errors.some((l) => /menu photo not read \(try 1\/4, 3 more\): .*404/.test(l)), errors.join("\n"));
    let all = await jobs(plantId);
    const owner = all.filter((j) => j.chat === "owner@c.us" && /תמונת התפריט/.test(j.body));
    assert.equal(owner.length, 1);
    assert.match(owner[0]!.body, /הסיבה: .*404/);
    assert.match(owner[0]!.body, /עוד 3 ניסיונות/);
    const wait = all.filter((j) => j.idem === "team_wait:2026-11-26");
    assert.equal(wait.length, 1);
    assert.equal(wait[0]!.chat, TEAM);
    assert.equal(wait[0]!.body, texts.teamMenuWait());

    assert.ok(!(await tickAt("09:45"))!.did.includes("photo_retry"), "not before 10 minutes");
    assert.ok((await tickAt("09:51"))!.did.includes("photo_retry"));
    assert.equal(calls, 4);
    assert.deepEqual((await actions(plantId, "photo-fail:%")).map((a) => a.action), ["photo-fail:1:photo-x", "photo-fail:2:photo-x"]);
    assert.ok((await tickAt("10:01"))!.did.includes("photo_retry"));
    assert.ok((await menuItems(plantId)).includes("שניצל"), "the 3rd try's menu is in");
    assert.equal(((await raw(`select menu_day::text as d from meal_settings where plant_id = $1`, [plantId]))[0] as { d: string }).d, "2026-11-26");
    all = await jobs(plantId);
    assert.equal(all.filter((j) => j.chat === "owner@c.us" && /לא הצלחתי לקרוא את תמונת התפריט/.test(j.body)).length, 1, "the owner heard once");
    assert.equal(all.filter((j) => j.idem === "team_wait:2026-11-26").length, 1, "the group heard once");
    assert.equal(all.filter((j) => j.idem === "team_open:2026-11-26").length, 1, "then the usual 'menu is up'");
    assert.ok(!(await tickAt("10:11"))!.did.includes("photo_retry"), "read: no more tries");
    assert.ok(!(await tickAt("10:31"))!.did.includes("photo_to_team"), "read: no photo to the team");
  } finally {
    console.error = err;
  }
});

test("never read: 4 tries, the health alert to the owner by WhatsApp after 15 minutes (once, no mail while the worker is up), the photo itself to the team group 30 minutes before closing, the owner alerted again", async () => {
  const plantId = await plant("מפעל בריאות");
  process.env.MEALS_ALERT_EMAIL = "ops@t.test";
  sink.length = 0;
  let calls = 0;
  setVision({
    transcribe: async () => {
      calls++;
      return null;
    },
    toHebrew: async () => "",
    translateDish: async () => ({}),
  });
  try {
    await photoArrives(plantId, "photo-h");
    // the owner 10.12: every failure to the owner by WhatsApp at once; mail only when the worker is down
    const health = async () => (await jobs(plantId)).filter((j) => j.chat === "owner@c.us" && /בדיקת הבריאות/.test(j.body));
    assert.ok(!(await tickAt("09:51"))!.did.includes("menu_health"), "11 minutes: not yet");
    const t56 = await tickAt("09:56");
    assert.ok(t56!.did.includes("menu_health"), JSON.stringify(t56));
    const h = await health();
    assert.equal(h.length, 1);
    assert.match(h[0]!.body, /09:40/);
    assert.match(h[0]!.body, /הסיבה האחרונה: תשובה לא מובנת/);
    assert.equal(sink.length, 0, "no mail while WhatsApp works");
    await tickAt("10:01");
    await tickAt("10:11");
    await tickAt("10:21");
    assert.equal(calls, 8, "4 tries of 2 readings each, no more");
    assert.deepEqual((await actions(plantId, "photo-fail:%")).map((a) => a.action), [1, 2, 3, 4].map((n) => `photo-fail:${n}:photo-h`));
    assert.equal((await health()).length, 1, "the health alert once a day");
    const t30 = await tickAt("10:30");
    assert.ok(t30!.did.includes("photo_to_team"), JSON.stringify(t30));
    await tickAt("10:35");
    const all = await jobs(plantId);
    const photo = all.filter((j) => j.idem === "team_photo:2026-11-26");
    assert.equal(photo.length, 1, "once");
    assert.equal(photo[0]!.chat, TEAM);
    assert.equal(photo[0]!.kind, "send_file");
    assert.equal(photo[0]!.file_kind, "image");
    assert.equal(photo[0]!.body, texts.teamOrderFromPhoto());
    assert.equal(all.filter((j) => j.chat === "owner@c.us" && /30 דקות לפני הסגירה/.test(j.body)).length, 1, "the owner again, once");
    assert.equal(sink.length, 0, "still no mail");
    assert.deepEqual(await menuItems(plantId), [], "nothing invented");
  } finally {
    delete process.env.MEALS_ALERT_EMAIL;
  }
});

test("a cut answer through the whole flow: the complete dishes go up, the owner is told the reading was cut", async () => {
  const plantId = await plant("מפעל חתוך");
  const full = answer10_12();
  setVision({ transcribe: async () => readingOf({ text: full.slice(0, full.indexOf('{"he":"קוסקוס"')), finish: "length" }), toHebrew: async () => "", translateDish: async () => ({}) });
  await photoArrives(plantId, "photo-c");
  const items = await menuItems(plantId);
  // "מושט מרוקאי" is a known spelling of "מוסר מרוקאי" in the handwriting index, so it goes up under that name
  for (const d of MAINS) assert.ok(items.includes(d === "מושט מרוקאי" ? "מוסר מרוקאי" : d), d);
  assert.ok(items.includes("אורז לבן"));
  assert.ok(!items.includes("קוסקוס"), "the cut dish is not invented");
  const all = await jobs(plantId);
  assert.equal(all.filter((j) => j.idem === "team_open:2026-11-26").length, 1);
  assert.equal(all.filter((j) => j.idem === "team_wait:2026-11-26").length, 0, "no 'checking' when the menu is up");
  assert.ok(all.some((j) => j.chat === "owner@c.us" && /נחתכה/.test(j.body)), "the owner is told");
});

// ─────────────── alertTom: every failure to the owner by WhatsApp (the owner 10.12.2026: "תמיד במצב חירום לשלוח דרך וואטסאפ כל תקלה") ───────────────

test("alertTom: WhatsApp to the owner chat at once, live even in test mode; no chat set = the owner's mobile from members; worker down = mail; once per key", async () => {
  const { alertTom, autoSettings, tomChat } = await import("@/modules/meals/server/automation.server");
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  const plantId = await plant("מפעל התראה");
  process.env.MEALS_AUTOMATION_DRY_RUN = "true";
  sink.length = 0;
  try {
    const now = at("10:00");
    await raw(`update meal_auto_settings set relay_seen_at = $2::timestamptz, owner_email = 'tom@t.test' where plant_id = $1`, [plantId, at("09:59").toISOString()]);
    let s = await autoSettings(sql, plantId);
    assert.equal(s.dryRun, true, "a test-mode plant");
    assert.equal(await alertTom(sql, s, "2026-11-26", "x:1", "תקלה", now), "whatsapp");
    assert.equal(await alertTom(sql, s, "2026-11-26", "x:1", "תקלה", now), "none", "once per key a day");
    const wa = (await raw(`select chat, dry_run from meal_wa_jobs where plant_id = $1 and idem = 'owner:x:1:2026-11-26'`, [plantId])) as { chat: string; dry_run: boolean }[];
    assert.deepEqual(wa, [{ chat: "owner@c.us", dry_run: false }], "it really goes out, even in test mode (it reaches only the owner)");

    // no owner_chat: the mobile of the plant's owner (members.roles has owner), never a hard-coded number
    await raw(`update meal_auto_settings set owner_chat = '' where plant_id = $1`, [plantId]);
    const owner = ((await raw(`select user_id from members where plant_id = $1 order by user_id limit 1`, [plantId]))[0] as { user_id: string }).user_id;
    await raw(`update members set role = 'manager', roles = 'owner', phone = '054-123 4567' where plant_id = $1 and user_id = $2`, [plantId, owner]);
    s = await autoSettings(sql, plantId);
    assert.equal(await tomChat(sql, s), "972541234567@c.us");
    assert.equal(await alertTom(sql, s, "2026-11-26", "x:2", "תקלה 2", now), "whatsapp");

    // the worker not seen for 15 minutes: mail to the owner's address
    await raw(`update meal_auto_settings set relay_seen_at = $2::timestamptz where plant_id = $1`, [plantId, at("09:40").toISOString()]);
    s = await autoSettings(sql, plantId);
    assert.equal(await alertTom(sql, s, "2026-11-26", "x:3", "תקלה 3", now), "mail");
    assert.equal(sink.length, 1);
    assert.deepEqual(sink[0]!.to, ["tom@t.test"]);
    assert.equal(sink[0]!.text, "תקלה 3");
  } finally {
    process.env.MEALS_AUTOMATION_DRY_RUN = "false";
  }
});

// ─────────────── a menu someone else entered stays (the owner 16.12.2026) ───────────────
// 16.12: the lunch bot entered the day's menu itself (menuSource=bot) from the photo the owner sent. the owner: "don't let the automation overwrite today's
// menu with a reading of the photo". Before: the automation only knew its own posts (meal_auto_days.menu_posted_at), so a later reading — the
// first one or a retry — rewrote the whole menu, and the retries, the team photo and the "menu missing" alert carried on.

const BOT_MENU = [
  { name: "עיקריות", maxPicks: 1, items: ["שניצל", "פרגיות"] },
  { name: "תוספות", maxPicks: 2, items: ["אורז לבן", "פירה"] },
];
const readingVision = (count: { n: number }) =>
  setVision({
    transcribe: async () => (count.n++, readingOf({ text: answer10_12(), finish: "stop" })),
    toHebrew: async () => "",
    translateDish: async () => ({}),
  });

test("16.12: the bot entered today's menu before the photo came — the photo is not read, the bot's menu stays, no retry, no team photo, no alert", async () => {
  const plantId = await plant("מפעל תפריט מהבוט");
  const { writeMenu } = await import("@/modules/meals/api");
  await writeMenu(plantId, BOT_MENU, "bot", "2026-11-26");
  const count = { n: 0 };
  readingVision(count);
  await photoArrives(plantId, "photo-bot");
  assert.equal(count.n, 0, "the photo is not read");
  assert.deepEqual((await menuItems(plantId)).sort(), ["אורז לבן", "פירה", "פרגיות", "שניצל"].sort(), "the bot's menu, untouched");
  assert.equal((await actions(plantId, "photo-kept:%")).length, 1, "the skip is logged once");
  for (const hm of ["09:51", "10:01", "10:31"]) {
    const did = (await tickAt(hm))!.did;
    assert.ok(!did.includes("photo_retry") && !did.includes("photo_to_team"), `${hm}: ${did.join(",")}`);
  }
  assert.equal(count.n, 0);
  const all = await jobs(plantId);
  assert.equal(all.filter((j) => j.chat === TEAM && j.file_kind === "image").length, 0, "no photo to the team");
  assert.equal(all.filter((j) => j.chat === "owner@c.us" && /תמונ|תפריט/.test(j.body)).length, 0, "no alert to the owner");
});

test("16.12: the reading failed, then the bot entered the menu at 09:55 — the retries stop and a later reading writes nothing", async () => {
  const plantId = await plant("מפעל תפריט אחרי כשל");
  const count = { n: 0 };
  setVision({
    transcribe: async () => {
      count.n++;
      throw new Error("שירות ה־AI החזיר 500");
    },
    toHebrew: async () => "",
    translateDish: async () => ({}),
  });
  await photoArrives(plantId, "photo-late");
  assert.equal(count.n, 2, "the first reading ran and failed");
  const { writeMenu } = await import("@/modules/meals/api");
  await writeMenu(plantId, BOT_MENU, "bot", "2026-11-26");
  readingVision(count);
  for (const hm of ["10:01", "10:11", "10:31"]) {
    const did = (await tickAt(hm))!.did;
    assert.ok(!did.includes("photo_retry") && !did.includes("photo_to_team"), `${hm}: ${did.join(",")}`);
  }
  assert.equal(count.n, 2, "no reading after the bot's menu");
  assert.deepEqual((await menuItems(plantId)).sort(), ["אורז לבן", "פירה", "פרגיות", "שניצל"].sort());
});
