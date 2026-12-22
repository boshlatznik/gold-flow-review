// ייצוא "51 הדחיות" למדידת הקליטה (scripts/export-eval-rejections.mjs, 22.11.2026): קריאה בלבד מהיומן, אל תיקייה פרטית.
// כאן על נתונים בדויים (כל הקטגוריות, כפילות שחייבת להישאר בחוץ, דחייה של המערכת, "זו הזמנה" של מנהל): הקבצים, ההדרה,
// שהסשן באמת לקריאה בלבד, ושום חיבור או סיסמה לא יוצאים בפלט. הסקריפט הוא mjs טהור: נטען בנתיב משתנה כדי ש־tsc לא יצפה לטיפוסים.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";

type Row = Record<string, unknown>;
type Mod = {
  exportRejections: (q: (t: string, p: unknown[]) => Promise<Row[]>, o?: { since?: string; limit?: number; plant?: string }) => Promise<{
    rejections: { id: string; subject: string; from: string; files: string[]; reason: string; category: string }[];
    manifest: { version: number; cases: { id: string; fixture: string; expected: { class: string } }[] };
    summary: { manualRejections: number; duplicates: number; markedOrders: number; otherKinds: number; notOrders: number; byCategory: Record<string, number>; byReason: Record<string, number> };
  }>;
  writeExport: (dir: string, r: unknown) => void;
  renderSummary: (s: unknown, dir?: string) => string;
  readOnlySession: <T>(q: (t: string, p: unknown[]) => Promise<Row[]>, fn: (s: (t: string, p?: unknown[]) => Promise<Row[]>) => Promise<T>) => Promise<T>;
  assertSelect: (t: string) => string;
  assertPrivateDir: (dir: string, root: string) => void;
  categoryOf: (m: { reason?: string; subject?: string; files?: string[]; from?: string; catalog?: string }) => string;
  scrub: (t: string, url?: string) => string;
};
const SCRIPT = "../../scripts/export-eval-rejections.mjs";
const load = async () => (await import(SCRIPT)) as Mod;
const query = async (text: string, params: unknown[]) => (await raw(text, params)) as Row[];

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const STAFF = "user16@example.com";
/** [תיאור, נושא, שולח, קבצים, סיבה, מי החליט, סוג, סטטוס, קטגוריית קטלוג, payload] */
const SEED: { why: string; subject: string; from: string; files?: string[]; reason: string; by?: string; kind?: string; status?: string; catalog?: string; payload?: string }[] = [
  { why: "graphics", subject: "FW: FIWA", from: "user35@example.com", files: ["03_FIWA_prepress.pdf"], reason: "לא הזמנה – אישור גרפיקה להדפסה", catalog: "graphics" },
  { why: "our PO", subject: "PO", from: "user36@example.com", files: ["HashDoc_5_9001.pdf"], reason: "לא הזמנה – הזמנת רכש שלנו לספק", catalog: "supplier_po" },
  { why: "supplier doc", subject: "אישור הזמנה 4411", from: "user37@example.com", reason: "לא הזמנה – אישור הזמנה של ספק" },
  { why: "delivery note / invoice", subject: "משלוח", from: "user38@example.com", files: ["PKL_55321.pdf"], reason: "לא הזמנה – תעודת משלוח", catalog: "delivery_note" },
  { why: "report / status", subject: "דוח הזמנות פתוחות", from: "user39@example.com", reason: "לא הזמנה – דוח", catalog: "open_orders_report" },
  { why: "quote", subject: "הצעת מחיר 4411", from: "user37@example.com", reason: "לא הזמנה – הצעת מחיר שטרם אושרה", catalog: "customer_quote" },
  { why: "internal", subject: "שאלה לגבי המשלוח", from: STAFF, reason: "לא הזמנה – מייל פנימי" },
  { why: "cancelled", subject: "FW: PO262710", from: "user40@example.com", reason: "לא רלוונטי – ההזמנה בוטלה" },
  { why: "other", subject: "שלום", from: "someone@example.org", reason: "לא הזמנה" },
  // חייבים להישאר בחוץ
  { why: "duplicate", subject: "הזמנת טובין:5383", from: "user41@example.com", reason: "כפילות – נפתח כ-26/00094" },
  { why: "already_open kind", subject: "הזמנה 7051340", from: "user42@example.com", reason: "נדחה", kind: "already_open" },
  { why: "decided by the system", subject: "RE: PO262710", from: "user40@example.com", reason: "לא רלוונטי – בוטלה (Inbal)", by: "מערכת" },
  { why: "manager marked 'this is an order'", subject: "זו הזמנה", from: "user43@example.com", reason: "לא הזמנה", payload: JSON.stringify({ gate: { reason: 'המנהל סימן "זו הזמנה" (גיל)' } }) },
  { why: "pending, not rejected", subject: "ממתין", from: "user43@example.com", reason: "", status: "pending" },
  { why: "other proposal kind", subject: "סטטוס פקע 241101", from: "user43@example.com", reason: "נדחה", kind: "status" },
];

