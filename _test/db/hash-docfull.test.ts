// שלב A של "תעודת ייצוא → חשבון יצוא" (22.11.2026): שאילתת docfull, גילוי לקריאה בלבד. מחזירה כל עמודה של מסמך אחד כדי לדעת איפה יושבים הקרטונים,
// המשטחים, המשקל, Ship To, HS ו־Incoterms. הבדיקות כאן: הפרמטרים, ההיקף (בעלים בלבד), העיצוב של התשובה, ושהסקריפט בשרת רק קורא.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assertKindInScope, parseHashParams, requestScope, shapeHashAnswer, type HashWho } from "@/lib/mes/rules/hash-query";

const owner: HashWho = { role: "manager", roles: ["owner"] };
const admin: HashWho = { role: "manager", roles: ["admin"] };

test("docfull: a Stock id is required and checked; the kind is known to the site", () => {
  assert.deepEqual(parseHashParams("docfull", { id: "99273" }), { kind: "docfull", id: 99273 });
  assert.throws(() => parseHashParams("docfull", { id: 0 }), /מסמך לא תקין/);
  assert.throws(() => parseHashParams("docfull", { id: "abc" }), /מסמך לא תקין/);
  assert.throws(() => parseHashParams("docfull", {}), /מסמך לא תקין/);
});

test("docfull: only the owner asks (it returns every column of the document, also those no screen shows); administration, sales and workers are stopped before anything reaches Hashavshevet", () => {
  const params = parseHashParams("docfull", { id: 99273 });
  assert.deepEqual(requestScope(params, owner, { all: true }), { all: true });
  assert.throws(() => requestScope(params, admin, { all: true }), /לבעלים בלבד/);
  assert.throws(() => requestScope(params, { role: "manager", roles: ["sales"], hashAgentNo: 7 }, { agent: 7 }), /לבעלים בלבד/);
  assert.throws(() => requestScope(params, { role: "operator", salesAgent: true, hashAgentNo: 7 }, { agent: 7 }), /לבעלים בלבד/);
  // a trial plant's owner is never an owner of this
  assert.throws(() => requestScope(params, { ...owner, trial: {} }, { all: true }), /לבעלים בלבד/);
  // the other kinds are unchanged by this
  assert.deepEqual(requestScope(parseHashParams("doc", { id: 5 }), admin, { all: true }), { all: true });
  assert.doesNotThrow(() => assertKindInScope(params, { all: true }));
});

test("docfull: the answer keeps every column it gets, as plain values; an unknown column is never dropped; what failed on the server is kept (cut) in errors", () => {
  const raw = {
    header: [{ id: 99273, type: 119, ExtraText2: "400", ExtraText3: "24", ExportAddr: 12, ValueDate: "2026-11-19T00:00:00", Remarks: null, SomeNewColumn: "x" }],
    lines: [{ ID: 194061, BaseMoveID: 193250, Packs: 24, NestedObject: { a: 1 } }],
    definitions: [{ DocumentID: 119, DocName: "תעודת משלוח יצוא" }],
    exportAddress: [],
    columns: [{ tbl: "Stock", col: "ExtraText3", typ: "nvarchar", len: 50 }, { tbl: "Stock", col: "ExtraSum1", typ: "float", len: null }],
    errors: ["ExportAdress.ID: Invalid column name 'ID'", ...Array.from({ length: 30 }, (_, i) => `e${i}`)],
  };
  const out = shapeHashAnswer({ kind: "docfull", id: 99273 }, raw, "2026-11-23") as {
    header: Record<string, unknown>; lines: Record<string, unknown>[]; definitions: unknown[]; exportAddress: unknown[]; columns: { len: number | null }[]; errors: string[];
  };
  assert.equal(out.header.ExtraText2, "400");
  assert.equal(out.header.ExtraText3, "24");
  assert.equal(out.header.SomeNewColumn, "x");
  assert.equal(out.header.Remarks, null);
  assert.equal(out.header.id, 99273);
  assert.equal(out.lines[0]!.BaseMoveID, 193250);
  assert.equal(typeof out.lines[0]!.NestedObject, "string", "a value that is not plain is turned to text, so it passes between the server and the screen");
  assert.deepEqual(out.columns.map((c) => c.len), [50, null]);
  assert.equal(out.errors.length, 20);
  assert.match(out.errors[0]!, /Invalid column name/);
  // nothing found (a document outside the scope, or an old id): empty, not an error
  const none = shapeHashAnswer({ kind: "docfull", id: 1 }, { header: [], lines: [], definitions: [], exportAddress: [], columns: [], errors: [] }, "2026-11-23") as { header: unknown; errors: string[] };
  assert.equal(none.header, null);
  assert.deepEqual(none.errors, []);
});

