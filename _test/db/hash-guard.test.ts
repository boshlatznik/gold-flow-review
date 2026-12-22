// בקרה סביב הקליטה לחשבשבת (בעלים 2.11.2026: "מערכת שתמנע שגיאות", "כן"): בדיקה לפני שליחה, בדיקה אחרי קליטה וגיבוי אוטומטי של
// חברת החשבשבת. הבדיקה לפני שליחה מתריעה בלבד עד שהבעלים מעביר אותה לעצירה ("בהתחלה רק תתריע ולא תעצור").
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { guardNote, compareImported, hashBackupWarnings, type HashImportedDoc } from "@/lib/mes/rules/hash-guard";
import type { HashLine } from "@/lib/mes/hashavshevet";
import { splitGuardText, ZERO_PRICE } from "@/lib/mes/rules/hash-zero-price";
// הכתיבה היחידה של הסוכן (כרטיסי פריט ב־dbo.Items, the owner 25.11) מסומנת בקובץ; הבדיקות כאן על כל השאר
import { withoutItemCards } from "./hash-agent-script.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const line = (over: Partial<HashLine> = {}): HashLine => ({
  customerKey: "10434",
  customerName: "לקוח",
  address: "",
  city: "",
  phone: "",
  email: "",
  contact: "",
  docNo: 2600012,
  orderRef: 0,
  customerOrder: "PO-1",
  date: "2026-11-02",
  details: "",
  itemCode: "A100",
  altKey: "",
  itemName: "פריט",
  qty: 100,
  price: 2.5,
  jobNo: "245000",
  lineNo: 1,
  ...over,
});
const stops = (lines: HashLine[], exists = "") => guardNote(lines, { exists }).stop.join(" | ");
const soft = (lines: HashLine[]) => guardNote(lines, {}).warn.join(" | ");

test("before sending: a clean note has no findings; the file's silent cuts are caught, because the import would never complain about them", () => {
  assert.deepEqual(guardNote([line()], {}), { stop: [], warn: [], hard: [] });
  // הקובץ חותך בלי שגיאה: 1,234,567 היה נכנס כ־123,456
  assert.match(stops([line({ qty: 1_234_567 })]), /כמות/);
  assert.match(stops([line({ price: 1_000_000 })]), /מחיר/);
  // מק״ט ארוך היה נחתך ופותח פריט אחר בחשבשבת
  assert.match(stops([line({ itemCode: "A".repeat(21) })]), /מק״ט/);
  assert.match(stops([line({ customerKey: "1".repeat(16) })]), /מס׳ לקוח/);
  // כמות שלילית הייתה הופכת לחיובית בקובץ
  assert.match(stops([line({ qty: -5 })]), /כמות/);
  // מק״ט בתווים שלא קיימים בקידוד הקובץ היה משתנה
  assert.match(stops([line({ itemCode: "A中1" })]), /מק״ט/);
  // מספר תעודה: 9 ספרות בקובץ
  assert.match(stops([line({ docNo: 1_234_567_890 })]), /מספר תעודה/);
  assert.match(stops([line({ docNo: 0 })]), /מספר תעודה/);
});

test("before sending: the checks of Hashavshevet's own import stop here first (Stock.011, 013, 014, 024, 025, 063, 021, 023, read from the server 2.11)", () => {
  assert.match(stops([line({ qty: 0 })]), /כמות/);
  assert.match(stops([line({ itemCode: "  " })]), /מק״ט/);
  assert.match(stops([line({ itemCode: "000" })]), /מק״ט/);
  assert.match(stops([line({ customerKey: "" })]), /מס׳ לקוח/);
  assert.match(stops([line({ customerKey: "000" })]), /מס׳ לקוח/);
  assert.match(stops([line()], "ת.מ. סוכן, מזהה 98784"), /כבר קיימת בחשבשבת.*98784/);
  // תעודת חו״ל בדולרים: השער של ההזמנה עדיין נבדק (שער חסר / גדול מהשדה)
  assert.match(stops([line({ foreign: true, currency: "USD" })]), /שער/);
  assert.match(stops([line({ foreign: true, currency: "USD", rate: 10.5 })]), /שער/);
  // תעודת יצוא בשקלים נדחית ב־Masofon2 (Stock.023, 25.11): נעצרת בכל מצב (hard). לא בגלל אורך המחיר — הקובץ כותב 0
  assert.match(guardNote([line({ foreign: true, currency: "ILS", rate: 1 })], {}).hard!.join(), /Stock\.023/);
  assert.deepEqual(guardNote([line({ foreign: true, currency: "USD", rate: 3.14 })], {}).stop, []);
  assert.deepEqual(guardNote([line({ foreign: true, currency: "USD", rate: 3.14, price: 0.1507500000059 })], {}).hard, []);
});

