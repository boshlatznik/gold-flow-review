// בדיקות חשבשבת כבר בפתיחת ההזמנה (בעלים 25.11.2026, 10:17–10:19): "כשפותחים הזמנה עם כרטיס פריט שלא קיים בחשבשבת, באותו רגע זה ישאל
// אותי האם לפתוח כרטיס פריט בחשבשבת"; "כבר בפתיחת ההזמנה כל הדברים האלו צריכים כבר להיות מוגנים"; "מחיר אפס אין בעיה, רק צריך חזרה של מחיר
// אפס ואישור". אותם כללים כמו בדיקת השליחה (hash-guard) ואותו קובץ (hashavshevet.ts); הפריט נבדק דרך ממסר השאילתות (סוג "item", קריאה
// בלבד) — הסוכן בשרת מדומה כאן, כמו ב־hash-query.test.ts. "לא ידוע" לא שואל ולא חוסם.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { buildHashMove, type HashLine } from "@/lib/mes/hashavshevet";
import { guardNote, NAME_CUT } from "@/lib/mes/rules/hash-guard";
import { ZERO_PRICE as ZERO_PRICE_WARN } from "@/lib/mes/rules/hash-zero-price";
import { blocksSave, codesToCheck, hasFinding, hashCardMark, orderHashRefusal, orderLineHashChecks, type OrderLineFinding } from "@/lib/mes/rules/order-hash-checks";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyApi = api as any;

const LINE: HashLine = {
  customerKey: "10434",
  customerName: "לקוח",
  address: "",
  city: "",
  phone: "",
  email: "",
  contact: "",
  docNo: 127,
  orderRef: 0,
  customerOrder: "PO-1",
  date: "2026-11-25",
  details: "",
  itemCode: "BOX1640",
  altKey: "",
  itemName: "קופסה",
  qty: 100,
  price: 2.5,
  jobNo: "1",
  lineNo: 1,
};

