// בדיקת חשבשבת לפני שהזמנה מהמייל נפתחת כהזמנה חדשה (בעלים 18.11.2026, פריט 3c6a8295: "אין פקע ב־GOLD FLOW להזמנה הזו" לא מספיק):
// הזמנה / תעודת משלוח / חשבונית בחשבשבת עם מספר ההזמנה של הלקוח. במפעל שמחובר לחשבשבת הבדיקה חובה לפני הפתיחה, או אישור מפורש
// שנרשם. הסוכן בשרת מדומה כמו ב־material-item.test.ts (אותן כתובות next / answer); אף סוכן אמיתי לא נשאל כאן.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import {
  approveGate,
  checkNumbers,
  gateRefusal,
  hashCheckState,
  hashCheckText,
  hashDuplicateReason,
  hashNoKey,
  matchDocs,
  searchText,
  type HashCheck,
  type SearchDoc,
} from "@/lib/mes/mail/hash-check";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyApi = api as any;
const list = (input: unknown) => anyApi.listProposals(input) as Promise<R<{ items: { id: string; hashConnected?: boolean; hashGate?: string; payload: { hashCheck?: HashCheck } }[] }>>;
const approve = (id: string, hashOk = false) => anyApi.approveProposal({ id, edits: {}, ...(hashOk ? { hashOk: true } : {}) }) as Promise<R<{ result: string; order?: unknown }>>;
const check = (id: string) => anyApi.hashCheckProposal(id) as Promise<R<{ check: HashCheck; text: string }>>;

const doc = (over: Partial<SearchDoc>): SearchDoc => ({ typeName: "הזמנה", number: 22505, date: "2026-10-12", accountKey: "10122", accountName: 'לקוח י בע"מ', customerPo: "", cancelled: false, ...over });