test("before sending: a text cut in the file only warns; a line with no price goes out at price 0 and never stops the note (owner 24.11), it is noted with its item", () => {
  assert.doesNotMatch(stops([line({ price: 0 })]), /מחיר/);
  assert.match(soft([line({ price: 0 })]), /נשלחת במחיר 0: A100/);
  assert.match(soft([line({ customerOrder: "x".repeat(51) })]), /הזמנת לקוח/);
  assert.match(soft([line({ altKey: "x".repeat(21) })]), /מבלט/);
  // מחיר חסר או אפס (בעלים 24.11.2026: כל שורה בלי מחיר נשלחת במחיר 0, כדי שהתעודות ייקלטו): לא stop ולא hard, בשום מצב של הבדיקה.
  // מ־23.11 בערב ועד אז היא הייתה stop (עצרה במצב block)
  const free = guardNote([line({ price: 0 })], {});
  assert.deepEqual([free.stop, free.hard, free.warn], [[], [], [`${ZERO_PRICE}A100`]]);
  assert.deepEqual(guardNote([line({ price: 0.001 })], {}).warn, [], "any price above zero is a price");
  // מחיר שלילי או לא מספר עדיין עוצר: הוא לא "בלי מחיר"
  assert.match(stops([line({ price: -1 })]), /מחיר לא תקין לקובץ/);
  assert.match(stops([line({ price: Number.NaN })]), /מחיר לא תקין לקובץ/);
  // מה שנשמר על התעודה מפורק בחזרה: המק״טים במחיר 0 לחוד, ומה שעוצר או מעיר לחוד (המסך מציג אותם בנפרד)
  const two = guardNote([line({ price: 0 }), line({ price: 0, itemCode: "52293C" }), line({ price: 0 })], { exists: "ת.מ. סוכן, מזהה 7" });
  const saved = [...two.stop, ...two.warn].join(" · ");
  assert.deepEqual(splitGuardText(saved).zero, ["A100", "52293C"], "each item once");
  assert.match(splitGuardText(saved).rest, /^כבר קיימת בחשבשבת/);
  assert.doesNotMatch(splitGuardText(saved).rest, /במחיר 0/);
  assert.deepEqual(splitGuardText(""), { zero: [], fixed: [], rest: "" });
  assert.deepEqual(splitGuardText("ממתינה לכרטיס פריט בחשבשבת: X"), { zero: [], fixed: [], rest: "ממתינה לכרטיס פריט בחשבשבת: X" });
});

