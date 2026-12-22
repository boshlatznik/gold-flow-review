// פריטים חדשים נפתחים בקליטת התנועות עצמה (CTO 24.11, items_auto_open ב־hash-sync.json של השרת): קליטת כרטיסי הפריט (-2, ITEMIN) והלקוח (-1, HESHIN)
// נדחית ב־Masofon2 ("Itemin.prm קובץ לא קיים 4"), ו־20 תעודות חיכו לכרטיסים שלא ייקלטו. כשהדגל דולק: אין שלב כרטיסים, התעודה יוצאת, IMOVEIN פותחת את
// הפריט, והסוכן קורא אותו בחזרה (שם ויחידה) ועוצר את התור כשמשהו לא תואם. לקוח בלי חשבון בחשבשבת נעצר תמיד: טעות במס׳ לקוח לא פותחת חשבון.
// כבוי (ברירת המחדל) — כמו עד היום
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { MOVE_UNIT } from "@/lib/mes/hashavshevet";
import { handleHashSync, NO_ACCOUNT_HELD } from "@/lib/mes/hash-sync.server";
import { israelYmd } from "@/lib/mes/rules/dates";
// שלב כרטיסי הפריט האוטומטי כבוי מאז CTO 25.11 (hash-missing-item.test.ts); הבדיקות כאן בודקות אותו כשהוא דולק
process.env.HASH_ITEM_CARDS_AUTO = "1";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

let seq = 0;
/** מספר פקע לבדיקה: אקראי כמו קודם, אבל לא אחד שהקובץ כבר לקח — שני מספרים אקראיים זהים באותו מפעל נדחו ("מספר הפקע כבר קיים במפעל", CI 25.11).
 *  לא מונה רץ: המערכת עצמה פותחת פקע במספר הבא אחרי הגבוה, ומונה רץ היה נופל עליו */