test("the rules: which numbers are searched, what is sent to Hashavshevet, which documents count, and what stops opening without a word from the approver", () => {
  // מספר ההזמנה, וההזמנה של הלקוח של הלקוח רק כשהיא מספר אחר; מספר קצר מדי לא נבדק
  assert.deepEqual(checkNumbers({ orderNo: "PO-660391", customerPo: "660391" }), ["PO-660391"]);
  assert.deepEqual(checkNumbers({ orderNo: "154157", customerPo: "1427661" }), ["154157", "1427661"]);
  assert.deepEqual(checkNumbers({ orderNo: "12", customerPo: "" }), []);
  assert.deepEqual(checkNumbers(null), []);
  // אותו מספר בכתיבים שונים; סימן שנדבק למספר אינו חלק ממנו
  assert.equal(hashNoKey("PO-660391"), hashNoKey("660391"));
  assert.equal(hashNoKey("1734- חוזר"), hashNoKey("1734"));
  assert.equal(hashNoKey("73/051335"), hashNoKey("73-051335"));
  // מה שנשלח לחיפוש: החלקים עם ספרות, ברווחים (הסוכן מחפש like, ורווח תופס כל פיסוק)
  assert.equal(searchText("PO-660391"), "660391");
  assert.equal(searchText("73/051335"), "73 051335");
  assert.equal(searchText("1734- חוזר"), "1734");
  assert.equal(searchText("הזמנת רכש מס' 1814"), "1814");
  assert.equal(searchText("PO26PV001789"), "PO26PV001789");

  const custj = { name: "לקוח י", accountKey: "10122" };
  // החיפוש מחזיר גם מסמך שהמספר הוא המספר שלו עצמו, ומסמכים שהמספר רק חלק מהם: אלה לא נחשבים
  const noise = [doc({ number: 1814, customerPo: "9933", accountName: "לקוח אחר", accountKey: "10400" }), doc({ customerPo: "18140" }), doc({ customerPo: "1933" }), doc({ customerPo: "1961" })];
  assert.deepEqual(matchDocs(["1814"], noise, custj), []);
  assert.equal(hashCheckState(matchDocs(["1814"], noise, custj)), "none");

  // הזמנה ותעודת משלוח של אותו לקוח: לפי מספר הלקוח בחשבשבת שבכרטיס, גם כשהשם שם כתוב אחרת; מבוטל לא נחשב; המספר בתוך טקסט חופשי נחשב
  const real = [
    doc({ typeName: "הזמנה", number: 22505, customerPo: "1933", accountName: "לקוח י דפוס ושיווק" }),
    doc({ typeName: "תעודת משלוח", number: 83283, date: "2026-10-20", customerPo: "סוכנת ב מייל 1933" }),
    doc({ typeName: "חשבונית מס", number: 10301, customerPo: "1933", cancelled: true }),
    doc({ typeName: "הזמנה", number: 22777, customerPo: "1933", accountKey: "10999", accountName: "קיבוץ אחר" }),
  ];
  const found = matchDocs(["1933"], real, custj);
  assert.deepEqual(found.map((d) => [d.typeName, d.number, d.sameCustomer]), [["תעודת משלוח", 83283, true], ["הזמנה", 22505, true], ["הזמנה", 22777, false]]);
  assert.equal(hashCheckState(found), "found");
  // אותו מספר רק אצל לקוח אחר: מוצג בנפרד, ואינו "נמצא" (בעלים 12.11)
  const other = matchDocs(["1933"], [real[3]!], custj);
  assert.deepEqual(other.map((d) => d.sameCustomer), [false]);
  assert.equal(hashCheckState(other), "none");
  // הלקוח לא זוהה: המספר שייך ללקוח אחד בחשבשבת — זה הוא
  assert.equal(hashCheckState(matchDocs(["1933"], [real[0]!], { name: "" })), "found");
  assert.equal(hashCheckState(matchDocs(["1933"], [real[0]!, real[3]!], { name: "" })), "none");

  const now = new Date("2026-11-18T10:00:00Z");
  const base: HashCheck = { at: "2026-11-18T09:00:00Z", by: "עובד ד", orderNos: ["1933"], state: "none", docs: [] };
  assert.equal(approveGate(undefined, now), "missing");
  assert.equal(approveGate(base, now), "");
  assert.equal(approveGate({ ...base, state: "no_number", orderNos: [] }, now), "");
  assert.equal(approveGate({ ...base, state: "found", docs: found }, now), "found");
  assert.equal(approveGate({ ...base, state: "unreachable" }, now), "unreachable");
  assert.equal(approveGate({ ...base, capped: true }, now), "capped");
  assert.equal(approveGate({ ...base, at: "2026-11-17T09:59:00Z" }, now), "stale", "older than 24 hours");

  assert.equal(hashCheckText({ ...base, state: "found", docs: found }), "נמצא בחשבשבת להזמנה 1933: תעודת משלוח 83283 · הזמנה 22505 · אותו מספר אצל לקוח אחר: קיבוץ אחר");
  assert.equal(hashCheckText(base), "אין בחשבשבת מסמך להזמנה 1933");
  assert.match(gateRefusal("missing", undefined), /עוד לא נבדקה בחשבשבת/);
  assert.match(gateRefusal("found", { ...base, state: "found", docs: found }), /נמצא בחשבשבת להזמנה 1933/);
  // הדחייה ככפילות אומרת "כפילות" (לא מלמדת את המסנן "לא הזמנה") ונוקבת במסמך
  assert.equal(hashDuplicateReason({ ...base, state: "found", docs: found }), "כפילות: הזמנה 1933 כבר בחשבשבת (תעודת משלוח 83283 · הזמנה 22505)");
});

