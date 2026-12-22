// פתיחת מפעל עצמאית — /start (הבעלים 8.12.2026: "אני רוצה מערכת עובדת בתוך כמה ימים"; api/onboarding.ts, מיגרציה 0343).
// כל בדיקה כאן נכשלת בלי השינוי (אין api/onboarding.ts, אין onboarding_journeys, bootstrap פותח מפעל הדגמה למשתמש של האשף).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, control } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as quotes from "@/lib/mes/quote-api";
import { emptyQuote } from "@/lib/mes/quote";
import { setMailSender, type OutMail } from "@/lib/mes/mail/send.server";
import { sealSecret } from "@/lib/mes/mail/secret.server";
import { setBotCheck } from "@/lib/auth/bot-check.server";
import { setFinishFault } from "@/lib/mes/api/onboarding";
import { BUILTIN_CENTERS } from "@/lib/mes/catalog";
import { emptyProfile } from "@/lib/mes/rules/plant-profile";
import { catalogueStages, emptyDraft, financeRequest, memberRoleOf, readDraft, serverGate, serverWait, START_STAGE_ORDER, stepProblems, type StartDraft } from "@/lib/mes/rules/onboarding";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const id8 = () => crypto.randomUUID().slice(0, 8);

/** הזמנה בתוקף (הפתיחה בהזמנה בלבד, מיגרציה 0359): הקישור, כמו שבעל הפלטפורמה יוצר. נשמר רק הגיבוב */
async function newInvite(over: { expires?: string; packageId?: string; hint?: string } = {}): Promise<string> {
  const { createHash } = await import("node:crypto");
  const token = `inv_${createHash("sha256").update(crypto.randomUUID()).digest("base64url").slice(0, 32)}`;
  await raw(`insert into plant_invites (id, token_hash, plant_name_hint, package_id, expires_at) values ($1, $2, $3, $4, ${over.expires ?? "now() + interval '7 days'"})`, [
    crypto.randomUUID(),
    createHash("sha256").update(token).digest("hex"),
    over.hint ?? "",
    over.packageId ?? null,
  ]);
  return token;
}
const one = async (text: string, params: unknown[] = []) => Number(((await raw(text, params))[0] as { n: number }).n);

/** אות הזהב: בעלים, תיבת Gmail מחוברת (ה־OUT של GOLD FLOW), לקוח, הזמנה עם פקע, הצעה ותעודה — נפתח פעם אחת בקובץ */
const SECRET = { customer: "לקוח סודי של אות הזהב", po: "GL-PO-55501", item: "SECRET-ITEM-55", description: "תיאור סודי 55", quote: "מארז סודי 55", note: "GL-NOTE-555" };
let home: Promise<{ userId: string; plantId: string; email: string; woId: string; orderCode: string; quoteId: string; noteId: string; customerId: string }> | null = null;
function goldLetter() {
  home ??= (async () => {
    const userId = `gl-${id8()}`;
    const email = `${userId}@gold.test`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'תם', $2, true)`, [userId, email]);
    asUser(userId);
    const p = must(await api.bootstrap({ plantName: "אות הזהב" }));
    await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values ($1, $2, 'gmail', 'office@gold.test', 'connected', 'gmail', $3)`, [`gmail-${p.plantId}`, p.plantId, sealSecret("abcdabcdabcdabcd")]);
    const customer = must(await api.saveCustomer({ customer: SECRET.customer, taxId: "519000228", contact: "איש קשר סודי", phone: "058-0000009", email: "secret@gl.test", address: "רחוב סודי 1", city: "נתניה" }));
    const order = must(await api.createPurchaseOrder({ customer: SECRET.customer, taxId: "519000228", orderNo: SECRET.po, dueDate: "2026-12-30", lines: [{ itemCode: SECRET.item, description: SECRET.description, qty: 1000 }], spec: {} }));
    const wo = (await raw(`select id from work_orders where plant_id = $1 order by wo_no limit 1`, [p.plantId]))[0] as { id: string };
    const quote = must(await quotes.saveQuote({ input: { ...emptyQuote(), customer: SECRET.customer, description: SECRET.quote, itemCode: SECRET.item }, id: "" }));
    const noteId = `d-${id8()}`;
    await raw(`insert into deliveries (id, plant_id, doc_no, customer, status) values ($1, $2, $3, $4, 'issued')`, [noteId, p.plantId, SECRET.note, SECRET.customer]);
    return { userId, plantId: p.plantId, email, woId: wo.id, orderCode: order.orderCode, quoteId: quote.id, noteId, customerId: customer.id };
  })();
  return home;
}

