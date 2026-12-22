// אוטומציית ארוחות הצהריים (הבעלים 26.11.2026; מפרט claude-meals-automation-spec.md, סעיף 17): שעון מדומה, מצב בדיקה בלבד —
// בלי פקס חי ובלי הודעות לקבוצות אמיתיות. כל הודעה היא משימה בתור (meal_wa_jobs, dry_run), וה־worker מדומה בקריאות לקצה שלו.
import assert from "node:assert/strict";
import { test } from "node:test";
import jpeg from "jpeg-js";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { useBlobStore, type BlobStore } from "@/lib/mes/files/blob.server";
import { useMealsVision } from "@/modules/meals/server/vision.server";
import { markLine } from "@/modules/meals/server/mark.server";
import { handleMealsRelay } from "@/modules/meals/server/relay.server";
import { tick } from "@/modules/meals/server/automation.server";
import { BOT_LABEL, buildMenu, deliveryFee, duties, isGroupOrder, parseTranscription, pickMenuPhoto, SALADS, texts, type DayState } from "@/modules/meals/rules/automation";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const TOKEN = "t".repeat(40);
process.env.MEALS_AUTOMATION_ENABLED = "true";
delete process.env.MEALS_AUTOMATION_DRY_RUN;
process.env.MEALS_WA_RELAY_TOKEN = TOKEN;
process.env.BLOB_STORE_ID = "test";
const objects = new Map<string, { bytes: Buffer; contentType: string }>();
const store: BlobStore = { put: async (p, b, t) => (objects.set(p, { bytes: b, contentType: t }), p), get: async (p) => objects.get(p) ?? null, remove: async (p) => void objects.delete(p) };
useBlobStore(store);

const RESTAURANT = "120363900000000002@g.us";
const TEAM = "972580000001-1500000001@g.us";
/** 26.11.2026 (חמישי), שעון ישראל = UTC+2 */
const at = (hm: string, day = "2026-11-26") => new Date(`${day}T${hm}:00+02:00`);

function whiteJpeg(w = 400, h = 300): Buffer {
  return Buffer.from(jpeg.encode({ width: w, height: h, data: Buffer.alloc(w * h * 4, 255) }, 90).data);
}

const LINE = (y: number) => ({ x: 0.1, y, w: 0.6, h: 0.06 });
let transcribeCalls = 0;
const baseVision = {
  transcribe: async () => {
    transcribeCalls++;
    return parseTranscription({
      categories: [
        { key: "mains", items: [{ he: "שניצל", en: "Schnitzel", th: "ชนิทเซล", hi: "श्नित्ज़ेल", written: "שניצל", box: LINE(0.1) }, { he: "מוקפץ צ'ילי מתוק", en: "Sweet chili stir-fry", th: "ผัดพริกหวาน", hi: "स्वीट चिली स्टर-फ्राई", written: "מוקפץ צילי מתוק", box: LINE(0.2) }, { he: "מפרום", en: "Mafrum", th: "มาฟรุม", hi: "माफ्रुम", written: "מפרום", box: LINE(0.4) }] },
        { key: "sides", items: [{ he: "אורז", en: "Rice", th: "ข้าว", hi: "चावल", written: "אורז", box: LINE(0.6) }] },
      ],
      unclear: [{ category: "mains", before: "מוקפץ צ'ילי מתוק", after: "מפרום", written: "מוקפץ אחזוק", box: { x: 0.2, y: 0.3, w: 0.5, h: 0.08 } }],
    });
  },
  toHebrew: async (note) => (note === "no rice" ? "בלי אורז" : ""),
  translateDish: async () => ({ en: "Teriyaki stir-fry", th: "ผัดเทอริยากิ", hi: "तेरियाकी स्टर-फ्राई" }),
};
useMealsVision(baseVision);

async function plant(name: string, opts: { fax?: boolean } = {}) {
  const uid = `ma-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'meals', true) on conflict do nothing`, [p.plantId]);
  await raw(`insert into meal_settings (plant_id, cutoff_minute) values ($1, 660) on conflict (plant_id) do update set cutoff_minute = 660`, [p.plantId]);
  if (opts.fax) {
    await raw(`insert into printers (id, plant_id, name, queue_name, location, paper) values ($1, $2, 'משרד ב', '10.20.30.50', 'משרד ב', 'a4')`, [crypto.randomUUID(), p.plantId]);
    await raw(`update meal_settings set fax_enabled = true, fax_number = '031234567' where plant_id = $1`, [p.plantId]);
  }
  // רק המפעל הזה פעיל: הבדיקות לא נוגעות זו בזו
  await raw(`update meal_auto_settings set enabled = false`);
  await raw(`insert into meal_auto_settings (plant_id, enabled, owner_chat) values ($1, true, 'owner@c.us')`, [p.plantId]);
  return { uid, plantId: p.plantId as string };
}

const relay = async (action: string, now: Date, init: { method?: string; body?: unknown; bytes?: Buffer; query?: string; token?: string } = {}) => {
  const res = await handleMealsRelay(
    new Request(`http://x/api/meals-relay/${action}${init.query ?? ""}`, {
      method: init.method ?? "GET",
      headers: { authorization: `Bearer ${init.token ?? TOKEN}`, ...(init.bytes ? { "content-type": "application/octet-stream" } : { "content-type": "application/json" }) },
      body: init.bytes ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
    }),
    action,
    now,
  );
  return res;
};
const relayJson = async (action: string, now: Date, init: Parameters<typeof relay>[2] = {}) => (await (await relay(action, now, init)).json()) as any;

type Job = { id: string; kind: string; chat: string; body: string; file_kind: string; idem: string; dry_run: boolean; status: string };
const jobs = async (plantId: string) => (await raw(`select id, kind, chat, body, file_kind, idem, dry_run, status from meal_wa_jobs where plant_id = $1 order by created_at, idem`, [plantId])) as Job[];
const order = async (plantId: string, user: string, name: string, items: string[], note = "") =>
  raw(`insert into meal_orders (plant_id, user_id, day, user_name, items, note) values ($1, $2, '2026-11-26', $3, $4::jsonb, $5)`, [plantId, user, name, JSON.stringify(items.map((n) => ({ id: n, name: n, category: "עיקריות" }))), note]);

test("rules: the schedule, the delivery line, the exact texts with the bot label, the 23 salads, the photo and the group-order checks", () => {
  const base: DayState = { mealDay: true, minute: 0, cutoff: 660, menuToday: false, sinceRead: null, watchdogDone: false, warnDone: false, orderSent: false, sinceFax: null, faxSettled: false, sinceChanges: null, questionOpen: false, sinceQuestion: null, lastWorkday: false, monthSent: false, sinceMonthTry: null };
  assert.deepEqual(duties({ ...base, minute: 9 * 60 + 29 }), [], "before 09:30 nothing, not even a read");
  assert.deepEqual(duties({ ...base, minute: 9 * 60 + 30 }), ["read", "watchdog"]);
  assert.deepEqual(duties({ ...base, minute: 9 * 60 + 35, sinceRead: 5, watchdogDone: true }), [], "the next read 10 minutes after the last");
  assert.deepEqual(duties({ ...base, minute: 655, menuToday: true, sinceRead: 3, watchdogDone: true }), ["warn"]);
  assert.deepEqual(duties({ ...base, minute: 660, menuToday: true, sinceRead: 3, warnDone: true }), ["send_order"]);
  assert.deepEqual(duties({ ...base, minute: 700, menuToday: true, sinceRead: 3, orderSent: true, sinceChanges: 25, questionOpen: true }), ["check_changes", "expire_question"]);
  assert.deepEqual(duties({ ...base, mealDay: false, minute: 700 }), []);
  assert.deepEqual(duties({ ...base, minute: 15 * 60, sinceRead: null, orderSent: true, sinceChanges: 0, lastWorkday: true }), ["read", "month_report"], "15:00: still reading (after closing, every 15 minutes)");
  assert.equal(deliveryFee(0), 0);
  assert.equal(deliveryFee(7), 10);
  assert.equal(deliveryFee(10), 0);
  assert.equal(texts.orderCaption(7), `${BOT_LABEL}\n🚚 משלוח: בחיוב (פחות מ-10 מנות)`);
  assert.equal(texts.orderCaption(10), `${BOT_LABEL}\n🚚 משלוח: ללא חיוב (10 מנות ומעלה)`);
  assert.equal(texts.teamMenuUp(660), `${BOT_LABEL}\nהתפריט עלה, מזמינים באפליקציה עד 11:00`);
  for (const t of [texts.teamMenuUp(660), texts.restaurantThanks(), texts.fiveMinutes(660), texts.noOrdersToday(), texts.ownerWatchdog(), texts.unclear({ category: "עיקריות", before: "א", after: "ב" })]) {
    assert.ok(t.startsWith(`${BOT_LABEL}\n`), t);
    assert.doesNotMatch(t, /פקס|תפריט\?|אפשר לשלוח תמונה/, "no fax mention and no request for a menu");
  }
  const menu = buildMenu({ categories: [{ key: "salads", items: [{ he: "חומוס" }] }], unclear: [] });
  assert.equal(menu.length, 1);
  assert.equal(menu[0]!.items.length, 23, "the 23 fixed salads, hummus once");
  assert.equal(menu[0]!.maxPicks, 1);
  assert.equal(SALADS.length, 23);
  assert.equal(parseTranscription("nonsense"), null);
  assert.equal(parseTranscription({ categories: [{ key: "mains", items: [{ he: "Pasta" }] }] })!.categories[0]!.items.length, 0, "a dish with no Hebrew is not a dish");
  const dayOf = (s: string) => s.slice(0, 10);
  const photo = pickMenuPhoto(
    [
      { id: "a", chat: RESTAURANT, fromMe: true, sender: "", senderName: "", kind: "image", body: "", at: "2026-11-26T08:00:00Z", mediaRef: "blob:a", handled: "" },
      { id: "b", chat: RESTAURANT, fromMe: false, sender: "972580000002", senderName: "דורון", kind: "image", body: "", at: "2026-11-26T08:01:00Z", mediaRef: "blob:b", handled: "" },
      { id: "c", chat: RESTAURANT, fromMe: false, sender: "972501111111", senderName: "", kind: "sticker", body: "", at: "2026-11-26T08:02:00Z", mediaRef: "blob:c", handled: "" },
    ],
    { photoSender: "972580000002", day: "2026-11-26", dayOf },
  );
  assert.equal(photo?.id, "b", "not the bot's own picture, not a sticker");
  assert.equal(isGroupOrder("אני רוצה שניצל", []), true);
  assert.equal(isGroupOrder("מה שלומכם", ["שניצל"]), false);
});

