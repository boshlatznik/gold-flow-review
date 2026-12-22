// הפרדה מוחלטת בין מפעלים במסד (הבעלים 9.12.2026: "תיהיה הפרדה מוחלטת במסד הנתונים"; מיגרציה 0360, src/lib/db-scope.ts).
// נכשל בלי השינוי: אין תפקיד gold_app ואין RLS, ושאילתה שלא סיננה לפי מפעל מחזירה שורות של מפעל אחר.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import "@/lib/db-scope.server";
import { forgetRlsReady, newScope, runScoped } from "@/lib/db-scope";
import * as api from "@/lib/mes/api";
import * as quotes from "@/lib/mes/quote-api";
import { listPallets } from "@/lib/mes/pallet-api";
import { emptyQuote } from "@/lib/mes/quote";
import { useBlobStore, saveBytes } from "@/lib/mes/files/blob.server";
import { serveFile } from "@/lib/mes/files/serve.server";
import { aiFetch } from "@/lib/mes/ai/client";
import { flushUsage } from "@/lib/metering.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const id8 = () => crypto.randomUUID().slice(0, 8);

/** בבקשה של המשתמש, כמו באתר: היקף חדש (ה־middleware ב־src/start.ts), RLS דולק או כבוי */
async function asRequest<T>(userId: string, rls: boolean, fn: () => Promise<T>): Promise<T> {
  const before = process.env.DB_RLS;
  if (rls) process.env.DB_RLS = "on";
  else delete process.env.DB_RLS;
  forgetRlsReady();
  asUser(userId);
  try {
    return await runScoped(fn, newScope());
  } finally {
    if (before === undefined) delete process.env.DB_RLS;
    else process.env.DB_RLS = before;
  }
}

