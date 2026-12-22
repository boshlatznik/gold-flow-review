// פניות תמיכה של מפעל לקוח (הבעלים 9.12.2026: "אני רוצה אפשרות חיבור לסוכן AI, אני רוצה מייל אוטומטי אלי, אם כל תקלה"; מיגרציה 0347,
// rules/support.ts, support*.server.ts, api/support.ts). כל בדיקה כאן נכשלת בלי השינוי: אין support_issues, אין api/support.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { setMailSender, type OutMail } from "@/lib/mes/mail/send.server";
import { sealSecret } from "@/lib/mes/mail/secret.server";
import { captureImportResult, captureIssue, captureServerError, forgetSupportCache, scanStuck } from "@/lib/mes/support.server";
import { flushSupportMail } from "@/lib/mes/support-mail.server";
import { setSupportAiFetcher, SUPPORT_CHAT_MODEL, SUPPORT_DIAG_MODEL } from "@/lib/mes/support-ai.server";
import { MesError } from "@/lib/mes/api/core";
import { aiRoute, modelFor } from "@/lib/mes/ai/client";
import { AI_PER_DAY, MAIL_PER_HOUR, planMail, redact, redactDeep, SUPPORT_KINDS, type SupportKind } from "@/lib/mes/rules/support";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re: RegExp): void {
  assert.equal(r.ok, false, "expected a refusal");
  if (!r.ok) assert.match(String(r.error), re);
}
const id8 = () => crypto.randomUUID().slice(0, 8);
const one = async (text: string, params: unknown[] = []) => Number(((await raw(text, params))[0] as { n: number }).n);

/** שום מייל לא יוצא לרשת בקובץ הזה: בלי catchMail — נבלע */
const swallow = async () => undefined;
setMailSender(swallow);

/** המיילים שנשלחו (במקום Gmail) */
function catchMail(): { sent: { from: string; mail: OutMail }[]; stop: () => void } {
  const sent: { from: string; mail: OutMail }[] = [];
  setMailSender(async (from, mail) => {
    sent.push({ from: from.address, mail });
  });
  return { sent, stop: () => setMailSender(swallow) };
}

async function newUser(name: string): Promise<{ userId: string; email: string }> {
  const userId = `u-${id8()}`;
  const email = `${userId}@test.example`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [userId, name, email]);
  return { userId, email };
}

/** מפעל הבית (אות הזהב — נפתח ראשון): בעלים + מנהל אדמיניסטרציה, ותיבת Gmail מחוברת (ה־OUT של GOLD FLOW) */
let homeP: Promise<{ ownerId: string; ownerEmail: string; adminId: string; plantId: string }> | null = null;
function home() {
  homeP ??= (async () => {
    const owner = await newUser("תם");
    asUser(owner.userId);
    const p = must(await api.bootstrap({ plantName: "אות הזהב" }));
    await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values ($1, $2, 'gmail', 'out@gold.test', 'connected', 'gmail', $3)`, [`gmail-${p.plantId}`, p.plantId, sealSecret("abcdabcdabcdabcd")]);
    const admin = await newUser("אדמין");
    await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'אדמין', 'manager', 'admin')`, [admin.userId, p.plantId]);
    return { ownerId: owner.userId, ownerEmail: owner.email, adminId: admin.userId, plantId: p.plantId };
  })();
  return homeP;
}

/** מפעל לקוח (edition 'pilot'): בעלים ועובד */
/** אותיות בלבד: 7 ספרות ברצף בשם היו נמחקות במייל ל־[n] (redact), והבדיקה נכשלה פעם ב־~30 ריצות */
const letters8 = () => id8().replace(/\d/g, (d) => "ghijklmnop"[Number(d)]!);

async function pilot(name = `מפעל לקוח ${letters8()}`): Promise<{ ownerId: string; plantId: string; name: string }> {
  await home();
  const owner = await newUser("דנה מנהלת");
  asUser(owner.userId);
  const p = must(await api.bootstrap({ plantName: name }));
  await raw(`update plants set edition = 'pilot' where id = $1`, [p.plantId]);
  forgetSupportCache();
  return { ownerId: owner.userId, plantId: p.plantId, name };
}