test("rules: the same conditions as the export guard — no code (the intake's '—' too), a description over 100 with what Hashavshevet keeps, a price that row 24 changes with exactly what is sent, and a zero / empty price", () => {
  // "—" הוא סימן הקליטה ל"לא נמצא מק״ט": חסר מק״ט, לא כרטיס לפתיחה, ולא נשאל בחשבשבת
  const dash = orderLineHashChecks({ itemCode: "—", description: "שקית", unitPrice: "1" });
  assert.deepEqual([dash.noCode, dash.code], [true, ""]);
  assert.equal(orderLineHashChecks({ itemCode: "", description: "שקית", unitPrice: "1" }).noCode, true);
  assert.equal(orderLineHashChecks({ itemCode: "000", description: "שקית", unitPrice: "1" }).noCode, true, "all zeros, like the guard");
  assert.deepEqual(codesToCheck([{ itemCode: "—", description: "", unitPrice: "" }, { itemCode: "BOX1640", description: "", unitPrice: "" }, { itemCode: "box1640", description: "", unitPrice: "" }, { itemCode: " ", description: "x", unitPrice: "" }]), ["BOX1640"], "one ask per code, never '—'");

  // תיאור מעל 100: האורך, ומה שחשבשבת תשמור (100 התווים הראשונים) — אותו תנאי שבו בדיקת השליחה מזהירה
  const long = "קופסת קרטון גלי חום עם הדפסה בשני צבעים, חלון שקוף, ידית נשיאה, פחת מוגבר ומדבקת ברקוד בצד הקדמי של הקופסה";
  assert.ok(long.length > 100);
  const c = orderLineHashChecks({ itemCode: "BOX1640", description: long, unitPrice: "2.5" });
  assert.equal(c.longName?.length, long.length);
  assert.equal(c.longName?.cut, long.slice(0, 100).trimEnd());
  assert.ok(guardNote([{ ...LINE, itemName: long }], {}).warn.some((w) => w.startsWith(NAME_CUT)), "the guard warns on the same line");
  const exactly = "א".repeat(100);
  assert.equal(orderLineHashChecks({ itemCode: "A", description: exactly, unitPrice: "1" }).longName, null);
  assert.ok(!guardNote([{ ...LINE, itemName: exactly }], {}).warn.some((w) => w.startsWith(NAME_CUT)), "100 is fine in both");

  // מחיר: שורה 24 היא 10 תווים, וכל הספרות שנכנסות בהם (#185). מה שיישלח בדיוק, כמו בקובץ עצמו
  assert.equal(orderLineHashChecks({ itemCode: "A", description: "x", unitPrice: "2.5" }).price, null);
  assert.equal(orderLineHashChecks({ itemCode: "A", description: "x", unitPrice: "0.125" }).price, null);
  // the owner 25.11 (#185): row 24 takes every digit its 10 characters allow, so 1.23456 goes whole and there is nothing to warn about or block;
  // only a price longer than the field is changed: the block shows exactly what is sent, and what to type instead (the same text)
  assert.equal(orderLineHashChecks({ itemCode: "A", description: "x", unitPrice: "1.23456" }).price, null, "a price that fits row 24 goes as typed");
  const p4 = orderLineHashChecks({ itemCode: "A", description: "x", unitPrice: "1.2345678912" }).price;
  assert.deepEqual(p4, { typed: "1.2345678912", sent: "1.23456789", fix: "1.23456789" }, "what is sent, and what to type instead");
  const file = buildHashMove([{ ...LINE, price: 1.2345678912 }], "2026-11-25T10:00:00Z");
  assert.ok(JSON.stringify(file).includes("1.23456789"), "the file writes the same 10 characters");
  assert.deepEqual(orderLineHashChecks({ itemCode: "A", description: "x", unitPrice: "1234567.5" }).price, { typed: "1234567.5", sent: "123456.500", fix: "" }, "a price too long for the field: no price of the same value fits");
  assert.equal(orderLineHashChecks({ itemCode: "A", description: "x", unitPrice: "1.23456" }, true).price, null, "an export note goes at 0 anyway: no row-24 warning");

  // מחיר אפס או ריק: לא שגיאה, רק אישור. בדיקת השליחה רושמת את אותה שורה "נשלחת במחיר 0"
  for (const zero of ["", "0", "0.000", null]) assert.equal(orderLineHashChecks({ itemCode: "A", description: "x", unitPrice: zero }).zeroPrice, true, String(zero));
  assert.equal(orderLineHashChecks({ itemCode: "A", description: "x", unitPrice: "0.01" }).zeroPrice, false);
  assert.ok(guardNote([{ ...LINE, price: 0 }], {}).warn.some((w) => w.startsWith(ZERO_PRICE_WARN)));
  assert.deepEqual(guardNote([{ ...LINE, price: 0 }], {}).stop, [], "and never stops the note");

  // מה ששומרים: open / missing בלבד
  assert.deepEqual(["open", "missing", "yes", "", null].map(hashCardMark), ["open", "missing", "", "", ""]);
  const clean: OrderLineFinding = { ...orderLineHashChecks({ itemCode: "A", description: "x", unitPrice: "1" }), item: "found" };
  assert.equal(hasFinding(clean), false);
  assert.equal(hasFinding({ ...clean, item: "unknown" }), false, "unknown never asks");
  assert.equal(hasFinding({ ...clean, item: "missing" }), true);
});

// ───────────── הממסר: הסוכן בשרת מדומה ─────────────

const ORDER_DOC = { id: 94678, type: 6, typeName: "הזמנה", number: 22150, date: "2026-08-03T00:00:00", due: "2026-11-30T00:00:00", accountKey: "10194", accountName: "לקוח", customerPo: "5282", reference: null, total: 100, net: 100, agent: 0, cancelled: 0, remarks: null };
const itemRow = (key: string) => ({ id: 185775, docId: 94678, line: 1, itemKey: key, itemName: "קופסה", qty: 100, price: 1, total: 100, details: "", alterNum: "", baseId: 0, due: "2026-11-30T00:00:00", closedQty: 0, supplied: 0, invoiced: 0 });

