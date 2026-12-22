// מפעלי ניסיון לקונים מבחוץ (משתמש, 20.10.2026): הדלת → המכונות → "Price a pack" / "Open an order", המספרים מ־calcQuote
// והמחירון, 8 קריאות (לא 8 פקעות), נעילה לקריאה אחרי 30 יום, ולוח Trial plants עם "ליד חם" רק כשהקובץ שלו וגם שמר הצעה
// אחרי שינוי או אישר הזמנה. למפעל ניסיון אין מייל, מדפסת או מערכת ישנה, ו"שכחתי סיסמה" לא מגיע למנהלי אות הזהב.
import * as legacyApi from "./legacy-api.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, control } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as quotes from "@/lib/mes/quote-api";
import { emptyQuote, type QuoteInput } from "@/lib/mes/quote";
import { parseRules } from "@/lib/mes/quote-rules";
import { requireMember, TRIAL_CLOSED } from "@/lib/mes/api/core";
import { defaultMachines, hotLead, openingQuote, priceTrial, quoteChanged, readMachines, SHEETS, TRIAL_READINGS } from "@/modules/trial_demo/rules/trial";
import { trialText } from "@/modules/trial_demo/rules/trial-text";
import { canOpen } from "@/lib/mes/rules/roles";
import { setMailSender, sendPlantMail, type OutMail } from "@/lib/mes/mail/send.server";
import { sealSecret } from "@/lib/mes/mail/secret.server";
import { sendRecoveryRequest } from "@/lib/mes/mail/recovery.server";
import { nightlySnapshot, regularPlantIds } from "@/lib/mes/control-api";
import { orderPrompt } from "@/lib/mes/scan-read";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const id8 = () => crypto.randomUUID().slice(0, 8);
const en = trialText("en");
const names = { customer: en.exampleCustomer, description: en.examplePack };

/** בעלים של מפעל רגיל: אות הזהב, מפעל הבית — נפתח פעם אחת בקובץ (המפעל הרגיל הראשון; רק הבעלים שלו רואה את לוח Trial plants) */
let home: Promise<{ userId: string; plantId: string }> | null = null;
async function goldLetter(): Promise<{ userId: string; plantId: string }> {
  home ??= openGoldLetter();
  const gl = await home;
  asUser(gl.userId);
  return gl;
}

async function openGoldLetter(): Promise<{ userId: string; plantId: string }> {
  const userId = `gl-${id8()}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'תם', $2, true)`, [userId, `${userId}@gold.test`]);
  asUser(userId);
  const p = must(await api.bootstrap({ plantName: "אות הזהב" }));
  return { userId, plantId: p.plantId };
}

/** הדלת: פתיחת מפעל ניסיון. מחזיר את המשתמש והמפעל, ונכנס כקונה. המייל מאושר (8 הקריאות פתוחות) — אישור דרך הקישור
 *  עצמו נבדק ב־trial-launch.test.ts */
async function openTrial(over: Record<string, unknown> = {}): Promise<{ userId: string; plantId: string; email: string }> {
  asUser("");
  const email = `buyer-${id8()}@outside.test`;
  const started = must(await api.startTrial({ name: "Dana Buyer", email, password: "buyer-pass-1", plantName: "Dana Packaging", country: "Cyprus", demoAck: true, lang: "en", ...over }));
  const userId = ((await raw(`select user_id from trial_plants where plant_id = $1`, [started.plantId]))[0] as { user_id: string }).user_id;
  await raw(`update trial_plants set email_verified_at = now(), verify_hash = '' where plant_id = $1`, [started.plantId]);
  asUser(userId);
  return { userId, plantId: started.plantId, email };
}

/** תמונה "אמיתית" (סימני JPEG) — הקורא שולח אותה ל־AI */
const FAKE_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("x".repeat(192)), Buffer.from([0xff, 0xd9])]);

