// ששת החשדות מסקירת הקוד. כל בדיקה כאן נכשלה לפני התיקון ועוברת אחריו.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { fakeGmailOut, resetGmailOut } from "./gmail-out.ts";
import * as due from "@/lib/mes/due-date-api";
import { addBusinessDays, israelToday } from "@/lib/mes/rules/business-days";
import { heDate as catalogDate } from "@/lib/mes/catalog";
import { heDate, heDateTime, heDay } from "@/lib/mes/rules/delivery-status";
import { shortTime } from "@/lib/mes/box-qr";
import { csvFileName, deliveriesCsv, jobsCsv, type JobCsvRow } from "@/lib/mes/rules/csv";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, `expected failure, got ok: ${JSON.stringify((r as { data: unknown }).data)?.slice(0, 200)}`);
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

let seq = 0;
async function newPlant() {
  const uid = `sus${++seq}-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל חשדות", `${uid}@t.test`]);
  asUser(uid);
  return { ...must(await api.bootstrap({ plantName: "מפעל חשדות" })), uid };
}
let jobSeq = 700000;
async function newDraft(qty = 1000, centers = ["print", "die"]) {
  const jobNo = String(++jobSeq);
  const { id: orderId } = must(
    await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח חשדות", itemCode: `IT-${jobNo}`, description: "מוצר", qty, gross: qty, dueDate: "2026-12-01" }),
  );
  const { id } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId: id, centers }));
  return { woId: id, orderId, jobNo };
}
async function failOn(table: string, cond: string, body: () => Promise<void>) {
  const fn = `_sus_${table}`;
  await raw(`create or replace function ${fn}() returns trigger language plpgsql as $$ begin if ${cond} then raise exception 'injected'; end if; return new; end $$`);
  await raw(`create trigger ${fn} before insert or update on ${table} for each row execute function ${fn}()`);
  try {
    await body();
  } finally {
    await raw(`drop trigger ${fn} on ${table}`);
  }
}

/** כמו Safari: new Date(string) מקבל רק את הפורמט של התקן (YYYY-MM-DDTHH:mm:ss.sssZ / ±HH:mm), לא את מה ש־Postgres מחזיר */
function withStrictDateParsing(fn: () => void) {
  const Real = Date;
  const strict = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2}))?$/;
  class StrictDate extends Real {
    constructor(...args: unknown[]) {
      if (args.length === 1 && typeof args[0] === "string" && !strict.test(args[0])) super(NaN);
      else super(...(args as []));
    }
    static parse(s: string) {
      return strict.test(s) ? Real.parse(s) : NaN;
    }
  }
  globalThis.Date = StrictDate as DateConstructor;
  try {
    fn();
  } finally {
    globalThis.Date = Real;
  }
}

// ───────── חשד 1+2: פורמט תאריך אחד (04/10/2026), בלי תלות באופן ש־Safari קורא מחרוזת מהמסד
test("suspect: every date formatter shows 04/10/2026", () => {
  assert.equal(catalogDate("2026-10-04"), "04/10/2026");
  assert.equal(heDay("2026-10-04"), "04/10/2026");
  assert.equal(heDate("2026-10-04T07:00:00Z"), "04/10/2026");
  // חותמת זמן אחרי חצות בישראל היא עדיין היום הקודם ב־UTC
  assert.equal(heDate("2026-10-03T22:30:00Z"), "04/10/2026");
  assert.equal(heDateTime("2026-10-04T07:05:00Z"), "04/10/2026 10:05");
  assert.equal(shortTime("2026-10-04 07:05:00+00"), "04/10/2026 10:05");
});

test("suspect: a Postgres timestamp string is shown the same in a strict (Safari-like) browser", () => {
  withStrictDateParsing(() => {
    assert.equal(heDateTime("2026-10-04 07:05:00.123456+00"), "04/10/2026 10:05");
    assert.equal(heDate("2026-10-03 22:30:00+00"), "04/10/2026");
    assert.equal(heDateTime("2026-10-04 10:05:00+03"), "04/10/2026 10:05");
  });
});

test("suspect: no screen formats or splits a date by itself", () => {
  // כל תצוגת תאריך עוברת דרך rules/dates.ts. hashavshevet.ts הוא פורמט קובץ של מערכת חיצונית, לא תצוגה.
  const allowed = new Set(["src/lib/mes/rules/dates.ts", "src/lib/mes/hashavshevet.ts"]);
  const bad: string[] = [];
  const walk = (dir: string) => {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(name)) {
        const rel = path.relative(process.cwd(), p).split(path.sep).join("/");
        if (allowed.has(rel)) continue;
        fs.readFileSync(p, "utf8").split("\n").forEach((line, i) => {
          if (/toLocaleDateString|toLocaleTimeString|split\("-"\)\.reverse\(\)|toISOString\(\)\.slice\(0, 10\)|toLocaleString\("he-IL", \{[^}]*timeZone|getHours\(\)|(At|Seen|\.at)(\.replace\("T", " "\))?\.slice\(0, 16\)/.test(line)) bad.push(`${rel}:${i + 1}`);
        });
      }
    }
  };
  walk(path.join(process.cwd(), "src"));
  assert.deepEqual(bad, []);
});

test("suspect: our documents show the company address user18@example.com — info@ and zahav@ do not exist", () => {
  const bad: string[] = [];
  const walk = (dir: string) => {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(name)) {
        const rel = path.relative(process.cwd(), p).split(path.sep).join("/");
        fs.readFileSync(p, "utf8").split("\n").forEach((line, i) => {
          if (/\b(info|zahav)@plant\.example/i.test(line)) bad.push(`${rel}:${i + 1}`);
        });
      }
    }
  };
  walk(path.join(process.cwd(), "src"));
  assert.deepEqual(bad, []);
});

test("suspect: CSV date columns use the same format", () => {
  const row: JobCsvRow = {
    woNo: "1", kindLabel: "", statusLabel: "", stationLabel: "", customer: "", orderNo: "", orderCode: "", itemCode: "", description: "",
    qty: 1, dueDate: "2026-12-01", createdAt: "2026-10-03 22:30:00+00", createdBy: "", linked: "",
  };
  const line = jobsCsv([row]).split("\r\n")[1]!;
  assert.ok(line.includes(",01/12/2026,04/10/2026,"), line);
  const d = deliveriesCsv([{ docNo: "M00001/26", date: heDay("2026-10-04"), status: "", customer: "", orderCode: "", orderNo: "", jobNo: "", itemCode: "", description: "", ordered: 1, qty: 1, createdBy: "", cancelReason: "" }]);
  assert.ok(d.split("\r\n")[1]!.startsWith("M00001/26,04/10/2026,"), d);
});

// ───────── חשד 3: שם קובץ ה־CSV לפי שעון ישראל
test("suspect: CSV file name carries today's Israeli date between midnight and 03:00", () => {
  // 01:30 בישראל ב־4 באוקטובר = 22:30 UTC ב־3 באוקטובר
  assert.equal(csvFileName("תעודות-משלוח", new Date("2026-10-03T22:30:00Z")), "תעודות-משלוח-04.10.2026.csv");
  assert.equal(csvFileName("שאילתא-פקעות", new Date("2026-10-04T12:00:00Z")), "שאילתא-פקעות-04.10.2026.csv");
});

// ───────── חשד 4: הצעת מייל לא נתקעת ב"שולח", ולא נשלחת פעמיים
function fakeGraph() {
  const inbox = new Map<string, { id: string; from: string; subject: string; body: string; conv?: string }>();
  const sent: { path: string; at: string; conv: string }[] = [];
  let failSend = false;
  (globalThis as any).__netivGraph = async (p: string, init: { method?: string; body?: unknown } = {}) => {
    if (p.includes("/mailFolders/inbox?")) return { id: "inbox", totalItemCount: inbox.size };
    if (p.includes("/messages/delta") || p.startsWith("https://fake/delta")) {
      return {
        value: [...inbox.values()].map((m) => ({
          id: m.id, subject: m.subject, from: { emailAddress: { address: m.from, name: "לקוח" } },
          receivedDateTime: new Date().toISOString(), conversationId: m.conv ?? m.id, internetMessageId: `<${m.id}@x>`,
          bodyPreview: m.body.slice(0, 100), hasAttachments: false, parentFolderId: "inbox",
        })),
        "@odata.deltaLink": "https://fake/delta?token=1",
      };
    }
    if (p.endsWith("/reply")) {
      if (failSend) throw new Error("Graph 503");
      const id = decodeURIComponent(p.match(/\/messages\/([^/]+)\/reply$/)![1]!);
      const m = inbox.get(id)!;
      sent.push({ path: p, at: new Date().toISOString(), conv: m.conv ?? m.id });
      return undefined;
    }
    if (p.includes("/mailFolders/sentitems/messages")) {
      const conv = decodeURIComponent(p).match(/conversationId eq '([^']+)'/)?.[1] ?? "";
      return { value: sent.filter((s) => s.conv === conv).map((s, i) => ({ id: `s${i}`, sentDateTime: s.at, conversationId: s.conv })) };
    }
    const msg = p.match(/\/messages\/([^/?]+)\?/);
    if (msg) {
      const m = inbox.get(decodeURIComponent(msg[1]!))!;
      return { id: m.id, subject: m.subject, from: { emailAddress: { address: m.from, name: "לקוח" } }, body: { content: m.body }, hasAttachments: false, conversationId: m.conv ?? m.id, internetMessageId: `<${m.id}@x>` };
    }
    throw new Error(`unexpected graph call ${p} ${init.method ?? ""}`);
  };
  return { inbox, sent, setFail: (v: boolean) => (failSend = v) };
}

test("suspect: a status reply is either sent and marked sent, or stays a draft with an error — never stuck, never sent twice", async () => {
  process.env.MAIL_AI = "off";
  const g = fakeGraph();
  try {
    const p = await newPlant();
    // כל מענה יוצא דרך Gmail: הכשל והספירה על השליחה המדומה
    let gmailFail = false;
    await fakeGmailOut(p.plantId, g.sent as any, { fail: () => gmailFail });
    // the same outbox also carries the owner's incident mail (src/lib/incidents, 13.12): count only the replies to the customer
    const toBuyer = () => g.sent.filter((m: any) => m.mail?.to?.includes("buyer@customer.test"));
    const box = must(await api.connectMailbox({ userId: p.uid, address: "user95@example.com" }));
    g.inbox.set("q1", { id: "q1", from: "buyer@customer.test", subject: "שאלה", body: "מה הסטטוס של פקע 241101? מתי יהיה מוכן?" });
    must(await api.scanMailboxNow(box.mailboxId));
    const status = must(await api.listProposals("pending")).items.find((x) => x.kind === "status")!;
    assert.ok(status);
    const row = async () => (await raw(`select status, send_error from mail_proposals where id = $1`, [status.id]).catch(async () => raw(`select status, '' as send_error from mail_proposals where id = $1`, [status.id])))[0] as any;

    // השליחה נכשלה: נשאר טיוטה עם שגיאה, כלום לא נשלח
    gmailFail = true;
    fails(await api.approveProposal({ id: status.id }), /לא נשלחה/);
    assert.equal((await row()).status, "pending");
    assert.match((await row()).send_error, /503/);
    assert.equal(toBuyer().length, 0);
    assert.match(must(await api.listProposals("pending")).items.find((x) => x.id === status.id)!.sendError, /503/, "the queue shows the draft with its error");
    gmailFail = false;

    // השליחה הצליחה אבל העדכון אחריה נכשל: לא נשאר "שולח"
    await failOn("mail_events", "new.action = 'approve'", async () => {
      fails(await api.approveProposal({ id: status.id }));
    });
    assert.equal(toBuyer().length, 1, "sent once");
    assert.notEqual((await row()).status, "sending", "stuck in 'sending'");
    assert.equal((await row()).status, "pending");

    // לחיצה חוזרת: מסמנת "נשלח" בלי לשלוח שוב
    must(await api.approveProposal({ id: status.id }));
    assert.equal((await row()).status, "approved");
    assert.equal(toBuyer().length, 1, "not sent twice");
    fails(await api.approveProposal({ id: status.id }), /כבר טופלה/);
    assert.equal(toBuyer().length, 1);
    const reply = (toBuyer()[0] as any).mail;
    assert.deepEqual(reply.to, ["buyer@customer.test"], "the reply goes to the customer");
    assert.match(reply.subject, /^Re: /);
  } finally {
    resetGmailOut();
    delete (globalThis as any).__netivGraph;
  }
});

// ───────── חשד 5: ביטול שינוי תאריך מפק״ע אחת מחזיר רק אותה
test("suspect: undoing a due-date change on one job returns only that job to its previous date", async () => {
  const p = await newPlant();
  const wo = (await raw(`select * from work_orders where plant_id = $1 and wo_no = '241102'`, [p.plantId]))[0] as any;
  // פקע אחות על אותה הזמנה
  const sibId = crypto.randomUUID();
  await raw(
    `insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by)
     values ($1, $2, '241102P', $3, 500, 500, 'רגיל', '', 'released', $4)`,
    [sibId, p.plantId, wo.order_id, p.uid],
  );
  await raw(`insert into route_steps (id, work_order_id, seq, center_id, status) values ($1, $2, 1, 'pack', 'active')`, [crypto.randomUUID(), sibId]);
  const dueOf = async (id: string) => must(await api.getJobCard(id)).dueDate;
  const before = await dueOf(wo.id);
  assert.equal(await dueOf(sibId), before);

  // תאריך אספקה חדש חייב להיות מהיום והלאה ויום עבודה: תאריך קבוע שעבר מפיל את הבדיקה בלי שום תקלה באתר, אז שני התאריכים מחושבים מהיום
  const first = addBusinessDays(israelToday(), 3);
  const second = addBusinessDays(israelToday(), 8);
  must(await due.changeDueDate({ woId: wo.id, dueDate: first, reason: "בקשת לקוח" }));
  assert.equal(await dueOf(wo.id), first);
  assert.equal(await dueOf(sibId), first, "a change updates every open job of the order");

  const slip = must(await api.getInquiry(wo.id)).movements.find((m) => m.kind === "slip")!;
  must(await api.undoMovement({ id: slip.id, reason: "בדיקה" }));
  assert.equal(await dueOf(wo.id), before, "the undone job is back on its previous date");
  assert.equal(await dueOf(sibId), first, "the sibling is not touched by the undo");

  // שינוי חדש ממשיך לעדכן את כל הפקעות הפתוחות
  must(await due.changeDueDate({ woId: sibId, dueDate: second, reason: "בקשת לקוח" }));
  assert.equal(await dueOf(wo.id), second);
  assert.equal(await dueOf(sibId), second);
});

// ───────── חשד 6: פעולות שכותבות כמה דברים נשמרות כפעולה אחת
test("suspect: a release that fails midway releases nothing", async () => {
  await newPlant();
  const a = await newDraft();
  const b = await newDraft();
  await failOn("movements", `new.kind = 'release' and new.work_order_id = '${b.woId}'`, async () => {
    fails(await api.releaseWork([a.woId, b.woId]));
  });
  const st = await raw(`select id, status from work_orders where id in ($1, $2)`, [a.woId, b.woId]);
  assert.deepEqual(st.map((r: any) => r.status), ["draft", "draft"], JSON.stringify(st));
  assert.equal(((await raw(`select count(*)::int as n from movements where kind = 'release' and work_order_id in ($1, $2)`, [a.woId, b.woId]))[0] as any).n, 0);
});

test("suspect: a shared process that fails midway changes no job", async () => {
  await newPlant();
  const a = await newDraft(1000, ["print", "die"]);
  const b = await newDraft(1000, ["print", "die"]);
  const route = async (id: string) => (await raw(`select center_id from route_steps where work_order_id = $1 order by seq`, [id])).map((r: any) => r.center_id);
  const before = [await route(a.woId), await route(b.woId)];
  await failOn("movements", `new.kind = 'route' and new.work_order_id = '${b.woId}'`, async () => {
    fails(await api.applySharedProcess({ woIds: [a.woId, b.woId], mode: "new", centers: ["print", "glue"] }));
  });
  assert.deepEqual([await route(a.woId), await route(b.woId)], before);
});

async function issuedNote(p: { plantId: string }, all = true) {
  const ord = (await raw(`select id from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as any;
  const cand = must(await api.listShipCandidates()).find((c) => c.id === ord.id)!;
  const d = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: all ? cand.qty : 100 }] }));
  must(await api.issueDelivery(d.id));
  const wo = (await raw(`select id from work_orders where plant_id = $1 and wo_no = '241101'`, [p.plantId]))[0] as any;
  return { deliveryId: d.id, woId: wo.id as string };
}
const note = (id: string) => ({ id, name: "חתום.pdf", mime: "application/pdf", data: "JVBERi0xLjQK" });