async function connected(name: string) {
  const hq = await import("@/lib/mes/hash-query.server");
  hq.useHashStore("memory");
  const uid = `oh-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name })) as { plantId: string };
  const { token } = must(await api.createHashToken()) as { token: string };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const post = async (action: string, body: unknown) => (await hq.handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action)).json() as Promise<any>;
  /** known — המק״טים שיש להם מסמכים בחשבשבת; silent — הסוכן מחובר ולא עונה */
  const agent = { known: new Set<string>(), silent: false, asked: [] as string[] };
  const whileAgent = async <T,>(work: Promise<T>): Promise<T> => {
    let done = false;
    const loop = (async () => {
      while (!done) {
        for (const r of (await post("next", {})).requests as { id: string; agent: number; params: { kind: string; key?: string; q?: string } }[]) {
          agent.asked.push(`${r.params.kind}/${r.params.key ?? r.params.q ?? ""}/${r.agent}`);
          if (agent.silent) continue;
          const key = r.params.key ?? "";
          const hit = r.params.kind === "item" && agent.known.has(key.toLowerCase());
          await post("answer", { id: r.id, ok: true, data: hit ? { docs: [ORDER_DOC], lines: [itemRow(key)] } : { docs: [], lines: [], accounts: [], items: [] } });
        }
        await new Promise((res) => setTimeout(res, 20));
      }
    })();
    try {
      return await work;
    } finally {
      done = true;
      await loop;
    }
  };
  return { plantId: p.plantId, uid, post, agent, whileAgent, done: () => hq.useHashStore(null) };
}

type Finding = OrderLineFinding;
const check = (lines: { itemCode: string; description: string; unitPrice: string }[], foreign = false) => api.checkOrderLines({ lines, foreign } as never) as unknown as Promise<R<{ lines: Finding[] }>>;

test("relay: an item code with documents in Hashavshevet is found, one without is missing, '—' is never asked; offline or silent = unknown, quickly, and nothing blocks", async () => {
  const f = await connected("מפעל בדיקות פריט");
  const items = await import("@/lib/mes/order-hash-items.server");
  try {
    // הסוכן עוד לא פנה: לא שואלים בכלל — "לא ידוע", מיד
    const t0 = Date.now();
    const offline = must(await check([{ itemCode: "NEW-1", description: "x", unitPrice: "1" }]));
    assert.equal(offline.lines[0]!.item, "unknown");
    assert.ok(Date.now() - t0 < 3000, "no waiting when the agent is not connected");

    await f.post("next", {});
    f.agent.known.add("box1640");
    const got = must(await f.whileAgent(check([
      { itemCode: "BOX1640", description: "קופסה", unitPrice: "2.5" },
      { itemCode: "NEW-1", description: "קופסה חדשה", unitPrice: "" },
      { itemCode: "—", description: "שקית בלי מק״ט", unitPrice: "1" },
      { itemCode: "new-1", description: "אותו פריט שוב", unitPrice: "3" },
    ])));
    assert.deepEqual(got.lines.map((l) => [l.code, l.item, l.noCode, l.zeroPrice]), [
      ["BOX1640", "found", false, false],
      ["NEW-1", "missing", false, true],
      ["", "", true, false],
      ["new-1", "missing", false, false],
    ]);
    assert.deepEqual(f.agent.asked.filter((a) => a.startsWith("item/")).sort(), ["item/BOX1640/0", "item/NEW-1/0"], "read-only 'item' asks, one per code, whole-plant scope; '—' never asked");

    // הסוכן מחובר ולא עונה: "לא ידוע" אחרי ההמתנה הקצרה, ושום דבר לא נשאל / נחסם
    f.agent.silent = true;
    items.useItemCheckWait(300);
    const silent = must(await f.whileAgent(check([{ itemCode: "NEW-2", description: "x", unitPrice: "1" }])));
    assert.equal(silent.lines[0]!.item, "unknown");
    assert.equal(hasFinding(silent.lines[0]!), false);
    f.agent.silent = false;

    // תעודה עם המק״ט שכבר נקלטה בחשבשבת ונבדקה שם: קיים, בלי לשאול את הסוכן
    const { id: orderId } = must(await api.createOrder({ jobNo: "990001", orderNo: "PO-9", customer: "לקוח", itemCode: "SENT-7", description: "x", qty: 1, dueDate: "2027-01-01" } as never)) as { id: string };
    const note = crypto.randomUUID();
    await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, hash_check) values ($1, $2, '26/M00901', 'לקוח', 'issued', 'ok')`, [note, f.plantId]);
    await raw(`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty) values ($1, $2, $3, 'SENT-7', 'x', 1)`, [crypto.randomUUID(), note, orderId]);
    const local = must(await f.whileAgent(check([{ itemCode: "sent-7", description: "x", unitPrice: "1" }])));
    assert.equal(local.lines[0]!.item, "found");
    assert.ok(!f.agent.asked.some((a) => /^item\/sent-7\//i.test(a)), "not asked");
  } finally {
    items.useItemCheckWait(null);
    f.done();
  }
});

// ───────────── שמירה: ההחלטה נשמרת על השורה ─────────────

