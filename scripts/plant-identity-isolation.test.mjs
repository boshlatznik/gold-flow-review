// A new plant must never print or send in the reference plant's name (אות הזהב; CTO 9.12.2026, self-setup SaaS gap review).
// Its identity lives in its own row of plant_profile (migration 0351, filled from the constants the code had), and every document reads
// it from there (src/lib/mes/rules/plant-profile.ts). This test fails when the reference plant's name, domain, tax id, logo, city or phone
// shows up in src/ again:
//   • in the documents, the pallet sign, the tech sheet and the mail recipient code: never (ZERO);
//   • anywhere else in src/: only the files below, each at most the count it had on 9.12.2026. The count may only go down; a new file fails.
//     Those are not documents: mail intake that recognises "our own" mail by domain, AI prompts that tell the model who "we" are, sample
//     data, a list of delivery areas. Each is its own follow-up (a per-plant mail domain / prompt), named in the PR's report to the CTO.
// The migration (migrations/0351_plant_profile.sql) and the tests are outside src/ and hold the reference values on purpose.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

export const PATTERN = /gold-letter|51-900003-8|519000038|goldletter-logo|נתניה|8822250|8846941/g;

/** Must stay at zero: every place a plant's document, sign or mail recipient list is drawn */
const ZERO = [
  "src/components/delivery-docs.tsx",
  "src/components/packing-list.tsx",
  "src/components/quote-doc.tsx",
  "src/components/pallet-sign.tsx",
  "src/components/coc-sheet.tsx",
  "src/components/tech-sheet.tsx",
  "src/components/hash-reports.tsx",
  "src/components/plant-profile-settings.tsx",
  "src/routes/_app/order-print.$code.tsx",
  "src/routes/_app/order.tsx",
  "src/lib/mes/api/materials.ts",
  "src/modules/meals/server/automation.server.ts",
  "src/lib/mes/rules/plant-profile.ts",
  "src/lib/mes/plant-profile.server.ts",
  "src/lib/mes/plant-profile-context.tsx",
  "src/lib/mes/api/plant-profile.ts",
  "src/lib/mes/rules/note-mail.ts",
  "src/lib/mes/api/delivery-mail.ts",
  "src/lib/mes/api/notes-mail.ts",
  "src/lib/mes/api/note-auto-mail.server.ts",
];

/** In those files the plant's name itself is not printed either (comments may still say whose behaviour a rule keeps) */
export const NAME = /אות הזהב|Gold ?Letter/;
export function namedInCode(text) {
  return text
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line))
    .map((line) => line.replace(/\/\/.*$/, ""))
    .filter((line) => NAME.test(line));
}

/** Known, not a document, may only shrink (file → most hits allowed) */
const KNOWN = {
  "src/lib/mes/ai/order-score.ts": 3, // "our" tax id / domain is not a customer (intake scoring)
  "src/lib/mes/api/copy.ts": 1, // our tax id is not a job number in a copied text
  "src/lib/mes/api/mail.ts": 1, // a reply never goes to our own domain
  "src/lib/mes/catalog.ts": 1, // demo order's ship-to city
  "src/lib/mes/company-lookup.ts": 2, // we are not a customer (by tax id)
  "src/lib/mes/mail/customer-rules.ts": 4, // intake: our own domain
  "src/lib/mes/mail/graph.ts": 2, // MAIL_DOMAIN default
  "src/lib/mes/mail/order-gate.server.ts": 2, // AI prompt: who "we" are
  "src/lib/mes/mail/outgoing.ts": 4, // intake: mail written by our staff
  "src/lib/mes/mail/partners.server.ts": 1, // OWN_DOMAIN
  "src/lib/mes/mail/send.server.ts": 1, // replyRecipient default domain
  "src/lib/mes/mail/thread-state.server.ts": 1, // OUR_DOMAIN
  "src/lib/mes/po-read.ts": 8, // reading a PO: our own documents and tax id
  "src/lib/mes/quote.ts": 1, // delivery area list (a city name)
  "src/lib/mes/rules/customer-search.ts": 2, // we are not a customer
  "src/lib/mes/rules/hash-customers.ts": 1, // our addresses dropped from Hashavshevet cards
  "src/lib/mes/rules/intake-triage.ts": 1, // intake: our own domain
  "src/lib/mes/rules/tax-id.ts": 1, // our tax id is not a customer's
  "src/modules/trial_demo/rules/trial-privacy.ts": 4, // a trial plant's text never names us (moved with the trial module, #466)
  "src/lib/mes/scan-read.ts": 9, // AI prompt (a trial plant already gets its own name, orderPrompt)
  "src/lib/mes/suggest.ts": 3, // sample customers' cities
  "src/routes/p.$token.tsx": 1, // the agent page's own logo (a page, not a document)
};

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|js|mjs|css)$/.test(name)) out.push(full.split(path.sep).join("/"));
  }
  return out;
}