test("suspect: a signed note whose job movement fails is not received at all", async () => {
  const p = await newPlant();
  const { deliveryId, woId } = await issuedNote(p, false);
  await failOn("movements", "new.kind = 'delivered'", async () => {
    fails(await api.receiveSignedNote(note(deliveryId)));
  });
  const d = (await raw(`select status, pod_name from deliveries where id = $1`, [deliveryId]))[0] as any;
  assert.equal(d.status, "issued");
  assert.equal(d.pod_name, "");
  assert.equal(((await raw(`select count(*)::int as n from delivery_events where delivery_id = $1 and action = 'ship'`, [deliveryId]))[0] as any).n, 0);
  assert.equal(((await raw(`select count(*)::int as n from movements where work_order_id = $1 and kind = 'delivered'`, [woId]))[0] as any).n, 0);
});

test("suspect: closing shipped jobs that fails midway closes nothing and keeps the note open", async () => {
  const p = await newPlant();
  const { deliveryId, woId } = await issuedNote(p, true);
  const shipStep = async () => ((await raw(`select status from route_steps where work_order_id = $1 and center_id = 'ship'`, [woId]))[0] as any)?.status;
  assert.equal(await shipStep(), "active");
  await failOn("movements", "new.kind = 'shipped'", async () => {
    fails(await api.receiveSignedNote(note(deliveryId)));
  });
  assert.equal(((await raw(`select status from work_orders where id = $1`, [woId]))[0] as any).status, "released");
  assert.equal(await shipStep(), "active");
  assert.equal(((await raw(`select status from deliveries where id = $1`, [deliveryId]))[0] as any).status, "issued");
  // אחרי התקלה: אותה קליטה עובדת וסוגרת את הפקע
  must(await api.receiveSignedNote(note(deliveryId)));
  assert.equal(((await raw(`select status from work_orders where id = $1`, [woId]))[0] as any).status, "done");
});