const CUSTOMER = "לקוח בדיקות חשבשבת";
let seq = 0;
async function openOrder(lines: Record<string, unknown>[]) {
  const orderNo = `OH-${++seq}-${crypto.randomUUID().slice(0, 6)}`;
  const made = must(
    await api.createPurchaseOrder({
      customer: CUSTOMER,
      orderNo,
      dueDate: "2027-01-10",
      orderSource: "הזמנת רכש",
      sourceRef: "",
      spec: { hashCard: "open" },
      lines: lines.map((l) => ({ due: "", details: "", unitPrice: "1", description: "קופסה", qty: 100, ...l })),
    } as never),
  ) as { orderCode: string };
  const rows = (await raw(`select id, job_no, item_code, spec from orders where order_no = $1 order by job_no`, [orderNo])) as { id: string; job_no: string; item_code: string; spec: string }[];
  return { ...made, orderNo, rows, mark: (code: string) => JSON.parse(rows.find((r) => r.item_code === code)!.spec).hashCard as string | undefined };
}

test("opening an order: 'yes' marks the item for an automatic card, 'no' marks it missing in Hashavshevet; the order window shows the mark", async () => {
  const uid = `oh-o-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל פתיחת הזמנה" }));
  const o = await openOrder([
    { itemCode: "NEW-OPEN", hashCard: "open" },
    { itemCode: "NEW-MISS", hashCard: "missing" },
    { itemCode: "OLD-1" },
    { itemCode: "ODD", hashCard: "yes" },
  ]);
  assert.equal(o.mark("NEW-OPEN"), "open");
  assert.equal(o.mark("NEW-MISS"), "missing");
  assert.equal(o.mark("OLD-1"), "", "not asked; the order head's spec never leaks into a line");
  assert.equal(o.mark("ODD"), "");
  const view = must(await api.getOpenedOrder(o.orderCode as never)).items;
  assert.deepEqual(
    view.map((i) => [i.itemCode, i.hashCard]).sort(),
    [["NEW-MISS", "missing"], ["NEW-OPEN", "open"], ["ODD", ""], ["OLD-1", ""]],
  );
});

test("change order: the answer is saved and logged; a changed item code without a new answer drops the old mark; an added line keeps only its own answer", async () => {
  const uid = `oh-c-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל שינוי הזמנה" }));
  const o = await openOrder([{ itemCode: "A-1", hashCard: "open" }, { itemCode: "B-1" }]);
  const a = o.rows.find((r) => r.item_code === "A-1")!;
  const b = o.rows.find((r) => r.item_code === "B-1")!;
  const edit = (lines: Record<string, unknown>[], added: Record<string, unknown>[] = []) =>
    api.updateOpenedOrder({ orderCode: o.orderCode, orderNo: o.orderNo, contact: "", phone: "", email: "", address: "", city: "", reason: "בדיקה", lines, added, merged: [] } as never) as unknown as Promise<R<{ revision: number; changes: string[] }>>;
  const keep = (r: { id: string }, itemCode: string, extra: Record<string, unknown> = {}) => ({ orderId: r.id, itemCode, description: "קופסה", details: "", qty: 100, unitPrice: "1", action: "keep", cancelReason: "", ...extra });
  const spec = async (id: string) => JSON.parse(((await raw(`select spec from orders where id = $1`, [id]))[0] as { spec: string }).spec) as { hashCard?: string };

  // B-1 נשאל עכשיו ולא אושר: "פריט חסר בחשבשבת", ביומן ההזמנה
  const first = must(await edit([keep(b, "B-1", { hashCard: "missing" })]));
  assert.equal((await spec(b.id)).hashCard, "missing");
  assert.ok(first.changes.includes("B-1: פריט חסר בחשבשבת"), first.changes.join(" | "));
  // A-1 לא נשאל, אותו מק״ט: הסימון נשאר
  must(await edit([keep(a, "A-1", { qty: 120 })]));
  assert.equal((await spec(a.id)).hashCard, "open");
  // A-1 הוחלף למק״ט אחר בלי שאלה: הסימון הישן לא שלו
  must(await edit([keep(a, "A-2")]));
  assert.equal((await spec(a.id)).hashCard, "");
  // מק״ט שנמחק: מ־25.11 השמירה נחסמת (CTO), והסימון נשאר כמו שהיה
  const gone = await edit([keep(b, "", { hashCard: "open" })]);
  assert.equal(gone.ok, false);
  assert.equal((await spec(b.id)).hashCard, "missing");
  // שורה חדשה: רק התשובה שלה, לא הסימון של השורה שהמפרט הועתק ממנה
  must(await edit([keep(a, "A-2", { hashCard: "open" })]));
  must(await edit([], [{ itemCode: "C-1", description: "חדשה", details: "", qty: 10, due: "2027-01-20", unitPrice: "", aux: false }, { itemCode: "D-1", description: "חדשה", details: "", qty: 10, due: "2027-01-20", unitPrice: "1", aux: false, hashCard: "missing" }]));
  const added = (await raw(`select item_code, spec from orders where order_code = $1 and item_code in ('C-1', 'D-1') order by item_code`, [o.orderCode])) as { item_code: string; spec: string }[];
  assert.deepEqual(added.map((r) => [r.item_code, JSON.parse(r.spec).hashCard]), [["C-1", ""], ["D-1", "missing"]]);
});