/** מפעל מחובר לחשבשבת, עם סוכן מדומה שעונה לחיפוש לפי מה שנשאל */
async function connectedPlant(name: string) {
  const hq = await import("@/lib/mes/hash-query.server");
  const hc = await import("@/lib/mes/mail/hash-check.server");
  hq.useHashStore("memory");
  const uid = `hc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "עובד ד", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name })) as { plantId: string };
  await raw(`update members set can_approve_mail = true where plant_id = $1`, [p.plantId]);
  const boxId = `box-${p.plantId}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, source) values ($1, $2, 'gmail', 'orders@gmail.test', 'gmail')`, [boxId, p.plantId]);
  const { token } = must(await api.createHashToken()) as { token: string };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const post = async (action: string, body: unknown) => (await hq.handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action)).json() as Promise<any>;
  const agent = { docs: {} as Record<string, Record<string, unknown>[]>, silent: false, asked: [] as string[] };
  /** הסוכן עונה בזמן שהעבודה רצה */
  const whileAgent = async <T,>(work: Promise<T>): Promise<T> => {
    let done = false;
    const loop = (async () => {
      while (!done) {
        for (const r of (await post("next", {})).requests as { id: string; params: { kind: string; q?: string; all?: boolean } }[]) {
          agent.asked.push(`${r.params.kind}/${r.params.q ?? ""}/${r.params.all ? "all" : "year"}`);
          if (!agent.silent) await post("answer", { id: r.id, ok: true, data: { accounts: [], docs: agent.docs[r.params.q ?? ""] ?? [], lines: [], items: [] } });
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
  const done = () => {
    hc.useHashCheckWait(null);
    hq.useHashStore(null);
  };
  return { plantId: p.plantId, uid, boxId, post, agent, whileAgent, done, hc };
}

async function proposal(p: { plantId: string; boxId: string }, subject: string, order: Record<string, unknown>, kind = "new_order"): Promise<string> {
  const mid = crypto.randomUUID();
  const id = crypto.randomUUID();
  await raw(
    `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, attachments)
     values ($1, $2, $3, $4, $4, 'user109@example.com', $5, 'מצורפת הזמנה', 'processed', '[]')`,
    [mid, p.plantId, p.boxId, `g-${mid}`, subject],
  );
  const full = { customer: "", taxId: "", orderNo: "", lines: [{ itemCode: `IT-${id.slice(0, 6)}`, description: "שקית", qty: "1150" }], ...order };
  await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, $4, $5, $6, 'pending')`, [id, p.plantId, mid, kind, subject, JSON.stringify({ order: full })]);
  return id;
}
const row = (typeName: string, number: number, customerPo: string, over: Record<string, unknown> = {}) => ({ id: number, type: 6, typeName, number, date: "2026-10-12", accountKey: "10122", accountName: 'לקוח י בע"מ', customerPo, cancelled: 0, ...over });
const events = async (plantId: string, action: string) => (await raw(`select detail, user_name, proposal_id from mail_events where plant_id = $1 and action = $2 order by created_at`, [plantId, action])) as { detail: string; user_name: string; proposal_id: string }[];
const stored = async (id: string) => JSON.parse(((await raw(`select payload from mail_proposals where id = $1`, [id]))[0] as { payload: string }).payload) as { hashCheck?: HashCheck; hashOverride?: { by: string; gate: string; said: string } };
const statusOf = async (id: string) => ((await raw(`select status from mail_proposals where id = $1`, [id]))[0] as { status: string }).status;

