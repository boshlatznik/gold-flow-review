// מפעל ניסיון — מה שנלקח מ־GOLD NEST (בעלים, 23.10.2026: "תעשה מה שאתה ממליץ"):
// התחנות ברצפה (מפעל קרטון דלוק מראש, בלי דפוס ובלי שטאנץ אי אפשר), מחיר רק על התחנות שלו ("Seen on the pack. Not on your
// floor."), צילום המארז דרך זיהוי הקופסה של GOLD-NEST וסידור אמיתי על הגיליון שלו, מתג New die, הפס אחרי ההצלחה
// הראשונה, ואזור הזמן לפי המדינה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { readQuoteInput } from "@/lib/mes/quote";
import { parseRules } from "@/lib/mes/quote-rules";
import {
  defaultMachines,
  defaultStations,
  demoNoteDoc,
  floorQuote,
  hotLead,
  openingQuote,
  packName,
  priceTrial,
  readProfile,
  readStations,
  stationsOk,
  trialDue,
  trialRoute,
  trialTimeZone,
} from "@/modules/trial_demo/rules/trial";
import { trialText } from "@/modules/trial_demo/rules/trial-text";
import type { PhotoReply } from "@/lib/nest/nest.server";
import { setMailSender, type OutMail } from "@/lib/mes/mail/send.server";
import { sealSecret } from "@/lib/mes/mail/secret.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const id8 = () => crypto.randomUUID().slice(0, 8);
const en = trialText("en");
const names = { customer: en.exampleCustomer, description: en.examplePack };
const book = parseRules("");

/** אות הזהב: מפעל הבית — נפתח פעם אחת בקובץ (רק הבעלים שלו רואה את לוח Trial plants) */
let home: Promise<{ userId: string; plantId: string }> | null = null;
async function goldLetter(): Promise<{ userId: string; plantId: string }> {
  home ??= (async () => {
    const userId = `gl-${id8()}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'תם', $2, true)`, [userId, `${userId}@gold.test`]);
    asUser(userId);
    const p = must(await api.bootstrap({ plantName: "אות הזהב" }));
    return { userId, plantId: p.plantId };
  })();
  const gl = await home;
  asUser(gl.userId);
  return gl;
}

/** הדלת, ונכנס כקונה. המייל מאושר (8 הקריאות פתוחות) */
async function openTrial(over: Record<string, unknown> = {}): Promise<{ userId: string; plantId: string }> {
  await goldLetter();
  asUser("");
  const started = must(await api.startTrial({ name: "Dana Buyer", email: `buyer-${id8()}@outside.test`, password: "buyer-pass-1", plantName: "Dana Packaging", country: "Germany", demoAck: true, lang: "en", ...over }));
  const userId = ((await raw(`select user_id from trial_plants where plant_id = $1`, [started.plantId]))[0] as { user_id: string }).user_id;
  await raw(`update trial_plants set email_verified_at = now(), verify_hash = '' where plant_id = $1`, [started.plantId]);
  asUser(userId);
  return { userId, plantId: started.plantId };
}

/** תשובה של זיהוי הקופסה (במקום המודל): טאק ישר 70×40×150, או "לא זוהתה קופסה" */
function photoReply(known: boolean): PhotoReply {
  return {
    kind: "ok",
    known,
    style: known ? "ste" : null,
    styleName: known ? "טאק ישר" : "",
    template: false,
    nearName: "",
    unexplained: [],
    blank: null,
    blankSize: "",
    blankError: known ? "" : "no box",
    blankWarnings: [],
    corrected: [],
    L: 70,
    W: 40,
    D: 150,
    caliper: 0.5,
    rulerFound: true,
    confidence: "high",
    notes: "",
    accuracy: "",
    count: 1,
    model: "fake",
  };
}

const PHOTO = [{ type: "image/jpeg", data: Buffer.from("jpeg").toString("base64") }];