test("before sending, only what can't be sent holds the note, in every guard mode (CTO 24.11: 'Hold a note only when there is truly no way to send it'); a description over 100 characters is cut to 100 in the file with a warning (CTO 25.11), not held; each says what to fix", () => {
  const noItem = guardNote([line({ itemCode: "", itemName: "מכסה לבן" })], {});
  assert.equal(noItem.hard?.length, 1);
  assert.match(noItem.hard![0]!, /שורה בלי מק״ט.*מכסה לבן.*השלימו מק״ט/);
  // "—" is what an order line with no item code stores: no item code either (until 24.11 it passed and would open item "—")
  assert.match(guardNote([line({ itemCode: "—", itemName: "מכסה" })], {}).hard!.join(), /שורה בלי מק״ט/);
  // a description over 100 is no longer held (hotfix 23.11 held it): the file writes its first 100 characters and the guard warns (CTO 25.11)
  const long = guardNote([line({ itemName: "x".repeat(101) })], {});
  assert.deepEqual(long.hard, []);
  assert.match(long.warn.join(), /נחתך בחשבשבת.*\(101 תווים\)/);
  assert.deepEqual(guardNote([line({ itemName: "x".repeat(100) })], {}).hard, [], "exactly 100 passes");
  // גם כפילות בחשבשבת תמיד עוצרת
  assert.equal(guardNote([line()], { exists: "ת.מ. סוכן, מזהה 1" }).hard?.length, 1);
  // what the file would write as another value holds in every mode now: a cut item code or key, a quantity of 0, a quantity or price over the field
  for (const bad of [line({ qty: 0 }), line({ itemCode: "A".repeat(21) }), line({ customerKey: "1".repeat(16) }), line({ qty: 1_234_567 }), line({ price: 1_000_000 }), line({ itemCode: "A中1" })]) {
    const g = guardNote([bad], {});
    assert.equal(g.hard!.length, 1, JSON.stringify(g));
    assert.deepEqual(g.stop, g.hard);
  }
  assert.match(guardNote([line({ itemCode: "A".repeat(21) })], {}).hard![0]!, /חיתוך היה פותח פריט אחר.*בשורת ההזמנה/);
});

const doc = (over: Partial<HashImportedDoc> = {}): HashImportedDoc => ({
  count: 1,
  status: 1,
  documentId: 10,
  lines: [{ item: "A100", qty: 100, price: 2.5 }],
  ...over,
});

test("after the import: one issued document with the same items and quantities passes; every difference is named", () => {
  const sent = [line()];
  assert.deepEqual(compareImported(sent, doc()), []);
  assert.match(compareImported(sent, doc({ count: 2 })).join(), /2 מסמכים/);
  assert.match(compareImported(sent, doc({ status: 0 })).join(), /לא הופקה/);
  assert.match(compareImported(sent, doc({ documentId: 4 })).join(), /סוג מסמך/);
  assert.match(compareImported(sent, doc({ lines: [{ item: "A100", qty: 90, price: 2.5 }] })).join(), /כמות.*A100/);
  assert.match(compareImported(sent, doc({ lines: [{ item: "A100", qty: 100, price: 3 }] })).join(), /מחיר.*A100/);
  assert.match(compareImported(sent, doc({ lines: [] })).join(), /חסר.*A100/);
  assert.match(compareImported(sent, doc({ lines: [{ item: "A100", qty: 100, price: 2.5 }, { item: "B9", qty: 1, price: 1 }] })).join(), /לא נשלח.*B9/);
  // חו״ל: מסמך 135, ומחיר מעוגל עם הנחה (0.088 פחות 0.91%) הוא 0.0872
  const abroad = [line({ foreign: true, currency: "USD", rate: 3.14, price: 0.0872 })];
  assert.deepEqual(compareImported(abroad, doc({ documentId: 135, lines: [{ item: "A100", qty: 100, price: 0.087199 }] })), []);
  assert.match(compareImported(abroad, doc({ documentId: 10, lines: [{ item: "A100", qty: 100, price: 0.087199 }] })).join(), /סוג מסמך/);
  // אותו פריט בכתיב אחר (באתר 254866-524191, בחשבשבת IM#254866/524191); כמה שורות של אותו פריט נספרות יחד
  assert.deepEqual(
    compareImported([line({ itemCode: "254866-524191", qty: 60 }), line({ itemCode: "254866-524191", qty: 40 })], doc({ lines: [{ item: "IM#254866/524191", qty: 60, price: 2.5 }, { item: "IM#254866/524191", qty: 40, price: 2.5 }] })),
    [],
  );
  // שורה בלי מחיר אצלנו: המחיר בא מההזמנה בחשבשבת, אז הוא לא נבדק
  assert.deepEqual(compareImported([line({ price: 0 })], doc()), []);
  // מלאי: רק כשלא נגעו בפריט מסמכים אחרים באותו זמן (הסקריפט בודק), ההפרש ממה שציפינו נרשם
  assert.match(compareImported([line()], doc({ balance: [{ item: "A100", before: 500, after: 450, expected: 400 }] })).join(), /מלאי.*A100/);
  assert.deepEqual(compareImported([line()], doc({ balance: [{ item: "A100", before: 500, after: 400, expected: 400 }] })), []);
});