async function newOwner(name: string): Promise<{ userId: string; plantId: string }> {
  const userId = `u-${id8()}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [userId, name, `${userId}@plant.test`]);
  asUser(userId);
  const p = must(await api.bootstrap({ plantName: name }));
  return { userId, plantId: p.plantId };
}

const SECRET = { customer: "לקוח סודי של מפעל א", taxId: "519000228", po: "A-PO-31337", item: "A-SECRET-ITEM", description: "תיאור סודי של א", quote: "מארז סודי של א", note: "A-NOTE-7", wa: "הודעת וואטסאפ סודית", mail: "a-secret-mail.pdf" };
const SECRETS = Object.values(SECRET);

async function noLeak(what: string, call: () => Promise<unknown>): Promise<void> {
  let out: unknown;
  try {
    out = await call();
  } catch {
    return;
  }
  const text = JSON.stringify(out) ?? "";
  for (const s of SECRETS) assert.ok(!text.includes(s), `${what}: leaked "${s}"`);
}

test("schema: every table with a plant_id column has RLS on, a gold_app policy keyed by app.plant_id, and a pass-through policy for every other role (a new plant table without gf_protect_plant_tables() fails here)", async () => {
  const missing = (await raw(`
    select c.table_name from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
    join pg_class k on k.relname = c.table_name and k.relnamespace = 'public'::regnamespace
    where c.table_schema = 'public' and c.column_name = 'plant_id' and t.table_type = 'BASE TABLE'
      and (not k.relrowsecurity
           or not exists (select 1 from pg_policies p where p.tablename = c.table_name and p.policyname = 'gf_plant_app')
           or not exists (select 1 from pg_policies p where p.tablename = c.table_name and p.policyname = 'gf_other_roles'))
  `)) as { table_name: string }[];
  assert.deepEqual(missing.map((m) => m.table_name), []);
  const n = Number(((await raw(`select count(*)::int n from pg_policies where policyname = 'gf_plant_app'`))[0] as { n: number }).n);
  assert.ok(n > 200, `every plant table is covered (${n})`);
  assert.deepEqual(await raw(`select rolname from pg_roles where rolname = 'gold_app'`), [{ rolname: "gold_app" }]);
});

test("plant B can never read or write plant A's rows: in the database itself (every plant table, even a query that forgot the plant condition), and through a sample of every server function family, files, mail and WhatsApp queues, AI calls and exports; A keeps working; the reference plant is unchanged", async () => {
  const blobs = new Map<string, { bytes: Buffer; contentType: string }>();
  useBlobStore({
    put: async (pathname, bytes, contentType) => {
      blobs.set(pathname, { bytes, contentType });
      return pathname;
    },
    get: async (pathname) => blobs.get(pathname) ?? null,
    del: async () => undefined,
  } as never);
  const savedBlobEnv = process.env.BLOB_READ_WRITE_TOKEN;
  process.env.BLOB_READ_WRITE_TOKEN = "test-blob";
  try {
    // מפעל הבית נפתח ראשון (אות הזהב): לא כפוף ל־RLS
    const home = await newOwner("מפעל הבית");
    const a = await newOwner("מפעל א");
    const b = await newOwner("מפעל ב");

    // ── מפעל א, בבקשה עם RLS: הנתונים שלו נשמרים ונקראים כרגיל ──
    const made = await asRequest(a.userId, true, async () => {
      const customer = must(await api.saveCustomer({ customer: SECRET.customer, taxId: SECRET.taxId, contact: "איש קשר", phone: "050-1", email: "a@a.test", address: "רחוב 1", city: "עיר" }));
      const order = must(await api.createPurchaseOrder({ customer: SECRET.customer, taxId: SECRET.taxId, orderNo: SECRET.po, dueDate: "2026-12-30", lines: [{ itemCode: SECRET.item, description: SECRET.description, qty: 1000 }], spec: {} }));
      const quote = must(await quotes.saveQuote({ input: { ...emptyQuote(), customer: SECRET.customer, description: SECRET.quote, itemCode: SECRET.item }, id: "" }));
      const file = await saveBytes(a.plantId, "orders", Buffer.from("%PDF secret of A"), "application/pdf");
      // A רואה את שלו תחת RLS
      assert.ok(must(await api.listCustomers()).some((c) => c.name === SECRET.customer), "plant A still reads its own customers under RLS");
      assert.equal(must(await quotes.getQuote(quote.id)).quote.description, SECRET.quote);
      return { customer, order, quote, file: file!.replace(/^blob:/, "") };
    });
    const wo = (await raw(`select id from work_orders where plant_id = $1 order by wo_no limit 1`, [a.plantId]))[0] as { id: string };
    const noteId = `d-${id8()}`;
    await raw(`insert into deliveries (id, plant_id, doc_no, customer, status) values ($1, $2, $3, $4, 'issued')`, [noteId, a.plantId, SECRET.note, SECRET.customer]);
    const box = `box-${id8()}`;
    const msg = `msg-${id8()}`;
    const mailFileId = `mf-${id8()}`;
    await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source) values ($1, $2, $3, 'office@a.test', 'connected', 'gmail')`, [box, a.plantId, a.userId]);
    await raw(`insert into mail_messages (id, plant_id, mailbox_id, graph_id, subject) values ($1, $2, $3, $4, 'הזמנה')`, [msg, a.plantId, box, msg]);
    await raw(`insert into mail_files (id, plant_id, message_id, name, mime, data) values ($1, $2, $3, $4, 'application/pdf', 'JVBERg==')`, [mailFileId, a.plantId, msg, SECRET.mail]);
    await raw(`insert into meal_wa_jobs (id, plant_id, kind, chat, body, idem) values ($1, $2, 'send_text', 'chat-a', $3, $4)`, [crypto.randomUUID(), a.plantId, SECRET.wa, `t-${id8()}`]);

    // ── מפעל ב, בבקשה עם RLS ──
    await asRequest(b.userId, true, async () => {
      // requireMember קובע את המפעל של הבקשה (כמו בכל פעולה)
      must(await api.listCustomers());
      const sql = await getSql();
      // 1) המסד עצמו: שאילתה ש"שכחה" את תנאי המפעל — בכל טבלה עם plant_id, אף שורה של א
      const tables = (await raw(`
        select c.table_name from information_schema.columns c
        join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
        where c.table_schema = 'public' and c.column_name = 'plant_id' and t.table_type = 'BASE TABLE' order by 1
      `)) as { table_name: string }[];
      let seenA = 0;
      for (const { table_name } of tables) {
        const rows = await sql.query<{ n: number }>(`select count(*)::int as n from public.${table_name} where plant_id::text = $1`, [a.plantId]);
        if (Number(rows[0]?.n)) seenA += 1;
        assert.equal(Number(rows[0]?.n), 0, `${table_name}: plant B reads plant A's rows`);
      }
      assert.equal(seenA, 0);
      assert.deepEqual(await sql`select name from customers where name = ${SECRET.customer}`, [], "a query without the plant condition returns nothing of A");
      // 2) כתיבה: עדכון ומחיקה של שורה של א — 0 שורות; הכנסה עם plant_id של א — נדחית
      assert.deepEqual(await sql`update customers set city = 'נפרץ' where name = ${SECRET.customer} returning id`, []);
      assert.deepEqual(await sql`delete from quotes where id = ${made.quote.id} returning id`, []);
      await assert.rejects(() => sql`insert into customers (id, plant_id, name) values (${crypto.randomUUID()}, ${a.plantId}, ${"נשתל"})`, /row-level security/);
      // שורה של ב עצמו: מותר לכתוב, אבל לא להעביר אותה למפעל א
      must(await api.saveCustomer({ customer: `לקוח של ב ${id8()}`, taxId: "", contact: "", phone: "", email: "", address: "", city: "" }));
      await assert.rejects(() => sql`update customers set plant_id = ${a.plantId} where plant_id = ${b.plantId}`, /row-level security/);

      // 3) דגימה מכל משפחת פעולות שרת: פקע, רצפה, הזמנות, הצעות, לקוחות, תעודות, קבצים, מייל, ייצוא
      const reads: [string, () => Promise<unknown>][] = [
        ["job card", () => api.getJobCard(wo.id)],
        ["work order", () => api.getWo(wo.id)],
        ["inquiry", () => api.getInquiry(wo.id)],
        ["job search", () => api.searchJobs({ q: SECRET.po })],
        ["orders list", () => api.listOrders({})],
        ["open orders", () => api.listOpenOrders()],
        ["opened order", () => api.getOpenedOrder(made.order.orderCode)],
        ["station", () => api.getStation(wo.id)],
        ["pallets", () => listPallets(wo.id)],
        ["queue", () => api.listQueue("print")],
        ["quote", () => quotes.getQuote(made.quote.id)],
        ["quote list", () => quotes.listQuotes()],
        ["customers", () => api.listCustomers()],
        ["items", () => api.listItemsPage({})],
        ["delivery", () => api.getDelivery(noteId)],
        ["deliveries", () => api.searchDeliveries({})],
        ["deliveries export", () => api.exportDeliveries({})],
        ["mail file", () => api.mailFile(mailFileId)],
        ["mail queue", () => api.listProposals({})],
      ];
      for (const [what, call] of reads) await noLeak(`plant B · ${what}`, call as () => Promise<unknown>);
      assert.equal((await api.getJobCard(wo.id)).ok, false);
      assert.equal((await quotes.getQuote(made.quote.id)).ok, false);
      assert.equal((await api.mailFile(mailFileId)).ok, false);
      // קובץ ב־Blob של א
      assert.equal((await serveFile(made.file, { userId: async () => b.userId })).status, 404);
      // תור הוואטסאפ של א
      assert.deepEqual(await sql`select id from meal_wa_jobs where plant_id = ${a.plantId}`, []);
      // קריאת AI בבקשה של ב — נמדדת על ב, לא על א
      const savedKey = process.env.XAI_API_KEY;
      process.env.XAI_API_KEY = "test-key";
      try {
        const res = await aiFetch({ model: "grok-4.5", messages: [] }, { fetcher: async () => new Response(JSON.stringify({ usage: { prompt_tokens: 120, completion_tokens: 30 } }), { status: 200 }), direct: true });
        await res.json();
      } finally {
        if (savedKey === undefined) delete process.env.XAI_API_KEY;
        else process.env.XAI_API_KEY = savedKey;
      }
    }).catch((e) => {
      throw e;
    });
    await new Promise((r) => setTimeout(r, 20));
    await flushUsage();
    const ai = (await raw(`select plant_id, metric, qty::int as qty from plant_usage_daily where metric in ('ai_calls', 'ai_in_tokens', 'ai_out_tokens') and plant_id in ($1, $2) order by metric`, [a.plantId, b.plantId])) as { plant_id: string; metric: string; qty: number }[];
    assert.ok(ai.every((r) => r.plant_id === b.plantId), "AI usage is metered on plant B only");
    assert.deepEqual(ai.filter((r) => r.metric !== "ai_calls").map((r) => [r.metric, r.qty]), [["ai_in_tokens", 120], ["ai_out_tokens", 30]]);

    // ── א שלם אחרי הניסיון של ב ──
    assert.deepEqual(await raw(`select city from customers where plant_id = $1 and name = $2`, [a.plantId, SECRET.customer]), [{ city: "עיר" }]);
    assert.equal(Number(((await raw(`select count(*)::int n from quotes where id = $1`, [made.quote.id]))[0] as { n: number }).n), 1);
    assert.equal(Number(((await raw(`select count(*)::int n from customers where plant_id = $1 and name = 'נשתל'`, [a.plantId]))[0] as { n: number }).n), 0);

    // ── מפעל הבית: בלי RLS גם כשהמתג דולק — רואה כמו היום (מסכי הפלטפורמה קוראים בין מפעלים) ──
    await asRequest(home.userId, true, async () => {
      must(await api.listCustomers());
      const sql = await getSql();
      const all = await sql<{ n: number }>`select count(distinct plant_id)::int as n from customers where plant_id in (${a.plantId}, ${b.plantId}, ${home.plantId})`;
      assert.ok(Number(all[0]?.n) >= 1);
      assert.equal((await sql`select id from customers where name = ${SECRET.customer}`).length, 1, "the reference plant's connection is not filtered");
    });

    // ── המתג כבוי (ברירת המחדל): הכל כמו היום, וב' מוגן רק בבדיקת המפעל שבקוד ──
    await asRequest(b.userId, false, async () => {
      for (const [what, call] of [["job card", () => api.getJobCard(wo.id)], ["quote", () => quotes.getQuote(made.quote.id)]] as [string, () => Promise<unknown>][]) await noLeak(`plant B, RLS off · ${what}`, call);
    });
  } finally {
    useBlobStore(null);
    if (savedBlobEnv === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = savedBlobEnv;
    asUser("");
  }
});

