// "בדיקה מחדש" של התור היא בדיקה בלי לסגור (מנהל הקליטה, 22.11): ברירת המחדל לא כותבת כלום ומראה, פריט אחרי פריט, מה היה נסגר
// (מי שלח, מתי, איזו הזמנה נמצאה ולמה). מעבר אמיתי ("החל") הוא צעד שני ונפרד: apply: true, רק אחרי שתוצאה על המסך, והוא נסגר רק כשהמתג של
// המפעל דולק — אחרת רק הטקסט שבכרטיס מתעדכן. המתג עצמו (בעלים בלבד, כבוי כברירת מחדל) לא משתנה כאן. הנתונים בדויים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { applyConfirmText, canApplyRecheck, dryRunText } from "@/lib/mes/mail/dry-run";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyApi = api as any;
type Recheck = { checked: number; sure: number; weak: number; closed: number; autoClose: boolean; items: { id: string; subject: string; sure: boolean; orderCode: string; sender: string; receivedAt: string; orderNo: string; customer: string; jobs: string[]; matched: string[]; number: string; numberFrom: string }[] };

async function plant(name: string) {
  const uid = `qd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name })) as { plantId: string };
  await raw(`update members set can_approve_mail = true where plant_id = $1`, [p.plantId]);
  const boxId = `box-${p.plantId}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, source) values ($1, $2, 'gmail', 'orders@gmail.test', 'gmail')`, [boxId, p.plantId]);
  return { plantId: p.plantId, boxId, uid };
}
function due(): string {
  const d = new Date();
  d.setDate(d.getDate() + 30);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const open = async (customer: string, orderNo: string, itemCode: string) =>
  must(await api.createPurchaseOrder({ customer, orderNo, dueDate: due(), spec: {}, lines: [{ itemCode, description: itemCode, qty: 1000 }], registerCustomer: false })) as { jobNos: string[]; orderCode: string };

async function proposal(f: { plantId: string; boxId: string }, subject: string, order: { customer: string; orderNo: string; itemCode?: string }): Promise<string> {
  const mid = crypto.randomUUID();
  const id = crypto.randomUUID();
  await raw(
    `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, attachments, received_at) values ($1, $2, $3, $4, $4, 'user73@example.com', $5, 'מצורפת הזמנה', 'processed', '[]', '2026-11-20T09:30:00Z')`,
    [mid, f.plantId, f.boxId, `g-${mid}`, subject],
  );
  const full = { customer: order.customer, taxId: "", orderNo: order.orderNo, lines: [{ itemCode: order.itemCode ?? `IT-${id.slice(0, 6)}`, description: "קופסה", qty: "1000" }] };
  await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', $4, $5, 'pending')`, [id, f.plantId, mid, subject, JSON.stringify({ order: full })]);
  return id;
}

/** כל מה שבדיקה בלי לסגור אסור לה לגעת בו: ההצעות (סטטוס, סיבה, תוכן), יומן הדואר, ושורות ההודעות */
async function snapshot(plantId: string): Promise<string> {
  const props = await raw(`select id, status, coalesce(reason, '') as reason, coalesce(decided_by_name, '') as by, payload, ambiguity, summary from mail_proposals where plant_id = $1 order by id`, [plantId]);
  const events = await raw(`select id, action, detail from mail_events where plant_id = $1 order by id`, [plantId]);
  const msgs = await raw(`select id, state, skip_reason from mail_messages where plant_id = $1 order by id`, [plantId]);
  return JSON.stringify({ props, events, msgs });
}