test("the Hashavshevet backup: missing, late, failed, never restored and a low disk each need attention; a fresh backup that restored doesn't", () => {
  const now = new Date("2026-11-03T10:00:00Z");
  const good = { at: "2026-11-03T09:00:00Z", computer: "MAIN_SERVER", file: "OT2016_20261103_1100.bak", bytes: 1e9, seconds: 6, kept: 5, totalBytes: 5e9, freeBytes: 300 * 1024 ** 3, error: "", restoreTest: { at: "2026-11-02T22:00:00Z", ok: true, note: "" }, secondCopy: { at: "2026-11-02T23:30:00Z", computer: "GOLD-SERVER", file: "OT2016_20261102_2330.bak", kept: 3, totalBytes: 6e8, freeBytes: 7e11, error: "" } };
  assert.deepEqual(hashBackupWarnings(good, now), []);
  assert.match(hashBackupWarnings(null, now).join(), /עוד לא דיווח/);
  assert.match(hashBackupWarnings({ ...good, at: "2026-11-01T09:00:00Z" }, now).join(), /49 שעות/);
  assert.match(hashBackupWarnings({ ...good, error: "disk full" }, now).join(), /disk full/);
  assert.match(hashBackupWarnings({ ...good, restoreTest: null }, now).join(), /שחזור/);
  assert.match(hashBackupWarnings({ ...good, restoreTest: { at: good.at, ok: false, note: "counts differ" } }, now).join(), /counts differ/);
  assert.match(hashBackupWarnings({ ...good, freeBytes: 10 * 1024 ** 3 }, now).join(), /10.*GB/);
  // the copy on another computer: none yet, failed, or a night missed twice
  assert.match(hashBackupWarnings({ ...good, secondCopy: null }, now).join(), /עוד אין עותק במחשב אחר/);
  assert.match(hashBackupWarnings({ ...good, secondCopy: { ...good.secondCopy, error: "access denied" } }, now).join(), /GOLD-SERVER נכשל: access denied/);
  assert.deepEqual(hashBackupWarnings({ ...good, secondCopy: { ...good.secondCopy, at: "2026-11-01T23:30:00Z" } }, now), [], "one night missed isn't an alarm yet");
  assert.match(hashBackupWarnings({ ...good, secondCopy: { ...good.secondCopy, at: "2026-10-31T23:30:00Z" } }, now).join(), /GOLD-SERVER לא התעדכן 59 שעות/);
});