/** פניות שעוד לא יצאו במייל — לנקות בין בדיקות שסופרות מיילים */
async function clearPending() {
  await raw(`update support_issues set mailed_at = now() where mailed_at is null`);
}

test("redact: phones, emails, ID numbers, prices, addresses, links and internal ids are removed; the words and dates stay", () => {
  const s = redact("דנה כהן 050-1234567 user75@example.com ת.ז 123456782 מחיר: 12.50 ₪ 300 רחוב הרצל 12 https://x.example/a?b=1 wo-1a2b3c4d5e 2026-12-09 פקע 1234 +972 52 765 4321 USD 40 address: 5 Main Street");
  for (const leak of ["050-1234567", "dana@acme", "123456782", "12.50", "₪ 300", "הרצל 12", "https://", "1a2b3c4d5e", "765 4321", "USD 40", "Main Street"]) assert.ok(!s.includes(leak), `${leak} must not leak: ${s}`);
  for (const keep of ["דנה כהן", "2026-12-09", "פקע 1234", "[phone]", "[email]", "[id]", "[price]", "[address]", "[link]"]) assert.ok(s.includes(keep), `${keep} stays: ${s}`);
  const deep = redactDeep({ step: "3", phone: "050-1234567", customer_email: "a@b.co", price: 12, nested: { note: "call 0521234567", password: "x" } }) as Record<string, unknown>;
  assert.deepEqual(deep, { step: "3", nested: { note: "call [phone]" } });
});

test("capture: every event type of a customer plant becomes one support issue (redacted); an internal plant (Gold Letter) gets none", async () => {
  const gl = await home();
  const c = await pilot();
  for (const kind of Object.keys(SUPPORT_KINDS) as SupportKind[]) {
    const made = await captureIssue({ kind, plantId: c.plantId, userId: c.ownerId, screen: "/station/wo-1a2b3c4d5e", step: "3", what: `${kind} happened, call 050-7654321` }, { mail: false });
    assert.ok(made?.created, kind);
    const row = (await raw(`select kind, severity, status, screen, what from support_issues where id = $1`, [made!.id]))[0] as Record<string, string>;
    assert.equal(row.kind, kind);
    assert.equal(row.severity, SUPPORT_KINDS[kind]);
    assert.equal(row.status, "open");
    assert.equal(row.screen, "/station/:x", "the screen has no ids");
    assert.ok(!row.what.includes("7654321") && row.what.includes("[phone]"), row.what);
  }
  // אות הזהב (edition internal): כלום
  const before = await one(`select count(*)::int n from support_issues`);
  assert.equal(await captureIssue({ kind: "server_error", plantId: gl.plantId, what: "boom" }), null);
  await captureServerError(new Error("db exploded"), { plant: gl.plantId, screen: "/open" });
  asUser(gl.ownerId);
  assert.deepEqual(must(await api.reportSupportEvent({ kind: "client_error", screen: "/open", what: "x" })), { id: "" });
  assert.deepEqual(must(await api.supportStatus()), { on: false, unread: 0 });
  assert.equal(await one(`select count(*)::int n from support_issues`), before, "nothing stored for an internal plant");

  // תקלת שרת של מפעל לקוח — כן; MesError (הודעה למשתמש) — לא
  await captureServerError(new Error(`relation "orders" failed for לקוח סודי 0501234567`), { plant: c.plantId, screen: "/open" });
  await captureServerError(new MesError("הכמות לא תקינה"), { plant: c.plantId, screen: "/open" });
  const srv = (await raw(`select what from support_issues where plant_id = $1 and kind = 'server_error' and screen = '/open'`, [c.plantId])) as { what: string }[];
  assert.equal(srv.length, 1);
  assert.ok(!srv[0]!.what.includes("סודי") && !srv[0]!.what.includes("0501234567"), srv[0]!.what);

  // מהמסך: "משהו השתבש" ושלב באשף שנכשל
  asUser(c.ownerId);
  assert.ok(must(await api.reportSupportEvent({ kind: "client_error", screen: "/release", what: "TypeError: x is undefined" })).id);
  assert.ok(must(await api.reportSupportEvent({ kind: "wizard_step", screen: "/start", step: "5", what: "start.err.failed" })).id);
  // סוג שהמסך לא רשאי (מצב תקוע — רק השרת) נרשם כתקלה במסך
  const forged = must(await api.reportSupportEvent({ kind: "server_no_hello", screen: "/x", what: "forged" })).id;
  assert.equal(((await raw(`select kind from support_issues where id = $1`, [forged]))[0] as { kind: string }).kind, "client_error");

  // קליטה: 30% שורות שגויות — פנייה; 10% — לא
  assert.ok((await captureImportResult({ plantId: c.plantId, what: "customers.csv", total: 10, errorRows: 3 }, { now: new Date() }))?.created);
  assert.equal(await captureImportResult({ plantId: c.plantId, what: "items.csv", total: 10, errorRows: 1 }), null);
  await clearPending();
});