test("a plant connected to Hashavshevet: a new order opens only after a check that found no document — or with the approver's explicit word, which is recorded", async () => {
  const f = await connectedPlant("מפעל בדיקת חשבשבת");
  try {
    await raw(`insert into customers (id, plant_id, name, tax_id, customer_no) values ($1, $2, 'לקוח י', '519000145', '10122')`, [crypto.randomUUID(), f.plantId]);
    await f.post("next", {});

    // ── המקרה של הבוט: "רכש מס׳ 1814" של לקוח י. בחשבשבת אין מסמך עם הזמנת לקוח 1814 (יש 1933 ו־1961, ומסמך של לקוח אחר שמספרו 1814)
    const reply = await proposal(f, "Re: שקית נייר עם ידיות משרוך בד", { customer: "לקוח י", taxId: "519000145", orderNo: "1814" });
    assert.match((await approve(reply) as { ok: false; error: string }).error, /עוד לא נבדקה בחשבשבת/, "not checked: refused");
    f.agent.docs["1814"] = [row("הזמנה", 1814, "9933", { accountKey: "10400", accountName: "לקוח אחר" }), row("הזמנה", 22505, "1933"), row("הזמנה", 22611, "1961")];
    const none = must(await f.whileAgent(check(reply)));
    assert.equal(none.check.state, "none");
    assert.deepEqual(none.check.docs, []);
    assert.equal(none.text, "אין בחשבשבת מסמך להזמנה 1814");
    // (מ־25.11 אותה בדיקה שואלת גם על הפריטים של ההזמנה, סוג "item": order-hash-checks.test.ts)
    assert.deepEqual(f.agent.asked.filter((a) => a.startsWith("search/")), ["search/1814/all"], "one read-only search over all years");
    assert.equal((await stored(reply)).hashCheck?.state, "none");
    assert.deepEqual((await events(f.plantId, "hash_check")).map((e) => [e.detail, e.user_name, e.proposal_id]), [["אין בחשבשבת מסמך להזמנה 1814", "עובד ד", reply]]);
    const card = must(await list("pending")).items.find((i) => i.id === reply)!;
    assert.deepEqual([card.hashConnected, card.hashGate], [true, ""]);
    assert.ok(must(await approve(reply)).order, "checked and nothing found: opens with no flag");

    // ── יש בחשבשבת הזמנה ותעודת משלוח של אותו לקוח עם המספר; חשבונית מבוטלת לא נחשבת
    const known = await proposal(f, "הזמנה 1933", { customer: "לקוח י", taxId: "519000145", orderNo: "PO-1933" });
    f.agent.docs["1933"] = [row("הזמנה", 22505, "1933"), row("תעודת משלוח", 83283, "PO 1933", { type: 10, date: "2026-10-20" }), row("חשבונית מס", 10301, "1933", { type: 4, cancelled: 1 })];
    const found = must(await f.whileAgent(check(known)));
    assert.equal(found.check.state, "found");
    assert.deepEqual(found.check.docs.map((d) => [d.typeName, d.number, d.date, d.sameCustomer]), [["תעודת משלוח", 83283, "2026-10-20", true], ["הזמנה", 22505, "2026-10-12", true]]);
    assert.equal(must(await list("pending")).items.find((i) => i.id === known)!.hashGate, "found");
    const refused = (await approve(known)) as { ok: false; error: string };
    assert.equal(refused.ok, false);
    assert.match(refused.error, /נמצא בחשבשבת להזמנה PO-1933: תעודת משלוח 83283 · הזמנה 22505/);
    assert.equal(await statusOf(known), "pending");
    assert.deepEqual(await events(f.plantId, "hash_override"), []);
    // האישור המפורש: נפתח, ונרשם מי אישר ומה אמרה הבדיקה
    assert.ok(must(await approve(known, true)).order);
    const over = await events(f.plantId, "hash_override");
    assert.equal(over.length, 1);
    assert.match(over[0]!.detail, /באישור מפורש של איש ה־IT לשעבר · נמצא בחשבשבת להזמנה PO-1933: תעודת משלוח 83283 · הזמנה 22505/);
    assert.deepEqual([(await stored(known)).hashOverride?.by, (await stored(known)).hashOverride?.gate], ["עובד ד", "found"]);
    // דחייה ככפילות בלחיצה אחת: הסיבה נוקבת במסמך מחשבשבת, והמסנן לא לומד מזה "לא הזמנה"
    assert.equal(must(await anyApi.rejectProposal({ id: known, reason: "", duplicate: true })), true);
    const rejected = (await raw(`select status, reason from mail_proposals where id = $1`, [known]))[0] as { status: string; reason: string };
    assert.deepEqual([rejected.status, rejected.reason], ["rejected", "כפילות: הזמנה PO-1933 כבר בחשבשבת (תעודת משלוח 83283 · הזמנה 22505)"]);
    assert.equal(((await raw(`select count(*)::int as n from mail_examples where plant_id = $1`, [f.plantId]))[0] as { n: number }).n, 0);

    // ── אותו מספר רק אצל לקוח אחר: מוצג בנפרד, לא "נמצא", ולא חוסם
    const elsewhere = await proposal(f, "הזמנה 5371", { customer: "לקוח י", taxId: "519000145", orderNo: "5371" });
    f.agent.docs["5371"] = [row("הזמנה", 22900, "5371", { accountKey: "10300", accountName: "לקוח ב" })];
    const apart = must(await f.whileAgent(check(elsewhere)));
    assert.equal(apart.check.state, "none");
    assert.deepEqual(apart.check.docs.map((d) => [d.accountName, d.sameCustomer]), [["לקוח ב", false]]);
    assert.match(apart.text, /אותו מספר אצל לקוח אחר: לקוח ב/);
    assert.ok(must(await approve(elsewhere)).order);
    assert.match(((await anyApi.rejectProposal({ id: elsewhere, reason: "", duplicate: true })) as { ok: false; error: string }).error, /לא נמצאה הזמנה קיימת/, "no one-click duplicate for another customer's document");

    // ── אין מספר הזמנה: אין לפי מה לחפש, הסוכן לא נשאל, והפתיחה עוברת
    const asked = f.agent.asked.filter((a) => a.startsWith("search/")).length;
    const bare = await proposal(f, "הזמנה בלי מספר", { customer: "לקוח י", orderNo: "" });
    const noNumber = must(await f.whileAgent(check(bare)));
    assert.equal(noNumber.check.state, "no_number");
    assert.equal(f.agent.asked.filter((a) => a.startsWith("search/")).length, asked);
    assert.ok(must(await approve(bare)).order);

    // ── בדיקה ישנה מיממה לא נחשבת: נשאל שוב
    const old = await proposal(f, "הזמנה 7001", { customer: "לקוח י", orderNo: "7001" });
    must(await f.whileAgent(check(old)));
    assert.ok(must(await approve(old)).order);
    await raw(`update mail_proposals set payload = jsonb_set(payload::jsonb, '{hashCheck,at}', to_jsonb((now() - interval '25 hours')::text))::text where id = $1`, [old]);
    assert.equal(must(await list("pending")).items.find((i) => i.id === old)!.hashGate, "stale");
    assert.match(((await approve(old)) as { ok: false; error: string }).error, /ישנה מיממה/);
    must(await f.whileAgent(check(old)));
    assert.ok(must(await approve(old)).order);
    // קריאה מחדש ששינתה את מספר ההזמנה: הבדיקה הקודמת הייתה על מספר אחר, ולא נחשבת
    await raw(`update mail_proposals set payload = jsonb_set(payload::jsonb, '{order,orderNo}', '"7002"'::jsonb)::text where id = $1`, [old]);
    assert.equal(must(await list("pending")).items.find((i) => i.id === old)!.hashGate, "missing");

    // ── החיפוש החזיר את המקסימום (40) ולא נמצא מסמך: לא בטוח שהכל נבדק — צריך אישור מפורש
    const many = await proposal(f, "הזמנה 8800", { customer: "לקוח י", orderNo: "8800" });
    f.agent.docs["8800"] = Array.from({ length: 40 }, (_, i) => row("הזמנה", 30000 + i, `8800${i}`));
    const capped = must(await f.whileAgent(check(many)));
    assert.deepEqual([capped.check.state, capped.check.capped], ["none", true]);
    assert.match(((await approve(many)) as { ok: false; error: string }).error, /החזיר את המקסימום/);

    // ── הסוכן מחובר ולא עונה: "לא ענתה", והפתיחה רק באישור מפורש
    const quiet = await proposal(f, "הזמנה 9100", { customer: "לקוח י", orderNo: "9100" });
    f.agent.silent = true;
    f.hc.useHashCheckWait(300);
    const silent = must(await f.whileAgent(check(quiet)));
    assert.deepEqual([silent.check.state, silent.check.note], ["unreachable", "חשבשבת לא ענתה בזמן"]);
    assert.match(((await approve(quiet)) as { ok: false; error: string }).error, /חשבשבת לא ענתה/);
    assert.ok(must(await approve(quiet, true)).order);
    assert.match((await events(f.plantId, "hash_override")).at(-1)!.detail, /חשבשבת לא ענתה \(חשבשבת לא ענתה בזמן\)/);
  } finally {
    f.done();
  }
});