test("stations: a carton plant is already on (print, die-cut, gluing, packing); extras only when ticked; no press and no die-cutter is refused; the board shows them", async () => {
  assert.deepEqual(defaultStations(), { print: true, die: true, glue: true, pack: true, foil: false, uv: false, lam: false, window: false, cut: false });
  assert.deepEqual(readStations(""), defaultStations(), "nothing saved → the carton plant");
  assert.deepEqual(readStations('{"foil":true,"glue":false,"bogus":true}'), { ...defaultStations(), foil: true, glue: false });
  assert.equal(stationsOk({ ...defaultStations(), print: false }), true, "die-cut only is a plant");
  assert.equal(stationsOk({ ...defaultStations(), print: false, die: false }), false);
  const names3 = { prepress: "Prepress", paper: "Paper", ship: "Ready to ship", station: (id: string) => id };
  assert.deepEqual(trialRoute({ ...defaultStations(), glue: false, foil: true }, "Heidelberg", names3), ["Prepress", "Paper", "Heidelberg", "foil", "die", "pack", "Ready to ship"], "the press by the name typed; only what is on");

  const trial = await openTrial({ plantName: "Stations Plant" });
  const state = must(await api.trialState());
  assert.deepEqual(state.stations, defaultStations(), "a new plant starts as a carton plant");
  assert.equal(state.tz, "Europe/Berlin");
  const refused = (await api.saveTrialMachines({ stations: { ...defaultStations(), print: false, die: false } })) as R<unknown>;
  assert.equal(refused.ok, false);
  assert.equal(!refused.ok && refused.error, en.needPressOrDie);
  const saved = must(await api.saveTrialMachines({ stations: { ...defaultStations(), glue: false, foil: true } }));
  assert.equal(saved.stations.glue, false);
  assert.deepEqual(saved.machines, defaultMachines(), "the machine cards stay when only stations are sent");
  assert.equal(must(await api.trialState()).stations.foil, true);

  const gl = await goldLetter();
  const row = must(await api.listTrialPlants()).find((r) => r.plantId === trial.plantId)!;
  assert.deepEqual(row.stations, ["print", "die", "pack", "foil"]);
  asUser(gl.userId);
});

test("price on the buyer's floor: a station that is off is not in the number, also when the browser sends it; what is seen without a station is listed apart; the New die switch adds the die cost", async () => {
  const machine = defaultMachines()[0]!;
  const opening = openingQuote(machine, null, names);
  assert.equal(opening.newDie, false, "the die exists until the buyer says it is new");
  assert.deepEqual(opening.tiers, [1000, 5000, 10000]);
  // גלואינג כבוי: יוצא מהחישוב, ונרשם כ"נראה במארז"
  const noGlue = { ...defaultStations(), glue: false };
  const floor = floorQuote(opening, noGlue);
  assert.equal(floor.input.steps.glue, false);
  assert.deepEqual(floor.off, ["glue"]);
  const withGlue = priceTrial(opening, book).calc.tiers[0]!;
  const without = priceTrial(floor.input, book).calc.tiers[0]!;
  assert.ok((withGlue.lines.find((l) => l.id === "glue")?.amount ?? 0) > 0, "gluing is priced when the plant has it");
  assert.equal(without.lines.find((l) => l.id === "glue")?.amount ?? 0, 0, "and not when it doesn't");
  assert.ok(without.cost < withGlue.cost);
  // מבלט חדש: עלות המבלט שבמחירון נכנסת רק עם המתג
  const newDie = priceTrial({ ...opening, newDie: true }, book).calc.tiers[0]!;
  assert.ok((newDie.lines.find((l) => l.id === "dieTool")?.amount ?? 0) > 0, "a new die adds the die cost");
  assert.equal(withGlue.lines.find((l) => l.id === "dieTool")?.amount ?? 0, 0, "an existing die adds nothing");

  // השרת: הדפדפן שולח הדבקה, המפעל בלי הדבקה — ההצעה נשמרת בלי
  const noGluePlant = (await openTrial({ plantName: "No Glue Plant" })).plantId;
  must(await api.saveTrialMachines({ stations: noGlue }));
  const quote = must(await api.saveTrialQuote({ input: opening, fileId: "", machineId: "m1" }));
  const payload = ((await raw(`select payload from quotes where quote_no = $1 and plant_id = $2`, [quote.quoteNo, noGluePlant]))[0] as { payload: string }).payload;
  assert.equal(readQuoteInput(JSON.parse(payload)).steps.glue, false, "the saved quote has no gluing");
  assert.equal(quote.changed, false, "the example on the buyer's floor, unchanged");
  const changed = must(await api.saveTrialQuote({ input: { ...opening, newDie: true }, fileId: "", machineId: "m1" }));
  assert.equal(changed.changed, true, "New die is a change");
});