test("the default re-check is a dry run: it writes nothing (no proposal, no card text, no event, no message row) even when the owner's switch is on, and it lists each item with the sender, the date, the order it matched (code, jobs, customer) and why", async () => {
  const f = await plant("מפעל בדיקה בלי לסגור");
  const custr = await open("Custr", "154333", "PCX-25486");
  const custb = await open("לקוח ב", "5383", "BOX1374");
  await open("לקוח ד", "73/051340", "126190");
  // הפריטים בתור נכנסים אחרי ההזמנות (שמירת הזמנה בודקת את התור)
  const a = await proposal(f, "PO 0154333", { customer: "Custr", orderNo: "0154333" });
  const b = await proposal(f, "הזמנת טובין:5383", { customer: "לקוח ב", orderNo: "" });
  const c = await proposal(f, "הזמנת יצור 7051340", { customer: "לקוח ד", orderNo: "7051340", itemCode: "555" });
  await proposal(f, "הזמנה 880001", { customer: "לקוח ב", orderNo: "880001" });
  // המתג דולק: מעבר אמיתי היה סוגר; בדיקה בלי לסגור לא נוגעת בכלום
  must(await anyApi.intakeAutoClose({ on: true }));

  const before = await snapshot(f.plantId);
  const res = must(await anyApi.recheckQueue({})) as Recheck;
  assert.equal(await snapshot(f.plantId), before, "nothing written: no proposal, event or card text changed");
  // גם dryRun: true מפורש — אותו דבר
  assert.equal(JSON.stringify(must(await anyApi.recheckQueue({ dryRun: true }))), JSON.stringify(res));
  assert.equal(await snapshot(f.plantId), before);

  assert.deepEqual([res.checked, res.sure, res.weak, res.closed, res.autoClose], [4, 2, 1, 0, true]);
  const item = (id: string) => res.items.find((i) => i.id === id)!;
  assert.deepEqual([item(a).sure, item(a).orderCode, item(a).orderNo, item(a).customer, item(a).jobs], [true, custr.orderCode, "154333", "Custr", custr.jobNos]);
  assert.deepEqual([item(a).sender, item(a).number, item(a).numberFrom], ["user73@example.com", "0154333", "document"]);
  assert.ok(item(a).receivedAt.startsWith("2026-11-20"), item(a).receivedAt);
  assert.deepEqual(item(a).matched.slice(0, 2), ["מספר הזמנה", "לקוח"], "the number and the customer");
  // המספר רק בנושא
  assert.deepEqual([item(b).sure, item(b).orderCode, item(b).numberFrom, item(b).jobs], [true, custb.orderCode, "subject", custb.jobNos]);
  // רמז: כתיב קרוב, מק״ט אחר
  assert.deepEqual([item(c).sure, item(c).matched.includes("מק״ט")], [false, false]);
  assert.ok(item(c).matched.includes("מספר הזמנה (כתיב קרוב)"));
});

test("apply is a separate, explicit step: the real pass closes sure matches only when the switch is on, otherwise it only refreshes the card text; and the screen offers it only after a dry-run result with something to touch, naming how many items and saying what will happen", async () => {
  const f = await plant("מפעל החל");
  await open("Custr", "154333", "PCX-25486");
  const a = await proposal(f, "PO 0154333", { customer: "Custr", orderNo: "0154333" });

  // המתג כבוי (ברירת המחדל): "החל" מעדכן רק את הטקסט שבכרטיס, ולא סוגר
  const dry = must(await anyApi.recheckQueue({})) as Recheck;
  assert.equal(canApplyRecheck(dry), true);
  const off = must(await anyApi.recheckQueue({ apply: true })) as Recheck;
  assert.deepEqual([off.sure, off.closed, off.autoClose], [1, 0, false]);
  const status = async () => ((await raw(`select status, payload from mail_proposals where id = $1`, [a])) as { status: string; payload: string }[])[0]!;
  let row = await status();
  assert.equal(row.status, "pending");
  assert.match((JSON.parse(row.payload) as { reconcile?: { text: string } }).reconcile?.text ?? "", /^כבר נפתחה: /, "the card text was refreshed");

  // המתג דולק: "החל" סוגר, ביומן
  must(await anyApi.intakeAutoClose({ on: true }));
  const on = must(await anyApi.recheckQueue({ apply: true })) as Recheck;
  assert.deepEqual([on.sure, on.closed, on.autoClose], [1, 1, true]);
  row = await status();
  assert.equal(row.status, "rejected");
  assert.equal(((await raw(`select count(*)::int as n from mail_events where plant_id = $1 and proposal_id = $2 and action = 'duplicate'`, [f.plantId, a])) as { n: number }[])[0]!.n, 1);

  // המסך: "החל" לא זמין לפני בדיקה, ולא כשאין מה לגעת בו
  const t = (key: string, vars?: Record<string, string | number>) => `${key}${vars ? JSON.stringify(vars) : ""}`;
  assert.equal(canApplyRecheck(null), false, "before a dry run there is nothing to apply");
  assert.equal(canApplyRecheck(undefined), false);
  assert.equal(canApplyRecheck({ ...dry, items: [] }), false, "an empty result has nothing to apply");
  // האישור: שם את מספר הפריטים ומה יקרה, לפי המתג
  const mixed = { ...dry, autoClose: true, items: [dry.items[0]!, { ...dry.items[0]!, id: "x", sure: false }] };
  // שני המספרים בנפרד (ודאיים / חלשים); ברירת המחדל נוגעת רק בודאיים, ו"כלול גם חלשות" משנה את הטקסט ואת הכפתור
  assert.equal(applyConfirmText(t as never, mixed), 'approvals.dry.confirmOn{"sure":1,"weak":1}');
  assert.equal(applyConfirmText(t as never, mixed, true), 'approvals.dry.confirmOnWeak{"sure":1,"weak":1}');
  assert.equal(applyConfirmText(t as never, { ...mixed, autoClose: false }), 'approvals.dry.confirmOff{"sure":1,"weak":1}');
  assert.equal(applyConfirmText(t as never, { ...mixed, autoClose: false }, true), 'approvals.dry.confirmOffWeak{"sure":1,"weak":1}');
  // רק חלשים בתוצאה: בלי הסימון אין מה להחיל; עם הסימון יש
  const onlyWeak = { ...dry, items: [{ ...dry.items[0]!, sure: false }] };
  assert.equal(canApplyRecheck(onlyWeak), false, "weak only: nothing to apply by default");
  assert.equal(canApplyRecheck(onlyWeak, true), true, "unless the weak ones are included on purpose");
  assert.equal(canApplyRecheck(mixed), true);
  // הרשימה להדבקה: ספירות ופריט בשורה אחת עם שולח, תאריך, הזמנה ונימוק
  const text = dryRunText(t as never, dry);
  assert.match(text, /approvals\.dry\.counts/);
  assert.match(text, /PO 0154333 · buyer@customer-example\.co\.il · /);
  assert.match(text, /Custr/);
  assert.match(text, /approvals\.dry\.m\.number \+ approvals\.dry\.m\.customer/);
});