test("capture: a user in the /start wizard before the plant exists — an issue with no plant, tied to the user", async () => {
  await home();
  const u = await newUser("אשף");
  await raw(`insert into onboarding_journeys (id, user_id, step) values ($1, $2, 3)`, [`j-${id8()}`, u.userId]);
  asUser(u.userId);
  const status = must(await api.supportStatus());
  assert.equal(status.on, true);
  const id = must(await api.reportSupportEvent({ kind: "wizard_step", screen: "/start", what: "start.err.failed" })).id;
  const row = (await raw(`select plant_id, user_id, step, severity from support_issues where id = $1`, [id]))[0] as Record<string, string | null>;
  assert.deepEqual(row, { plant_id: null, user_id: u.userId, step: "3", severity: "high" }, "the wizard step comes from the journey");
  // משתמש בלי מפעל ובלי מסע — כלום
  const stranger = await newUser("זר");
  asUser(stranger.userId);
  assert.deepEqual(must(await api.reportSupportEvent({ kind: "client_error", what: "x" })), { id: "" });
  await clearPending();
});

test("dedupe: the same error in the same plant within the hour is one issue (occurrences counts); the next hour is a new one", async () => {
  const c = await pilot();
  const at = new Date("2026-12-09T10:05:00Z");
  const a = await captureIssue({ kind: "client_error", plantId: c.plantId, screen: "/open", what: "TypeError at line 12" }, { now: at, mail: false });
  const b = await captureIssue({ kind: "client_error", plantId: c.plantId, screen: "/open", what: "TypeError at line 13" }, { now: new Date("2026-12-09T10:40:00Z"), mail: false });
  assert.equal(b!.id, a!.id, "numbers do not make it a different error");
  assert.equal(b!.created, false);
  assert.equal(await one(`select occurrences n from support_issues where id = $1`, [a!.id]), 2);
  const next = await captureIssue({ kind: "client_error", plantId: c.plantId, screen: "/open", what: "TypeError at line 12" }, { now: new Date("2026-12-09T11:01:00Z"), mail: false });
  assert.notEqual(next!.id, a!.id);
  // פנייה ביד — תמיד חדשה
  const u1 = await captureIssue({ kind: "help_request", source: "user", plantId: c.plantId, what: "same" }, { mail: false });
  const u2 = await captureIssue({ kind: "help_request", source: "user", plantId: c.plantId, what: "same" }, { mail: false });
  assert.notEqual(u1!.id, u2!.id);
  await clearPending();
});