test("Price a pack: the photo goes through GOLD-NEST's box recognition and is laid out on the buyer's sheet; it counts as a reading, opens no order; an unread photo still opens the example; own photo + change = hot", async () => {
  const trial = await openTrial({ plantName: "Photo Plant" });
  must(await api.saveTrialMachines({ machines: [{ id: "m1", name: "Speedmaster", sheet: "half", on: true }] }));
  const seen: number[] = [];
  api.useTrialPhotoReader(async (images) => {
    seen.push(images.length);
    return photoReply(seen.length === 1);
  });
  try {
    // 1: טאק ישר — הסגנון, המידות, ההדבקה שלו, ויחידות במבלט מסידור על חצי גיליון (50×70)
    const read = must(await api.trialPackPhoto({ images: PHOTO, machineId: "m1" }));
    assert.equal(read.used, 1, "one of the 8 readings");
    assert.equal(read.error, "");
    assert.ok(read.pack, "a box was read");
    assert.deepEqual([read.pack!.style, read.pack!.L, read.pack!.W, read.pack!.D, read.pack!.sheet, read.pack!.glue], ["ste", 70, 40, 150, "half", "straight"]);
    assert.ok(read.pack!.ups >= 2 && read.pack!.ups <= 12, `a real layout on 500×700 (got ${read.pack!.ups})`);
    assert.match(read.svg, /<svg/, "the die drawn by the generator");
    assert.equal(packName(read.pack!, "en"), "Straight tuck end 70×40×150 mm");
    const file = (await raw(`select ok, kind from trial_files where id = $1`, [read.fileId]))[0] as { ok: boolean; kind: string };
    assert.deepEqual(file, { ok: true, kind: "pack" });
    // הדוגמה נפתחת מהצילום: התיאור, היחידות מהסידור
    const machine = must(await api.trialState()).machines[0]!;
    const opening = openingQuote(machine, { customer: "", orderNo: "", lines: [], pack: read.pack! }, { ...names, pack: packName(read.pack!, "en") });
    assert.equal(opening.ups, read.pack!.ups);
    assert.equal(opening.description, "Straight tuck end 70×40×150 mm");
    assert.equal(opening.sheetW, 50);
    // שמירה בלי שינוי — הקובץ שלו, לא שינוי. בשם בעברית — עדיין לא שינוי
    const same = must(await api.saveTrialQuote({ input: { ...opening, description: packName(read.pack!, "he") }, fileId: read.fileId, machineId: "m1" }));
    assert.deepEqual([same.ownFile, same.changed], [true, false]);
    // הצילום לא פתח הזמנה ולא פקע
    assert.equal(((await raw(`select count(*)::int as n from orders where plant_id = $1`, [trial.plantId]))[0] as { n: number }).n, 0);
    // שינוי (כמות) על הצילום שלו — ליד חם
    const hot = must(await api.saveTrialQuote({ input: { ...opening, tiers: [3000], qty: 3000 }, fileId: read.fileId, machineId: "m1" }));
    assert.deepEqual([hot.ownFile, hot.changed], [true, true]);
    // הדוגמה (בלי קובץ) לעולם לא "שלו" — גם כשנשמרת אחרי הצילום; והבית יודע איזו הצעה על צילום ואיזו על דוגמה (סעיף 2, 24.10)
    const sample = must(await api.saveTrialQuote({ input: openingQuote(machine, null, names), fileId: "", machineId: "m1" }));
    assert.deepEqual([sample.ownFile, sample.changed], [false, false], "the sample is marked as the sample");
    const marks = (await raw(`select ref, own_file from trial_events where plant_id = $1 and kind = 'quote' order by created_at`, [trial.plantId])) as { ref: string; own_file: boolean }[];
    assert.deepEqual(marks.map((m) => m.own_file), [true, true, false], "two quotes on the photo are own, the sample is not");
    const listed = must(await api.trialState()).quotes;
    assert.equal(listed.find((q) => q.quoteNo === sample.quoteNo)?.fileId, "", "the sample quote carries no file");
    assert.equal(listed.find((q) => q.quoteNo === hot.quoteNo)?.fileId, read.fileId, "the photo quote carries the photo");
    // ההצעה נפתחת מחדש מהבית כמו שנשמרה (סעיף 4): הקלט המלא
    const again = listed.find((q) => q.quoteNo === hot.quoteNo)!.input;
    assert.deepEqual([again.qty, again.tiers, again.sheetW, again.sheetL, again.ups, again.description], [3000, [3000], 50, 70, read.pack!.ups, opening.description]);

    // 2: לא זוהתה קופסה — הקריאה נספרת, ההודעה בשפת הקונה, והדוגמה פתוחה (pack null)
    const miss = must(await api.trialPackPhoto({ images: PHOTO, machineId: "m1" }));
    assert.equal(miss.used, 2);
    assert.equal(miss.pack, null);
    assert.equal(miss.error, en.packNotRead);
    assert.equal(((await raw(`select ok from trial_files where id = $1`, [miss.fileId]))[0] as { ok: boolean }).ok, false);

    const gl = await goldLetter();
    const row = must(await api.listTrialPlants()).find((r) => r.plantId === trial.plantId)!;
    assert.equal(row.hot, true, "own photo + saved after a change");
    assert.equal(row.sampleOnly, false);
    asUser(gl.userId);
  } finally {
    api.useTrialPhotoReader(null);
  }
});

