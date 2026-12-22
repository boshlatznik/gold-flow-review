// מסך תור האישורים (תוכנית קליטת ההזמנות P2): סינון וחיפוש עם המייל החדש קודם, הלקוח לפי הכרטיסים ו"כבר נפתחה" על כל כרטיס
// (בשאילתה אחת לדף), דחייה של כמה יחד עם סיבה אחת, ו"לא נקראו שורות" במקום טיוטה ריקה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { proposalQuery } from "@/lib/mes/api/mail";
import { duplicateReason, existingFor, inboxCustomer, orderNoKey, readFailed, type ExistingRow } from "@/lib/mes/mail/inbox-match";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const list = (input: unknown) => (api.listProposals as any)(input) as Promise<R<{ items: any[]; total: number; tabTotal: number; counts: { pending: number; blocked: number } }>>;

async function plant(name: string) {
  const uid = `is-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name })) as { plantId: string };
  await raw(`update members set can_approve_mail = true where plant_id = $1`, [p.plantId]);
  const boxId = `box-${p.plantId}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, source) values ($1, $2, 'gmail', 'orders@gmail.test', 'gmail')`, [boxId, p.plantId]);
  return { plantId: p.plantId, uid, boxId };
}

type Seed = { subject: string; from?: string; receivedAt?: string; createdAt?: string; kind?: string; status?: string; order?: Record<string, unknown> | null; gate?: Record<string, unknown>; summary?: string };
async function proposal(p: { plantId: string; boxId: string }, s: Seed): Promise<string> {
  const mid = crypto.randomUUID();
  const id = crypto.randomUUID();
  await raw(
    `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, received_at, attachments)
     values ($1, $2, $3, $4, $4, $5, $6, 'מצורפת הזמנה', 'processed', $7, '[{"name":"po.pdf","contentType":"application/pdf","size":1000}]')`,
    [mid, p.plantId, p.boxId, `g-${mid}`, s.from ?? "buyer@client.test", s.subject, s.receivedAt ?? null],
  );
  const order = s.order === null ? null : { customer: "", taxId: "", orderNo: "", lines: [{ itemCode: "BOX-1", description: "קופסה", qty: "1000" }], ...(s.order ?? {}) };
  await raw(
    `insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, coalesce($8::timestamptz, now()))`,
    [id, p.plantId, mid, s.kind ?? "new_order", s.summary ?? s.subject, JSON.stringify({ order, ...(s.gate ? { gate: s.gate } : {}) }), s.status ?? "pending", s.createdAt ?? s.receivedAt ?? null],
  );
  return id;
}
async function order(p: { plantId: string; uid: string }, jobNo: string, orderNo: string, customer: string, wo?: "released" | "done" | "draft") {
  const id = crypto.randomUUID();
  await raw(
    `insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec)
     values ($1, $2, $3, $4, $5, 'BOX-1', 'קופסה', 1000, 1000, 1000, '2026-12-20', $6, '{}')`,
    [id, p.plantId, jobNo, orderNo, customer, p.uid],
  );
  if (wo) await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by) values ($1, $2, $3, $4, 1000, 1000, $5, $6)`, [crypto.randomUUID(), p.plantId, jobNo, id, wo, p.uid]);
}