/** המיילים שנשלחו (במקום Gmail) */
function catchMail(): { sent: { from: string; mail: OutMail }[]; stop: () => void } {
  const sent: { from: string; mail: OutMail }[] = [];
  setMailSender(async (from, mail) => {
    sent.push({ from: from.address, mail });
  });
  return { sent, stop: () => setMailSender(null) };
}
const linkIn = (mail: OutMail) => new URL(mail.text.split("\n").find((l) => /^https?:\/\//.test(l))!);

/** שלב 1: הרשמה (לא מחובר), ואז "נכנס" כמשתמש החדש. verified — מאשר דרך הקישור מהמייל */
async function signUp(verified: boolean, over: Record<string, unknown> = {}): Promise<{ userId: string; email: string }> {
  await goldLetter();
  const mail = catchMail();
  try {
    asUser("");
    const email = `owner-${id8()}@new-plant.test`;
    const res = must(await api.startOnboarding({ name: "דנה מנהלת", email, password: "owner-pass-1", lang: "he", consent: true, invite: await newInvite(), ...over }));
    assert.equal(res.mailSent, true, "the confirmation link went out through GOLD FLOW's OUT");
    const userId = ((await raw(`select id from "user" where email = $1`, [email]))[0] as { id: string }).id;
    if (verified) {
      const link = linkIn(mail.sent.at(-1)!.mail);
      assert.equal(link.pathname, "/start/verify");
      must(await api.verifyOnboardingEmail({ token: link.searchParams.get("token")! }));
    }
    asUser(userId);
    return { userId, email };
  } finally {
    mail.stop();
  }
}

function fullDraft(name: string): StartDraft {
  const d = emptyDraft("he");
  d.factory = { ...d.factory, name, country: "IL", currency: "ILS", timeZone: "Asia/Jerusalem", lang: "he" };
  // שלב 3 (הבעלים 9.12): כל התחנות שהמערכת מכירה, בסדר הייצור, מכונה אחת לכל אחת — ומוחקים את מה שלא רלוונטי
  const names = (id: string) => (id === "ship" ? "ממתין למשלוח" : BUILTIN_CENTERS.find((c) => c.id === id)!.name);
  d.stages = catalogueStages(names, (id) => `${names(id)} 1`);
  d.stages = d.stages.filter((s) => ["paper", "prepress", "print", "die", "pack", "ship"].includes(s.id));
  const at = (id: string) => d.stages.find((s) => s.id === id)!;
  // מכונות כפריטים: הסרה (קדם דפוס), שם אחר ומכונה נוספת (דפוס); שטאנץ "אצל ספק"; תחנה שלא ברשימה אחרי השטאנץ
  at("prepress").machines = [];
  at("print").machines[0]!.name = "KBA 105";
  at("print").machines.push({ key: "m2", name: "היידלברג" });
  at("die").outsource = true;
  at("die").supplier = { name: "ג.ר אריזות", phone: "050-1234567", email: "orders@gr-pack.test" };
  // "מדפיסה מדבקות": אריזה — כן מראש; הדפסה — סומן ביד
  at("print").boxLabels = true;
  d.stages.splice(d.stages.indexOf(at("die")) + 1, 0, { key: "c1", id: "", name: "בקרת איכות", machines: [{ key: "c1m", name: "שולחן QC" }], outsource: true, boxLabels: false, supplier: { name: "ג.ר אריזות", phone: "", email: "" } });
  // סדר שהגיע הפוך מהדפדפן: "ממתין למשלוח" ראשון — השרת שם אותו אחרון
  d.stages = [at("ship"), ...d.stages.filter((s) => s.id !== "ship")];
  d.team = [
    { key: "t1", name: "רון אדמין", email: `ron-${id8()}@new-plant.test`, role: "admin", lang: "", phone: "" },
    // 13.12: שפה וטלפון לכל אחד — עובד שקורא תאית
    { key: "t2", name: "יוסי כהן", email: "", role: "worker", lang: "th", phone: "050-7654321" },
    { key: "t3", name: "מאיה סוכנת", email: `maya-${id8()}@new-plant.test`, role: "sales", lang: "", phone: "" },
  ];
  d.modules = ["gantt", "meals"];
  d.finance = { system: "hash", fileNo: "4471", contact: "רו״ח כהן" };
  d.serverLater = true;
  return d;
}

/** שלבים 2–9. בסוף שלב 3 המפעל נוצר (ממתין) — רק עם מייל מאושר; בלי — האשף נעצר בשלב 3. שלב 5 (השרת): בבדיקות אין גרסה
 * מפורסמת ואין GOLD_SERVER_TOKEN_SECRET, ולכן הטיוטה של fullDraft ממשיכה ב"השלמה מאוחר יותר" */
async function walk(draft: StartDraft): Promise<string> {
  assert.equal(must(await api.saveOnboardingStep({ step: 3, draft })).step, 3);
  const made = await api.createPendingPlant();
  if (!made.ok) {
    assert.equal(must(await api.saveOnboardingStep({ step: 4, draft })).step, 3, "no step 4 before the plant exists");
    return made.error;
  }
  for (const step of [4, 5, 6, 7, 8, 9, 10, 11]) assert.equal(must(await api.saveOnboardingStep({ step, draft })).step, step, `step ${step}`);
  return "";
}

test("full wizard: the plant is created pending at the end of step 3 (steps 4–7 write to it) and opens at step 9 — a real plant (edition pilot) with its owner, stations, machines, team, modules; no demo data, Gold Letter untouched", async () => {
  const gl = await goldLetter();
  const glShape = async () => JSON.stringify(await raw(`select (select count(*) from plant_stages where plant_id = $1)::int a, (select count(*) from machines where plant_id = $1)::int b, (select count(*) from members where plant_id = $1)::int c, (select count(*) from plant_modules where plant_id = $1)::int d, (select edition from plants where id = $1) e`, [gl.plantId]));
  const before = await glShape();
  const { userId, email } = await signUp(false);

  // לפני הפתיחה: bootstrap לא פותח מפעל הדגמה (בבדיקות PLANT_SIGNUP=open) — מחזיר את האשף
  assert.deepEqual(await api.bootstrap({ plantName: "" }), { ok: false, error: "ONBOARDING_OPEN" });
  assert.equal(await one(`select count(*)::int n from members where user_id = $1`, [userId]), 0);
  const state = must(await api.onboardingState());
  assert.equal(state.kind, "journey");
  if (state.kind !== "journey") return;
  assert.equal(state.step, 2);
  assert.equal(state.emailVerified, false);
  assert.equal(state.email, email);
  assert.equal(new Date(state.deadlineAt).getTime() - new Date(state.startedAt).getTime(), 30 * 60_000, "a 30-minute clock, stored once");

  const draft = fullDraft(`מפעל דנה ${id8()}`);
  // מייל לא מאושר — המפעל לא נוצר בסוף שלב 3, ולא נפתח
  assert.equal(await walk(draft), "start.err.verifyFirst");
  assert.deepEqual(await api.finishOnboarding(), { ok: false, error: "start.err.verifyFirst" });
  assert.equal(await one(`select count(*)::int n from plants where name = $1`, [draft.factory.name]), 0);
  await raw(`update onboarding_journeys set email_verified_at = now() where user_id = $1`, [userId]);
  // סוף שלב 3: המפעל נוצר — ממתין. הבעלים כבר חבר בו, אבל bootstrap מחזיר אותו לאשף עד "פתיחת המפעל"
  draft.factory.name = `מפעל דנה ${id8()}`;
  assert.equal(await walk(draft), "");
  const pending = must(await api.onboardingState());
  assert.ok(pending.kind === "journey" && pending.plantId && !pending.ready, "pending, not open");
  assert.equal(pending.kind === "journey" && pending.step, 11);
  assert.equal(await one(`select count(*)::int n from members where user_id = $1`, [userId]), 1);
  assert.equal(await one(`select count(*)::int n from plant_stages where plant_id = $1 and active`, [pending.kind === "journey" ? pending.plantId : ""]), 7, "steps 4–5 have the stations to write to");
  assert.deepEqual(await api.bootstrap({ plantName: "" }), { ok: false, error: "ONBOARDING_OPEN" });
  const again = must(await api.createPendingPlant());
  assert.equal(again.plantId, pending.kind === "journey" ? pending.plantId : "", "a second click: the same plant");
  assert.deepEqual(again.stationIds.filter((id) => !id.startsWith("s-")), ["paper", "prepress", "print", "die", "pack", "ship"], "step 4 gets the plant's station ids, in order");
  assert.deepEqual(pending.kind === "journey" && pending.stationIds, again.stationIds);
  // אחרי שהמפעל נוצר: התחנות נעולות (מה שהדפדפן שולח לא משנה אותן); פרטי המפעל משלב 2 עוד משתנים, ונשמרים בפתיחה
  draft.factory.name = `מפעל דנה ${id8()}`;
  must(await api.saveOnboardingStep({ step: 11, draft: { ...draft, stages: [] } }));

  const done = must(await api.finishOnboarding());
  assert.ok(done.plantId);
  assert.notEqual(done.plantId, gl.plantId);
  const plant = (await raw(`select name, edition, country, currency, time_zone, lang, intake_auto_triage from plants where id = $1`, [done.plantId]))[0] as Record<string, string>;
  assert.deepEqual(plant, { name: draft.factory.name, edition: "pilot", country: "IL", currency: "ILS", time_zone: "Asia/Jerusalem", lang: "he", intake_auto_triage: "off" });
  // מע״מ המפעל נשמר (מיגרציה 0354), והפרופיל מחזיר את ההגדרות
  assert.equal(Number(((await raw(`select vat_rate::text v from plants where id = $1`, [done.plantId]))[0] as { v: string }).v), 0.18);
  // הבעלים — הפותח, ורק במפעל שלו
  const owner = (await raw(`select plant_id, role, roles from members where user_id = $1`, [userId])) as { plant_id: string; role: string; roles: string }[];
  assert.deepEqual(owner, [{ plant_id: done.plantId, role: "manager", roles: "owner" }]);
  // השלבים: הנבחרים פעילים בסדר שנבחר (קדם דפוס ונייר תמיד), שלב חדש עם מזהה משלו, השאר כבויים
  const active = (await raw(`select id, name from plant_stages where plant_id = $1 and active order by position`, [done.plantId])) as { id: string; name: string }[];
  assert.deepEqual(active.map((s) => s.name), ["נייר", "קדם דפוס", "הדפסה", "שטאנץ", "בקרת איכות", "אריזה", "ממתין למשלוח"]);
  assert.match(active[4]!.id, /^s-/);
  assert.equal(await one(`select count(*)::int n from plant_stages where plant_id = $1 and not active and id = any($2::text[])`, [done.plantId, ["recv", "foil", "uv", "lam", "mount", "windows", "cut", "glue"]]), 8, "deleted builtin stations stay, off");
  assert.deepEqual(((await raw(`select id from plant_stages where plant_id = $1 and outsource order by position`, [done.plantId])) as { id: string }[]).map((r) => (r.id.startsWith("s-") ? "s-…" : r.id)), ["die", "s-…"], "\"אצל ספק\" is saved on the stage");
  assert.deepEqual(((await raw(`select id from plant_stages where plant_id = $1 and active and box_labels order by id`, [done.plantId])) as { id: string }[]).map((r) => r.id), ["pack", "print"], "\"מדפיסה מדבקות\" is saved on the stage (box_labels)");
  const machines = (await raw(`select center_id, name from machines where plant_id = $1 order by name`, [done.plantId])) as { center_id: string; name: string }[];
  assert.deepEqual(machines.map((m) => m.name).sort(), ["KBA 105", "אריזה 1", "היידלברג", "ממתין למשלוח 1", "נייר 1", "שולחן QC", "שטאנץ 1"].sort());
  assert.equal(machines.filter((m) => m.center_id === "prepress").length, 0, "a removed machine is not created");
  assert.deepEqual(machines.filter((m) => m.center_id === "print").map((m) => m.name).sort(), ["KBA 105", "היידלברג"]);
  // הצוות: אדמין ומכירות עם מייל, עובד עם שם משתמש וקוד בן 4 ספרות; הסיסמה נשמרת מגובבת בלבד
  const team = (await raw(`select m.display_name, m.role, m.roles, m.username, m.sales_agent, m.lang, m.phone, u.email, a.password from members m join "user" u on u.id = m.user_id join account a on a."userId" = m.user_id where m.plant_id = $1 and m.user_id <> $2 order by m.display_name`, [done.plantId, userId])) as Record<string, unknown>[];
  assert.equal(team.length, 3);
  const worker = team.find((m) => m.role === "operator")!;
  assert.equal(worker.username, "יוסי.כהן");
  assert.deepEqual([worker.lang, worker.phone], ["th", "050-7654321"], "the worker's own screen language and phone (13.12)");
  assert.equal(team.find((m) => m.roles === "admin")!.lang, "he", "no language chosen: the plant's");
  assert.equal(done.cards.length, 3);
  const wCard = done.cards.find((c) => c.worker)!;
  assert.equal(wCard.login, "יוסי.כהן");
  assert.match(wCard.password, /^\d{4}$/);
  assert.equal(worker.password, `hashed:${wCard.password}`, "only the hash is stored");
  const admin = team.find((m) => m.roles === "admin")!;
  assert.equal(admin.role, "manager");
  assert.equal(admin.email, draft.team[0]!.email);
  assert.ok(String(done.cards.find((c) => c.login === draft.team[0]!.email)?.password).length >= 10);
  assert.equal(team.find((m) => m.roles === "sales")!.sales_agent, true);
  // המודולים: שורה לכל מודול בטוח — מה שסומן דולק, השאר כבוי במפורש (גם מרכז תפעול שדולק כברירת מחדל); לא רכש / מערכת ישנה / אפליקציה
  const mods = (await raw(`select module_id, enabled from plant_modules where plant_id = $1 order by module_id`, [done.plantId])) as { module_id: string; enabled: boolean }[];
  assert.deepEqual(mods, [{ module_id: "attendance", enabled: false }, { module_id: "gantt", enabled: true }, { module_id: "meals", enabled: true }, { module_id: "ops_center", enabled: false }, { module_id: "quotes", enabled: false }, { module_id: "supplier_work", enabled: false }]);
  // הנהלת חשבונות (13.12): רק פנייה אלינו עם המערכת ומספר התיק — שום כתיבה לחשבשבת
  const req = (await raw(`select kind, source, what from support_issues where plant_id = $1`, [done.plantId])) as { kind: string; source: string; what: string }[];
  assert.deepEqual(req.map((r) => [r.kind, r.source]), [["help_request", "user"]]);
  assert.match(req[0]!.what, /Hashavshevet · file: 4471/);
  // "אצל ספק" עם ספק (הבעלים 9.12): ספק אחד לשתי התחנות (אותו שם), נוצר כמו בניהול ← ספקים ולקוחות, ונשמר כברירת המחדל של התחנה
  const sup = (await raw(`select id, name, role, decided_by from partners where plant_id = $1`, [done.plantId])) as { id: string; name: string; role: string; decided_by: string }[];
  assert.deepEqual(sup.map((p) => [p.name, p.role, p.decided_by]), [["ג.ר אריזות", "supplier", "manager"]]);
  assert.deepEqual(await raw(`select email, phone from partner_contacts where partner_id = $1`, [sup[0]!.id]), [{ email: "orders@gr-pack.test", phone: "050-1234567" }]);
  const linked = (await raw(`select name from plant_stages where plant_id = $1 and default_partner_id = $2 order by position`, [done.plantId, sup[0]!.id])) as { name: string }[];
  assert.deepEqual(linked.map((r) => r.name), ["שטאנץ", "בקרת איכות"]);
  assert.equal(await one(`select count(*)::int n from plant_stages where plant_id = $1 and default_partner_id <> '' and not outsource`, [done.plantId]), 0);
  // אין נתוני הדגמה
  for (const t of ["orders", "work_orders", "customers", "quotes", "deliveries"]) assert.equal(await one(`select count(*)::int n from ${t} where plant_id = $1`, [done.plantId]), 0, `no demo ${t}`);
  // המסע: נפתח, ושעת המוכנות נרשמה
  assert.equal(await one(`select count(*)::int n from onboarding_journeys where user_id = $1 and plant_id = $2 and plant_ready_at is not null`, [userId, done.plantId]), 1);
  // הבעלים נכנס למפעל שלו (bootstrap), עם השלבים והמכונות
  const profile = must(await api.bootstrap({ plantName: "" }));
  assert.equal(profile.plantId, done.plantId);
  assert.equal(profile.trial ?? null, null, "a real plant, not a trial");
  assert.deepEqual(profile.locale, { country: "IL", vatRate: 0.18, currency: "ILS", timeZone: "Asia/Jerusalem", dateFormat: "dd/mm/yyyy" });
  assert.ok(profile.stages.some((s) => s.name === "בקרת איכות"));
  // הרשימה במסך הבית: פקע ראשונה עוד לא; אחרי הזמנה ראשונה — מסומנת, ושעת הפעולה הראשונה נרשמת
  let list = must(await api.pilotChecklist())!;
  // "פרטי החברה" (13.12): עד אז בדק מדינה / מטבע / אזור זמן, ששלב 2 מחייב — תמיד ירוק, גם כשכל מסמך מודפס בלי ח.פ. וכתובת
  // 13.12: מסכי תחנות; ארוחות — רק כי המודול נבחר, וחסר עד תפריט ושעת סגירה; נוכחות כבויה — לא מוצגת; הנהלת חשבונות נבחרה באשף
  assert.deepEqual(list.items.map((i) => [i.id, i.done]), [["server", false], ["company", false], ["numbering", false], ["firstJob", false], ["customers", false], ["printers", false], ["stationScreens", false], ["meals", false], ["directPrint", false], ["finance", true]]);
  await raw(`insert into meal_settings (plant_id, cutoff_minute) values ($1, 600)`, [done.plantId]);
  assert.equal(must(await api.pilotChecklist())!.items.find((i) => i.id === "meals")!.done, false, "a closing time without a menu is not enough");
  const cat = `mc-${id8()}`;
  await raw(`insert into meal_categories (id, plant_id, name, sort) values ($2, $1, 'עיקריות', 1)`, [done.plantId, cat]);
  await raw(`insert into meal_menu_items (id, plant_id, category_id, name, sort) values ($3, $1, $2, 'שניצל', 1)`, [done.plantId, cat, `mi-${id8()}`]);
  assert.equal(must(await api.pilotChecklist())!.items.find((i) => i.id === "meals")!.done, true);
  assert.equal(list.items.find((i) => i.id === "company")!.to, "/manage?tab=identity");
  must(await api.plantProfileSave({ ...emptyProfile(), nameHe: draft.factory.name, taxId: "", addressHe: "רחוב התעשייה 1" }));
  assert.equal(must(await api.pilotChecklist())!.items.find((i) => i.id === "company")!.done, false, "an address without a company ID is not enough");
  must(await api.plantProfileSave({ ...emptyProfile(), nameHe: draft.factory.name, taxId: "512345678", addressHe: "רחוב התעשייה 1" }));
  assert.equal(must(await api.pilotChecklist())!.items.find((i) => i.id === "company")!.done, true, "company ID + address: done");
  // מספור: נסגר אחרי שמירה ראשונה
  const numbering = must(await api.getNumbering());
  const job = numbering.rows.find((r) => r.series === "job")!;
  must(await api.setNumbering({ series: "job", next: job.next + 1000 }));
  assert.equal(must(await api.pilotChecklist())!.items.find((i) => i.id === "numbering")!.done, true, "numbering saved once: done");
  assert.equal(list.items.find((i) => i.id === "customers")!.to, "/setup/import");
  assert.equal(list.items[0]!.urgent, true, "the server put off in the wizard: first, in red");
  assert.deepEqual([list.items[0]!.missing, list.items[0]!.note], [true, "later"], "marked missing, with the reason the owner chose");
  assert.equal(list.firstActionAt, "");
  must(await api.createPurchaseOrder({ customer: "לקוח ראשון", orderNo: "PO-1", dueDate: "2026-12-30", lines: [{ itemCode: "BOX-1", description: "קופסה", qty: 500 }], spec: {} }));
  list = must(await api.pilotChecklist())!;
  assert.equal(list.items.find((i) => i.id === "firstJob")!.done, true);
  assert.ok(list.firstActionAt);
  assert.equal(done.plantId, pending.kind === "journey" ? pending.plantId : "", "the pending plant is the one that opens");
  // לחיצה שנייה על "פתיחת המפעל" — אותו מפעל, בלי כפילות
  assert.deepEqual(must(await api.finishOnboarding()), { plantId: done.plantId, cards: [] });
  assert.equal(await one(`select count(*)::int n from plants where name = $1`, [draft.factory.name]), 1);
  // אות הזהב: לא השתנה, והרשימה לא מוצגת לבעלים שלו
  assert.equal(await glShape(), before);
  asUser(gl.userId);
  assert.equal(must(await api.pilotChecklist()), null);
});

test("step 3: the list starts with every station the system knows, in production order, one machine each; no template; at least one station stays", () => {
  const list = catalogueStages((id) => id, (id) => `${id} 1`);
  assert.deepEqual(list.map((s) => s.id), [...START_STAGE_ORDER]);
  assert.deepEqual([...START_STAGE_ORDER].sort(), BUILTIN_CENTERS.map((c) => c.id).sort(), "every builtin station is on the list");
  assert.equal(list.at(-1)!.id, "ship");
  assert.ok(list.every((s) => s.machines.length === 1 && !s.outsource));
  assert.deepEqual(list.filter((s) => s.boxLabels).map((s) => s.id), ["glue", "pack"], "\"מדפיסה מדבקות\": gluing and packing by default");
  const d = { ...emptyDraft("he"), stages: list };
  assert.deepEqual(stepProblems(3, d), []);
  assert.deepEqual(stepProblems(3, { ...d, stages: [] }), ["start.err.noStages", "start.err.noShip"]);
  assert.ok(!("template" in emptyDraft("he")), "no template picker");
});

test("step 5 (GOLD FLOW Server) is strongly recommended: no next step and no opening until a server of this plant said hello, or the owner explicitly chose to continue without; another plant's server does not count", async () => {
  const gl = await goldLetter();
  const { userId } = await signUp(true);
  const draft = { ...fullDraft(`מפעל שרת ${id8()}`), serverLater: false };
  must(await api.saveOnboardingStep({ step: 3, draft }));
  const { plantId } = must(await api.createPendingPlant());
  for (const step of [4, 5]) must(await api.saveOnboardingStep({ step, draft }));
  assert.equal(must(await api.saveOnboardingStep({ step: 6, draft })).step, 5, "stays on step 5");
  assert.deepEqual(await api.finishOnboarding(), { ok: false, error: "start.err.serverFirst" });
  // מה שהמסך מקבל: אין גרסה, החיבור לא מוגדר (בבדיקות), אין שרת
  const view = must(await api.startServerState());
  assert.deepEqual([view.download, view.configured, view.servers, view.helloed], [null, false, [], false]);
  assert.deepEqual(await api.startPairCode(), { ok: false, error: "start.err.serversOff" });
  // שרת של מפעל אחר שאמר hello — לא נחשב
  const srv = (plant: string, hello: boolean, kind = "plant") =>
    raw(`insert into servers (id, plant_id, kind, name, computer, public_key, last_hello_at) values ($1, $2, $3, 'GF', 'PC-1', 'k', ${hello ? "now()" : "null"})`, [`srv-${id8()}`, plant, kind]);
  await srv(gl.plantId, true);
  await srv(plantId, false);
  assert.equal(must(await api.saveOnboardingStep({ step: 6, draft })).step, 5, "paired but silent, or another plant's: no");
  // השרת של המפעל אמר hello — ממשיכים, ונפתח
  await srv(plantId, true);
  assert.equal(must(await api.startServerState()).helloed, true);
  // "בדיקה שהכל תקין" (הבעלים 13.12): המסך מקבל מה שהשרת דיווח — מודולים ומצבם, דיסק, גרסה, מדפסות שנמצאו
  await raw(
    `update servers set roles = '["main","print"]'::jsonb, modules = '["backup","monitor","print"]'::jsonb, version = '0.13.0',
       status = '{"modules":{"backup":{"state":"running"},"monitor":"running","print":{"state":"failed"}},"disk":{"freeGb":42.37}}'::jsonb
     where plant_id = $1 and last_hello_at is not null`,
    [plantId],
  );
  const reported = must(await api.startServerState()).servers.find((s) => s.lastHelloAt)!;
  assert.deepEqual(
    [reported.roles, reported.modules, reported.moduleStates, reported.diskFreeGb, reported.version, reported.printersFound],
    [["main", "print"], ["backup", "monitor", "print"], { backup: "running", monitor: "running", print: "failed" }, 42.4, "0.13.0", 0],
  );
  // כל הצרכים המקומיים (הבעלים 13.12): המטמון והאבטחה מה־hello, ומסכי הכניסה — רק כשמודול הנוכחות דולק, בלי מכשיר מנותק
  assert.deepEqual([reported.cache, reported.security, view.entrances], [null, null, []]);
  await raw(
    `update servers set status = status || '{"security":{"signed":true,"encrypted":true,"permissions":false,"firewall":true}}'::jsonb where plant_id = $1 and last_hello_at is not null`,
    [plantId],
  );
  assert.deepEqual(must(await api.startServerState()).servers.find((s) => s.lastHelloAt)!.security, { signed: true, encrypted: true, permissions: false, firewall: true });
  const dev = (id: string, name: string, revoked: boolean) =>
    raw(`insert into attendance_devices (id, plant_id, name, secret_sealed, revoked_at) values ($1, $2, $3, 'x', ${revoked ? "now()" : "null"})`, [id, plantId, name]);
  await dev(`ent-${id8()}`, "כניסה ראשית", false);
  await dev(`ent-${id8()}`, "ישן", true);
  assert.deepEqual(must(await api.startServerState()).entrances, [], "attendance module off: no entrance section");
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'attendance', true) on conflict do nothing`, [plantId]);
  assert.deepEqual(must(await api.startServerState()).entrances.map((e) => e.name), ["כניסה ראשית"]);
  for (const step of [6, 7, 8, 9, 10, 11]) assert.equal(must(await api.saveOnboardingStep({ step, draft })).step, step);
  must(await api.finishOnboarding());
  const items = must(await api.pilotChecklist())!.items.map((i) => i.id);
  assert.ok(!items.includes("server"), "connected: no red line");
  assert.equal(await one(`select count(*)::int n from onboarding_journeys where user_id = $1 and plant_ready_at is not null`, [userId]), 1);
  // הכלל עצמו (CTO 9.12): "להמשיך בלי שרת, בינתיים" מותר תמיד — גם כשיש מה להתקין; בלי בחירה ובלי hello — חסום
  assert.equal(serverGate({ helloed: false, later: true }), "");
  assert.equal(serverGate({ helloed: false, later: false }), "start.err.serverFirst");
  assert.equal(serverGate({ helloed: true, later: false }), "");
});

test("isolation: the new plant's owner reads no row of Gold Letter through the main screens' server functions (orders, work orders, customers, notes, quotes)", async () => {
  const gl = await goldLetter();
  const { userId } = await signUp(true);
  // הצעות מחיר הן מודול (הבעלים 13.12.2026), לא מסומן באשף: מסמנים אותו כאן כדי שגם קריאות ההצעות ייבדקו לבידוד
  const draft = fullDraft(`מפעל בידוד ${id8()}`);
  draft.modules = [...draft.modules, "quotes"];
  await walk(draft);
  const done = must(await api.finishOnboarding());
  asUser(userId);
  const secrets = Object.values(SECRET);
  const reads: [string, () => Promise<unknown>, "empty" | "refused"][] = [
    ["orders list", () => api.listOrders({}), "empty"],
    ["open orders", () => api.listOpenOrders(), "empty"],
    ["work orders", () => api.listWorkOrders(), "empty"],
    ["job card", () => api.getJobCard(gl.woId), "refused"],
    ["work order", () => api.getWo(gl.woId), "refused"],
    ["job search", () => api.searchJobs({ q: SECRET.po }), "empty"],
    ["order confirmation", () => api.getOrderConfirmation(gl.orderCode), "refused"],
    ["customers", () => api.listCustomers(), "empty"],
    ["customer sites", () => api.customerSites({ id: gl.customerId, name: SECRET.customer }), "empty"],
    ["delivery notes", () => api.listDeliveries(), "empty"],
    ["delivery note", () => api.getDelivery(gl.noteId), "refused"],
    ["quote", () => quotes.getQuote(gl.quoteId), "refused"],
    ["quote list", () => quotes.listQuotes(), "empty"],
    ["quote search", () => quotes.searchQuotes({ q: "" }), "empty"],
  ];
  for (const [what, call, how] of reads) {
    const res = (await call()) as R<unknown>;
    const text = JSON.stringify(res);
    for (const s of secrets) assert.ok(!text.includes(s), `${what}: leaked "${s}"`);
    if (how === "refused") assert.equal(res.ok, false, `${what}: Gold Letter's row is not found`);
    else {
      assert.equal(res.ok, true, `${what}: answers (${res.ok ? "" : res.error})`);
      const data = (res as { data: unknown }).data;
      const rows = Array.isArray(data) ? data : data && typeof data === "object" ? (Object.values(data).find(Array.isArray) ?? []) : [];
      assert.equal((rows as unknown[]).length, 0, `${what}: the new plant sees nothing`);
    }
  }
  // והכיוון ההפוך: אות הזהב לא רואה את המפעל החדש
  asUser(gl.userId);
  const glCustomers = must(await api.listCustomers()) as { name: string }[];
  assert.ok(glCustomers.some((c) => c.name === SECRET.customer));
  assert.equal(await one(`select count(*)::int n from members where plant_id = $1 and user_id = $2`, [done.plantId, gl.userId]), 0);
});

