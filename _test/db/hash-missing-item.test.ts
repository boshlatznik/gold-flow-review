// תיקון קבוע לתעודות תקועות (CTO 25.11, אחרי 21 התעודות שחיכו לכרטיסי פריט ו־26/P00005 שנשלחה שוב ונדחתה):
// לפני השליחה כל מק״ט בתעודה נבדק מול רשימת הפריטים שהסוכן קרא מחשבשבת (קריאה בלבד). מק״ט חסר — התעודה לא נשלחת, נעצרת עם
// "פריט חסר בחשבשבת: <מק״ט>", ונפתחת התראה אחת לבעלים. GOLD FLOW לא שולח כרטיסי פריט לבד (HASH_ITEM_CARDS_AUTO=1 מחזיר את השלב הישן).
// תעודת יצוא (מסמך 135) נעצרת תמיד עד שסיבת Stock.100 תוסדר (HASH_EXPORT_SEND=1 משחרר).
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleHashSync } from "@/lib/mes/hash-sync.server";
import { EXPORT_HELD, MISSING_ITEM } from "@/lib/mes/rules/hash-guard";
import { israelYmd } from "@/lib/mes/rules/dates";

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
  const uid = `hm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(
    `insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`,
    [uid, "בעלים", `${uid}@t.test`],
  );
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל פריט חסר" }));
  const { token } = must(await api.createHashToken());
  must(await api.setHashSyncMode({ mode: "live" }));
  const call = async (action: string, body: unknown) => {
    const res = await handleHashSync(
      new Request(`http://t/api/hash-sync/${action}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      }),
      action,
    );
    return (await res.json()) as Record<string, any>;
  };
  return { plantId: p.plantId, call };
}

async function issuedNote(
  plantId: string,
  customer: string,
  code: string,
  foreign = false,
  spec: Record<string, string> = {},
) {
  const jobNo = freshJobNo(660000, 20000);
  const { id: orderId } = must(
    await api.createOrder({
      jobNo,
      orderNo: `PO-${jobNo}`,
      customer,
      itemCode: code,
      description: "קופסה",
      qty: 100,
      price: 2.5,
      dueDate: israelYmd(),
      spec,
    } as never),
  );
  const { id: woId } = must(
    await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never),
  );
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: 100, print: false } as never));
  await raw(
    `insert into customers (id, plant_id, name, customer_no, foreign_customer, currency, hs_code) values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (plant_id, name) do update set customer_no = excluded.customer_no, foreign_customer = excluded.foreign_customer, currency = excluded.currency, hs_code = excluded.hs_code`,
    [
      crypto.randomUUID(),
      plantId,
      customer,
      foreign ? "12009" : "10434",
      foreign,
      foreign ? "USD" : "",
      foreign ? "4819" : "",
    ],
  );
  const id = must(
    await api.createDelivery({ lines: [{ orderId, qty: 100 }] } as never),
  ).id;
  must(await api.issueDelivery({ id } as never));
  return id;
}

const row = async (id: string) =>
  (
    await raw(
      `select hash_sent_at, hash_status, hash_guard from deliveries where id = $1`,
      [id],
    )
  )[0] as {
    hash_sent_at: string | null;
    hash_status: string;
    hash_guard: string;
  };
const ownerTasks = async (plantId: string) =>
  (await raw(
    `select title, description from tasks where plant_id = $1 and assignee_role = 'owner' and title like $2`,
    [plantId, `%${MISSING_ITEM}%`],
  )) as { title: string; description: string }[];
const alerts = async (code: string) =>
  (await raw(
    `select ref from alerts_log where source = 'hash' and kind = 'missing-item' and ref = $1`,
    [code],
  )) as { ref: string }[];