test("the rules, without a database: the customer by the cards (company ID first, then the name), an order number that already exists, and a reading with no lines", () => {
  const cards = [
    { name: 'לקוח ב בע"מ', tax_id: "519000095" },
    { name: 'לקוח ג בע"מ', tax_id: "51-1155772" },
  ];
  // הח.פ. קובע, גם כשהשם שנקרא הוא כתובת מייל / מותג
  assert.deepEqual(inboxCustomer({ customer: "user20@example.com", taxId: "519000095" }, cards), { name: 'לקוח ב בע"מ', taxId: "519000095", by: "taxId" });
  assert.equal(inboxCustomer({ customer: "לקוח ג", taxId: "" }, cards).by, "name");
  assert.deepEqual(inboxCustomer({ customer: "Gila Bar", taxId: "" }, cards), { name: "", taxId: "", by: "" });

  const row = (orderNo: string, jobNo: string, customer: string, over: Partial<ExistingRow> = {}): ExistingRow => ({ orderNo, jobNo, orderCode: "", customer, floor: 0, draft: 0, anyWo: 0, ...over });
  // לקוח ב 5364 → פקע 193273 מהמערכת הישנה (הסתיימה): כבר נפתחה, ואפשר לדחות בלחיצה
  const legacy = existingFor({ orderNo: "5364", customer: 'לקוח ב בע"מ' }, [row("5364", "193273", 'לקוח ב בע"מ', { anyWo: 1 })]);
  assert.deepEqual(legacy?.jobs, [{ jobNo: "193273", orderCode: "", state: "done" }]);
  assert.deepEqual([legacy?.sameCustomer, legacy?.exact, legacy?.canReject], [true, true, true]);
  assert.match(duplicateReason(legacy!), /^כפילות: הזמנה 5364 כבר נפתחה \(פקע 193273\)$/);
  // לקוח ה PO26000090 → 192722, עם המספר הפנימי; סימן שנדבק למספר אינו חלק ממנו
  const custe = existingFor({ orderNo: "PO26000090 עדכון", customer: "לקוח ה" }, [row("PO-26000090", "192722", "לקוח ה", { orderCode: "26/00033", floor: 1 })]);
  assert.deepEqual(custe?.jobs, [{ jobNo: "192722", orderCode: "26/00033", state: "floor" }]);
  assert.match(duplicateReason(custe!), /פנימית 26\/00033/);
  // אותו מספר אצל לקוח אחר: מוצג, בלי דחייה בלחיצה (בעלים 12.11: רק אצל אותו לקוח)
  const other = existingFor({ orderNo: "5364", customer: "לקוח יג" }, [row("5364", "193273", 'לקוח ב בע"מ')]);
  assert.deepEqual([other?.sameCustomer, other?.canReject, other?.customer], [false, false, 'לקוח ב בע"מ']);
  // המספר בתוך מה שרשום ("הזמנת טובין:5364"): נמצא אצל אותו לקוח; לא כחלק ממספר אחר; ובלי לקוח מזוהה — בלי דחייה בלחיצה
  const token = existingFor({ orderNo: "5364", customer: "לקוח ב" }, [row("הזמנת טובין:5364 - לקוח ב", "193273", 'לקוח ב בע"מ')]);
  assert.deepEqual([token?.exact, token?.canReject], [false, true]);
  assert.equal(existingFor({ orderNo: "5364", customer: "לקוח ב" }, [row("15364", "1", "לקוח ב"), row("5364/1", "2", "לקוח ב")]), null);
  assert.equal(existingFor({ orderNo: "5364", customer: "" }, [row("הזמנת טובין:5364", "193273", "לקוח ב")])?.canReject, false);
  // לקוח לא זוהה והמספר שייך ללקוח אחד — כן; לשני לקוחות — לא מנחשים
  assert.equal(existingFor({ orderNo: "5364", customer: "" }, [row("5364", "193273", "לקוח ב")])?.canReject, true);
  assert.equal(existingFor({ orderNo: "5364", customer: "" }, [row("5364", "1", "לקוח ב"), row("5364", "2", "לקוח יג")])?.canReject, false);
  assert.equal(orderNoKey("12"), "", "too short to search by");
  assert.equal(existingFor({ orderNo: "12", customer: "לקוח ב" }, [row("12", "1", "לקוח ב")]), null);

  // לקוח ב 5327: השער ראה פריט וכמות, ומהמסמך לא נקראה אף שורה
  assert.deepEqual(readFailed("new_order", { gate: { items: [{ item: "MY135788", qty: "2000" }] }, order: { lines: [] } }), [{ item: "MY135788", qty: "2000" }]);
  assert.equal(readFailed("new_order", { gate: { items: [{ item: "MY135788", qty: "2000" }] }, order: { lines: [{}] } }), null);
  assert.equal(readFailed("new_order", { gate: { items: [] }, order: null }), null, "the gate saw nothing either");
  assert.equal(readFailed("status", { gate: { items: [{ item: "X", qty: "1" }] }, order: null }), null);
});