test("suspect: deleting a combination that fails midway deletes nothing — its waiting children stay with it", async () => {
  await newPlant();
  const order = async (itemCode: string) => {
    const jobNo = String(630000 + Math.floor(Math.random() * 99999));
    return must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode, description: itemCode, qty: 500, gross: 500, dueDate: "2026-12-01" })).id;
  };
  const combo = must(await api.mergeOrders({ name: "למחיקה", parts: [{ orderId: await order("DEL-A"), qty: 500, ups: 1 }, { orderId: await order("DEL-B"), qty: 500, ups: 1 }] }));
  const kids = async () => (await raw(`select count(*)::int as n from work_orders where id in (select child_wo_id from wo_parts where parent_wo_id = $1)`, [combo.id]))[0] as any;
  assert.equal((await kids()).n, 2, "the combination has two waiting children");
  // הפקע המאוחדת עצמה לא נמחקת (תקלה) — הבנים לא נמחקים בלעדיה
  const fn = "_sus_del_wo";
  await raw(`create or replace function ${fn}() returns trigger language plpgsql as $$ begin if old.id = '${combo.id}' then raise exception 'injected'; end if; return old; end $$`);
  await raw(`create trigger ${fn} before delete on work_orders for each row execute function ${fn}()`);
  try {
    fails(await api.deleteWo(combo.id));
  } finally {
    await raw(`drop trigger ${fn} on work_orders`);
  }
  assert.equal((await kids()).n, 2, "children kept");
  assert.equal(((await raw(`select count(*)::int as n from work_orders where id = $1`, [combo.id]))[0] as any).n, 1);
  // אחרי התקלה: המחיקה עובדת ומוחקת הכל
  must(await api.deleteWo(combo.id));
  assert.equal((await kids()).n, 0);
});
