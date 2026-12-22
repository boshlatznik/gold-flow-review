// התור מול ההזמנות שכבר נפתחו, חי (תוכנית הקליטה T1, 22.11.2026). מהבדיקה של התור: 192 מ־243 הדחיות הידניות היו "כבר נפתחה",
// ו־23 מ־35 הפריטים שבתור הם הזמנות שכבר פתוחות. המקרים: Custr 0154333 מול פקע מבוטלת (כפילות שווא), לקוח ב 5383 (המספר רק בנושא
// "הזמנת טובין:5383"), P.S. 13/019790, לקוח ד 7051340 מול 73/051340. השמות, המק״טים והכתובות כאן אינם מהמסמכים האמיתיים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { orderNoVariants, sameOrderNo } from "@/lib/mes/mail/order-no";
import { reconcileOne, reconcileReason, type OpenRow } from "@/lib/mes/mail/reconcile";
import { reconcileOpenProposals } from "@/lib/mes/mail/reconcile.server";
import { loadExamples } from "@/lib/mes/mail/order-gate.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyApi = api as any;

test("one order number in its spellings: leading zeros, PO prefix, a two-digit series prefix, a revision suffix — always a whole token, never a part of another number", () => {
  // Custr: 0154333 = 154333 = PO-154333
  assert.equal(sameOrderNo("0154333", "154333"), "exact");
  assert.equal(sameOrderNo("PO-154333", "0154333"), "exact");
  assert.equal(sameOrderNo("po 262710", "PO262710"), "exact");
  // קידומת סדרה: 73/051340 = 051340 = 51340; 13/019790 = 019790; 26-00119 = 119 קצר מדי, אבל = 00119
  assert.equal(sameOrderNo("73/051340", "051340"), "exact");
  assert.equal(sameOrderNo("73/051340", "51340"), "exact");
  assert.equal(sameOrderNo("13/019790", "019790"), "exact");
  assert.equal(sameOrderNo("13/019790", "13-019790"), "exact");
  assert.equal(sameOrderNo("26-00119", "00119"), "exact");
  // סיומת מהדורה
  assert.equal(sameOrderNo("5383-3", "5383"), "exact");
  assert.equal(sameOrderNo("PO-7001", "po7001"), "exact");
  // אסימון שלם: מספר שרק מכיל את המספר האחר אינו אותו מספר
  for (const [a, b] of [["153275", "5327"], ["1933", "19330"], ["5383", "53830"], ["154333", "54333"], ["73/051340", "73/051341"], ["12", "12"], ["", "5383"]] as const) assert.equal(sameOrderNo(a, b), "", `${a} / ${b}`);
  assert.ok(orderNoVariants("0154333").includes("154333"));
  assert.deepEqual(orderNoVariants("12"), []);
  // לקוח ד: "7051340" מול "73/051340" — הזנב 051340 והראש "7" הוא תחילת "73". התאמה חלשה בלבד
  assert.equal(sameOrderNo("7051340", "73/051340"), "loose");
  assert.equal(sameOrderNo("73/051340", "7051340"), "loose");
  assert.equal(sameOrderNo("8051340", "73/051340"), "", "the head is not the start of the series");
  assert.equal(sameOrderNo("7051340", "73/051341"), "");
});

const row = (o: Partial<OpenRow>): OpenRow => ({ jobNo: "1003500", orderNo: "154333", orderCode: "26/00116", customer: "Custr", taxId: "", itemCode: "PCX-1", dead: false, finished: false, ...o });