test("the strip after the first success: four facts or close, never asked again; only listed values; the board shows the answers and who used only the sample", async () => {
  assert.equal(readProfile(""), null);
  assert.deepEqual(readProfile({ segment: "Labels", size: "bogus", system: "CERM", role: "" }), { segment: "Labels", size: "", system: "CERM", role: "" });
  assert.equal(readProfile({ segment: "nope" }), null);

  const a = await openTrial({ plantName: "Profile Plant" });
  assert.deepEqual([must(await api.trialState()).profile, must(await api.trialState()).profileClosed], [null, false]);
  const empty = (await api.saveTrialProfile({ profile: { segment: "nope" } })) as R<unknown>;
  assert.equal(empty.ok, false, "no answer is not saved");
  const saved = must(await api.saveTrialProfile({ profile: { segment: "Folding carton", size: "16–40", system: "Excel or paper", role: "Owner" } }));
  assert.deepEqual(saved, { profile: { segment: "Folding carton", size: "16–40", system: "Excel or paper", role: "Owner" }, profileClosed: true });
  // רק הדוגמה: שמר הצעה בלי קובץ משלו
  must(await api.saveTrialQuote({ input: openingQuote(defaultMachines()[0]!, null, names), fileId: "", machineId: "m1" }));

  const b = await openTrial({ plantName: "Closed Plant" });
  assert.deepEqual(must(await api.saveTrialProfile({ close: true })), { profile: null, profileClosed: true });

  await goldLetter();
  const board = must(await api.listTrialPlants());
  const rowA = board.find((r) => r.plantId === a.plantId)!;
  assert.deepEqual(rowA.profile, { segment: "Folding carton", size: "16–40", system: "Excel or paper", role: "Owner" });
  assert.equal(rowA.sampleOnly, true, "saved a quote on the sample only");
  assert.equal(board.find((r) => r.plantId === b.plantId)!.profile, null);
  assert.equal(board.find((r) => r.plantId === b.plantId)!.sampleOnly, false, "did nothing yet");
});