test("refused: an email that is already registered (also Gold Letter's, any case), a team email already registered, a bot, the honeypot, no consent, a short password", async () => {
  const gl = await goldLetter();
  asUser("");
  const base = { name: "מישהו", password: "owner-pass-1", lang: "he", consent: true, invite: await newInvite() };
  assert.deepEqual(await api.startOnboarding({ ...base, email: gl.email }), { ok: false, error: "start.err.emailTaken" });
  assert.deepEqual(await api.startOnboarding({ ...base, email: gl.email.toUpperCase() }), { ok: false, error: "start.err.emailTaken" });
  const { email } = await signUp(false);
  asUser("");
  assert.deepEqual(await api.startOnboarding({ ...base, email }), { ok: false, error: "start.err.emailTaken" }, "the same signup twice");
  assert.deepEqual(await api.startOnboarding({ ...base, email: `x-${id8()}@t.test`, consent: false }), { ok: false, error: "start.err.consent" });
  assert.deepEqual(await api.startOnboarding({ ...base, email: `x-${id8()}@t.test`, password: "short" }), { ok: false, error: "start.err.password" });
  assert.deepEqual(await api.startOnboarding({ ...base, email: `x-${id8()}@t.test`, website: "http://spam" }), { ok: false, error: "start.err.failed" });
  setBotCheck(async () => ({ isBot: true }));
  try {
    const botEmail = `bot-${id8()}@t.test`;
    assert.deepEqual(await api.startOnboarding({ ...base, email: botEmail }), { ok: false, error: "start.err.bot" });
    assert.equal(await one(`select count(*)::int n from "user" where email = $1`, [botEmail]), 0);
  } finally {
    setBotCheck(null);
  }
  // הגבלה לכתובת IP ביום
  control.ipHash = `ip-${id8()}`;
  try {
    for (let i = 0; i < 3; i += 1) must(await api.startOnboarding({ ...base, invite: await newInvite(), email: `ip${i}-${id8()}@t.test` }));
    assert.deepEqual(await api.startOnboarding({ ...base, email: `ip9-${id8()}@t.test` }), { ok: false, error: "start.err.tooManyHere" });
  } finally {
    control.ipHash = "";
  }
  // מייל בצוות שכבר רשום (של אות הזהב) — נדחה, ושום מפעל לא נפתח
  const { userId } = await signUp(true);
  const d = fullDraft(`מפעל כפול ${id8()}`);
  d.team[0]!.email = gl.email;
  await walk(d);
  assert.deepEqual(await api.finishOnboarding(), { ok: false, error: "start.err.teamTaken" });
  assert.equal(await one(`select count(*)::int n from members m join onboarding_journeys j on j.plant_id = m.plant_id where j.user_id = $1`, [userId]), 1, "no team member: only the owner of the pending plant");
  assert.equal(await one(`select count(*)::int n from onboarding_journeys where user_id = $1 and plant_ready_at is null`, [userId]), 1, "not opened");
  // המייל של הפותח עצמו בצוות — נדחה כבר בשלב הצוות
  const self = fullDraft(`מפעל עצמי ${id8()}`);
  self.team[0]!.email = ((await raw(`select email from "user" where id = $1`, [userId]))[0] as { email: string }).email;
  assert.equal(must(await api.saveOnboardingStep({ step: 11, draft: self })).step, 10, "can't pass the team step with your own email");
});

