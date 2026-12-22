// קליטת הזמנה מקובץ: התיאור הוא כל תא "תאור פריט" כמו שהוא מודפס — כולל השם באנגלית אחרי המקף, לא רק המילה הראשונה.
// הזמנת טובין 5335 (לקוח ב): ה־AI החזיר "אריזות" בכל שורה; שכבת הטקסט של הקובץ מכילה את התיאור המלא.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { readOrderEvents, type ReadEvent } from "@/lib/mes/order-read.server";
import {
  descriptionsFromText,
  printedOrder,
  textTableRows,
  type PulledLine,
} from "@/lib/mes/po-read";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

// שורות הטבלה כמו שהן בשכבת הטקסט (משמאל לימין: סה״כ מחיר כמות תיאור קוד מס׳); שורה 5 נשברת לשתי שורות
const TABLE = [
  'סה"כש"ח מחיר כמות תאורפריט קודפריט \'מס',
  "5,400.00 1.35 4,000 מט כסף פוייל - Geneo Balance אריזות 21500119 1",
  "10,800.00 1.35 8,000 מט כסף פוייל - Geneo Revive אריזות 21500191 2",
  "2,700.00 1.35 2,000 מט כסף פוייל - Geneo OxyRevive אריזות 21500191CA 3",
  "10,800.00 1.35 8,000 מט כסף פוייל - Geneo Illuminate אריזות 21500185 4",
  "2,700.00 1.35 2,000 כסף פוייל - Geneo OxyIlluminate אריזות",
  "מט 21500185CA 5",
  "10,800.00 1.35 8,000 מט כסף פוייל - Geneo Hydrate אריזות 21500183 6",
  "5,400.00 1.35 4,000 מט כסף פוייל - Geneo Detox אריזות 21500179 7",
  "2,700.00 1.35 2,000 מט כסף פוייל - Geneo OxyDetox אריזות 21500179CA 8",
  "2,700.00 1.35 2,000 מט כסף פוייל - Geneo OxyGlam אריזות 21500177CA 9",
  "פוייל + פנטון + הדפסה עוברות האריזות כל",
  "54,000.00",
].join("\n");

const CODES = [
  "21500119",
  "21500191",
  "21500191CA",
  "21500185",
  "21500185CA",
  "21500183",
  "21500179",
  "21500179CA",
  "21500177CA",
];
const NAMES = [
  "Balance",
  "Revive",
  "OxyRevive",
  "Illuminate",
  "OxyIlluminate",
  "Hydrate",
  "Detox",
  "OxyDetox",
  "OxyGlam",
];
const full = (name: string) => `אריזות Geneo ${name} - פוייל כסף מט`;

const line = (itemCode: string, description: string): PulledLine => ({
  itemCode,
  barcode: "",
  description,
  qty: "1",
  unitPrice: "",
  due: "",
  details: "",
});

test("printed order: a Hebrew cell read left-to-right comes back as printed; Latin words keep their order", () => {
  assert.equal(
    printedOrder("מט כסף פוייל - Geneo Balance אריזות"),
    "אריזות Geneo Balance - פוייל כסף מט",
  );
  assert.equal(printedOrder("Geneo Balance"), "Geneo Balance");
  assert.equal(printedOrder(""), "");
});

test("5335 table rows from the text layer: all nine codes with the whole description cell, including the row that wraps", () => {
  const rows = textTableRows(TABLE);
  assert.deepEqual(
    rows.map((r) => r.itemCode),
    CODES,
  );
  assert.deepEqual(
    rows.map((r) => r.description),
    NAMES.map(full),
  );
});

test("an AI description cut to 'אריזות' is filled from the file by item code; a description with other words, or another code, stays", () => {
  const fixed = descriptionsFromText(
    [...CODES.map((c) => line(c, "אריזות")), line("OTHER1", "אריזות")],
    TABLE,
  );
  assert.deepEqual(
    fixed.slice(0, 9).map((l) => l.description),
    NAMES.map(full),
  );
  assert.equal(fixed[9]!.description, "אריזות", "no such code in the file");
  // ה־AI כתב משהו שאין בקובץ — לא נדרס
  assert.equal(
    descriptionsFromText([line("21500119", "קופסה מיוחדת")], TABLE)[0]!
      .description,
    "קופסה מיוחדת",
  );
  // כבר מלא — נשאר
  assert.equal(
    descriptionsFromText([line("21500119", full("Balance"))], TABLE)[0]!
      .description,
    full("Balance"),
  );
});

const FIXTURE = "_test/fixtures/orders/custb-5335.pdf";
test(
  "order 5335 dropped on the order screen: the AI answers 'אריזות' — all nine lines get the full description (Geneo Balance … OxyGlam); the rest of what the AI read stays",
  { skip: !fs.existsSync(FIXTURE) && "the customer PDF is not in the repo" },
  async () => {
    const uid = `od-${crypto.randomUUID().slice(0, 8)}`;
    await raw(
      `insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`,
      [uid, "מנהל", `${uid}@t.test`],
    );
    asUser(uid);
    const p = must(await api.bootstrap({ plantName: "מפעל תיאורים" }));
    process.env.XAI_API_KEY = "test-key";
    const reply = JSON.stringify({
      customer: 'לקוח ב בע"מ',
      taxId: "519000095",
      orderNo: "5335",
      openedOn: "12/10/2026",
      notes: "כל האריזות עוברות הדפסה + פנטון + פוייל",
      lines: CODES.map((itemCode, i) => ({
        itemCode,
        productName: "אריזות",
        description: "",
        details: "",
        qty: String([4000, 8000, 2000, 8000, 2000, 8000, 4000, 2000, 2000][i]),
        unitPrice: "1.35",
        lineTotal: "",
      })),
      text: "",
    });
    const fetcher = (async () =>
      new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\ndata: [DONE]\n\n`,
        { status: 200 },
      )) as unknown as typeof fetch;
    const saved = globalThis.fetch;
    // רשם החברות / מפות / מיון הערות — לא זמינים בבדיקה
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ success: true, result: { records: [] } }), {
        status: 200,
      })) as typeof fetch;
    try {
      const events: ReadEvent[] = [];
      await readOrderEvents(
        p.plantId,
        {
          bytes: fs.readFileSync(FIXTURE),
          mime: "application/pdf",
          name: "Tovin_5335.pdf",
        },
        (e) => events.push(e),
        new AbortController().signal,
        { fetcher },
      );
      const done = events.at(-1) as Extract<ReadEvent, { type: "done" }>;
      assert.equal(done.type, "done", JSON.stringify(done));
      assert.deepEqual(
        done.pulled.lines.map((l) => l.itemCode),
        CODES,
      );
      assert.deepEqual(
        done.pulled.lines.map((l) => l.description),
        NAMES.map(full),
      );
      assert.equal(done.pulled.orderNo, "5335");
      assert.equal(done.pulled.taxId, "519000095");
      assert.deepEqual(
        done.pulled.lines.map((l) => l.qty),
        [
          "4000",
          "8000",
          "2000",
          "8000",
          "2000",
          "8000",
          "4000",
          "2000",
          "2000",
        ],
      );
    } finally {
      globalThis.fetch = saved;
    }
  },
);