test("time zone by country: dates in the buyer's zone; a job ticket without a date is due in 20 weekdays (Mon–Fri), not the Israeli calendar", async () => {
  assert.equal(trialTimeZone("Germany"), "Europe/Berlin");
  assert.equal(trialTimeZone("גרמניה"), "Europe/Berlin");
  assert.equal(trialTimeZone("united states"), "America/New_York");
  assert.equal(trialTimeZone("Atlantis"), "UTC");
  // שישי 23.10.2026 בברלין → 20 ימי עבודה: 20.11.2026 (שישי). בלוח ישראל זה היה אחר (שישי אינו יום עבודה)
  assert.equal(trialDue("Europe/Berlin", new Date("2026-10-23T09:00:00Z")), "2026-11-20");
  // בלילה בניו יורק עוד אתמול
  assert.equal(trialDue("America/New_York", new Date("2026-10-24T02:00:00Z")), trialDue("America/New_York", new Date("2026-10-23T15:00:00Z")));

  const duePlant = (await openTrial({ plantName: "Due Plant", country: "Germany" })).plantId;
  const order = must(await api.confirmTrialOrder({ customer: "C", orderNo: "P-77", lines: [{ itemCode: "A", description: "a", qty: 100 }] }));
  const due = ((await raw(`select due_date::text as due from orders where order_code = $1 and plant_id = $2`, [order.orderCode, duePlant]))[0] as { due: string }).due.slice(0, 10);
  assert.equal(due, trialDue("Europe/Berlin"));
});

test("hot lead → one mail to Gold Letter's owners the moment it turns hot (from GOLD FLOW's OUT, never to the buyer); not for the sample; not twice", async () => {
  const gl = await goldLetter();
  // ה־OUT: תיבת Gmail מחוברת של אות הזהב; בעלים שני (מנהל אחר — לא בעלים — לא מקבל)
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values ($1, $2, 'gmail', 'office@gold.test', 'connected', 'gmail', $3) on conflict do nothing`, [`gmail-${gl.plantId}`, gl.plantId, sealSecret("abcdabcdabcdabcd")]);
  const owner2 = `own-${id8()}`;
  const admin = `adm-${id8()}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים 2', $2, true), ($3, 'מנהלת', $4, true)`, [owner2, `${owner2}@gold.test`, admin, `${admin}@gold.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'בעלים 2', 'manager', 'sales,owner'), ($3, $2, 'מנהלת', 'manager', 'admin')`, [owner2, gl.plantId, admin]);
  const sent: OutMail[] = [];
  setMailSender(async (_from, mail) => {
    sent.push(mail);
  });
  api.useTrialPhotoReader(async () => photoReply(true));
  try {
    const trial = await openTrial({ plantName: "Hot Plant", name: "Rina Hot" });
    sent.length = 0; // מייל אישור המייל לקונה — לא חלק מהבדיקה
    const opening = openingQuote(defaultMachines()[0]!, null, names);
    // דוגמה, אפילו אחרי שינוי — לא חם, אין מייל
    must(await api.saveTrialQuote({ input: { ...opening, colors: 2 }, fileId: "", machineId: "m1" }));
    assert.equal(sent.length, 0, "the sample is not a hot lead");
    // צילום שלו + שמירה אחרי שינוי — חם: מייל אחד
    const read = must(await api.trialPackPhoto({ images: PHOTO, machineId: "m1" }));
    must(await api.saveTrialQuote({ input: { ...opening, tiers: [3000], qty: 3000 }, fileId: read.fileId, machineId: "m1" }));
    assert.equal(sent.length, 1, "one mail when it turns hot");
    const mail = sent[0]!;
    const to = mail.to.map((a) => a.toLowerCase()).sort();
    const ownerOne = ((await raw(`select email from "user" where id = $1`, [gl.userId]))[0] as { email: string }).email.toLowerCase();
    assert.deepEqual(to, [ownerOne, `${owner2}@gold.test`].sort(), "Gold Letter's owners only — not the admin, not the buyer");
    assert.match(mail.subject, /ליד חם/);
    assert.match(mail.subject, /Hot Plant/);
    assert.match(mail.text, /Rina Hot/);
    assert.match(mail.text, /Germany/);
    assert.match(mail.text, /\/trial-plants/);
    // עוד הצעה והזמנה — כבר חם, לא שולחים שוב
    must(await api.saveTrialQuote({ input: { ...opening, tiers: [4000], qty: 4000 }, fileId: read.fileId, machineId: "m1" }));
    assert.equal(sent.length, 1, "not twice");
    assert.ok(((await raw(`select hot_mailed_at from trial_plants where plant_id = $1`, [trial.plantId]))[0] as { hot_mailed_at: unknown }).hot_mailed_at);
  } finally {
    setMailSender(null);
    api.useTrialPhotoReader(null);
  }
});