async function seed(): Promise<{ plantId: string }> {
  const uid = `er-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל ייצוא דחיות" })) as { plantId: string };
  const boxId = `box-${plantId}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, source) values ($1, $2, 'gmail', 'orders@gmail.test', 'gmail')`, [boxId, plantId]);
  let n = 0;
  for (const s of SEED) {
    n += 1;
    const mid = crypto.randomUUID();
    const key = `<seed-${n}@example>`;
    await raw(
      `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, attachments, state, received_at)
       values ($1, $2, $3, $4, $5, $6, $7, 'BODY-MUST-NOT-LEAK', $8, 'processed', now())`,
      [mid, plantId, boxId, `g-${mid}`, key, s.from, s.subject, JSON.stringify((s.files ?? []).map((name) => ({ name, contentType: "application/pdf", size: 1234 })))],
    );
    await raw(
      `insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status, decided_by_name, decided_at, reason)
       values ($1, $2, $3, $4, $5, $6, $7, $8, case when $7 = 'pending' then null else now() end, $9)`,
      [crypto.randomUUID(), plantId, mid, s.kind ?? "new_order", s.why, s.payload ?? "{}", s.status ?? "rejected", s.status === "pending" ? "" : (s.by ?? "עובד ד"), s.reason],
    );
    if (s.catalog) await raw(`insert into mail_catalog (id, plant_id, message_key, from_address, subject, category) values ($1, $2, $3, $4, $5, $6)`, [crypto.randomUUID(), plantId, key, s.from, s.subject, s.catalog]);
  }
  return { plantId };
}

test("the export: the nine not-order rejections come out with their categories; duplicates, the system's own closings, a manager's 'this is an order', pending items and other proposal kinds stay out; nothing but subject, sender and file names leaves the database", async () => {
  const m = await load();
  const { plantId } = await seed();
  const before = ((await raw(`select count(*)::int as n from mail_proposals where plant_id = $1`, [plantId])) as { n: number }[])[0]!.n;
  const out = await m.exportRejections(query, { plant: plantId });
  const byWhy = new Map(out.rejections.map((r) => [r.subject, r]));
  assert.equal(out.rejections.length, 9);
  assert.deepEqual(
    out.rejections.map((r) => r.category).sort(),
    ["cancelled", "delivery_invoice", "graphics_prepress", "internal", "other", "our_purchase_order", "quote", "report_status", "supplier_document"],
  );
  assert.equal(byWhy.get("FW: FIWA")!.category, "graphics_prepress");
  assert.deepEqual(byWhy.get("FW: FIWA")!.files, ["03_FIWA_prepress.pdf"]);
  assert.equal(byWhy.get("שאלה לגבי המשלוח")!.category, "internal");
  assert.equal(byWhy.get("FW: PO262710")!.category, "cancelled");
  for (const gone of ["הזמנת טובין:5383", "הזמנה 7051340", "RE: PO262710", "זו הזמנה", "ממתין", "סטטוס פקע 241101"]) assert.equal(byWhy.has(gone), false, `must be excluded: ${gone}`);
  assert.deepEqual(
    [out.summary.manualRejections, out.summary.duplicates, out.summary.markedOrders, out.summary.otherKinds, out.summary.notOrders],
    [13, 2, 1, 1, 9],
    "13 manual rejections: 9 not-orders, 2 duplicates, 1 manager-marked order, 1 other kind (the system's closing and the pending item are not manual rejections)",
  );
  assert.equal(out.summary.byCategory.graphics_prepress, 1);
  assert.equal(out.summary.byReason["לא הזמנה"], 8, "the reason prefix before the dash, for the table");

  // המנפיסט: מקרה לכל דחייה, הסוג הצפוי, ו־subject-only
  assert.equal(out.manifest.version, 1);
  assert.equal(out.manifest.cases.length, 9);
  assert.ok(out.manifest.cases.every((c) => c.fixture === "subject-only"));
  const klass = (subject: string) => out.manifest.cases.find((c) => c.id === byWhy.get(subject)!.id)!.expected.class;
  assert.deepEqual([klass("FW: FIWA"), klass("PO"), klass("אישור הזמנה 4411"), klass("משלוח"), klass("דוח הזמנות פתוחות"), klass("הצעת מחיר 4411"), klass("שלום")], ["graphics", "supplier_po", "supplier_confirmation", "delivery_note", "open_orders_report", "quote", "other"]);

  // לא נכתב דבר למסד
  assert.equal(((await raw(`select count(*)::int as n from mail_proposals where plant_id = $1`, [plantId])) as { n: number }[])[0]!.n, before);

  // הקבצים בתיקייה פרטית מחוץ למאגר; בלי גוף המייל, בלי תוכן קבצים
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eval-export-"));
  try {
    m.assertPrivateDir(dir, process.cwd());
    m.writeExport(dir, out);
    const rejections = JSON.parse(fs.readFileSync(path.join(dir, "rejections.json"), "utf8")) as Row[];
    assert.equal(rejections.length, 9);
    assert.deepEqual(Object.keys(rejections[0]!).sort(), ["category", "files", "from", "id", "reason", "receivedAt", "subject"], "no body, no attachment content");
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.rejections.json"), "utf8")) as { cases: unknown[] };
    assert.equal(manifest.cases.length, 9);
    const fiwa = byWhy.get("FW: FIWA")!;
    const mail = JSON.parse(fs.readFileSync(path.join(dir, fiwa.id, "mail.json"), "utf8")) as Row;
    assert.deepEqual([mail.subject, mail.from, mail.body], ["FW: FIWA", "user35@example.com", ""]);
    assert.equal(fs.statSync(path.join(dir, fiwa.id, "03_FIWA_prepress.pdf")).size, 0, "a placeholder with the real name, no content");
    const everything = (fs.readdirSync(dir, { recursive: true }) as string[])
      .map((f) => path.join(dir, String(f)))
      .filter((f) => fs.statSync(f).isFile())
      .map((f) => fs.readFileSync(f, "utf8"))
      .join("\n");
    assert.doesNotMatch(everything, /BODY-MUST-NOT-LEAK/);
    // המסך: מספרים, בלי נושאים של כפילויות
    const text = m.renderSummary(out.summary, dir);
    assert.match(text, /Manual rejections read: 13/);
    assert.match(text, /duplicates .*: 2 {2}\(numbers only, nothing exported\)/);
    assert.doesNotMatch(text, /הזמנת טובין:5383|7051340/);
    // --limit ו־--since
    assert.equal((await m.exportRejections(query, { plant: plantId, limit: 3 })).rejections.length, 3);
    assert.equal((await m.exportRejections(query, { plant: plantId, since: "2999-01-01" })).rejections.length, 0);
    await assert.rejects(m.exportRejections(query, { since: "not-a-date" }), /bad --since/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("read-only: only a single select is ever sent; the session is BEGIN READ ONLY, so a write inside it fails in the database itself and nothing changes; the transaction always ends", async () => {
  const m = await load();
  const { plantId } = await seed();
  assert.throws(() => m.assertSelect("update mail_proposals set status = 'pending'"), /only a single select/);
  assert.throws(() => m.assertSelect("select 1; delete from mail_proposals"), /only a single select/);
  assert.throws(() => m.assertSelect("insert into mail_ignore (id) values ('x')"), /only a single select/);
  assert.equal(m.assertSelect("  select 1;  "), "select 1");

  const before = ((await raw(`select count(*)::int as n from mail_ignore where plant_id = $1`, [plantId])) as { n: number }[])[0]!.n;
  // הקוד של הייצוא לא שולח כתיבה; כאן בודקים שהסשן עצמו חוסם אותה: כתיבה ישירה דרך אותה פונקציית שאילתה, בתוך הסשן
  await assert.rejects(
    m.readOnlySession(query, async () => {
      await query(`insert into mail_ignore (id, plant_id, kind, value, created_by_name) values ('x1', $1, 'sender', 'a@b.c', 'test')`, [plantId]);
    }),
    /read-only transaction/i,
  );
  assert.equal(((await raw(`select count(*)::int as n from mail_ignore where plant_id = $1`, [plantId])) as { n: number }[])[0]!.n, before, "nothing was written");
  // והסשן נסגר: אחרי הכישלון אפשר לכתוב כרגיל (אין טרנזקציה פתוחה)
  await raw(`insert into mail_ignore (id, plant_id, kind, value, created_by_name) values ('x2', $1, 'sender', 'a@b.c', 'test')`, [plantId]);
  assert.equal(((await raw(`select count(*)::int as n from mail_ignore where plant_id = $1`, [plantId])) as { n: number }[])[0]!.n, before + 1);
  // select דרך הסשן עובד
  assert.deepEqual(await m.readOnlySession(query, (s) => s("select 1 as one", [])), [{ one: 1 }]);
});

test("the private directory and the secrets: no INTAKE_EVAL_DIR, or a directory inside the repository that git does not ignore, stops the run; a connection string and its password never reach the output, not even in an error", async () => {
  const m = await load();
  const repo = process.cwd();
  assert.throws(() => m.assertPrivateDir(path.join(repo, "_test", "eval", "zz-not-ignored"), repo), /inside the repository and not ignored/);
  m.assertPrivateDir(path.join(os.tmpdir(), "anything-outside"), repo);

  assert.equal(m.scrub("connect ECONNREFUSED postgres://user:pw-secret-123@127.0.0.1:1/db", "postgres://user:pw-secret-123@127.0.0.1:1/db").includes("pw-secret-123"), false);
  assert.equal(m.scrub("password authentication failed for user pw-secret-123", "postgres://user:pw-secret-123@host/db").includes("pw-secret-123"), false);
  assert.doesNotMatch(m.scrub("see postgresql://a:b@h/d for details"), /postgresql:\/\//);

  const script = path.join(repo, "scripts", "export-eval-rejections.mjs");
  const run = (env: Record<string, string>) => spawnSync(process.execPath, [script], { env: { PATH: process.env.PATH ?? "", ...env }, encoding: "utf8", timeout: 30_000 });
  const noDir = run({ DATABASE_URL: "postgres://user:pw-secret-123@127.0.0.1:1/db" });
  assert.equal(noDir.status, 2);
  assert.match(noDir.stderr, /INTAKE_EVAL_DIR is not set/);
  const inRepo = run({ INTAKE_EVAL_DIR: path.join(repo, "_test", "eval", "zz-not-ignored"), DATABASE_URL: "postgres://user:pw-secret-123@127.0.0.1:1/db" });
  assert.equal(inRepo.status, 2);
  assert.match(inRepo.stderr, /not ignored by git/);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "eval-export-cli-"));
  try {
    const noUrl = run({ INTAKE_EVAL_DIR: outside });
    assert.equal(noUrl.status, 2);
    assert.match(noUrl.stderr, /DATABASE_URL is not set/);
    // חיבור שנכשל (פורט סגור): הפלט לא כולל את הכתובת ולא את הסיסמה
    const refused = run({ INTAKE_EVAL_DIR: outside, DATABASE_URL: "postgres://user:pw-secret-123@127.0.0.1:1/db" });
    assert.equal(refused.status, 2);
    const all = `${refused.stdout}${refused.stderr}`;
    assert.doesNotMatch(all, /pw-secret-123/);
    assert.doesNotMatch(all, /postgres(?:ql)?:\/\//);
    assert.deepEqual(fs.readdirSync(outside), [], "nothing is written when the connection fails");
    const badFlag = spawnSync(process.execPath, [script, "--since", "yesterday"], { env: { PATH: process.env.PATH ?? "", INTAKE_EVAL_DIR: outside, DATABASE_URL: "postgres://u:p@127.0.0.1:1/d" }, encoding: "utf8" });
    assert.equal(badFlag.status, 2);
    assert.match(badFlag.stderr, /--since must be YYYY-MM-DD/);
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("the categories: the person's words in the reason decide first, then the catalog, then the subject and file names", async () => {
  const m = await load();
  assert.equal(m.categoryOf({ reason: "לא רלוונטי – בוטלה", subject: "FIWA" }), "cancelled");
  assert.equal(m.categoryOf({ reason: "לא הזמנה", subject: "x", catalog: "invoice" }), "delivery_invoice");
  assert.equal(m.categoryOf({ reason: "לא הזמנה", subject: "סקיצה למארז" }), "graphics_prepress");
  assert.equal(m.categoryOf({ reason: "לא הזמנה", subject: "משלוח", files: ["PKL_1.pdf"] }), "delivery_invoice");
  assert.equal(m.categoryOf({ reason: "לא הזמנה", subject: "x", from: STAFF }), "internal");
  assert.equal(m.categoryOf({ reason: "לא הזמנה", subject: "x", from: STAFF, files: ["a.xlsx"] }), "internal", "a staff mail with an unknown file is still internal when nothing else matches");
  assert.equal(m.categoryOf({ reason: "", subject: "hello", from: "a@b.c" }), "other");
});