test("the red ring: drawn around the box, the writing inside it untouched; not a JPEG — no ring", () => {
  const out = markLine(whiteJpeg(), { x: 0.25, y: 0.4, w: 0.5, h: 0.1 })!;
  const img = jpeg.decode(out, { useTArray: true });
  const px = (x: number, y: number) => Array.from(img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 3));
  const [r, g, b] = px(200, 135); // center of the box
  assert.ok(r > 240 && g > 240 && b > 240, "the line itself stays readable");
  const ring = Array.from({ length: img.width }, (_, x) => px(x, 135)).filter(([rr, gg, bb]) => rr! > 180 && gg! < 90 && bb! < 90);
  assert.ok(ring.length >= 4, `red on both sides of the line (${ring.length} pixels)`);
  assert.equal(markLine(Buffer.from("not a jpeg"), { x: 0, y: 0, w: 1, h: 1 }), null);
});

test("a whole live day: watchdog, Doron's photo → menu + two messages + a red-ringed question, the answer, 5 minutes, the order at 11:00, one fax, and no duplicates", async () => {
  const p = await plant("מפעל ארוחות", { fax: true });
  process.env.MEALS_AUTOMATION_DRY_RUN = "false";
  await raw(`update meal_auto_settings set dry_run = false where plant_id = $1`, [p.plantId]);
  try {
  assert.equal((await relay("jobs", at("09:28"), { token: "wrong".repeat(10) })).status, 401);
  await relayJson("jobs", at("09:28"));

  assert.deepEqual((await tick(at("09:29")))[0]?.did, [], "before 09:30: nothing");
  assert.deepEqual((await tick(at("09:30")))[0]?.did, ["read", "watchdog"]);
  await tick(at("09:31"));
  let all = await jobs(p.plantId);
  assert.deepEqual(all.map((j) => j.kind).sort(), ["read", "read", "send_text"], "two reads and one alert to the owner; nothing twice");
  assert.ok(all.every((j) => !j.dry_run), "live: no job is a dry run");
  assert.equal(all.find((j) => j.kind === "send_text")!.chat, "owner@c.us");
  assert.equal(all.filter((j) => j.chat === RESTAURANT && j.kind === "send_text").length, 0, "never a message to the restaurant asking for the menu");

  // the worker reads the restaurant group: a photo from Doron
  const handed = (await relayJson("jobs", at("09:41"))).jobs as { id: string; kind: string; chat: string; dryRun: boolean }[];
  const readRest = handed.find((j) => j.kind === "read" && j.chat === RESTAURANT)!;
  const reply = await relayJson("result", at("09:41"), { method: "POST", body: { id: readRest.id, ok: true, messages: [{ id: "photo-1", fromMe: false, sender: "972580000002", senderName: "דורון", kind: "image", at: at("09:40").toISOString() }] } });
  assert.deepEqual(reply.wantMedia, ["photo-1"]);
  const media = await relayJson("media", at("09:41"), { method: "POST", bytes: whiteJpeg(), query: `?job=${readRest.id}&msg=photo-1` });
  assert.ok(media.did.includes("photo"));
  assert.equal(transcribeCalls, 1);

  const menu = await raw(`select c.name, i.name as item from meal_categories c join meal_menu_items i on i.category_id = c.id where c.plant_id = $1 order by c.sort, i.sort`, [p.plantId]) as { name: string; item: string }[];
  assert.ok(menu.some((r) => r.item === "שניצל"));
  assert.equal(menu.filter((r) => r.name === "סלטים").length, 23);
  assert.equal(((await raw(`select menu_day::text as d from meal_settings where plant_id = $1`, [p.plantId]))[0] as { d: string }).d, "2026-11-26");
  all = await jobs(p.plantId);
  const team = all.find((j) => j.idem === "team_open:2026-11-26")!;
  assert.equal(team.body, `${BOT_LABEL}\nהתפריט עלה, מזמינים באפליקציה עד 11:00`);
  assert.doesNotMatch(team.body, /שניצל|אורז/, "the team gets no list of dishes");
  assert.equal(all.find((j) => j.idem === "thanks:2026-11-26")!.body, `${BOT_LABEL}\nהתפריט של דורון התקבל ונקלט במערכת, תודה 🙏`);
  const question = all.find((j) => j.idem.startsWith("q:"))!;
  assert.equal(question.kind, "send_file");
  assert.equal(question.file_kind, "image", "asked only with the picture, never in text alone");
  assert.match(question.body, /מסומנת באדום/);
  const file = await relay("file", at("09:42"), { query: `?job=${question.id}` });
  assert.equal(file.headers.get("content-type"), "image/jpeg");

  // a second media upload of the same photo does nothing more
  await relayJson("media", at("09:43"), { method: "POST", bytes: whiteJpeg(), query: `?job=${readRest.id}&msg=photo-1` });
  assert.equal(transcribeCalls, 1, "the photo is read once");

  // the restaurant answers; the menu gets the dish after the one before it, the team hears only "updated"
  const t1020 = await tick(at("10:20"));
  assert.ok(t1020[0]?.did.includes("read"), JSON.stringify(t1020));
  const read2 = (await relayJson("jobs", at("10:21"), { query: "?max=10" })).jobs.find((j: { kind: string; chat: string }) => j.kind === "read" && j.chat === RESTAURANT);
  await relayJson("result", at("10:21"), { method: "POST", body: { id: read2.id, ok: true, messages: [{ id: "ans-1", fromMe: false, sender: "972580000002", kind: "text", body: "מוקפץ טריאקי", at: at("10:15").toISOString() }] } });
  const mains = (await raw(`select i.name from meal_menu_items i join meal_categories c on c.id = i.category_id where c.plant_id = $1 and c.name = 'עיקריות' order by i.sort`, [p.plantId]) as { name: string }[]).map((r) => r.name);
  assert.deepEqual(mains, ["שניצל", "מוקפץ צ'ילי מתוק", "מוקפץ טריאקי", "מפרום"]);
  const upd = (await jobs(p.plantId)).find((j) => j.idem.startsWith("team_upd:"))!;
  assert.equal(upd.body, `${BOT_LABEL}\nהתפריט עודכן, מזמינים באפליקציה עד 11:00`);
  const hw = (await raw(`select variants from meal_handwriting where plant_id = $1 and dish = 'מוקפץ טריאקי'`, [p.plantId]))[0] as { variants: string[] };
  assert.ok(hw.variants.includes("מוקפץ אחזוק"), "the handwriting index learns how the line was written");

  // orders, 5 minutes before, 11:00
  await order(p.plantId, "w1", "יוסי", ["שניצל"], "no rice");
  await tick(at("10:55"));
  await tick(at("10:56"));
  assert.equal((await jobs(p.plantId)).filter((j) => j.idem === "warn:2026-11-26").length, 1);
  await tick(at("11:00"));
  await tick(at("11:00"));
  const orderJobs = (await jobs(p.plantId)).filter((j) => j.idem.startsWith("order:"));
  assert.equal(orderJobs.length, 1, "a double tick at 11:00 sends once");
  assert.equal(orderJobs[0]!.kind, "send_file");
  assert.equal(orderJobs[0]!.file_kind, "order_pdf");
  assert.equal(orderJobs[0]!.body, texts.orderCaption(1));
  assert.equal(((await raw(`select note_he from meal_orders where plant_id = $1 and user_id = 'w1'`, [p.plantId]))[0] as { note_he: string }).note_he, "בלי אורז", "a note in another language goes to the restaurant in Hebrew");
  const pdf = await relay("file", at("11:00"), { query: `?job=${orderJobs[0]!.id}` });
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), "%PDF");

  // the worker confirms: sent, the fee, the fax
  await relayJson("result", at("11:01"), { method: "POST", body: { id: orderJobs[0]!.id, ok: true, waMessageId: "dry-run" } });
  assert.equal((await raw(`select count(*)::int as n from meal_bot_sent where plant_id = $1 and kind = 'order' and ref = '2026-11-26'`, [p.plantId]))[0]!.n, 1);
  assert.deepEqual(await raw(`select portions, fee_nis from meal_delivery_fees where plant_id = $1`, [p.plantId]), [{ portions: 1, fee_nis: 10 }]);
  const faxes = (await raw(`select dry_run from meal_fax_log where plant_id = $1`, [p.plantId])) as { dry_run: boolean }[];
  assert.deepEqual(faxes, [{ dry_run: false }], "one fax");

  // a change after the order left: a new PDF, no second fax
  await order(p.plantId, "w2", "דנה", ["מפרום"]);
  await tick(at("11:22"));
  const upd2 = (await jobs(p.plantId)).filter((j) => j.idem.startsWith("orderupd:"));
  assert.equal(upd2.length, 1);
  assert.equal(upd2[0]!.file_kind, "order_pdf");
  await relayJson("result", at("11:23"), { method: "POST", body: { id: upd2[0]!.id, ok: true, waMessageId: "dry-run" } });
  assert.deepEqual(await raw(`select portions, fee_nis from meal_delivery_fees where plant_id = $1`, [p.plantId]), [{ portions: 2, fee_nis: 10 }]);
  assert.equal((await raw(`select count(*)::int as n from meal_fax_log where plant_id = $1`, [p.plantId]))[0]!.n, 1, "no second fax");
  assert.equal((await raw(`select count(*)::int as n from meal_pending_questions where plant_id = $1 and status = 'answered'`, [p.plantId]))[0]!.n, 1);
  } finally {
    delete process.env.MEALS_AUTOMATION_DRY_RUN;
  }
});