const usedJobNos = new Set<string>();
function freshJobNo(base: number, range: number): string {
  let no: string;
  do no = String(base + Math.floor(Math.random() * range) + ++seq);
  while (usedJobNos.has(no));
  usedJobNos.add(no);
  return no;
}
async function plant() {
  const uid = `ia-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל פריטים בקליטה" }));
  const { token } = must(await api.createHashToken());
  must(await api.setHashSyncMode({ mode: "live" }));
  const call = async (action: string, body: unknown) => {
    const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  return { plantId: p.plantId, call };
}
async function issuedNote(plantId: string, customer: string, item: { code: string; description: string }, customerNo: string | null = "10434") {
  const jobNo = freshJobNo(660000, 20000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: item.code, description: item.description, qty: 100, price: 2.5, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: 100, print: false } as never));
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, $4) on conflict (plant_id, name) do update set customer_no = $4`, [crypto.randomUUID(), plantId, customer, customerNo ?? ""]);
  const id = must(await api.createDelivery({ lines: [{ orderId, qty: 100 }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return { id };
}
const sentAt = async (id: string) => ((await raw(`select hash_sent_at from deliveries where id = $1`, [id]))[0] as { hash_sent_at: string | null }).hash_sent_at;
const bytes = (b64: string) => Buffer.from(b64, "base64");

test("an item missing and items_auto_open on: the note goes ahead (block mode too), ITEMIN is empty, the movement carries the item, and the item comes back to the agent with its name and unit", async () => {
  const { call, plantId } = await plant();
  must(await api.setHashGuardMode({ mode: "block" }));
  const a = await issuedNote(plantId, "לקוח פריט חדש", { code: "AUTO-NEW-1", description: "מגש חדש" });
  const files = await call("files", { ids: [a.id], items: [], cardsFirst: true, accountsFirst: true, missingAccounts: [], itemsAutoOpen: true });
  assert.equal(files.phase, "notes", "no card phase");
  assert.deepEqual(files.notes.map((n: { id: string }) => n.id), [a.id]);
  assert.equal(bytes(files.files.itemin.dat).length, 0, "no item card goes through -2");
  assert.equal(bytes(files.files.heshin.dat).length, 0);
  assert.match(bytes(files.files.imovein.doc).toString("latin1"), /AUTO-NEW-1/);
  assert.deepEqual(files.newItems, []);
  assert.deepEqual(files.autoOpenItems, [{ key: "AUTO-NEW-1", name: "מגש חדש", unit: MOVE_UNIT, notes: [a.id] }]);
  assert.notEqual(await sentAt(a.id), null, "marked sent: it is in this batch");
  assert.match(files.guard.find((g: { id: string }) => g.id === a.id).warn.join(" "), /פריט חדש ייפתח בחשבשבת בקליטת התעודה: AUTO-NEW-1/);
  // an item that already has a card is not listed
  const b = await issuedNote(plantId, "לקוח פריט חדש", { code: "AUTO-HAVE-1", description: "קופסה" });
  const again = await call("files", { ids: [b.id], items: ["AUTO-HAVE-1"], cardsFirst: true, accountsFirst: true, missingAccounts: [], itemsAutoOpen: true });
  assert.deepEqual(again.autoOpenItems, []);
  assert.equal(again.notes.length, 1);
});

test("an item missing and items_auto_open off (or an old agent): the note is held behind the item-card step, as before", async () => {
  const { call, plantId } = await plant();
  const a = await issuedNote(plantId, "לקוח בלי הדגל", { code: "AUTO-NEW-2", description: "מגש" });
  const off = await call("files", { ids: [a.id], items: [], cardsFirst: true, accountsFirst: true, missingAccounts: [], itemsAutoOpen: false });
  assert.equal(off.phase, "cards");
  assert.deepEqual(off.notes, []);
  assert.deepEqual(off.newItems, ["AUTO-NEW-2"]);
  assert.equal(off.autoOpenItems, undefined, "only the notes batch carries it");
  assert.equal(await sentAt(a.id), null, "held: not marked sent");
  const old = await call("files", { ids: [a.id], items: [], cardsFirst: true, accountsFirst: true, missingAccounts: [] });
  assert.equal(old.phase, "cards", "no flag at all is off");
  assert.equal(await sentAt(a.id), null);
});

test("a customer missing in Hashavshevet is held either way: items_auto_open on never opens an account; off, the account step holds the note", async () => {
  const { call, plantId } = await plant();
  // on: a key on the customer card that Hashavshevet does not have (a mapping error) — held in warn mode too, it is a hard stop
  const gone = await issuedNote(plantId, "לקוח מפתח שגוי", { code: "AUTO-HAVE-2", description: "קופסה" }, "10777");
  const on = await call("files", { ids: [gone.id], items: ["AUTO-HAVE-2"], cardsFirst: true, accountsFirst: true, missingAccounts: ["10777"], itemsAutoOpen: true });
  assert.equal(on.phase, "notes");
  assert.deepEqual(on.notes, []);
  const g = on.guard.find((x: { id: string }) => x.id === gone.id);
  assert.equal(g.stopped, true);
  assert.ok(g.hard.some((h: string) => h.startsWith(`${NO_ACCOUNT_HELD}: 10777`)));
  assert.equal(bytes(on.files.heshin.dat).length, 0, "no account card is written");
  assert.equal(await sentAt(gone.id), null);
  // on: no customer number at all and nothing found in Hashavshevet — held, no new key is given
  const none = await issuedNote(plantId, "לקוח בלי מספר", { code: "AUTO-NEW-3", description: "מגש" }, null);
  const onNone = await call("files", { ids: [none.id], items: [], cardsFirst: true, accountsFirst: true, missingAccounts: [], found: {}, itemsAutoOpen: true });
  assert.deepEqual(onNone.notes, []);
  assert.ok(onNone.guard.find((x: { id: string }) => x.id === none.id).hard.some((h: string) => h.startsWith(NO_ACCOUNT_HELD)));
  assert.deepEqual(onNone.autoOpenItems, [], "a held note opens nothing");
  assert.equal(((await raw(`select customer_no from customers where plant_id = $1 and name = 'לקוח בלי מספר'`, [plantId]))[0] as { customer_no: string }).customer_no, "", "no account key is given out");
  assert.equal(await sentAt(none.id), null);
  // on: the account found in Hashavshevet by tax id / name is fine
  const foundIt = await call("files", { ids: [none.id], items: [], cardsFirst: true, accountsFirst: true, missingAccounts: [], found: { "לקוח בלי מספר": "10888" }, itemsAutoOpen: true });
  assert.deepEqual(foundIt.notes.map((n: { id: string }) => n.id), [none.id]);
  // off: the same mapping error goes to the account step (HESHIN), the note is not sent
  const gone2 = await issuedNote(plantId, "לקוח מפתח שגוי 2", { code: "AUTO-HAVE-3", description: "קופסה" }, "10779");
  const off = await call("files", { ids: [gone2.id], items: ["AUTO-HAVE-3"], cardsFirst: true, accountsFirst: true, missingAccounts: ["10779"] });
  assert.equal(off.phase, "accounts");
  assert.deepEqual(off.notes, []);
  assert.equal(await sentAt(gone2.id), null);
});

const script = readFileSync("public/hashavshevet/hash-sync.ps1", "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
const part = (from: string, to: string) => script.slice(script.indexOf(from), script.indexOf(to, script.indexOf(from) + from.length));

test("agent: items_auto_open is off unless hash-sync.json says true (a JSON true, not a string), and the files request carries it", () => {
  assert.match(script, /\$script:ItemsAutoOpen = \$false\n\$script:OrdersAllowed = @\(\)\nfunction Apply-Config/);
  assert.match(part("function Apply-Config", "$config = $null"), /\$script:ItemsAutoOpen = \(\$cfg\.items_auto_open -is \[bool\]\) -and \[bool\]\$cfg\.items_auto_open/);
  assert.match(part("function Ask-Files", "function Log-Guard"), /itemsAutoOpen = \[bool\]\$script:ItemsAutoOpen/);
  assert.match(script, /\$AgentVersion = "\d{4}\.\d{2}\.\d{2}\.\d+"/);
  assert.match(script, /Call "hello" @\{ computer = \$env:COMPUTERNAME; version = \$AgentVersion \}/);
});

test("agent: after the import every item it opened (of a note that was imported) is read back, name and unit; a mismatch is reported, written to the hold file and stops the run", () => {
  const compare = part("function Compare-ItemCard", "function Test-AutoOpenItems");
  assert.match(compare, /if \(\$null -eq \$found\) \{ return "אין כרטיס פריט בחשבשבת" \}/);
  assert.match(compare, /\(Normalize-CardText \$found\.name\) -cne \(Normalize-CardText \(\[string\]\$want\.name\)\)/);
  assert.match(compare, /\(Normalize-CardText \$found\.unit\) -cne \(Normalize-CardText \(\[string\]\$want\.unit\)\)/);
  assert.match(compare, /if \(\$null -eq \$found\.unit\) \{ \$why \+= "יחידת המידה לא נקראה/, "a unit that cannot be read is not a match");
  const tested = part("function Test-AutoOpenItems", "function Stop-ForItems");
  assert.match(tested, /\$mine = @\(@\(\$i\.notes\) \| Where-Object \{ @\(\$imported\) -contains \[string\]\$_ \}\)\n\s+if \(-not \$mine\.Count\) \{ continue \}/, "only items of notes that were imported");
  const read = part("function Read-ItemCard", "function Normalize-CardText");
  assert.match(read, /select top 1 \$nameSql as name, \$unitSql as unit from dbo\.Items where ItemKey = @key/);
  assert.match(read, /-match '\^\[A-Za-z0-9_\]\+\$'/, "a column name goes into the query only when it is a plain name");
  assert.match(part("function Get-ItemCardColumns", "function Read-ItemCard"), /from INFORMATION_SCHEMA\.COLUMNS where TABLE_SCHEMA = 'dbo' and TABLE_NAME = 'Items'/);
  // read only: nothing here writes to SQL
  assert.doesNotMatch(part("function Get-ItemCardColumns", "function Stop-ForItems"), /\b(insert|update|delete|merge|exec)\b/i);
  const stop = part("function Stop-ForItems", "function Test-ItemsHold");
  assert.match(stop, /Set-Content -LiteralPath \$HoldFile/);
  assert.match(stop, /Report-Stop "item-cards"/);
  // in the main flow: after the batch is reported and archived, before the run ends
  const after = script.slice(script.indexOf('Report-Batch ([string]$files.batch) $files.notes $before $maxStockId $run.started $notFound $problem'));
  assert.ok(after.indexOf("Test-AutoOpenItems $opened $script:LastImported") > after.indexOf("Remove-Item -LiteralPath $StateFile -Force"));
  assert.match(after, /Stop-ForItems \$bad "אחרי הקליטה"\n\s+exit 3/);
  assert.match(script, /\$script:LastImported = @\(\$results \| Where-Object \{ \$_\.stockId \} \| ForEach-Object \{ \[string\]\$_\.id \}\)/);
  // the list comes back with a leading comma: every caller assigns it and counts @($x); @(Test-AutoOpenItems ...) would count an empty list as one item
  assert.match(tested, /return ,\$bad/);
  assert.doesNotMatch(script, /@\(Test-AutoOpenItems/);
  assert.equal((script.match(/= Test-AutoOpenItems /g) ?? []).length, 2, "the batch just imported, and a batch left by a stopped run");
});

test("agent: the hold blocks every later live run before anything is asked for, until the cards match (then it clears itself) or the file is removed; a batch left by a stopped run is checked too", () => {
  const start = script.slice(script.indexOf('$live = ([string]$hello.mode -eq "live")'));
  assert.ok(start.indexOf("if ($live -and -not (Test-ItemsHold)) { exit 3 }") < start.indexOf('$pending = Call "pending" @{}'));
  const hold = part("function Test-ItemsHold", "# ---------- הזמנות רכש");
  assert.match(hold, /if \(-not \(Test-Path -LiteralPath \$HoldFile\)\) \{ return \$true \}/);
  assert.match(hold, /if \(\$still\.Count\) \{ Stop-ForItems \$still "עדיין"; return \$false \}\n\s+Remove-Item -LiteralPath \$HoldFile -Force/);
  assert.match(hold, /if \(-not \$hold -or -not @\(\$hold\.items\)\.Count\) \{\n\s+Report-Stop "item-cards"[^\n]+\n\s+return \$false/, "an unreadable hold file keeps holding");
  assert.match(script, /autoOpenItems = @\(\$files\.autoOpenItems \| Where-Object \{ \$_ \}\) \} \| ConvertTo-Json -Depth 5\) \| Set-Content -LiteralPath \$StateFile/);
  assert.match(script, /if \(@\(\$state\.autoOpenItems\)\.Count\) \{ \$held = Test-AutoOpenItems \$state\.autoOpenItems \$script:LastImported \}/);
  assert.match(script, /if \(@\(\$held\)\.Count\) \{\n\s+Stop-ForItems \$held "ריצה קודמת"\n\s+exit 3/);
});

test("agent: the readiness check shows the flag, the item-card columns it will read back (FAIL when it has none) and a hold file, and still only reads", () => {
  const check = part("function Invoke-Check {", "# ---------- קליטת ניסיון ריקה");
  assert.match(check, /Row "INFO" "agent" "hash-sync\.ps1 \$AgentVersion"/);
  assert.match(check, /Row "OK" "item card columns"/);
  assert.match(check, /Row "FAIL" "item card columns"/);
  assert.match(check, /Row "WARN" "item cards hold"/);
  assert.doesNotMatch(check, /Set-Content|Remove-Item|Move-Item|WriteAllBytes|Put-File|Invoke-RunFile|Invoke-Import/);
});
