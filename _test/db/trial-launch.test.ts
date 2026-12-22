// מפעלי ניסיון — חמשת הפערים לפני שהקישור יוצא החוצה (משתמש, 20.10.2026: "תסגור את חמשת הפערים לפני ההעלאה: אימות מייל,
// BotID, הודעת פרטיות, מדיניות מחיקה, איפוס סשנים. כל אחד עם בדיקה"). כל בדיקה כאן נכשלת בלי התיקון שלה.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { setMailSender, type OutMail } from "@/lib/mes/mail/send.server";
import { sealSecret } from "@/lib/mes/mail/secret.server";
import { afterPasswordReset } from "@/lib/mes/mail/recovery.server";
import { isBotRequest, setBotCheck } from "@/lib/auth/bot-check.server";
import { useBlobStore } from "@/lib/mes/files/blob.server";
import { deleteTrialPlant, NotTrialPlant, trialHousekeeping } from "@/modules/trial_demo/server/care.server";
import { openingQuote, trialDay, trialDeletesAt, TRIAL_DAYS, TRIAL_DELETE_AFTER_DAYS, TRIAL_PRIVACY_VERSION, TRIAL_READINGS } from "@/modules/trial_demo/rules/trial";
import { trialPrivacy } from "@/modules/trial_demo/rules/trial-privacy";
import { trialText } from "@/modules/trial_demo/rules/trial-text";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const id8 = () => crypto.randomUUID().slice(0, 8);
const en = trialText("en");
const he = trialText("he");
const names = { customer: en.exampleCustomer, description: en.examplePack };
const one = async (text: string, params: unknown[] = []) => Number(((await raw(text, params))[0] as { n: number }).n);