test("a half-finished wizard resumes: the draft and the step come back after sign-in again, the clock is not reset, a step with problems is not skipped", async () => {
  const { userId } = await signUp(true);
  const first = must(await api.onboardingState());
  const draft = fullDraft(`מפעל המשך ${id8()}`);
  must(await api.saveOnboardingStep({ step: 3, draft }));
  must(await api.createPendingPlant());
  for (const step of [4, 5, 6]) must(await api.saveOnboardingStep({ step, draft }));
  // "סגר את הדפדפן", נכנס שוב ממכשיר אחר
  asUser("");
  asUser(userId);
  const again = must(await api.onboardingState());
  assert.equal(again.kind, "journey");
  if (again.kind !== "journey" || first.kind !== "journey") return;
  assert.equal(again.step, 6);
  assert.ok(again.plantId && !again.ready, "the pending plant comes back with it");
  assert.equal(again.draft.factory.name, draft.factory.name);
  assert.deepEqual(again.draft.stages.map((s) => s.name), draft.stages.map((s) => s.name));
  assert.equal(again.startedAt, first.startedAt);
  assert.equal(again.deadlineAt, first.deadlineAt);
  // טיוטה ששם המפעל נמחק בה — חוזרים לשלב 2, לא מדלגים
  must(await api.saveOnboardingStep({ step: 5, draft: { ...draft, factory: { ...draft.factory, name: "" } } }));
  const back = must(await api.onboardingState());
  assert.equal(back.kind === "journey" && back.step, 2);
  assert.equal(await one(`select count(*)::int n from onboarding_journeys where user_id = $1`, [userId]), 1, "one journey per account");
});