/** קריאת קובץ דרך readOrderStream (הקורא של המערכת), עד הסוף. מחזיר את האירועים */
async function readThrough(kind: "pack" | "order"): Promise<{ type: string; fileId?: string; used?: number; limit?: number; pulled?: unknown; message?: string }[]> {
  const res = (await api.readOrderStream({ name: "photo.jpg", mime: "image/jpeg", data: FAKE_JPEG.toString("base64"), kind })) as unknown as Response;
  return (await res.text())
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

/** AI מדומה (xAI בזרימה) שקורא הזמנה: לקוח, מספר הזמנה ושורה אחת. seen — גוף כל בקשה (ההנחיה שנשלחה) */
function withFakeAi<T>(reply: Record<string, unknown>, fn: () => Promise<T>, seen: string[] = []): Promise<T> {
  const body = JSON.stringify(reply);
  const realFetch = globalThis.fetch;
  const savedKey = process.env.XAI_API_KEY;
  process.env.XAI_API_KEY = "test-key";
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    seen.push(String(init?.body ?? ""));
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: body } }] })}\n\n`));
        controller.enqueue(enc.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    return new Response(stream, { status: 200 });
  }) as typeof fetch;
  return fn().finally(() => {
    globalThis.fetch = realFetch;
    if (savedKey === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = savedKey;
  });
}

test("the door: name, email, password, plant, country and the demo box open a new plant (not PLANT_SIGNUP, not Gold Letter); an existing email is refused", async () => {
  const gl = await goldLetter();
  const saved = process.env.PLANT_SIGNUP;
  delete process.env.PLANT_SIGNUP;
  try {
    asUser("");
    const base = { name: "Dana Buyer", email: `door-${id8()}@outside.test`, password: "buyer-pass-1", plantName: "Dana Packaging", country: "Cyprus", demoAck: true, lang: "en" };
    const fails: [Record<string, unknown>, string][] = [
      [{ name: "" }, en.needName],
      [{ email: "not-an-email" }, en.needEmail],
      [{ password: "short" }, en.shortPassword],
      [{ plantName: "" }, en.needPlant],
      [{ country: "" }, en.needCountry],
      [{ demoAck: false }, en.needAck],
      [{ website: "http://spam" }, en.tryAgain],
      [{ email: `${gl.userId}@gold.test` }, en.emailTaken],
    ];
    for (const [over, message] of fails) {
      const res = (await api.startTrial({ ...base, ...over })) as R<unknown>;
      assert.equal(res.ok, false, JSON.stringify(over));
      assert.equal((res as { error: string }).error, message);
    }
    // בעברית — ההודעות בעברית
    const he = (await api.startTrial({ ...base, demoAck: false, lang: "he" })) as R<unknown>;
    assert.equal((he as { error: string }).error, trialText("he").needAck);
    // אות הזהב לא נגעה: המשתמש שלה לא קיבל חשבון או מפעל נוסף
    assert.equal(((await raw(`select count(*)::int as n from members where user_id = $1`, [gl.userId]))[0] as { n: number }).n, 1);

    const started = must(await api.startTrial(base));
    const row = (await raw(`select * from trial_plants where plant_id = $1`, [started.plantId]))[0] as Record<string, unknown>;
    assert.match(String(row.user_id), /^trial-/);
    assert.equal(row.country, "Cyprus");
    assert.equal(row.demo_ack, true);
    assert.equal(row.readings, 0);
    assert.equal(row.reading_limit, TRIAL_READINGS);
    const days = (new Date(String(row.locks_at)).getTime() - Date.now()) / 86_400_000;
    assert.ok(days > 29.9 && days <= 30, `locks after 30 days (${days})`);
    assert.deepEqual(readMachines(row.machines), defaultMachines(), "one machine card lit in advance");
    assert.equal(defaultMachines()[0]!.on, true);
    const member = (await raw(`select role, roles, gets_recovery, can_approve_mail from members where user_id = $1 and plant_id = $2`, [row.user_id, started.plantId]))[0];
    assert.deepEqual(member, { role: "manager", roles: "owner", gets_recovery: false, can_approve_mail: false });
    assert.equal(((await raw(`select name from plants where id = $1`, [started.plantId]))[0] as { name: string }).name, "Dana Packaging");
    // נכנס עם המייל והסיסמה (better-auth): חשבון credential
    assert.equal(((await raw(`select count(*)::int as n from account where "userId" = $1 and "providerId" = 'credential'`, [row.user_id]))[0] as { n: number }).n, 1);
    // פתיחת מפעל רגילה עדיין סגורה לזר (PLANT_SIGNUP לא פתוח)
    const stranger = `st-${id8()}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'זר', $2, true)`, [stranger, `${stranger}@gmail.com`]);
    asUser(stranger);
    assert.equal(((await api.bootstrap({ plantName: "מפעל של מישהו" })) as R<unknown>).ok, false);
    // הקונה נכנס: הפרופיל הוא של המפעל שלו, מסומן ניסיון, ואף מסך של המערכת לא נפתח לו
    asUser(String(row.user_id));
    const profile = must(await api.bootstrap({ plantName: "" }));
    assert.equal(profile.plantId, started.plantId);
    assert.ok(profile.trial && !profile.trial.locked);
    for (const path of ["/", "/floor", "/order", "/quote", "/manage", "/trial-plants"]) assert.equal(canOpen(profile, path), false, path);
  } finally {
    process.env.PLANT_SIGNUP = saved;
  }
});

test("machines and Price a pack: half / full sheet stored in cm (50×70 / 70×100), the number is calcQuote with the price list on the buyer's sheet, a foreign sheet is moved to theirs", async () => {
  await openTrial();
  // עד 4 מכונות; כבויות כולן — הראשונה נדלקת; שם לא חובה
  const many = Array.from({ length: 6 }, (_, i) => ({ name: i === 0 ? "KBA" : "", sheet: i % 2 ? "half" : "full", on: false }));
  const machines = must(await api.saveTrialMachines({ machines: many })).machines;
  assert.equal(machines.length, 4);
  assert.deepEqual(machines.map((m) => m.on), [true, false, false, false]);
  assert.equal(machines[0]!.name, "KBA");
  must(await api.saveTrialMachines({ machines: [{ name: "Half press", sheet: "half", on: true }] }));
  const state = must(await api.trialState());
  assert.deepEqual(state.machines, [{ id: "m1", name: "Half press", sheet: "half", on: true }]);
  assert.deepEqual(SHEETS.half, { w: 50, l: 70, mm: "500×700" });
  assert.deepEqual(SHEETS.full, { w: 70, l: 100, mm: "700×1000" });
  // הדוגמה על חצי גיליון: 50×70 ס״מ
  const opening = openingQuote(state.machines[0]!, null, names);
  assert.deepEqual([opening.sheetW, opening.sheetL], [50, 70]);
  // המחיר: calcQuote עם המחירון של המפעל (מפעל ניסיון — תעריפי הפתיחה) ומרווח
  const book = parseRules(null);
  assert.deepEqual(JSON.parse(JSON.stringify(state.book)), JSON.parse(JSON.stringify(book)), "the trial plant prices with the price list");
  const changedInput: QuoteInput = { ...opening, tiers: [4000], qty: 4000 };
  const saved = must(await api.saveTrialQuote({ input: changedInput, fileId: "", machineId: "m1" }));
  const row = (await raw(`select payload, total, unit_price from quotes where quote_no = $1 and plant_id = (select plant_id from members where user_id = $2)`, [saved.quoteNo, control.userId]))[0] as { payload: string; total: number; unit_price: number };
  const expected = priceTrial(changedInput, book);
  assert.equal(Number(row.total), expected.calc.total);
  assert.equal(Number(row.unit_price), expected.calc.unit);
  assert.ok(expected.calc.unit > 0 && expected.calc.unit > expected.calc.tiers[0]!.unitCost, "price = cost + margin");
  // גיליון אחר (72×102) — עובר לגיליון של המכונה שלו
  const foreign = must(await api.saveTrialQuote({ input: { ...opening, sheetW: 72, sheetL: 102 }, fileId: "", machineId: "m1" }));
  const payload = JSON.parse(((await raw(`select payload from quotes where quote_no = $1`, [foreign.quoteNo]))[0] as { payload: string }).payload) as QuoteInput;
  assert.deepEqual([payload.sheetW, payload.sheetL], [50, 70]);
  // גיליון מלא יקר יותר בנייר לגיליון מחצי — המספר תלוי במכונה
  const full = openingQuote({ id: "m1", name: "", sheet: "full", on: true }, null, names);
  assert.ok(priceTrial(full, book).calc.sheetCost > priceTrial(opening, book).calc.sheetCost);
  const after = must(await api.trialState());
  assert.equal(after.quotes.length, 2);
  assert.deepEqual(after.quotes[0]!.machine, { name: "Half press", n: 1, sheet: "half" });
});

test("8 readings, not 8 job tickets: every call to the reader counts (also a failed one), the 9th is refused; job tickets don't count", async () => {
  await openTrial();
  // 3 פקעות לפני הקריאות — לא נספרות
  must(await api.confirmTrialOrder({ customer: "C", orderNo: "", lines: [{ itemCode: "A", description: "a", qty: 100 }, { itemCode: "B", description: "b", qty: 200 }, { itemCode: "C", description: "c", qty: 300 }] }));
  for (let i = 1; i <= TRIAL_READINGS; i++) {
    const events = await readThrough(i % 2 ? "pack" : "order");
    assert.equal(events[0]!.type, "trial");
    assert.equal(events[0]!.used, i);
    assert.equal(events[0]!.limit, TRIAL_READINGS);
    // בלי מפתח AI בבדיקה — הקריאה נכשלת, ועדיין נספרת
    assert.ok(events.some((e) => e.type === "error"));
  }
  await assert.rejects(() => readThrough("pack"), (e: Error) => e.message === en.noReadings);
  const state = must(await api.trialState());
  assert.deepEqual(state.readings, { used: TRIAL_READINGS, limit: TRIAL_READINGS });
  assert.equal(state.jobs.length, 3);
  const files = (await raw(`select kind, ok from trial_files where plant_id = (select plant_id from members where user_id = $1) order by created_at`, [control.userId])) as { kind: string; ok: boolean }[];
  assert.equal(files.length, TRIAL_READINGS);
  assert.ok(files.every((f) => f.ok === false), "a failed reading is recorded as not read");
  // אחרי 8 קריאות עדיין אפשר לשמור הצעה מהדוגמה ולאשר הזמנה
  must(await api.saveTrialQuote({ input: openingQuote(state.machines[0]!, null, names), fileId: "", machineId: "m1" }));
});

test("a reading that succeeds fills the example from the file (the order photo through the same reader); the model is told the order was sent to the trial plant, not to Gold Letter", async () => {
  // ההנחיה: של אות הזהב בלי שינוי; של מפעל ניסיון — בשמו, בלי אות הזהב
  assert.equal(orderPrompt(), orderPrompt({ name: "" }));
  assert.ok(orderPrompt().includes("Gold Letter (אות הזהב, 519000038)"));
  const trialPrompt = orderPrompt({ name: "Dana Packaging" });
  assert.ok(!/Gold Letter|אות הזהב|519000038/.test(trialPrompt), "no Gold Letter in the trial prompt");
  assert.match(trialPrompt, /Dana Packaging is a packaging printer\. This document should be a purchase order a customer sent to Dana Packaging/);
  await openTrial();
  const seen: string[] = [];
  const events = await withFakeAi({ customer: "Acme Foods", taxId: "", orderNo: "PO-5521", openedOn: "", lines: [{ itemCode: "AF-12", productName: "Cereal box", details: "", qty: "12000", unitPrice: "", lineTotal: "" }], text: "" }, () => readThrough("order"), seen);
  const sent = seen.find((b) => b.includes("packaging printer")) ?? "";
  assert.match(sent, /a customer sent to Dana Packaging/, "the reader sent the trial plant's prompt");
  assert.ok(!sent.includes("Gold Letter"));
  const done = events.find((e) => e.type === "done") as { pulled: { customer: string; orderNo: string } } | undefined;
  assert.ok(done, JSON.stringify(events.map((e) => [e.type, e.message])));
  assert.equal(done.pulled.customer, "Acme Foods");
  const file = (await raw(`select id, ok, summary from trial_files where id = $1`, [events[0]!.fileId]))[0] as { ok: boolean; summary: string };
  assert.equal(file.ok, true);
  assert.deepEqual(JSON.parse(file.summary), { customer: "Acme Foods", orderNo: "PO-5521", lines: [{ itemCode: "AF-12", description: "Cereal box", qty: 12000, due: "" }] });
  // אישור ההזמנה מהקובץ: פקע במספור של מפעל הניסיון, והקובץ נשמר להזמנה
  const confirmed = must(await api.confirmTrialOrder({ fileId: events[0]!.fileId, customer: "Acme Foods", orderNo: "PO-5521", lines: [{ itemCode: "AF-12", description: "Cereal box", qty: 12000, due: "2026-12-20" }], fileName: "po.jpg", fileMime: "image/jpeg", fileData: FAKE_JPEG.toString("base64") }));
  assert.deepEqual(confirmed.jobNos, ["1001"]);
  const plantId = ((await raw(`select plant_id from members where user_id = $1`, [control.userId]))[0] as { plant_id: string }).plant_id;
  assert.equal(((await raw(`select count(*)::int as n from order_files where plant_id = $1 and order_no = 'PO-5521'`, [plantId]))[0] as { n: number }).n, 1);
  // אותה הזמנה שוב — כבר פתוחה, בשפת הקונה
  const again = (await api.confirmTrialOrder({ customer: "Acme Foods", orderNo: "PO-5521", lines: [{ itemCode: "AF-12", description: "x", qty: 1 }] })) as R<unknown>;
  assert.equal((again as { error: string }).error, en.orderTaken("PO-5521"));
});

test("after 30 days the trial plant is read-only: readings, machines, quotes and orders are refused; what was saved can still be read", async () => {
  const t = await openTrial();
  const state = must(await api.trialState());
  must(await api.saveTrialQuote({ input: openingQuote(state.machines[0]!, null, names), fileId: "", machineId: "m1" }));
  await raw(`update trial_plants set locks_at = now() - interval '1 minute' where plant_id = $1`, [t.plantId]);
  const locked = must(await api.trialState());
  assert.equal(locked.locked, true);
  assert.equal(locked.daysLeft, 0);
  assert.equal(locked.quotes.length, 1, "still readable");
  assert.ok(must(await api.bootstrap({ plantName: "" })).trial?.locked);
  const refusals: [string, () => Promise<unknown>][] = [
    ["machines", () => api.saveTrialMachines({ machines: [{ name: "x", sheet: "half", on: true }] })],
    ["quote", () => api.saveTrialQuote({ input: openingQuote(state.machines[0]!, null, names), fileId: "", machineId: "m1" })],
    ["order", () => api.confirmTrialOrder({ customer: "C", orderNo: "", lines: [{ itemCode: "A", description: "a", qty: 100 }] })],
  ];
  for (const [what, call] of refusals) {
    const res = (await call()) as R<unknown>;
    assert.equal(res.ok, false, what);
    assert.equal((res as { error: string }).error, en.locked, what);
  }
  await assert.rejects(() => readThrough("pack"), (e: Error) => e.message === en.locked);
  assert.equal(((await raw(`select readings from trial_plants where plant_id = $1`, [t.plantId]))[0] as { readings: number }).readings, 0, "a refused reading is not counted");
  // שפת התצוגה — לא נתון, מותר
  assert.equal(must(await api.saveTrialLang("he")), "he");
});

test("Trial plants board: hot only when it is the plant's own file AND it saved a quote after a change or confirmed an order; owner of a regular plant only", async () => {
  // rules
  assert.equal(hotLead([{ kind: "quote", ownFile: true, changed: true }]).hot, true);
  assert.equal(hotLead([{ kind: "order", ownFile: true, changed: false }]).hot, true);
  assert.equal(hotLead([{ kind: "quote", ownFile: true, changed: false }]).hot, false, "own file, quote saved without a change");
  assert.equal(hotLead([{ kind: "quote", ownFile: false, changed: true }]).hot, false, "changed the example, no own file");
  assert.equal(hotLead([{ kind: "order", ownFile: false, changed: false }]).hot, false, "confirmed the example order");
  assert.equal(hotLead([{ kind: "quote", ownFile: false, changed: true }, { kind: "order", ownFile: false, changed: false }]).hot, false);
  const base = openingQuote(defaultMachines()[0]!, null, names);
  assert.equal(quoteChanged(base, { ...base }), false);
  assert.equal(quoteChanged(base, { ...base, customer: trialText("he").exampleCustomer }), false, "the example name in the other language is not a change");
  assert.equal(quoteChanged(base, { ...base, tiers: [3000], qty: 3000 }), true);

  const gl = await goldLetter();
  const plants: Record<string, string> = {};
  // 1: משנה את הדוגמה, בלי קובץ — לא חם
  plants.example = (await openTrial({ plantName: "Example only" })).plantId;
  must(await api.saveTrialQuote({ input: { ...base, tiers: [3000], qty: 3000 }, fileId: "", machineId: "m1" }));
  // 2: הקובץ שלו, שמר בלי שינוי — לא חם
  plants.unchanged = (await openTrial({ plantName: "Own file unchanged" })).plantId;
  const packRead = (await readThrough("pack"))[0]!.fileId!;
  must(await api.saveTrialQuote({ input: base, fileId: packRead, machineId: "m1" }));
  // 3: הקובץ שלו, שמר אחרי שינוי — חם
  plants.changed = (await openTrial({ plantName: "Own file changed" })).plantId;
  const packRead2 = (await readThrough("pack"))[0]!.fileId!;
  const hot1 = must(await api.saveTrialQuote({ input: { ...base, colors: 2 }, fileId: packRead2, machineId: "m1" }));
  assert.deepEqual([hot1.ownFile, hot1.changed], [true, true]);
  // 4: הזמנה מהקובץ שלו — חם
  plants.order = (await openTrial({ plantName: "Own order" })).plantId;
  const orderRead = (await readThrough("order"))[0]!.fileId!;
  must(await api.confirmTrialOrder({ fileId: orderRead, customer: "C", orderNo: "P-1", lines: [{ itemCode: "A", description: "a", qty: 100 }] }));
  // 5: הזמנה לדוגמה — לא חם; וקובץ הזמנה לא נחשב "קובץ שלו" להצעה
  plants.exampleOrder = (await openTrial({ plantName: "Example order" })).plantId;
  const orderRead2 = (await readThrough("order"))[0]!.fileId!;
  must(await api.confirmTrialOrder({ customer: "C", orderNo: "", lines: [{ itemCode: "A", description: "a", qty: 100 }] }));
  const crossKind = must(await api.saveTrialQuote({ input: { ...base, colors: 1 }, fileId: orderRead2, machineId: "m1" }));
  assert.equal(crossKind.ownFile, false, "an order file is not the pack's own file");

  // הקונה לא רואה את הלוח
  await assert.rejects(() => api.listTrialPlants());
  // מנהל שאינו בעלים — לא
  const admin = `ad-${id8()}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'מנהל', $2, true)`, [admin, `${admin}@gold.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'מנהל', 'manager', 'admin')`, [admin, gl.plantId]);
  asUser(admin);
  assert.equal(((await api.listTrialPlants()) as R<unknown>).ok, false);
  // הבעלים
  asUser(gl.userId);
  const board = must(await api.listTrialPlants());
  const byId = (plantId: string) => board.find((r) => r.plantId === plantId)!;
  assert.equal(byId(plants.example!).hot, false);
  assert.equal(byId(plants.unchanged!).hot, false);
  assert.equal(byId(plants.changed!).hot, true);
  assert.equal(byId(plants.order!).hot, true);
  assert.equal(byId(plants.exampleOrder!).hot, false);
  assert.match(byId(plants.changed!).why, /הקובץ שלו/);
  assert.equal(byId(plants.changed!).country, "Cyprus");
  assert.equal(byId(plants.changed!).readings, 1);
  assert.deepEqual(byId(plants.example!).machines, [{ name: "", n: 1, sheet: "full" }]);
  // חמים קודם
  const firstCold = board.findIndex((r) => !r.hot);
  assert.ok(board.slice(firstCold).every((r) => !r.hot), "hot leads first");
  // אות הזהב לא ברשימה
  assert.ok(!board.some((r) => r.plantId === gl.plantId));
});

test("no email, no printer, no legacy system: the trial user is refused every system action; forgot-password goes to the buyer only, through GOLD FLOW's OUT; the nightly run skips trial plants", async () => {
  const gl = await goldLetter();
  // לאות הזהב יש תיבת Gmail מחוברת ומנהל שמקבל בקשות שחזור
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values ($1, $2, 'gmail', 'office@gold.test', 'connected', 'gmail', $3)`, [`gmail-${gl.plantId}`, gl.plantId, sealSecret("abcdabcdabcdabcd")]);
  await raw(`update members set gets_recovery = true where user_id = $1`, [gl.userId]);
  const t = await openTrial();
  // השער: פעולות המערכת נדחות לפני כל שאילתה
  const closed: [string, () => Promise<unknown>][] = [
    ["people", () => api.listPeople()],
    ["new user", () => api.createOperator({ name: "x", email: "x@y.test", password: "12345678", role: "manager", roles: ["owner"], machineIds: [] })],
    ["mailbox", () => api.connectMailbox({ address: "a@b.test", password: "x" })],
    ["gmail", () => api.gmailStatus()],
    ["legacy", () => legacyApi.createLegacyToken()],
    ["legacy view", () => legacyApi.getLegacySync()],
    ["price list", () => quotes.saveQuoteRules({})],
    ["quote desk", () => quotes.searchQuotes({ q: "" })],
    ["order screen", () => api.createPurchaseOrder({ customer: "x", orderNo: "1", dueDate: "2026-12-01", lines: [{ itemCode: "a", qty: 1 }] })],
    ["ai compare", () => api.listCompareSources()],
    ["backup", () => api.backupStatus()],
    ["tasks", () => api.taskBadge()],
  ];
  for (const [what, call] of closed) await assert.rejects(call, /Not available in the trial/, what);
  // מדפסות
  const printers = await import("@/lib/mes/printer-api");
  const printerCalls: [string, () => Promise<unknown>][] = [
    ["A4 printers", () => printers.listA4Printers()],
    ["floor printers", () => printers.listFloorPrinters({})],
    ["print labels", () => printers.printLabelPages({ pages: [] })],
    ["print document", () => printers.printDocumentPages({ pages: [] })],
    ["printer setup", () => printers.listPrinterSetup()],
    ["save printer", () => printers.savePrinter({ name: "x", queueName: "x" })],
    ["station printer", () => printers.setStationPrinter({ centerId: "print", printerId: "x" })],
  ];
  for (const [what, call] of printerCalls) await assert.rejects(call, /Not available in the trial/, what);
  // השכבה השנייה: גם בלי השער, requireMember לא נותן מפעל ניסיון לפעולה שלא נפתחה לו
  await assert.rejects(() => requireMember(t.userId), (e: Error) => e.message === TRIAL_CLOSED);
  assert.equal((await requireMember(t.userId, { trial: true })).plantId, t.plantId);

  // שכחתי סיסמה (משתמש, 20.10.2026: "תשתמש ב־OUT של GOLD-FLOW"): הקישור יוצא לקונה עצמו, מתיבת השליחה של GOLD FLOW —
  // לא למנהלי אות הזהב, ולא מתיבה של מפעל הניסיון
  const sent: { from: string; mail: OutMail }[] = [];
  setMailSender(async (from, mail) => {
    sent.push({ from: from.address, mail });
  });
  try {
    // גם אם איכשהו נרשמה למפעל הניסיון תיבה, והקונה מסומן "מקבל בקשות שחזור" — היא לא נוגעת
    await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values ($1, $2, 'gmail', 'buyer@gmail.test', 'connected', 'gmail', $3)`, [`gmail-${t.plantId}`, t.plantId, sealSecret("abcdabcdabcdabcd")]);
    await raw(`update members set gets_recovery = true where user_id = $1`, [t.userId]);
    const link = "https://gold-mes.vercel.app/api/auth/reset-password/TOKEN1?callbackURL=%2Freset-password";
    await sendRecoveryRequest({ id: t.userId, email: t.email, name: "Dana Buyer" }, link);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0]!.mail.to, [t.email], "only to the buyer");
    assert.equal(sent[0]!.from, "office@gold.test", "from GOLD FLOW's connected box (OUT), not the trial plant's");
    assert.equal(sent[0]!.mail.subject, en.mailSubject);
    assert.match(sent[0]!.mail.text, /Dana Packaging/);
    const url = new URL(sent[0]!.mail.text.split("\n").find((l) => l.startsWith("https://"))!);
    assert.equal(url.pathname, "/api/auth/reset-password/TOKEN1");
    assert.equal(url.searchParams.get("callbackURL"), "/reset-password?trial=en", "back to the trial reset page");
    // בעברית — המייל בעברית
    await api.saveTrialLang("he");
    await sendRecoveryRequest({ id: t.userId, email: t.email, name: "Dana Buyer" }, link);
    assert.equal(sent[1]!.mail.subject, trialText("he").mailSubject);
    assert.match(sent[1]!.mail.text, /trial%3Dhe|trial=he/);
    // מייל ממפעל הניסיון עצמו — אין
    await assert.rejects(() => sendPlantMail(t.plantId, { to: ["a@b.test"], subject: "x", text: "x" }), /אין מייל/);
    // אות הזהב עדיין שולחת כרגיל: בקשה של עובד הולכת למנהל המסומן
    const glWorker = `w-${id8()}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'עובד', $2, true)`, [glWorker, `${glWorker}@workers.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role) values ($1, $2, 'עובד', 'operator')`, [glWorker, gl.plantId]);
    await sendRecoveryRequest({ id: glWorker, email: `${glWorker}@workers.test`, name: "עובד" }, "https://x/reset/TOKEN2");
    assert.equal(sent.length, 3);
    assert.deepEqual(sent[2]!.mail.to, [`${gl.userId}@gold.test`]);
    // אין תיבת שליחה מחוברת ב־GOLD FLOW — לא נשלח כלום, ולא נזרקת שגיאה (הקונה רואה "אם המייל רשום — נשלח")
    await raw(`update mailboxes set status = 'disconnected' where plant_id = $1`, [gl.plantId]);
    await sendRecoveryRequest({ id: t.userId, email: t.email, name: "Dana Buyer" }, link);
    assert.equal(sent.length, 3);
  } finally {
    setMailSender(null);
  }

  // הריצה הלילית: מפעל ניסיון לא נספר ולא מצולם
  const plantsBefore = ((await raw(`select count(*)::int as n from plants p where not exists (select 1 from trial_plants t where t.plant_id = p.id)`))[0] as { n: number }).n;
  assert.equal(Object.keys(await nightlySnapshot()).length, plantsBefore);
  assert.equal(((await raw(`select count(*)::int as n from floor_daily where plant_id = $1`, [t.plantId]))[0] as { n: number }).n, 0);
  assert.equal(((await raw(`select count(*)::int as n from floor_daily where plant_id = $1`, [gl.plantId]))[0] as { n: number }).n, 1);
  // וגם השוואת המודלים לתמונות באותה ריצה (routes/api/control) — רק מפעלים רגילים
  const regular = await regularPlantIds();
  assert.ok(regular.includes(gl.plantId) && !regular.includes(t.plantId));
});