test("docfull in the server script (hash-query.ps1): every query is a SELECT, nothing is written, each part that fails is recorded and does not stop the others", () => {
  const ps = readFileSync("public/hashavshevet/hash-query.ps1", "utf8");
  const start = ps.indexOf('"docfull" {');
  assert.ok(start > 0, "the kind exists");
  const block = ps.slice(start, ps.indexOf('"item" {', start));
  const queries = [...block.matchAll(/Query\s+"([^"]+)"/g)].map((m) => m[1]!);
  assert.ok(queries.length >= 5, "header, lines, definitions, export address, columns");
  for (const q of queries) assert.match(q, /^select\s/i, q);
  assert.doesNotMatch(block, /\b(insert\s+into|update\s+dbo|delete\s+from|drop\s|truncate|exec\s+sp_|ExecuteNonQuery|Set-Content|Out-File)\b/i);
  // the header is read with the agent's scope, like every other kind, and only company document types
  assert.match(block, /where s\.ID = @id and s\.DocumentID in \(\$AllTypes\) and \$ScopeDoc/);
  // a part that fails is recorded (errors) and the answer still comes back
  assert.match(block, /catch \{ \[void\]\$errors\.Add\("DocumentsDef:/);
  assert.match(block, /catch \{ \[void\]\$errors\.Add\("INFORMATION_SCHEMA:/);
  assert.match(block, /errors = @\(\$errors/);
  // the structure comes from the database, no column name is guessed for the extra fields
  assert.match(block, /INFORMATION_SCHEMA\.COLUMNS/);
  assert.match(block, /select s\.\*/);
  assert.match(block, /select m\.\*/);
  // 1.15.0: the version moves so MAIN_SERVER's agent downloads this script by itself (CTO + the owner's yes, 24.11, #jh3f8z). The site's HASH_QUERY_VERSION and the script's $Version stay equal (hash-query.test.ts)
  // 1.16.0: the self-update is checked and can roll back (audit 10.12.2026 #7, the owner's yes 13.12)
  // 1.17.0: the read-only itemfull kind (15.12, the owner's yes on the card "כן, להוסיף קריאה ולאשר")
  assert.match(ps, /\$Version = "1\.17\.0"/);
});

// itemfull (15.12.2026): a credit invoice for לקוח ה failed in Hashavshevet with "Invalid column name 'BarCode'" on STOCKMOVES. StockMoves has no
// such column (docfull, read live). The seven items were cards GOLD FLOW inserted into dbo.Items on 25.11; this kind reads them whole, read only.
test("itemfull: up to 10 item codes, cleaned and deduped; none, or too many, is refused", () => {
  assert.deepEqual(parseHashParams("itemfull", { codes: [" BXYESH003 ", "BOX1422", "BXYESH003", ""] }), { kind: "itemfull", codes: ["BXYESH003", "BOX1422"] });
  assert.deepEqual(parseHashParams("itemfull", { codes: "BXYESH003" }), { kind: "itemfull", codes: ["BXYESH003"] });
  assert.throws(() => parseHashParams("itemfull", {}), /חסר מק״ט/);
  assert.throws(() => parseHashParams("itemfull", { codes: [] }), /חסר מק״ט/);
  assert.throws(() => parseHashParams("itemfull", { codes: Array.from({ length: 11 }, (_, i) => `K${i}`) }), /עד 10/);
});

test("itemfull: only the owner asks; administration, sales and a trial plant are stopped before anything reaches Hashavshevet", () => {
  const params = parseHashParams("itemfull", { codes: ["BXYESH003"] });
  assert.deepEqual(requestScope(params, owner, { all: true }), { all: true });
  assert.throws(() => requestScope(params, admin, { all: true }), /לבעלים בלבד/);
  assert.throws(() => requestScope(params, { role: "manager", roles: ["sales"], hashAgentNo: 7 }, { agent: 7 }), /לבעלים בלבד/);
  assert.throws(() => requestScope(params, { ...owner, trial: {} }, { all: true }), /לבעלים בלבד/);
});

test("itemfull: the answer keeps every column of the card, NULL apart from an empty text; the barcode counts and errors come back", () => {
  const raw = {
    items: [{ ID: 5001, ItemKey: "BXYESH003", BarCode: "", ForignName: null, SomeNewColumn: 1 }, { ID: 4001, ItemKey: "BOX1422", BarCode: null }],
    columns: [{ col: "BarCode", typ: "varchar", len: 20, nullable: "YES", def: null }, { col: "ID", typ: "int", len: null, nullable: "NO", def: null }],
    barcode: [{ total: 9000, nulls: 8980, empties: 20 }],
    errors: ["BarCode: x"],
  };
  const out = shapeHashAnswer({ kind: "itemfull", codes: ["BXYESH003", "BOX1422"] }, raw, "2026-12-15") as {
    items: Record<string, unknown>[]; columns: { col: string; nullable: boolean; len: number | null }[]; barcode: { total: number; nulls: number; empties: number } | null; errors: string[];
  };
  assert.equal(out.items[0]!.BarCode, "", "an empty barcode stays empty text");
  assert.equal(out.items[1]!.BarCode, null, "a NULL barcode stays NULL");
  assert.equal(out.items[0]!.SomeNewColumn, 1);
  assert.deepEqual(out.columns.map((c) => [c.col, c.nullable, c.len]), [["BarCode", true, 20], ["ID", false, null]]);
  assert.deepEqual(out.barcode, { total: 9000, nulls: 8980, empties: 20 });
  assert.deepEqual(out.errors, ["BarCode: x"]);
  const none = shapeHashAnswer({ kind: "itemfull", codes: ["X"] }, { items: [], columns: [], barcode: [], errors: [] }, "2026-12-15") as { items: unknown[]; barcode: unknown };
  assert.deepEqual(none.items, []);
  assert.equal(none.barcode, null);
});

test("itemfull in the server script (hash-query.ps1): SELECTs only, the codes go in as parameters, each part that fails is recorded", () => {
  const ps = readFileSync("public/hashavshevet/hash-query.ps1", "utf8");
  const start = ps.indexOf('"itemfull" {');
  assert.ok(start > 0, "the kind exists");
  const block = ps.slice(start, ps.indexOf('"item" {', start));
  const queries = [...block.matchAll(/Query\s+"([^"]+)"/g)].map((m) => m[1]!);
  assert.equal(queries.length, 3, "cards, structure, barcode counts");
  for (const q of queries) assert.match(q, /^select\s/i, q);
  assert.doesNotMatch(block, /\b(insert\s+into|update\s+|delete\s+from|drop\s|truncate|exec\s+sp_|ExecuteNonQuery|Set-Content|Out-File)\b/i);
  // the codes are never put into the SQL text: @k0.. parameters only, at most 10, and not from .keys (a hashtable's own key list)
  assert.match(block, /\$params\.codes/);
  assert.match(block, /Select-Object -Unique -First 10/);
  assert.match(block, /\$names \+= "@k\$i"/);
  assert.match(block, /where i\.ItemKey in \(\$\(\$names -join ','\)\)/);
  assert.match(block, /catch \{ \[void\]\$errors\.Add\("Items:/);
  assert.match(block, /catch \{ \[void\]\$errors\.Add\("BarCode:/);
});