test("rollback: a failure while the plant is created (end of step 3) leaves nothing; a failure while it opens (step 7) leaves the pending plant with no team and no modules; the next try opens exactly one plant", async () => {
  const { userId } = await signUp(true);
  const draft = fullDraft(`מפעל תקלה ${id8()}`);
  must(await api.saveOnboardingStep({ step: 3, draft }));
  const users = await one(`select count(*)::int n from "user"`);
  for (const stage of ["owner", "machines"]) {
    setFinishFault((at) => {
      if (at === stage) throw new Error(`fault at ${stage}`);
    });
    try {
      assert.equal((await api.createPendingPlant()).ok, false, `fault at ${stage}`);
    } finally {
      setFinishFault(null);
    }
    assert.equal(await one(`select count(*)::int n from plants where name = $1`, [draft.factory.name]), 0, `${stage}: no plant`);
    assert.equal(await one(`select count(*)::int n from members where user_id = $1`, [userId]), 0, `${stage}: no owner`);
    assert.equal(await one(`select count(*)::int n from plant_stages s where not exists (select 1 from plants p where p.id = s.plant_id)`), 0);
    assert.equal(await one(`select count(*)::int n from onboarding_journeys where user_id = $1 and plant_id is null`, [userId]), 1, `${stage}: the journey stays open, to resume`);
  }
  assert.equal(await walk(draft), "");
  const plantId = ((await raw(`select plant_id from onboarding_journeys where user_id = $1`, [userId]))[0] as { plant_id: string }).plant_id;
  for (const stage of ["team", "done"]) {
    setFinishFault((at) => {
      if (at === stage) throw new Error(`fault at ${stage}`);
    });
    try {
      assert.equal((await api.finishOnboarding()).ok, false, `fault at ${stage}`);
    } finally {
      setFinishFault(null);
    }
    assert.equal(await one(`select count(*)::int n from members where plant_id = $1`, [plantId]), 1, `${stage}: only the owner`);
    assert.equal(await one(`select count(*)::int n from "user"`), users, `${stage}: no team user left behind`);
    assert.equal(await one(`select count(*)::int n from plant_modules where plant_id = $1`, [plantId]), 0, `${stage}: no modules`);
    assert.equal(await one(`select count(*)::int n from onboarding_journeys where user_id = $1 and plant_ready_at is null`, [userId]), 1, `${stage}: still pending`);
  }
  const done = must(await api.finishOnboarding());
  assert.equal(done.plantId, plantId);
  assert.equal(await one(`select count(*)::int n from plants where name = $1`, [draft.factory.name]), 1);
  assert.equal(await one(`select count(*)::int n from members where plant_id = $1`, [done.plantId]), 4);
});

test("the email link: wrong / reused / expired is refused; send again replaces the link, waits a minute, at most 5", async () => {
  const mail = catchMail();
  try {
    await goldLetter();
    asUser("");
    const email = `link-${id8()}@new-plant.test`;
    must(await api.startOnboarding({ name: "בודק קישור", email, password: "owner-pass-1", lang: "en", consent: true, invite: await newInvite() }));
    assert.equal(mail.sent.length, 1);
    assert.deepEqual(mail.sent[0]!.mail.to, [email]);
    assert.equal(mail.sent[0]!.from, "office@gold.test");
    const token1 = linkIn(mail.sent[0]!.mail).searchParams.get("token")!;
    assert.equal(linkIn(mail.sent[0]!.mail).searchParams.get("lang"), "en");
    const userId = ((await raw(`select id from "user" where email = $1`, [email]))[0] as { id: string }).id;
    const stored = ((await raw(`select verify_hash from onboarding_journeys where user_id = $1`, [userId]))[0] as { verify_hash: string }).verify_hash;
    assert.ok(stored && !stored.includes(token1), "only a hash is stored");
    assert.deepEqual(await api.verifyOnboardingEmail({ token: "nope" }), { ok: false, error: "start.err.verifyBad" });
    asUser(userId);
    assert.deepEqual(await api.resendOnboardingVerify(), { ok: false, error: "start.err.verifyWait" });
    await raw(`update onboarding_journeys set verify_sent_at = now() - interval '2 minutes' where user_id = $1`, [userId]);
    must(await api.resendOnboardingVerify());
    const token2 = linkIn(mail.sent[1]!.mail).searchParams.get("token")!;
    asUser("");
    assert.equal((await api.verifyOnboardingEmail({ token: token1 })).ok, false, "the first link stopped working");
    await raw(`update onboarding_journeys set verify_sent_at = now() - interval '49 hours' where user_id = $1`, [userId]);
    assert.equal((await api.verifyOnboardingEmail({ token: token2 })).ok, false, "expired");
    await raw(`update onboarding_journeys set verify_sent_at = now() - interval '47 hours' where user_id = $1`, [userId]);
    assert.deepEqual(must(await api.verifyOnboardingEmail({ token: token2 })), { lang: "en" });
    assert.equal((await api.verifyOnboardingEmail({ token: token2 })).ok, false, "one use");
    assert.equal(((await raw(`select "emailVerified" v from "user" where id = $1`, [userId]))[0] as { v: boolean }).v, true);
    await raw(`update onboarding_journeys set email_verified_at = null, verify_sends = 5, verify_sent_at = now() - interval '1 hour' where user_id = $1`, [userId]);
    asUser(userId);
    assert.deepEqual(await api.resendOnboardingVerify(), { ok: false, error: "start.err.verifyTooMany" });
  } finally {
    mail.stop();
  }
});