test("the queue: the newest mail first, search and filters with the total of what matches, a page asked by number is at most 200, and bad input opens nothing more", async () => {
  const p = await plant("מפעל סינון תור");
  const a = await proposal(p, { subject: "הזמנת טובין:5375 - לקוח ב", from: "user153@example.com", receivedAt: "2026-11-02T08:00:00Z", order: { customer: "לקוח ב", orderNo: "5375" } });
  const b = await proposal(p, { subject: "PO263046", from: "user46@example.com", receivedAt: "2026-11-15T07:30:00Z", order: { customer: "לקוח ג", orderNo: "PO263046" } });
  const c = await proposal(p, { subject: "שאלה על סטטוס", from: "user154@example.com", receivedAt: "2026-11-10T09:00:00Z", kind: "status", order: null, summary: "שאלת סטטוס על פקע 245353" });
  // מייל שהתקבל בלילה של 16.11 לפי שעון ישראל (22:30 UTC ב־15.11)
  const d = await proposal(p, { subject: "הזמנת רכש 660391", from: "user135@example.com", receivedAt: "2026-11-15T22:30:00Z", order: { customer: "לקוח א", orderNo: "660391" } });
  await proposal(p, { subject: "כפילות חסומה", status: "blocked", receivedAt: "2026-11-12T09:00:00Z", order: { customer: "לקוח ב", orderNo: "5371" } });

  const all = must(await list({ tab: "pending" }));
  assert.deepEqual(all.items.map((x) => x.id), [d, b, c, a], "the newest mail first");
  assert.deepEqual([all.total, all.tabTotal, all.counts.blocked], [4, 4, 1]);
  assert.deepEqual(must(await list({ tab: "pending", sort: "old" })).items.map((x) => x.id), [a, c, b, d], "oldest first when asked");

  const ids = async (f: Record<string, unknown>) => {
    const res = must(await list({ tab: "pending", ...f }));
    assert.equal(res.total, res.items.length, "the total is of what matches the filter");
    assert.equal(res.tabTotal, 4);
    return res.items.map((x) => x.id);
  };
  assert.deepEqual(await ids({ q: "5375" }), [a], "order number, from the subject or from what was read");
  assert.deepEqual(await ids({ q: "263046" }), [b]);
  assert.deepEqual(await ids({ q: "custb-example" }), [a], "the sender");
  assert.deepEqual(await ids({ q: "סטטוס" }), [c], "the subject");
  assert.deepEqual(await ids({ q: "100%" }), [], "a percent sign is text, not a wildcard");
  assert.deepEqual(await ids({ customer: "לקוח א" }), [d]);
  assert.deepEqual(await ids({ kind: "status" }), [c]);
  assert.deepEqual(await ids({ kind: "new_order" }), [d, b, a]);
  assert.deepEqual(await ids({ from: "2026-11-10", to: "2026-11-15" }), [b, c]);
  assert.deepEqual(await ids({ from: "2026-11-16" }), [d], "the day is the plant's day, not UTC");
  assert.deepEqual(await ids({ kind: "new_order", customer: "לקוח ב", to: "2026-11-05" }), [a]);
  assert.deepEqual(must(await list({ tab: "blocked", q: "5371" })).items.length, 1);

  // דפים לפי מספר: עד 200 בדף; קלט גרוע לא נופל ולא פותח יותר
  assert.deepEqual(proposalQuery({ tab: "pending", page: 3, pageSize: 5000 }), { tab: "pending", offset: 400, limit: 200, q: "", from: "", to: "", customer: "", kind: "", sort: "new", conf: "", triage: "" });
  assert.deepEqual(proposalQuery({ tab: "pending", page: 2, pageSize: 2 }).offset, 2);
  const page2 = must(await list({ tab: "pending", page: 2, pageSize: 2 }));
  assert.deepEqual(page2.items.map((x) => x.id), [c, a]);
  assert.equal(page2.total, 4);
  const bad = proposalQuery({ tab: "pending", from: "31/12/25", to: "2026-13-45", kind: "drop table", sort: "sideways", q: 7 });
  assert.deepEqual([bad.from, bad.to, bad.kind, bad.sort, bad.q], ["", "", "", "new", ""]);
  assert.equal(proposalQuery({ from: "2026-02-30" }).from, "", "a day that is not in the calendar");
  assert.equal(must(await list({ tab: "pending", from: "nonsense", to: "2026-13-45", kind: "nope" })).items.length, 4);
});

