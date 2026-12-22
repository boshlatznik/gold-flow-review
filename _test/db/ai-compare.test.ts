// השוואת מודלים לקריאת הזמנה: אותו קובץ בכל מודל, ציון לכל אחד, המנצח נשמר לפורמט; במייל — מה שנקלט מול קריאה כמו במסך.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { scoreRead, truthScore, validIsraeliId, formatKeyOf } from "@/lib/mes/ai/order-score";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const CODES = ["21500119", "21500191", "21500191CA", "21500185", "21500185CA", "21500183", "21500179", "21500179CA", "21500177CA"];
const QTY = [4000, 8000, 2000, 8000, 2000, 8000, 4000, 2000, 2000];
const reply = (o: { taxId?: string; orderNo?: string; lines?: number; desc?: string; total?: string }) =>
  JSON.stringify({
    customer: "לקוח ב בע\"מ",
    taxId: o.taxId ?? "519000095",
    orderNo: o.orderNo ?? "5335",
    openedOn: "12/10/2026",
    subtotal: o.total ?? "54000.00",
    lines: CODES.slice(0, o.lines ?? 9).map((itemCode, i) => ({ itemCode, productName: o.desc ?? "אריזות", qty: String(QTY[i]), unitPrice: "1.35", lineTotal: String(QTY[i]! * 1.35) })),
    text: "",
  });

test("score rules: a valid Israeli tax id; the format key from the file text (the issuer's tax id, else the e-mail domain); a full correct read beats a partial one; truth against what was saved", () => {
  assert.equal(validIsraeliId("519000095"), true);
  assert.equal(validIsraeliId("519000038"), false, "ours is never the customer");
  assert.equal(validIsraeliId("123456789"), false);
  assert.equal(formatKeyOf("ח.פ. 519000095 הזמנת טובין", false), "tax:519000095|text");
  assert.equal(formatKeyOf("Purchase Order user32@example.com www.custt.co.il", false), "domain:custt.co.il|text");
  const full = { customer: "לקוח ב", taxId: "519000095", orderNo: "5335", openedOn: "2026-10-12", lines: [{ itemCode: "21500119", barcode: "", description: "אריזות", qty: "4000", unitPrice: "1.35", due: "", details: "" }], layoutNotes: [] } as any;
  const bad = { ...full, taxId: "", orderNo: "", layoutNotes: ["סכום השורות 1 שונה מ\"לפני מע״מ\" במסמך (2)"] };
  assert.ok(scoreRead(full).score > scoreRead(bad).score);
  assert.equal(truthScore(full, { customer: "לקוח ב", taxId: "519000095", orderNo: "5335", lines: [{ itemCode: "21500119", description: "אריזות", qty: "4000", unitPrice: "1.35" }] }), 1);
});