test("switch off: requireMember looks up no home plant (no extra query on a cold instance) (release-1210)", async () => {
  const a = await newOwner(`מפעל כבוי ${id8()}`);
  const g = globalThis as typeof globalThis & { __gfHomePlant__?: string };
  const cached = g.__gfHomePlant__;
  delete g.__gfHomePlant__;
  try {
    const store = newScope();
    const before = process.env.DB_RLS;
    delete process.env.DB_RLS;
    asUser(a.userId);
    try {
      await runScoped(() => api.listOrders(), store);
    } finally {
      if (before !== undefined) process.env.DB_RLS = before;
    }
    assert.equal(g.__gfHomePlant__, undefined, "the home plant was not looked up");
    assert.equal(store.plantId, a.plantId, "the plant is still known (cost per plant)");
    assert.equal(store.home, false);
  } finally {
    if (cached) g.__gfHomePlant__ = cached;
  }
});

test("0360's function runs again without re-enabling RLS, and a table a later migration adds is usable by gold_app (release-1210)", async () => {
  const n = ((await raw(`select gf_protect_plant_tables() as n`)) as { n: number }[])[0]!.n;
  assert.ok(Number(n) > 0);
  await raw(`create table if not exists rls_later_child (id text primary key, note text)`);
  const ok = ((await raw(`select has_table_privilege('gold_app', 'rls_later_child', 'select, insert, update, delete') as ok`)) as { ok: boolean }[])[0]!.ok;
  assert.equal(ok, true, "default privileges cover a new table without plant_id");
  await raw(`drop table rls_later_child`);
});