test("9.12 bug: the model returns BOTH tortillas for one written line — only grounded dishes reach meal_menu_items, seen is bumped only for kept dishes, the owner is told, the unclear lines are asked one after the other", async () => {
  const p = await plant("מפעל טורטיה", { fax: false });
  process.env.MEALS_AUTOMATION_DRY_RUN = "false";
  await raw(`update meal_auto_settings set dry_run = false where plant_id = $1`, [p.plantId]);
  let calls = 0;
  useMealsVision({
    ...baseVision,
    transcribe: async () => {
      calls++;
      const names = { en: "x", th: "x", hi: "x" };
      return parseTranscription({
        categories: [
          {
            key: "mains",
            items: [
              ...["קוסקוס", "שניצל", "קבב", "גולש", "מפרום", "פרגיות", "חזה עוף", "מעורב", "עוף בגריל"].map((he, i) => ({ he, ...names, written: he, box: LINE(0.02 + i * 0.04) })),
              { he: "טורטיה בקר", ...names, written: "טורטיה", box: LINE(0.45) },
              { he: "טורטיה עוף", ...names, written: "טורטיה", box: LINE(0.45) },
              { he: "קציצות עוף", ...names }, // in the index, no line of its own: never added
            ],
          },
        ],
        unclear: [{ category: "mains", before: "קוסקוס", after: "", written: "דג ???", box: LINE(0.7) }],
      });
    },
  });
  try {
    await relayJson("jobs", at("09:28"));
    await tick(at("09:30"));
    const handed = (await relayJson("jobs", at("09:41"))).jobs as { id: string; kind: string; chat: string }[];
    const readRest = handed.find((j) => j.kind === "read" && j.chat === RESTAURANT)!;
    await relayJson("result", at("09:41"), { method: "POST", body: { id: readRest.id, ok: true, messages: [{ id: "photo-t", fromMe: false, sender: "972580000002", senderName: "דורון", kind: "image", at: at("09:40").toISOString() }] } });
    const media = await relayJson("media", at("09:41"), { method: "POST", bytes: whiteJpeg(), query: `?job=${readRest.id}&msg=photo-t` });
    assert.ok(media.did.includes("photo"));
    assert.equal(calls, 1);

    const items = ((await raw(`select i.name from meal_menu_items i join meal_categories c on c.id = i.category_id where c.plant_id = $1 and c.name = 'עיקריות'`, [p.plantId])) as { name: string }[]).map((r) => r.name);
    assert.deepEqual(items.sort(), ["גולש", "חזה עוף", "מעורב", "מפרום", "עוף בגריל", "פרגיות", "קבב", "קוסקוס", "שניצל"], "no tortilla, and no dish that only the index knows");
    const seen = new Map(((await raw(`select dish, seen from meal_handwriting where plant_id = $1`, [p.plantId])) as { dish: string; seen: number }[]).map((r) => [r.dish, r.seen]));
    assert.equal(seen.get("קוסקוס"), 1, "seen: only for the kept dishes");
    assert.equal(seen.get("טורטיה בקר"), 0);
    assert.equal(seen.get("טורטיה עוף"), 0);
    assert.equal(seen.get("קציצות עוף"), 0);

    // the owner sees the held lines and the dropped dish
    const ownerMsg = (await jobs(p.plantId)).find((j) => j.chat === "owner@c.us" && /נקלט/.test(j.body))!;
    assert.match(ownerMsg.body, /\(32 מנות\)/);
    assert.match(ownerMsg.body, /"טורטיה"/, "the held line");
    assert.match(ownerMsg.body, /"דג \?\?\?"/);
    assert.match(ownerMsg.body, /קציצות עוף/, "the dropped dish");

    // two unclear lines (the model's own and the tortilla line): the first is asked now, the second after the answer
    const asked = () => jobs(p.plantId).then((a) => a.filter((j) => /^q:[^:]+:0$/.test(j.idem)));
    assert.equal((await asked()).length, 1);
    const t1 = await tick(at("10:20"));
    assert.ok(t1[0]?.did.includes("read"));
    const read2 = (await relayJson("jobs", at("10:21"), { query: "?max=10" })).jobs.find((j: { kind: string; chat: string }) => j.kind === "read" && j.chat === RESTAURANT);
    await relayJson("result", at("10:21"), { method: "POST", body: { id: read2.id, ok: true, messages: [{ id: "ans-t1", fromMe: false, sender: "972580000002", kind: "text", body: "דג חריימי", at: at("10:15").toISOString() }] } });
    assert.equal((await asked()).length, 2, "the second line is asked after the first answer");
    const rows = (await raw(`select status, mark from meal_pending_questions where plant_id = $1 order by created_at`, [p.plantId])) as { status: string; mark: { written: string } }[];
    assert.deepEqual(rows.map((r) => [r.status, r.mark.written]), [["answered", "דג ???"], ["open", "טורטיה"]]);
  } finally {
    await raw(`update meal_wa_jobs set status = 'done' where plant_id = $1 and status in ('pending', 'taken')`, [p.plantId]); // the next test fetches jobs with a cap
    useMealsVision(baseVision);
    delete process.env.MEALS_AUTOMATION_DRY_RUN;
  }
});