test("apply by default touches ONLY the sure matches; the weak ones are written only with the explicit 'include weak' choice; nothing but the reconcile result is written, and the auto-close switch is not changed", async () => {
  const f = await plant("מפעל החל — ודאיים בלבד");
  const custr = await open("Custr", "154333", "PCX-25486");
  await open("לקוח ד", "73/051340", "126190");
  const sure = await proposal(f, "PO 0154333", { customer: "Custr", orderNo: "0154333" });
  const weak = await proposal(f, "הזמנת יצור 7051340", { customer: "לקוח ד", orderNo: "7051340", itemCode: "555" });
  const untouched = await proposal(f, "הזמנה 880001", { customer: "לקוח ב", orderNo: "880001" });
  const rows = async () => Object.fromEntries(((await raw(`select id, status, payload, ambiguity, summary, coalesce(reason, '') as reason from mail_proposals where plant_id = $1`, [f.plantId])) as { id: string; status: string; payload: string; ambiguity: string; summary: string; reason: string }[]).map((r) => [r.id, r]));
  const reconcileOf = (r: { payload: string }) => (JSON.parse(r.payload) as { reconcile?: { sure: boolean; text: string } }).reconcile;
  assert.equal(must(await anyApi.intakeAutoClose({})), false, "the switch is off (the default) and stays off");

  const dry = must(await anyApi.recheckQueue({})) as Recheck;
  assert.deepEqual([dry.sure, dry.weak], [1, 1]);

  // ברירת המחדל: רק הודאי מקבל טקסט; החלש והלא־קשור לא משתנים בכלל
  const before = await rows();
  const first = must(await anyApi.recheckQueue({ apply: true })) as Recheck & { written: number };
  assert.deepEqual([first.sure, first.weak, first.closed, first.written], [1, 1, 0, 1]);
  let now = await rows();
  assert.equal(reconcileOf(now[sure]!)?.sure, true);
  assert.match(reconcileOf(now[sure]!)?.text ?? "", new RegExp(`^כבר נפתחה: .*${custr.orderCode}`));
  assert.equal(now[weak]!.payload, before[weak]!.payload, "the weak match: nothing written");
  assert.equal(now[untouched]!.payload, before[untouched]!.payload);
  for (const id of [sure, weak, untouched]) assert.equal(now[id]!.status, "pending", "nothing was closed (the switch is off)");
  assert.deepEqual([now[sure]!.ambiguity, now[sure]!.summary, now[sure]!.reason], [before[sure]!.ambiguity, before[sure]!.summary, before[sure]!.reason], "only payload.reconcile is written");

  // "כלול גם חלשות": גם החלש מקבל טקסט; הלא־קשור עדיין לא
  const second = must(await anyApi.recheckQueue({ apply: true, includeWeak: true })) as Recheck & { written: number };
  assert.deepEqual([second.closed, second.written], [0, 1], "the sure card is unchanged now; the weak one is written");
  now = await rows();
  assert.equal(reconcileOf(now[weak]!)?.sure, false);
  assert.ok(reconcileOf(now[weak]!)?.text);
  assert.equal(now[untouched]!.payload, before[untouched]!.payload);
  for (const id of [sure, weak, untouched]) assert.equal(now[id]!.status, "pending");
  assert.equal(must(await anyApi.intakeAutoClose({})), false, "apply never turns the auto-close switch on");

  // המתג דולק (בעלים): "החל" רגיל סוגר ודאי בלבד, וחלש נשאר כמו שהוא; גם עם "כלול חלשות" חלש לא נסגר, רק מקבל טקסט
  must(await anyApi.intakeAutoClose({ on: true }));
  const closing = must(await anyApi.recheckQueue({ apply: true })) as Recheck;
  assert.equal(closing.closed, 1);
  now = await rows();
  assert.equal(now[sure]!.status, "rejected");
  assert.equal(now[weak]!.status, "pending");
});