test("the guard through the server: warns by default and still sends; 'block' keeps the note waiting and says why; a duplicate from the script counts; a full report compares what was imported; the backup report reaches the owner's screen", async () => {
  const uid = `hg-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל בקרה" }));
  const { handleHashSync } = await import("@/lib/mes/hash-sync.server");
  const { token } = must(await api.createHashToken());
  const call = async (action: string, body: unknown) => {
    const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  must(await api.setHashSyncMode({ mode: "live" }));
  assert.equal(must(await api.hashSyncStatus()).guardMode, "warn", "warns only until the owner says otherwise");

  const job = (await raw(`select id, customer, item_code from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as { id: string; customer: string; item_code: string };
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, '10434') on conflict (plant_id, name) do update set customer_no = '10434'`, [crypto.randomUUID(), p.plantId, job.customer]);
  await raw(`update orders set spec = jsonb_set(spec::jsonb, '{unitPrice}', '"2.5"')::text where id = $1`, [job.id]);
  const issue = async (qty: number) => {
    const n = must(await api.createDelivery({ lines: [{ orderId: job.id, qty }] }));
    must(await api.issueDelivery(n.id));
    return n.id;
  };
  const a = await issue(40);

  // pending gives the script what it needs to look for a duplicate
  const pending = (await call("pending", {})).notes as { id: string; hashDocNo: number }[];
  const pa = pending.find((n) => n.id === a)!;
  assert.ok(pa.hashDocNo > 0);

  // a document that already exists in Hashavshevet is never sent again, in warn mode too (hotfix 23.11: it is a hard stop)
  const dup = await call("files", { ids: [a], items: [job.item_code], existing: { [a]: "ת.מ. סוכן, מזהה 98784" } });
  assert.equal(dup.notes.length, 0);
  assert.match(dup.guard[0].stop[0], /98784/);
  assert.equal(dup.guard[0].stopped, true);
  assert.equal(must(await api.listHashExport()).sent.some((r) => r.id === a), false, "not marked sent");
  // a line with no price: the note goes out at price 0 (owner 24.11), and which item it was stays on the note. No price is an empty price:
  // a typed 0 is a price (CTO 24.11, M00199) and goes at 0 with no remark (price-zero.test.ts)
  await raw(`update orders set spec = jsonb_set(spec::jsonb, '{unitPrice}', '""')::text where id = $1`, [job.id]);
  const warned = await call("files", { ids: [a], items: [job.item_code], prices: [] });
  assert.equal(warned.notes.length, 1);
  assert.deepEqual(warned.guard[0].stop, []);
  assert.match(warned.guard[0].warn.join(" "), /נשלחת במחיר 0/);
  assert.equal(warned.guard[0].stopped, false);
  const sentRow = must(await api.listHashExport()).sent.find((r) => r.id === a)!;
  assert.deepEqual(splitGuardText(sentRow.guard).zero, [job.item_code]);
  await raw(`update orders set spec = jsonb_set(spec::jsonb, '{unitPrice}', '"2.5"')::text where id = $1`, [job.id]);

  // the report: what was imported is compared with what was sent
  const report = await call("report", { batch: warned.batch, results: [{ id: a, stockId: 98900, documentId: 10, doc: { count: 2, status: 1, documentId: 10, lines: [{ item: job.item_code, qty: 40, price: 2.5 }] } }] });
  assert.equal(report.imported, 1);
  const checked = must(await api.listHashExport()).sent.find((r) => r.id === a)!;
  assert.match(checked.check, /2 מסמכים/);
  assert.match(must(await api.hashSyncStatus()).lastError, /2 מסמכים/, "the owner sees it");

  // a clean comparison says so, and an old script that sends no details changes nothing
  const b = await issue(30);
  const clean = await call("files", { ids: [b], items: [job.item_code] });
  assert.equal(clean.guard.length, 0);
  await call("report", { batch: clean.batch, results: [{ id: b, stockId: 98901, documentId: 10, doc: { count: 1, status: 1, documentId: 10, lines: [{ item: job.item_code, qty: 30, price: 2.5 }] } }] });
  assert.equal(must(await api.listHashExport()).sent.find((r) => r.id === b)!.check, "ok");
  const old = await issue(20);
  const oldFiles = await call("files", { ids: [old], items: [job.item_code] });
  await call("report", { batch: oldFiles.batch, results: [{ id: old, stockId: 98902, documentId: 10 }] });
  assert.equal(must(await api.listHashExport()).sent.find((r) => r.id === old)!.check, "");

  // block (owner only): the note stays waiting, isn't marked sent, and is not in the file
  const sales = `hg-s-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'מוכר', $2, true)`, [sales, `${sales}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'מוכר', 'manager', 'sales')`, [sales, p.plantId]);
  asUser(sales);
  assert.equal((await api.setHashGuardMode({ mode: "block" })).ok, false);
  asUser(uid);
  must(await api.setHashGuardMode({ mode: "block" }));
  const c = await issue(10);
  const blocked = await call("files", { ids: [c], items: [job.item_code], existing: { [c]: "ת.מ. סוכן, מזהה 98777" } });
  assert.equal(blocked.notes.length, 0);
  assert.equal(blocked.guard[0].stopped, true);
  const row = must(await api.listHashExport()).pending.find((r) => r.id === c)!;
  assert.match(row.problems.join(), /98777/, "the waiting row says why");
  assert.match(must(await api.hashSyncStatus()).lastError, /98777/);
  // the block doesn't hold up another note in the same run
  const d = await issue(11);
  const mixed = await call("files", { ids: [c, d], items: [job.item_code], existing: { [c]: "ת.מ. סוכן, מזהה 98777" } });
  assert.deepEqual(mixed.notes.map((n: { id: string }) => n.id), [d]);
  assert.ok(Buffer.from(mixed.files.imovein.doc, "base64").length > 0);

  // the manual file follows the same rule: an item code the file would cut is held in every mode (CTO 24.11: it would open another item)
  const e = await issue(12);
  await raw(`update delivery_lines set item_code = $1 where delivery_id = $2`, ["A".repeat(21), e]);
  const manual = await api.exportHash({ ids: [e] });
  assert.equal(manual.ok, false);
  assert.match(manual.ok ? "" : manual.error, /מק״ט/);
  must(await api.setHashGuardMode({ mode: "warn" }));
  const stillHeld = await api.exportHash({ ids: [e] });
  assert.equal(stillHeld.ok, false, "warn mode no longer sends a cut item code");
  // what can be fixed goes out with the remark: a customer order longer than the field is cut at a word
  const f = await issue(13);
  await raw(`update delivery_lines set item_code = $1, order_no = $2 where delivery_id = $3`, [job.item_code, `PO 4510 ${"מילה ".repeat(15)}`, f]);
  const allowed = must(await api.exportHash({ ids: [f] }));
  assert.match(allowed.warnings.join(), /תוקן לחשבשבת: הזמנת הלקוח .* קוצר ל־50 תווים/, "the file goes out and says what was fixed");

  // the backup report
  const reported = await call("backup", { computer: "MAIN_SERVER", file: "OT2016_20261103_1100.bak", bytes: 1e9, seconds: 6, kept: 5, totalBytes: 5e9, freeBytes: 3e11, error: "", restoreTest: { at: new Date().toISOString(), ok: true, note: "" }, secondCopy: { at: new Date().toISOString(), computer: "GOLD-SERVER", file: "OT2016_20261103_1100.bak", kept: 1, totalBytes: 1e9, freeBytes: 7e11, error: "" } });
  assert.equal(reported.ok, true);
  const panel = must(await api.backupStatus());
  assert.equal(panel.hash?.file, "OT2016_20261103_1100.bak");
  assert.equal(panel.hash?.secondCopy?.computer, "GOLD-SERVER");
  assert.deepEqual(panel.hashWarnings, []);
  // a key the site doesn't know can't report
  const bad = await handleHashSync(new Request("http://t/api/hash-sync/backup", { method: "POST", headers: { authorization: `Bearer nhs_${"0".repeat(48)}` }, body: "{}" }), "backup");
  assert.equal(bad.status, 401);
});

const script = readFileSync("public/hashavshevet/hash-backup.ps1", "utf8");
const statements = [...script.matchAll(/Run-Sql "([^"]+)"/g)].map((m) => m[1]!);

test("the backup script can't hurt the live company: a copy-only backup, a restore only under its own test name without REPLACE, a drop only of that name; and it deletes only its own files", () => {
  assert.match(script, /BACKUP DATABASE \[\$Database\] TO DISK = N'\$file' WITH COPY_ONLY, CHECKSUM, COMPRESSION, INIT/);
  assert.match(script, /RESTORE VERIFYONLY FROM DISK = N'\$file' WITH CHECKSUM/);
  assert.doesNotMatch(script, /\bREPLACE\b/i, "a restore never overwrites a database");
  assert.doesNotMatch(script, /\b(insert|update|delete|truncate|alter)\s+(into|from|table|database|\[|dbo)/i, "no data statements");
  assert.doesNotMatch(script, /SET RECOVERY/i, "the database settings stay");
  const restores = statements.filter((s) => /^RESTORE DATABASE/i.test(s));
  assert.equal(restores.length, 1);
  assert.match(restores[0]!, /^RESTORE DATABASE \[\$TestDb\]/);
  const drops = statements.filter((s) => /DROP DATABASE/i.test(s));
  assert.equal(drops.length, 1);
  assert.match(drops[0]!, /DROP DATABASE \[\$TestDb\]/);
  assert.match(script, /\$TestDb = "\$\{Database\}_RESTORETEST"/);
  // the drop happens only for a database this run created
  assert.match(script, /if \(\$created\) \{/);
  // ASCII only: typed and read on a server with a Hebrew default
  assert.equal(/[^\x00-\x7F]/.test(script), false, "ASCII");
  assert.match(script, /\^\$\{Database\}_\\d\{8\}_\\d\{4\}\\\.bak\$/, "retention touches only its own file names");
});

const run = promisify(execFile);
/** Windows PowerShell נמצא רק בשרת ובמחשב של איש ה־IT לשעבר; ב־CI של לינוקס שני הבדיקות שמריצות את סקריפטי הגיבוי מדולגות (עד עכשיו לא נבחרו שם, כי הקובץ לא השתנה) */
const HAS_POWERSHELL = spawnSync("powershell.exe", ["-NoProfile", "-Command", "exit 0"]).status === 0;
const powershell = (args: string[]) => run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", ...args], { timeout: 120_000 });

test("the backup script's retention: everything for 3 days, then the last backup of each day for 30 days, nothing else in the folder is touched, and the newest always stays", { skip: !HAS_POWERSHELL }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "hash-backup-"));
  const names = [
    "OT2016_20261103_0900.bak", // today
    "OT2016_20261101_0800.bak", // inside 3 days, not the last of its day: stays
    "OT2016_20261101_2330.bak",
    "OT2016_20261020_0900.bak", // old: only the last of its day stays
    "OT2016_20261020_2330.bak",
    "OT2016_20260901_2330.bak", // past 30 days: goes
    "something-else.bak", // not ours
    "OT2016_20260101_2330.txt", // not ours
  ];
  for (const n of names) writeFileSync(join(dir, n), "x");
  await powershell(["-File", resolve("public/hashavshevet/hash-backup.ps1"), "-RetentionOnly", "-BackupDir", dir, "-Now", "2026-11-03T10:00:00"]);
  assert.deepEqual(readdirSync(dir).sort(), ["OT2016_20260101_2330.txt", "OT2016_20261020_2330.bak", "OT2016_20261101_0800.bak", "OT2016_20261101_2330.bak", "OT2016_20261103_0900.bak", "something-else.bak"].sort());

  // only old backups: the newest stays even past 30 days
  const dir2 = mkdtempSync(join(tmpdir(), "hash-backup-"));
  for (const n of ["OT2016_20250101_2330.bak", "OT2016_20250102_2330.bak"]) writeFileSync(join(dir2, n), "x");
  await powershell(["-File", resolve("public/hashavshevet/hash-backup.ps1"), "-RetentionOnly", "-BackupDir", dir2, "-Now", "2026-11-03T10:00:00"]);
  assert.deepEqual(readdirSync(dir2), ["OT2016_20250102_2330.bak"]);
  assert.equal(existsSync(join(dir2, "OT2016_20250101_2330.bak")), false);
});

test("the second copy on another computer: copies the newest backup once, checks it, keeps the last of each day for 14 days, leaves a status for the server, and never deletes in the source", { skip: !HAS_POWERSHELL }, async () => {
  const source = mkdtempSync(join(tmpdir(), "hash-copy-src-"));
  const dest = join(mkdtempSync(join(tmpdir(), "hash-copy-dst-")), "copy");
  const copyScript = resolve("public/hashavshevet/hash-backup-copy.ps1");
  writeFileSync(join(source, "OT2016_20261102_2330.bak"), "older");
  writeFileSync(join(source, "OT2016_20261103_0900.bak"), "newest");
  writeFileSync(join(source, "unrelated.bak"), "not ours");
  const go = (...more: string[]) => powershell(["-File", copyScript, "-Source", source, "-Dest", dest, "-Now", "2026-11-03T10:00:00", ...more]);
  await go();
  assert.deepEqual(readdirSync(dest).sort(), ["OT2016_20261103_0900.bak"], "only the newest, no .part left");
  assert.equal(readFileSync(join(dest, "OT2016_20261103_0900.bak"), "utf8"), "newest");
  const status = JSON.parse(readFileSync(join(source, "second-copy.json"), "utf8"));
  assert.equal(status.file, "OT2016_20261103_0900.bak");
  assert.equal(status.kept, 1);
  assert.equal(status.error, "");
  assert.match(status.at, /Z$/);
  // retention here: the last of each day for 14 days; what isn't ours stays; the source keeps everything
  for (const n of ["OT2016_20261101_0800.bak", "OT2016_20261101_2330.bak", "OT2016_20261001_2330.bak", "something.bak"]) writeFileSync(join(dest, n), "x");
  await go();
  assert.deepEqual(readdirSync(dest).sort(), ["OT2016_20261101_2330.bak", "OT2016_20261103_0900.bak", "something.bak"].sort());
  assert.deepEqual(readdirSync(source).sort(), ["OT2016_20261102_2330.bak", "OT2016_20261103_0900.bak", "second-copy.json", "unrelated.bak"].sort());
  // an empty source is an error in the status, not a silent success
  const empty = mkdtempSync(join(tmpdir(), "hash-copy-empty-"));
  await assert.rejects(powershell(["-File", copyScript, "-Source", empty, "-Dest", dest, "-Now", "2026-11-03T10:00:00"]));
  assert.match(JSON.parse(readFileSync(join(empty, "second-copy.json"), "utf8")).error, /no backup/);

  const text = readFileSync(copyScript, "utf8");
  assert.equal(/[^\x00-\x7F]/.test(text), false, "ASCII");
  // the password goes only into Windows' own hidden prompt: no value on the command line, nothing read or stored by the script
  assert.match(text, /cmdkey \/add:\$Host_ \/user:"\$Host_\\Administrator" \/pass\r?\n/);
  assert.doesNotMatch(text, /Read-Host|ConvertTo-SecureString|-Password|\/pass:/i);
  // no share opened, no permission changed, the source's backups never removed
  assert.doesNotMatch(text, /New-SmbShare|net share|icacls|Grant-|Set-Acl|net user|New-LocalUser/i);
  assert.equal(/Remove-Item[^\n]*(\$Source|\$newest)/.test(text), false);
  const backup = readFileSync("public/hashavshevet/hash-backup.ps1", "utf8");
  assert.match(backup, /second-copy\.json/);
  assert.match(backup, /secondCopy = \$secondCopy/);
});

test("the server script reads the document after the import and looks for a duplicate before it, with SELECTs only", () => {
  const sync = withoutItemCards(readFileSync("public/hashavshevet/hash-sync.ps1", "utf8"));
  assert.match(sync, /existing = \$existing/, "the duplicate check goes to the site");
  assert.match(sync, /doc = \$doc/, "what was imported goes to the site");
  assert.match(sync, /s\.Status = 1/, "only an issued document is a duplicate");
  assert.match(sync, /maxStockId/, "the balance check knows what came after the send");
  // nothing to send: an empty notes file never reaches the import folder. The card steps before it write only when the site answered "cards" / "accounts"
  assert.ok(sync.indexOf("-not @($files.notes).Count") > 0 && sync.indexOf("-not @($files.notes).Count") < sync.lastIndexOf('Put "HESHIN.DAT"'));
  assert.ok(sync.indexOf('while ([string]$files.phase -eq "cards" -or [string]$files.phase -eq "accounts") {') < sync.indexOf('Put "HESHIN.DAT"'));
  // התעודות: הבדיקה לפני שהמצב נשמר (מסלול התעודות הוא האחרון בקובץ; להזמנות הרכש יש כתיבת מצב משלהן למעלה)
  assert.ok(sync.indexOf("-not @($files.notes).Count") < sync.lastIndexOf("$StateFile -Encoding UTF8"));
  // הזמנות רכש (20.11): גם הן נבדקות לפני השליחה — מסמך מופק במספר שלנו אצל הספק — ואחרי הקליטה; קבצים רק כשיש מה לשלוח
  const po = sync.slice(sync.indexOf("function Send-Orders"), sync.indexOf("try {", sync.indexOf("function Send-Orders")));
  assert.ok(po.includes("Po-Doc $o $types $true"), "a PO already issued in Hashavshevet isn't sent again");
  assert.ok(po.indexOf("-not @($files.orders") > 0 && po.indexOf("-not @($files.orders") < po.indexOf("$StateFile -Encoding UTF8"), "no empty file reaches the folder");
  assert.match(sync, /Call "po-report"/);
  assert.doesNotMatch(sync, /\b(insert|update|delete)\s+(into\s+)?dbo\./i, "never writes to Hashavshevet's SQL");
});