test("sanity gate (9.12): a reading whose dishes have no written line — the menu of the index and old days — is NOT written; the owner gets the photo; the live menu stays", async () => {
  const p = await plant("מפעל שער", { fax: false });
  process.env.MEALS_AUTOMATION_DRY_RUN = "false";
  await raw(`update meal_auto_settings set dry_run = false where plant_id = $1`, [p.plantId]);
  const api2 = await import("@/modules/meals/api");
  // yesterday's menu (a menu entered for today on the screen is kept and the photo not read: the owner 16.12.2026)
  await api2.writeMenu(p.plantId, [{ name: "עיקריות", maxPicks: 1, items: ["מנה ישנה"] }], "manual", "2026-11-25");
  const stored = ["בקר סצואן", "דג חריימי", "טורטיה בקר", "טורטיה עוף", "כבד בצל", "כרוב ממולא", "מוקפץ טריאקי", "מוקפץ צ'ילי מתוק", "מושט מרוקאי", "פרגית בצל", "קציצות בקר", "קציצות עוף"];
  useMealsVision({ ...baseVision, transcribe: async () => parseTranscription({ categories: [{ key: "mains", items: stored.map((he) => ({ he, en: "x", th: "x", hi: "x" })) }], unclear: [] }) });
  try {
    await relayJson("jobs", at("09:28"));
    await tick(at("09:30"));
    const handed = (await relayJson("jobs", at("09:41"))).jobs as { id: string; kind: string; chat: string }[];
    const readRest = handed.find((j) => j.kind === "read" && j.chat === RESTAURANT)!;
    await relayJson("result", at("09:41"), { method: "POST", body: { id: readRest.id, ok: true, messages: [{ id: "photo-g", fromMe: false, sender: "972580000002", senderName: "דורון", kind: "image", at: at("09:40").toISOString() }] } });
    await relayJson("media", at("09:41"), { method: "POST", bytes: whiteJpeg(), query: `?job=${readRest.id}&msg=photo-g` });
    const items = ((await raw(`select i.name from meal_menu_items i where i.plant_id = $1`, [p.plantId])) as { name: string }[]).map((r) => r.name);
    assert.deepEqual(items, ["מנה ישנה"], "nothing written");
    const all = await jobs(p.plantId);
    assert.ok(all.some((j) => j.chat === "owner@c.us" && j.kind === "send_file" && j.file_kind === "image" && /לא נכתב/.test(j.body)), "the owner gets the photo");
    assert.equal(all.filter((j) => j.idem.startsWith("team_open") || j.idem.startsWith("thanks")).length, 0, "no message to the team or the restaurant");
    assert.equal((await raw(`select count(*)::int as n from meal_pending_questions where plant_id = $1`, [p.plantId]))[0]!.n, 0);
  } finally {
    await raw(`update meal_wa_jobs set status = 'done' where plant_id = $1 and status in ('pending', 'taken')`, [p.plantId]);
    useMealsVision(baseVision);
    delete process.env.MEALS_AUTOMATION_DRY_RUN;
  }
});

test("two photos in one morning: the second has only the sides — the mains of the first stay", async () => {
  const p = await plant("מפעל שני תצלומים", { fax: false });
  process.env.MEALS_AUTOMATION_DRY_RUN = "false";
  await raw(`update meal_auto_settings set dry_run = false where plant_id = $1`, [p.plantId]);
  const line = (he: string, y: number, c: "mains" | "sides") => ({ he, en: "x", th: "x", hi: "x", written: he, box: LINE(y), c });
  const reading = (items: ReturnType<typeof line>[], key: "mains" | "sides") => parseTranscription({ categories: [{ key, items }], unclear: [] });
  const mains = ["שניצל", "קבב", "גולש"].map((h, i) => line(h, 0.1 + i * 0.1, "mains"));
  const sides = ["אורז לבן", "פירה", "קוסקוס"].map((h, i) => line(h, 0.1 + i * 0.1, "sides"));
  let n = 0;
  useMealsVision({ ...baseVision, transcribe: async () => (n++ === 0 ? reading(mains, "mains") : reading(sides, "sides")) });
  try {
    await relayJson("jobs", at("09:28"));
    await tick(at("09:30"));
    for (const [i, id] of ["photo-m1", "photo-m2"].entries()) {
      const handed = (await relayJson("jobs", at(`09:4${i + 1}`), { query: "?max=10" })).jobs as { id: string; kind: string; chat: string }[];
      const readRest = handed.find((j) => j.kind === "read" && j.chat === RESTAURANT)!;
      await relayJson("result", at(`09:4${i + 1}`), { method: "POST", body: { id: readRest.id, ok: true, messages: [{ id, fromMe: false, sender: "972580000002", senderName: "דורון", kind: "image", at: at(`09:4${i}`).toISOString() }] } });
      await relayJson("media", at(`09:4${i + 1}`), { method: "POST", bytes: whiteJpeg(), query: `?job=${readRest.id}&msg=${id}` });
      if (i === 0) await tick(at("09:50")); // the next read of the group
    }
    const menu = (await raw(`select c.name, i.name as item from meal_categories c join meal_menu_items i on i.category_id = c.id where c.plant_id = $1 and c.name <> 'סלטים' order by c.sort, i.sort`, [p.plantId])) as { name: string; item: string }[];
    assert.deepEqual(menu.map((r) => `${r.name}:${r.item}`), ["עיקריות:שניצל", "עיקריות:קבב", "עיקריות:גולש", "תוספות:אורז לבן", "תוספות:פירה", "תוספות:קוסקוס"]);
    assert.equal((await raw(`select count(*)::int as n from meal_menu_items i join meal_categories c on c.id = i.category_id where c.plant_id = $1 and c.name = 'סלטים'`, [p.plantId]))[0]!.n, 23);
  } finally {
    await raw(`update meal_wa_jobs set status = 'done' where plant_id = $1 and status in ('pending', 'taken')`, [p.plantId]);
    useMealsVision(baseVision);
    delete process.env.MEALS_AUTOMATION_DRY_RUN;
  }
});

// יום במקביל (הבעלים 26.11: ראשון 29.11 הבוט הישן שולח, האוטומציה רק בודקת): במצב בדיקה שום דבר שהעובדים, המסעדה או הבוט הישן רואים לא משתנה
const visible = async (plantId: string) => ({
  categories: await raw(`select * from meal_categories where plant_id = $1 order by id`, [plantId]),
  items: await raw(`select * from meal_menu_items where plant_id = $1 order by id`, [plantId]),
  settings: await raw(`select * from meal_settings where plant_id = $1`, [plantId]),
  orders: await raw(`select * from meal_orders where plant_id = $1 order by user_id`, [plantId]),
  sent: await raw(`select * from meal_bot_sent where plant_id = $1 order by kind, ref`, [plantId]),
  fees: await raw(`select * from meal_delivery_fees where plant_id = $1`, [plantId]),
  faxes: await raw(`select * from meal_fax_log where plant_id = $1`, [plantId]),
});

test("a parallel day in test mode: the photo, the answer, the notes and the order are kept on the automation's own row; the live menu, the orders, meal_bot_sent, the fees and the fax log stay byte-identical", async () => {
  const p = await plant("מפעל במקביל", { fax: true });
  // התפריט החי של אתמול, כמו שהבוט הישן העלה אותו
  const api2 = await import("@/modules/meals/api");
  await api2.writeMenu(p.plantId, [{ name: "עיקריות", maxPicks: 1, items: ["שניצל", "קציצות"] }], "bot", "2026-11-26");
  await order(p.plantId, "w1", "יוסי", ["שניצל"], "no rice");
  const before = await visible(p.plantId);

  await relayJson("jobs", at("09:41"));
  await tick(at("09:41"));
  const readRest = ((await relayJson("jobs", at("09:41"), { query: "?max=10" })).jobs as { id: string; kind: string; chat: string }[]).find((j) => j.kind === "read" && j.chat === RESTAURANT)!;
  await relayJson("result", at("09:41"), { method: "POST", body: { id: readRest.id, ok: true, messages: [{ id: "photo-p", fromMe: false, sender: "972580000002", senderName: "דורון", kind: "image", at: at("09:40").toISOString() }] } });
  assert.ok((await relayJson("media", at("09:41"), { method: "POST", bytes: whiteJpeg(), query: `?job=${readRest.id}&msg=photo-p` })).did.includes("photo"));
  await tick(at("10:20"));
  const read2 = ((await relayJson("jobs", at("10:21"), { query: "?max=10" })).jobs as { id: string; kind: string; chat: string }[]).find((j) => j.kind === "read" && j.chat === RESTAURANT)!;
  await relayJson("result", at("10:21"), { method: "POST", body: { id: read2.id, ok: true, messages: [{ id: "ans-p", fromMe: false, sender: "972580000002", kind: "text", body: "מוקפץ טריאקי", at: at("10:15").toISOString() }] } });

  // הבוט הישן שולח את ההזמנה האמיתית; האוטומציה בונה את שלה בכל זאת, כדי להשוות
  await raw(`insert into meal_bot_sent (plant_id, kind, ref, sent_at) values ($1, 'order', '2026-11-26', '2026-11-26T08:59:00Z')`, [p.plantId]);
  const withOldBot = await visible(p.plantId);
  await tick(at("11:00"));
  const sent = (await jobs(p.plantId)).find((j) => j.idem.startsWith("order:"))!;
  assert.ok(sent && sent.dry_run, "our order is built, as a dry run");
  await relayJson("result", at("11:01"), { method: "POST", body: { id: sent.id, ok: true, waMessageId: "dry-run" } });
  await tick(at("11:05"));

  assert.ok((await jobs(p.plantId)).every((j) => j.dry_run), "every message is a dry run");
  assert.deepEqual(await visible(p.plantId), withOldBot, "nothing the workers, the restaurant or the old bot see has changed");
  assert.deepEqual({ ...withOldBot, sent: [] }, { ...before, sent: [] });
  assert.equal(((await raw(`select note_he from meal_orders where plant_id = $1 and user_id = 'w1'`, [p.plantId]))[0] as { note_he: string }).note_he, "");

  const row = (await raw(`select order_sent_at is not null as sent, fax_status, sent_snapshot from meal_auto_days where plant_id = $1 and day = '2026-11-26'`, [p.plantId]))[0] as { sent: boolean; fax_status: string; sent_snapshot: { order: { total: number }; dry: { menuDay: string; menu: { name: string; items: { name: string }[] }[]; notes: Record<string, string>; total: number; fee: number; faxSkipped: boolean } } };
  assert.equal(row.sent, true);
  assert.equal(row.fax_status, "none");
  const dry = row.sent_snapshot.dry;
  assert.equal(dry.menuDay, "2026-11-26");
  assert.deepEqual(dry.menu.find((c) => c.name === "עיקריות")!.items.map((i) => i.name), ["שניצל", "מוקפץ צ'ילי מתוק", "מוקפץ טריאקי", "מפרום"], "the answer goes into our menu");
  assert.deepEqual(dry.notes, { w1: "בלי אורז" });
  assert.deepEqual([dry.total, dry.fee, dry.faxSkipped, row.sent_snapshot.order.total], [1, 10, true, 1]);

  // מסך האוטומציה: מה שהיינו עושים, ליד מה שקרה
  asUser(p.uid);
  const view = must(await (await import("@/modules/meals/automation-api")).mealsAutomation());
  assert.ok(Array.isArray(view.parallel), "the screen carries the parallel days");
  // the days themselves, as of the test's own day (its fixed 26.11 left the screen's 7-day window on 3.12.2026 and the test went red)
  const parallel = await (await import("@/modules/meals/automation-api")).parallelDays(await getSql(), p.plantId, "2026-11-27");
  assert.deepEqual(parallel.map((d) => ({ day: d.day, live: d.liveMenu, onlyDry: d.onlyDry.length > 0, onlyLive: d.onlyLive, total: d.dryTotal, site: d.siteTotal, fee: d.dryFee, oldBot: d.oldBotAt })), [
    { day: "2026-11-26", live: true, onlyDry: true, onlyLive: ["קציצות"], total: 1, site: 1, fee: 10, oldBot: "2026-11-26T08:59:00.000Z" },
  ]);
});