test("a note with an item that has no card in Hashavshevet is held with 'פריט חסר בחשבשבת: <code>', is never sent, and no card file goes out; a note whose items are there goes in the same run", async () => {
  delete process.env.HASH_ITEM_CARDS_AUTO;
  const { plantId, call } = await plant();
  const missing = await issuedNote(plantId, "לקוח פריט חסר", "MISS-001");
  const ready = await issuedNote(plantId, "לקוח פריט קיים", "HAVE-001");
  const r = await call("files", {
    ids: [missing, ready],
    items: ["HAVE-001"],
    cardsFirst: true,
    accountsFirst: true,
  });
  assert.equal(
    r.phase,
    "notes",
    "no card phase: cards are opened by hand, with approval",
  );
  assert.deepEqual(r.newItems, []);
  assert.equal(
    Buffer.from(r.files.itemin.dat, "base64").length,
    0,
    "ITEMIN is empty",
  );
  assert.deepEqual(
    r.notes.map((n: { id: string }) => n.id),
    [ready],
    "only the note whose items are there",
  );
  const held = await row(missing);
  assert.equal(held.hash_sent_at, null, "still waiting, not sent");
  assert.equal(held.hash_status, "");
  assert.match(held.hash_guard, /פריט חסר בחשבשבת: MISS-001/);
  assert.equal(
    r.guard.find((g: { id: string }) => g.id === missing).stopped,
    true,
  );
  // the screen shows the same text
  assert.match(
    must(await api.getDelivery(missing as never)).hashGuard,
    /פריט חסר בחשבשבת: MISS-001/,
  );
  // also in warn mode it is a hard stop: such a note would fail
  must(await api.setHashGuardMode({ mode: "warn" }));
  const again = await call("files", {
    ids: [missing],
    items: [],
    cardsFirst: true,
  });
  assert.deepEqual(again.notes, []);
  assert.equal((await row(missing)).hash_sent_at, null);
  // once the card is in Hashavshevet the note goes
  const after = await call("files", {
    ids: [missing],
    items: ["MISS-001"],
    cardsFirst: true,
  });
  assert.deepEqual(
    after.notes.map((n: { id: string }) => n.id),
    [missing],
  );
  assert.ok((await row(missing)).hash_sent_at);
});

test("one alerts_log row per missing item and no owner task (the owner 25.11 10:17: no human step); the next runs add nothing for the same code, a new code is logged once", async () => {
  delete process.env.HASH_ITEM_CARDS_AUTO;
  const { plantId, call } = await plant();
  const a = await issuedNote(plantId, "לקוח התראה", "ALRT-001");
  const b = await issuedNote(plantId, "לקוח התראה", "ALRT-001");
  await call("files", { ids: [a, b], items: [], cardsFirst: true });
  await call("files", { ids: [a, b], items: [], cardsFirst: true });
  await call("files", { ids: [a, b], items: [], cardsFirst: true });
  assert.equal((await alerts("ALRT-001")).length, 1, "one row for the code");
  const title = ((await raw(`select title from alerts_log where source = 'hash' and ref = 'ALRT-001'`)) as { title: string }[])[0]!.title;
  assert.match(title, /פריט חסר בחשבשבת: ALRT-001 \(.+, .+\)/, "both notes that wait for it");
  assert.equal((await ownerTasks(plantId)).length, 0, "no task for the owner");
  const c = await issuedNote(plantId, "לקוח התראה", "ALRT-002");
  await call("files", { ids: [a, b, c], items: [], cardsFirst: true });
  assert.equal((await alerts("ALRT-002")).length, 1);
  assert.equal((await alerts("ALRT-001")).length, 1);
  assert.equal((await ownerTasks(plantId)).length, 0);
  const all = (await raw(`select description from tasks where plant_id = $1`, [plantId])) as { description: string }[];
  assert.ok(all.every((t) => !/ביד/.test(t.description)), "nothing tells anyone to open a card by hand");
});