test("the trial door still works as before, and a trial buyer is not an onboarding journey", async () => {
  await goldLetter();
  asUser("");
  const trial = must(await api.startTrial({ name: "Outside Buyer", email: `buyer-${id8()}@outside.test`, password: "buyer-pass-1", plantName: "Outside Plant", country: "Greece", demoAck: true, lang: "en" }));
  assert.equal(((await raw(`select edition from plants where id = $1`, [trial.plantId]))[0] as { edition: string }).edition, "internal");
  const buyer = ((await raw(`select user_id from trial_plants where plant_id = $1`, [trial.plantId]))[0] as { user_id: string }).user_id;
  assert.equal(await one(`select count(*)::int n from onboarding_journeys where user_id = $1`, [buyer]), 0);
  asUser(buyer);
  assert.equal(must(await api.bootstrap({ plantName: "" })).plantId, trial.plantId);
  // השער של הניסיון סוגר גם את האשף
  await assert.rejects(() => api.onboardingState());
});


/* ───────────── הגדרות מדינה (מיגרציה 0354) ───────────── */

test("country: only Israel can be opened for now ('more countries soon'): another country is refused by the step check and never reaches a plant; the setting is stored (vat 18%, ILS, Asia/Jerusalem)", async () => {
  const d = fullDraft(`מפעל מדינה ${id8()}`);
  assert.deepEqual(stepProblems(2, d), []);
  for (const id of ["US", "GB", "TH", "IN", "DE"]) {
    const other = { ...d, factory: { ...d.factory, country: id, currency: "USD", timeZone: "America/New_York" } };
    assert.deepEqual(stepProblems(2, other), ["start.err.countrySoon"], id);
  }
  assert.deepEqual(stepProblems(2, { ...d, factory: { ...d.factory, country: "XX" } }), ["start.err.country"]);
  // השרת: אותה בדיקה בפתיחת המפעל (הדפדפן לא סומך)
  await signUp(true);
  const bad = { ...d, factory: { ...d.factory, country: "GB", currency: "GBP", timeZone: "Europe/London" } };
  assert.equal(must(await api.saveOnboardingStep({ step: 3, draft: bad })).step, 2, "the wizard does not move past the plant step");
  assert.deepEqual(await api.createPendingPlant(), { ok: false, error: "start.err.countrySoon" });
  const gl = await goldLetter();
  assert.equal(await one(`select count(*)::int n from plants where id <> $1 and name = $2`, [gl.plantId, bad.factory.name]), 0, "no plant was created for a country that is not open yet");
});

test("country settings follow the plant: a /start plant's order confirmation and quote letter use ITS vat and currency, Gold Letter's stay 18% / ILS", async () => {
  const gl = await goldLetter();
  const { userId } = await signUp(true);
  await walk(fullDraft(`מפעל מע״מ ${id8()}`));
  must(await api.finishOnboarding());
  asUser(userId);
  const mine = must(await api.createPurchaseOrder({ customer: "לקוח מקומי", orderNo: "PO-VAT-1", dueDate: "2026-12-30", lines: [{ itemCode: "BOX-V", description: "קופסה", qty: 500 }], spec: {} }));
  // ברירת המחדל של מפעל ישראלי שנפתח באשף
  let conf = must(await api.getOrderConfirmation(mine.orderCode));
  assert.deepEqual([conf.vatRate, conf.currency], [0.18, "ILS"]);
  // מפעל שנפתח בעתיד במדינה אחרת: המע״מ והמטבע שלו, לא של אות הזהב
  await raw(`update plants set vat_rate = 0.17, currency = 'EUR' where id = (select plant_id from members where user_id = $1)`, [userId]);
  conf = must(await api.getOrderConfirmation(mine.orderCode));
  assert.deepEqual([conf.vatRate, conf.currency], [0.17, "EUR"], "the plant's own settings");
  assert.deepEqual(must(await api.bootstrap({ plantName: "" })).locale, { country: "IL", vatRate: 0.17, currency: "EUR", timeZone: "Asia/Jerusalem", dateFormat: "dd/mm/yyyy" });
  // אות הזהב — בדיוק כמו קודם
  asUser(gl.userId);
  const ref = must(await api.getOrderConfirmation(gl.orderCode));
  assert.deepEqual([ref.vatRate, ref.currency], [0.18, "ILS"]);
  assert.deepEqual(must(await api.bootstrap({ plantName: "" })).locale, { country: "IL", vatRate: 0.18, currency: "ILS", timeZone: "Asia/Jerusalem", dateFormat: "dd/mm/yyyy" });
  assert.equal(Number(((await raw(`select vat_rate::text v from plants where id = $1`, [gl.plantId]))[0] as { v: string }).v), 0.18);
});

test("date format (the owner 16.12): the wizard stores the plant's pick and every screen gets it; empty = by country (Israel DD/MM/YYYY), never by the browser", async () => {
  const gl = await goldLetter();
  const { userId } = await signUp(true);
  const d = fullDraft(`מפעל תאריך ${id8()}`);
  d.factory.dateFormat = "dd.mm.yyyy";
  await walk(d);
  const done = must(await api.finishOnboarding());
  assert.deepEqual(await raw(`select date_format from plants where id = $1`, [done.plantId]), [{ date_format: "dd.mm.yyyy" }]);
  asUser(userId);
  assert.equal(must(await api.bootstrap({ plantName: "" })).locale?.dateFormat, "dd.mm.yyyy");
  // ריק = לפי המדינה
  await raw(`update plants set date_format = '' where id = $1`, [done.plantId]);
  assert.equal(must(await api.bootstrap({ plantName: "" })).locale?.dateFormat, "dd/mm/yyyy");
  // ערך לא מוכר לא נכנס לטיוטה ולא למסד
  assert.equal(readDraft({ factory: { ...d.factory, dateFormat: "MM/DD/YY" } }).factory.dateFormat, "");
  await assert.rejects(raw(`update plants set date_format = 'MM/DD/YY' where id = $1`, [done.plantId]));
  // אות הזהב: לא בחר — ישראל
  asUser(gl.userId);
  assert.equal(must(await api.bootstrap({ plantName: "" })).locale?.dateFormat, "dd/mm/yyyy");
});

test("migration 0354: every plant that is not a /start plant has ILS / Asia/Jerusalem / IL and 18%; a /start plant is not touched by the backfill", async () => {
  const gl = await goldLetter();
  asUser(gl.userId);
  assert.equal(await one(`select count(*)::int n from plants p where edition = 'internal' and (currency = '' or time_zone = '' or country = '') and not exists (select 1 from trial_plants t where t.plant_id = p.id)`), 0, "no internal plant keeps empty settings (trial plants stay empty and read as the reference)");
  assert.deepEqual(must(await api.bootstrap({ plantName: "" })).locale, { country: "IL", vatRate: 0.18, currency: "ILS", timeZone: "Asia/Jerusalem", dateFormat: "dd/mm/yyyy" });
  assert.deepEqual(await raw(`select country, currency, time_zone from plants where id = $1`, [gl.plantId]), [{ country: "IL", currency: "ILS", time_zone: "Asia/Jerusalem" }], "a plant opened by bootstrap states the reference settings itself");
  assert.equal(await one(`select count(*)::int n from plants where vat_rate <> 0.18 and id = $1`, [gl.plantId]), 0);
  assert.equal(await one(`select count(*)::int n from pg_constraint where conname = 'plants_vat_rate_range'`), 1);
  await assert.rejects(() => raw(`update plants set vat_rate = 0.9 where id = $1`, [gl.plantId]), "a rate above 50% is refused by the database");
});

/* ───────────── שלב 5 לא חוסם לקוח אמיתי ───────────── */

test("step 5 never blocks a real customer: 'no Windows PC' continues (browser A4 printing, file import), opens the plant, and the checklist shows the server as missing with that reason", async () => {
  const { userId } = await signUp(true);
  const draft = { ...fullDraft(`מפעל בלי מחשב ${id8()}`), serverLater: false, serverNoPc: true };
  // "אין לי מחשב Windows" מרמז "להמשיך בלי"
  assert.equal(readDraft({ ...draft, serverLater: false }).serverLater, true);
  assert.equal(serverGate({ helloed: false, later: readDraft(draft).serverLater }), "");
  assert.equal(await walk(draft), "");
  const done = must(await api.finishOnboarding());
  assert.ok(done.plantId);
  const server = must(await api.pilotChecklist())!.items[0]!;
  assert.deepEqual([server.id, server.done, server.missing, server.urgent, server.note], ["server", false, true, true, "noPc"]);
  assert.equal(await one(`select count(*)::int n from members where user_id = $1`, [userId]), 1);
  // בלי בחירה — עדיין חסום (מומלץ בחום, לא נעלם)
  assert.equal(serverGate({ helloed: false, later: readDraft({ ...draft, serverLater: false, serverNoPc: false }).serverLater }), "start.err.serverFirst");
});

