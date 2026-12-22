// קליטה אוטומטית לחשבשבת (בעלים 30.10.2026: "אני מעוניין במערכת אוטומטית - ללא לחיצה על הייבוא" — "APPROVED"; "לקוחות בין
// 10000-19999 — תבדוק מספר אחרון בחשבשבת ותוסיף"; "החשבשבת צריכה לקלוט לקוחות חדשים \ פריטים חדשים"): הסקריפט בשרת חשבשבת
// מול /api/hash-sync — מפתח, מצב בדיקה (dry) שלא משנה כלום, מצב קליטה (live) שמקצה מפתח ללקוח חדש ושומר אותו, קבצי
// HESHIN / ITEMIN / IMOVEIN, ודיווח מה נקלט ומה נכשל.
import { existsSync, readFileSync as readFileSyncTop } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
// הכתיבה היחידה של הסוכן (כרטיסי פריט ב־dbo.Items, the owner 25.11) מסומנת בקובץ; הבדיקות כאן על כל השאר
import { withoutItemCards } from "./hash-agent-script.ts";
// תעודת יצוא מוחזקת מאז CTO 25.11 (hash-missing-item.test.ts); הבדיקות כאן בודקות את הקובץ שלה כשהיא משוחררת
process.env.HASH_EXPORT_SEND = "1";