export function hits(text) {
  return (text.match(PATTERN) ?? []).length;
}

export function scan(files, read = (f) => readFileSync(f, "utf8")) {
  const found = {};
  for (const f of files) {
    const n = hits(read(f));
    if (n) found[f] = n;
  }
  return found;
}

export function verdict(found) {
  const zero = ZERO.filter((f) => found[f]).map((f) => `${f}: ${found[f]} (must be 0: read it from plant_profile)`);
  const grew = Object.entries(found)
    .filter(([f]) => !ZERO.includes(f))
    .filter(([f, n]) => n > (KNOWN[f] ?? 0))
    .map(([f, n]) => `${f}: ${n} (allowed ${KNOWN[f] ?? 0})`);
  const shrank = Object.entries(KNOWN)
    .filter(([f, n]) => (found[f] ?? 0) < n)
    .map(([f, n]) => `${f}: ${found[f] ?? 0} < ${n}`);
  return { zero, grew, shrank };
}

test("src/ holds none of the reference plant's identity outside the reviewed list, and the documents hold none at all", () => {
  const found = scan(walk("src"));
  const { zero, grew, shrank } = verdict(found);
  assert.deepEqual(zero, [], "a document, sign or recipient list prints / sends the reference plant's details");
  assert.deepEqual(grew, [], "new hard-coded reference-plant details: put them in plant_profile (migration 0351) instead");
  assert.deepEqual(shrank, [], "fewer hits than listed: lower the number in KNOWN (the ratchet only goes down)");
});

test("the documents and the note mail never print or send the reference plant's name: it comes from plant_profile", () => {
  // the meals module names its WhatsApp groups after the plant ("צוות אות הזהב"): a chat label, not a document; follow-up in the PR report
  const named = ZERO.filter((f) => f !== "src/modules/meals/server/automation.server.ts").flatMap((f) => namedInCode(readFileSync(f, "utf8")).map((line) => `${f}: ${line.trim().slice(0, 120)}`));
  assert.deepEqual(named, []);
  assert.deepEqual(namedInCode('// אות הזהב keeps this\n * Gold Letter\nconst x = 1; // Gold Letter'), [], "comments don't count");
  assert.equal(namedInCode('const name = "אות הזהב";').length, 1);
});

test("the documents' own files exist (a rename would make the zero list check nothing)", () => {
  for (const f of ZERO) assert.ok(statSync(f).isFile(), f);
});

test("the check itself: the patterns, a new file, a file that grew, a document that prints the reference plant", () => {
  assert.equal(hits("user18@example.com · ח.פ. 51-900003-8 · 519000038 · /brand/goldletter-logo.png · נתניה · 09-5550010 · 09-5550011"), 7);
  assert.equal(hits("office@north.test · ח.פ. 51-000000-1 · חיפה"), 0);
  const v = verdict({ "src/components/delivery-docs.tsx": 1, "src/new-file.ts": 1, "src/lib/mes/scan-read.ts": 10, ...Object.fromEntries(Object.entries(KNOWN).filter(([f]) => f !== "src/lib/mes/scan-read.ts")) });
  assert.equal(v.zero.length, 1);
  assert.deepEqual(v.grew.map((g) => g.split(":")[0]).sort(), ["src/lib/mes/scan-read.ts", "src/new-file.ts"]);
  assert.deepEqual(v.shrank, []);
});
