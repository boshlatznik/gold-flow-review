// Quotes as a module of their own (the owner 13.12.2026: "הצעות מחיר צריכות להיות מודול נפרד. ואינם חלק מהליבה. ולכן מחירון אינו נדרש
// בשלב זה"). The module `quotes` owns the quote screen (/quote), the price book (ניהול → מחירון, with the sales-agent pricing links)
// and every quote server function. On by default (no row = on), so no plant that prices today loses anything; a plant opened through
// /start gets a row switched off unless its owner ticks "הצעות מחיר". Off: no screen, no tab, no menu entry, every quote function
// refuses, "העתק מהצעה" has nothing to offer, an agent pricing link stops working, the home counters go. The data stays.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as mods from "@/modules/api";
import * as quotes from "@/lib/mes/quote-api";
import * as agent from "@/lib/mes/api/agent";
import { emptyQuote, type QuoteInput } from "@/lib/mes/quote";
import { loadMember, plantHasModule } from "@/lib/mes/api/core";
import { navFor } from "@/lib/mes/rules/admin-nav";
import { canOpen, canTab } from "@/lib/mes/rules/roles";
import { DEFAULT_ON_IDS } from "@/modules/registry";
import { emptyDraft, START_MODULES } from "@/lib/mes/rules/onboarding";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const OFF = /מודול הצעות מחיר לא פעיל במפעל/;
function refused(r: R<unknown>, name: string, re: RegExp = OFF) {
  assert.equal(r.ok, false, `${name} should refuse`);
  assert.match((r as { error: string }).error, re, name);
}
const menu = (who: Parameters<typeof navFor>[0]) => navFor(who).flatMap((g) => g.items.map((i) => i.id));

async function plant() {
  const uid = `qm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@t.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: `מפעל הצעות ${uid}` }));
  return { uid, plantId };
}

function input(): QuoteInput {
  const q = emptyQuote();
  return { ...q, customer: "לקוח מודול", itemCode: "QM-1", description: "קופסה", qty: 1000, ups: 2, sheetW: 70, sheetL: 100, gsm: 300, steps: { ...q.steps, print: true }, tiers: [1000], sale: [1] };
}

test("on by default: a plant with no row prices as before (screen, price book tab, menu, functions)", async () => {
  assert.ok(DEFAULT_ON_IDS.includes("quotes"));
  const p = await plant();
  const me = (await loadMember(p.uid))!;
  assert.equal(await plantHasModule(p.plantId, "quotes"), true);
  assert.ok(canOpen(me, "/quote") && canTab(me, "price"));
  const shown = menu({ ...me, machines: [] });
  assert.ok(shown.includes("quote") && shown.includes("price"), shown.join(","));
  must(await quotes.getQuoteRules());
  const saved = must(await quotes.saveQuote({ input: input(), id: "" } as never));
  assert.ok(must(await quotes.listQuotes()).some((q) => q.id === saved.id));
  const home = must(await api.roleHome());
  assert.ok(home.find((s) => s.role === "sales")!.stats.some((s) => s.to === "/quote"), "home counters while on");
});

test("switched off: screen, tab, menu and every quote function are gone; copy-from-quote offers nothing; data stays", async () => {
  const p = await plant();
  const saved = must(await quotes.saveQuote({ input: input(), id: "" } as never));
  const link = must(await agent.createAgentLink({ name: "סוכן", marginPct: 10 } as never));
  must(await agent.agentOpen({ token: link.token } as never));

  must(await mods.setModule({ id: "quotes", enabled: false }));
  const me = (await loadMember(p.uid))!;
  assert.deepEqual(me.modulesOff, ["quotes"]);
  assert.equal(await plantHasModule(p.plantId, "quotes"), false);
  assert.equal(canOpen(me, "/quote"), false, "by address too");
  assert.equal(canTab(me, "price"), false, "price book tab");
  const shown = menu({ ...me, machines: [] });
  assert.ok(!shown.includes("quote") && !shown.includes("price"), shown.join(","));

  refused(await quotes.getQuoteRules(), "getQuoteRules");
  refused(await quotes.saveQuote({ input: input(), id: "" } as never), "saveQuote");
  refused(await quotes.getQuote({ id: saved.id } as never), "getQuote");
  refused(await quotes.searchQuotes({ q: "" } as never), "searchQuotes");
  refused(await quotes.convertQuote({ id: saved.id } as never), "convertQuote");
  refused(await agent.listAgentLinks(), "listAgentLinks");
  refused(await agent.createAgentLink({ name: "עוד", marginPct: 10 } as never), "createAgentLink");
  // the agent's page answers like a dead link, and says nothing about modules to someone outside the plant
  refused(await agent.agentOpen({ token: link.token } as never), "agentOpen", /הקישור לא בתוקף/);
  // the core screens that offer "העתק מהצעה" get an empty list, not an error
  assert.deepEqual(must(await quotes.listQuotes()), []);
  refused(
    await api.advanceOrder({ orderId: "x", qty: 1, gross: 1, jobType: "רגיל", linked: "", sourceWoId: "", sourceQuoteId: saved.id } as never),
    "advanceOrder from a quote",
  );
  refused(await api.applySharedProcess({ woIds: ["x"], mode: "quote", sourceQuoteId: saved.id, sourceWoId: "", centers: [] } as never), "applySharedProcess from a quote");
  const home = must(await api.roleHome());
  assert.ok(!home.find((s) => s.role === "sales")!.stats.some((s) => s.to === "/quote"), "no quote counters on the home screen");

  // switched on again: the quote and the link are where they were
  must(await mods.setModule({ id: "quotes", enabled: true }));
  assert.ok(must(await quotes.listQuotes()).some((q) => q.id === saved.id));
  must(await agent.agentOpen({ token: link.token } as never));
});

test("/start: quotes are offered unticked, so a new plant needs no price book", () => {
  assert.deepEqual(START_MODULES.find((m) => m.id === "quotes"), { id: "quotes", on: false });
  assert.equal(emptyDraft().modules.includes("quotes"), false);
});
