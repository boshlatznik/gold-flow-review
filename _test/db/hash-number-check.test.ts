// כפילות בחשבשבת לפי מספר וחשבון, לא לפי טקסט (CTO 24.11.2026, 13:17). M00008 קיימת בחשבשבת כמסמך 10 מספר 2600008, מזהה 98747,
// חשבון 11310, וב־GOLD FLOW אין לה מזהה מסמך; חיפוש "M00008" לא מוצא אותה. כאן: הכלל (rules/hash-doc-match), ההתאמה החד־פעמית
// (ריצה יבשה, ואז apply רק על מה שנמצא), שתעודה שהמספר שלה קיים לא נשלחת שוב לעולם, ובדיקת הקיום של הסוכן לפי מספר בכל חשבון.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleHashSync } from "@/lib/mes/hash-sync.server";
import { handleLogisticsBot } from "@/lib/mes/logistics-bot.server";
import { reconcileByNumber, reconcileInput, windowsOf, type DocsSource } from "@/lib/mes/hash-number-reconcile.server";
import { matchNoteDoc, type DocLite } from "@/lib/mes/rules/hash-doc-match";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

/** M00008 כמו שהיא בחשבשבת (CTO 24.11) */
const M00008: DocLite = { id: 98747, type: 10, number: 2600008, accountKey: "11310", date: "2026-10-30" };

test("rule: found only on number + account + note type; the number alone is a mismatch; text never counts", () => {
  assert.deepEqual(matchNoteDoc({ docNumber: 2600008, customerKey: "11310" }, [M00008]), { state: "found", doc: M00008 });
  assert.deepEqual(matchNoteDoc({ docNumber: 2600008, customerKey: " 11310 " }, [{ ...M00008, accountKey: "11310  " }]).state, "found", "keys compared trimmed");
  const newer = { ...M00008, id: 99001, type: 4 };
  assert.equal((matchNoteDoc({ docNumber: 2600008, customerKey: "11310" }, [M00008, newer]) as { doc: DocLite }).doc.id, 99001, "the newest document");
  // the number under another account, or a note of ours with no account key: check by hand, never "found"
  assert.deepEqual(matchNoteDoc({ docNumber: 2600008, customerKey: "20001" }, [M00008]), { state: "mismatch", docs: [M00008] });
  assert.equal(matchNoteDoc({ docNumber: 2600008, customerKey: "" }, [M00008]).state, "mismatch");
  // an invoice (type 1) with the number is not a delivery note; another number is nothing, whatever its text says
  assert.equal(matchNoteDoc({ docNumber: 2600008, customerKey: "11310" }, [{ ...M00008, type: 1 }]).state, "missing");
  assert.equal(matchNoteDoc({ docNumber: 2600008, customerKey: "11310" }, [{ ...M00008, number: 2600080 }]).state, "missing");
  assert.equal(matchNoteDoc({ docNumber: 0, customerKey: "11310" }, [M00008]).state, "missing");
});

test("rule: windows of up to 60 days cover the whole range; the apply list is a list of note numbers", () => {
  assert.deepEqual(windowsOf("2026-10-01", "2026-10-20"), [{ from: "2026-10-01", to: "2026-10-20" }]);
  const w = windowsOf("2026-08-01", "2026-11-24");
  assert.deepEqual([w[0]!.from, w.at(-1)!.to, w.length], ["2026-08-01", "2026-11-24", 2]);
  assert.equal(w[1]!.from, "2026-09-30", "no gap, no overlap");
  assert.deepEqual(reconcileInput({ apply: ["26/M00008", " 26/M00008 ", ""] }), { apply: ["26/M00008"] });
  assert.deepEqual(reconcileInput({}), { apply: [] });
});