test("one algorithm with the agent page (owner 24.10: \"צריך להיות אלגוריתם מפעל ניסיון אחד, עם כל הפונקציות שנבנו\"): Price a pack goes through the shared core — the box laid out on every machine sheet of the buyer, the example opens with that layout (units per sheet and the knife metrics for the die-cut level and a new die), and the same box, board and book on the same sheet and floor cost exactly what the agent page's pricing gives", async () => {
  await openTrial({ plantName: "One Algorithm Plant" });
  must(await api.saveTrialMachines({ machines: [{ id: "m1", name: "Half", sheet: "half", on: true }, { id: "m2", name: "Full", sheet: "full", on: true }] }));
  api.useTrialPhotoReader(async () => photoReply(true));
  try {
    const read = must(await api.trialPackPhoto({ images: PHOTO, machineId: "m1" }));
    const pack = read.pack!;
    const on = (sheet: string) => pack.layouts!.find((l) => l.sheet === sheet)!;
    assert.deepEqual(pack.layouts!.map((l) => l.sheet).sort(), ["full", "half"], "a real layout on each machine's sheet");
    assert.equal(pack.ups, on("half").ups, "the machine of the photo");
    assert.ok(on("full").ups > on("half").ups, `more units on the full sheet (${on("full").ups} vs ${on("half").ups})`);
    assert.ok(on("half").metrics.cutM > 0, "the knife length is measured");
    const state = must(await api.trialState());
    const opening = openingQuote(state.machines.find((m) => m.id === "m1")!, { customer: "", orderNo: "", lines: [], pack }, { ...names, pack: packName(pack, "en") });
    assert.equal(opening.ups, on("half").ups);
    assert.deepEqual(opening.layout?.metrics, on("half").metrics, "the example carries the layout");
    // the agent page's pricing, on the trial plant's sheet, book and floor
    const { priceBox } = await import("@/lib/mes/pack-pricing.server");
    const { SHEETS } = await import("@/modules/trial_demo/rules/trial");
    const agent = await priceBox({
      spec: { style: pack.style, styleName: "", params: { L: pack.L, W: pack.W, D: pack.D }, material: "duplex", gsm: opening.gsm, colors: opening.colors, pantones: 0, finishes: { varnish: "" }, glue: pack.glue, tiers: opening.tiers },
      book: state.book,
      sheets: [SHEETS.half],
      marginPct: opening.marginPct,
      by: "trial",
      shape: (input) => floorQuote(input, state.stations).input,
      newDie: false,
    });
    const trial = priceTrial(floorQuote(opening, state.stations).input, state.book);
    assert.deepEqual(agent.rows.map((r) => r.qty), opening.tiers);
    for (const [i, row] of agent.rows.entries()) assert.ok(Math.abs(row.unit - trial.sale[i]!) < 0.0005, `${row.qty}: agent ${row.unit} = trial ${trial.sale[i]}`);
  } finally {
    api.useTrialPhotoReader(null);
  }
});