test("a connected plant whose agent has not called lately: 'did not answer' at once, without waiting for it", async () => {
  const f = await connectedPlant("מפעל סוכן כבוי");
  try {
    const id = await proposal(f, "הזמנה 4400", { customer: "לקוח", orderNo: "4400" });
    const started = Date.now();
    const out = must(await check(id));
    assert.deepEqual([out.check.state, out.check.note], ["unreachable", "השרת של חשבשבת לא מחובר כרגע"]);
    assert.ok(Date.now() - started < 3000);
    assert.equal(must(await list("pending")).items.find((i) => i.id === id)!.hashGate, "unreachable");
  } finally {
    f.done();
  }
});

test("a plant with no Hashavshevet connection is exactly as before: no line on the card, no check needed, the order opens", async () => {
  const uid = `hc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל בלי חשבשבת" })) as { plantId: string };
  await raw(`update members set can_approve_mail = true where plant_id = $1`, [p.plantId]);
  const boxId = `box-${p.plantId}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, source) values ($1, $2, 'gmail', 'orders@gmail.test', 'gmail')`, [boxId, p.plantId]);
  const id = await proposal({ plantId: p.plantId, boxId }, "הזמנה 1814", { customer: "לקוח י", orderNo: "1814" });
  const card = must(await list("pending")).items.find((i) => i.id === id)!;
  assert.deepEqual([card.hashConnected, card.hashGate], [undefined, undefined]);
  assert.ok(must(await approve(id)).order);
  assert.deepEqual(await events(p.plantId, "hash_override"), []);
});