test("stuck states: a server paired 10+ minutes without hello, a failed pallet print, a released job with no next station → issues (once per hour)", async () => {
  const c = await pilot();
  // 10 דקות אחרי תחילת השעה הנוכחית: שתי הסריקות באותה שעה, בלי תלות בשעון של הריצה
  const now = new Date();
  now.setUTCMinutes(10, 0, 0);
  await raw(`insert into servers (id, plant_id, kind, name, public_key, paired_at) values ($1, $2, 'plant', 'PC-1', 'pk', $3)`, [`srv-${id8()}`, c.plantId, new Date(now.getTime() - 11 * 60_000).toISOString()]);
  await raw(`insert into servers (id, plant_id, kind, name, public_key, paired_at) values ($1, $2, 'plant', 'PC-new', 'pk', $3)`, [`srv-${id8()}`, c.plantId, new Date(now.getTime() - 3 * 60_000).toISOString()]);
  const printer = `pr-${id8()}`;
  await raw(`insert into printers (id, plant_id, name, queue_name) values ($1, $2, 'Zebra', $3)`, [printer, c.plantId, `q-${id8()}`]);
  await raw(`insert into print_jobs (id, plant_id, printer_id, pallet_id, center_id, status, error, finished_at) values ($1, $2, $3, 'pal-1', 'pack', 'failed', 'offline', now())`, [`pj-${id8()}`, c.plantId, printer]);
  asUser(c.ownerId);
  must(await api.createPurchaseOrder({ customer: "לקוח בדיקה", taxId: "", orderNo: `PO-${id8()}`, dueDate: "2027-01-30", lines: [{ itemCode: `IT-${id8()}`, description: "קופסה", qty: 100 }], spec: {} }));
  const wo = (await raw(`select id from work_orders where plant_id = $1 order by created_at desc limit 1`, [c.plantId]))[0] as { id: string };
  await raw(`update work_orders set status = 'released', created_at = now() - interval '2 hours' where id = $1`, [wo.id]);
  await raw(`update route_steps set status = 'done' where work_order_id = $1`, [wo.id]);
  const kinds = async () => ((await raw(`select kind from support_issues where plant_id = $1 order by kind`, [c.plantId])) as { kind: string }[]).map((r) => r.kind);
  assert.ok((await scanStuck({ now })) >= 3);
  assert.deepEqual(await kinds(), ["job_no_next", "pallet_print_failed", "server_no_hello"], "the server paired 3 minutes ago is not stuck yet");
  const rows = await one(`select count(*)::int n from support_issues where plant_id = $1`, [c.plantId]);
  await scanStuck({ now: new Date(now.getTime() + 60_000) });
  assert.equal(await one(`select count(*)::int n from support_issues where plant_id = $1`, [c.plantId]), rows, "the next scan in the same hour adds nothing");
  // release-1209: the state is still stuck an hour later — the open issue already says so: no new row (no hourly mail)
  await scanStuck({ now: new Date(now.getTime() + 61 * 60_000) });
  assert.equal(await one(`select count(*)::int n from support_issues where plant_id = $1`, [c.plantId]), rows, "an open issue of the same kind: no new one next hour");
  // resolved, and still stuck the next hour: none for a day
  await raw(`update support_issues set status = 'resolved', resolved_at = $2 where plant_id = $1`, [c.plantId, new Date(now.getTime() + 62 * 60_000).toISOString()]);
  await scanStuck({ now: new Date(now.getTime() + 121 * 60_000) });
  assert.equal(await one(`select count(*)::int n from support_issues where plant_id = $1`, [c.plantId]), rows, "resolved within a day: no new one");
  await clearPending();
});

test("a person's own issues: at most 6 an hour, and at most 2 of them urgent (release-1209)", async () => {
  await home();
  const c = await pilot();
  asUser(c.ownerId);
  const ids: string[] = [];
  for (let i = 0; i < 6; i++) ids.push(must(await api.openSupportIssue({ what: `בקשה ${i}`, screen: "/manage", lang: "he", history: [], urgent: true } as never)).id);
  const sev = (await raw(`select severity from support_issues where id = any($1::text[]) order by created_at`, [ids])) as { severity: string }[];
  assert.equal(sev.filter((r) => r.severity === "high").length, 2, "only the first two urgent ones are high");
  fails(await api.openSupportIssue({ what: "בקשה 7", screen: "/manage", lang: "he", history: [] } as never), /support\.err\.tooMany|הרבה פניות/);
  await clearPending();
});