test("the rule for one queue item: sure = the number with the same customer (tax id or card name) or with the same item code; the number alone is only a hint; a cancelled order is no order; a finished one is not closed", () => {
  const order = { orderNo: "0154333", customer: "Custr", taxId: "", itemCodes: ["PCX-1"] };
  const sure = reconcileOne(order, [row({})])!;
  assert.deepEqual([sure.sure, sure.orderCode, sure.jobs, sure.matched], [true, "26/00116", ["1003500"], ["מספר הזמנה", "לקוח", "מק״ט"]]);
  assert.equal(reconcileReason(sure.orderCode), "כפילות – נפתח כ-26/00116 (אוטומטי)");
  // אותו מספר, לקוח אחר ומק״ט אחר: רמז בלבד
  const other = reconcileOne(order, [row({ customer: "לקוח אחר", itemCode: "ZZ-9" })])!;
  assert.deepEqual([other.sure, other.matched], [false, ["מספר הזמנה"]]);
  assert.match(other.text, /^אולי כבר נפתחה/);
  // אותו מספר + אותו מק״ט, גם כשהלקוח נכתב אחרת
  assert.equal(reconcileOne({ ...order, customer: "אר-פק ישראל" }, [row({})])!.sure, true);
  // אותו ח.פ., שם אחר
  assert.equal(reconcileOne({ ...order, customer: "CUSTR", taxId: "0514000001", itemCodes: [] }, [row({ taxId: "514000001", customer: "אר-פק" })])!.sure, true);
  // ההזמנה בוטלה, או שכל הפקעות שלה בוטלו: לא קיימת (Custr 0154333 מול פקע מבוטלת)
  assert.equal(reconcileOne(order, [row({ dead: true })]), null);
  // גם הזמנה מבוטלת וגם חיה באותו מספר: החיה קובעת
  assert.equal(reconcileOne(order, [row({ dead: true, jobNo: "1003400", orderCode: "26/00090" }), row({})])!.orderCode, "26/00116");
  // כל הפקעות הסתיימו: אולי הזמנה חוזרת — לא ודאי
  assert.equal(reconcileOne(order, [row({ finished: true })])!.sure, false);
  // המספר ריק במסמך: מהנושא (לקוח ב, "הזמנת טובין:5383"), ואחריו מגוף המייל
  const custb = reconcileOne({ orderNo: "", customer: "לקוח ב", taxId: "", itemCodes: [] }, [row({ orderNo: "5383", customer: "לקוח ב אריזות", orderCode: "26/00094", jobNo: "1003470" })], { subject: ["5383"], body: [] })!;
  assert.deepEqual([custb.sure, custb.from, custb.orderCode], [true, "subject", "26/00094"]);
  assert.match(custb.text, /המספר מנושא המייל/);
  // כשיש מספר במסמך, הנושא לא נבדק
  assert.equal(reconcileOne({ orderNo: "9999", customer: "לקוח ב", taxId: "", itemCodes: [] }, [row({ orderNo: "5383", customer: "לקוח ב" })], { subject: ["5383"], body: [] }), null);
  // לקוח ד 7051340 מול 73/051340: אותו לקוח — רמז; אותו לקוח ואותו מק״ט — ודאי; לקוח אחר — כלום
  const mz = row({ orderNo: "73/051340", customer: "לקוח ד", itemCode: "126190", orderCode: "26/00105" });
  assert.deepEqual([reconcileOne({ orderNo: "7051340", customer: "לקוח ד", taxId: "", itemCodes: ["999"] }, [mz])!.sure, reconcileOne({ orderNo: "7051340", customer: "לקוח ד", taxId: "", itemCodes: ["126190"] }, [mz])!.sure], [false, true]);
  assert.equal(reconcileOne({ orderNo: "7051340", customer: "לקוח אחר", taxId: "", itemCodes: ["126190"] }, [mz]), null);
  // 153275 אינו 5327
  assert.equal(reconcileOne({ orderNo: "153275", customer: "לקוח ב", taxId: "", itemCodes: [] }, [row({ orderNo: "5327", customer: "לקוח ב" })]), null);
});