test("the trial plant has the agent page's choice windows (owner 24.10: \"עם כל הפונקציות שנבנו\"): each finish with its choices from the plant's book — in English for the stock ones, the plant's own names as they are — a choice is priced by the book, 'No …' takes the finish off; three quantities at most", async () => {
  const { defaultRules } = await import("@/lib/mes/quote-rules");
  const { finishChoices, pickFinish, TRIAL_MAX_TIERS } = await import("@/modules/trial_demo/rules/trial");
  const book = defaultRules();
  assert.deepEqual(finishChoices(book, "uv", "en").map((c) => c.name), ["Regular", "Raised"]);
  assert.deepEqual(finishChoices(book, "lam", "en").map((c) => c.name), ["Matte", "Gloss", "Soft touch", "Anti-scratch"]);
  assert.deepEqual(finishChoices(book, "uv", "he").map((c) => c.name), ["רגיל", "מוגבה"]);
  // a choice the plant renamed / added — as it is
  const own = { ...book, stations: book.stations.map((s) => (s.stepId === "uv" ? { ...s, options: [...s.options.map((o) => (o.id === "raised" ? { ...o, name: "3D UV" } : o)), { id: "x1", name: "Glitter", setup: 0, run: 0 }] } : s)) };
  assert.deepEqual(finishChoices(own, "uv", "en").map((c) => c.name), ["Regular", "3D UV", "Glitter"]);
  // picked → the station on and the choice in picks; null → off, the choice gone
  const base = openingQuote(defaultMachines()[0]!, null, names);
  const raised = pickFinish(base, "uv", "raised");
  assert.deepEqual([raised.steps.uv, raised.picks.uv], [true, "raised"]);
  const off = pickFinish(raised, "uv", null);
  assert.deepEqual([off.steps.uv, off.picks.uv], [false, undefined]);
  // priced by the book: raised UV dearer than regular once the plant prices it
  const priced = { ...book, stations: book.stations.map((s) => (s.stepId === "uv" ? { ...s, options: s.options.map((o) => (o.id === "raised" ? { ...o, setup: 900, run: 1.4 } : o)) } : s)) };
  const all = { ...defaultStations(), uv: true };
  const unit = (q: typeof base) => priceTrial(floorQuote(q, all).input, priced).sale[0]!;
  assert.ok(unit(raised) > unit(pickFinish(base, "uv", "regular")), "raised UV costs more");
  assert.equal(floorQuote(raised, all).input.picks.uv, "raised", "the floor keeps the choice");
  assert.equal(TRIAL_MAX_TIERS, 3);
});

test("the trial plant has the agent page's atlas (owner 24.10): the same types with their pictures, names in the buyer's language; a type and its sizes build the same die and lay it out on every machine sheet — no AI, no reading used; sizes out of range or an unknown type are refused", async () => {
  await openTrial({ plantName: "Atlas Plant" });
  must(await api.saveTrialMachines({ machines: [{ id: "m1", name: "", sheet: "half", on: true }, { id: "m2", name: "", sheet: "full", on: true }] }));
  const atlas = must(await api.trialAtlas());
  const ste = atlas.find((s) => s.id === "ste")!;
  assert.equal(ste.name, "Straight tuck end");
  assert.match(ste.svg, /<svg/);
  assert.deepEqual(ste.params.map((p) => p.key), ["L", "W", "D"]);
  assert.ok(atlas.length >= 10 && !atlas.some((s) => s.id === "photoBlank"), `${atlas.length} types`);
  const before = must(await api.trialState()).readings.used;
  const got = must(await api.trialPackBox({ style: "ste", L: 70, W: 40, D: 150, machineId: "m1" }));
  assert.deepEqual([got.pack.style, got.pack.L, got.pack.W, got.pack.D, got.pack.sheet, got.pack.glue], ["ste", 70, 40, 150, "half", "straight"]);
  assert.deepEqual(got.pack.layouts!.map((l) => l.sheet).sort(), ["full", "half"]);
  assert.equal(got.pack.ups, got.pack.layouts!.find((l) => l.sheet === "half")!.ups);
  assert.match(got.svg, /<svg/);
  assert.equal(must(await api.trialState()).readings.used, before, "no reading used");
  // the same box as from a photo → the same layout (one algorithm)
  api.useTrialPhotoReader(async () => photoReply(true));
  try {
    const photo = must(await api.trialPackPhoto({ images: PHOTO, machineId: "m1" }));
    assert.deepEqual(photo.pack!.layouts, got.pack.layouts, "the photo of the same box lays out the same");
  } finally {
    api.useTrialPhotoReader(null);
  }
  const tooBig = (await api.trialPackBox({ style: "ste", L: 7000, W: 40, D: 150, machineId: "m1" })) as R<unknown>;
  assert.equal(tooBig.ok, false);
  assert.equal((tooBig as { error: string }).error, en.atlasSizes);
  assert.equal(((await api.trialPackBox({ style: "nope", L: 70, W: 40, D: 150, machineId: "m1" })) as R<unknown>).ok, false);
});