const FIXTURE = "_test/fixtures/orders/custb-5335.pdf";
test("5335 in four models (simulated): each read gets a score; the complete one wins and is saved for the customer's format; a mail order shows what differs between the mail intake and a read like the opening screen", { skip: !fs.existsSync(FIXTURE) && "the customer file is not on this computer" }, async () => {
  const uid = `ac-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל השוואת מודלים" }));
  const saved = { fetch: globalThis.fetch, gw: process.env.AI_GATEWAY_API_KEY, xai: process.env.XAI_API_KEY, models: process.env.AI_COMPARE_MODELS };
  process.env.AI_GATEWAY_API_KEY = "gw-test";
  process.env.AI_COMPARE_MODELS = "spacexai/grok-4.5,anthropic/claude-sonnet-5.5,google/gemini-3.5-flash,openai/gpt-6.1-sol";
  // כל מודל עונה אחרת: Claude — מלא ונכון; Grok — בלי ח.פ.; Gemini — 5 שורות; GPT — נכשל
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (!String(url).includes("ai-gateway")) return new Response(JSON.stringify({ success: true, result: { records: [] } }), { status: 200 });
    const body = JSON.parse(String(init?.body));
    assert.equal(body.models, undefined, "comparing: no fallback models");
    const content =
      body.model === "anthropic/claude-sonnet-5.5" ? reply({ desc: "אריזות Geneo Balance - פוייל כסף מט" })
      : body.model === "spacexai/grok-4.5" ? reply({ taxId: "" })
      : body.model === "google/gemini-3.5-flash" ? reply({ lines: 5, total: "54000.00" })
      : null;
    if (!content) return new Response("error", { status: 500 });
    return new Response(JSON.stringify({ model: body.model, choices: [{ message: { content } }] }), { status: 200 });
  }) as typeof fetch;
  try {
    const bytes = fs.readFileSync(FIXTURE);
    const res = must(await api.compareUploadedOrder({ name: "Tovin_5335.pdf", mime: "application/pdf", data: bytes.toString("base64") }));
    assert.equal(res.path, "ai-text");
    assert.equal(res.formatKey, "tax:519000095|text", "the format is the issuer's tax id in the file text");
    const by = Object.fromEntries(res.candidates.map((c) => [c.label, c]));
    assert.equal(res.best, "anthropic/claude-sonnet-5.5");
    assert.ok(by["anthropic/claude-sonnet-5.5"]!.score > by["spacexai/grok-4.5"]!.score);
    assert.ok(by["spacexai/grok-4.5"]!.checks.includes("אין ח.פ. תקין"));
    assert.ok(by["google/gemini-3.5-flash"]!.score < by["anthropic/claude-sonnet-5.5"]!.score);
    assert.match(by["openai/gpt-6.1-sol"]!.error, /^500 /, "the reason is shown (status and answer)");
    const f = ((await raw(`select best_model, decided_by, label from order_formats where plant_id = $1 and format_key = $2`, [p.plantId, "tax:519000095|text"]))[0]) as any;
    assert.deepEqual([f.best_model, f.decided_by], ["anthropic/claude-sonnet-5.5", "השוואה"], "the winner is saved for this customer's format");
    // GPT לא ענה — לא נשמר (לא ראיה); שלושה שענו
    assert.equal(Number(((await raw(`select count(*)::int as n from order_model_reads where plant_id = $1`, [p.plantId]))[0] as any).n), 3);

    // אותו קובץ שהגיע במייל: מה שנקלט אז (5 שורות, בלי מספר) מול קריאה כמו במסך
    const box = `box-${uid}`;
    await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source) values ($1, $2, 'gmail', 'orders@t.test', 'connected', 'gmail')`, [box, p.plantId]);
    const msg = crypto.randomUUID();
    await raw(`insert into mail_messages (id, plant_id, mailbox_id, graph_id, from_address, subject) values ($1, $2, $3, $4, 'user20@example.com', 'הזמנת טובין 5335')`, [msg, p.plantId, box, `g-${msg}`]);
    const fileId = crypto.randomUUID();
    await raw(`insert into mail_files (id, plant_id, message_id, name, mime, size, data) values ($1, $2, $3, 'Tovin_5335.pdf', 'application/pdf', $4, $5)`, [fileId, p.plantId, msg, bytes.length, bytes.toString("base64")]);
    const intake = JSON.parse(reply({ lines: 5, orderNo: "" }));
    const intakeOrder = { customer: intake.customer, taxId: intake.taxId, orderNo: "", lines: intake.lines.map((l: any) => ({ itemCode: l.itemCode, barcode: "", description: "אריזות", qty: l.qty, unitPrice: l.unitPrice, due: "", details: "" })), notes: "" };
    await raw(`insert into mail_proposals (id, plant_id, message_id, kind, payload) values ($1, $2, $3, 'new_order', $4)`, [crypto.randomUUID(), p.plantId, msg, JSON.stringify({ order: intakeOrder, file: "Tovin_5335.pdf" })]);
    const list = must(await api.listCompareSources());
    assert.ok(list.mail.some((m) => m.id === fileId && m.kind === "mail-file"));
    const mailRes = must(await api.compareMailOrder({ kind: "mail-file", id: fileId }));
    assert.equal(mailRes.source, "mail");
    assert.ok(mailRes.candidates.some((c) => c.label === "מהמייל (בקליטה)"));
    assert.ok(mailRes.mailVsScreen.some((d) => /מספר הזמנה/.test(d)), mailRes.mailVsScreen.join(" | "));
    assert.ok(mailRes.mailVsScreen.some((d) => /שורות: 5 \/ 9/.test(d)), mailRes.mailVsScreen.join(" | "));
    assert.ok(list.formats.some((x) => x.key === "tax:519000095|text" && x.bestModel === "anthropic/claude-sonnet-5.5"));
  } finally {
    globalThis.fetch = saved.fetch;
    for (const [k, v] of [["AI_GATEWAY_API_KEY", saved.gw], ["AI_COMPARE_MODELS", saved.models]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    void saved.xai;
  }
});