async function plant(name: string) {
  const uid = `rc-${crypto.randomUUID().slice(0, 8)}`;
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
const open = async (customer: string, orderNo: string, itemCode: string, qty = 1000) =>
  must(await api.createPurchaseOrder({ customer, orderNo, dueDate: due(), spec: {}, lines: [{ itemCode, description: itemCode, qty }], registerCustomer: false })) as { jobNos: string[]; orderCode: string };

async function proposal(f: { plantId: string; boxId: string }, subject: string, order: { customer: string; orderNo: string; itemCode?: string; taxId?: string }, status = "pending", extra: Record<string, unknown> = {}): Promise<string> {
  const mid = crypto.randomUUID();
  const id = crypto.randomUUID();
  await raw(
    `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, attachments) values ($1, $2, $3, $4, $4, 'user73@example.com', $5, 'מצורפת הזמנה', 'processed', '[]')`,
    [mid, f.plantId, f.boxId, `g-${mid}`, subject],
  );
  const full = { customer: order.customer, taxId: order.taxId ?? "", orderNo: order.orderNo, lines: [{ itemCode: order.itemCode ?? `IT-${id.slice(0, 6)}`, description: "קופסה", qty: "1000" }] };
  await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', $4, $5, $6)`, [id, f.plantId, mid, subject, JSON.stringify({ order: full, ...extra }), status]);
  return id;
}
type Row = { status: string; reason: string; decided_by_name: string; payload: string };
const get = async (id: string) => ((await raw(`select status, coalesce(reason, '') as reason, coalesce(decided_by_name, '') as decided_by_name, payload from mail_proposals where id = $1`, [id])) as Row[])[0]!;
const seen = async (id: string) => (JSON.parse((await get(id)).payload) as { reconcile?: { sure: boolean; text: string; orderCode: string }; autoDuplicate?: boolean }).reconcile;

test("the switch is off (the default): the queue is checked again and every item whose order is already opened says so on its card — pending and blocked alike — and nothing is closed; the dry run reports what would close and writes nothing", async () => {
  const f = await plant("מפעל תור מול הזמנות — כבוי");
  // ההזמנות נפתחות קודם, והפריטים בתור נכנסים אחריהן (שמירת הזמנה בודקת את התור, ולכן הסדר חשוב לבדיקת ה־dry run)
  const custrOrder = await open("Custr", "154333", "PCX-25486");
  const custbOrder = await open("לקוח ב", "5383", "BOX1374");
  const psOrder = await open("פי.אס. אריזות", "019790", "PS-77");
  await open("לקוח ד", "73/051340", "126190");
  await open("לקוח ב", "5327", "BOX1300");
  const custr = await proposal(f, "PO 0154333", { customer: "Custr", orderNo: "0154333" });
  const custb = await proposal(f, "הזמנת טובין:5383", { customer: "לקוח ב", orderNo: "" }, "blocked");
  const ps = await proposal(f, "הזמנה 13/019790", { customer: "פי.אס. אריזות", orderNo: "13/019790" });
  // לקוח ד: 7051340 מול 73/051340, אותו לקוח, מק״ט אחר — רמז בלבד
  const mz = await proposal(f, "הזמנת יצור 7051340", { customer: "לקוח ד", orderNo: "7051340", itemCode: "555" });
  // 153275 אינו 5327
  const far = await proposal(f, "הזמנה 153275", { customer: "לקוח ב", orderNo: "153275" });
  // הזמנה חדשה באמת
  const fresh = await proposal(f, "הזמנה 880001", { customer: "לקוח ב", orderNo: "880001" });

  const dry = await reconcileOpenProposals(f.plantId, { dryRun: true });
  assert.deepEqual([dry.checked, dry.sure, dry.weak, dry.closed, dry.autoClose], [6, 3, 1, 0, false]);
  assert.deepEqual(dry.items.filter((i) => i.sure).map((i) => i.orderCode).sort(), [custrOrder.orderCode, custbOrder.orderCode, psOrder.orderCode].sort());
  assert.equal(await seen(custr), undefined, "the dry run writes nothing");

  const res = must(await anyApi.recheckQueue({ apply: true })) as { checked: number; sure: number; weak: number; closed: number };
  assert.deepEqual([res.checked, res.sure, res.weak, res.closed], [6, 3, 1, 0]);
  for (const [id, code] of [[custr, custrOrder.orderCode], [custb, custbOrder.orderCode], [ps, psOrder.orderCode]] as const) {
    const r = (await seen(id))!;
    assert.deepEqual([r.sure, r.orderCode], [true, code]);
    assert.match(r.text, /^כבר נפתחה: /);
  }
  assert.deepEqual([(await get(custr)).status, (await get(custb)).status, (await get(ps)).status], ["pending", "blocked", "pending"], "nothing is closed while the switch is off");
  assert.match((await seen(custb))!.text, /המספר מנושא המייל/);
  assert.equal(await seen(mz), undefined, "the default apply writes only the sure matches; the weak hint waits for the explicit choice");
  must(await anyApi.recheckQueue({ apply: true, includeWeak: true }));
  const hint = (await seen(mz))!;
  assert.equal(hint.sure, false);
  assert.match(hint.text, /^אולי כבר נפתחה: .*73\/051340.*כתיב קרוב/);
  assert.equal(await seen(far), undefined);
  assert.equal(await seen(fresh), undefined);
  // הכרטיס מקבל את הטקסט
  const listed = must(await api.listProposals("pending")) as { items: { id: string; payload: { reconcile?: { sure: boolean } } }[] };
  assert.equal(listed.items.find((i) => i.id === custr)?.payload.reconcile?.sure, true);
});

test("the switch is on (owner only): a sure match is closed by the system with 'כפילות – נפתח כ-<our order code> (אוטומטי)', logged, reversible, and not learned as 'not an order'; a hint, a released item and an update are left alone; an order whose jobs are all cancelled closes nothing", async () => {
  const f = await plant("מפעל תור מול הזמנות — דולק");
  // מי שאינו בעלים לא מדליק; הבעלים כן
  assert.deepEqual(must(await anyApi.queueSettings()), { autoClose: false, owner: true });
  must(await anyApi.intakeAutoClose({ on: true }));
  assert.deepEqual(must(await anyApi.queueSettings()), { autoClose: true, owner: true });

  // Custr 0154333 מול הזמנה שהפקע שלה בוטלה: לא כפילות
  const dead = await open("Custr", "154333", "PCX-25486");
  await raw(`update orders set cancelled_at = now() where plant_id = $1 and order_no = '154333'`, [f.plantId]);
  const custr = await proposal(f, "PO 0154333", { customer: "Custr", orderNo: "0154333", itemCode: "PCX-25486" });
  let res = await reconcileOpenProposals(f.plantId);
  assert.deepEqual([res.sure, res.closed], [0, 0]);
  assert.deepEqual([(await get(custr)).status, await seen(custr)], ["pending", undefined], `cancelled ${dead.orderCode} is no order`);

  // ועכשיו היא נפתחת באמת: השמירה עצמה סוגרת את הפריט, בלי לחכות למשיכה
  const live = await open("Custr", "0154333", "PCX-25486");
  const closed = await get(custr);
  assert.deepEqual([closed.status, closed.decided_by_name, closed.reason], ["rejected", "מערכת", `כפילות – נפתח כ-${live.orderCode} (אוטומטי)`]);
  assert.equal(JSON.parse(closed.payload).autoDuplicate, true);
  const log = (await raw(`select detail, user_name from mail_events where plant_id = $1 and action = 'duplicate' and proposal_id = $2`, [f.plantId, custr])) as { detail: string; user_name: string }[];
  assert.equal(log.length, 1);
  assert.match(log[0]!.detail, /^נסגר לבד — כפילות – נפתח כ-/);
  // לא מלמד את המסנן "לא הזמנה"
  assert.equal(((await raw(`select count(*)::int as n from mail_examples where plant_id = $1 and kind = 'negative'`, [f.plantId])) as { n: number }[])[0]!.n, 0);
  assert.deepEqual((await loadExamples(f.plantId)).filter((e) => e.kind === "negative"), []);

  // מנהל מחזיר לתור ("לא כפילות"): לא נסגר שוב
  must(await anyApi.releaseDuplicate({ id: custr, reason: "מנה שנייה באותו מספר" }));
  res = await reconcileOpenProposals(f.plantId);
  assert.equal(res.closed, 0);
  assert.equal((await get(custr)).status, "pending");

  // חסום, והמספר רק בנושא: נסגר
  const custbOrder = await open("לקוח ב", "5383", "BOX1374");
  const custb = await proposal(f, "הזמנת טובין:5383", { customer: "לקוח ב", orderNo: "" }, "blocked");
  // רמז (לקוח ד, כתיב קרוב ומק״ט אחר) ועדכון בנושא: נשארים
  await open("לקוח ד", "73/051340", "126190");
  const mz = await proposal(f, "הזמנת יצור 7051340", { customer: "לקוח ד", orderNo: "7051340", itemCode: "555" });
  const upd = await proposal(f, "הזמנת טובין:5383 עדכון כמות", { customer: "לקוח ב", orderNo: "5383" });
  // הפריט החסום נסגר כבר כשנשמרה ההזמנה הבאה (שמירה בודקת את התור); הבדיקה מחדש לא סוגרת שוב
  res = must(await anyApi.recheckQueue({ apply: true, includeWeak: true })) as typeof res;
  assert.equal(res.closed, 0);
  assert.deepEqual([(await get(custb)).status, (await get(custb)).reason], ["rejected", `כפילות – נפתח כ-${custbOrder.orderCode} (אוטומטי)`]);
  assert.deepEqual([(await get(mz)).status, (await seen(mz))!.sure], ["pending", false]);
  assert.deepEqual([(await get(upd)).status, (await seen(upd))!.sure], ["pending", false], "a subject that says update is for a person");
  // פעם שנייה: אין מה לסגור, ושום שורה נוספת ביומן
  must(await anyApi.recheckQueue({ apply: true }));
  assert.equal(((await raw(`select count(*)::int as n from mail_events where plant_id = $1 and action = 'duplicate'`, [f.plantId])) as { n: number }[])[0]!.n, 2);

  // מי שאינו בעלים רואה את המתג, ולא משנה אותו
  const office = `rc-o-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'משרד', $2, true)`, [office, `${office}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, can_approve_mail) values ($1, $2, 'משרד', 'manager', 'admin', true)`, [office, f.plantId]);
  asUser(office);
  assert.deepEqual(must(await anyApi.queueSettings()), { autoClose: true, owner: false });
  assert.equal((await anyApi.intakeAutoClose({ on: false })).ok, false);
});
