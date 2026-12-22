// הזמנת הצהריים בפקס דרך סוכן ההדפסה ו"משרד ב" (בעלים 15.11.2026): הבוט מבקש, העבודה נכנסת לתור, פקס אחד ליום,
// עד 3 ניסיונות כל 3 דקות, פקס שנתקע לא נשלח שוב לבד, בדיקה בלי שליחה ובדיקת מדפסת, רק א'–ה' וכשיש הזמנה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as meals from "@/modules/meals/api";
import { createPrintAgent } from "@/lib/mes/print-agent";
import { handlePrintAgent } from "@/lib/mes/print-agent.server";
import { handleMealsBot } from "@/modules/meals/server/bot.server";
import { DEFAULT_FAX_PJL, dialNumber, nextAttempt, pjlLines } from "@/modules/meals/rules/fax";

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

/** יום הזמנה קבוע (שני 16.11.2026), כדי שהבדיקה לא תלויה ביום שבו היא רצה */
const DAY = "2026-11-16";

const agentCall = async (token: string, action: string, body: object = {}) =>
  (await handlePrintAgent(
    new Request(`http://x/api/print-agent/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }),
    action,
  ).then((r) => r.json())) as any;

async function bot(key: string, method: "GET" | "POST", action: string, body?: unknown, query = "") {
  const res = await handleMealsBot(
    new Request(`http://local/api/meals-bot/${action}${query}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }),
    action,
  );
  return { status: res.status, body: (await res.json()) as any };
}

async function plant(name: string) {
  const uid = `fx-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  // ארוחות הוא מודול (src/modules/registry.ts): מפעל חדש מתחיל בלעדיו, והבעלים מדליק
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'meals', true) on conflict do nothing`, [p.plantId]);
  const printerId = crypto.randomUUID();
  await raw(`insert into printers (id, plant_id, name, queue_name, location, paper) values ($1, $2, 'משרד ב', '10.20.30.50', 'משרד ב', 'a4')`, [printerId, p.plantId]);
  const agent = must(await createPrintAgent({ data: "GOLD-SERVER" } as never));
  await agentCall(agent.token, "hello", { computer: "GOLD-SERVER", version: "1.2.0", printers: [] });
  const { key } = must(await meals.createMealBotKey());
  const order = async (name: string) => {
    await raw(`insert into meal_orders (plant_id, user_id, day, user_name, items) values ($1, $2, $3::date, $4, '[{"id":"a","name":"עוף בדבש","category":"עיקריות"}]'::jsonb)`, [p.plantId, `u-${crypto.randomUUID().slice(0, 6)}`, DAY, name]);
  };
  return { owner: uid, plantId: p.plantId, printerId, agent: agent.token, key, order };
}

test("rules: the dialled number and the one Lexmark fax line (15.11: a raw PDF printed as gibberish; LFAX RESOLUTION doesn't exist)", () => {
  assert.equal(dialNumber("", "09-555-0012"), "095550012");
  assert.equal(dialNumber("0", "095550012"), "0098908343");
  assert.equal(dialNumber("", "123"), "", "too short");
  assert.equal(DEFAULT_FAX_PJL, '@PJL LFAX PHONENUMBER="{number}"');
  assert.deepEqual(pjlLines("", "095550012", "t"), ['@PJL LFAX PHONENUMBER="095550012"']);
  // תבנית מותאמת: רק שורות PJL, ואף פעם לא החלפת שפה או סוף עבודה — את אלה כותב הדרייבר
  assert.deepEqual(
    pjlLines('garbage\n@PJL LFAX PHONENUMBER="{number}" STATIONID="{title}"\n@PJL ENTER LANGUAGE=PDF\n@PJL EOJ', "1", 'gold "x"'),
    ["@PJL LFAX PHONENUMBER=\"1\" STATIONID=\"gold 'x'\""],
  );
  const t0 = new Date("2026-11-16T08:00:00Z");
  assert.deepEqual(nextAttempt(1, t0), { retry: true, at: new Date("2026-11-16T08:03:00Z") });
  assert.deepEqual(nextAttempt(3, t0), { retry: false });
});