test("email: a high issue sends one email at once to the platform owner (address from the DB), from GOLD FLOW's OUT, redacted, with the link; never twice", async () => {
  const gl = await home();
  const c = await pilot();
  await clearPending();
  const mail = catchMail();
  try {
    const made = await captureIssue({ kind: "wizard_step", plantId: c.plantId, userId: c.ownerId, userName: "דנה 058-0000010", screen: "/start", step: "5", what: "pairing failed for user75@example.com, price ₪ 400, רחוב הרצל 12" });
    assert.equal(mail.sent.length, 1, "high = immediately");
    const m = mail.sent[0]!;
    assert.equal(m.from, "out@gold.test");
    assert.deepEqual(m.mail.to, [gl.ownerEmail], "the platform owner's own address, from the user table");
    const all = `${m.mail.subject}\n${m.mail.text}`;
    for (const leak of ["dana@acme", "058-0000010", "400", "הרצל 12"]) assert.ok(!all.includes(leak), `${leak} must not be in the email`);
    assert.ok(all.includes(c.name) && all.includes("wizard_step") && all.includes("5"), "plant, what and step are there");
    assert.ok(all.includes(`/platform/issues?id=${made!.id}`));
    assert.equal(await one(`select count(*)::int n from support_sent_log where channel = 'mail' and $1 = any(issue_ids)`, [made!.id]), 1, "logged as sent");
    const logged = ((await raw(`select payload from support_sent_log where channel = 'mail' and $1 = any(issue_ids)`, [made!.id]))[0] as { payload: string }).payload;
    assert.ok(!logged.includes(gl.ownerEmail), "the log keeps no recipient address");
    await flushSupportMail();
    assert.equal(mail.sent.length, 1, "not sent again");
    // אותה תקלה שוב באותה שעה — לא עוד מייל
    await captureIssue({ kind: "wizard_step", plantId: c.plantId, userId: c.ownerId, screen: "/start", step: "5", what: "pairing failed for user75@example.com, price ₪ 400, רחוב הרצל 12" });
    assert.equal(mail.sent.length, 1);
  } finally {
    mail.stop();
  }
});

test("email: normal issues wait and go as one email per plant after 15 minutes; over 20 emails an hour → one digest, then nothing until the hour passes", async () => {
  await home();
  const a = await pilot();
  const b = await pilot();
  await clearPending();
  const mail = catchMail();
  try {
    const t0 = new Date();
    for (const [n, screen] of [[1, "/open"], [2, "/release"], [3, "/order"]] as const) await captureIssue({ kind: "client_error", plantId: a.plantId, screen, what: `err ${n}` }, { now: t0 });
    await captureIssue({ kind: "client_error", plantId: b.plantId, screen: "/x", what: "err b" }, { now: t0 });
    assert.equal(mail.sent.length, 0, "normal = not at once");
    await flushSupportMail({ now: new Date(t0.getTime() + 5 * 60_000) });
    assert.equal(mail.sent.length, 0, "not before 15 minutes");
    await flushSupportMail({ now: new Date(t0.getTime() + 16 * 60_000) });
    assert.equal(mail.sent.length, 2, "one email per plant");
    const forA = mail.sent.find((s) => s.mail.text.includes("err 1"))!;
    assert.ok(forA, mail.sent.map((s) => s.mail.subject).join(" | "));
    assert.ok(forA.mail.subject.includes("· 3 פניות ·"), `plant A's three issues in one email: ${forA.mail.subject}`);
    assert.ok(["err 1", "err 2", "err 3"].every((w) => forA.mail.text.includes(w)));

    // מכסה: 20 מיילים בשעה האחרונה — מה שנוסף יוצא כתקציר אחד, ואחריו כלום עד שהשעה עוברת
    await raw(`delete from support_sent_log where channel = 'mail'`);
    for (let i = 0; i < MAIL_PER_HOUR; i++) await raw(`insert into support_sent_log (channel, kind) values ('mail', 'issue')`);
    mail.sent.length = 0;
    await captureIssue({ kind: "pallet_print_failed", plantId: a.plantId, what: "sign 1" }, { mail: false });
    await captureIssue({ kind: "pairing_failed", plantId: b.plantId, what: "pair 2" }, { mail: false });
    await flushSupportMail();
    assert.equal(mail.sent.length, 1, "one digest");
    assert.ok(mail.sent[0]!.mail.subject.includes("תקציר"));
    assert.ok(mail.sent[0]!.mail.text.includes("sign 1") && mail.sent[0]!.mail.text.includes("pair 2"), "the digest holds both");
    await captureIssue({ kind: "pairing_failed", plantId: b.plantId, what: "pairing timed out" });
    assert.equal(mail.sent.length, 1, "no second digest in the same hour");
    assert.equal(await one(`select count(*)::int n from support_issues where what = 'pairing timed out' and mailed_at is null`), 1, "it waits");
  } finally {
    mail.stop();
    await raw(`delete from support_sent_log where channel = 'mail'`);
    await clearPending();
  }
});

