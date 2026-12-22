// הבדיקה לאחור של המיון האוטומטי (CTO 24.11.2026, PR 1): התוויות של מה שאנשים עשו, החשבון של הדיוק, הדוח (מספרים ומזהים בלבד),
// והבטיחות של הסקריפט: קריאה בלבד, select אחת, ובלי שום תוכן מייל בפלט.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { humanLabel, recordedTriage, summarize, systemDecider, toMarkdown, triageRow, type BacktestRow } from "@/lib/mes/mail/triage-backtest";
import { assertSelect, parseArgs, readOnlySession, ROWS_SQL } from "../../../scripts/intake-triage-backtest.ts";

const order = (over: Record<string, unknown> = {}) => ({
  customer: "לקוח לה הצפון",
  taxId: "514000001",
  orderNo: "13/019801",
  lines: [{ itemCode: "8614028", barcode: "", description: "קופסה", qty: "2500", unitPrice: "1.2", due: "", details: "" }],
  readBy: { source: "template", template: "arizot" },
  totalsCheck: { ok: true, docTotal: 3000, linesTotal: 3000, gapPct: 0, skipped: false },
  linesCheck: { ok: true, expected: 1, found: 1, note: "" },
  ...over,
});
let n = 0;
const row = (over: Partial<BacktestRow> & { payloadObj?: Record<string, unknown> }): BacktestRow => {
  const { payloadObj, ...rest } = over;
  return {
    id: `p-${++n}`,
    kind: "new_order",
    status: "approved",
    decided_by_name: "עובדת המשרד",
    reason: "",
    subject: "הזמנת רכש 13/019801 SECRET-SUBJECT",
    from_address: "user120@example.com",
    excerpt: "SECRET-BODY",
    attachments: JSON.stringify([{ name: "SECRET-FILE.pdf", contentType: "application/pdf", size: 1000 }]),
    role: "customer",
    payload: JSON.stringify(payloadObj ?? { order: order(), file: "SECRET-FILE.pdf", gate: { isOrder: true, by: "xai", orderNo: "13/019801", items: [{}] }, confidence: { score: 0.92 }, duplicates: [] }),
    ...rest,
  };
};
const artwork = (over: Partial<BacktestRow> = {}) =>
  row({
    subject: "קבצי גרפיקה",
    attachments: JSON.stringify([{ name: "box_artwork.ai" }]),
    payloadObj: { order: { customer: "", orderNo: "", lines: [] }, file: "", gate: { isOrder: true, by: "xai", items: [] }, confidence: { score: 0.1 } },
    status: "rejected",
    reason: "לא הזמנה: גרפיקה",
    ...over,
  });

test("what people did: approved by a person = order; rejected as a duplicate / already open = duplicate; rejected otherwise = not_order; xAI / מערכת = system; pending = open", () => {
  assert.equal(humanLabel({ kind: "new_order", status: "approved", decided_by_name: "עובדת המשרד", reason: "" }), "order");
  assert.equal(humanLabel({ kind: "new_order", status: "rejected", decided_by_name: "עובדת המשרד", reason: "כפילות – הזמנה 5 כבר נפתחה" }), "duplicate");
  assert.equal(humanLabel({ kind: "already_open", status: "rejected", decided_by_name: "הבעלים", reason: "x" }), "duplicate");
  assert.equal(humanLabel({ kind: "new_order", status: "rejected", decided_by_name: "הבעלים", reason: "לא הזמנה: גרפיקה" }), "not_order");
  for (const who of ["xAI", "מערכת", "מערכת (מיון אוטומטי)", "", null]) assert.equal(humanLabel({ kind: "new_order", status: "rejected", decided_by_name: who, reason: "" }), "system", String(who));
  assert.equal(humanLabel({ kind: "new_order", status: "pending", decided_by_name: "", reason: "" }), "open");
  assert.equal(humanLabel({ kind: "new_order", status: "blocked", decided_by_name: "", reason: "" }), "open");
  assert.equal(systemDecider("עובדת המשרד"), false);
});