let seq = 0;
async function plant() {
  const uid = `hn-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מספרים" }));
  return { uid, plantId: p.plantId };
}

/** תעודה שהונפקה, כמו שהיא במסד (בלי ייצור): מספיק להתאמה, שקוראת רק את התעודה והלקוח */
async function issued(plantId: string, uid: string, docNo: string, customer: string, hash: { status?: string; sent?: boolean } = {}) {
  const id = crypto.randomUUID();
  await raw(
    `insert into deliveries (id, plant_id, doc_no, customer, status, kind, created_by, created_by_name, doc_date, issued_at, hash_status, hash_sent_at, hash_sent_by)
     values ($1, $2, $3, $4, 'issued', 'note', $5, 'בדיקה', '2026-10-30', now(), $6, ${hash.sent ? "now()" : "null"}, $7)`,
    [id, plantId, docNo, customer, uid, hash.status ?? "", hash.sent ? "batch-1" : ""],
  );
  return id;
}
const card = (plantId: string, name: string, key: string) => raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, $4)`, [crypto.randomUUID(), plantId, name, key]);
const noteRow = async (id: string) =>
  (await raw(`select hash_doc_id, hash_doc_type, hash_status, hash_imported_at, hash_sent_at, hash_sent_by from deliveries where id = $1`, [id]))[0] as {
    hash_doc_id: number | null;
    hash_doc_type: number | null;
    hash_status: string;
    hash_imported_at: string | null;
    hash_sent_at: string | null;
    hash_sent_by: string;
  };

test("reconcile: the dry run reports by number + account and writes nothing; apply marks only what is found now, once, with a history line", async () => {
  const { plantId, uid } = await plant();
  await card(plantId, "לקוח 11310", "11310");
  await card(plantId, "לקוח בלי מפתח", "");
  const m8 = await issued(plantId, uid, "26/M00008", "לקוח 11310");
  const m62 = await issued(plantId, uid, "26/M00062", "לקוח 11310", { status: "failed", sent: true });
  const m258 = await issued(plantId, uid, "26/M00258", "לקוח 11310");
  const m300 = await issued(plantId, uid, "26/M00300", "לקוח בלי מפתח");
  const docs: DocLite[] = [M00008, { id: 98800, type: 10, number: 2600062, accountKey: "99999" }, { id: 98801, type: 10, number: 2600300, accountKey: "40000" }];
  const asked: { from: string; to: string }[] = [];
  const source: DocsSource = async (w) => {
    asked.push(w);
    return docs;
  };
  const dry = await reconcileByNumber(plantId, { apply: [], source, by: "בדיקה" });
  assert.equal(dry.dryRun, true);
  // the windows run from 14 days before the oldest note (30.10) up to today, without gaps: one window while that span fits, more as
  // the calendar moves on (from 15.12.2026 the span is longer than one window, and the old "exactly 1" broke with no code change).
  assert.deepEqual(asked, windowsOf(addDaysYmd("2026-10-30", -14), israelYmd()), "the windows: 14 days before the oldest note up to today");
  assert.equal(asked[0]!.from, "2026-10-16");
  assert.equal(asked.at(-1)!.to, israelYmd());
  const state = (docNo: string) => dry.rows.find((r) => r.docNo === docNo);
  assert.deepEqual([state("26/M00008")!.state, state("26/M00008")!.doc!.id, state("26/M00008")!.hashState], ["found", 98747, "waiting"]);
  assert.deepEqual([state("26/M00062")!.state, state("26/M00062")!.hashState], ["mismatch", "failed"]);
  assert.equal(state("26/M00258")!.state, "missing");
  assert.equal(state("26/M00300")!.state, "mismatch", "no account key on our side: never found by the number alone");
  assert.deepEqual([dry.checked, dry.found, dry.mismatch, dry.missing], [4, 1, 2, 1]);
  for (const id of [m8, m62, m258, m300]) assert.equal((await noteRow(id)).hash_doc_id, null, "the dry run writes nothing");

  // a "not sent to Hashavshevet" task on M00008 (plan A's hash-held:<id>): it closes with the apply
  await raw(`insert into tasks (id, plant_id, title, status, rule_id, assignee_role) values ($1, $2, 'לא נשלחה לחשבשבת: 26/M00008', 'todo', $3, 'admin')`, [crypto.randomUUID(), plantId, `hash-held:${m8}`]);
  const run = await reconcileByNumber(plantId, { apply: ["26/M00008", "26/M00062", "26/M99999"], source, by: "בדיקה" });
  assert.deepEqual(run.applied, ["26/M00008"]);
  assert.deepEqual(run.skipped.map((s) => s.docNo), ["26/M00062", "26/M99999"]);
  assert.match(run.skipped[0]!.why, /another account or type: check by hand/);
  const done = await noteRow(m8);
  assert.deepEqual([done.hash_doc_id, done.hash_doc_type, done.hash_status], [98747, 10, "imported"]);
  assert.ok(done.hash_imported_at && done.hash_sent_at, "imported now, and marked sent: it is never in the queue again");
  assert.equal(done.hash_sent_by, "בדיקה");
  const ev = (await raw(`select detail from delivery_events where delivery_id = $1 and action = 'חשבשבת'`, [m8])) as { detail: string }[];
  assert.match(ev.map((e) => e.detail).join("\n"), /נמצאה בחשבשבת לפי מספר וחשבון: מסמך 10 מספר 2600008, מזהה 98747, חשבון 11310/);
  assert.equal(((await raw(`select status from tasks where rule_id = $1`, [`hash-held:${m8}`]))[0] as { status: string }).status, "done");
  assert.equal((await noteRow(m62)).hash_doc_id, null, "a mismatch is never written");
  assert.equal((await noteRow(m62)).hash_status, "failed");
  // again: nothing changes (idempotent), M00008 is no longer a candidate
  const again = await reconcileByNumber(plantId, { apply: ["26/M00008"], source, by: "בדיקה" });
  assert.deepEqual(again.applied, []);
  assert.equal(again.rows.some((r) => r.docNo === "26/M00008"), false);
  assert.equal((await raw(`select count(*)::int as n from delivery_events where delivery_id = $1 and action = 'חשבשבת'`, [m8]))[0]!.n, 1);
});