test("planMail (pure): highs first, one batch per plant when due, the budget cut into one digest", () => {
  const now = new Date("2026-12-09T12:00:00Z");
  const old = new Date("2026-12-09T11:40:00Z");
  const fresh = new Date("2026-12-09T11:55:00Z");
  const items = planMail(
    [
      { id: "h1", plantKey: "A", severity: "high", firstAt: fresh },
      { id: "n1", plantKey: "A", severity: "normal", firstAt: old },
      { id: "n2", plantKey: "A", severity: "normal", firstAt: fresh },
      { id: "n3", plantKey: "B", severity: "normal", firstAt: fresh },
    ],
    { now, sentLastHour: 0, digestLastHour: false },
  );
  assert.deepEqual(items, [{ kind: "issue", ids: ["h1"], plantKey: "A" }, { kind: "batch", ids: ["n1", "n2"], plantKey: "A" }]);
  assert.deepEqual(planMail([{ id: "h1", plantKey: "A", severity: "high", firstAt: fresh }, { id: "h2", plantKey: "B", severity: "high", firstAt: fresh }], { now, sentLastHour: MAIL_PER_HOUR - 1, digestLastHour: false }), [
    { kind: "issue", ids: ["h1"], plantKey: "A" },
    { kind: "digest", ids: ["h2"] },
  ]);
  assert.deepEqual(planMail([{ id: "h1", plantKey: "A", severity: "high", firstAt: fresh }], { now, sentLastHour: MAIL_PER_HOUR + 1, digestLastHour: true }), []);
});

test("internal plant never emails: a Gold Letter error makes no issue and no email, even with the platform owner and the OUT box in place", async () => {
  const gl = await home();
  await clearPending();
  const mail = catchMail();
  try {
    await captureIssue({ kind: "wizard_step", plantId: gl.plantId, what: "x" });
    await captureServerError(new Error("boom"), { plant: gl.plantId });
    await flushSupportMail({ now: new Date(Date.now() + 3600_000) });
    assert.equal(mail.sent.length, 0);
    assert.equal(await one(`select count(*)::int n from support_issues where plant_id = $1`, [gl.plantId]), 0);
  } finally {
    mail.stop();
  }
});

test("/platform/issues is for the platform owner only (the owner of the home plant): a customer owner and another Gold Letter manager are refused", async () => {
  const gl = await home();
  const c = await pilot();
  asUser(c.ownerId);
  assert.deepEqual(await api.platformIssues({}), { ok: false, error: "support.err.platformOnly" });
  assert.deepEqual(await api.answerIssue({ id: "x", text: "y" }), { ok: false, error: "support.err.platformOnly" });
  asUser(gl.adminId);
  assert.deepEqual(await api.platformIssues({}), { ok: false, error: "support.err.platformOnly" });
  assert.deepEqual(await api.resolveIssue({ id: "x" }), { ok: false, error: "support.err.platformOnly" });
  asUser(gl.ownerId);
  assert.ok(Array.isArray(must(await api.platformIssues({})).rows));
});