test("a stored row goes through the same rule: the clear order is a draft, the artwork-only mail is closed as graphics", () => {
  assert.equal(triageRow(row({})).decision, "draft");
  const t = triageRow(artwork());
  assert.deepEqual([t.decision, t.category], ["dismiss", "graphics"]);
  // a broken payload / attachments does not throw: it is just a row with nothing read
  assert.equal(triageRow(row({ payload: "{not json", attachments: "nope" })).decision, "review");
});

test("precision: a closed item a person approved is a wrong close; a draft a person rejected is a wrong draft; system decisions and open items are not counted", () => {
  const rows = [
    row({}), // draft, approved → right draft
    row({ status: "rejected", decided_by_name: "עובדת המשרד", reason: "לא הזמנה" }), // draft, rejected → wrong draft
    artwork(), // dismiss, rejected by a person → right close
    artwork({ status: "rejected", decided_by_name: "עובדת המשרד", reason: "כפילות – כבר נפתחה" }), // dismiss, duplicate → right close
    artwork({ status: "approved", decided_by_name: "הבעלים", reason: "" }), // dismiss, approved → WRONG close
    artwork({ status: "rejected", decided_by_name: "xAI" }), // system: not counted
    artwork({ status: "pending", decided_by_name: "" }), // open: not counted
    row({ kind: "update" }), // keep
  ];
  const s = summarize(rows);
  assert.equal(s.rows, 8);
  assert.equal(s.newOrders, 7);
  assert.equal(s.dismissPrecision, 66.7, "2 right of 3 decided by a person");
  assert.deepEqual(s.falseDismissals, [{ id: rows[4]!.id, category: "graphics" }]);
  assert.equal(s.draftPrecision, 50);
  assert.deepEqual(s.falseDrafts, [{ id: rows[1]!.id, label: "not_order" }]);
  assert.equal(s.byDecision.dismiss.system, 1);
  assert.equal(s.byDecision.dismiss.open, 1);
  assert.equal(s.byDecision.keep.order, 1);
  assert.equal(s.byCategory.graphics!.order, 1);
  assert.equal(s.coverage, 100, "every new order here was a draft or a close");
  // the sweep: a higher threshold than the stored 0.92 leaves no drafts
  assert.equal(s.sweep.find((w) => w.draftScore === 0.95)!.drafts, 0);
  assert.equal(s.sweep.find((w) => w.draftScore === 0.9)!.drafts, 2);
});

test("the report is numbers and proposal ids only: no subject, sender, body or file name reaches it", () => {
  const md = toMarkdown(summarize([row({}), artwork({ status: "approved", decided_by_name: "הבעלים" })]), { days: 28, since: "2026-10-27" });
  for (const secret of ["SECRET-SUBJECT", "secret.sender", "SECRET-BODY", "SECRET-FILE", "box_artwork", "קבצי גרפיקה", "לקוח לה", "13/019801"]) assert.ok(!md.includes(secret), secret);
  assert.match(md, /Auto-close precision:\*\* 0% \(n=1\) ⚠️ n < 100/, "the denominator and the small-sample flag");
  assert.match(md, /decided by the system \(xAI \/ מערכת\), not counted: 0/);
  assert.match(md, /Wrong auto-closes \(proposal ids\): p-\d+ \(graphics\)/);
});

