import { customerUnit } from "@/lib/mes/quote";
// דף התמחור לסוכן שטח (בעלים, 22.10.2026): קישור עם קוד גישה, הגימורים והבחירות מהמחירון, מחיר = עלות מהמחירון + המרווח
// של הקישור ("מוצג עם +10% כרגע"), רק כמות / ליחידה / סה״כ יוצאים, הגבלות, ובקשה להצעה → הצעת טיוטה ומשימה למכירות.
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as quotes from "@/lib/mes/quote-api";
import * as agent from "@/lib/mes/api/agent";
import * as share from "@/lib/mes/agent-share.server";
import { AGENT_LIMITS, AGENT_SHEETS, calcSheet, calcSheetCsv, calcSheetHtml, gridUps, pickSheet } from "@/lib/mes/rules/agent";
import { fakeGmailOut, resetGmailOut } from "./gmail-out.ts";
import { israelYmd } from "@/lib/mes/rules/dates";
import type { ManagerRole } from "@/lib/mes/rules/roles";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, "expected failure, got ok");
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

async function plant() {
  const uid = `ag-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const owner = must(await api.bootstrap({ plantName: "מפעל סוכנים" }));
  // המחירון: סוגי למינציה ו־UV כ"בחירות" של התחנות (כמו שהבעלים מגדיר בניהול → מחירון)
  const book0 = must(await quotes.getQuoteRules());
  must(
    await quotes.saveQuoteRules({
      ...book0,
      stations: book0.stations.map((s) =>
        s.stepId === "lam"
          ? { ...s, options: [{ id: "matte", name: "מט", setup: 0, run: 0.3 }, { id: "soft", name: "סופט טאץ׳", setup: 150, run: 0.9 }] }
          : s.stepId === "uv"
            ? { ...s, options: [{ id: "reg", name: "רגיל", setup: 400, run: 0.5 }, { id: "raised", name: "מוגבה", setup: 700, run: 1.2 }] }
            : s,
      ),
    } as never),
  );
  const manager = async (name: string, roles: ManagerRole[]) => {
    const email = `${name}-${crypto.randomUUID().slice(0, 6)}@t.test`;
    asUser(uid);
    must(await api.createOperator({ name, email, password: "12345678", role: "manager", roles } as never));
    return ((await raw(`select id from "user" where email = $1`, [email]))[0] as { id: string }).id;
  };
  return { owner: uid, plantId: owner.plantId, manager };
}

const SPEC = { style: "ste", styleName: "תיבה רגילה", params: { L: 80, W: 40, D: 120 }, material: "duplex", gsm: 350, colors: 4, pantones: 0, finishes: { lam: "matte" }, glue: "straight", tiers: [1000, 5000] };
const price = async (token: string, over: Record<string, unknown> = {}) => must(await agent.agentPrice({ token, spec: { ...SPEC, ...over } } as never));

test("agent page: the owner makes a link (the code shown once, only its hash kept); the page opens with the plant's finishes and the price book's choices (names only); the price is cost + the link's margin, only qty / unit / total leave the server; the choices, the board and the gluing change it", async () => {
  const p = await plant();
  const { token, id } = must(await agent.createAgentLink({ name: "דני", marginPct: "" } as never));
  assert.match(token, /^[A-Za-z0-9_-]{32}$/);
  const row = (await raw(`select token_hash, margin_pct from agent_links where id = $1`, [id]))[0] as { token_hash: string; margin_pct: string };
  assert.notEqual(row.token_hash, token, "the code itself is not stored");
  assert.equal(Number(row.margin_pct), 10, "the default margin: +10%");
  asUser("");
  const open = must(await agent.agentOpen({ token } as never));
  assert.equal(open.plantName, "מפעל סוכנים");
  assert.deepEqual(open.finishes.find((f) => f.id === "lam")!.choices.map((c) => c.name), ["מט", "סופט טאץ׳"]);
  assert.deepEqual(open.finishes.find((f) => f.id === "uv")!.choices.map((c) => c.name), ["רגיל", "מוגבה"]);
  assert.equal(open.pantones, false, "Pantone stays closed until the pricing engine prices it");
  // owner 23.10: "תחתית אוטומטית זה לא הקמה"
  assert.deepEqual(["crash", "ste", "bio"].map((id) => open.styles.find((s) => s.id === id)!.glueName), ["אוטומטית", "הדבקה ישרה", "4 פינות עם הקמה"]);
  assert.doesNotMatch(JSON.stringify(open), /"(run|setup|ton|area)"/, "no rates leave the server");
  const base = await price(token);
  assert.deepEqual(base.rows.map((r) => r.qty), [1000, 5000]);
  for (const r of base.rows) assert.ok(r.unit > 0 && Math.abs(r.total - r.unit * r.qty) < 0.01, JSON.stringify(r));
  assert.ok(base.rows[1]!.unit < base.rows[0]!.unit, "a bigger run is cheaper per unit");
  assert.doesNotMatch(JSON.stringify(base), /cost|margin|lines|"sale"/i, "no cost, margin or lines");
  assert.match(base.summary, /תיבה רגילה 80×40×120 · דופלקס 350 גר׳ · 4 צבעים/);
  assert.match(base.finishesText, /למינציה מט · הדבקה ישרה/);
  assert.ok(base.plan.every((x) => x.ups > 0 && /×/.test(x.sheet)), JSON.stringify(base.plan));
  // the margin: 10% → 20% raises every unit price by 1.2 / 1.1
  asUser(p.owner);
  must(await agent.setAgentLinkMargin({ id, marginPct: 20 } as never));
  asUser("");
  const twenty = await price(token);
  for (const [i, r] of twenty.rows.entries()) assert.ok(Math.abs(r.unit - (base.rows[i]!.unit * 1.2) / 1.1) < (r.unit >= 1 ? 0.15 : 0.015), `${r.unit} vs ${base.rows[i]!.unit}`);
  asUser(p.owner);
  must(await agent.setAgentLinkMargin({ id, marginPct: 10 } as never));
  asUser("");
  // the price book's choices: soft touch > matte, raised UV > regular; E-flute (mounting) > duplex; 4-corner gluing > straight
  assert.ok((await price(token, { finishes: { lam: "soft" } })).rows[0]!.unit > base.rows[0]!.unit, "soft touch costs more");
  assert.ok((await price(token, { finishes: { lam: "matte", uv: "raised" } })).rows[0]!.unit > (await price(token, { finishes: { lam: "matte", uv: "reg" } })).rows[0]!.unit, "raised UV costs more");
  assert.ok((await price(token, { material: "E", gsm: 250 })).rows[0]!.unit > (await price(token, { gsm: 250 })).rows[0]!.unit, "E-flute (mounted) costs more");
  assert.ok((await price(token, { glue: "c4" })).rows[0]!.unit > base.rows[0]!.unit, "4-corner gluing costs more than straight");
});

test("agent page: an unknown, revoked or expired link is refused; the daily limit stops the link; only the owner makes, changes and revokes links", async () => {
  const p = await plant();
  const { token, id } = must(await agent.createAgentLink({ name: "רוני", marginPct: 10, days: 30 } as never));
  asUser("");
  fails(await agent.agentOpen({ token: "x" } as never), /הקישור לא תקין/);
  fails(await agent.agentOpen({ token: `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}` } as never), /לא בתוקף/);
  await raw(`insert into agent_link_uses (link_id, day, kind, count) values ($1, $2, 'price', $3)`, [id, israelYmd(), AGENT_LIMITS.price]);
  fails(await agent.agentPrice({ token, spec: SPEC } as never), /מכסה היומית/);
  await raw(`update agent_links set expires_at = now() - interval '1 day' where id = $1`, [id]);
  fails(await agent.agentOpen({ token } as never), /לא בתוקף/);
  await raw(`update agent_links set expires_at = null where id = $1`, [id]);
  must(await agent.agentOpen({ token } as never));
  const sales = await p.manager("מכירות", ["sales"]);
  asUser(sales);
  fails(await agent.createAgentLink({ name: "שלי" } as never), /לא בתפקיד שלך/);
  fails(await agent.revokeAgentLink({ id } as never), /לא בתפקיד שלך/);
  fails(await agent.listAgentLinks(), /לא בתפקיד שלך/);
  asUser(p.owner);
  must(await agent.revokeAgentLink({ id } as never));
  asUser("");
  fails(await agent.agentOpen({ token } as never), /לא בתוקף/);
  asUser(p.owner);
  const list = must(await agent.listAgentLinks());
  assert.deepEqual(list.map((l) => [l.name, l.revoked]), [["רוני", true]]);
});

test("agent link ↔ staff (owner 25.10: \"האם הסוכן הוא חלק ממצבת העובדים? נראה שלא - בצע קישור\"): a link is tied to the plant's manager who is the agent — quotes from the page are theirs, their staff card says 'סוכן שטח'; an old link named like exactly one manager is linked by the migration and its quotes move to them", async () => {
  const p = await plant();
  const agentb = await p.manager("סוכנת ב", ["sales"]);
  asUser(p.owner);
  assert.ok(must(await agent.listAgentStaff()).some((s) => s.userId === agentb && s.name === "סוכנת ב"));
  fails(await agent.createAgentLink({ name: "", memberId: "nobody" } as never), /לא נמצא בין המנהלים/);
  // a new link picked from the staff — the name defaults to theirs
  const fresh = must(await agent.createAgentLink({ name: "", memberId: agentb } as never));
  const row = must(await agent.listAgentLinks()).find((l) => l.id === fresh.id)!;
  assert.deepEqual([row.name, row.memberId, row.memberName], ["סוכנת ב", agentb, "סוכנת ב"]);
  asUser("");
  const { quoteNo } = must(await agent.agentRequest({ token: fresh.token, spec: SPEC, contact: { name: "רונית", phone: "050-1234567" } } as never));
  const by = (no: string) => ((raw(`select created_by from quotes where plant_id = $1 and quote_no = $2`, [p.plantId, no]) as Promise<{ created_by: string }[]>).then((r) => r[0]!.created_by));
  assert.equal(await by(quoteNo), agentb, "the quote is the agent's");
  asUser(p.owner);
  const card = must(await api.listPeople()).people.find((x) => x.userId === agentb)!;
  assert.equal(card.agentLink, "סוכנת ב", "her staff card shows the link");
  // unlink → quotes go to who made the link again; the card loses the tag
  must(await agent.setAgentLinkMember({ id: fresh.id, memberId: "" } as never));
  assert.equal(must(await api.listPeople()).people.find((x) => x.userId === agentb)!.agentLink, "");
  // migration 0118 on an old link (made before the column): named like one manager → linked, its quote moves to her
  const old = must(await agent.createAgentLink({ name: "סוכנת ב" } as never));
  asUser("");
  const oldQuote = must(await agent.agentRequest({ token: old.token, spec: SPEC, contact: { name: "דנה", phone: "050-7654321" } } as never)).quoteNo;
  assert.equal(await by(oldQuote), p.owner, "before: on the link's maker");
  await raw(`update agent_links set member_user_id = '' where plant_id = $1`, [p.plantId]);
  const fs = await import("node:fs");
  const migration = fs.readFileSync(new URL("../../migrations/0118_agent_link_member.sql", import.meta.url), "utf8");
  for (const stmt of migration.replace(/^--.*$/gm, "").split(";").map((x) => x.trim()).filter(Boolean)) await raw(stmt);
  asUser(p.owner);
  assert.equal(must(await agent.listAgentLinks()).find((l) => l.id === old.id)!.memberId, agentb);
  assert.equal(await by(oldQuote), agentb, "after: hers");
  assert.equal(await by(quoteNo), agentb);
});

test("agent quote = the site's quote (owner 25.10: \"לא רואה פירוק - לא רואה אריזה - לא רואה משלוח\"; \"צריך תנאי תשלום (לקוח קיים ע\\\"פ תנאים בכרטיס הלקוח - אלא אם נבחר אחרת) לקוח חדש בחירה\"; \"הפורמט צריך להיות זהה\"): stripping, packing and shipping are priced; a new customer must pick terms, an existing one takes the card's unless another is picked; a foreign card means no VAT; the die drawing is kept with the quote for the site's letter", async () => {
  const p = await plant();
  const { token } = must(await agent.createAgentLink({ name: "דני" } as never));
  asUser("");
  const opened = must(await agent.agentOpen({ token } as never));
  assert.ok(opened.paymentTerms.includes("מזומן") && opened.paymentTerms.includes("שוטף + 30"));
  // לקוח חדש בלי בחירה — לא יוצאת הצעה ללקוח; בקשה למפעל — אפשר
  fails(await agent.agentRequest({ token, spec: SPEC, mode: "whatsapp", contact: { name: "נועה", company: "לקוח חדש לגמרי", phone: "050-1112233" } } as never), /לקוח חדש — בוחרים תנאי תשלום/);
  const fresh = must(await agent.agentRequest({ token, spec: SPEC, mode: "whatsapp", terms: "30% מקדמה, 70% דחוי", contact: { name: "נועה", company: "לקוח חדש לגמרי", phone: "050-1112233" } } as never));
  assert.deepEqual([fresh.terms, fresh.vatRate, fresh.shipIncluded], ["30% מקדמה, 70% דחוי", 0.18, true]);
  const payload = async (no: string) => JSON.parse(((await raw(`select payload from quotes where plant_id = $1 and quote_no = $2`, [p.plantId, no]))[0] as { payload: string }).payload) as { paymentTerms: string; steps: Record<string, boolean>; layout: { files: { die?: string } } | null };
  const q1 = await payload(fresh.quoteNo);
  assert.equal(q1.paymentTerms, "30% מקדמה, 70% דחוי", "the terms are on the quote");
  assert.deepEqual([q1.steps.strip, q1.steps.pack, q1.steps.ship], [true, true, true], "stripping, packing and shipping are priced");
  assert.match(q1.layout?.files.die ?? "", /^<svg/, "the die drawing is kept for the site's letter");
  // לקוח קיים: התנאים מהכרטיס; לקוח חו״ל — בלי מע״מ; הכתובת למכתב
  await raw(`insert into customers (id, plant_id, name, address, city, payment_terms, foreign_customer) values ($1, $2, 'Export Box Ltd', 'Harbour 1', 'Haifa', 'שוטף + 60', true)`, [crypto.randomUUID(), p.plantId]);
  const card = must(await agent.agentRequest({ token, spec: SPEC, mode: "whatsapp", contact: { name: "Dana", company: "Export Box Ltd", phone: "058-0000012" } } as never));
  assert.deepEqual([card.terms, card.vatRate, card.address, card.city], ["שוטף + 60", 0, "Harbour 1", "Haifa"]);
  // נבחר אחרת — הבחירה גוברת
  const picked = must(await agent.agentRequest({ token, spec: SPEC, mode: "whatsapp", terms: "מזומן", contact: { name: "Dana", company: "Export Box Ltd", phone: "058-0000012" } } as never));
  assert.equal(picked.terms, "מזומן");
  assert.equal((await payload(picked.quoteNo)).paymentTerms, "מזומן");
});

test("4 corners on the agent page (owner 25.10: \"שני אלה הם אותו דבר, שניהם 4 פינות\"): the atlas offers the die by name — glued corners (the plant's, default) or gusset corners — BIO stays automatic by size; die 2 is priced on its own blank", async () => {
  await plant();
  const { token } = must(await agent.createAgentLink({ name: "דני" } as never));
  asUser("");
  const opened = must(await agent.agentOpen({ token } as never));
  const c4 = opened.styles.find((s) => s.id === "corners4")!;
  assert.deepEqual(c4.variants, { title: "סכין", options: [{ value: "1", label: "פינות מודבקות (המפעל)" }, { value: "2", label: "משולשי גוסט עם לשוניות (AKK156106)" }], def: "1" });
  assert.equal(opened.styles.find((s) => s.id === "bio")!.variants?.def, "", "BIO: automatic by the sizes");
  assert.ok(!opened.styles.some((s) => s.id === "lidTray"), "one tile");
  assert.equal(opened.styles.find((s) => s.id === "ste")!.variants, null);
  const C4 = { ...SPEC, style: "corners4", styleName: "4 פינות", params: { L: 279.3, W: 180, D: 55 }, glue: "c4" };
  const glued = must(await agent.agentPrice({ token, spec: C4 } as never));
  const gusset = must(await agent.agentPrice({ token, spec: { ...C4, params: { ...C4.params, variant: 2 } } } as never));
  assert.notEqual(gusset.blank, glued.blank, `die 2 has its own blank (${glued.blank} / ${gusset.blank})`);
});

test("agent page: 'שליחת בקשה להצעה' opens a draft quote with the page's sale prices and the contact, and a task for sales; a name and a phone or e-mail are required", async () => {
  const p = await plant();
  const { token } = must(await agent.createAgentLink({ name: "דני" } as never));
  asUser("");
  fails(await agent.agentRequest({ token, spec: SPEC, contact: { name: "רונית" } } as never), /חסר טלפון או מייל/);
  const shown = await price(token);
  const { quoteNo } = must(await agent.agentRequest({ token, spec: SPEC, contact: { name: "רונית", company: "חברת בדיקה", phone: "050-1234567", note: "דחוף" } } as never));
  const q = (await raw(`select status, customer, payload from quotes where plant_id = $1 and quote_no = $2`, [p.plantId, quoteNo]))[0] as { status: string; customer: string; payload: string };
  assert.equal(q.status, "draft");
  assert.equal(q.customer, "חברת בדיקה");
  const payload = JSON.parse(q.payload) as { sale: number[]; tiers: number[] };
  assert.deepEqual(payload.tiers, [1000, 5000]);
  assert.deepEqual(payload.sale, shown.rows.map((r) => r.unit), "the draft carries the prices the agent saw");
  const task = (await raw(`select title, description, assignee_role, status from tasks where plant_id = $1 and title like 'בקשת הצעה מדף הסוכן%'`, [p.plantId]))[0] as { title: string; description: string; assignee_role: string; status: string };
  assert.equal(task.assignee_role, "sales");
  assert.equal(task.status, "todo");
  assert.match(task.title, new RegExp(quoteNo.replace("/", "\\/")));
  assert.match(task.description, /קישור "דני" \(מחיר בדף: עלות \+ 10%\)/);
  assert.match(task.description, /רונית · חברת בדיקה · 050-1234567/);
  assert.match(task.description, /הערה: דחוף/);
});

test("sheet choice (owner 22.10: the 11 sizes, \"שלא יהיה פחות מ 1000 ריצות\"): the cheapest per unit among sheets giving 1000+ sheets in the run; none does — the one with the most sheets; each quantity gets its own sheet", async () => {
  assert.equal(AGENT_SHEETS.length, 11);
  assert.deepEqual(AGENT_SHEETS.map((s) => `${s.w}/${s.l}`).sort(), ["36/102", "36/51", "36/90", "45/60", "45/72", "51/60", "51/72", "60/102", "60/90", "72/102", "72/90"].sort());
  // 80×40 on 36×51: (360 − 20) × (510 − 22), gap 4 → 4 × 11 = 44 one way, 7 × 5 = 35 the other
  assert.equal(gridUps({ w: 80, h: 40 }, { w: 36, l: 51 }), 44);
  const opts = [
    { name: "big", ups: 12, unitCost: 0.4 },
    { name: "mid", ups: 4, unitCost: 0.5 },
    { name: "small", ups: 1, unitCost: 0.9 },
  ];
  assert.equal(pickSheet(opts, 10_000)!.name, "mid", "12 up = 834 sheets < 1000: the cheapest with 1000+ sheets");
  assert.equal(pickSheet(opts, 20_000)!.name, "big", "12 up = 1667 sheets: the cheapest wins");
  assert.equal(pickSheet(opts, 600)!.name, "small", "no sheet reaches 1000: the most sheets");
  await plant();
  const { token } = must(await agent.createAgentLink({ name: "גיליונות" } as never));
  asUser("");
  const p = await price(token, { tiers: [1000, 10_000, 50_000] });
  assert.deepEqual(p.plan.map((x) => x.qty), [1000, 10_000, 50_000]);
  for (const x of p.plan) {
    assert.ok(AGENT_SHEETS.some((s) => `${s.w}×${s.l}` === x.sheet), x.sheet);
    if (x.qty >= 10_000) assert.ok(x.runs >= 1000, `${x.qty}: ${x.runs} sheets on ${x.sheet}`);
  }
  // 1,000 boxes: even the smallest sheet holds two — the sheet with the most sheets in the run
  assert.equal(p.plan[0]!.sheet, "36×51", JSON.stringify(p.plan[0]));
  assert.ok(p.plan[2]!.ups >= p.plan[0]!.ups, "a big run goes on a sheet with more ups");
  assert.match(p.svg, /^<svg/, "the die at the chosen sizes");
  assert.match(p.blank, /^\d+×\d+$/);
});

test("'שליחת הצעה ללקוח במייל' (owner 22.10): the customer's e-mail is required; the PDF goes from the plant's mailbox only to the address recorded with the quote, once; the task gets the PDF", async () => {
  const p = await plant();
  const { token } = must(await agent.createAgentLink({ name: "דני" } as never));
  const sent: { mail?: { to: string[]; subject: string; attachments?: { filename: string; content: Buffer }[] } }[] = [];
  await fakeGmailOut(p.plantId, sent as never);
  try {
    asUser("");
    fails(await agent.agentRequest({ token, spec: SPEC, mode: "send", contact: { name: "רונית", phone: "050-1234567" } } as never), /חסר מייל של הלקוח/);
    const { quoteNo } = must(await agent.agentRequest({ token, spec: SPEC, mode: "send", terms: "שוטף + 30", contact: { name: "רונית", company: "חברת בדיקה", email: "Ronit@Example.com" } } as never));
    fails(await agent.agentMailQuote({ token, quoteNo, pdf: Buffer.from("not a pdf").toString("base64") } as never), /לא תקין/);
    const pdf = Buffer.from("%PDF-1.4\n% test\n").toString("base64");
    const res = must(await agent.agentMailQuote({ token, quoteNo, pdf } as never));
    assert.equal(res.to, "ronit@example.com");
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0]!.mail!.to, ["ronit@example.com"], "only the recorded address");
    assert.match(sent[0]!.mail!.subject, new RegExp(`הצעת מחיר ${quoteNo.replace("/", "\\/")} — מפעל סוכנים`));
    assert.equal(sent[0]!.mail!.attachments![0]!.content.subarray(0, 5).toString("latin1"), "%PDF-");
    fails(await agent.agentMailQuote({ token, quoteNo, pdf } as never), /כבר נשלחה/);
    const task = (await raw(`select description from tasks where plant_id = $1 and title like $2`, [p.plantId, `%הצעה ${quoteNo}`]))[0] as { description: string };
    assert.match(task.description, /ההצעה נשלחת ללקוח במייל \(ronit@example\.com\)/);
    assert.match(task.description, /נשלח ללקוח \(ronit@example\.com\): /);
    // a request (not "send") has no address — nothing to mail
    const req = must(await agent.agentRequest({ token, spec: SPEC, contact: { name: "אבי", phone: "050-7654321" } } as never));
    fails(await agent.agentMailQuote({ token, quoteNo: req.quoteNo, pdf } as never), /לא נמצאה לשליחה/);
    // another link cannot mail this link's quote
    asUser(p.owner);
    const second = must(await agent.createAgentLink({ name: "אחר" } as never));
    asUser("");
    fails(await agent.agentMailQuote({ token: second.token, quoteNo, pdf } as never), /לא נמצאה לשליחה/);
  } finally {
    resetGmailOut();
  }
});

test("photo recognition when the AI is out (owner 23.10: \"תבדוק למה לא ניתן להשלים את הפעולה\" — the AI Gateway had no credit, 402): with an xAI key the photo goes straight to xAI (grok) and is recognised with a note to check the sizes; without one the agent is told to pick from the atlas instead of 'לא הצלחתי להשלים את הפעולה'; the owner gets ONE open task about the credit; the prepress die tool says the credit ran out; a timeout says to try again", async () => {
  const p = await plant();
  const { token } = must(await agent.createAgentLink({ name: "דני", marginPct: "" } as never));
  const images = [{ type: "image/jpeg", data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString("base64") }];
  const realFetch = globalThis.fetch;
  const env = { gw: process.env.AI_GATEWAY_API_KEY, xai: process.env.XAI_API_KEY };
  process.env.AI_GATEWAY_API_KEY = "test-gateway-key";
  delete process.env.XAI_API_KEY;
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { message: "A positive credit balance is required for all requests" } }), { status: 402 })) as typeof fetch;
    const r1 = await agent.agentPhoto({ token, images } as never);
    assert.equal(fails(r1), "זיהוי מהתמונה לא זמין כרגע. בחרו את סוג הקופסה מהאטלס והזינו את המידות");
    fails(await agent.agentPhoto({ token, images } as never));
    const tasks = (await raw(`select title, assignee_role, status from tasks where plant_id = $1 and title like 'נגמר הקרדיט%'`, [p.plantId])) as { title: string; assignee_role: string; status: string }[];
    assert.deepEqual(tasks.map((t) => [t.assignee_role, t.status]), [["owner", "todo"]], "one open task for the owner, not one per photo");
    asUser(p.owner);
    const { diePhoto } = await import("@/lib/mes/die-layout-api");
    fails(await diePhoto({ images } as never), /נגמר הקרדיט ב־AI Gateway/);
    globalThis.fetch = (async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }) as typeof fetch;
    fails(await agent.agentPhoto({ token, images } as never), /לקח יותר מדי זמן/);

    // owner 23.10: "אם נגמר הקרדיט אתה יכול לפנות ישירות ל xai לא דרך vercel" — with an xAI key, the same photo goes
    // straight to xAI's photo model and is recognised, with a note to check the sizes
    process.env.XAI_API_KEY = "test-xai-key";
    const answer = { features: ["גוף", "לשוניות סגירה"], style: "ste", fit: "exact", unexplained: [], L: 80, W: 40, D: 120, caliper: 0.45, rulerFound: true, confidence: "high", notes: "תיבה רגילה." };
    const seen: { url: string; model: string }[] = [];
    globalThis.fetch = (async (url: string, init?: { body?: string }) => {
      const model = String(JSON.parse(String(init?.body ?? "{}")).model ?? "");
      seen.push({ url: String(url), model });
      if (String(url).includes("ai-gateway")) return new Response(JSON.stringify({ error: { message: "A positive credit balance is required for all requests" } }), { status: 402 });
      return new Response(JSON.stringify({ model, choices: [{ message: { content: JSON.stringify(answer) } }] }), { status: 200 });
    }) as typeof fetch;
    const r = must(await agent.agentPhoto({ token, images } as never)) as { kind: string; style: string; L: number; W: number; D: number; note: string; backupNote: string };
    assert.deepEqual([r.kind, r.style, r.L, r.W, r.D], ["box", "ste", 80, 40, 120]);
    // GOLD-NEST 1.9.6 (26.10): the backup warning is its own field — the page shows it apart from what the recognition said
    assert.equal(r.backupNote, "זוהה במודל הגיבוי (grok) — כדאי לבדוק את המידות.");
    assert.doesNotMatch(r.note, /גיבוי/);
    assert.deepEqual(seen.filter((s) => s.url.includes("api.x.ai")).map((s) => s.model), ["grok-4-1-fast-non-reasoning"], "straight to xAI, its photo model");
    const open = (await raw(`select count(*)::int as n from tasks where plant_id = $1 and title like 'נגמר הקרדיט%' and status <> 'done'`, [p.plantId]))[0] as { n: number };
    assert.equal(open.n, 1, "still one open task for the owner to add credit");
  } finally {
    globalThis.fetch = realFetch;
    if (env.gw === undefined) delete process.env.AI_GATEWAY_API_KEY;
    else process.env.AI_GATEWAY_API_KEY = env.gw;
    if (env.xai !== undefined) process.env.XAI_API_KEY = env.xai;
  }
});

test("the holes read off the photo go into the die and its price (owner 26.10: \"תוסיף לסכין של סגנון שזוהה מתמונה את החורים וחצי הירח שנקראו מהתמונה, כדי שמחיר המבלט יכלול אותם\"): a recognised crash-lock box with 3 vents and a half-moon → the box comes with them, its die is drawn with them, the knife is longer with more interior cuts, the new die and every quantity cost more; without holes nothing changes", async () => {
  const p = await plant();
  const { token } = must(await agent.createAgentLink({ name: "חורים", marginPct: "" } as never));
  const { generateUnit } = (await import("@/lib/nest/engine/generator/index.mjs" as string)) as { generateUnit: (s: string, p: object) => { bbox: { w: number; h: number } } };
  const { readGenParams, newDieCost } = await import("@/lib/mes/rules/die-layout");
  const core = await import("@/lib/mes/pack-pricing.server");
  const P = { L: 89, W: 50, D: 130 };
  const { w, h } = generateUnit("crash", P).bbox;
  const ring = (cx: number, cy: number) => ({ shape: "circle", cx, cy, w: 8, h: 8, angle: 0 });
  const photoHoles = { size: [w, h], holes: [ring(w / 2, h / 2), ring(w / 2, h / 2 + 20), ring(w / 2, h / 2 - 20), { shape: "segment", cx: w / 2 + 30, cy: h / 2, w: 14, h: 5, angle: 90 }] };
  // recognition: GOLD-NEST answers a known style with the photo's holes → the box carries them, and its die shows them
  const reply = { kind: "ok", known: true, style: "crash", styleName: "תחתית אוטומטית", template: false, nearName: "", unexplained: [], blank: null, blankSize: "", blankError: "", blankWarnings: [], corrected: [], L: 89, W: 50, D: 130, caliper: 0.45, rulerFound: true, confidence: "high", notes: "", accuracy: "", count: 1, model: "fake", photoHoles };
  const box = await core.recognizeBox([], { plantId: p.plantId, who: "agent", read: async () => reply as never });
  assert.equal(box.kind, "box");
  assert.deepEqual(box.kind === "box" && box.photoHoles, photoHoles);
  const plainSvg = await core.boxSvg("crash", { ...P, material: "duplex" });
  assert.ok(box.kind === "box" && box.svg.length > plainSvg.length, "the die drawn with the holes");
  // the die: a longer knife and more interior cuts → a dearer new die
  const sheet = { w: 70, l: 100 };
  const plain = await core.nestBox("crash", { ...P, material: "duplex" }, sheet);
  const holed = await core.nestBox("crash", { ...P, material: "duplex", photoHoles } as never, sheet);
  console.log(`crash 89/50/130 on 70×100: cut ${plain.metrics.cutM} → ${holed.metrics.cutM} m, interior ${plain.metrics.interior} → ${holed.metrics.interior}, die ${newDieCost(plain.metrics).amount} → ${newDieCost(holed.metrics).amount}`);
  assert.ok(holed.metrics.cutM > plain.metrics.cutM, "a longer knife");
  assert.ok(holed.metrics.interior >= plain.metrics.interior + 4, "4 more cuts inside the unit");
  assert.ok(newDieCost(holed.metrics).amount > newDieCost(plain.metrics).amount, "a dearer new die");
  // the agent's price: the holes reach the price through the page's params (readGenParams keeps them, drops junk)
  assert.deepEqual(readGenParams({ ...P, photoHoles }).photoHoles, photoHoles);
  assert.equal(readGenParams({ photoHoles: [1, 2] }).photoHoles, undefined);
  const CR = { ...SPEC, style: "crash", styleName: "תחתית אוטומטית", params: P, glue: "" };
  const without = must(await agent.agentPrice({ token, spec: CR } as never));
  const withHoles = must(await agent.agentPrice({ token, spec: { ...CR, params: { ...P, photoHoles } } } as never));
  assert.ok(withHoles.rows[0]!.total > without.rows[0]!.total, `the price includes the holes (${without.rows[0]!.total} → ${withHoles.rows[0]!.total})`);
  assert.deepEqual(must(await agent.agentPrice({ token, spec: CR } as never)).rows, without.rows, "without holes: the same as before");
});

/** PNG צבעוני (RGB) — תמונה אמיתית לקו המתאר של GOLD-NEST */
function png(w: number, h: number, color: (x: number, y: number) => [number, number, number]): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b] = color(x, y);
      raw.set([r, g, b], y * (w * 3 + 1) + 1 + x * 3);
    }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

test("a refused photo says why and how to retake it (GOLD-NEST 1.9.6, 26.10: the owner's cone photos were refused for clutter): the box touching the frame → the agent reads that reason and 'על משטח כהה, בלי חפצים לידה, וסרגל לידה ולא עליה'; a technical reason never shows", async () => {
  await plant();
  const { token } = must(await agent.createAgentLink({ name: "רונן", marginPct: "" } as never));
  // a white blank on a dark table, cut off by the left edge of the photo
  const photo = png(400, 300, (x, y) => (x < 250 && y > 60 && y < 240 ? [235, 235, 235] : [40, 40, 40]));
  const images = [{ type: "image/png", data: photo.toString("base64") }];
  const answer = { features: [], style: "none", fit: "none", unexplained: [], L: 0, W: 0, D: 0, caliper: 0.5, rulerFound: false, confidence: "low", notes: "לא ברור." };
  const realFetch = globalThis.fetch;
  const env = { gw: process.env.AI_GATEWAY_API_KEY, xai: process.env.XAI_API_KEY };
  delete process.env.AI_GATEWAY_API_KEY;
  process.env.XAI_API_KEY = "test-xai-key";
  try {
    globalThis.fetch = (async (_url: string, init?: { body?: string }) => {
      const model = String(JSON.parse(String(init?.body ?? "{}")).model ?? "");
      return new Response(JSON.stringify({ model, choices: [{ message: { content: JSON.stringify(answer) } }] }), { status: 200 });
    }) as typeof fetch;
    const r = must(await agent.agentPhoto({ token, images } as never)) as { kind: string; text: string };
    assert.equal(r.kind, "retry");
    assert.match(r.text, /^הקופסה נוגעת בשולי התמונה/);
    assert.match(r.text, /על משטח כהה, בלי חפצים לידה, וסרגל לידה ולא עליה — או הזינו מידות ידנית$/);
  } finally {
    globalThis.fetch = realFetch;
    if (env.gw === undefined) delete process.env.AI_GATEWAY_API_KEY;
    else process.env.AI_GATEWAY_API_KEY = env.gw;
    if (env.xai === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = env.xai;
  }
  // only what the one taking the photo can fix: GOLD-NEST's geometry and errors stay out
  const { photoIssue } = await import("@/lib/nest/nest.server");
  assert.equal(photoIssue("נייר או סרגל מונחים על הקופסה ומסתירים חלק מקו המתאר"), "נייר או סרגל מונחים על הקופסה ומסתירים חלק מקו המתאר");
  assert.equal(photoIssue("מידת הפריסה לא נקראה מהתמונה: אין לקו המתאר קנה מידה"), "");
  assert.equal(photoIssue("התמונה לא נקראה: Cannot read properties of undefined"), "");
});

test("WhatsApp quote is a PDF (owner 23.10: \"כל הצעת מחיר צריכה להיות PDF\"): mode whatsapp opens the quote with a phone and no e-mail, the sales task says it goes out on WhatsApp as a PDF; the page's PDF is kept and linked in the task; not a PDF, or another link's quote — refused; nothing is mailed", async () => {
  const p = await plant();
  const { token } = must(await agent.createAgentLink({ name: "דני", marginPct: "" } as never));
  const other = must(await agent.createAgentLink({ name: "רוני", marginPct: "" } as never)).token;
  const { quoteNo } = must(await agent.agentRequest({ token, spec: SPEC, mode: "whatsapp", terms: "מזומן", contact: { name: "יוסי", company: "חברת וואטסאפ", phone: "050-1234567" } } as never));
  const [row] = (await raw(`select email, mailed_at from agent_quotes where plant_id = $1 and quote_no = $2`, [p.plantId, quoteNo])) as { email: string; mailed_at: Date | null }[];
  assert.deepEqual([row!.email, row!.mailed_at], ["", null]);
  const task = async () => ((await raw(`select description from tasks where plant_id = $1 and title like $2`, [p.plantId, `%הצעה ${quoteNo}`]))[0] as { description: string }).description;
  assert.match(await task(), /ההצעה נשלחת ללקוח בוואטסאפ כ־PDF/);
  fails(await agent.agentSaveQuotePdf({ token, quoteNo, pdf: Buffer.from("not a pdf").toString("base64") } as never), /לא תקין/);
  fails(await agent.agentSaveQuotePdf({ token: other, quoteNo, pdf: Buffer.from("%PDF-1.4\n").toString("base64") } as never), /לא נמצאה/);
  const saved = must(await agent.agentSaveQuotePdf({ token, quoteNo, pdf: Buffer.from("%PDF-1.4\n% test\n").toString("base64") } as never));
  assert.ok(saved.url, "a link to the kept PDF");
  assert.ok((await task()).includes(`ה־PDF לוואטסאפ: ${saved.url}`));
  fails(await agent.agentMailQuote({ token, quoteNo, pdf: Buffer.from("%PDF-1.4\n").toString("base64") } as never), /לא נמצאה לשליחה/);
});

test("every agent pricing (owner 23.10: \"כל תמחור שבוצע תשלח הפריסה והתחשיב אלי למייל. מידת הנייר שהייתה וכל פרטי ההצעה. ההצעה תכנס גם לניהול ההצעות מחיר באתר\"): a draft quote in the quote list; pricing the same box again updates it, and the request continues it; another box — another quote; the owner gets a mail per pricing with the sheet, ups, runs, cost, price, margin and cost lines, and the layout PDF", async () => {
  const p = await plant();
  const { token } = must(await agent.createAgentLink({ name: "דני", marginPct: "" } as never));
  const sent: { mail?: { to: string[]; subject: string; text: string; attachments?: { filename: string; content: Buffer }[] } }[] = [];
  await fakeGmailOut(p.plantId, sent as never);
  const quotesOf = async () => (await raw(`select quote_no, customer, total, status from quotes where plant_id = $1 order by quote_no`, [p.plantId])) as { quote_no: string; customer: string; total: string; status: string }[];
  try {
    asUser("");
    const pricingId = crypto.randomUUID();
    must(await agent.agentPrice({ token, spec: SPEC, pricingId } as never));
    let list = await quotesOf();
    assert.equal(list.length, 1, "the pricing is a quote");
    assert.deepEqual([list[0]!.customer, list[0]!.status], ["תמחור סוכן · דני", "draft"]);
    const no = list[0]!.quote_no;
    assert.equal(sent.length, 1, "a mail to the owner");
    const m = sent[0]!.mail!;
    const ownerEmail = ((await raw(`select email from "user" where id = $1`, [p.owner]))[0] as { email: string }).email;
    assert.deepEqual(m.to, [ownerEmail]);
    assert.match(m.subject, new RegExp(`תמחור מדף הסוכן: .*דני · הצעה ${no.replace("/", "\\/")}`));
    for (const re of [/תמחור מדף הסוכן — דני \(מרווח 10% על העלות\)/, /הקופסה: תיבה רגילה 80×40×120/, /■ 1,000 יח׳ — גיליון \d+×\d+ ס״מ · \d+ יח׳ במבלט · [\d,]+ גיליונות בריצה/, /עלות ליחידה ₪[\d.]+ · מחיר ליחידה ₪[\d.]+ · סה״כ ₪[\d,.]+ · מרווח [\d.]+%/, /- נייר: ₪/, /■ 5,000 יח׳/])
      assert.match(m.text, re);
    // owner 24.10: the calc as a table in the style of the plant's Excel quotes, and the same table as a file for Excel
    const html = (m as { html?: string }).html ?? "";
    assert.match(html, /<table dir="rtl"/);
    for (const label of ["מחיר ליחידה", "כמות", "גודל הנייר", "גיליונות", "נייר", "שטאנץ גיליון", "עלות", "יח׳ במבלט", "מחיר הנייר לטון"]) assert.ok(html.includes(`>${label}</th>`), label);
    const csvFile = (m.attachments ?? []).find((a) => a.filename.endsWith(".csv"));
    assert.ok(csvFile && /^תחשיב \d+-Q\d+\.csv$/.test(csvFile.filename), "the calc for Excel");
    assert.match(csvFile!.content.toString("utf8"), /^\uFEFFמחיר ליחידה,/);
    assert.ok((m.attachments ?? []).filter((a) => a.filename.endsWith(".pdf")).length >= 1, "the layout");
    for (const a of (m.attachments ?? []).filter((x) => x.filename.endsWith(".pdf"))) {
      assert.match(a.filename, /^פריסה \d+-Q\d+ \d+×\d+\.pdf$/);
      assert.equal(a.content.subarray(0, 5).toString("latin1"), "%PDF-");
    }
    // the same box again (another quantity) — the same quote, updated; the mail says so
    must(await agent.agentPrice({ token, spec: { ...SPEC, tiers: [1000, 5000, 10000] }, pricingId } as never));
    list = await quotesOf();
    assert.equal(list.length, 1, "no second quote for the same box");
    assert.equal(sent.length, 2);
    assert.match(sent[1]!.mail!.text, /\(עדכון של אותה קופסה\)/);
    assert.match(sent[1]!.mail!.text, /■ 10,000 יח׳/);
    // the request continues the same quote, now with the customer
    const req = must(await agent.agentRequest({ token, spec: SPEC, pricingId, contact: { name: "רונית", company: "חברת בדיקה", phone: "050-1234567" } } as never));
    assert.equal(req.quoteNo, no);
    list = await quotesOf();
    assert.deepEqual(list.map((q) => [q.quote_no, q.customer]), [[no, "חברת בדיקה"]]);
    // another box — another quote
    must(await agent.agentPrice({ token, spec: { ...SPEC, params: { L: 100, W: 60, D: 150 } }, pricingId: crypto.randomUUID() } as never));
    assert.equal((await quotesOf()).length, 2);
  } finally {
    resetGmailOut();
  }
});

test("a customer link to the quote PDF (owner 24.10: \"וואטסאפ לא נפתח\" — a browser that will not share the PDF file sends WhatsApp a link): saving the PDF gives a random link that opens that PDF without signing in; only its hash is kept; a wrong or expired code is not found", async () => {
  const p = await plant();
  const { token } = must(await agent.createAgentLink({ name: "דני", marginPct: "" } as never));
  const { quoteNo } = must(await agent.agentRequest({ token, spec: SPEC, mode: "whatsapp", terms: "מזומן", contact: { name: "יוסי", phone: "050-1234567" } } as never));
  const pdf = Buffer.from("%PDF-1.4\n% the quote\n");
  const { shareUrl } = must(await agent.agentSaveQuotePdf({ token, quoteNo, pdf: pdf.toString("base64") } as never));
  const m = shareUrl.match(/^\/api\/quote\/([A-Za-z0-9_-]{32})$/);
  assert.ok(m, shareUrl);
  const [row] = (await raw(`select share_hash from agent_quotes where plant_id = $1 and quote_no = $2`, [p.plantId, quoteNo])) as { share_hash: string }[];
  assert.ok(row!.share_hash && row!.share_hash !== m![1], "only the hash is kept");
  asUser("");
  const res = await share.quotePdfByLink(m![1]!);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/pdf");
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), pdf);
  assert.equal((await share.quotePdfByLink(`${m![1]}.pdf`)).status, 200, "with .pdf too");
  assert.equal((await share.quotePdfByLink("x".repeat(32))).status, 404);
  assert.equal((await share.quotePdfByLink("../../etc")).status, 404);
  await raw(`update agent_quotes set share_until = now() - interval '1 day' where plant_id = $1 and quote_no = $2`, [p.plantId, quoteNo]);
  assert.equal((await share.quotePdfByLink(m![1]!)).status, 404, "expired");
});

test("the calc as in the plant's Excel quotes (owner 24.10: \"תשלח לי את זה בטבלה בסגנון הצעות המחיר שסרקת ממני בקבצי ה אקסל\"): a column per quantity; price per unit, quantity, sheet size and price, sheets on top; the stations in the template's order with their Excel names, an unused one empty; cost, price, cost per unit, margin and ups at the bottom; a station outside the template only when used; the same as a CSV that opens in Excel", () => {
  const tier = (qty: number, ups: number, extra: { id: string; label: string; amount: number }[] = []) => ({
    qty,
    sheetName: "72×102",
    ups,
    sheets: qty / ups + 250,
    sheetCost: 1.234,
    lines: [
      { id: "paper", label: "נייר", amount: 600 },
      { id: "print", label: "הדפסה", amount: 800 },
      { id: "die", label: "שטאנץ", amount: 700 },
      { id: "glue", label: "הדבקה", amount: 450 },
      ...extra,
    ],
    cost: 2550 + extra.reduce((s, l) => s + l.amount, 0),
    unitCost: 2.55,
    unit: 2.805,
    total: qty * 2.805,
  });
  const rows = calcSheet([tier(1000, 4), tier(5000, 4, [{ id: "uv", label: "UV משי", amount: 300 }, { id: "x-rush", label: "דחוף", amount: 100 }])]);
  const labels = rows.map((r) => r.label);
  assert.deepEqual(labels.slice(0, 5), ["מחיר ליחידה", "כמות", "גודל הנייר", "מחיר גיליון", "גיליונות"]);
  const stations = labels.slice(5, labels.indexOf("עלות"));
  assert.deepEqual(stations, ["נייר", "הדפסה", "לכת מים", "הטבעה", "למינציה", "UV", "שטאנץ גיליון", "חלון", "הצמדה", "הדבקה", "פירוק", "הבלטה", "אריזה", "ידית", "פלטות", "מבלט", "משלוח", "דחוף"]);
  assert.ok(!stations.includes("חיתוך"), "a station outside the template only when used");
  assert.deepEqual(labels.slice(-5), ["עלות", "מחיר", "עלות ליחידה", "מרווח", "יח׳ במבלט"]);
  assert.deepEqual(rows.find((r) => r.label === "לכת מים")!.cells, [null, null], "unused — its name and empty cells, as in the Excel");
  assert.deepEqual(rows.find((r) => r.label === "UV")!.cells, [null, 300]);
  assert.deepEqual(rows.find((r) => r.label === "מרווח")!.cells, [10, 10]);
  const html = calcSheetHtml(rows, [["משקל מרחבי", "350 גר׳"]], "תיבה · הצעה 26/Q00001");
  assert.match(html, /<table dir="rtl"/);
  assert.match(html, /<th[^>]*>כמות<\/th><td[^>]*>1,000<\/td><td[^>]*>5,000<\/td>/);
  assert.match(html, /<th[^>]*>שטאנץ גיליון<\/th><td[^>]*>₪700<\/td>/);
  assert.match(html, /<th[^>]*>משקל מרחבי<\/th><td[^>]*>350 גר׳<\/td>/);
  const csv = calcSheetCsv(rows, [["משקל מרחבי", "350 גר׳"]]);
  assert.ok(csv.startsWith("\uFEFF"), "UTF-8 with BOM — Hebrew opens right in Excel");
  assert.match(csv, /\r\nכמות,1000,5000\r\n/);
  assert.match(csv, /\r\nלכת מים,,\r\n/);
});

test("agent page board step (owner 24.10, marked on the phone: \"ממה\" → \"חומר\", \"מוצמד, למשלוח\" + \"3 מ״מ\"): each flute says its thickness, the same as the die engine builds it", async () => {
  const { AGENT_MATERIALS } = await import("@/lib/mes/rules/agent");
  const { MATERIALS } = (await import("@/lib/nest/engine/generator/materials.mjs")) as unknown as { MATERIALS: Record<string, { caliper: { def: number } }> };
  for (const id of ["E", "B"] as const) {
    const m = AGENT_MATERIALS.find((x) => x.id === id)!;
    assert.ok(m.hint.endsWith(` · ${MATERIALS[id]!.caliper.def} מ״מ`), `${id}: ${m.hint}`);
  }
  assert.equal(AGENT_MATERIALS.find((x) => x.id === "B")!.hint, "מוצמד, למשלוח · 3 מ״מ");
});

test("finish choices (owner 24.10: \"לחיצה על כל אחד תפתח אפשרות בחירה, לדוגמא: UV מוגבה, או רגיל. למינציה: מט/מבריק או סופט/אנטי סקראצ'\"): every finish has its own choices — a new price book has them at the finish's own price, a book saved before gets them at its own setup, a list the owner emptied stays empty; the agent page shows them (names only) and a chosen one is in the quote's finishes", async () => {
  const { defaultRules, parseRules } = await import("@/lib/mes/quote-rules");
  type Book = ReturnType<typeof defaultRules>;
  const names = (book: Book, id: string) => book.stations.find((s) => s.stepId === id)!.options.map((o) => o.name);
  const fresh = defaultRules();
  assert.deepEqual(names(fresh, "lam"), ["מט", "מבריק", "סופט טאץ׳", "אנטי סקראץ׳"]);
  assert.deepEqual(names(fresh, "uv"), ["רגיל", "מוגבה"]);
  for (const id of ["foil", "emboss", "varnish", "window", "handle"]) assert.ok(names(fresh, id).length >= 2, id);
  // priced as the finish itself until the owner prices each one: the normal grade's setup, the run by the grade (0)
  const uv = fresh.stations.find((s) => s.stepId === "uv")!;
  assert.deepEqual(uv.options.map((o) => [o.setup, o.run]), [[uv.setup.normal, 0], [uv.setup.normal, 0]]);
  // a book saved before 24.10 (no marker) with its UV setup edited and no choices → the choices, at its own setup
  const old = JSON.parse(JSON.stringify(fresh)) as Record<string, unknown> & Book;
  delete (old as Record<string, unknown>).finishChoices;
  old.stations = old.stations.map((s) => (s.stepId === "uv" ? { ...s, setup: { easy: 600, normal: 650, hard: 700 }, options: [] } : s.stepId === "lam" ? { ...s, options: [] } : s));
  const got = parseRules(old);
  assert.deepEqual(got.stations.find((s) => s.stepId === "uv")!.options.map((o) => [o.name, o.setup]), [["רגיל", 650], ["מוגבה", 650]]);
  assert.equal(names(got, "lam").length, 4);
  // saved after that: the owner emptied lamination's list — it stays empty
  assert.deepEqual(names(parseRules({ ...got, stations: got.stations.map((s) => (s.stepId === "lam" ? { ...s, options: [] } : s)) }), "lam"), []);
  // the agent page: hot foil's choices from the book (the plant priced only lamination and UV); a chosen one in the quote
  await plant();
  const { token } = must(await agent.createAgentLink({ name: "דנה", marginPct: "" } as never));
  asUser("");
  const open = must(await agent.agentOpen({ token } as never));
  assert.deepEqual(open.finishes.find((f) => f.id === "foil")!.choices.map((c) => c.name), ["זהב", "כסף", "הולוגרמה", "צבע אחר"]);
  assert.doesNotMatch(JSON.stringify(open), /"(run|setup|ton|area)"/, "no rates leave the server");
  const foil = await price(token, { finishes: { lam: "matte", foil: "silver" } });
  assert.match(foil.finishesText, /למינציה מט · הטבעה חמה כסף/);
  assert.ok(foil.rows[0]!.unit > (await price(token)).rows[0]!.unit, "hot foil is priced");
});

test("agent page = the site's quote screen (owner 24.10: \"הניהול אמור להיות מאותו דף זהה. ההכנות וכל בסיס התמחור זהה\"): one price book, ניהול → מחירון — the quote the pricing opened, opened on the site and priced there, costs exactly what the agent was priced on (+ the link's margin); the book's waste and setups count in both, as in a new quote on the site", async () => {
  const { calcQuote, emptyQuote } = await import("@/lib/mes/quote");
  const p = await plant();
  const book0 = must(await quotes.getQuoteRules());
  // the owner's own numbers: waste 400 sheets (the opening is 250), die-cut setup 1,100 / 1,300 / 1,500
  must(await quotes.saveQuoteRules({ ...book0, waste: 400, stations: book0.stations.map((s) => (s.stepId === "die" ? { ...s, setup: { easy: 1100, normal: 1300, hard: 1500 } } : s)) } as never));
  const { token } = must(await agent.createAgentLink({ name: "השוואה", marginPct: "" } as never));
  asUser("");
  const pricingId = crypto.randomUUID();
  const got = must(await agent.agentPrice({ token, spec: { ...SPEC, finishes: { lam: "soft", uv: "raised" }, tiers: [5000] }, pricingId } as never));
  // the site: the quote list → that quote → its screen prices it with the plant's book
  asUser(p.owner);
  const quoteId = ((await raw(`select quote_id from agent_quotes where pricing_id = $1`, [pricingId]))[0] as { quote_id: string }).quote_id;
  const opened = must(await quotes.getQuote(quoteId as never)).quote;
  const book = must(await quotes.getQuoteRules());
  assert.equal(opened.input.waste, 400, "the book's waste — as a new quote on the site starts (emptyQuote + the book's waste)");
  assert.equal(emptyQuote().waste, 250);
  const site = calcQuote(opened.input, book, null).tiers[0]!;
  assert.equal(got.rows[0]!.unit, customerUnit(site.unitCost * 1.1), `agent ${got.rows[0]!.unit} = site ${site.unitCost} + 10%`);
  // the setups are the book's: the die-cut line carries the setup of its level, the chosen UV its own
  const die = site.lines.find((l) => l.id === "die")!;
  assert.match(die.grade, new RegExp(`הכנה ${({ easy: 1100, normal: 1300, hard: 1500 } as Record<string, number>)[die.level]}`), die.grade);
  assert.match(site.lines.find((l) => l.id === "uv")!.grade, /^מוגבה · .*הכנה 700/);
  assert.match(site.lines.find((l) => l.id === "lam")!.grade, /^סופט טאץ׳/);
});

test("sheet choice (owner 24.10: \"בחירת הגיליון תתקן\"): a sheet the quick bounding-box estimate under-counts is still tried — a tuck box fits 4 on 45×60 though the grid says 2, so 4,000 boxes go on 45×60 (same 4-up, smaller sheet), not 51×60; the choice equals the best real layout of every sheet", async () => {
  const { priceBox, nestBox, boxParams } = await import("@/lib/mes/pack-pricing.server");
  const { defaultRules } = await import("@/lib/mes/quote-rules");
  const { calcQuote } = await import("@/lib/mes/quote");
  const { agentQuoteInput, pickSheet, gridUps } = await import("@/lib/mes/rules/agent");
  const spec = { style: "ste", styleName: "", params: { L: 80, W: 40, D: 120 }, material: "duplex" as const, gsm: 350, colors: 4, pantones: 0, finishes: {}, glue: "straight", tiers: [4000] };
  const sheets = [{ w: 51, l: 60 }, { w: 45, l: 60 }];
  const book = defaultRules();
  const n = await import("@/lib/nest/nest.server");
  const { readGenParams } = await import("@/lib/mes/rules/die-layout");
  const job = (await n.loadJob({ kind: "gen", style: "ste", params: readGenParams(boxParams(spec)) })) as unknown as { types: { bbox: { w: number; h: number } }[] };
  assert.deepEqual(sheets.map((s) => gridUps(job.types[0]!.bbox, s)), [4, 2], "the quick estimate");
  const got = await priceBox({ spec, book, sheets, marginPct: 10, by: "test" });
  assert.deepEqual([got.plan[0]!.sheet, got.plan[0]!.ups], ["45×60", 4], JSON.stringify(got.plan));
  // brute force: the real layout of every sheet → the same choice
  const real = await Promise.all(sheets.map(async (sheet) => ({ sheet, ups: (await nestBox("ste", boxParams(spec), sheet, "test")).ups })));
  const best = pickSheet(real.map((r) => ({ ...r, unitCost: calcQuote({ ...agentQuoteInput(spec, r.ups, r.sheet, book), sale: [] }, book, null).tiers[0]!.unitCost })), 4000)!;
  assert.equal(`${best.sheet.w}×${best.sheet.l}`, got.plan[0]!.sheet);
});

test("sheet choice, interlocking (owner 24.10): an ear tray fits 6 on 60×90 though the bounding box says 4 — 20,000 trays go on 60×90 (6-up), not 60×102 (6-up, bigger sheet)", async () => {
  const { priceBox } = await import("@/lib/mes/pack-pricing.server");
  const { defaultRules } = await import("@/lib/mes/quote-rules");
  const { AGENT_SHEETS } = await import("@/lib/mes/rules/agent");
  const spec = { style: "trayEars", styleName: "", params: { L: 200, W: 150, D: 50 }, material: "duplex" as const, gsm: 350, colors: 4, pantones: 0, finishes: {}, glue: "straight", tiers: [1000, 3000, 5000, 10000, 20000] };
  const got = await priceBox({ spec, book: defaultRules(), sheets: AGENT_SHEETS, marginPct: 10, by: "test" });
  const at = got.plan.find((p) => p.qty === 20000)!;
  assert.deepEqual([at.sheet, at.ups], ["60×90", 6], JSON.stringify(got.plan));
});