test("the bot asks for the fax: refused while off, then one fax per day (resend on request), Sun–Thu only, only with orders", async () => {
  const p = await plant("מפעל פקס א");
  let r = await bot(p.key, "POST", "fax", { date: DAY });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /כבויה/);
  asUser(p.owner);
  fails(await meals.saveMealFax({ enabled: true, number: "", prefix: "", printerId: "", pjl: "", mode: "pcl" }), /חסר מספר/);
  fails(await meals.saveMealFax({ enabled: true, number: "095550012", prefix: "x", printerId: "", pjl: "", mode: "pcl" }), /קידומת/);
  const view = must(await meals.saveMealFax({ enabled: true, number: "095550012", prefix: "", printerId: "", pjl: "", mode: "pcl" }));
  assert.equal(view.agentOnline, true);
  r = await bot(p.key, "POST", "fax", { date: DAY });
  assert.equal(r.status, 409, "no orders that day");
  assert.match(r.body.error, /אין הזמנות/);
  assert.equal((await bot(p.key, "POST", "fax", { date: "2026-11-20" })).status, 409, "Friday");
  await p.order("מתן");
  await p.order("יוסי לקוח");
  r = await bot(p.key, "POST", "fax", { date: DAY });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.duplicate, false);
  assert.equal(r.body.status, "queued");
  assert.equal(r.body.queued.number, "095550012");
  assert.equal(r.body.queued.pages, 1);
  // שוב — אותו פקס, בלי עבודה שנייה
  const again = await bot(p.key, "POST", "fax", { date: DAY });
  assert.equal(again.body.duplicate, true);
  const jobs = await raw(`select format, target, payload from print_jobs where plant_id = $1 and format = 'fax'`, [p.plantId]);
  assert.equal(jobs.length, 1);
  const job = jobs[0] as any;
  assert.equal(job.target, "10.20.30.50", "משרד ב");
  // הסוכן (1.3.0) מקבל PDF ושורת פקס בנפרד — לא זרם גולמי שהמדפסת תדפיס כטקסט
  const payload = JSON.parse(job.payload);
  assert.equal(payload.stream, undefined);
  assert.equal(Buffer.from(payload.pdf, "base64").subarray(0, 5).toString(), "%PDF-");
  assert.deepEqual(payload.pjl, ['@PJL LFAX PHONENUMBER="095550012"']);
  // 15.11, בדיקה שנייה: דרך הדרייבר יצא PCL XL והמדפסת הדפיסה במקום לשלוח — ברירת המחדל היא PCL 5 שהסוכן בונה
  assert.equal(payload.mode, "pcl");
  // PostScript (סוכן 1.5.0) — לפי מדריך הפקס של Lexmark ל־MX410
  must(await meals.saveMealFax({ enabled: true, number: "095550012", prefix: "", printerId: "", pjl: "", mode: "ps" }));
  assert.equal(must(await meals.mealFax()).mode, "ps");
  await bot(p.key, "POST", "fax", { date: DAY, resend: true });
  const psJob = (await raw(`select payload from print_jobs where plant_id = $1 and format = 'fax' order by created_at desc limit 1`, [p.plantId]))[0] as any;
  assert.equal(JSON.parse(psJob.payload).mode, "ps");
  // אפשר לחזור לדרך הדרייבר מההגדרות
  must(await meals.saveMealFax({ enabled: true, number: "095550012", prefix: "", printerId: "", pjl: "", mode: "driver" }));
  assert.equal(must(await meals.mealFax()).mode, "driver");
  // 15.11 ערב (סוכן 1.6.0): דרך הדרייבר — לתור הפקס של Lexmark ב־Windows, לא למשרד איש ה־IT לשעבר (PCL XL — הודפס במקום פקס)
  await bot(p.key, "POST", "fax", { date: DAY, resend: true });
  const drvJob = (await raw(`select target, payload from print_jobs where plant_id = $1 and format = 'fax' order by created_at desc limit 1`, [p.plantId]))[0] as any;
  assert.equal(drvJob.target, "win:Lexmark Universal Fax");
  assert.equal(JSON.parse(drvJob.payload).mode, "driver");
  assert.equal(JSON.parse(drvJob.payload).number, "095550012", "the agent swaps this number into the driver's LFAX line");
  // בדיקת מדפסת נשארת במדפסת שנבחרה
  must(await meals.sendMealFax({ kind: "probe" }));
  const probe = (await raw(`select target from print_jobs where plant_id = $1 and format = 'fax-probe'`, [p.plantId]))[0] as any;
  assert.equal(probe.target, "10.20.30.50");
  must(await meals.saveMealFax({ enabled: true, number: "095550012", prefix: "", printerId: "", pjl: "", mode: "pcl" }));
  // שליחה חוזרת / מתוקנת מבוקשת במפורש
  const resend = await bot(p.key, "POST", "fax", { date: DAY, corrected: true });
  assert.equal(resend.body.duplicate, false);
  assert.equal((await raw(`select count(*)::int as n from print_jobs where plant_id = $1 and format = 'fax'`, [p.plantId]))[0]!.n, 4);
  // מצב
  const status = await bot(p.key, "GET", "fax", undefined, `?date=${DAY}`);
  assert.equal(status.body.enabled, true);
  assert.equal(status.body.agentOnline, true);
  assert.equal(status.body.log.length, 4, "the probe is logged on today, not on DAY");
});