test("the old automatic card phase comes back only with HASH_ITEM_CARDS_AUTO=1; an agent that reads no items from Hashavshevet (no cardsFirst) is not held for cards", async () => {
  const { plantId, call } = await plant();
  const n = await issuedNote(plantId, "לקוח מתג", "AUTO-001");
  process.env.HASH_ITEM_CARDS_AUTO = "1";
  try {
    const r = await call("files", { ids: [n], items: [], cardsFirst: true, itemSort: 4 });
    assert.equal(r.phase, "cards");
    assert.deepEqual(r.newItems, ["AUTO-001"]);
    // the cards themselves, for an agent that writes them directly in dbo.Items (Add-ItemCards, 2026.11.25.2): key, name as in the file, unit, sort
    assert.deepEqual(r.cards, [{ key: "AUTO-001", name: "קופסה", unit: "יח", sort: 4 }]);
    assert.doesNotMatch((await row(n)).hash_guard, /פריט חסר/);
  } finally {
    delete process.env.HASH_ITEM_CARDS_AUTO;
  }
  const old = await call("files", { ids: [n], items: [] });
  assert.equal(
    old.notes.length,
    1,
    "an old agent gets the one file it always did",
  );
});

test("an export note (doc 135) is held in every mode with the Stock.100 reason, also after a resend, and HASH_EXPORT_SEND=1 releases it", async () => {
  delete process.env.HASH_EXPORT_SEND;
  // the customer is in dollars, as 12009 is: the rate of Bank of Israel for the day of the note (no network in the test)
  const realFetch = globalThis.fetch;
  const csv = `SERIES_CODE,FREQ,BASE_CURRENCY,COUNTER_CURRENCY,UNIT_MEASURE,DATA_TYPE,DATA_SOURCE,TIME_COLLECT,CONF_STATUS,PUB_WEBSITE,UNIT_MULT,COMMENTS,TIME_PERIOD,OBS_VALUE,RELEASE_STATUS\nRER_USD_ILS,D,USD,ILS,ILS,OF00,BOI_MRKT,V,F,Y,0,,${israelYmd()},3.11,YP\n`;
  globalThis.fetch = (async () => new Response(csv)) as typeof fetch;
  try {
    const { plantId, call } = await plant();
    const exp = await issuedNote(plantId, "לקוח יצוא מוחזק", "EXP-001", true);
    const pending = (await call("pending", {})).notes as {
      id: string;
      foreign: boolean;
    }[];
    assert.equal(pending.find((p) => p.id === exp)!.foreign, true);
    const r = await call("files", {
      ids: [exp],
      items: ["EXP-001"],
      cardsFirst: true,
    });
    assert.deepEqual(r.notes, [], "not sent");
    const held = await row(exp);
    assert.equal(held.hash_sent_at, null);
    assert.ok(held.hash_guard.includes(EXPORT_HELD));
    // a resend only puts it back in the queue: the guard still holds it
    const resent = must(await api.resendHashNote({ id: exp } as never));
    assert.equal(resent.state, "already-queued");
    assert.deepEqual(
      (
        await call("files", {
          ids: [exp],
          items: ["EXP-001"],
          cardsFirst: true,
        })
      ).notes,
      [],
    );
    process.env.HASH_EXPORT_SEND = "1";
    try {
      const out = await call("files", {
        ids: [exp],
        items: ["EXP-001"],
        cardsFirst: true,
      });
      assert.deepEqual(
        out.notes.map((x: { id: string }) => x.id),
        [exp],
      );
    } finally {
      delete process.env.HASH_EXPORT_SEND;
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("automatic cards (HASH_ITEM_CARDS_AUTO=1): a card name over 100 characters goes cut to its first 100, and once the agent wrote the card and reads it back, the note goes in the same run", async () => {
  const { plantId, call } = await plant();
  const n = await issuedNote(plantId, "לקוח כרטיס אוטומטי", "AUTO-LONG");
  await raw(`update orders set description = $1 where item_code = 'AUTO-LONG' and plant_id = $2`, ["ת".repeat(99) + "XYZ", plantId]);
  await raw(`update delivery_lines set description = $1 where delivery_id = $2`, ["ת".repeat(99) + "XYZ", n]);
  process.env.HASH_ITEM_CARDS_AUTO = "1";
  try {
    const first = await call("files", { ids: [n], items: [], cardsFirst: true });
    assert.equal(first.phase, "cards");
    assert.equal(first.cards.length, 1);
    assert.equal(first.cards[0].name, "ת".repeat(99) + "X", "the first 100 characters, as in the ITEMIN file");
    assert.equal((await row(n)).hash_sent_at, null, "the note waits for the card");
    // the agent wrote the card and read it back: the same run asks files again
    const second = await call("files", { ids: [n], items: ["AUTO-LONG"], cardsFirst: true });
    assert.equal(second.phase, "notes");
    assert.deepEqual(second.notes.map((x: { id: string }) => x.id), [n]);
    assert.ok((await row(n)).hash_sent_at);
  } finally {
    delete process.env.HASH_ITEM_CARDS_AUTO;
  }
});

test("the agent writes new item cards directly in dbo.Items in the card phase (no Masofon2 -2), reads them back, and sends the notes in the same run; version 2026.11.25.2", async () => {
  const { readFileSync } = await import("node:fs");
  const ps = readFileSync("public/hashavshevet/hash-sync.ps1", "utf8");
  // the script on the site is that version or a later one (the number only goes up: 2026.11.25.3 came with Mirror-Prm, the owner 25.11)
  const version = /\$AgentVersion = "(\d{4})\.(\d{2})\.(\d{2})\.(\d+)"/.exec(ps)!.slice(1).map(Number);
  const since = [2026, 11, 25, 2];
  const at = version.findIndex((n, i) => n !== since[i]);
  assert.ok(at < 0 || version[at]! > since[at]!, `agent ${version.join(".")} is 2026.11.25.2 or later`);
  const loop = ps.slice(ps.indexOf('while ([string]$files.phase -eq "cards"'));
  const direct = loop.indexOf("Add-ItemCards $files.cards");
  assert.ok(direct > 0, "the card phase calls Add-ItemCards");
  assert.ok(direct < loop.indexOf("Invoke-Import $phase $dir"), "before, and instead of, the Masofon2 run");
  assert.match(loop.slice(direct, loop.indexOf("Invoke-Import $phase $dir")), /Get-Have \$codes[\s\S]*Report-Stop "cards-failed"[\s\S]*Ask-Files[\s\S]*continue/);
  assert.match(ps, /function Get-ItemCardSql/);
  assert.match(ps, /begin tran;[\s\S]*rollback tran[\s\S]*commit tran;/);
  assert.match(ps, /Row "OK" "item cards"/, "-Check says whether the agent may add rows to dbo.Items");
  // the only write: insert into dbo.Items, inside the two marked blocks; nothing updates or deletes, and outside them nothing writes
  const { itemCardBlocks, withoutItemCards } = await import("./hash-agent-script.ts");
  const blocks = itemCardBlocks(ps);
  // 15.12 (the owner: "כן, לתקן כרטיסים + סוכן"): a third block, the one-time repair of empty-text barcodes (Repair-EmptyCardCodes) and its call
  assert.equal(blocks.length, 3);
  const code = blocks.join("\n").replace(/^[ \t]*#.*$/gm, "");
  const writes = [...code.matchAll(/\b(insert|update|delete|merge|truncate|drop|alter)\s+(into\s+|from\s+|table\s+)?(dbo\.\S+|@\w+)/gi)].map((m) => m[0].toLowerCase().replace(/\s+/g, " "));
  assert.deepEqual([...new Set(writes.filter((w) => !w.includes("@")))].sort(), ["insert into dbo.items", "update dbo.items"], "new rows in dbo.Items, and the barcode repair (the @ tables are the transaction's own variables)");
  // the one update: only BarCode / Localization, only from '' to NULL, by id, with the exact count or rollback; nothing else of a card changes
  const updates = [...code.matchAll(/update dbo\.Items set ([^\n]*)\n\s*where ([^\n]*)/gi)];
  assert.equal(updates.length, 1);
  assert.equal(updates[0]![1]!.trim(), "BarCode = case when BarCode = '' then null else BarCode end, Localization = case when Localization = '' then null else Localization end");
  assert.match(updates[0]![2]!, /^ID in \(\$\(\$ids -join ','\)\) and \(BarCode = '' or Localization = ''\);/);
  assert.match(ps, /if @@rowcount <> \$n begin rollback tran;/);
  assert.match(ps, /\$EmptyCodesMax = 30/);
  assert.match(ps, /if \(\$n -gt \$EmptyCodesMax\)/);
  // a new card no longer gets '' there (Hashavshevet then fails a credit invoice on "Invalid column name 'BarCode'")
  assert.match(ps, /'BarCode' = 'null'; 'Localization' = 'null'/);
  assert.doesNotMatch(ps, /'BarCode' = "''"/);
  assert.doesNotMatch(withoutItemCards(ps), /\b(insert|update|delete)\s+(into\s+)?dbo\./i);
});

test("an item code '—' (intake found no code) is a line with no item code: held with 'השלימו מק״ט', never a missing card '—' and never an alert for '—' (M00171 / M00172 / M00188)", async () => {
  delete process.env.HASH_ITEM_CARDS_AUTO;
  const { plantId, call } = await plant();
  // מ־25.11 הזמנה בלי מק״ט לא נשמרת (CTO, order-hash-checks.test.ts): כאן — שורה מהזמנה שנפתחה לפני הכלל, כמו של לקוח ב
  const n = await issuedNote(plantId, "לקוח ב בדיקה", "DASH-TMP");
  await raw(`update orders set item_code = '—' where plant_id = $1 and item_code = 'DASH-TMP'`, [plantId]);
  await raw(`update delivery_lines set item_code = '—' where delivery_id = $1`, [n]);
  const r = await call("files", { ids: [n], items: [], cardsFirst: true });
  assert.deepEqual(r.notes, []);
  const guard = (await row(n)).hash_guard;
  assert.match(guard, /שורה בלי מק״ט/);
  assert.doesNotMatch(guard, /פריט חסר בחשבשבת/);
  assert.equal((await alerts("—")).length, 0);
  process.env.HASH_ITEM_CARDS_AUTO = "1";
  try {
    const auto = await call("files", { ids: [n], items: [], cardsFirst: true });
    assert.notEqual(auto.phase, "cards", "no card is ever made for '—'");
    assert.deepEqual(auto.notes, []);
  } finally {
    delete process.env.HASH_ITEM_CARDS_AUTO;
  }
});

test("the order's answer 'no, don't open a card' (spec.hashCard = 'missing') is respected by the export: with HASH_ITEM_CARDS_AUTO=1 no card is opened for that item, its note is held with the reason in every guard mode, and a different note with an unmarked new item still gets its card", async () => {
  const { REFUSED_CARD } = await import("@/lib/mes/hash-sync.server");
  const { plantId, call } = await plant();
  const refused = await issuedNote(plantId, "לקוח לא לפתוח", "NOCARD-1", false, { hashCard: "missing" });
  const fresh = await issuedNote(plantId, "לקוח כרטיס חדש", "CARD-NEW-1");
  const reason = `${MISSING_ITEM}: NOCARD-1 — ${REFUSED_CARD}`;
  process.env.HASH_ITEM_CARDS_AUTO = "1";
  try {
    for (const mode of ["warn", "block"] as const) {
      must(await api.setHashGuardMode({ mode }));
      const r = await call("files", { ids: [refused, fresh], items: [], cardsFirst: true, itemSort: 4 });
      assert.equal(r.phase, "cards", mode);
      assert.deepEqual(r.newItems, ["CARD-NEW-1"], `only the unmarked new item gets a card (${mode})`);
      assert.deepEqual(r.cards.map((c: { key: string }) => c.key), ["CARD-NEW-1"]);
      const g = r.guard.find((x: { id: string }) => x.id === refused);
      assert.equal(g.stopped, true, mode);
      assert.ok(g.hard.includes(reason), g.hard.join(" | "));
      assert.match((await row(refused)).hash_guard, /פריט חסר בחשבשבת: NOCARD-1 — סומן בהזמנה: לא לפתוח כרטיס/);
      assert.equal((await row(refused)).hash_sent_at, null);
    }
    // the agent wrote CARD-NEW-1 and reads it back: that note goes, the marked one still waits and still opens nothing
    const second = await call("files", { ids: [refused, fresh], items: ["CARD-NEW-1"], cardsFirst: true });
    assert.equal(second.phase, "notes");
    assert.deepEqual(second.notes.map((x: { id: string }) => x.id), [fresh]);
    assert.deepEqual(second.newItems, []);
    assert.equal((await row(refused)).hash_sent_at, null);
    // one alert for the held code (its code, not the reason text)
    assert.equal((await alerts("NOCARD-1")).length, 1);
    // a card opened by hand in Hashavshevet: the note goes, as any other
    const byHand = await call("files", { ids: [refused], items: ["NOCARD-1"], cardsFirst: true });
    assert.deepEqual(byHand.notes.map((x: { id: string }) => x.id), [refused]);
  } finally {
    delete process.env.HASH_ITEM_CARDS_AUTO;
  }
});

test("without automatic cards the marked note is held with the same reason, and 'open' or no mark behaves as before; the mark never changes a byte of the file", async () => {
  delete process.env.HASH_ITEM_CARDS_AUTO;
  const { REFUSED_CARD } = await import("@/lib/mes/hash-sync.server");
  const { hashLinesFor } = await import("@/lib/mes/api/delivery");
  const { buildHashMove } = await import("@/lib/mes/hashavshevet");
  const { getSql } = await import("@/lib/db");
  const { plantId, call } = await plant();
  const refused = await issuedNote(plantId, "לקוח לא לפתוח 2", "NOCARD-2", false, { hashCard: "missing" });
  const open = await issuedNote(plantId, "לקוח לפתוח", "OPEN-2", false, { hashCard: "open" });
  const r = await call("files", { ids: [refused, open], items: [], cardsFirst: true });
  assert.ok(r.guard.find((x: { id: string }) => x.id === refused).hard.includes(`${MISSING_ITEM}: NOCARD-2 — ${REFUSED_CARD}`));
  // "open" without automatic cards: as today — held as a missing item, no reason about the order's answer
  const g = r.guard.find((x: { id: string }) => x.id === open);
  assert.ok(g.hard.includes(`${MISSING_ITEM}: OPEN-2`), g.hard.join(" | "));
  // legacy agent (no cardsFirst): the marked note is held, the other goes, and ITEMIN never carries the marked item
  const legacy = await call("files", { ids: [refused, open], items: [] });
  assert.deepEqual(legacy.notes.map((x: { id: string }) => x.id), [open]);
  assert.ok(!legacy.newItems.includes("NOCARD-2"));
  // the mark rides on the line, and the file is the same with or without it
  const lines = await hashLinesFor(await getSql(), plantId, refused);
  assert.equal(lines[0]!.hashCard, "missing");
  const iso = "2026-11-25T10:00:00Z";
  assert.deepEqual(buildHashMove(lines, iso), buildHashMove(lines.map(({ hashCard: _drop, ...l }) => l), iso));
  const plain = await hashLinesFor(await getSql(), plantId, (await issuedNote(plantId, "לקוח רגיל", "PLAIN-2")));
  assert.equal("hashCard" in plain[0]!, false, "no mark, no field");
});