test("the open-screen read learns: a new format (5335) is read in the other models at the same time and the best is shown and saved; next time only the learned model is used (no comparison)", { skip: !fs.existsSync(FIXTURE) && "the customer file is not on this computer" }, async () => {
  const { readOrderEvents } = await import("@/lib/mes/order-read.server");
  const uid = `al-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל למידת פורמט" }));
  const saved = { fetch: globalThis.fetch, gw: process.env.AI_GATEWAY_API_KEY, models: process.env.AI_COMPARE_MODELS };
  process.env.AI_GATEWAY_API_KEY = "gw-test";
  process.env.AI_COMPARE_MODELS = "spacexai/grok-4.5,anthropic/claude-sonnet-5.5";
  const asked: { model: string; stream: boolean }[] = [];
  const sse = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`;
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (!String(url).includes("ai-gateway")) return new Response(JSON.stringify({ success: true, result: { records: [] } }), { status: 200 });
    const body = JSON.parse(String(init?.body));
    asked.push({ model: body.model, stream: Boolean(body.stream) });
    // Grok (הקריאה הראשית) — בלי ח.פ. ובלי מספר; Claude — מלא
    const content = body.model === "anthropic/claude-sonnet-5.5" ? reply({}) : reply({ taxId: "", orderNo: "" });
    return body.stream ? new Response(sse(content), { status: 200 }) : new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
  }) as typeof fetch;
  const read = async () => {
    const events: any[] = [];
    await readOrderEvents(p.plantId, { bytes: fs.readFileSync(FIXTURE), mime: "application/pdf", name: "5335.pdf" }, (e) => events.push(e), new AbortController().signal);
    return events.at(-1);
  };
  try {
    const first = await read();
    assert.equal(first.type, "done", JSON.stringify(first));
    assert.match(first.stage, /פורמט חדש — הושוו מודלים, נבחר anthropic\/claude-sonnet-5\.5/);
    assert.equal(first.pulled.orderNo, "5335", "the better read is what is shown");
    // הראשית (Grok המהיר, בזרימה) ועוד המודלים להשוואה במקביל
    assert.deepEqual(asked.map((a) => a.model).sort(), ["anthropic/claude-sonnet-5.5", "spacexai/grok-4.1-fast-non-reasoning", "spacexai/grok-4.5"].sort());
    asked.length = 0;
    const second = await read();
    assert.match(second.stage, /פורמט מוכר — anthropic\/claude-sonnet-5\.5/);
    assert.deepEqual(asked, [{ model: "anthropic/claude-sonnet-5.5", stream: true }], "only the learned model, once");
  } finally {
    globalThis.fetch = saved.fetch;
    for (const [k, v] of [["AI_GATEWAY_API_KEY", saved.gw], ["AI_COMPARE_MODELS", saved.models]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("what is saved is the truth: the model whose read matches the saved order becomes the model for the format, even when another scored higher before", async () => {
  const { learnFromSaved } = await import("@/lib/mes/ai/compare.server");
  const uid = `lt-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל למידה מהשמירה" }));
  const key = "tax:519000095|text";
  const out = (desc: string, qty: string) => ({ customer: "לקוח ב", taxId: "519000095", orderNo: "5335", lines: [{ itemCode: "21500119", barcode: "", description: desc, qty, unitPrice: "1.35", due: "", details: "" }] });
  await raw(`insert into order_formats (plant_id, format_key, label, best_model, decided_by) values ($1, $2, 'לקוח ב', 'spacexai/grok-4.5', 'השוואה')`, [p.plantId, key]);
  await raw(`insert into order_model_reads (id, plant_id, format_key, batch_id, model, output, score, order_no) values ($1, $2, $3, 'b', 'spacexai/grok-4.5', $4::jsonb, 90, '5335')`, [crypto.randomUUID(), p.plantId, key, JSON.stringify(out("אריזות", "400"))]);
  await raw(`insert into order_model_reads (id, plant_id, format_key, batch_id, model, output, score, order_no) values ($1, $2, $3, 'b', 'anthropic/claude-sonnet-5.5', $4::jsonb, 80, '5335')`, [crypto.randomUUID(), p.plantId, key, JSON.stringify(out("אריזות Geneo Balance - פוייל כסף מט", "4000"))]);
  const n = await learnFromSaved(p.plantId, { orderNo: "5335", customer: "לקוח ב", taxId: "519000095", lines: [{ itemCode: "21500119", description: "אריזות Geneo Balance - פוייל כסף מט", qty: 4000, unitPrice: "1.35" }] });
  assert.equal(n, 2);
  const f = (await raw(`select best_model, decided_by from order_formats where plant_id = $1 and format_key = $2`, [p.plantId, key]))[0] as any;
  assert.deepEqual([f.best_model, f.decided_by], ["anthropic/claude-sonnet-5.5", "מה שנשמר"]);
});

test("only Grok answered (Claude / Gemini / GPT refused — no Gateway credit): the failed models are not stored as zero, and the format is not learned — the next order of that format is compared again", { skip: !fs.existsSync(FIXTURE) && "the customer file is not on this computer" }, async () => {
  const { learnedModel } = await import("@/lib/mes/ai/compare.server");
  const uid = `ag-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל רק גרוק" }));
  const saved = { fetch: globalThis.fetch, gw: process.env.AI_GATEWAY_API_KEY, models: process.env.AI_COMPARE_MODELS };
  process.env.AI_GATEWAY_API_KEY = "gw-test";
  process.env.AI_COMPARE_MODELS = "spacexai/grok-4.1-fast-non-reasoning,spacexai/grok-4.5,anthropic/claude-sonnet-5.5,google/gemini-3.5-flash,openai/gpt-6.1-sol";
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (!String(url).includes("ai-gateway")) return new Response(JSON.stringify({ success: true, result: { records: [] } }), { status: 200 });
    const body = JSON.parse(String(init?.body));
    if (!String(body.model).startsWith("spacexai/")) return new Response("insufficient credits", { status: 402 });
    return new Response(JSON.stringify({ model: body.model, choices: [{ message: { content: reply({}) } }] }), { status: 200 });
  }) as typeof fetch;
  try {
    const res = must(await api.compareUploadedOrder({ name: "Tovin_5335.pdf", mime: "application/pdf", data: fs.readFileSync(FIXTURE).toString("base64") }));
    assert.ok(res.best.startsWith("spacexai/"));
    const stored = (await raw(`select distinct model from order_model_reads where plant_id = $1 and model <> 'quick'`, [p.plantId])).map((r: any) => r.model).sort();
    assert.deepEqual(stored, ["spacexai/grok-4.1-fast-non-reasoning", "spacexai/grok-4.5"], "only the models that answered");
    assert.equal(await learnedModel(p.plantId, res.formatKey), "", "two models are not a comparison — not learned yet");
  } finally {
    globalThis.fetch = saved.fetch;
    for (const [k, v] of [["AI_GATEWAY_API_KEY", saved.gw], ["AI_COMPARE_MODELS", saved.models]] as const)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
});

test("a slow model does not bring the comparison down (the server function stops at 120 s — a 504 before): each model has its own time limit, the slow one says it did not answer in time, the others are shown", { skip: !fs.existsSync(FIXTURE) && "the customer file is not on this computer" }, async () => {
  const uid = `at-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל מודל איטי" }));
  const saved = { fetch: globalThis.fetch, gw: process.env.AI_GATEWAY_API_KEY, models: process.env.AI_COMPARE_MODELS, t: process.env.AI_MODEL_TIMEOUT_MS };
  process.env.AI_GATEWAY_API_KEY = "gw-test";
  process.env.AI_COMPARE_MODELS = "spacexai/grok-4.5,anthropic/claude-sonnet-5.5";
  process.env.AI_MODEL_TIMEOUT_MS = "400";
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (!String(url).includes("ai-gateway")) return new Response(JSON.stringify({ success: true, result: { records: [] } }), { status: 200 });
    const body = JSON.parse(String(init?.body));
    // Grok 4.5 חושב — לא עונה עד שמבטלים אותו
    if (body.model === "spacexai/grok-4.5")
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
    return new Response(JSON.stringify({ model: body.model, choices: [{ message: { content: reply({}) } }] }), { status: 200 });
  }) as typeof fetch;
  try {
    const t0 = Date.now();
    const res = must(await api.compareUploadedOrder({ name: "Tovin_5335.pdf", mime: "application/pdf", data: fs.readFileSync(FIXTURE).toString("base64") }));
    assert.ok(Date.now() - t0 < 30_000, "returns once the limit passed");
    const by = Object.fromEntries(res.candidates.map((c) => [c.label, c]));
    assert.match(by["spacexai/grok-4.5"]!.error, /לא ענה תוך/);
    assert.equal(by["anthropic/claude-sonnet-5.5"]!.error, "");
    assert.equal(res.best, "anthropic/claude-sonnet-5.5");
  } finally {
    globalThis.fetch = saved.fetch;
    for (const [k, v] of [["AI_GATEWAY_API_KEY", saved.gw], ["AI_COMPARE_MODELS", saved.models], ["AI_MODEL_TIMEOUT_MS", saved.t]] as const)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
});

test("suppliers marked as customers (owner 25.10: \"שים לב שסומנו כלקוחות אך הם ספקים! ... מי שהוא רק לקוח צריך להיות ברשימה זו בוודאות\"): migration 0119 puts the seven into the partners list as supplier only (an existing 'customer' row turns supplier, a 'both' stays), removes their format rows and the Google system-mail rows, adds every customer of the table that is not yet listed; the format table never shows a supplier-only company", async () => {
  const uid = `sp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל ספקים" }));
  const fmt = (key: string, label: string) => raw(`insert into order_formats (plant_id, format_key, label, best_model) values ($1, $2, $3, 'm')`, [p.plantId, key, label]);
  await fmt("tax:519000160|text", "ספק טז בע\"מ");
  await fmt("name:supplierx|scan", "Supplierx");
  await fmt("name:ספק יז|scan", "ספק יז בע\"מ");
  await fmt("tax:519000046|text", "ספק יח בע\"מ");
  await fmt("tax:519000178|scan", "לקוח ז CUSTG");
  await fmt("name:suppliery|scan", "Suppliery");
  await fmt("tax:519000186|text", "ג'לקוח לב");
  await fmt("name:נושא: security alert|mail-body", "נושא: Security alert");
  await fmt("name:נושא: finish setting up your windows w|mail-body", "נושא: Finish setting up your Windows with Google");
  await fmt("tax:519000095|text", "לקוח ב בע\"מ"); // לקוח, עוד לא ברשימה
  await fmt("tax:519000152|text", "ספק לו בע\"מ"); // גם וגם — כבר ברשימה
  await fmt("domain:custr.com|text", "custr");
  const partner = (name: string, role: string, tax: string) => raw(`insert into partners (id, plant_id, name, role, tax_id) values ($1, $2, $3, $4, $5)`, [crypto.randomUUID(), p.plantId, name, role, tax]);
  await partner("לקוח ז", "customer", "519000178"); // סומן בטעות כלקוח
  await partner("ספק לו", "both", "519000152");
  const migration = fs.readFileSync("migrations/0119_known_suppliers.sql", "utf8").replace(/^--.*$/gm, "");
  for (const stmt of migration.split(/;\s*$/m).map((x) => x.trim()).filter(Boolean)) await raw(stmt);
  const role = async (where: string, v: string) => ((await raw(`select role from partners where plant_id = $1 and ${where} = $2`, [p.plantId, v])) as { role: string }[]).map((r) => r.role);
  for (const tax of ["519000160", "519000046", "519000178", "519000186"]) assert.deepEqual(await role("tax_id", tax), ["supplier"], tax);
  for (const name of ["Supplierx", "ספק יז בע\"מ", "Suppliery"]) assert.deepEqual(await role("name", name), ["supplier"], name);
  assert.deepEqual(await role("tax_id", "519000152"), ["both"], "a 'both' stays — the deeper check");
  assert.deepEqual(await role("tax_id", "519000095"), ["customer"], "a customer of the table is in the list");
  assert.deepEqual(await role("domains", "custr.com"), ["customer"]);
  const keys = ((await raw(`select format_key from order_formats where plant_id = $1 order by format_key`, [p.plantId])) as { format_key: string }[]).map((r) => r.format_key);
  assert.deepEqual(keys, ["domain:custr.com|text", "tax:519000095|text", "tax:519000152|text"], "the suppliers and the Google mails are gone");
  // a supplier's format that comes back — not shown
  await fmt("tax:519000178|text", "לקוח ז");
  const shown = must(await api.listCompareSources()).formats.map((f) => f.key);
  assert.ok(!shown.includes("tax:519000178|text") && shown.includes("tax:519000095|text"));
  // and the mail intake: a supplier-only is never checked as a customer order (route.server)
  const { routeMail } = await import("@/lib/mes/mail/route.server");
  const r = await routeMail(p.plantId, { from: "sales@chemi.test", fromName: "", subject: "הזמנה 519000178", body: "ח.פ. 519000178", files: [] } as never, [], { texts: ["ח.פ. 519000178"] });
  assert.equal(r?.decision, "supplier");
});
