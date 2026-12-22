// הזמנות רכש אמיתיות (ב־_test/fixtures/orders, לא ב־git — ראו README שם): קליטה מקובץ לא נשברת בין פורמטים.
// לכל קובץ: איזה מסלול (מהיר בלי AI / AI), ומה נקרא — לקוח, ח.פ., מספר הזמנה, שורות (מק״ט, תיאור, כמות, מחיר, אספקה).
// קובץ שחסר במחשב — מדלגים. פערים ידועים מסומנים ב־README ולא נבדקים כאן.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { quickPull } from "@/lib/mes/order-read.server";
import { textTableRows } from "@/lib/mes/po-read";

const DIR = "_test/fixtures/orders/";
type Line = [code: string, description: string, qty: string, price: string, due: string];
type Expect = { path: "quick" | "ai-text" | "ai-scan"; customer?: string; taxId?: string; orderNo?: string; openedOn?: string; lines?: Line[]; fill?: [string, string][] };

const SAMPLES: Record<string, Expect> = {
  "barry-1375.pdf": {
    path: "quick",
    customer: "שותפות לקוח י",
    taxId: "519000285",
    orderNo: "2026/1375",
    openedOn: "2026-09-08",
    lines: [
      ["שרוול", "מארז שרוול ובמה (בסיס) כולל הדבקת חלון", "1000", "5", "2026-09-08"],
      ["בסיס", "מארז שרוול ובמה (בסיס) כולל הדבקת חלון", "1000", "5", "2026-09-08"],
    ],
  },
  "custb-5335.pdf": {
    path: "ai-text",
    fill: ["Balance", "Revive", "OxyRevive", "Illuminate", "OxyIlluminate", "Hydrate", "Detox", "OxyDetox", "OxyGlam"].map((n, i) => [
      ["21500119", "21500191", "21500191CA", "21500185", "21500185CA", "21500183", "21500179", "21500179CA", "21500177CA"][i]!,
      `אריזות Geneo ${n} - פוייל כסף מט`,
    ]),
  },
  "custt-31348.pdf": {
    path: "quick",
    customer: "Custt Electronics Ltd",
    orderNo: "31348",
    // "05/08/26Date" — הערך לפני התווית בשכבת הטקסט
    openedOn: "2026-08-05",
    lines: [["BOX MODEL 5", "Model 5 white box with window H*W*D : 13cm * 10cm * 4cm", "2000", "1.9", "2026-08-05"]],
  },
  "ps-arizot-scan-019645.pdf": { path: "ai-scan" },
  "fischer-PO26002411.pdf": {
    path: "quick",
    customer: "לקוח כח תעשיות פרמצבטיות בע\"מ",
    taxId: "519000293",
    orderNo: "PO26002411",
    openedOn: "2026-09-14",
    // ת. אספקה 17/09/26 בשורה
    lines: [["88095", "שקית מתנה וויט מסק", "3000", "2.28", "2026-09-17"]],
  },
  "custi-UDO2602177.pdf": {
    path: "quick",
    taxId: "519000301",
    orderNo: "UDO2602177",
    openedOn: "2026-09-22",
    lines: ["2026-10-02", "2026-11-02", "2027-01-02", "2027-03-02"].map((due) => ["PAC16003-E6", "GENERIC PACK,V1210\\V1040\\USP104\\US10", "1000", "4.5", due]),
  },
  "dpl-PO2627002095.pdf": {
    path: "quick",
    customer: "די.פי.אל.תעשיות מוצרים חד פעמיים בע\"מ",
    taxId: "519000319",
    orderNo: "PO2627002095",
    openedOn: "2026-09-02",
    lines: [["130002/1", "קופ' גודפארם מסיר כתמים 20יח' בקופ'+ מחיר", "32500", "0.495", "2026-09-23"]],
  },
  // שני עמודים, ארבע שורות בכל אחד (1.11.2026). Total Amount 37,815.50
  "custr-PO154157.pdf": {
    path: "quick",
    customer: "custr International LLC",
    orderNo: "0154157",
    openedOn: "2026-10-29",
    lines: [
      ["255016-524509", "Nike Card Egypt EU SX7679 - 11.00 BAND 6700004446.99", "60000", "0.0872", "2026-11-15"],
      ["254872-524206", "SX7679 - CONTENT HANGTAG 6700004447.99 NikeTag", "60000", "0.0289", "2026-11-15"],
      ["254994-524464", "Nike Card Egypt EU SX7676 - 11.50 BAND 6700004488.99", "220000", "0.0761", "2026-11-15"],
      ["254866-524191", "SX7676 EU - CONTENT HANGTAG 6700004489.99 NikeTag", "150000", "0.0289", "2026-11-15"],
      ["328269-688108", "Nike Rider IR6320 US - 1.5” SPINE 6700005737.99", "25000", "0.1155", "2026-11-15"],
      ["328386-688354", "Nike Card IR6326 US - 17.75 BAND 6700005738.99", "25000", "0.1265", "2026-11-15"],
      ["329183-690109", "Nike TAG EU IR3626 - CONTENT HANGTAG 6700006316.99", "25000", "0.0289", "2026-11-15"],
      ["328265-688099", "Nike TAG 329183 / 690109 EU IR3626 - CONTENT HANGTAG 6700006316.99", "25000", "0.12", "2026-11-15"],
    ],
  },
};