test("live mode still writes as before: the confirmed order is recorded as sent, with its fee", async () => {
  const p = await plant("מפעל חי");
  process.env.MEALS_AUTOMATION_DRY_RUN = "false";
  await raw(`update meal_auto_settings set dry_run = false where plant_id = $1`, [p.plantId]);
  try {
    await raw(`update meal_settings set menu_day = '2026-11-26' where plant_id = $1`, [p.plantId]);
    await order(p.plantId, "w1", "יוסי", ["שניצל"], "no rice");
    await relayJson("jobs", at("10:50"));
    await tick(at("11:00"));
    const sent = (await jobs(p.plantId)).find((j) => j.idem.startsWith("order:"))!;
    assert.equal(sent.dry_run, false);
    await relayJson("result", at("11:01"), { method: "POST", body: { id: sent.id, ok: true, waMessageId: "wa-1" } });
    assert.equal(((await raw(`select note_he from meal_orders where plant_id = $1 and user_id = 'w1'`, [p.plantId]))[0] as { note_he: string }).note_he, "בלי אורז");
    assert.equal((await raw(`select count(*)::int as n from meal_bot_sent where plant_id = $1 and kind = 'order'`, [p.plantId]))[0]!.n, 1);
    assert.deepEqual(await raw(`select portions, fee_nis from meal_delivery_fees where plant_id = $1`, [p.plantId]), [{ portions: 1, fee_nis: 10 }]);
  } finally {
    delete process.env.MEALS_AUTOMATION_DRY_RUN;
  }
});

test("no orders: a text to the restaurant and the owner, no PDF and no fax; in test mode a confirmed send is kept on our row, not in meal_bot_sent", async () => {
  const p = await plant("מפעל בלי הזמנות", { fax: true });
  await relayJson("jobs", at("10:50"));
  await raw(`update meal_settings set menu_day = '2026-11-26' where plant_id = $1`, [p.plantId]);
  await tick(at("11:00"));
  const all = await jobs(p.plantId);
  const none = all.find((j) => j.idem === "order:2026-11-26:none")!;
  assert.equal(none.chat, RESTAURANT);
  assert.equal(none.body, `${BOT_LABEL}\nאין הזמנות צהריים היום`);
  assert.equal(all.filter((j) => j.file_kind === "order_pdf").length, 0);
  assert.ok(all.some((j) => j.chat === "owner@c.us" && j.body === texts.ownerNoOrders()));
  await relayJson("result", at("11:01"), { method: "POST", body: { id: none.id, ok: true, waMessageId: "dry-run" } });
  assert.equal((await raw(`select count(*)::int as n from meal_bot_sent where plant_id = $1 and kind = 'order'`, [p.plantId]))[0]!.n, 0);
  assert.equal((await raw(`select count(*)::int as n from meal_auto_days where plant_id = $1 and order_sent_at is not null`, [p.plantId]))[0]!.n, 1);
  assert.equal((await raw(`select count(*)::int as n from meal_fax_log where plant_id = $1`, [p.plantId]))[0]!.n, 0);
});

test("a send the worker could not confirm: one more try, then a private message to the owner in Hebrew", async () => {
  const p = await plant("מפעל שליחה");
  await relayJson("jobs", at("10:50"));
  await raw(`update meal_settings set menu_day = '2026-11-26' where plant_id = $1`, [p.plantId]);
  await tick(at("10:55"));
  const warn = (await jobs(p.plantId)).find((j) => j.idem === "warn:2026-11-26")!;
  await relayJson("result", at("10:56"), { method: "POST", body: { id: warn.id, ok: false, error: "not found in the chat after sending" } });
  await raw(`update meal_wa_jobs set attempts = 2 where id = $1`, [warn.id]);
  await relayJson("result", at("10:57"), { method: "POST", body: { id: warn.id, ok: false, error: "not found in the chat after sending" } });
  const alert = (await jobs(p.plantId)).find((j) => j.chat === "owner@c.us" && /לא יצאה/.test(j.body))!;
  assert.equal(alert.body, `${BOT_LABEL}\n❗ ההודעה לצוות אות הזהב לא יצאה`);
});