test("reconcile: a report at the agent's cap is refused rather than read as complete; with nothing to check, Hashavshevet isn't asked", async () => {
  const { plantId, uid } = await plant();
  let calls = 0;
  const none = await reconcileByNumber(plantId, { apply: [], source: async () => (calls++, []), by: "x" });
  assert.deepEqual([none.checked, calls], [0, 0]);
  await issued(plantId, uid, "26/M00500", "מישהו");
  const full: DocLite[] = Array.from({ length: 1500 }, (_, i) => ({ id: i + 1, type: 10, number: 2700000 + i, accountKey: "1" }));
  await assert.rejects(reconcileByNumber(plantId, { apply: [], source: async () => full, by: "x" }), /יותר מ־1500 תעודות בחשבשבת/);
});

// ───────── שתעודה שהמספר שלה קיים לא נשלחת שוב, גם בלי שום טקסט שלה בחשבשבת ─────────

async function liveSync() {
  const { plantId, uid } = await plant();
  const { token } = must(await api.createHashToken());
  must(await api.setHashSyncMode({ mode: "live" }));
  const call = async (action: string, body: unknown) => {
    const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  return { plantId, uid, call };
}
async function realNote(plantId: string, customer: string, key: string) {
  const jobNo = String(670000 + Math.floor(Math.random() * 20000) + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `NC-${jobNo}`, description: "קופסה", qty: 100, dueDate: israelYmd(), spec: { unitPrice: "2.5" } } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: 100, print: false } as never));
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, $4) on conflict (plant_id, name) do update set customer_no = $4`, [crypto.randomUUID(), plantId, customer, key]);
  const id = must(await api.createDelivery({ lines: [{ orderId, qty: 100 }] } as never)).id as string;
  must(await api.issueDelivery({ id } as never));
  return { id, item: `NC-${jobNo}` };
}

test("a note whose number already exists in Hashavshevet is never sent again, even with no reference text there: held at every run; after the reconcile it isn't waiting at all", async () => {
  const { plantId, call } = await liveSync();
  const a = await realNote(plantId, "לקוח קיים", "11310");
  const docNumber = Number(((await raw(`select doc_no from deliveries where id = $1`, [a.id]))[0] as { doc_no: string }).doc_no.replace(/\D/g, ""));
  // the agent found the number (its check runs on DocNumber, not on text): the same answer twice — held twice
  for (let i = 0; i < 2; i++) {
    const files = await call("files", { ids: [a.id], items: [a.item], existing: { [a.id]: `מסמך 10, מזהה 98747` } });
    assert.equal(files.notes.length, 0, "never in the file");
    assert.match(files.guard[0].stop.join(), /כבר קיימת בחשבשבת \(מסמך 10, מזהה 98747\) — לא נשלחת שוב/);
  }
  // the reconcile finds it by number + account and marks it imported: the agent no longer sees it waiting
  const run = await reconcileByNumber(plantId, { apply: [((await raw(`select doc_no from deliveries where id = $1`, [a.id]))[0] as { doc_no: string }).doc_no], source: async () => [{ id: 98747, type: 10, number: docNumber, accountKey: "11310" }], by: "בדיקה" });
  assert.equal(run.applied.length, 1);
  const pending = (await call("pending", {})).notes as { id: string }[];
  assert.equal(pending.some((n) => n.id === a.id), false);
});

test("the agent looks for the note's number in every account, also when the note has no account key; the same account is 'exists', another is held for a check by hand", () => {
  const sync = readFileSync("public/hashavshevet/hash-sync.ps1", "utf8");
  const start = sync.indexOf("$existing = @{}");
  const block = sync.slice(start, sync.indexOf("Get-MissingAccounts", start));
  assert.ok(start > 0 && block.length > 0);
  assert.doesNotMatch(block, /-not \$key -or/, "a note with no account key is checked too (until 24.11 it was skipped)");
  assert.match(block, /where s\.DocNumber = @doc and isnull\(s\.Status, 1\) <> 0 and s\.DocumentID in \(4, 10, 119, 135\)/, "by number, issued, delivery-note types");
  assert.doesNotMatch(block, /AccountKey = @key/, "the account is compared after the lookup, not in it");
  assert.match(block, /בודקים ביד לפני שליחה/, "another account: held, with the account named");
  assert.doesNotMatch(block, /like/i, "never by text");
  assert.match(sync, /existing = \$existing/, "the answer goes to the site, which holds the note in every guard mode");
});

test("bot: POST hash/reconcile asks Hashavshevet through the report agent; a dry run by default, apply with note numbers; scope hash:write", async () => {
  const hq = await import("@/lib/mes/hash-query.server");
  hq.useHashStore("memory");
  try {
    const { plantId, uid } = await plant();
    await card(plantId, "לקוח 11310", "11310");
    const m8 = await issued(plantId, uid, "26/M00008", "לקוח 11310");
    const { token } = must(await api.createHashToken());
    const post = async (action: string, body: unknown) => (await hq.handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action)).json() as Promise<any>;
    await post("next", {});
    const asked: string[] = [];
    // the report agent: answers every "docs" request with M00008 as Hashavshevet holds it
    const whileAgent = async <T,>(work: Promise<T>): Promise<T> => {
      let done = false;
      const loop = (async () => {
        while (!done) {
          for (const r of (await post("next", {})).requests as { id: string; params: { kind: string; group?: string } }[]) {
            asked.push(`${r.params.kind}/${r.params.group}`);
            await post("answer", { id: r.id, ok: true, data: { docs: [{ id: 98747, type: 10, typeName: "ת.מ. סוכן", number: 2600008, date: "2026-10-30", accountKey: "11310", accountName: "לקוח 11310", cancelled: 0 }], lines: [] } });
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
    const { key } = must(await api.createLogisticsBotKey());
    const bot = async (body: object) => {
      const res = await handleLogisticsBot(new Request("http://x/api/bot/hash/reconcile", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) }), "hash/reconcile");
      return { status: res.status, body: (await res.json()) as any };
    };
    assert.equal((await bot({})).status, 403, "only with the owner's hash:write scope");
    must(await api.setLogisticsBotHashScope({ on: true } as never));
    const dry = await whileAgent(bot({}));
    assert.equal(dry.status, 200);
    assert.equal(dry.body.dryRun, true);
    assert.deepEqual(dry.body.rows.map((r: { docNo: string; state: string }) => [r.docNo, r.state]), [["26/M00008", "found"]]);
    // one "docs/notes" request per window (30.10 minus 14 days up to today; more than one window as the calendar moves on)
    assert.deepEqual(asked, windowsOf(addDaysYmd("2026-10-30", -14), israelYmd()).map(() => "docs/notes"));
    assert.equal((await noteRow(m8)).hash_doc_id, null);
    const applied = await whileAgent(bot({ apply: ["26/M00008"] }));
    assert.deepEqual(applied.body.applied, ["26/M00008"]);
    assert.deepEqual([(await noteRow(m8)).hash_doc_id, (await noteRow(m8)).hash_status], [98747, "imported"]);
  } finally {
    hq.useHashStore(null);
  }
});