// קריאת קובץ ממשק (base64 של Windows-1255): אותיות עבריות 0xE0–0xFA, השאר ASCII
function decode1255(base64: string): string {
  return [...Buffer.from(base64, "base64")].map((b) => (b >= 0xe0 && b <= 0xfa ? String.fromCharCode(0x5d0 + b - 0xe0) : String.fromCharCode(b))).join("");
}

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("automatic import to Hashavshevet: a token for the server script (owner only); dry builds the files and changes nothing; live gives a new customer the next key after the last one used, saves it on the card, sends only missing items, marks the notes sent; the report marks imported / failed; back to waiting clears it", async () => {
  const uid = `hs-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל קליטה אוטומטית" }));
  const { handleHashSync } = await import("@/lib/mes/hash-sync.server");
  const call = async (action: string, body: unknown, token: string) => {
    const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };

  // no token / a wrong one
  assert.equal((await call("hello", {}, "nhs_" + "0".repeat(48))).status, 401);
  // a sales manager can't create the key
  const sales = `hs-s-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'מוכר', $2, true)`, [sales, `${sales}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'מוכר', 'manager', 'sales')`, [sales, p.plantId]);
  asUser(sales);
  assert.equal((await api.createHashToken()).ok, false);
  asUser(uid);
  const { token } = must(await api.createHashToken());
  assert.match(token, /^nhs_[0-9a-f]{48}$/);
  assert.deepEqual((await call("hello", { computer: "MAIN_SERVER" }, token)).body, { mode: "dry" }, "a new key starts in dry");
  const status = must(await api.hashSyncStatus());
  assert.deepEqual([status.connected, status.mode, status.computer], [true, "dry", "MAIN_SERVER"]);

  // two notes: a known customer (10434 on the card) and a new one (no card number, not in Hashavshevet)
  const a = (await raw(`select id, customer, item_code from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as { id: string; customer: string; item_code: string };
  const b = (await raw(`select id, item_code from orders where plant_id = $1 and job_no = '241107'`, [p.plantId]))[0] as { id: string; item_code: string };
  const fresh = 'לקוח חדש לחשבשבת בע"מ';
  await raw(`update orders set customer = $1 where id = $2`, [fresh, b.id]);
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, '10434') on conflict (plant_id, name) do update set customer_no = '10434'`, [crypto.randomUUID(), p.plantId, a.customer]);
  await raw(`insert into customers (id, plant_id, name, customer_no, phone, city, tax_id, hash_agent_no) values ($1, $2, $3, '', '04-7777777', 'חיפה', '515555555', 10) on conflict (plant_id, name) do nothing`, [crypto.randomUUID(), p.plantId, fresh]);
  const n1 = must(await api.createDelivery({ lines: [{ orderId: a.id, qty: 100 }] }));
  must(await api.issueDelivery(n1.id));
  const n2 = must(await api.createDelivery({ lines: [{ orderId: b.id, qty: 50 }] }));
  must(await api.issueDelivery(n2.id));

  const pending = (await call("pending", {}, token)).body;
  const mine = (pending.notes as { id: string; customer: string; customerNo: string; items: { code: string }[] }[]).filter((n) => [n1.id, n2.id].includes(n.id));
  assert.deepEqual(mine.map((n) => `${n.customer}:${n.customerNo || "—"}`).sort(), [`${a.customer}:10434`, `${fresh}:—`].sort());

  // what the script found in Hashavshevet: keys used up to 11744; item A exists there
  const ask = { ids: [n1.id, n2.id], usedKeys: ["10101", "11744", "10434"], items: [a.item_code], itemSort: 300 };
  const dry = (await call("files", ask, token)).body;
  assert.deepEqual(dry.newAccounts, [{ name: fresh, key: "11745" }], "the next key after the last one used");
  assert.deepEqual(dry.newItems, a.item_code === b.item_code ? [] : [b.item_code], "only the item Hashavshevet does not have");
  const heshin = decode1255(dry.files.heshin.dat);
  assert.match(heshin, /^11745\s+לקוח חדש לחשבשבת/);
  assert.match(heshin, /חיפה/);
  const imovein = decode1255(dry.files.imovein.doc);
  assert.match(imovein, /^10434 /m);
  assert.match(imovein, /^11745 /m, "the new customer's lines carry the new key");
  assert.equal(((await raw(`select customer_no from customers where plant_id = $1 and name = $2`, [p.plantId, fresh]))[0] as { customer_no: string }).customer_no, "", "dry — nothing saved");
  assert.equal(((await raw(`select count(*)::int as n from deliveries where id in ($1, $2) and hash_sent_at is not null`, [n1.id, n2.id]))[0] as { n: number }).n, 0, "dry — nothing marked");

  // live
  must(await api.setHashSyncMode({ mode: "live" }));
  const live = (await call("files", ask, token)).body;
  assert.equal(live.mode, "live");
  assert.equal(((await raw(`select customer_no from customers where plant_id = $1 and name = $2`, [p.plantId, fresh]))[0] as { customer_no: string }).customer_no, "11745", "the key is kept on the card");
  const marked = (await raw(`select id, hash_status, hash_batch from deliveries where id in ($1, $2)`, [n1.id, n2.id])) as { id: string; hash_status: string; hash_batch: string }[];
  assert.ok(marked.every((m) => m.hash_status === "sent" && m.hash_batch === live.batch), "both sent, one batch");
  assert.equal(((await call("pending", {}, token)).body.notes as { id: string }[]).filter((n) => [n1.id, n2.id].includes(n.id)).length, 0, "not waiting any more");
  // next run: the new customer already has its key — never a second one
  const again = (await call("files", { ...ask, ids: [] }, token)).body;
  assert.deepEqual(again.newAccounts, []);

  // the script reports what Hashavshevet made
  const report = (await call("report", { batch: live.batch, results: [{ id: n1.id, stockId: 98700, documentId: 4 }, { id: n2.id, error: "פריט לא קיים" }] }, token)).body;
  assert.deepEqual([report.imported, report.failed], [1, 1]);
  const view = must(await api.listHashExport());
  const s1 = view.sent.find((r) => r.id === n1.id)!;
  const s2 = view.sent.find((r) => r.id === n2.id)!;
  assert.deepEqual([s1.hashStatus, s1.hashDocId, s1.hashDocType], ["imported", 98700, 4]);
  assert.deepEqual([s2.hashStatus, s2.hashError], ["failed", "פריט לא קיים"]);
  assert.equal(must(await api.hashSyncStatus()).lastReport?.imported, 1);
  // back to waiting (after fixing in Hashavshevet) clears the automatic status, and it goes again
  must(await api.markHashSent({ ids: [n2.id], sent: false }));
  const back = (await raw(`select hash_status, hash_error, hash_sent_at from deliveries where id = $1`, [n2.id]))[0] as { hash_status: string; hash_error: string; hash_sent_at: string | null };
  assert.deepEqual([back.hash_status, back.hash_error, back.hash_sent_at], ["", "", null]);

  // off: the script gets nothing
  must(await api.setHashSyncMode({ mode: "off" }));
  assert.deepEqual((await call("files", ask, token)).body, { mode: "off", skipped: true });
});

// מה שבנק ישראל מחזיר (מספרים אמיתיים): ימי עסקים בלבד, 17–18.10.2026 סוף שבוע
const BOI_CSV = `SERIES_CODE,FREQ,BASE_CURRENCY,COUNTER_CURRENCY,UNIT_MEASURE,DATA_TYPE,DATA_SOURCE,TIME_COLLECT,CONF_STATUS,PUB_WEBSITE,UNIT_MULT,COMMENTS,TIME_PERIOD,OBS_VALUE,RELEASE_STATUS
RER_USD_ILS,D,USD,ILS,ILS,OF00,BOI_MRKT,V,F,Y,0,,2026-10-16,3.089,YP
RER_USD_ILS,D,USD,ILS,ILS,OF00,BOI_MRKT,V,F,Y,0,,2026-10-19,3.11,YP
RER_USD_ILS,D,USD,ILS,ILS,OF00,BOI_MRKT,V,F,Y,0,,2026-10-20,3.106,YP
RER_USD_ILS,D,USD,ILS,ILS,OF00,BOI_MRKT,V,F,Y,0,,2026-10-21,3.091,YP
`;

test("every note keeps GOLD FLOW's number (owner 2.11: 'משדרים רגיל תעודת סוכן ותעודת ייצוא סוכן', 'הסוכן במקרה הזה הוא GOLD FLOW'): a local note is code 21, a foreign customer's note code 135, in the order's currency with the Bank of Israel rate of the note's day at price 0 (Masofon2 refuses an export document in the leading currency, Stock.023, 25.11), the rate recorded ('מול בנק ישראל'), also on an old job with no mark on the order; one kind to a file, the other goes next, at once; no rate: it waits; the item's spelling in Hashavshevet is used", async () => {
  const realFetch = globalThis.fetch;
  const boiCalls: string[] = [];
  let boiUp = false;
  globalThis.fetch = (async (url: string | URL) => {
    boiCalls.push(String(url));
    return boiUp ? new Response(BOI_CSV) : new Response("down", { status: 503 });
  }) as typeof fetch;
  try {
    await notesAsAgentDocuments(boiCalls, () => {
      boiUp = true;
    });
  } finally {
    globalThis.fetch = realFetch;
  }
});

async function notesAsAgentDocuments(boiCalls: string[], boiComesBack: () => void) {
  const uid = `ha-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל תעודות סוכן" }));
  const { handleHashSync } = await import("@/lib/mes/hash-sync.server");
  const { hashSyncWanted } = await import("@/lib/mes/hash-sync-flag");
  const { hashDocNumber } = await import("@/lib/mes/hashavshevet");
  const { token } = must(await api.createHashToken());
  const call = async (action: string, body: unknown) => {
    const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  const local = (await raw(`select id, customer from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as { id: string; customer: string };
  const old = (await raw(`select id, spec from orders where plant_id = $1 and job_no = '241107'`, [p.plantId]))[0] as { id: string; spec: string };
  const abroad = "לקוח מחו״ל בדיקה";
  // פקע מהמערכת הישנה: בהזמנה אין סימון חו״ל. מה שקובע הוא כרטיס הלקוח
  const oldSpec = JSON.parse(old.spec || "{}");
  delete oldSpec.foreign;
  delete oldSpec.currency;
  await raw(`update orders set customer = $1, item_code = '254866-524191', spec = $2 where id = $3`, [abroad, JSON.stringify({ ...oldSpec, unitPrice: 0.0872 }), old.id]);
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, '10434') on conflict (plant_id, name) do update set customer_no = '10434'`, [crypto.randomUUID(), p.plantId, local.customer]);
  await raw(`insert into customers (id, plant_id, name, customer_no, foreign_customer, currency, hs_code) values ($1, $2, $3, '12009', true, 'USD', '4819')`, [crypto.randomUUID(), p.plantId, abroad]);
  const away = must(await api.createDelivery({ lines: [{ orderId: old.id, qty: 50 }] }));
  must(await api.issueDelivery(away.id));
  await raw(`update deliveries set doc_date = '2026-10-20' where id = $1`, [away.id]);
  const here = must(await api.createDelivery({ lines: [{ orderId: local.id, qty: 100 }] }));
  must(await api.issueDelivery(here.id));
  await raw(`update deliveries set doc_date = '2026-10-21' where id = $1`, [here.id]);

  const waiting = (await call("pending", {})).notes as { id: string; foreign: boolean; currency: string; date: string }[];
  const awayWaiting = waiting.find((n) => n.id === away.id)!;
  assert.deepEqual([awayWaiting.foreign, awayWaiting.currency, awayWaiting.date], [true, "USD", "2026-10-20"]);
  assert.equal(waiting.find((n) => n.id === here.id)?.foreign, false);

  const read = (files: Record<string, any>) => {
    const prm = (files.files.imovein.prm as string).split("\r\n");
    const row = decode1255(files.files.imovein.doc).split("\r\n")[0]!;
    return (n: number) => {
      const [from, to] = prm[n - 1]!.split(/\s+/).map(Number) as [number, number];
      return from ? row.slice(from - 1, to) : null;
    };
  };

  // the Bank of Israel doesn't answer: no invented rate, the note waits and the screen says why, the local note isn't held up
  const noRate = await call("files", { items: ["254866-524191"] });
  assert.deepEqual(noRate.notes.map((n: { id: string }) => n.id), [here.id]);
  const { doc_no: heldNo } = (await raw(`select doc_no from deliveries where id = $1`, [away.id]))[0] as { doc_no: string };
  const held = must(await api.hashSyncStatus()).lastError;
  assert.match(held, /אין שער מבנק ישראל ל־USD/);
  assert.ok(held.includes(heldNo), "which note waits");
  assert.equal(boiCalls.length, 1, "one question to the bank");
  assert.match(boiCalls[0]!, /RER_USD_ILS\?startperiod=2026-10-06&endperiod=2026-10-20&format=csv/, "up to the note's day, two weeks back for holidays");

  // the older note decides the kind: one PRM to a file, and a foreign note has more fields
  boiComesBack();
  const ask = { items: ["IM#254866/524191"], itemKeys: { "254866-524191": "IM#254866/524191" } };
  const dry = await call("files", ask);
  assert.deepEqual(dry.notes.map((n: { id: string }) => n.id), [away.id], "only the foreign note in this file");
  assert.deepEqual(dry.newItems, [], "the item Hashavshevet already has under its own spelling");
  const f = read(dry);
  const { doc_no: awayNo } = (await raw(`select doc_no from deliveries where id = $1`, [away.id]))[0] as { doc_no: string };
  assert.equal(Number(f(3)), hashDocNumber(awayNo), "GOLD FLOW's number");
  assert.equal(f(4), "135", "תעודת משלוח יצוא סוכן: three characters");
  assert.equal(f(18)!.trim(), "0.00", "no VAT");
  // the order's currency, never the leading one (Stock.023, 26/P00005 25.11 19:55:40); the Stock.100 before it came from an old PRM in the interfaces folder (#208)
  assert.deepEqual([f(20)!.trim(), f(25)!.trim()], ["$", "$"], "the order's currency on the document and on the line");
  assert.ok(Number(f(21)) > 0 && f(21) === f(27), "the Bank of Israel rate on the document and on the line");
  assert.deepEqual([f(73)!.trim(), Number(f(78))], ['ש"ח', Number(f(21))], "revaluation in shekels at the same rate, as on the former IT person's export documents");
  assert.equal(f(22)!.trim(), "IM#254866/524191");
  assert.deepEqual([f(24), f(26)], ["     0.000", null], "price 0 (the owner 24.11 23:31), no discount field");

  // live: the foreign note goes, and the local one doesn't wait for the hourly run
  must(await api.setHashSyncMode({ mode: "live" }));
  await call("pending", {});
  assert.equal(await hashSyncWanted(p.plantId), false, "taken");
  const first = await call("files", ask);
  assert.deepEqual(first.notes.map((n: { id: string }) => n.id), [away.id]);
  assert.equal(await hashSyncWanted(p.plantId), true, "the other kind asks for another run");
  const told = (await raw(`select detail from delivery_events where delivery_id = $1 and action = 'חשבשבת'`, [away.id])) as { detail: string }[];
  assert.ok(told.some((e) => e.detail.includes("שער 3.106 מבנק ישראל (20/10/2026)")), "the note still records the Bank of Israel rate of its day");
  await call("pending", {});
  boiCalls.length = 0;
  const second = await call("files", ask);
  assert.deepEqual(second.notes.map((n: { id: string }) => n.id), [here.id]);
  assert.equal(boiCalls.length, 0, "only local notes: the bank isn't asked, so it can't hold them up");
  const l = read(second);
  assert.equal(l(4), "21", "ת.מ. סוכן: two characters, as always");
  assert.equal(l(18)!.trim(), "18.00");
  assert.deepEqual([l(20)!.trim(), l(21), l(27), l(73), l(78)], ['ש"ח', null, null, null, null], "a local note has none of the rate fields");
  assert.equal(await hashSyncWanted(p.plantId), false, "nothing left");

  const report = await call("report", { batch: first.batch, results: [{ id: away.id, stockId: 98810, documentId: 135 }] });
  assert.equal(report.imported, 1);
  assert.equal(must(await api.listHashExport()).sent.find((r) => r.id === away.id)?.hashDocType, 135);
}

test("the Bank of Israel rate of a day: the last one published by that day, so a weekend or a holiday takes the business day before; before any rate, or an answer that isn't rates: none", async () => {
  const { boiRateUrl, parseBoiRates, rateOn } = await import("@/lib/mes/rules/boi-rate");
  const rates = parseBoiRates(BOI_CSV);
  assert.deepEqual(rates[0], { date: "2026-10-16", rate: 3.089 });
  assert.equal(rateOn(rates, "2026-10-19")?.rate, 3.11);
  assert.deepEqual(rateOn(rates, "2026-10-18"), { date: "2026-10-16", rate: 3.089 }, "Sunday: Friday's");
  assert.equal(rateOn(rates, "2026-10-15"), null);
  assert.deepEqual(parseBoiRates("<html>blocked</html>"), []);
  assert.deepEqual(parseBoiRates("TIME_PERIOD,OBS_VALUE\n2026-10-16,\n2026-10-19,0\n2026-10-20,3.106"), [{ date: "2026-10-20", rate: 3.106 }], "a day with no value isn't a rate");
  assert.match(boiRateUrl("EUR", "2026-10-06", "2026-10-20"), /^https:\/\/edge\.boi\.gov\.il\/.*RER_EUR_ILS\?startperiod=2026-10-06&endperiod=2026-10-20&format=csv$/);
});

test("a shekel note with a long price (hotfix 23.11; the owner 25.11): the price gets every digit row 24 takes, and there is no discount field at all, so every record is the 854-character layout that was always taken", async () => {
  const { buildHashMove } = await import("@/lib/mes/hashavshevet");
  const base = { customerKey: "1234", customerName: "לקוח", address: "", city: "", phone: "", email: "", contact: "", docNo: 2600001, orderRef: 0, customerOrder: "", date: "2026-11-10", details: "", itemCode: "IT-1", altKey: "", itemName: "פריט", qty: 11028, price: 5144.56 / 11028, jobNo: "1", lineNo: 1 };
  const rows = (f: { doc: string; prm: string }) => {
    const prm = f.prm.trim().split("\r\n");
    return f.doc.trim().split("\r\n").map((line) => (row: number) => {
      const [from, to] = prm[row - 1]!.trim().split(/\s+/).map(Number);
      return from ? line.slice(from - 1, to).trim() : null;
    });
  };
  const long = buildHashMove([base], "2026-11-10");
  const [one] = rows(long);
  assert.equal(one!(24), "0.46649982", "5144.56 / 11028 to the 8th decimal the field takes (until 25.11: 0.466)");
  assert.equal(one!(26), null, "no discount field on a shekel note");
  assert.equal(long.prm.split("\r\n")[25], "0  0");
  assert.equal(one!(18), "18.00", "VAT stays");
  assert.equal(one!(27), null, "no rate field on a shekel note");
  // מחיר ארוך בשורה אחת: אותו רוחב בכל שורות הקובץ, אותו PRM כמו קובץ בלי מחיר ארוך
  const mixed = buildHashMove([{ ...base, price: 0.25, itemCode: "IT-2" }, base], "2026-11-10");
  const [a, b] = rows(mixed);
  assert.deepEqual([a!(22), a!(24), a!(26)], ["IT-2", "0.250", null]);
  assert.deepEqual([b!(22), b!(24), b!(26)], ["IT-1", "0.46649982", null]);
  const plain = buildHashMove([{ ...base, price: 0.25 }, { ...base, price: 2.456 }], "2026-11-10");
  assert.equal(mixed.prm, plain.prm, "the layout never depends on the price");
  assert.equal(new Set(mixed.doc.split("\r\n").filter(Boolean).map((l) => l.length)).size, 1, "one width");
  assert.equal(mixed.doc.split("\r\n")[0]!.length, 854);
});

test("plainPrice is a plain decimal (no exponent) for the price text; priceFitsRow24 tells whether the exact price fits 10 characters — an export note's file carries price 0 since the owner 24.11; a shekel note keeps 3 decimals", async () => {
  const { plainPrice, priceFitsRow24 } = await import("@/lib/mes/hashavshevet");
  assert.equal(plainPrice(7.3), "7.3");
  assert.equal(plainPrice(0.0872), "0.0872");
  assert.equal(plainPrice(0), "0");
  assert.equal(plainPrice(1e-7), "0.0000001", "no exponent");
  assert.equal(plainPrice(1.5e-7), "0.00000015");
  assert.equal(plainPrice(1e21), "1000000000000000000000");
  assert.equal(plainPrice(2.5e20), "250000000000000000000");
  assert.equal(plainPrice(-4.5), "4.5");
  assert.equal(priceFitsRow24(1234.56789), true, "10 characters");
  assert.equal(priceFitsRow24(1234.567891), false, "11 characters");
  assert.equal(priceFitsRow24(1.5e-8), false, "0.000000015 is 11 characters");
});

test("a file never mixes the kinds: a foreign note has its own layout (135, three characters) and there is one PRM to a file", async () => {
  const { buildHashMove } = await import("@/lib/mes/hashavshevet");
  const base = { customerKey: "1", customerName: "x", address: "", city: "", phone: "", email: "", contact: "", docNo: 7, orderRef: 0, customerOrder: "", date: "2026-11-02", details: "", itemCode: "A", altKey: "", itemName: "x", qty: 1, price: 1, jobNo: "1", lineNo: 1 };
  assert.throws(() => buildHashMove([base, { ...base, currency: "USD" }], "2026-11-02"), /לא באותו קובץ/);
  assert.throws(() => buildHashMove([{ ...base, foreign: true }, base], "2026-11-02"), /לא באותו קובץ/);
  // a missing rate is never written as 1: the field stays empty, and the guard holds such a note in every mode (hash-guard, hard)
  const noRate = buildHashMove([{ ...base, currency: "USD" }], "2026-11-02");
  const [r27a, r27b] = noRate.prm.split("\r\n")[26]!.split(" ").map(Number) as [number, number];
  assert.equal(noRate.doc.slice(r27a - 1, r27b), " ".repeat(10), "row 27 (the line rate) is in the file, empty");
  const shekels = buildHashMove([{ ...base, foreign: true, currency: "ILS" }], "2026-11-02");
  const at = (row: number) => {
    const [a, b] = shekels.prm.split("\r\n")[row - 1]!.split(" ").map(Number) as [number, number];
    return shekels.doc.slice(a - 1, b).trim();
  };
  // a foreign customer paying in shekels can't go as an export note (Stock.023): the guard holds it (hash-guard); the file would carry ש"ח and no rate
  assert.deepEqual([at(4), at(18), at(20), at(24), at(25), at(27)], ["135", "0.00", 'ש"ח', "0.000", 'ש"ח', ""], "what the file would be");
});

test("the server script (hash-sync.ps1) only reads Hashavshevet: every query is a SELECT, nothing is written to SQL; the token comes from the config file the owner fills; BOM for PowerShell 5.1", async () => {
  const { readFileSync } = await import("node:fs");
  const script = withoutItemCards(readFileSync("public/hashavshevet/hash-sync.ps1", "utf8"));
  assert.equal(script.charCodeAt(0), 0xfeff, "BOM");
  const queries = [...script.matchAll(/Query\s+"([^"]+)"/g)].map((m) => m[1]!);
  assert.ok(queries.length >= 5, `queries found: ${queries.length}`);
  for (const q of queries) assert.match(q, /^select\s/i, q);
  assert.doesNotMatch(script, /\b(insert\s+into|update\s+dbo|delete\s+from|drop\s+table|truncate|exec\s+sp_|ExecuteNonQuery)\b/i, "no writing SQL");
  assert.match(script, /ConfigFile/);
  assert.doesNotMatch(script, /nhs_[0-9a-f]{48}/, "no token written in the script");
  for (const action of ["hello", "pending", "files", "report"]) assert.match(script, new RegExp(`Call "${action}"`), action);
  // תעודות סוכן (2.11): הדיווח מוצא גם את תעודת היצוא, והמחיר גם מהזמנת יצוא. מסמך במאגר הזמני (Status 0) לא נחשב לא כאן ולא כאן
  assert.match(script, /DocumentID in \(4, 10, 119, 135\) and isnull\(Status, 1\) <> 0/);
  assert.match(script, /s\.DocumentID in \(6, 36\) and isnull\(s\.Status, 1\) <> 0/);
  assert.match(script, /"IM#" \+ \(\$c -replace '-', '\/'\)/, "the item's spelling in Hashavshevet");
  // since 13.12 (P00014) Ask-Files sends a copy of itemKeys with the export order's items on top (hash-export-link.test.ts)
  assert.match(script, /itemKeys = \$keys/);
  assert.match(script, /\$keys\[\$k\] = \$itemKeys\[\$k\]/);
  // השער מבנק ישראל, באתר. לא מתעודה קודמת: כשגיל מפסיק להוציא תעודות כאלה, הוא היה נשאר אותו שער לתמיד
  assert.doesNotMatch(script, /MainRate|\$rates/);
});

test("the setup script (hash-sync-setup.ps1, owner 1.11 'אתה תבצע הכל'): no SQL at all; the key is pasted by the owner (Read-Host) and checked — 'nhs-' or 48 hex characters accepted when Shift is lost — never written in the script; the config is for administrators only; a scheduled task every hour without a password (S4U) — an issued note starts it right away; BOM", async () => {
  const { readFileSync } = await import("node:fs");
  const setup = readFileSync("public/hashavshevet/hash-sync-setup.ps1", "utf8");
  assert.equal(setup.charCodeAt(0), 0xfeff, "BOM");
  assert.doesNotMatch(setup, /SqlConnection|select\s|insert\s|update\s|delete\s/i, "no SQL");
  assert.doesNotMatch(setup, /nhs_[0-9a-f]{48}/, "no token in the script");
  assert.match(setup, /Read-Host "הדבק את מפתח החיבור/);
  // the paired key (hash-query install, 1.11) is reused — a new key would replace it and stop the reports agent
  assert.ok(setup.indexOf("if ($existing -match") > 0 && setup.indexOf("if ($existing -match") < setup.indexOf("Read-Host \"הדבק"), "the existing key is used before any prompt");
  assert.match(setup, /\^nhs\[_\\-=\]\?/, "accepts nhs- when Shift is lost");
  assert.match(setup, /icacls .*S-1-5-32-544:F.*S-1-5-18:F/, "administrators and SYSTEM only");
  assert.match(setup, /LogonType S4U/);
  assert.match(setup, /-RepetitionInterval \(New-TimeSpan -Hours 1\)/);
  assert.match(readFileSync("public/hashavshevet/hash-sync.ps1", "utf8"), /SecurityProtocolType\]::Tls12/, "TLS 1.2 to the site");
});

test("a line without a price — a job from the old system (owner 1.11, M00008/26: 52324, Hashavshevet has 2.45) — takes the price of the Hashavshevet order with the same customer order: pending asks for it, the file carries it, live notes it on the delivery note", async () => {
  const uid = `hp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מחיר מחשבשבת" }));
  const { handleHashSync } = await import("@/lib/mes/hash-sync.server");
  const call = async (action: string, body: unknown, token: string) => {
    const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  const { token } = must(await api.createHashToken());
  const o = (await raw(`select id, customer, item_code, spec from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as { id: string; customer: string; item_code: string; spec: string };
  const spec = JSON.parse(o.spec || "{}");
  delete spec.unitPrice;
  await raw(`update orders set spec = $1, order_no = '73/050939' where id = $2`, [JSON.stringify(spec), o.id]);
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, '11310') on conflict (plant_id, name) do update set customer_no = '11310'`, [crypto.randomUUID(), p.plantId, o.customer]);
  const note = must(await api.createDelivery({ lines: [{ orderId: o.id, qty: 1080 }] }));
  must(await api.issueDelivery(note.id));

  const mine = ((await call("pending", {}, token)).notes as { id: string; items: { code: string; order: string; needsPrice: boolean }[] }[]).find((n) => n.id === note.id)!;
  assert.deepEqual(mine.items.map((i) => [i.code, i.order, i.needsPrice]), [[o.item_code, "73/050939", true]], "the script is asked for the price");
  const lineOf = (doc: string) => decode1255(doc).split(/\r?\n/).find((l) => l.startsWith("11310 "))!;
  const without = await call("files", { ids: [note.id], items: [o.item_code] }, token);
  // שדות צמודים: כמות (10), מחיר (10), מטבע — "  1080.000     0.000ש"ח"
  assert.match(lineOf(without.files.imovein.doc), /1080\.000\s+0\.000ש/, "no price found — 0 as before");
  const ask = { ids: [note.id], items: [o.item_code], prices: [{ order: "73/050939", code: o.item_code, price: 2.45 }] };
  const dry = await call("files", ask, token);
  assert.match(lineOf(dry.files.imovein.doc), /1080\.000\s+2\.450ש/, "the Hashavshevet order's price");
  must(await api.setHashSyncMode({ mode: "live" }));
  await call("files", ask, token);
  const texts = ((await raw(`select detail from delivery_events where delivery_id = $1`, [note.id])) as { detail: string }[]).map((e) => e.detail).join(" | ");
  assert.match(texts, /מחיר מההזמנה בחשבשבת — .*2\.45 \(הזמנה 73\/050939\)/, texts);
});

test("on demand (owner 1.11: 'בכל פעם שמופקת תעודה, נוצר שידור' · 'כל הבקשות למיניהן צריכות להגיע יחד בבקשה אחת'): an issued note raises a flag, the reports agent's usual call (hash-query next) carries sync: true, hash-sync taking the waiting notes lowers it; back to waiting and switching the mode raise it again; the agent starts the hash-sync task, which runs hourly only as a backup", async () => {
  const uid = `hd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל שידור על פי דרישה" }));
  const { handleHashSync } = await import("@/lib/mes/hash-sync.server");
  const { handleHashQuery } = await import("@/lib/mes/hash-query.server");
  const { token } = must(await api.createHashToken());
  const post = (url: string, body: unknown) => new Request(url, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const sync = async () => ((await (await handleHashQuery(post("http://t/api/hash-query/next", { computer: "MAIN_SERVER", version: "1.1.0" }), "next")).json()) as { sync?: boolean }).sync;
  const take = async () => (await (await handleHashSync(post("http://t/api/hash-sync/pending", {}), "pending")).json()) as { notes: { id: string }[] };

  assert.equal(await sync(), false, "nothing issued — no run");
  const o = (await raw(`select id from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as { id: string };
  const note = must(await api.createDelivery({ lines: [{ orderId: o.id, qty: 10 }] }));
  assert.equal(await sync(), false, "a draft is not sent");
  must(await api.issueDelivery(note.id));
  assert.equal(await sync(), true, "issued — the agent starts hash-sync in the same call");
  assert.equal(await sync(), true, "until hash-sync takes it");
  assert.ok((await take()).notes.some((n) => n.id === note.id));
  assert.equal(await sync(), false, "taken — no second run");

  must(await api.setHashSyncMode({ mode: "live" }));
  assert.equal(await sync(), true, "the mode switched — run now");
  await take();
  must(await api.markHashSent({ ids: [note.id], sent: true }));
  assert.equal(await sync(), false, "marked sent by hand — nothing to send");
  must(await api.markHashSent({ ids: [note.id], sent: false }));
  assert.equal(await sync(), true, "back to waiting — goes again");

  const { readFileSync } = await import("node:fs");
  const agent = readFileSync("public/hashavshevet/hash-query.ps1", "utf8");
  assert.match(agent, /\$SyncEvery = 60\r?\n/, "at most once a minute");
  assert.match(agent, /\$left = if \(\$syncClock\) \{ \$SyncEvery - \$syncClock\.Elapsed\.TotalSeconds \} else \{ 0 \}/, "by a stopwatch, not the computer's clock");
  assert.match(agent, /Start-ScheduledTask -TaskName "GOLD FLOW hash-sync"/);
  const script = readFileSync("public/hashavshevet/hash-sync.ps1", "utf8");
  assert.match(script, /Repetition\.Interval -eq "PT10M"[\s\S]{0,120}Repetition\.Interval = "PT1H"/, "a task installed every 10 minutes moves to hourly by itself");
});

test("nothing in the open import folder runs or steers the agent (3.11): the share is open to every login on the server, and the agent runs as an administrator", () => {
  const script = readFileSyncTop("public/hashavshevet/hash-sync.ps1", "utf8");
  assert.match(script, /\$ImportBat = \(Join-Path \$env:ProgramData "GoldFlow\\gold-flow-import\.bat"\)/, "the run file sits with the key, not in the share");
  assert.match(script, /\$StateFile = Join-Path \$env:ProgramData "GoldFlow\\waiting\.json"/, "so does the state that the report trusts");
  assert.doesNotMatch(script, /rep\\goldflow\\[^"\r\n]*\.(bat|cmd|ps1|vbs)/i, "no program path inside the import folder");
  assert.doesNotMatch(script, /Join-Path \$ImportDir "waiting/, "a state file dropped in the folder is never read");
  // what is still written there is the interface files, which Hashavshevet reads as data
  const written = [...script.matchAll(/Join-Path \$(?:ImportDir|dir) ([^\r\n)]+)/g)].map((m) => m[1]!.trim());
  // done / failed: where a taken file is archived by its outcome (data only, nothing there is ever run)
  assert.deepEqual(written.filter((w) => !/IMOVEIN\.DOC|"dry"|\$name|\(\$name|^\$\(if \(\$ok/.test(w)), []);
});

test("the import runs on MAIN_SERVER itself (CTO + the owner 23.11: the former IT person's PC is retired): the agent never waits for another computer, never exits quietly on a waiting file, and nothing is asked from the site before a run file exists", () => {
  const script = readFileSyncTop("public/hashavshevet/hash-sync.ps1", "utf8");
  assert.doesNotMatch(script, /AddMinutes\(8\)/, "no 8-minute wait for a file to be taken by someone else");
  assert.doesNotMatch(script, /קובץ עוד מחכה לקליטה במחשב של גיל|המחשב של איש ה־IT לשעבר עוד לא קלט/, "the two quiet exits are gone");
  assert.ok(script.indexOf("$StateFile -Encoding UTF8") < script.lastIndexOf('Put "HESHIN.DAT"'), "the state is saved before the files");
  // live with no run file: reported (last_error), nothing marked, nothing written
  assert.match(script, /if \(\$live -and -not \(Test-RunFile\)\) \{ exit 2 \}/);
  assert.ok(script.indexOf("if ($live -and -not (Test-RunFile)) { exit 2 }") < script.indexOf("$files = Ask-Files"), "before files are asked for: files is what marks a note sent");
  assert.match(script, /Report-Stop "no-run-file"/);
  // the former IT person's watcher (gil-import.vbs + install-gil-import.cmd) was removed 13.12 (the owner: "כל מה שמיותר תזנח מיידית"; the former IT person left, GIL_7120 retired)
  for (const f of ["gil-import.vbs", "install-gil-import.cmd", "gil-import.ps1", "install-gil-import.ps1"]) assert.ok(!existsSync(`public/hashavshevet/${f}`), f);
});