test("intake draft: the proposal card is marked instead of a dialog — missing item (after 'check in Hashavshevet'), no code, long text, row-24 price, zero price to confirm", async () => {
  const f = await connected("מפעל טיוטת קליטה");
  try {
    await raw(`update members set can_approve_mail = true where plant_id = $1`, [f.plantId]);
    const boxId = `box-${f.plantId}`;
    await raw(`insert into mailboxes (id, plant_id, user_id, address, source) values ($1, $2, 'gmail', 'orders@gmail.test', 'gmail')`, [boxId, f.plantId]);
    const mid = crypto.randomUUID();
    const id = crypto.randomUUID();
    await raw(
      `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, attachments)
       values ($1, $2, $3, $4, $4, 'buyer@example.test', 'הזמנה 4411', 'מצורפת הזמנה', 'processed', '[]')`,
      [mid, f.plantId, boxId, `g-${mid}`],
    );
    const long = "ש".repeat(130);
    const order = {
      customer: "לקוח קליטה",
      taxId: "",
      orderNo: "4411",
      lines: [
        { itemCode: "KNOWN-1", description: "קופסה", qty: "100", unitPrice: "2.5" },
        { itemCode: "NEW-9", description: long, qty: "100", unitPrice: "" },
        { itemCode: "—", description: "שקית", qty: "50", unitPrice: "1.2345678912" },
      ],
    };
    await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', 'הזמנה 4411', $4, 'pending')`, [id, f.plantId, mid, JSON.stringify({ order })]);
    type Card = { id: string; hashLines?: (Finding & { index: number })[]; payload: { hashItems?: { states: Record<string, string> } } };
    const card = async () => (must(await anyApi.listProposals("pending")) as { items: Card[] }).items.find((i) => i.id === id)!;

    // לפני בדיקה בחשבשבת: הסימונים שלא צריכים את חשבשבת. הדף לא שואל את הסוכן בטעינה
    await f.post("next", {});
    const asked = f.agent.asked.length;
    const before = await card();
    assert.equal(f.agent.asked.length, asked, "loading the page asks nothing (the agent is not even polled)");
    assert.deepEqual(before.hashLines!.map((l) => [l.index, l.item, l.noCode, Boolean(l.longName), l.price?.sent ?? "", l.zeroPrice]), [
      [1, "unknown", false, true, "", true],
      [2, "", true, false, "1.23456789", false],
    ]);

    // "בדיקה בחשבשבת" בודקת גם את הפריטים: NEW-9 חסר — הטיוטה מסמנת אותו לאישור פתיחת כרטיס
    f.agent.known.add("known-1");
    must(await f.whileAgent(anyApi.hashCheckProposal(id)));
    assert.ok(f.agent.asked.includes("item/KNOWN-1/0") && f.agent.asked.includes("item/NEW-9/0"), f.agent.asked.join(" "));
    assert.ok(!f.agent.asked.some((a) => a.startsWith("item/—")), "'—' is never asked");
    const after = await card();
    assert.deepEqual(after.payload.hashItems?.states, { "known-1": "found", "new-9": "missing" });
    assert.deepEqual(after.hashLines!.map((l) => [l.index, l.item]), [[1, "missing"], [2, ""]]);
  } finally {
    f.done();
  }
});

// ───────────── חסימה (CTO 25.11: "הגנה מלאה בפתיחת ההזמנה") ─────────────
// השרת הוא החסימה האמיתית: גם הקליטה, ה־API והבוט פותחים הזמנות. אותו כלל (orderHashRefusal) כמו החלון במסך