for (const [file, want] of Object.entries(SAMPLES)) {
  const path = DIR + file;
  test(`order sample ${file}: ${want.path === "quick" ? "read from the file without AI" : want.path === "ai-scan" ? "a scan — goes to AI from the image" : "goes to AI; the text layer fills the full descriptions"}`, { skip: !fs.existsSync(path) && "the customer file is not on this computer" }, async () => {
    const q = await quickPull(fs.readFileSync(path), "application/pdf", file);
    const route = q.weak ? (q.scanned ? "ai-scan" : "ai-text") : "quick";
    assert.equal(route, want.path, "which path");
    const p = q.pulled;
    for (const key of ["customer", "taxId", "orderNo", "openedOn"] as const) if (want[key] !== undefined) assert.equal(p[key], want[key], key);
    if (want.lines) assert.deepEqual(p.lines.map((l) => [l.itemCode, l.description, l.qty, l.unitPrice, l.due]), want.lines, "lines");
    if (want.fill) assert.deepEqual(textTableRows(q.body).map((r) => [r.itemCode, r.description]), want.fill, "full descriptions from the text layer");
    // קבצים אחרים לא נראים כטבלת "בינה" — לא דורסים תיאור שה־AI קרא
    if (!want.fill) assert.deepEqual(textTableRows(q.body), [], "no 'בינה' rows in other formats");
  });
}

// לא הזמנה: תעודת משלוח שלנו (M00001/26) — לא נקלטת; ואף הזמנה של לקוח לא נחשבת לתעודה שלנו (גם כשהיא מזכירה את gold-letter)
const NOT_ORDER = DIR + "not-order-our-delivery-M00001.pdf";
test("not an order: our own delivery note M00001/26 is refused with a clear message (no AI, no customer from our letterhead); customer orders are never taken for it", { skip: !fs.existsSync(NOT_ORDER) && "the file is not on this computer" }, async () => {
  const { readOrderEvents } = await import("@/lib/mes/order-read.server");
  const { ourDeliveryNote } = await import("@/lib/mes/po-read");
  const events: { type: string; message?: string }[] = [];
  let asked = false;
  const fetcher = (async () => {
    asked = true;
    return new Response("", { status: 500 });
  }) as unknown as typeof fetch;
  await readOrderEvents("no-plant", { bytes: fs.readFileSync(NOT_ORDER), mime: "application/pdf", name: "x.pdf" }, (e) => events.push(e as never), new AbortController().signal, { fetcher });
  assert.equal(events.at(-1)?.type, "error");
  assert.match(events.at(-1)!.message!, /תעודת משלוח של אות הזהב \(M00001\/26\), לא הזמנת רכש/);
  assert.equal(asked, false, "not sent to AI");
  for (const file of Object.keys(SAMPLES)) {
    if (!fs.existsSync(DIR + file)) continue;
    const q = await quickPull(fs.readFileSync(DIR + file), "application/pdf", file);
    assert.equal(ourDeliveryNote(q.body), "", `${file} is an order`);
  }
});

// לקוח באנגלית בלי ח.פ. — הלקוח הקיים בעברית לפי השם (Custt = לקוח כ, Custi = לקוח ט); כמה מתאימים — לא מנחשים
test("English company name to the existing Hebrew customer: Custt Electronics Ltd = לקוח כ אלקטרוניקה בע\"מ; two matches — none", async () => {
  const { hebrewCustomerFor, latinSkeleton, hebrewSkeleton } = await import("@/lib/mes/rules/name-match");
  assert.equal(latinSkeleton("Custt"), hebrewSkeleton("לקוח כ"));
  assert.equal(latinSkeleton("Custi"), hebrewSkeleton("לקוח ט"));
  const list = [{ name: "לקוח כ אלקטרוניקה בע\"מ" }, { name: "לקוח ב בע\"מ" }, { name: "לקוח ט (1989) (ר\"ג) בע\"מ" }];
  assert.equal(hebrewCustomerFor("Custt Electronics Ltd", list)?.name, "לקוח כ אלקטרוניקה בע\"מ");
  assert.equal(hebrewCustomerFor("Custi Ltd", list)?.name, "לקוח ט (1989) (ר\"ג) בע\"מ");
  assert.equal(hebrewCustomerFor("Custt Ltd", [...list, { name: "לקוח כ שיווק" }]), null, "two customers fit — no guess");
  assert.equal(hebrewCustomerFor("custr International LLC", list), null);
  assert.equal(hebrewCustomerFor("לקוח ב", list), null, "a Hebrew name is not matched here");
});

const CUSTT = DIR + "custt-31348.pdf";
test("Custt 31348 read from the file: the customer is the existing לקוח כ אלקטרוניקה בע\"מ, the order date 05.08.2026", { skip: !fs.existsSync(CUSTT) && "the file is not on this computer" }, async () => {
  const { raw, asUser } = await import("@/lib/db");
  const api = await import("@/lib/mes/api");
  const { finishPulled } = await import("@/lib/mes/order-read.server");
  const uid = `ed-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = (await api.bootstrap({ plantName: "מפעל לקוח כ" })) as { ok: true; data: { plantId: string } };
  await raw(`insert into customers (id, plant_id, name, tax_id) values ($1, $2, $3, '514000000')`, [crypto.randomUUID(), p.data.plantId, "לקוח כ אלקטרוניקה בע\"מ"]);
  const saved = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ success: true, result: { records: [] } }), { status: 200 })) as typeof fetch;
  try {
    const q = await quickPull(fs.readFileSync(CUSTT), "application/pdf", "31348.pdf");
    const done = await finishPulled(p.data.plantId, q.pulled);
    assert.equal(done.pulled.customer, "לקוח כ אלקטרוניקה בע\"מ");
    assert.equal(done.pulled.taxId, "514000000", "the tax id of the existing customer");
    assert.match(done.pulled.registryNote, /לקוח קיים לפי השם: Custt Electronics Ltd/);
    assert.equal(done.pulled.openedOn, "2026-08-05");
  } finally {
    globalThis.fetch = saved;
  }
});