test("every message job leaves a log line when it is queued, handed to the worker and confirmed — kind, what it is, test or live; never the text or the chat", async () => {
  const p = await plant("מפעל לוג");
  await relayJson("jobs", at("10:50"));
  await raw(`update meal_settings set menu_day = '2026-11-26' where plant_id = $1`, [p.plantId]);
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  try {
    await tick(at("10:55"));
    const handed = (await relayJson("jobs", at("10:56"), { query: "?max=10" })).jobs as { id: string; kind: string; text: string }[];
    const warn = handed.find((j) => j.kind === "send_text" && j.text.includes("5"))!;
    await relayJson("result", at("10:56"), { method: "POST", body: { id: warn.id, ok: true, waMessageId: "dry-run" } });
  } finally {
    console.log = log;
  }
  assert.ok(lines.includes("[meals-auto] queued send_text:warn:dry"), lines.join("\n"));
  assert.ok(lines.some((l) => /^\[meals-relay\] handed .*send_text:warn:dry#1/.test(l)), lines.join("\n"));
  assert.ok(lines.includes("[meals-relay] result send_text:warn:dry#1 ok"), lines.join("\n"));
  assert.ok(!lines.some((l) => l.includes(TEAM) || l.includes("מזמינים")), "no chat and no text in the log");
});

test("someone ordering in the team group gets one reply pointing to the app; nothing is written as an order", async () => {
  const p = await plant("מפעל קבוצה");
  await relayJson("jobs", at("09:50"));
  await raw(`update meal_settings set menu_day = '2026-11-26' where plant_id = $1`, [p.plantId]);
  await tick(at("10:00"));
  const read = (await relayJson("jobs", at("10:01"))).jobs.find((j: { kind: string; chat: string }) => j.kind === "read" && j.chat === TEAM);
  await relayJson("result", at("10:01"), { method: "POST", body: { id: read.id, ok: true, messages: [{ id: "o1", fromMe: false, sender: "972500000001", kind: "text", body: "אני רוצה שניצל", at: at("10:00").toISOString() }] } });
  const reply = (await jobs(p.plantId)).filter((j) => j.idem === `reply:${TEAM}:o1`);
  assert.equal(reply.length, 1);
  assert.equal(reply[0]!.body, `${BOT_LABEL}\nמזמינים במערכת, בכפתור "מה אוכלים היום?", עד 11:00.`);
  assert.equal((await raw(`select count(*)::int as n from meal_orders where plant_id = $1`, [p.plantId]))[0]!.n, 0);
});

test("the monthly report on the last workday: test mode sends no mail; live, once, to the four addresses only, with the delivery-fee line", async () => {
  const p = await plant("מפעל דוח");
  // the plant's recipients (plant_profile, migration 0351): the same four addresses the code had before, now the reference plant's row
  await raw(`insert into plant_profile (plant_id, recipients) values ($1, $2::jsonb)`, [p.plantId, JSON.stringify({ meals_month: ["user25@example.com", "user18@example.com", "user26@example.com", "user3@example.com"] })]);
  await raw(`insert into meal_orders (plant_id, user_id, day, user_name, items) values ($1, 'w1', '2026-11-26', 'יוסי', '[]'::jsonb)`, [p.plantId]);
  await raw(`insert into meal_delivery_fees (plant_id, day, portions, fee_nis) values ($1, '2026-11-26', 1, 10), ($1, '2026-11-25', 12, 0)`, [p.plantId]);
  const { sealSecret } = await import("@/lib/mes/mail/secret.server");
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values ($1, $2, 'gmail', 'office@gold.test', 'connected', 'gmail', $3)`, [`gmail-${p.plantId}`, p.plantId, sealSecret("abcdabcdabcdabcd")]);
  const sink: unknown[] = [];
  (globalThis as { __nativMailSink__?: unknown[] }).__nativMailSink__ = sink;
  try {
    await tick(at("15:00", "2026-11-30"));
    assert.equal(sink.length, 0, "test mode: no mail");
    assert.equal((await raw(`select count(*)::int as n from meal_bot_sent where plant_id = $1 and kind = 'month'`, [p.plantId]))[0]!.n, 0);
    process.env.MEALS_AUTOMATION_DRY_RUN = "false";
    await raw(`update meal_auto_settings set dry_run = false where plant_id = $1`, [p.plantId]);
    await tick(at("16:00", "2026-11-30"));
    await tick(at("16:05", "2026-11-30"));
    assert.equal(sink.length, 1, "one mail");
    const mail = sink[0] as { to: string[]; subject: string; text: string; attachments: { filename: string; content: Buffer; contentType: string }[] };
    assert.deepEqual(mail.to, ["user25@example.com", "user18@example.com", "user26@example.com", "user3@example.com"]);
    assert.ok(mail.text.startsWith(BOT_LABEL));
    assert.match(mail.text, /דמי משלוח: 1 ימים × 10 ₪ = 10 ₪/);
    // הבעלים 30.11: שני קובצי PDF (להנהלת חשבונות ולמסעדה) במקום ה־CSV; הבעלים 1.12: למסעדה — דוח לפי ימים. הנמענים והשעה כמו קודם
    assert.deepEqual(mail.attachments.map((a) => [a.filename, a.contentType]), [["ארוחות-11-2026-הנהלת-חשבונות.pdf", "application/pdf"], ["ארוחות-11-2026-מסעדה-לפי-ימים.pdf", "application/pdf"]]);
    for (const a of mail.attachments) assert.equal(a.content.subarray(0, 5).toString("latin1"), "%PDF-");
    assert.equal((await raw(`select count(*)::int as n from meal_bot_sent where plant_id = $1 and kind = 'month' and ref = '2026-11'`, [p.plantId]))[0]!.n, 1);
  } finally {
    delete process.env.MEALS_AUTOMATION_DRY_RUN;
    delete (globalThis as { __nativMailSink__?: unknown[] }).__nativMailSink__;
  }
});

// הבעלים 30.11.2026 18:50: "חייבים לספור את כל הימים עד היום האחרון בחודש, כולל אותו יום ... בדיקה קבועה, כך שאם היום האחרון לא נכלל בספירה, הדוח לא ייצא"
async function liveMonthPlant(name: string, recipients = ["office@gold.test"]) {
  const p = await plant(name);
  if (recipients.length) await raw(`insert into plant_profile (plant_id, recipients) values ($1, $2::jsonb)`, [p.plantId, JSON.stringify({ meals_month: recipients })]);
  const { sealSecret } = await import("@/lib/mes/mail/secret.server");
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values ($1, $2, 'gmail', 'office@gold.test', 'connected', 'gmail', $3)`, [`gmail-${p.plantId}`, p.plantId, sealSecret("abcdabcdabcdabcd")]);
  await raw(`update meal_auto_settings set dry_run = false where plant_id = $1`, [p.plantId]);
  await raw(`insert into meal_orders (plant_id, user_id, day, user_name, items) values ($1, 'w1', '2026-11-26', 'יוסי', '[]'::jsonb), ($1, 'w1', '2026-11-30', 'יוסי', '[]'::jsonb), ($1, 'w2', '2026-11-30', 'רינה', '[]'::jsonb), ($1, 'w3', '2026-11-30', 'Anan', '[]'::jsonb)`, [p.plantId]);
  return p;
}
type SentMail = { to: string[]; subject: string; text: string; attachments?: { filename: string; content: Buffer }[] };
async function withLiveMail(run: (sink: SentMail[]) => Promise<void>) {
  const sink: SentMail[] = [];
  (globalThis as { __nativMailSink__?: unknown[] }).__nativMailSink__ = sink;
  process.env.MEALS_AUTOMATION_DRY_RUN = "false";
  process.env.MEALS_ALERT_EMAIL = "alerts@gold.test";
  try {
    await run(sink);
  } finally {
    delete process.env.MEALS_AUTOMATION_DRY_RUN;
    delete process.env.MEALS_ALERT_EMAIL;
    delete (globalThis as { __nativMailSink__?: unknown[] }).__nativMailSink__;
  }
}
const reports = (sink: SentMail[]) => sink.filter((m) => m.subject.startsWith("דוח ארוחות צהריים"));

test("the month report holds while the month's last day isn't complete: no send, the reason recorded, one alert; after the fix it goes out once", async () => {
  const p = await liveMonthPlant("מפעל יום אחרון");
  await withLiveMail(async (sink) => {
    await tick(at("16:00", "2026-11-30"));
    assert.equal(reports(sink).length, 0, "30.11 has 3 orders that were not sent to the restaurant: the report does not go out");
    assert.equal((await raw(`select count(*)::int as n from meal_bot_sent where plant_id = $1 and kind = 'month'`, [p.plantId]))[0]!.n, 0);
    const held = await raw(`select detail from meal_auto_actions where plant_id = $1 and ref = '2026-11' and action like 'month_held:%'`, [p.plantId]);
    assert.equal(held.length, 1);
    assert.match(held[0]!.detail, /ההזמנה של 30\.11\.2026 \(3 מנות\) עוד לא נשלחה למסעדה/);
    // (ה־worker לא נראה בבדיקה, אז גם התראת "ה־worker למטה" יוצאת לאותה כתובת — כאן סופרים רק את התראות הדוח)
    const monthAlerts = () => sink.filter((m) => /הדוח החודשי 2026-11 לא נשלח/.test(m.text));
    assert.ok(monthAlerts().some((m) => m.to.includes("alerts@gold.test")), "an alert to MEALS_ALERT_EMAIL");
    const alertCount = monthAlerts().length;

    await tick(at("16:05", "2026-11-30"));
    assert.equal(reports(sink).length, 0, "still held, retried on the next tick");
    assert.equal(monthAlerts().length, alertCount, "the same reason is not alerted twice");
    assert.equal((await raw(`select count(*)::int as n from meal_auto_actions where plant_id = $1 and ref = '2026-11' and action like 'month_held:%'`, [p.plantId]))[0]!.n, 2);

    // התיקון: ההזמנה של 30.11 נשלחה. שורת המשלוח עוד לא נכתבה — 3 מנות → 10 ₪ לפי deliveryFee
    await raw(`insert into meal_bot_sent (plant_id, kind, ref) values ($1, 'order', '2026-11-30')`, [p.plantId]);
    await tick(at("16:10", "2026-11-30"));
    await tick(at("16:15", "2026-11-30"));
    await tick(at("17:20", "2026-11-30"));
    assert.equal(reports(sink).length, 1, "after the fix: once");
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = reports(sink)[0]!.attachments![0]!.content;
    const { text } = await extractText(await getDocumentProxy(new Uint8Array(pdf)), { mergePages: true });
    assert.ok((text as string).includes("2 × ₪10 = ₪20"), "26.11 (1) and 30.11 (3): both under 10 meals, both counted");
    assert.ok((text as string).includes("30.11.2026"));
  });
});

// הבעלים 1.12.2026: הדוח למסעדה לפי ימים. ספירה ידנית (טווח) לא עוצרת את השליחה: שורת מידע אחת בדוח לפי ימים, והמנות בסה״כ
test("a manual count (a range) does not hold the month report: it goes out once, the by-day PDF shows the system days and one manual info line", async () => {
  const p = await liveMonthPlant("מפעל ידני בטווח");
  await raw(`insert into meal_bot_sent (plant_id, kind, ref) values ($1, 'order', '2026-11-30')`, [p.plantId]);
  await raw(`insert into meal_manual_counts (plant_id, month, name, meals, from_day, to_day) values ($1, '2026-11', 'יוסי', 4, '2026-11-01', '2026-11-05')`, [p.plantId]);
  await withLiveMail(async (sink) => {
    await tick(at("16:00", "2026-11-30"));
    await tick(at("17:20", "2026-11-30"));
    assert.equal(reports(sink).length, 1, "sent once, not held");
    assert.equal((await raw(`select count(*)::int as n from meal_auto_actions where plant_id = $1 and action like 'month_held:%'`, [p.plantId]))[0]!.n, 0);
    const { extractText, getDocumentProxy } = await import("unpdf");
    const byDay = reports(sink)[0]!.attachments![1]!.content;
    const { text } = await extractText(await getDocumentProxy(new Uint8Array(byDay)), { mergePages: true });
    for (const s of ["26.11.2026", "30.11.2026", "01.11.2026", "05.11.2026", "4 מנות", "לא מפורטת לפי ימים", "סה״כ חודשי", "₪312"])
      assert.ok((text as string).includes(s), `by-day: missing ${s}`);
  });
});

test("the month report with the last day complete from the start: sent once; a month whose last day had no orders passes", async () => {
  const p = await liveMonthPlant("מפעל יום שלם");
  await raw(`insert into meal_bot_sent (plant_id, kind, ref) values ($1, 'order', '2026-11-30')`, [p.plantId]);
  await raw(`insert into meal_delivery_fees (plant_id, day, portions, fee_nis) values ($1, '2026-11-30', 3, 10)`, [p.plantId]);
  await withLiveMail(async (sink) => {
    await tick(at("16:00", "2026-11-30"));
    await tick(at("17:00", "2026-11-30"));
    assert.equal(reports(sink).length, 1);
    assert.equal((await raw(`select count(*)::int as n from meal_auto_actions where plant_id = $1 and action like 'month_held:%'`, [p.plantId]))[0]!.n, 0);
  });
  const { checkMonthComplete, buildMonthReport } = await import("@/modules/meals/rules/month-report");
  const empty = buildMonthReport({ month: "2026-11", plantName: "x", system: [{ name: "א", day: "2026-11-26" }], manual: [], fees: [] });
  assert.deepEqual(checkMonthComplete(empty, { lastWorkday: "2026-11-30", orders: {}, fees: {}, orderSent: {} }), [], "no orders on the last day: passes");
  const missing = buildMonthReport({ month: "2026-11", plantName: "x", system: [{ name: "א", day: "2026-11-30" }], manual: [], fees: [] });
  assert.deepEqual(
    checkMonthComplete(missing, { lastWorkday: "2026-11-30", orders: { "2026-11-30": 2 }, fees: { "2026-11-30": 10 }, orderSent: { "2026-11-30": true } }).map((x) => x.key),
    ["count:2026-11-30"],
    "the database has 2 orders on 30.11 and the report counted 1: held",
  );
  const shortRange = { ...missing, system: { ...missing.system, to: "2026-11-29" } };
  assert.ok(checkMonthComplete(shortRange, { lastWorkday: "2026-11-30", orders: {}, fees: {}, orderSent: {} }).some((x) => x.key === "range"), "a range that stops before the 30th: held");
});

test("outside the window and with the server switch off nothing runs; the relay without its token answers 503", async () => {
  assert.deepEqual(await tick(at("10:00", "2026-11-28")), [], "Saturday");
  assert.deepEqual(await tick(at("06:30")), [], "before 07:00");
  process.env.MEALS_AUTOMATION_ENABLED = "false";
  try {
    assert.deepEqual(await tick(at("11:00")), []);
  } finally {
    process.env.MEALS_AUTOMATION_ENABLED = "true";
  }
  const saved = process.env.MEALS_WA_RELAY_TOKEN;
  delete process.env.MEALS_WA_RELAY_TOKEN;
  try {
    assert.equal((await relay("jobs", at("10:00"))).status, 503);
  } finally {
    process.env.MEALS_WA_RELAY_TOKEN = saved;
  }
  void getSql;
});

// ───────────── ייבוא ממה שהבוט אסף (הבעלים 26.11: "תוודא שלא נופל המידע שנאסף לבוט הארוחות כל החודש") ─────────────

const FEES_CSV = ["day,portions,delivery_fee_nis", "2026-11-02,8,10", "2026-11-03,12,0", "2026-11-04,6,10", "26/11/2026,9,10"].join("\n");

test("import of the bot's delivery fees: preview first, twice = once, every row marked imported, the month report equals the file's totals", async () => {
  const p = await plant("מפעל ייבוא");
  const imp = await import("@/modules/meals/automation-api");
  await raw(`insert into meal_orders (plant_id, user_id, day, user_name, items) values ($1, 'w1', '2026-11-02', 'יוסי', '[]'::jsonb), ($1, 'w1', '2026-11-03', 'יוסי', '[]'::jsonb)`, [p.plantId]);
  const before = await raw(`select user_id, day::text as day from meal_orders where plant_id = $1 order by day`, [p.plantId]);

  const preview = must(await imp.previewMealsImport({ kind: "fees", text: FEES_CSV } as never));
  assert.deepEqual([preview.add, preview.same, preview.conflicts.length, preview.errors], [4, 0, 0, []]);
  assert.deepEqual(preview.portions, [
    { day: "2026-11-02", file: 8, site: 1 },
    { day: "2026-11-03", file: 12, site: 1 },
    { day: "2026-11-04", file: 6, site: 0 },
    { day: "2026-11-26", file: 9, site: 0 },
  ], "portions in the file against the orders on the site, shown and not written");
  assert.equal((await raw(`select count(*)::int as n from meal_delivery_fees where plant_id = $1`, [p.plantId]))[0]!.n, 0, "the preview writes nothing");
  const done = must(await imp.runMealsImport({ kind: "fees", text: FEES_CSV, fingerprint: preview.fingerprint } as never));
  assert.equal(done.written, 4);
  const again = must(await imp.previewMealsImport({ kind: "fees", text: FEES_CSV } as never));
  assert.deepEqual([again.add, again.same], [0, 4], "the second time everything is already on the site");
  assert.equal(must(await imp.runMealsImport({ kind: "fees", text: FEES_CSV, fingerprint: again.fingerprint } as never)).written, 0);
  const rows = await raw(`select day::text as day, portions, fee_nis, source, imported_by <> '' as by from meal_delivery_fees where plant_id = $1 order by day`, [p.plantId]);
  assert.deepEqual(rows, [
    { day: "2026-11-02", portions: 8, fee_nis: 10, source: "import", by: true },
    { day: "2026-11-03", portions: 12, fee_nis: 0, source: "import", by: true },
    { day: "2026-11-04", portions: 6, fee_nis: 10, source: "import", by: true },
    { day: "2026-11-26", portions: 9, fee_nis: 10, source: "import", by: true },
  ]);
  const { monthView } = await import("@/modules/meals/server/views.server");
  const month = await monthView(await getSql(), p.plantId, "מפעל ייבוא", "2026-11", "2026-11-30");
  assert.deepEqual([month.deliveryFeeDays, month.deliveryFeeTotal], [3, 30], "the file has 3 days at 10 ₪");
  assert.deepEqual(await raw(`select user_id, day::text as day from meal_orders where plant_id = $1 order by day`, [p.plantId]), before, "November's orders are untouched");

  // the automation never overwrites an imported day (26.11 here: 9 portions in the bot's file)
  await raw(`insert into meal_orders (plant_id, user_id, day, user_name, items) values ($1, 'w2', '2026-11-26', 'דנה', '[]'::jsonb)`, [p.plantId]);
  await relayJson("jobs", at("10:50"));
  await raw(`update meal_settings set menu_day = '2026-11-26' where plant_id = $1`, [p.plantId]);
  await tick(at("11:00"));
  const job = (await jobs(p.plantId)).find((j) => j.idem === "order:2026-11-26:pdf")!;
  await relayJson("result", at("11:01"), { method: "POST", body: { id: job.id, ok: true, waMessageId: "dry-run" } });
  assert.deepEqual(await raw(`select portions, fee_nis, source from meal_delivery_fees where plant_id = $1 and day = '2026-11-26'`, [p.plantId]), [{ portions: 9, fee_nis: 10, source: "import" }]);
});

test("a conflict is shown and nothing is overwritten; a file with an error imports nothing; a changed file after the preview is refused", async () => {
  const p = await plant("מפעל התנגשות");
  const imp = await import("@/modules/meals/automation-api");
  await raw(`insert into meal_delivery_fees (plant_id, day, portions, fee_nis) values ($1, '2026-11-03', 3, 10)`, [p.plantId]);
  const preview = must(await imp.previewMealsImport({ kind: "fees", text: FEES_CSV } as never));
  assert.equal(preview.add, 3);
  assert.equal(preview.conflicts.length, 1);
  assert.match(preview.conflicts[0]!, /2026-11-03: בקובץ 0 ₪ \(12 מנות\), באתר 10 ₪ \(3 מנות\) — לא נכתב/);
  must(await imp.runMealsImport({ kind: "fees", text: FEES_CSV, fingerprint: preview.fingerprint } as never));
  assert.deepEqual(await raw(`select portions, fee_nis, source from meal_delivery_fees where plant_id = $1 and day = '2026-11-03'`, [p.plantId]), [{ portions: 3, fee_nis: 10, source: "auto" }], "the site's row stays");

  const bad = "day,portions,delivery_fee_nis\n2026-11-05,4,10\n2026-02-30,4,10\n2026-11-05,4,10";
  const pb = must(await imp.previewMealsImport({ kind: "fees", text: bad } as never));
  assert.equal(pb.errors.length, 2, pb.errors.join(" | "));
  const refused = await imp.runMealsImport({ kind: "fees", text: bad, fingerprint: pb.fingerprint } as never);
  assert.equal(refused.ok, false);
  assert.equal((await raw(`select count(*)::int as n from meal_delivery_fees where plant_id = $1 and day = '2026-11-05'`, [p.plantId]))[0]!.n, 0);
  const changed = await imp.runMealsImport({ kind: "fees", text: `${FEES_CSV}\n2026-11-10,5,10`, fingerprint: preview.fingerprint } as never);
  assert.equal(changed.ok, false, "only the file that was checked is written");
});

test("import of the handwriting index: new dishes are added and marked imported; a dish the site knows differently is a conflict, not a change", async () => {
  const p = await plant("מפעל כתב יד");
  const imp = await import("@/modules/meals/automation-api");
  await raw(`insert into meal_handwriting (plant_id, dish, category, variants, source) values ($1, 'קוסקוס', 'עיקריות', '["כוסכוס"]'::jsonb, 'answer')`, [p.plantId]);
  const file = JSON.stringify({ dishes: [{ dish: "מוקפץ טריאקי", category: "עיקריות", variants: ["מוקפץ אחזוק", "מוקפץ בחזוק"] }, { dish: "קוסקוס", category: "עיקריות", variants: ["קוסקס"] }], unresolved: [{ text: "תב…" }] });
  const preview = must(await imp.previewMealsImport({ kind: "handwriting", text: file } as never));
  assert.deepEqual([preview.add, preview.same, preview.conflicts.length], [1, 0, 1]);
  must(await imp.runMealsImport({ kind: "handwriting", text: file, fingerprint: preview.fingerprint } as never));
  const rows = await raw(`select dish, variants, source from meal_handwriting where plant_id = $1 order by dish`, [p.plantId]);
  assert.deepEqual(rows, [
    { dish: "מוקפץ טריאקי", variants: ["מוקפץ אחזוק", "מוקפץ בחזוק"], source: "import" },
    { dish: "קוסקוס", variants: ["כוסכוס"], source: "answer" },
  ]);
});

// הקבצים שבוט הארוחות שלח (26.11 12:32): דמי המשלוח כמו שהם; מאינדקס כתב היד — קטע עם מה שהופיע בקובץ האמיתי
// (מנה שנרשמה פעמיים, note, צורות ארוכות, שורה לא פתורה), ומנה מהרשימה ההתחלתית שכבר באתר
const BOT_FEES = `day,portions,delivery_fee_nis
2026-11-12,11,0
2026-11-15,8,10
2026-11-16,6,10
2026-11-17,4,10
2026-11-18,8,10
2026-11-19,8,10
2026-11-22,7,10
2026-11-23,10,0
2026-11-24,10,0
2026-11-25,7,10
2026-11-26,6,10`;
const BOT_INDEX = JSON.stringify({
  about: "אינדקס זיהוי כתב היד",
  entries: [
    { dish: "קוסקוס", category: "תוספות", variants: ["קוסקוט", "קוסקו"], seen: "2026-11-22", note: "אם שורה בתוספות דומה לקוסקוס – זה קוסקוס, לא לשאול." },
    { dish: "חציל מטוגן", category: "תוספות", variants: ["תביל מטוגן / חביל מטוגן – ה-צ נראית כמו ב, ה-ח כמו ת"], seen: "2026-11-25" },
    { dish: "חציל מטוגן", category: "תוספות", variants: ["חביל מאגן – ה-צ כמו ב, 'מטוגן' מכווץ"], seen: "2026-11-26" },
    { dish: "מוקפץ טריאקי", category: "עיקריות", variants: ["מוקפץ אחזוק", "מוקפץ בחזוק", "מוקפץ טריאק"], context: "בא אחרי מוקפץ צ'ילי מתוק ולפני מפרום" },
  ],
  unresolved: [{ seen: "2026-11-19", category: "תוספות", looks_like: "מתחיל ב'תב…'" }],
});

test("the bot's real files: the fees import as sent (8 days × 10 ₪ = 80 ₪ in the month report); the index merges a dish written twice, keeps the notes, and replaces only the starter list", async () => {
  const p = await plant("מפעל קבצי הבוט");
  const imp = await import("@/modules/meals/automation-api");
  const fees = must(await imp.previewMealsImport({ kind: "fees", text: BOT_FEES } as never));
  assert.deepEqual([fees.add, fees.conflicts.length, fees.errors, fees.warnings], [11, 0, [], []], "every row matches the rule: no warning");
  must(await imp.runMealsImport({ kind: "fees", text: BOT_FEES, fingerprint: fees.fingerprint } as never));
  const { monthView } = await import("@/modules/meals/server/views.server");
  const month = await monthView(await getSql(), p.plantId, "מפעל קבצי הבוט", "2026-11", "2026-11-30");
  assert.deepEqual([month.deliveryFeeDays, month.deliveryFeeTotal], [8, 80]);
  assert.match(month.body, /דמי משלוח: 8 ימים × 10 ₪ = 80 ₪/);

  // the starter list is already on the site (the automation ran once): the bot's index replaces it; an answer the site recorded stays
  await raw(`insert into meal_handwriting (plant_id, dish, category, variants, source) values ($1, 'קוסקוס', 'עיקריות', '[]'::jsonb, 'seed'), ($1, 'מוקפץ טריאקי', 'עיקריות', '["מוקפץ אחזוק"]'::jsonb, 'answer')`, [p.plantId]);
  const index = must(await imp.previewMealsImport({ kind: "handwriting", text: BOT_INDEX } as never));
  assert.equal(index.errors.length, 0, index.errors.join(" | "));
  assert.deepEqual([index.add, index.same, index.conflicts.length], [2, 0, 1], "קוסקוס replaces the starter list, חציל מטוגן is new, מוקפץ טריאקי differs from the site's answer");
  assert.ok(index.warnings.some((w) => /חציל מטוגן מופיעה בקובץ יותר מפעם אחת/.test(w)));
  assert.ok(index.warnings.some((w) => /1 שורות שלא נפתרו/.test(w)));
  must(await imp.runMealsImport({ kind: "handwriting", text: BOT_INDEX, fingerprint: index.fingerprint } as never));
  const rows = await raw(`select dish, category, variants, context, source from meal_handwriting where plant_id = $1 order by dish`, [p.plantId]) as { dish: string; category: string; variants: string[]; context: string; source: string }[];
  const by = new Map(rows.map((r) => [r.dish, r]));
  assert.deepEqual([by.get("קוסקוס")!.category, by.get("קוסקוס")!.source], ["תוספות", "import"]);
  assert.match(by.get("קוסקוס")!.context, /לא לשאול/);
  assert.equal(by.get("חציל מטוגן")!.variants.length, 2, "both days' forms, one dish");
  assert.ok(by.get("חציל מטוגן")!.variants.some((v) => v.includes("ה-צ נראית כמו ב, ה-ח כמו ת")), "the long form is kept whole");
  assert.deepEqual([by.get("מוקפץ טריאקי")!.variants, by.get("מוקפץ טריאקי")!.source], [["מוקפץ אחזוק"], "answer"], "the site's own answer is not overwritten");
});

test("a plant with no recipients for the month report (plant_profile, migration 0351): the complete report goes to no one, the owner hears once, and it goes out once a list is set", async () => {
  const p = await liveMonthPlant("מפעל בלי נמענים", []);
  await raw(`delete from meal_orders where plant_id = $1 and day = '2026-11-30'`, [p.plantId]);
  await withLiveMail(async (sink) => {
    await tick(at("16:00", "2026-11-30"));
    await tick(at("16:05", "2026-11-30"));
    assert.equal(reports(sink).length, 0, "no recipients: before 0351 it went to the reference plant's four addresses");
    assert.equal((await raw(`select count(*)::int as n from meal_bot_sent where plant_id = $1 and kind = 'month'`, [p.plantId]))[0]!.n, 0);
    const notices = sink.filter((m) => /לא הוגדרו נמענים לדוח/.test(m.text));
    assert.equal(notices.length, 1, "the owner is told once");
    await raw(`insert into plant_profile (plant_id, recipients) values ($1, $2::jsonb)`, [p.plantId, JSON.stringify({ meals_month: ["books@plant.test"] })]);
    await tick(at("16:10", "2026-11-30"));
    assert.equal(reports(sink).length, 1);
    assert.deepEqual(reports(sink)[0]!.to, ["books@plant.test"]);
  });
});