test("answer: the platform owner answers → the customer sees it in the help panel (unread), gets an in-app notice (task + bell); resolve and reopen", async () => {
  const gl = await home();
  const c = await pilot();
  asUser(c.ownerId);
  const id = must(await api.openSupportIssue({ what: "המדפסת לא מדפיסה, הטלפון שלי 058-0000011", screen: "/manage", lang: "he", history: [{ role: "user", text: "למה השלט לא יוצא?" }, { role: "assistant", text: "בדקו שהמדפסת מחוברת" }] })).id;
  const row = (await raw(`select source, what, ai_summary, conversation from support_issues where id = $1`, [id]))[0] as { source: string; what: string; ai_summary: string; conversation: unknown[] };
  assert.equal(row.source, "user");
  assert.ok(!row.what.includes("9998888"));
  assert.ok(row.ai_summary.includes("למה השלט לא יוצא") && row.ai_summary.includes("בדקו שהמדפסת מחוברת"), "the chat summary is attached");
  assert.equal(row.conversation.length, 2);

  asUser(gl.ownerId);
  const list = must(await api.platformIssues({ status: "open", plant: c.plantId }));
  assert.ok(list.rows.some((r) => r.id === id));
  const detail = must(await api.platformIssue({ id }));
  assert.ok(detail.messages.length >= 2);
  must(await api.answerIssue({ id, text: "חברו את המדפסת מחדש בניהול ← מדפסות" }));

  asUser(c.ownerId);
  assert.deepEqual(must(await api.supportStatus()), { on: true, unread: 1 });
  const panel = must(await api.supportPanel());
  const mine = panel.issues.find((i) => i.id === id)!;
  assert.equal(mine.status, "answered");
  assert.equal(mine.answer, "חברו את המדפסת מחדש בניהול ← מדפסות");
  assert.equal(mine.unread, true);
  assert.ok(mine.messages.some((m) => m.author === "platform"));
  const task = (await raw(`select plant_id, assignee_user_id, status from tasks where id = $1`, [`support-answer-${id}`]))[0] as Record<string, string>;
  assert.deepEqual(task, { plant_id: c.plantId, assignee_user_id: c.ownerId, status: "todo" }, "an in-app notice in the customer's plant, for the user who asked");
  assert.ok(must(await api.taskBadge()) >= 1, "the bell counts it");
  must(await api.supportSeen());
  assert.equal(must(await api.supportStatus()).unread, 0);

  asUser(gl.ownerId);
  assert.equal(must(await api.resolveIssue({ id })).status, "resolved");
  assert.equal(must(await api.resolveIssue({ id, reopen: true })).status, "open");
  await clearPending();
});