test("each open order card says who the customer is by the cards and whether the order is already opened — also a finished job from the old system; rejecting it as a duplicate is one click, names the job, and does not teach the gate 'not an order'", async () => {
  const p = await plant("מפעל כבר נפתחה");
  await raw(`insert into customers (id, plant_id, name, tax_id) values ($1, $2, 'לקוח ב בע"מ', '519000095'), ($3, $2, 'לקוח ה בע"מ', '519000087')`, [crypto.randomUUID(), p.plantId, crypto.randomUUID()]);
  await order(p, "193273", "5364", 'לקוח ב בע"מ', "done");
  await order(p, "192722", "PO26000090", 'לקוח ה בע"מ', "released");
  await order(p, "245901", "7001", "לקוח אחר בע\"מ");

  const custb = await proposal(p, { subject: "הזמנת טובין:5364 - לקוח ב", from: "user20@example.com", order: { customer: "user20@example.com", taxId: "519000095", orderNo: "5364" } });
  const custe = await proposal(p, { subject: "FW: PO26000090", order: { customer: "לקוח ה", orderNo: "PO26000090" } });
  const fresh = await proposal(p, { subject: "הזמנת טובין:5399", order: { customer: "Gila Bar", orderNo: "5399" } });
  const others = await proposal(p, { subject: "הזמנה 7001", order: { customer: 'לקוח ב בע"מ', orderNo: "7001" } });
  const status = await proposal(p, { subject: "מה קורה עם 5364", kind: "status", order: null });

  const res = must(await list({ tab: "pending" }));
  const of = (id: string) => res.items.find((x) => x.id === id);
  assert.deepEqual(of(custb).customer, { name: 'לקוח ב בע"מ', taxId: "519000095", by: "taxId" });
  assert.deepEqual(of(custb).existing.jobs, [{ jobNo: "193273", orderCode: "", state: "done" }], "a finished job from the old system");
  assert.equal(of(custb).existing.canReject, true);
  assert.equal(of(custe).customer.by, "name");
  assert.deepEqual(of(custe).existing.jobs.map((j: { jobNo: string; state: string }) => [j.jobNo, j.state]), [["192722", "floor"]]);
  assert.deepEqual(of(fresh).customer, { name: "", taxId: "", by: "" }, "no card for this customer");
  assert.equal(of(fresh).existing, null);
  assert.deepEqual([of(others).existing.sameCustomer, of(others).existing.canReject], [false, false], "the number exists at another customer");
  assert.equal(of(status).existing, undefined, "only orders from the mail are matched");

  // דחייה בלחיצה אחת: בלי הקלדת סיבה, הסיבה נבנית מההזמנה הקיימת
  must(await api.rejectProposal({ id: custb, reason: "", duplicate: true }));
  const row = (await raw(`select status, reason from mail_proposals where id = $1`, [custb]))[0] as { status: string; reason: string };
  assert.equal(row.status, "rejected");
  assert.equal(row.reason, "כפילות: הזמנה 5364 כבר נפתחה (פקע 193273)");
  const taught = async () => ((await raw(`select count(*)::int as n from mail_examples where plant_id = $1 and kind = 'negative'`, [p.plantId]))[0] as { n: number }).n;
  assert.equal(await taught(), 0, "a duplicate is an order: nothing was taught");
  // הזמנה שאין לה הזמנה קיימת אצל אותו לקוח לא נדחית ככפילות (המסך לא קובע את זה)
  const no1 = await api.rejectProposal({ id: fresh, reason: "", duplicate: true });
  assert.equal(no1.ok, false);
  const no2 = await api.rejectProposal({ id: others, reason: "", duplicate: true });
  assert.equal(no2.ok, false);
  assert.equal(((await raw(`select status from mail_proposals where id = $1`, [others]))[0] as { status: string }).status, "pending");
  // דחייה רגילה ממשיכה ללמד כמו קודם
  must(await api.rejectProposal({ id: fresh, reason: "פרסומת, לא הזמנה" }));
  assert.equal(await taught(), 1);
  // גם בלשונית "חסום — כפילות"; ואחרי "לא כפילות" של מנהל הכרטיס לא מציע שוב "כבר נפתחה"
  const blocked = await proposal(p, { subject: "PO26000090 שוב", status: "blocked", order: { customer: "לקוח ה", orderNo: "PO26000090" } });
  assert.equal(must(await list({ tab: "blocked" })).items.find((x) => x.id === blocked).existing.canReject, true);
  must(await api.releaseDuplicate({ id: blocked, reason: "מנה נוספת באותו מספר" }));
  assert.equal(must(await list({ tab: "pending" })).items.find((x) => x.id === blocked).existing, null);
});