test("the agent sends the fax; a failure retries 3 minutes later, up to 3 attempts; a stuck fax is never resent by itself", async () => {
  const p = await plant("מפעל פקס ב");
  asUser(p.owner);
  must(await meals.saveMealFax({ enabled: true, number: "095550012", prefix: "", printerId: "", pjl: "", mode: "pcl" }));
  await p.order("מתן");
  await bot(p.key, "POST", "fax", { date: DAY });
  // ניסיון 1: הסוכן לוקח ונכשל (הקו תפוס / המדפסת לא עונה)
  let job = (await agentCall(p.agent, "jobs")).job;
  assert.equal(job.format, "fax");
  await agentCall(p.agent, "result", { id: job.id, ok: false, error: "אין חיבור למדפסת" });
  let status = (await bot(p.key, "GET", "fax", undefined, `?date=${DAY}`)).body;
  assert.equal(status.status, "queued");
  assert.equal(status.attempts, 2);
  assert.match(status.error, /ניסיון 1/);
  assert.equal((await agentCall(p.agent, "jobs")).job, null, "the retry waits 3 minutes");
  // עוברות 3 דקות
  await raw(`update print_jobs set not_before = now() - interval '1 second' where plant_id = $1 and status = 'queued'`, [p.plantId]);
  job = (await agentCall(p.agent, "jobs")).job;
  await agentCall(p.agent, "result", { id: job.id, ok: false, error: "busy" });
  await raw(`update print_jobs set not_before = now() - interval '1 second' where plant_id = $1 and status = 'queued'`, [p.plantId]);
  job = (await agentCall(p.agent, "jobs")).job;
  await agentCall(p.agent, "result", { id: job.id, ok: false, error: "no answer" });
  status = (await bot(p.key, "GET", "fax", undefined, `?date=${DAY}`)).body;
  assert.equal(status.status, "failed", "after the third attempt — final");
  assert.equal(status.attempts, 3);
  assert.equal((await agentCall(p.agent, "jobs")).job, null, "no fourth attempt");

  // הצלחה: נשלח למדפסת
  await bot(p.key, "POST", "fax", { date: DAY, resend: true });
  job = (await agentCall(p.agent, "jobs")).job;
  await agentCall(p.agent, "result", { id: job.id, ok: true, status: "sent_to_printer", detail: "נשלח למדפסת 10.20.30.50" });
  status = (await bot(p.key, "GET", "fax", undefined, `?date=${DAY}`)).body;
  assert.equal(status.status, "sent_to_printer");

  // פקס שנלקח ולא דווח (הסוכן נפל באמצע): אחרי 5 דקות — נכשל "לא ידוע", ולא חוזר לתור
  await bot(p.key, "POST", "fax", { date: DAY, resend: true });
  job = (await agentCall(p.agent, "jobs")).job;
  await raw(`update print_jobs set claimed_at = now() - interval '6 minutes' where id = $1`, [job.id]);
  await agentCall(p.agent, "hello", { computer: "GOLD-SERVER", version: "1.2.0", printers: [] });
  assert.equal((await agentCall(p.agent, "jobs")).job, null, "not sent again by itself");
  status = (await bot(p.key, "GET", "fax", undefined, `?date=${DAY}`)).body;
  assert.match(status.log[0].error, /לא ידוע אם הפקס נשלח/);

  // gold-server כבוי: העבודה פגה אחרי הזמן שלה, והבוט רואה את זה
  await bot(p.key, "POST", "fax", { date: DAY, resend: true });
  await raw(`update print_jobs set expires_at = now() - interval '1 second' where plant_id = $1 and status = 'queued'`, [p.plantId]);
  await agentCall(p.agent, "hello", { computer: "GOLD-SERVER", version: "1.2.0", printers: [] });
  status = (await bot(p.key, "GET", "fax", undefined, `?date=${DAY}`)).body;
  assert.match(status.log[0].error, /לא היה מחובר/);
  // ועבודת הדפסה רגילה לא הושפעה: פג תוקף אחרי 15 דקות כמו קודם
  const plain = crypto.randomUUID();
  await raw(`insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, target, format, payload) values ($1, $2, $3, 'pack', 1, 'queued', 't', '10.20.30.50', 'raw', 'eA==')`, [plain, p.plantId, p.printerId]);
  assert.equal((await agentCall(p.agent, "jobs")).job.id, plain);
});