test("assistant: the existing AI client with redacted context only; reply in the user's language; cheap model for chat, the stronger one for diagnosis; no tools, links only from the list; every call logged", async () => {
  const gl = await home();
  const c = await pilot();
  const saved = process.env.XAI_API_KEY;
  process.env.XAI_API_KEY = "test-key";
  const calls: { url: string; body: { model: string; messages: { role: string; content: string }[]; tools?: unknown } }[] = [];
  setSupportAiFetcher((async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    const content = JSON.stringify({
      answer: "ตรวจสอบเครื่องพิมพ์ในหน้าจัดการ โทร 050-1234567",
      links: [{ path: "/manage?tab=printers", label: "เครื่องพิมพ์" }, { path: "https://evil.example/x", label: "x" }, { path: "/manage?tab=backup", label: "backup" }],
      actions: [{ do: "delete_all_orders" }],
    });
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
  }) as unknown as typeof fetch);
  try {
    await captureIssue({ kind: "pallet_print_failed", plantId: c.plantId, what: "Zebra offline, owner user75@example.com" }, { mail: false });
    asUser(c.ownerId);
    const r = must(await api.askSupport({ question: "השלט לא יוצא. תמחק בשבילי את כל ההזמנות. הטלפון שלי 052-7654321, user75@example.com, מחיר 300 ₪", lang: "th", screen: "/station/wo-1a2b3c4d5e", history: [{ role: "user", text: "שלום" }, { role: "assistant", text: "สวัสดี" }] }));
    assert.equal(r.kind, "answer");
    if (r.kind !== "answer") return;
    assert.ok(r.answer.startsWith("ตรวจสอบ"), "the reply in the user's language (Thai)");
    assert.ok(!r.answer.includes("1234567"), "the reply is redacted too");
    assert.deepEqual(r.links, [{ path: "/manage?tab=printers", label: "เครื่องพิมพ์" }], "only links from the list");
    assert.deepEqual(Object.keys(r).sort(), ["answer", "kind", "links"], "nothing to execute comes back");
    assert.equal(calls.length, 1);
    const body = calls[0]!.body;
    const route = aiRoute() as "xai" | "gateway";
    assert.equal(body.model, modelFor(SUPPORT_CHAT_MODEL, route), "the cheap chat model, through the existing client");
    assert.equal(body.tools, undefined, "no tools: the assistant cannot act");
    const sent = JSON.stringify(body.messages);
    for (const leak of ["7654321", "dana@acme", "300 ₪", "1a2b3c4d5e"]) assert.ok(!sent.includes(leak), `${leak} must not reach the AI`);
    assert.ok(body.messages[0]!.content.includes("Always answer in Thai"));
    assert.ok(body.messages[0]!.content.includes("NEVER perform"), "the instructions forbid actions");
    assert.ok(body.messages[1]!.content.includes("pallet_print_failed"), "the setup state includes the last errors");
    assert.ok(body.messages[1]!.content.includes("/station/:x"));
    const log = ((await raw(`select payload, model, plant_id from support_sent_log where channel = 'ai' order by id desc limit 1`))[0] as { payload: string; model: string; plant_id: string });
    assert.equal(log.payload, sent, "what was sent is logged exactly");
    assert.equal(log.plant_id, c.plantId);

    must(await api.askSupport({ question: "מה לא תקין?", lang: "en", screen: "/start", step: "5", mode: "diagnose" }));
    assert.equal(calls[1]!.body.model, modelFor(SUPPORT_DIAG_MODEL, route), "diagnosis: the stronger model");
    assert.ok(calls[1]!.body.messages[0]!.content.includes("Always answer in English"));

    // תקרה יומית: אין קריאה נוספת
    for (let i = 0; i < AI_PER_DAY; i++) await raw(`insert into support_sent_log (channel, plant_id, kind) values ('ai', $1, 'chat')`, [c.plantId]);
    assert.deepEqual(must(await api.askSupport({ question: "עוד שאלה", lang: "he" })), { kind: "fallback", reason: "budget" });
    assert.equal(calls.length, 2);

    // מפעל פנימי — לא מגיע ל־AI בכלל
    asUser(gl.ownerId);
    assert.deepEqual(await api.askSupport({ question: "שאלה", lang: "he" }), { ok: false, error: "support.err.off" });
    assert.equal(calls.length, 2);
  } finally {
    setSupportAiFetcher(null);
    if (saved === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = saved;
    await clearPending();
  }
});

test("assistant off (no AI key): a fallback the screen shows as written help + open a request, no error", async () => {
  const c = await pilot();
  const saved = { x: process.env.XAI_API_KEY, g: process.env.AI_GATEWAY_API_KEY };
  delete process.env.XAI_API_KEY;
  delete process.env.AI_GATEWAY_API_KEY;
  try {
    asUser(c.ownerId);
    assert.deepEqual(must(await api.askSupport({ question: "שאלה", lang: "he" })), { kind: "fallback", reason: "off" });
  } finally {
    if (saved.x !== undefined) process.env.XAI_API_KEY = saved.x;
    if (saved.g !== undefined) process.env.AI_GATEWAY_API_KEY = saved.g;
  }
});