test("Request a call (owner 24.10, fix 8): marks the lead Call — hotter than a photo — once; no mail to the buyer, one mail to Gold Letter's owners if none went yet; allowed after the lock; the board puts it first", async () => {
  assert.deepEqual(hotLead([], true), { hot: true, why: "ביקש שיחה" });
  assert.equal(hotLead([{ kind: "quote", ownFile: false, changed: true }], true).hot, true, "a call on the sample is still hot");
  assert.match(hotLead([{ kind: "quote", ownFile: true, changed: true }], true).why, /^ביקש שיחה · הקובץ שלו/);
  assert.equal(hotLead([{ kind: "quote", ownFile: false, changed: true }]).hot, false, "without the call: the sample is not hot");

  const gl = await goldLetter();
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values ($1, $2, 'gmail', 'office@gold.test', 'connected', 'gmail', $3) on conflict do nothing`, [`gmail-${gl.plantId}`, gl.plantId, sealSecret("abcdabcdabcdabcd")]);
  const sent: OutMail[] = [];
  setMailSender(async (_from, mail) => {
    sent.push(mail);
  });
  try {
    const a = await openTrial({ plantName: "Call Plant", name: "Omer Call" });
    sent.length = 0;
    assert.equal(must(await api.trialState()).callRequestedAt, null);
    // הצעה על הדוגמה בלבד — לא חם, אין מייל
    must(await api.saveTrialQuote({ input: openingQuote(defaultMachines()[0]!, null, names), fileId: "", machineId: "m1" }));
    assert.equal(sent.length, 0);
    const first = must(await api.requestTrialCall());
    assert.ok(first.callRequestedAt);
    assert.equal(must(await api.trialState()).callRequestedAt, first.callRequestedAt);
    assert.equal(sent.length, 1, "the owners' hot-lead mail, once the call was requested");
    assert.match(sent[0]!.text, /ביקש שיחה/);
    assert.ok(!sent[0]!.to.some((to) => to.includes("outside.test")), "never to the buyer");
    // לחיצה שנייה — אותו רגע, בלי מייל נוסף
    const second = must(await api.requestTrialCall());
    assert.equal(second.callRequestedAt, first.callRequestedAt);
    assert.equal(sent.length, 1, "not twice");

    // אחרי הנעילה — עדיין אפשר לבקש שיחה (זה לא נתון של המפעל)
    const b = await openTrial({ plantName: "Locked Call Plant" });
    sent.length = 0;
    await raw(`update trial_plants set locks_at = now() - interval '1 day' where plant_id = $1`, [b.plantId]);
    assert.equal(must(await api.trialState()).locked, true);
    assert.ok(must(await api.requestTrialCall()).callRequestedAt);

    // הלוח: Call מסומן, חם, וראשון
    asUser(gl.userId);
    const board = must(await api.listTrialPlants());
    const rowA = board.find((r) => r.plantId === a.plantId)!;
    assert.equal(rowA.callRequestedAt, first.callRequestedAt);
    assert.equal(rowA.hot, true);
    assert.match(rowA.why, /ביקש שיחה/);
    const firstNoCall = board.findIndex((r) => !r.callRequestedAt);
    assert.ok(firstNoCall === -1 || board.slice(firstNoCall).every((r) => !r.callRequestedAt), "call requests first");
  } finally {
    setMailSender(null);
  }
});

test("the demo delivery note (owner 24.10, fix 5): a document with customer, quantity (what was reported) and machine, marked 'Demo. Not a tax document.'", () => {
  const doc = demoNoteDoc({ plant: "QA Carton", customer: "Northwind Foods", jobNo: "1001", itemCode: "BOX-120", description: "Folding carton", qty: 1500, machine: "Heidelberg", date: "24/10/2026" }, "en");
  assert.equal(doc.title, "Delivery note");
  assert.equal(doc.badge, "DEMO");
  const rows = Object.fromEntries(doc.rows);
  assert.equal(rows.To, "Northwind Foods");
  assert.equal(rows.Quantity, "1,500");
  assert.equal(rows.Machine, "Heidelberg");
  assert.equal(rows.From, "QA Carton");
  assert.match(doc.footer, /^Demo\. Not a tax document\./);
  const he = demoNoteDoc({ plant: "דפוס", customer: "לקוח", jobNo: "1001", itemCode: "", description: "קופסה", qty: 1500, machine: "מכונה 1", date: "24.10.2026" }, "he");
  assert.equal(he.title, "תעודת משלוח");
  assert.ok(he.rows.some(([, v]) => v === "1,500"));
});