test("several at once: one reason for all, each through the single-rejection path; what was already decided comes back with its reason and the rest are done; 'not relevant' teaches the gate and 'duplicate' does not; nothing is approved in bulk", async () => {
  const p = await plant("מפעל דחייה מרוכזת");
  const x = await proposal(p, { subject: "ניוזלטר 1", order: { customer: "", orderNo: "" } });
  const y = await proposal(p, { subject: "ניוזלטר 2", order: { customer: "", orderNo: "" } });
  const z = await proposal(p, { subject: "ניוזלטר 3", order: { customer: "", orderNo: "" } });
  must(await api.rejectProposal({ id: y, reason: "נדחה קודם" }));
  const taught = async () => ((await raw(`select count(*)::int as n from mail_examples where plant_id = $1 and kind = 'negative'`, [p.plantId]))[0] as { n: number }).n;
  assert.equal(await taught(), 1);

  const res = must(await api.rejectProposals({ ids: [x, y, z, "missing-id"], reason: "ניוזלטר של ספק", mode: "not_relevant" }));
  assert.equal(res.done, 2);
  assert.deepEqual(res.failed.map((f) => [f.id, f.subject, f.error]), [[y, "ניוזלטר 2", "ההצעה כבר טופלה או לא נמצאה"], ["missing-id", "", "ההצעה כבר טופלה או לא נמצאה"]]);
  const rows = (await raw(`select id, status, reason, decided_by_name from mail_proposals where id in ($1, $2, $3)`, [x, y, z])) as { id: string; status: string; reason: string; decided_by_name: string }[];
  assert.deepEqual(rows.find((r) => r.id === x)?.reason, "לא רלוונטי: ניוזלטר של ספק");
  assert.deepEqual(rows.find((r) => r.id === y)?.reason, "נדחה קודם", "the earlier decision is untouched");
  assert.ok(rows.every((r) => r.status === "rejected" && r.decided_by_name));
  assert.equal(await taught(), 3, "each one taught the gate, as a single rejection does");
  const log = (await raw(`select count(*)::int as n from mail_events where plant_id = $1 and action = 'reject'`, [p.plantId]))[0] as { n: number };
  assert.equal(log.n, 3, "a log line for each");

  // כפילות: נדחות, והמסנן לא לומד
  const d1 = await proposal(p, { subject: "הזמנה שכבר נקלטה", order: { customer: "לקוח ב", orderNo: "5364" } });
  const d2 = await proposal(p, { subject: "הזמנה שכבר נקלטה 2", status: "blocked", order: { customer: "לקוח ב", orderNo: "5365" } });
  const dup = must(await api.rejectProposals({ ids: [d1, d2], reason: "הוקלדו ידנית במערכת הישנה", mode: "duplicate" }));
  assert.deepEqual([dup.done, dup.failed.length], [2, 0]);
  assert.equal(await taught(), 3);
  assert.equal(((await raw(`select reason from mail_proposals where id = $1`, [d1]))[0] as { reason: string }).reason, "כפילות: הוקלדו ידנית במערכת הישנה");

  // בלי סיבה, בלי בחירה, ויותר מדי — נדחה מראש, ושום דבר לא משתנה
  const k = await proposal(p, { subject: "נשאר", order: { customer: "", orderNo: "" } });
  assert.equal((await api.rejectProposals({ ids: [k], reason: " ", mode: "reject" })).ok, false);
  assert.equal((await api.rejectProposals({ ids: [], reason: "סיבה", mode: "reject" })).ok, false);
  assert.equal((await api.rejectProposals({ ids: Array.from({ length: 201 }, (_, i) => `id-${i}`), reason: "סיבה", mode: "reject" })).ok, false);
  assert.equal(((await raw(`select status from mail_proposals where id = $1`, [k]))[0] as { status: string }).status, "pending");
});

test("a proposal the gate saw items in, whose document gave no lines, says so with what the gate saw (Custb 5327) instead of looking like an empty draft", async () => {
  const p = await plant("מפעל קריאה שנכשלה");
  const failed = await proposal(p, { subject: "הזמנת טובין:5327 - לקוח ב", order: { customer: "לקוח ב", orderNo: "5327", lines: [] }, gate: { isOrder: true, customer: "לקוח ב", orderNo: "5327", items: [{ item: "MY135788", qty: "2,000" }] } });
  const fine = await proposal(p, { subject: "הזמנת טובין:5375 - לקוח ב", order: { customer: "לקוח ב", orderNo: "5375" }, gate: { isOrder: true, items: [{ item: "BOX1640", qty: "860" }] } });
  const res = must(await list({ tab: "pending" }));
  assert.deepEqual(res.items.find((x) => x.id === failed).readFailed, [{ item: "MY135788", qty: "2,000" }]);
  assert.equal(res.items.find((x) => x.id === fine).readFailed, null);
});