test("step 5 waiting: green when connected, 'waiting for the server' for 5 minutes, then the troubleshooting list; polled every 20 seconds", async () => {
  const rules = await import("@/lib/mes/rules/onboarding");
  assert.equal(rules.SERVER_POLL_SECONDS, 20);
  assert.equal(serverWait({ helloed: true, waitedSeconds: 9999 }), "connected");
  assert.equal(serverWait({ helloed: false, waitedSeconds: 0 }), "waiting");
  assert.equal(serverWait({ helloed: false, waitedSeconds: 299 }), "waiting");
  assert.equal(serverWait({ helloed: false, waitedSeconds: 300 }), "trouble");
});

/** שחרור שרת מפורסם (HEAD על חנות השחרורים מוחלף) וסוד חיבור — מה ש־"שלחו לאיש ה־IT" צריך */
async function withRelease<T>(fn: () => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  const realSecret = process.env.GOLD_SERVER_TOKEN_SECRET;
  process.env.GOLD_SERVER_TOKEN_SECRET = "s".repeat(40);
  globalThis.fetch = (async () => new Response(null, { status: 200 })) as typeof fetch;
  await raw(`delete from server_releases`);
  await raw(`insert into server_releases (version, urgency, manifest_url, manifest_sha256) values ('9.9.9', 'normal', 'https://x.public.blob.vercel-storage.com/server-releases/9.9.9/manifest.json', $1)`, ["c".repeat(64)]);
  try {
    return await fn();
  } finally {
    globalThis.fetch = realFetch;
    if (realSecret === undefined) delete process.env.GOLD_SERVER_TOKEN_SECRET;
    else process.env.GOLD_SERVER_TOKEN_SECRET = realSecret;
    await raw(`delete from server_releases where version = '9.9.9'`);
  }
}

test("send to IT: one email with the download, the SHA-256 and trust commands, antivirus and admin notes, and a pairing code valid 24 hours, one use; rate-limited; owner only", async () => {
  const gl = await goldLetter();
  const { userId } = await signUp(true);
  const draft = { ...fullDraft(`מפעל IT ${id8()}`), serverLater: false };
  must(await api.saveOnboardingStep({ step: 3, draft }));
  const { plantId } = must(await api.createPendingPlant());
  const mail = catchMail();
  try {
    await withRelease(async () => {
      assert.deepEqual(await api.sendServerToIT({ to: "not-an-email" }), { ok: false, error: "start.err.itEmail" });
      const to = `it-${id8()}@new-plant.test`;
      const sent = must(await api.sendServerToIT({ to }));
      const m = mail.sent.at(-1)!;
      assert.equal(m.from, "office@gold.test", "out of GOLD FLOW's OUT mailbox, like the other start mails");
      assert.deepEqual(m.mail.to, [to]);
      assert.match(m.mail.text, /GoldFlowServer\.msix/);
      assert.match(m.mail.text, /Get-FileHash/, "SHA-256 command");
      assert.match(m.mail.text, /Import-Certificate/, "trust command");
      const code = m.mail.text.split("\n").find((l) => /^[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(l));
      assert.ok(code, "the pairing code is in the mail");
      // הקוד: של המפעל הזה, בתוקף 24 שעות, ונשמר מגובב (לא גלוי במסד)
      const row = (await raw(`select plant_id, code_hash, extract(epoch from expires_at - created_at)::int as secs from server_pair_codes where plant_id = $1`, [plantId])) as { plant_id: string; code_hash: string; secs: number }[];
      assert.equal(row.length, 1);
      assert.equal(row[0]!.secs, 24 * 3600);
      assert.ok(!row[0]!.code_hash.includes(code!.replace("-", "")), "only the hash is stored");
      assert.ok(new Date(sent.expiresAt).getTime() > Date.now() + 23 * 3600_000);
      assert.equal(await one(`select count(*)::int n from server_pair_codes where plant_id = $1`, [gl.plantId]), 0, "no code for another plant");
      // הגבלות: אחד בדקה, שלושה ביום
      assert.deepEqual(await api.sendServerToIT({ to }), { ok: false, error: "start.err.itWait" });
      for (let i = 0; i < 2; i += 1) {
        await raw(`update start_it_invites set sent_at = now() - interval '5 minutes' where plant_id = $1`, [plantId]);
        must(await api.sendServerToIT({ to }));
      }
      await raw(`update start_it_invites set sent_at = now() - interval '5 minutes' where plant_id = $1`, [plantId]);
      assert.deepEqual(await api.sendServerToIT({ to }), { ok: false, error: "start.err.itTooMany" });
      assert.equal(mail.sent.length, 3, "nothing sent past the daily limit");
      // לא בעלים של מפעל ממתין — לא שולח
      asUser("");
      assert.equal((await api.sendServerToIT({ to })).ok, false);
      asUser(userId);
    });
    // בלי גרסה להורדה — אומרים, לא שולחים מייל ריק
    assert.deepEqual(await api.sendServerToIT({ to: "later@new-plant.test" }), { ok: false, error: "start.err.serversOff" });
  } finally {
    mail.stop();
  }
});

test("send to IT: a mail that did not go out does not use up the rate limit", async () => {
  await goldLetter();
  const { userId } = await signUp(true);
  const draft = { ...fullDraft(`מפעל IT2 ${id8()}`), serverLater: false };
  must(await api.saveOnboardingStep({ step: 3, draft }));
  const { plantId } = must(await api.createPendingPlant());
  await withRelease(async () => {
    setMailSender(async () => {
      throw new Error("smtp down");
    });
    try {
      assert.deepEqual(await api.sendServerToIT({ to: `it-${id8()}@new-plant.test` }), { ok: false, error: "start.err.mailFailed" });
    } finally {
      setMailSender(null);
    }
    assert.equal(await one(`select count(*)::int n from start_it_invites where plant_id = $1`, [plantId]), 0, "the failed send is not counted");
    assert.equal(userId.length > 0, true);
  });
});

/* ───────────── בלי נתוני הדגמה, והרשמה סגורה ───────────── */

test("no demo data for a /start user: bootstrap never opens a demo plant for them (open journey, or a closed one without a member); an ordinary account still gets the demo plant as before", async () => {
  await goldLetter();
  // מסע שנסגר והמפעל נמחק מהחברות שלו — לא נפתח לו מפעל הדגמה
  const { userId } = await signUp(true);
  await walk(fullDraft(`מפעל הדגמה ${id8()}`));
  must(await api.finishOnboarding());
  await raw(`delete from members where user_id = $1`, [userId]);
  const res = await api.bootstrap({ plantName: "מפעל הדגמה" });
  assert.equal(res.ok, false);
  assert.equal(await one(`select count(*)::int n from members where user_id = $1`, [userId]), 0);
  assert.equal(await one(`select count(*)::int n from machines m join plants p on p.id = m.plant_id where p.name = 'מפעל הדגמה'`), 0, "no demo machines");
  // חשבון רגיל בלי מסע — הנתיב הישן, בדיוק כמו קודם: מפעל + 15 מכונות + נתוני הדגמה
  const plain = `plain-${id8()}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'רגיל', $2, true)`, [plain, `${plain}@old.test`]);
  asUser(plain);
  const prof = must(await api.bootstrap({ plantName: `רגיל ${id8()}` }));
  assert.equal(await one(`select count(*)::int n from machines where plant_id = $1`, [prof.plantId]), 15);
  assert.equal(await one(`select count(*)::int n from orders where plant_id = $1`, [prof.plantId]), 8, "the reference path still seeds its 8 demo orders");
  assert.equal(await one(`select count(*)::int n from work_orders where plant_id = $1`, [prof.plantId]), 3);
});

test("a claim-gated installation (NATIV_SIGNUP_CLAIM_GATED) opens no plant for anyone through bootstrap, even for the first account", async () => {
  await goldLetter();
  const fresh = `fresh-${id8()}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'ראשון', $2, true)`, [fresh, `${fresh}@old.test`]);
  asUser(fresh);
  process.env.NATIV_SIGNUP_CLAIM_GATED = "true";
  try {
    const res = await api.bootstrap({ plantName: "לא אמור להיפתח" });
    assert.equal(res.ok, false);
    assert.equal(await one(`select count(*)::int n from members where user_id = $1`, [fresh]), 0);
  } finally {
    delete process.env.NATIV_SIGNUP_CLAIM_GATED;
  }
});