/** אות הזהב: בעלים, ותיבת Gmail מחוברת — ה־OUT של GOLD FLOW. מפעל הבית — נפתח פעם אחת בקובץ (רק הבעלים שלו רואה את לוח Trial plants) */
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
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values ($1, $2, 'gmail', 'office@gold.test', 'connected', 'gmail', $3)`, [`gmail-${p.plantId}`, p.plantId, sealSecret("abcdabcdabcdabcd")]);
  return { userId, plantId: p.plantId };
}

/** הדלת. המייל לא מאושר, אלא אם verified */
async function openTrial(over: Record<string, unknown> = {}, verified = false): Promise<{ userId: string; plantId: string; email: string }> {
  asUser("");
  const email = `buyer-${id8()}@outside.test`;
  const started = must(await api.startTrial({ name: "Dana Buyer", email, password: "buyer-pass-1", plantName: "Dana Packaging", country: "Cyprus", demoAck: true, lang: "en", ...over }));
  const userId = ((await raw(`select user_id from trial_plants where plant_id = $1`, [started.plantId]))[0] as { user_id: string }).user_id;
  if (verified) await raw(`update trial_plants set email_verified_at = now(), verify_hash = '' where plant_id = $1`, [started.plantId]);
  asUser(userId);
  return { userId, plantId: started.plantId, email };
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

const FAKE_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("x".repeat(192)), Buffer.from([0xff, 0xd9])]);
async function readThrough(kind: "pack" | "order"): Promise<{ type: string; fileId?: string; used?: number }[]> {
  const res = (await api.readOrderStream({ name: "photo.jpg", mime: "image/jpeg", data: FAKE_JPEG.toString("base64"), kind })) as unknown as Response;
  return (await res.text())
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

test("email verification: the trial opens at once, but the 8 readings open only after the link sent through GOLD FLOW's OUT (48 hours, one use); send again replaces the link", async () => {
  await goldLetter();
  const mail = catchMail();
  try {
    const t = await openTrial();
    assert.equal(((await raw(`select "emailVerified" as v from "user" where id = $1`, [t.userId]))[0] as { v: boolean }).v, false, "not verified at the door");
    // הקישור יצא לקונה, מתיבת GOLD FLOW
    assert.equal(mail.sent.length, 1);
    assert.deepEqual(mail.sent[0]!.mail.to, [t.email]);
    assert.equal(mail.sent[0]!.from, "office@gold.test");
    assert.equal(mail.sent[0]!.mail.subject, en.verifyMailSubject);
    const link1 = linkIn(mail.sent[0]!.mail);
    assert.equal(link1.pathname, "/trial/verify");
    assert.equal(link1.searchParams.get("lang"), "en");
    const token1 = link1.searchParams.get("token")!;
    assert.ok(token1.length >= 40);
    const stored = ((await raw(`select verify_hash from trial_plants where plant_id = $1`, [t.plantId]))[0] as { verify_hash: string }).verify_hash;
    assert.ok(stored && !stored.includes(token1), "only a hash of the link is stored");

    // לפני האישור: קריאה נדחית ולא נספרת; הדוגמה עובדת
    const state = must(await api.trialState());
    assert.equal(state.emailVerified, false);
    await assert.rejects(() => readThrough("pack"), (e: Error) => e.message === en.verifyFirst(t.email));
    assert.equal(await one(`select readings as n from trial_plants where plant_id = $1`, [t.plantId]), 0);
    assert.equal(await one(`select count(*)::int as n from trial_files where plant_id = $1`, [t.plantId]), 0);
    must(await api.saveTrialQuote({ input: openingQuote(state.machines[0]!, null, names), fileId: "", machineId: "m1" }));

    // קישור שגוי
    asUser("");
    assert.deepEqual(await api.verifyTrialEmail({ token: "not-the-token", lang: "en" }), { ok: false, error: en.verifyBad });
    // "שלחו שוב" בתוך דקה — נדחה; אחרי דקה — קישור חדש, והקודם מפסיק לעבוד
    asUser(t.userId);
    assert.deepEqual(await api.resendTrialVerify(), { ok: false, error: en.verifyWait });
    await raw(`update trial_plants set verify_sent_at = now() - interval '2 minutes' where plant_id = $1`, [t.plantId]);
    must(await api.resendTrialVerify());
    assert.equal(mail.sent.length, 2);
    const token2 = linkIn(mail.sent[1]!.mail).searchParams.get("token")!;
    assert.notEqual(token2, token1);
    asUser("");
    assert.equal(((await api.verifyTrialEmail({ token: token1, lang: "en" })) as R<unknown>).ok, false, "the first link stopped working");
    // פג תוקף אחרי 48 שעות
    await raw(`update trial_plants set verify_sent_at = now() - interval '49 hours' where plant_id = $1`, [t.plantId]);
    assert.equal(((await api.verifyTrialEmail({ token: token2, lang: "en" })) as R<unknown>).ok, false, "expired");
    await raw(`update trial_plants set verify_sent_at = now() - interval '47 hours' where plant_id = $1`, [t.plantId]);
    assert.deepEqual(must(await api.verifyTrialEmail({ token: token2, lang: "en" })), { lang: "en" });
    // לשימוש אחד
    assert.equal(((await api.verifyTrialEmail({ token: token2, lang: "en" })) as R<unknown>).ok, false, "one use");
    assert.equal(((await raw(`select "emailVerified" as v from "user" where id = $1`, [t.userId]))[0] as { v: boolean }).v, true);

    // אחרי האישור: הקריאה נפתחת ונספרת; "שלחו שוב" לא שולח
    asUser(t.userId);
    assert.equal(must(await api.trialState()).emailVerified, true);
    const events = await readThrough("pack");
    assert.equal(events[0]!.type, "trial");
    assert.equal(events[0]!.used, 1);
    assert.deepEqual(must(await api.resendTrialVerify()), { sent: false });
    assert.equal(mail.sent.length, 2);

    // עד 5 קישורים לניסיון
    const u = await openTrial({ lang: "he" });
    await raw(`update trial_plants set verify_sends = 5, verify_sent_at = now() - interval '1 hour' where plant_id = $1`, [u.plantId]);
    assert.deepEqual(await api.resendTrialVerify(), { ok: false, error: he.verifyTooMany });
  } finally {
    mail.stop();
  }
});

test("BotID: a request Vercel BotID marks as a bot opens nothing; a person opens a trial; outside Vercel there is no check; the door protects exactly the startTrial call", async () => {
  const email = `bot-${id8()}@outside.test`;
  setBotCheck(async () => ({ isBot: true }));
  try {
    asUser("");
    const base = { name: "Bot", email, password: "buyer-pass-1", plantName: "Bot Plant", country: "Cyprus", demoAck: true };
    assert.deepEqual(await api.startTrial({ ...base, lang: "en" }), { ok: false, error: en.botBlocked });
    assert.deepEqual(await api.startTrial({ ...base, lang: "he" }), { ok: false, error: he.botBlocked });
    assert.equal(await one(`select count(*)::int as n from "user" where email = $1`, [email]), 0, "no user");
    assert.equal(await one(`select count(*)::int as n from trial_plants where email = $1`, [email]), 0, "no plant");
    setBotCheck(async () => ({ isBot: false }));
    must(await api.startTrial({ ...base, lang: "en" }));
    assert.equal(await one(`select count(*)::int as n from trial_plants where email = $1`, [email]), 1);
  } finally {
    setBotCheck(null);
  }
  const saved = process.env.VERCEL;
  delete process.env.VERCEL;
  try {
    assert.equal(await isBotRequest(), false, "no BotID outside Vercel");
  } finally {
    if (saved !== undefined) process.env.VERCEL = saved;
  }
  // הדפדפן מצרף את האתגר רק לבקשת הפתיחה, ורק באתר שנבנה לייצור
  const door = readFileSync("src/modules/trial_demo/ui/trial-ui.tsx", "utf8");
  assert.match(door, /if \(!import\.meta\.env\.PROD\) return;\s*void import\("botid\/client\/core"\)\.then\(\(\{ initBotId \}\) => initBotId\(\{ protect: \[\{ path: startTrial\.url, method: "POST" \}\] \}\)\)/);
});

test("privacy notice: the door records which notice version was shown and when; news emails only when that separate box is ticked; the notice says what the code does, in both languages", async () => {
  const gl = await goldLetter();
  const a = await openTrial();
  const b = await openTrial({ marketing: true });
  const c = await openTrial({ marketing: "yes" });
  const rows = (await raw(`select plant_id, privacy_version, privacy_at, marketing_ok, marketing_at from trial_plants where plant_id = any($1)`, [[a.plantId, b.plantId, c.plantId]])) as {
    plant_id: string;
    privacy_version: string;
    privacy_at: Date | null;
    marketing_ok: boolean;
    marketing_at: Date | null;
  }[];
  const of = (id: string) => rows.find((r) => r.plant_id === id)!;
  for (const r of rows) {
    assert.equal(r.privacy_version, TRIAL_PRIVACY_VERSION);
    assert.ok(r.privacy_at, "when the notice was shown");
  }
  assert.equal(of(a.plantId).marketing_ok, false, "not ticked — no news");
  assert.equal(of(a.plantId).marketing_at, null);
  assert.equal(of(b.plantId).marketing_ok, true);
  assert.ok(of(b.plantId).marketing_at, "when the news box was ticked");
  assert.equal(of(c.plantId).marketing_ok, false, "only an explicit tick is consent");
  // הלוח מראה למי מותר לשלוח עדכונים ומי אישר מייל
  asUser(gl.userId);
  const board = must(await api.listTrialPlants());
  assert.equal(board.find((r) => r.plantId === b.plantId)!.marketing, true);
  assert.equal(board.find((r) => r.plantId === a.plantId)!.marketing, false);
  assert.equal(board.find((r) => r.plantId === a.plantId)!.verified, false);
  // ההודעה: אותם סעיפים בשתי השפות, והמספרים מהקוד
  const docs = { en: trialPrivacy("en"), he: trialPrivacy("he") };
  for (const [lang, doc] of Object.entries(docs)) {
    const text = JSON.stringify(doc);
    assert.equal(doc.privacy.length, 7, lang);
    assert.equal(doc.terms.length, 3, lang);
    assert.ok(doc.version.includes(TRIAL_PRIVACY_VERSION), lang);
    for (const n of [TRIAL_DAYS, TRIAL_DELETE_AFTER_DAYS, TRIAL_READINGS]) assert.ok(text.includes(String(n)), `${lang}: ${n}`);
    assert.ok(text.includes("Vercel AI Gateway"), `${lang}: the AI processor`);
    // מי אחראי למידע (בעלים, 20.10.2026: "Gold letter Ltd, Israel, B/N 519000038") — בסעיף הראשון
    assert.ok(doc.privacy[0]!.items[0]!.includes("Gold Letter Ltd") && doc.privacy[0]!.items[0]!.includes("519000038"), `${lang}: the company and its number`);
    // לאן פונים (בעלים, 20.10.2026: "כתובת מייל שלי user3@example.com") — ב"מי אנחנו" וב"הזכויות שלכם"
    assert.ok(doc.privacy[0]!.items.some((i) => i.includes("user3@example.com")), `${lang}: contact email in who we are`);
    assert.ok(doc.privacy.at(-1)!.items.some((i) => i.includes("user3@example.com")), `${lang}: contact email in your rights`);
    assert.ok(text.includes(trialText(lang as "en" | "he").deleteMine), `${lang}: the delete button by its name`);
  }
  // הדלת מקשרת להודעה ומציגה את תיבת הדיוור
  const door = readFileSync("src/modules/trial_demo/ui/trial-ui.tsx", "utf8");
  assert.match(door, /href=\{`\/trial\/privacy\?lang=\$\{lang\}`\}/);
  assert.match(door, /checked=\{form\.marketing\}/);
});

test("deletion: reminders once before the lock and before the deletion (only to a confirmed email); 60 days after the lock the trial plant and everything in it is gone; Gold Letter is never touched; the buyer can delete it", async () => {
  const gl = await goldLetter();
  must(await api.createPurchaseOrder({ customer: "לקוח של אות הזהב", orderNo: `GL-${id8()}`, dueDate: "2026-12-01", lines: [{ itemCode: "GL1", description: "קרטון", qty: 1000 }], fileName: "gl.pdf", fileMime: "application/pdf", fileData: Buffer.from("%PDF gl").toString("base64"), spec: {} }));
  const blobs = new Map<string, Buffer>();
  useBlobStore({
    put: async (p, body) => (blobs.set(p, body), p),
    get: async (p) => (blobs.has(p) ? { bytes: blobs.get(p)!, contentType: "application/octet-stream" } : null),
    removePrefix: async (prefix) => {
      const gone = [...blobs.keys()].filter((k) => k.startsWith(prefix));
      for (const k of gone) blobs.delete(k);
      return gone.length;
    },
  });
  const mail = catchMail();
  try {
    // מפעל ניסיון עם הכל: הצעה, קריאה, הזמנה עם קובץ, התחברות, אסימון שחזור, וקובץ ב־Blob
    const t = await openTrial({}, true);
    const state = must(await api.trialState());
    must(await api.saveTrialQuote({ input: openingQuote(state.machines[0]!, null, names), fileId: "", machineId: "m1" }));
    const fileId = (await readThrough("order"))[0]!.fileId!;
    must(await api.confirmTrialOrder({ fileId, customer: "Buyer's customer", orderNo: "PO-1", lines: [{ itemCode: "X1", description: "box", qty: 500 }], fileName: "po.pdf", fileMime: "application/pdf", fileData: Buffer.from("%PDF buyer").toString("base64") }));
    await raw(`insert into "session" (id, "expiresAt", token, "updatedAt", "userId") values ($1, now() + interval '1 day', $2, now(), $3)`, [`s-${id8()}`, `tok-${id8()}`, t.userId]);
    await raw(`insert into "verification" (id, identifier, value, "expiresAt") values ($1, $2, $3, now() + interval '1 hour')`, [`v-${id8()}`, `reset-password:${id8()}`, t.userId]);
    blobs.set(`plants/${t.plantId}/x/1.jpg`, Buffer.from("a"));
    blobs.set(`plants/${gl.plantId}/materials/1.jpg`, Buffer.from("b"));
    // טבלה עתידית עם plant_id בלי on delete cascade — גם ממנה לא נשארת שארית
    await raw(`create table if not exists future_probe (id text primary key, plant_id text not null)`);
    await raw(`insert into future_probe (id, plant_id) values ($1, $2), ($3, $4)`, [`f-${id8()}`, t.plantId, `f-${id8()}`, gl.plantId]);
    assert.equal(await one(`select count(*)::int as n from order_files where plant_id = $1`, [t.plantId]), 1);
    mail.sent.length = 0;

    // 2 ימים לפני הנעילה — תזכורת אחת
    await raw(`update trial_plants set locks_at = now() + interval '2 days' where plant_id = $1`, [t.plantId]);
    const unconfirmed = await openTrial();
    await raw(`update trial_plants set locks_at = now() + interval '2 days' where plant_id = $1`, [unconfirmed.plantId]);
    mail.sent.length = 0;
    assert.deepEqual(await trialHousekeeping(), { lockMails: 1, deleteMails: 0, deleted: 0 });
    assert.equal(mail.sent.length, 1, "only the confirmed email");
    assert.deepEqual(mail.sent[0]!.mail.to, [t.email]);
    assert.equal(mail.sent[0]!.mail.subject, en.lockMailSubject);
    const locksAt = ((await raw(`select locks_at from trial_plants where plant_id = $1`, [t.plantId]))[0] as { locks_at: Date }).locks_at;
    assert.ok(mail.sent[0]!.mail.text.includes(trialDay(trialDeletesAt(locksAt), "en")), "says when it is deleted");
    assert.deepEqual(await trialHousekeeping(), { lockMails: 0, deleteMails: 0, deleted: 0 }, "once");

    // 55 יום אחרי הנעילה — תזכורת לפני המחיקה, פעם אחת; עוד לא נמחק
    await raw(`update trial_plants set locks_at = now() - interval '55 days' where plant_id = $1`, [t.plantId]);
    assert.deepEqual(await trialHousekeeping(), { lockMails: 0, deleteMails: 1, deleted: 0 });
    assert.equal(mail.sent.at(-1)!.mail.subject, en.deleteMailSubject);
    assert.deepEqual(await trialHousekeeping(), { lockMails: 0, deleteMails: 0, deleted: 0 });
    assert.equal(await one(`select count(*)::int as n from plants where id = $1`, [t.plantId]), 1);

    // 61 יום אחרי הנעילה — נמחק כולו. אות הזהב בלי שינוי
    const tables = ((await raw(`select table_name from information_schema.columns where table_schema = 'public' and column_name = 'plant_id' order by 1`)) as { table_name: string }[]).map((r) => r.table_name);
    const countsOf = async (plantId: string) => Object.fromEntries(await Promise.all(tables.map(async (tb) => [tb, await one(`select count(*)::int as n from "${tb}" where plant_id = $1`, [plantId])] as const)));
    const glBefore = await countsOf(gl.plantId);
    assert.ok(Object.values(await countsOf(t.plantId)).reduce((s, n) => s + n, 0) > 10, "the trial plant had rows in many tables");
    await raw(`update trial_plants set locks_at = now() - interval '61 days' where plant_id = $1`, [t.plantId]);
    assert.deepEqual(await trialHousekeeping(), { lockMails: 0, deleteMails: 0, deleted: 1 });
    const left = Object.entries(await countsOf(t.plantId)).filter(([, n]) => n > 0);
    assert.deepEqual(left, [], "no row with the trial plant_id in any table");
    assert.equal(await one(`select count(*)::int as n from plants where id = $1`, [t.plantId]), 0);
    for (const [table, col] of [["user", "id"], ["account", "userId"], ["session", "userId"], ["members", "user_id"], ["verification", "value"]] as const) {
      assert.equal(await one(`select count(*)::int as n from "${table}" where "${col}" = $1`, [t.userId]), 0, table);
    }
    assert.deepEqual([...blobs.keys()], [`plants/${gl.plantId}/materials/1.jpg`], "the trial plant's Blob files are gone, Gold Letter's stay");
    assert.deepEqual(await countsOf(gl.plantId), glBefore, "Gold Letter untouched");
    assert.equal(await one(`select count(*)::int as n from "user" where id = $1`, [gl.userId]), 1);
    // מפעל רגיל לא נמחק אף פעם
    await assert.rejects(() => deleteTrialPlant(gl.plantId), NotTrialPlant);
    assert.deepEqual(await countsOf(gl.plantId), glBefore);

    // אין תיבת שליחה מחוברת — התזכורת לא מסומנת, וננסה בלילה הבא
    const v = await openTrial({}, true);
    await raw(`update trial_plants set locks_at = now() + interval '2 days' where plant_id = $1`, [v.plantId]);
    // (גם התיבות של אות הזהב מהבדיקות הקודמות בקובץ)
    await raw(`update mailboxes set status = 'disconnected' where status = 'connected'`);
    assert.equal((await trialHousekeeping()).lockMails, 0);
    assert.equal(((await raw(`select lock_mail_at from trial_plants where plant_id = $1`, [v.plantId]))[0] as { lock_mail_at: Date | null }).lock_mail_at, null);
    await raw(`update mailboxes set status = 'connected' where plant_id = $1`, [gl.plantId]);
    assert.equal((await trialHousekeeping()).lockMails, 1);

    // הקונה מוחק בעצמו — גם אחרי הנעילה; משתמש של מפעל רגיל לא יכול
    const w = await openTrial({}, true);
    await raw(`update trial_plants set locks_at = now() - interval '1 day' where plant_id = $1`, [w.plantId]);
    assert.deepEqual(must(await api.deleteMyTrial()), { deleted: true });
    assert.equal(await one(`select count(*)::int as n from plants where id = $1`, [w.plantId]), 0);
    assert.equal(await one(`select count(*)::int as n from "user" where id = $1`, [w.userId]), 0);
    asUser(gl.userId);
    assert.equal(((await api.deleteMyTrial()) as R<unknown>).ok, false);
    assert.equal(await one(`select count(*)::int as n from plants where id = $1`, [gl.plantId]), 1);
  } finally {
    mail.stop();
    useBlobStore(null);
  }
});

test("password reset of a trial buyer: every session is closed and a 'password changed' email goes to the buyer through GOLD FLOW's OUT; a plant user's sessions stay; better-auth calls it after the reset", async () => {
  const gl = await goldLetter();
  const t = await openTrial({ lang: "he" }, true);
  const session = (userId: string) => raw(`insert into "session" (id, "expiresAt", token, "updatedAt", "userId") values ($1, now() + interval '1 day', $2, now(), $3)`, [`s-${id8()}`, `tok-${id8()}`, userId]);
  await session(t.userId);
  await session(t.userId);
  await session(gl.userId);
  const mail = catchMail();
  try {
    await afterPasswordReset({ id: t.userId, email: t.email, name: "Dana Buyer" });
    assert.equal(await one(`select count(*)::int as n from "session" where "userId" = $1`, [t.userId]), 0, "every device signed out");
    assert.equal(await one(`select count(*)::int as n from "session" where "userId" = $1`, [gl.userId]), 1);
    assert.equal(mail.sent.length, 1);
    assert.deepEqual(mail.sent[0]!.mail.to, [t.email]);
    assert.equal(mail.sent[0]!.from, "office@gold.test", "GOLD FLOW's OUT");
    assert.equal(mail.sent[0]!.mail.subject, he.pwMailSubject, "in the buyer's language");
    // משתמש של מפעל רגיל: בלי שינוי ובלי מייל
    await afterPasswordReset({ id: gl.userId, email: `${gl.userId}@gold.test`, name: "תם" });
    assert.equal(await one(`select count(*)::int as n from "session" where "userId" = $1`, [gl.userId]), 1);
    assert.equal(mail.sent.length, 1);
  } finally {
    mail.stop();
  }
  // better-auth קורא לזה אחרי קביעת הסיסמה, ועמוד הקביעה של הניסיון מוציא גם את הדפדפן
  assert.match(readFileSync("src/lib/auth/server.ts", "utf8"), /onPasswordReset: async \(\{ user \}[^)]*\) => \{\s*const \{ afterPasswordReset \} = await import\("@\/lib\/mes\/mail\/recovery\.server"\);\s*await afterPasswordReset\(user\);/);
  assert.match(readFileSync("src/routes/reset-password.tsx", "utf8"), /authClient\.resetPassword\([\s\S]{0,400}await authClient\.signOut\(\)/);
});