test("tests from the screen: dry run, a test fax to the office, the printer check — admin only; none counts as today's fax", async () => {
  const p = await plant("מפעל פקס ג");
  const uid = `fp-${crypto.randomUUID().slice(0, 6)}`;
  asUser(p.owner);
  must(await api.createOperator({ name: "מנהל ייצור", email: `${uid}@t.test`, password: "12345678", role: "manager", roles: ["production"] as never }));
  await p.order("מתן");
  // בדיקה עובדת גם כשהפקס כבוי
  let view = must(await meals.sendMealFax({ kind: "test", number: "095550002", dryRun: true }));
  assert.deepEqual([view.log[0]!.kind, view.log[0]!.number, view.log[0]!.dryRun], ["test", "095550002", true]);
  let job = (await agentCall(p.agent, "jobs")).job;
  assert.equal(JSON.parse(job.payload).dryRun, true);
  await agentCall(p.agent, "result", { id: job.id, ok: true, status: "dry_run", detail: "נשמר: fax-dryrun.prn" });
  view = must(await meals.mealFax());
  assert.equal(view.log[0]!.status, "dry_run");
  // בדיקת המדפסת: הסוכן מחזיר את דפי הניהול
  view = must(await meals.sendMealFax({ kind: "probe" }));
  job = (await agentCall(p.agent, "jobs")).job;
  assert.equal(job.format, "fax-probe");
  assert.ok(JSON.parse(job.payload).paths.length > 2);
  await agentCall(p.agent, "result", { id: job.id, ok: true, status: "probe", detail: '{"ip":"10.20.30.50","pages":[{"path":"/","status":200,"text":"Lexmark MX410de"}]}' });
  view = must(await meals.mealFax());
  assert.match(view.log[0]!.detail, /MX410de/);
  // בדיקות לא נחשבות כפקס של היום
  must(await meals.saveMealFax({ enabled: true, number: "095550012", prefix: "", printerId: "", pjl: "", mode: "pcl" }));
  const r = await bot(p.key, "POST", "fax", { date: DAY });
  assert.equal(r.body.duplicate, false);
  // מנהל ייצור לא רואה ולא שולח
  const prod = ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.email = $1`, [`${uid}@t.test`]))[0] as any).user_id;
  asUser(prod);
  fails(await meals.mealFax(), /תפקיד/);
  fails(await meals.sendMealFax({ kind: "order", resend: true }), /תפקיד/);
});

test("the fax PDF carries the bot line on top; the restaurant's own PDF doesn't", async () => {
  const { restaurantPdf, FAX_BANNER } = await import("@/modules/meals/server/pdf.server");
  const orders = [{ userId: "u", name: "מתן", items: [{ id: "a", name: "עוף בדבש", category: "עיקריות" }], note: "", updatedAt: "" }];
  const withBanner = Buffer.from(await restaurantPdf({ plantName: "אות הזהב", day: DAY, orders, banner: true }));
  const plain = Buffer.from(await restaurantPdf({ plantName: "אות הזהב", day: DAY, orders }));
  assert.equal(FAX_BANNER, "נשלח אוטומטית ממערכת Gold Flow – אות הזהב");
  assert.ok(withBanner.length > plain.length, "the banner adds text and the robot");
  const { execFileSync } = await import("node:child_process");
  const fs = await import("node:fs");
  const tmp = `${process.env.TMPDIR ?? "/tmp"}/fax-${crypto.randomUUID()}.pdf`;
  try {
    fs.writeFileSync(tmp, withBanner);
    const text = execFileSync("pdftotext", ["-layout", tmp, "-"]).toString();
    assert.ok(text.includes("נשלח אוטומטית ממערכת"), "the banner text is in the fax");
    assert.ok(text.includes("Gold Flow"));
  } catch (e) {
    if ((e as { code?: string }).code !== "ENOENT") throw e;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
});

test("driver mode (agent 1.6.1, 15.11 evening): the fax waits for an agent that reports the Lexmark fax queue — the dry run sat in the queue because 1.6.0 hid every queue named Fax", async () => {
  const p = await plant("מפעל פקס דרייבר");
  asUser(p.owner);
  must(await meals.saveMealFax({ enabled: false, number: "", prefix: "", printerId: "", pjl: "", mode: "driver" }));
  await p.order("מתן");
  must(await meals.sendMealFax({ kind: "test", number: "095550002", dryRun: true }));
  // סוכן שלא מדווח על התור (1.6.0, או הגיבוי בלי הדרייבר) — לא לוקח
  assert.equal((await agentCall(p.agent, "jobs")).job, null);
  await agentCall(p.agent, "hello", { computer: "GOLD-SERVER", version: "1.6.1", printers: [{ target: "win:Lexmark Universal Fax", name: "Lexmark Universal Fax (פקס למסעדה — לא לשילוט)", model: "Lexmark Universal Fax", kind: "windows", faxQueue: true }] });
  const job = (await agentCall(p.agent, "jobs")).job;
  assert.equal(job.format, "fax");
  assert.equal(job.target, "win:Lexmark Universal Fax");
  assert.equal(JSON.parse(job.payload).dryRun, true);
  // תור הפקס לא נכנס לרשימת המדפסות של המפעל (לא לשילוט)
  assert.equal((await raw(`select count(*)::int as n from printers where plant_id = $1 and queue_name = 'win:Lexmark Universal Fax'`, [p.plantId]))[0]!.n, 0);
});