async function freshPlant(name: string) {
  const uid = `oh-b-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name })) as { plantId: string };
}
const tryOpen = (lines: Record<string, unknown>[], extra: Record<string, unknown> = {}) => {
  const orderNo = `OB-${++seq}-${crypto.randomUUID().slice(0, 6)}`;
  const res = api.createPurchaseOrder({
    customer: CUSTOMER,
    orderNo,
    dueDate: "2027-01-10",
    orderSource: "הזמנת רכש",
    sourceRef: "",
    spec: {},
    lines: lines.map((l) => ({ due: "", details: "", unitPrice: "1", description: "קופסה", qty: 100, ...l })),
    ...extra,
  } as never) as unknown as Promise<R<{ orderCode: string }>>;
  return { orderNo, res };
};
const savedLines = async (orderNo: string) => ((await raw(`select count(*)::int as n from orders where order_no = $1`, [orderNo]))[0] as { n: number }).n;

test("open order: the server refuses what Hashavshevet would not take — no item code ('—' too), a description over 100, a price row 24 changes — naming the line and the fix, and saves nothing", async () => {
  await freshPlant("מפעל חסימה בפתיחה");
  const long = "ק".repeat(120);
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ itemCode: "—", description: "שקית" }, /שורה 2: חסר מק״ט — משלימים מק״ט בשורה/],
    [{ itemCode: "", description: "שקית בלי מק״ט" }, /שורה 2: חסר מק״ט/],
    [{ itemCode: "LONG-1", description: long }, /שורה 2 \(LONG-1\): תיאור ארוך מ־100 תווים \(120\) — מקצרים ל־100/],
    // #185: a price with more digits than row 24's 10 characters (1.23456 now goes whole and passes)
    [{ itemCode: "P-1", unitPrice: "1.2345678912" }, /שורה 2 \(P-1\): המחיר 1\.2345678912 לא נכנס לשדה המחיר בחשבשבת .*היה נשלח 1\.23456789; מקלידים 1\.23456789/],
    [{ itemCode: "P-2", unitPrice: "1234567.5" }, /שורה 2 \(P-2\): המחיר 1234567\.5 גדול משדה המחיר בחשבשבת/],
  ];
  for (const [line, why] of cases) {
    const { orderNo, res } = tryOpen([{ itemCode: "OK-1" }, line]);
    const r = await res;
    assert.equal(r.ok, false, JSON.stringify(line));
    assert.match((r as { error: string }).error, /^ההזמנה לא נשמרה/);
    assert.match((r as { error: string }).error, why);
    assert.equal(await savedLines(orderNo), 0, "nothing of the order is saved");
  }
  // all problems of all lines in one answer
  const both = await tryOpen([{ itemCode: "—" }, { itemCode: "P-3", unitPrice: "2.00000000051" }]).res;
  assert.match((both as { error: string }).error, /שורה 1: חסר מק״ט.* · שורה 2 \(P-3\): המחיר 2\.00000000051/);
  // the single-line path (createOrder) refuses the same
  const one = (await api.createOrder({ jobNo: "880001", orderNo: "PO-B1", customer: CUSTOMER, itemCode: "—", description: "x", qty: 1, dueDate: "2027-01-01" } as never)) as R<{ id: string }>;
  assert.equal(one.ok, false);
  assert.match((one as { error: string }).error, /פקע 880001: חסר מק״ט/);
  const longOne = (await api.createOrder({ jobNo: "880002", orderNo: "PO-B2", customer: CUSTOMER, itemCode: "L-2", description: long, qty: 1, dueDate: "2027-01-01" } as never)) as R<{ id: string }>;
  assert.match((longOne as { error: string }).error, /פקע 880002 \(L-2\): תיאור ארוך/);
});

test("open order: zero / empty price still opens (a confirmation only), the shortened description opens, an export order's price is never blocked, and a line with no quantity is not checked", async () => {
  await freshPlant("מפעל חסימה מה עובר");
  const zero = tryOpen([{ itemCode: "Z-1", unitPrice: "" }, { itemCode: "Z-2", unitPrice: "0" }]);
  must(await zero.res);
  assert.equal(await savedLines(zero.orderNo), 2);
  const cut = tryOpen([{ itemCode: "LONG-2", description: "ק".repeat(100) }, { itemCode: "P-4", unitPrice: "1.23456" }]);
  must(await cut.res);
  assert.equal(await savedLines(cut.orderNo), 2, "exactly 100 characters, and a price that fits row 24's 10 characters (#185: 1.23456 goes whole)");
  const abroad = tryOpen([{ itemCode: "EXP-P", unitPrice: "1.2345678912" }], { spec: { foreign: "כן", currency: "USD" } });
  must(await abroad.res);
  // the export exception is only for the price: a missing code still blocks
  const abroadNoCode = await tryOpen([{ itemCode: "—", unitPrice: "1.2345678912" }], { spec: { foreign: "כן", currency: "USD" } }).res;
  assert.match((abroadNoCode as { error: string }).error, /שורה 1: חסר מק״ט/);
  assert.doesNotMatch((abroadNoCode as { error: string }).error, /המחיר/);
  // a customer whose card is foreign: its notes go as export at 0 (hashLinesFor), so the price is not blocked even with no mark on the order
  const plant = ((await raw(`select plant_id from orders where order_no = $1`, [abroad.orderNo]))[0] as { plant_id: string }).plant_id;
  await raw(`insert into customers (id, plant_id, name, foreign_customer, currency) values ($1, $2, 'Card Abroad Ltd', true, 'EUR')`, [crypto.randomUUID(), plant]);
  must(await tryOpen([{ itemCode: "EXP-CARD", unitPrice: "0.08720000015" }], { customer: "Card Abroad Ltd", registerCustomer: false }).res);
  const local = await tryOpen([{ itemCode: "IL-P", unitPrice: "0.08720000015" }]).res;
  assert.match((local as { error: string }).error, /מקלידים 0\.0872(?!\d)/, "a local customer's price is blocked");
  // a merged line (total over units, up to 6 decimals — owner 18.11, D2): its computed price is not blocked; its code still is
  must(await tryOpen([{ itemCode: "MRG-1", unitPrice: "1.06627", mergedFrom: "הדפסה · 1 × 1209.65\nגימור · 1 × 831.19" }]).res);
  const mergedNoCode = await tryOpen([{ itemCode: "—", unitPrice: "1.06627", mergedFrom: "הדפסה\nגימור" }]).res;
  assert.match((mergedNoCode as { error: string }).error, /שורה 1: חסר מק״ט/);
  assert.doesNotMatch((mergedNoCode as { error: string }).error, /המחיר/);
  const empty = tryOpen([{ itemCode: "Q-1" }, { itemCode: "—", qty: 0 }]);
  must(await empty.res);
  assert.equal(await savedLines(empty.orderNo), 1, "an empty line at the end of the table is not saved and not checked");
});

test("change order: only added lines and lines whose code, description or price changed are checked; an old line opened before the rule does not block an unrelated edit", async () => {
  await freshPlant("מפעל חסימה בשינוי");
  const o = await openOrder([{ itemCode: "OLD-A" }, { itemCode: "OLD-B" }]);
  const a = o.rows.find((r) => r.item_code === "OLD-A")!;
  const b = o.rows.find((r) => r.item_code === "OLD-B")!;
  // שורה שנפתחה לפני הכלל: "—", תיאור ארוך ומחיר ארוך
  const long = "ת".repeat(130);
  await raw(`update orders set item_code = '—', description = $2, spec = $3 where id = $1`, [a.id, long, JSON.stringify({ ...JSON.parse(a.spec), unitPrice: "1.2345678912" })]);
  const edit = (lines: Record<string, unknown>[], added: Record<string, unknown>[] = []) =>
    api.updateOpenedOrder({ orderCode: o.orderCode, orderNo: o.orderNo, contact: "", phone: "", email: "", address: "", city: "", reason: "בדיקה", lines, added, merged: [] } as never) as unknown as Promise<R<{ revision: number; changes: string[] }>>;
  const line = (r: { id: string }, itemCode: string, description: string, unitPrice: string, qty = 100) => ({ orderId: r.id, itemCode, description, details: "", qty, unitPrice, action: "keep", cancelReason: "" });
  const oldA = (extra: { qty?: number; unitPrice?: string; itemCode?: string } = {}) => line(a, extra.itemCode ?? "", long, extra.unitPrice ?? "1.2345678912", extra.qty ?? 100);

  // untouched old line + a change on another line: saves
  must(await edit([oldA(), line(b, "OLD-B", "קופסה", "1", 150)]));
  // the old line's quantity only: saves (not its code, description or price)
  must(await edit([oldA({ qty: 120 }), line(b, "OLD-B", "קופסה", "1", 150)]));
  // its price changed: now it is checked, with everything it carries
  const priced = await edit([oldA({ qty: 120, unitPrice: "2" }), line(b, "OLD-B", "קופסה", "1", 150)]);
  assert.equal(priced.ok, false);
  assert.match((priced as { error: string }).error, /שורה 1 · פקע \d+: חסר מק״ט — משלימים מק״ט בשורה; תיאור ארוך מ־100 תווים \(130\)/);
  // a changed line elsewhere with a price that row 24 changes
  const bPrice = await edit([oldA({ qty: 120 }), line(b, "OLD-B", "קופסה", "3.14159265358", 150)]);
  assert.match((bPrice as { error: string }).error, /שורה 2 · פקע \d+ \(OLD-B\): המחיר 3\.14159265358 .*מקלידים 3\.14159265/);
  assert.equal(JSON.parse(((await raw(`select spec from orders where id = $1`, [b.id]))[0] as { spec: string }).spec).unitPrice, "1", "nothing was written");
  // added lines: always checked
  const add = (extra: Record<string, unknown>) => ({ itemCode: "NEW-L", description: "חדשה", details: "", qty: 10, due: "2027-01-20", unitPrice: "1", aux: false, ...extra });
  assert.match(((await edit([], [add({ itemCode: "—" })])) as { error: string }).error, /שורה חדשה 1: חסר מק״ט/);
  assert.match(((await edit([], [add({}), add({ itemCode: "NEW-2", description: "ח".repeat(101) })])) as { error: string }).error, /שורה חדשה 2 \(NEW-2\): תיאור ארוך מ־100 תווים \(101\)/);
  assert.match(((await edit([], [add({ unitPrice: "0.00050000001" })])) as { error: string }).error, /שורה חדשה 1 \(NEW-L\): המחיר 0\.00050000001/);
  // zero price stays a confirmation only, on the server as well
  must(await edit([], [add({ unitPrice: "" })]));
});

test("intake draft: a blocking problem is a blocking mark on the card, and opening the draft as an order is refused by the server with the same message; the proposal stays pending until it is fixed", async () => {
  const { plantId } = await freshPlant("מפעל חסימה בקליטה");
  await raw(`update members set can_approve_mail = true where plant_id = $1`, [plantId]);
  const boxId = `box-${plantId}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, source) values ($1, $2, 'gmail', 'orders-b@gmail.test', 'gmail')`, [boxId, plantId]);
  const mid = crypto.randomUUID();
  const id = crypto.randomUUID();
  await raw(
    `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, attachments)
     values ($1, $2, $3, $4, $4, 'buyer@example.test', 'הזמנה 5511', 'מצורפת הזמנה', 'processed', '[]')`,
    [mid, plantId, boxId, `g-${mid}`],
  );
  const draftLines = [
    { itemCode: "KNOWN-2", description: "קופסה", qty: "100", unitPrice: "2.5" },
    { itemCode: "—", description: "שקית", qty: "50", unitPrice: "1" },
  ];
  await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', 'הזמנה 5511', $4, 'pending')`, [id, plantId, mid, JSON.stringify({ order: { customer: CUSTOMER, taxId: "", orderNo: "5511", lines: draftLines } })]);
  type Card = { id: string; hashLines?: (Finding & { index: number })[] };
  const card = (must(await anyApi.listProposals("pending")) as { items: Card[] }).items.find((i) => i.id === id)!;
  const marks = card.hashLines!.map((l) => [l.index, blocksSave(l)]);
  assert.deepEqual(marks, [[1, true]], "the '—' line is a blocking mark");

  const save = (lines: typeof draftLines) =>
    api.createPurchaseOrder({ customer: CUSTOMER, orderNo: "5511", dueDate: "2027-01-10", orderSource: "הזמנת רכש", sourceRef: "", spec: {}, mailProposalId: id, lines: lines.map((l) => ({ ...l, qty: Number(l.qty), due: "", details: "" })) } as never) as unknown as Promise<R<{ orderCode: string }>>;
  const refused = await save(draftLines);
  assert.equal(refused.ok, false);
  const expected = orderHashRefusal(draftLines.map((line, i) => ({ label: `שורה ${i + 1}`, line })));
  assert.ok(expected);
  assert.equal((refused as { error: string }).error, expected, "the same message as the rule");
  const status = async () => ((await raw(`select status from mail_proposals where id = $1`, [id]))[0] as { status: string }).status;
  assert.equal(await status(), "pending");
  must(await save([draftLines[0]!, { ...draftLines[1]!, itemCode: "BAG-1" }]));
  assert.equal(await status(), "approved");
});