test("invite only (the owner 9.12): the platform owner makes a one-time link (hint, package, 7 days, revocable); /start opens nothing without a valid one; used / expired / revoked are refused; every use is logged; the package is the new plant's", async () => {
  const gl = await goldLetter();
  // בעל הפלטפורמה (בעלים של מפעל הבית) יוצר הזמנה
  asUser(gl.userId);
  const made = must(await api.createInvite({ hint: "מפעל מוזמן", packageId: "up_to_25", days: 7, note: "לקוח מהתערוכה" }));
  assert.match(made.url, /\/start\?invite=inv_[A-Za-z0-9_-]{32}$/);
  const token = new URL(made.url).searchParams.get("invite")!;
  assert.equal(await one(`select count(*)::int n from plant_invites where token_hash = $1`, [token]), 0, "the link itself is never stored");
  const days = (new Date(made.expiresAt).getTime() - Date.now()) / 86_400_000;
  assert.ok(days > 6.9 && days <= 7.01, `default 7 days, got ${days}`);
  let list = must(await api.listInvites());
  assert.equal(list.find((i) => i.id === made.id)?.status, "active");

  // בעלים של מפעל אחר (לא הבית) — לא רואה ולא יוצר הזמנות
  const other = await signUp(true, { invite: await newInvite() });
  await walk(fullDraft(`מפעל אחר ${id8()}`));
  must(await api.finishOnboarding());
  asUser(other.userId);
  assert.equal((await api.createInvite({ hint: "x" })).ok, false);
  assert.equal((await api.listInvites()).ok, false);

  // בלי קישור / קישור מומצא — "הפתיחה בהזמנה בלבד", ושום משתמש לא נוצר
  asUser("");
  const base = { name: "לקוח מוזמן", password: "owner-pass-1", lang: "he", consent: true };
  const noInvite = `noinv-${id8()}@t.test`;
  assert.deepEqual(await api.startOnboarding({ ...base, email: noInvite }), { ok: false, error: "start.err.inviteOnly" });
  assert.deepEqual(await api.startOnboarding({ ...base, email: noInvite, invite: `inv_${"A".repeat(32)}` }), { ok: false, error: "start.err.inviteOnly" });
  assert.equal(await one(`select count(*)::int n from "user" where email = $1`, [noInvite]), 0);
  assert.deepEqual(await api.checkInvite({ token: "nonsense" }), { ok: false, error: "start.err.inviteOnly" });

  // הקישור בתוקף: הרמז והחבילה; ההרשמה מנצלת אותו, והשם מהרמז ממלא את הטיוטה
  assert.deepEqual(must(await api.checkInvite({ token })), { hint: "מפעל מוזמן", packageName: "עד 25 משתמשים" });
  const invited = await signUp(true, { invite: token });
  const state = must(await api.onboardingState());
  assert.equal(state.kind === "journey" && state.draft.factory.name, "מפעל מוזמן");
  // פעם שנייה — "כבר שימש"
  asUser("");
  assert.deepEqual(await api.startOnboarding({ ...base, email: `again-${id8()}@t.test`, invite: token }), { ok: false, error: "start.err.inviteUsed" });
  assert.deepEqual(await api.checkInvite({ token }), { ok: false, error: "start.err.inviteUsed" });

  // המפעל נוצר עם החבילה מההזמנה (פיילוט)
  asUser(invited.userId);
  await walk(fullDraft("מפעל מוזמן"));
  const plantId = ((await raw(`select plant_id from onboarding_journeys where user_id = $1`, [invited.userId]))[0] as { plant_id: string }).plant_id;
  assert.deepEqual(await raw(`select package_id, status from plant_subscriptions where plant_id = $1`, [plantId]), [{ package_id: "up_to_25", status: "pilot" }]);

  // פג תוקף / בוטל
  asUser("");
  const expired = await newInvite({ expires: "now() - interval '1 minute'" });
  assert.deepEqual(await api.startOnboarding({ ...base, email: `exp-${id8()}@t.test`, invite: expired }), { ok: false, error: "start.err.inviteExpired" });
  asUser(gl.userId);
  const toRevoke = must(await api.createInvite({ hint: "יבוטל" }));
  must(await api.revokeInvite({ id: toRevoke.id }));
  assert.equal((await api.revokeInvite({ id: made.id })).ok, false, "a used invitation can't be revoked");
  asUser("");
  assert.deepEqual(await api.startOnboarding({ ...base, email: `rev-${id8()}@t.test`, invite: new URL(toRevoke.url).searchParams.get("invite")! }), { ok: false, error: "start.err.inviteOnly" });

  // היומן: נוצרה, נפתחה, נוצלה, נדחתה, המפעל נוצר; ובמסך — מצב לכל הזמנה
  asUser(gl.userId);
  list = must(await api.listInvites());
  const row = list.find((i) => i.id === made.id)!;
  assert.equal(row.status, "used");
  assert.equal(row.plantId, plantId);
  assert.deepEqual([...new Set(row.events.map((e) => e.action))].sort(), ["created", "opened", "plant", "refused", "used"]);
  assert.equal(list.find((i) => i.id === toRevoke.id)?.status, "revoked");
  assert.ok(list.find((i) => i.id === toRevoke.id)!.events.some((e) => e.action === "revoked"));
});

test("email squatting closed: an account opened at /start that never confirmed its email within 24 h frees the address; a confirmed one, a younger one or one with a plant keeps it; team managers are created unconfirmed", async () => {
  await goldLetter();
  const squat = await signUp(false);
  asUser("");
  const base = { name: "הבעלים האמיתי", password: "owner-pass-1", lang: "he", consent: true };
  // פחות מ־24 שעות — עדיין תפוס
  assert.deepEqual(await api.startOnboarding({ ...base, email: squat.email, invite: await newInvite() }), { ok: false, error: "start.err.emailTaken" });
  await raw(`update onboarding_journeys set started_at = now() - interval '25 hours' where user_id = $1`, [squat.userId]);
  must(await api.startOnboarding({ ...base, email: squat.email, invite: await newInvite() }));
  assert.equal(await one(`select count(*)::int n from "user" where id = $1`, [squat.userId]), 0, "the abandoned account is gone");
  assert.equal(await one(`select count(*)::int n from "user" where lower(email) = $1`, [squat.email]), 1);
  // מאושר, גם אם ישן — נשאר תפוס
  const confirmed = await signUp(true);
  await raw(`update onboarding_journeys set started_at = now() - interval '3 days' where user_id = $1`, [confirmed.userId]);
  asUser("");
  assert.deepEqual(await api.startOnboarding({ ...base, email: confirmed.email, invite: await newInvite() }), { ok: false, error: "start.err.emailTaken" });
  // מנהלים בצוות שבעל המפעל הקליד — לא מאושרים (המייל לא אומת); עובדים בשם משתמש — כמו קודם
  asUser(confirmed.userId);
  const d = fullDraft(`מפעל צוות ${id8()}`);
  await walk(d);
  must(await api.finishOnboarding());
  const ron = d.team.find((m) => m.role === "admin")!.email;
  assert.deepEqual(await raw(`select "emailVerified" as v from "user" where email = $1`, [ron]), [{ v: false }]);
});

test("team step (13.12): print / prepress managers, a screen language and a phone per person; a bad phone stops the step; the accounting choice is cleaned and never carries a file number for \"none\"", () => {
  const d = emptyDraft("he");
  d.team = [
    { key: "a", name: "דנה הדפסה", email: "dana@p.test", role: "print", lang: "en", phone: "+972 50-1234567" },
    { key: "b", name: "אבי קדם", email: "avi@p.test", role: "prepress", lang: "", phone: "" },
  ];
  assert.deepEqual(stepProblems(10, d), []);
  assert.deepEqual(memberRoleOf("print"), { role: "manager", roles: "print" });
  assert.deepEqual(memberRoleOf("prepress"), { role: "manager", roles: "prepress" });
  d.team[1]!.phone = "abc";
  assert.deepEqual(stepProblems(10, d), ["start.err.teamPhone"]);
  const read = readDraft({ ...d, team: [{ ...d.team[0], lang: "xx" }], finance: { system: "none", fileNo: "1", contact: "x" } });
  assert.equal(read.team[0]!.lang, "", "an unknown language = the plant's");
  assert.deepEqual(read.finance, { system: "none", fileNo: "", contact: "" });
  assert.deepEqual(readDraft({}).finance, { system: "", fileNo: "", contact: "" }, "a draft from before 13.12");
  assert.equal(financeRequest({ system: "other", fileNo: "", contact: "" }), "accounting: other");
  assert.equal(financeRequest({ system: "none", fileNo: "", contact: "" }), "");
});

test("the wizard counts its real steps (manuals stage 3, 16.12: it said 'step n of 9' and 'five steps' with 11 steps)", async () => {
  const { START_STEPS } = await import("@/lib/mes/rules/onboarding");
  const { makeT } = await import("@/lib/i18n/t");
  for (const lang of ["he", "en"] as const) {
    const t = makeT(lang).t;
    assert.ok(t("start.stepOf", { n: 3, total: START_STEPS }).includes(String(START_STEPS)), `${lang}: step of`);
    assert.ok(t("start.sub", { n: START_STEPS }).includes(String(START_STEPS)), `${lang}: steps in the intro`);
    assert.ok(!t("start.stepOf", { n: 3, total: START_STEPS }).includes(" 9"), `${lang}: not a fixed 9`);
  }
});