test("the script reads only: one select per call inside BEGIN READ ONLY that always ends in ROLLBACK; the arguments are bounded; the workflow only runs by hand", async () => {
  assert.equal(assertSelect(ROWS_SQL), ROWS_SQL.trim());
  assert.throws(() => assertSelect("update mail_proposals set status = 'x'"));
  assert.throws(() => assertSelect("select 1; delete from mail_proposals"));
  const calls: string[] = [];
  const query = async (text: string) => {
    calls.push(text.split(/\s+/).slice(0, 2).join(" "));
    return [];
  };
  await readOnlySession(query, (select) => select(ROWS_SQL, ["2026-11-25T00:00:00Z", ""]));
  assert.deepEqual(calls, ["begin read", "select p.id,", "rollback"]);
  calls.length = 0;
  await assert.rejects(readOnlySession(query, (select) => select("delete from x")));
  assert.equal(calls.at(-1), "rollback", "rolled back after a refused statement too");
  const now = new Date("2026-11-25T12:00:00Z");
  const a = parseArgs(["--days", "500", "--draft", "7", "--plant", "p1"], now);
  assert.deepEqual([a.days, a.plant, a.draft, a.since], [60, "p1", undefined, "2026-09-26T12:00:00.000Z"]);
  const b = parseArgs([], now);
  assert.deepEqual([b.days, b.draft, b.recorded, b.ids, b.since], [28, undefined, false, false, "2026-10-28T12:00:00.000Z"]);
  assert.equal(parseArgs(["--draft", "0.8"], now).draft, 0.8);
  const wf = readFileSync(".github/workflows/intake-backtest.yml", "utf8");
  assert.match(wf, /on:\s*\n\s*workflow_dispatch:/);
  assert.doesNotMatch(wf, /pull_request|push:|schedule:/, "never on a PR, a push or a timer");
  assert.match(wf, /scripts\/intake-triage-backtest\.ts/);
  assert.doesNotMatch(wf, /inputs\.ref|^\s+ref:\s*\n\s+description/m, "no branch to choose: the secret can write");
  assert.match(wf, /ref: main/);
  assert.match(wf, /GITHUB_REF" != "refs\/heads\/main"/, "a dispatch from another branch stops");
  // the rule the script loads never reaches the database module (it runs with only pg installed)
  const rule = readFileSync("src/lib/mes/rules/intake-triage.ts", "utf8");
  assert.doesNotMatch(rule, /from "(?:@\/lib\/db|[^"]*prepress-files|[^"]*\.server)"/);
});

test("shadow comparison (25.11): --since / --recorded / --ids — the live decision recorded in payload.triage is used when asked, and the per-proposal table holds ids only", () => {
  const now = new Date("2026-11-25T12:00:00Z");
  const p = parseArgs(["--since", "2026-11-25T10:00", "--recorded", "--ids"], now);
  assert.deepEqual([p.since, p.recorded, p.ids], ["2026-11-25T10:00:00.000Z", true, true]);
  assert.equal(parseArgs(["--since", "2026-11-25"], now).since, "2026-11-25T00:00:00.000Z");
  assert.equal(parseArgs(["--since", "2020-01-01"], now).since, "2026-09-26T12:00:00.000Z", "no further back than 60 days");
  assert.equal(parseArgs(["--since", "2099-01-01"], now).since, now.toISOString(), "not in the future");
  assert.equal(parseArgs(["--since", "x; drop"], now).since, "2026-10-28T12:00:00.000Z", "garbage falls back to --days");
  // a row whose shadow decision was recorded live: --recorded uses it even where the rule today would decide differently
  const live = row({ payloadObj: { order: order(), gate: { isOrder: true, by: "xai", orderNo: "13/019801", items: [{}] }, confidence: { score: 0.92 }, triage: { decision: "review", category: "", score: 0.92, reasons: ["x"], version: "1", at: "2026-11-25T10:05:00Z" } } });
  assert.equal(recordedTriage(live)?.decision, "review");
  assert.equal(triageRow(live).decision, "draft", "computed now");
  assert.equal(triageRow(live, { recorded: true }).decision, "review", "as recorded live");
  assert.equal(recordedTriage(row({ payloadObj: { triage: { decision: "nonsense" } } })), null);
  const s = summarize([live, artwork()], { recorded: true });
  assert.equal(s.liveRecorded, 1);
  assert.deepEqual(s.ids.map((r) => [r.decision, r.live]), [["review", true], ["dismiss", false]]);
  const md = toMarkdown(s, { days: 1, since: "2026-11-25T10:00:00.000Z", ids: true });
  assert.match(md, /as recorded live in shadow \(payload\.triage\) for 1 of 2/);
  assert.match(md, new RegExp(`\\| ${live.id} \\| new_order \\| review \\| — \\| 0\\.92 \\| order \\| yes \\|`));
  for (const secret of ["SECRET-SUBJECT", "secret.sender", "SECRET-BODY", "SECRET-FILE", "לקוח לה", "13/019801"]) assert.ok(!md.includes(secret), secret);
  const wf = readFileSync(".github/workflows/intake-backtest.yml", "utf8");
  assert.match(wf, /since:[\s\S]*recorded:[\s\S]*ids:/);
  assert.match(wf, /\[\[ "\$SINCE" =~/, "the since input is validated in the workflow too");
});
