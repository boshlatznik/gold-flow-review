// GOLD FLOW Server, stage 9 (docs/specs/gold-flow-server.md §5, §10): the print module on /api/print-agent/* with a server token,
// beside the old print agent. הוכחות: peek מראה את התור בלי תוכן ובלי לקחת; בלי מדפסת בבעלות השרת לא לוקח כלום; הבעלים נקבע רק באתר
// (hello של השרת לא יכול לתת לעצמו מדפסת) ורק למדפסת שהשרת יכול להדפיס אליה (לא ספק, לא תור שרק משתמש אחד רואה); מדפסת בבעלות שרת —
// הסוכן הישן מדלג על העבודות שלה בפורמטים של השרת, אבל הפקס נשאר אצלו; השרת לוקח רק את המדפסות שלו, מדווח רק על עבודה שלקח;
// עבודה שלקח ולא דיווח — "לא ידוע", לא חוזרת לתור (גם לא ב־hello של הסוכן); החזרת הבעלות — הסוכן הישן מדפיס שוב; ספק ושרת בלי מודול הדפסה — 403.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign as cryptoSign, type KeyObject } from "node:crypto";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { hashToken } from "@/lib/mes/print-agent";
import { handlePrintAgent } from "@/lib/mes/print-agent.server";
import { handleServerApi, tokenMessage } from "@/lib/mes/gold-server.server";
import { setPrintOwner } from "@/lib/mes/gold-server-print.server";
import { backupPrinterIds, mayOwn, printOwners, rawTargetOk, seenOf, serverAgentId, wantedQueues } from "@/lib/mes/rules/gold-server-print";
import { NO_PRINTER_FINDINGS, serverMayCall } from "@/lib/mes/rules/gold-server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const SECRET = "p".repeat(48);
let ipSeq = 0;
const serverCall = async (action: string, o: { body?: unknown; token?: string } = {}) => {
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": `10.9.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}` };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  const res = await handleServerApi(new Request(`http://x/api/server/${action}`, { method: "POST", headers, body: JSON.stringify(o.body ?? {}) }), action, new Date());
  return { status: res.status, body: (await res.json()) as any };
};
const agentCall = async (token: string, action: string, body: object = {}) => {
  const res = await handlePrintAgent(new Request(`http://x/api/print-agent/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }), action);
  return { status: res.status, body: (await res.json()) as any };
};

async function server(profile: string, modules: string[], partnerId = "", status: Record<string, unknown> = {}) {
  const { code } = must(await api.createServerCode({ profile, name: "מחשב", partnerId }));
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pair = await serverCall("pair", { body: { code, publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"), computer: "PC-1", os: "Windows 11", version: "0.10.0" } });
  assert.equal(pair.status, 200, JSON.stringify(pair.body));
  const serverId = pair.body.serverId as string;
  const n = await serverCall("token", { body: { serverId } });
  const sig = (priv: KeyObject) => cryptoSign("sha256", tokenMessage(serverId, n.body.nonce), { key: priv, dsaEncoding: "ieee-p1363" }).toString("base64");
  const t = await serverCall("token", { body: { serverId, nonce: n.body.nonce, signature: sig(privateKey) } });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  const token = t.body.token as string;
  const h = await serverCall("hello", { token, body: { version: "0.10.0", roles: [], modules, status: { modules: { print: { state: "watching" } }, ...status } } });
  assert.equal(h.status, 200, JSON.stringify(h.body));
  return { serverId, token };
}

let seq = 0;
async function job(plantId: string, printerId: string, target: string, format: string, o: { keep?: boolean; ageMin?: number } = {}) {
  const id = `job-${++seq}-${crypto.randomUUID().slice(0, 6)}`;
  await raw(
    `insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, target, format, payload, keep, created_at)
     values ($1, $2, $3, 'pack', 1, 'queued', 'שלט', $4, $5, $6, $7, now() - make_interval(secs => $8))`,
    [id, plantId, printerId, target, format, format === "png-pages" ? '{"pages":[]}' : "QUJD", o.keep === true, (o.ageMin ?? 0) * 60 + (100 - seq)],
  );
  return id;
}
const jobRow = async (id: string) => (await raw<{ status: string; agent_id: string | null; error: string; payload: string | null }>(`select status, agent_id, error, payload from print_jobs where id = $1`, [id]))[0]!;

test("rules: raw only to the plant's own network; a driver queue by who sees it; an owner only from the site's own field", () => {
  assert.equal(rawTargetOk("10.20.30.7"), true);
  assert.equal(rawTargetOk("192.168.1.9:9101"), true);
  assert.equal(rawTargetOk("8.8.8.8"), false);
  assert.equal(rawTargetOk("printer.local"), false);
  const findings = { ...NO_PRINTER_FINDINGS, local: [{ name: "Lexmark Office", driver: "", port: "", ip: "", model: "", shared: false, seenOnlyBy: "", openPorts: [], known: false }, { name: "Lexmark Universal Fax", driver: "", port: "", ip: "", model: "", shared: false, seenOnlyBy: "GOLD-SERVER\\pisga", openPorts: [], known: false }] };
  assert.equal(seenOf("win:lexmark office", findings), "service");
  assert.equal(seenOf("win:Lexmark Universal Fax", findings), "user");
  assert.equal(seenOf("win:Other", findings), "none");
  assert.deepEqual(mayOwn({ queue_name: "10.20.30.7", partner_id: "" }, findings), { ok: true });
  assert.deepEqual(mayOwn({ queue_name: "win:Lexmark Office", partner_id: "" }, findings), { ok: true });
  assert.deepEqual(mayOwn({ queue_name: "win:Lexmark Universal Fax", partner_id: "" }, findings), { ok: false, why: "user-only" });
  assert.deepEqual(mayOwn({ queue_name: "10.20.30.7", partner_id: "x" }, findings), { ok: false, why: "supplier" });
  assert.deepEqual(printOwners({ printOwner: { "p-1": {}, "bad id;": {} } }), ["p-1"]);
  assert.deepEqual(printOwners({ printOwner: ["p-1"] }), []);
  assert.equal(serverAgentId("s1"), "server:s1");
  assert.equal(serverMayCall({ kind: "plant", modules: ["print"] }, "/api/print-agent/jobs"), true);
  assert.equal(serverMayCall({ kind: "plant", modules: ["backup"] }, "/api/print-agent/jobs"), false);
});

test("a server beside the old agent: watch peeks, the owner is the site's, the old agent skips owned printers but keeps the fax, unknown never returns", async () => {
  process.env.GOLD_SERVER_TOKEN_SECRET = SECRET;
  const owner = `sp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל הדפסה" })).plantId as string;
  const partnerId = `part-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, 'ספק', 'supplier')`, [partnerId, plantId]);
  const printer = async (name: string, queue: string, partner = "") => {
    const id = `pr-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into printers (id, plant_id, name, queue_name, partner_id) values ($1, $2, $3, $4, $5)`, [id, plantId, name, queue, partner]);
    return id;
  };
  const label = await printer("מדבקות", "10.20.30.7");
  const office = await printer("משרד", "win:Lexmark Office");
  const faxQ = await printer("פקס", "win:Lexmark Universal Fax");
  const supplierP = await printer("ספק", "10.20.30.8", partnerId);

  // the old agent of the plant
  const npa = `npa_${randomBytes(24).toString("hex")}`;
  await raw(`insert into print_agents (id, plant_id, name, token_hash, computer, version) values ($1, $2, 'GOLD-SERVER', $3, 'GOLD-SERVER', '1.6.1')`, [`ag-${seq}`, plantId, await hashToken(npa)]);
  const agentHello = await agentCall(npa, "hello", { computer: "GOLD-SERVER", version: "1.6.1", printers: [{ target: "10.20.30.7", name: "QL" }, { target: "win:Lexmark Office", name: "Lexmark Office" }, { target: "win:Lexmark Universal Fax", name: "Fax", fax: true }] });
  assert.equal(agentHello.status, 200, JSON.stringify(agentHello.body));

  const s = await server("print-only", ["print", "printers", "cache"]);
  const disc = await serverCall("discovery", {
    token: s.token,
    body: { kind: "printers", part: "local", at: new Date().toISOString(), printers: [{ name: "Lexmark Office", ip: "10.20.30.51" }, { name: "Lexmark Universal Fax", seenOnlyBy: "GOLD-SERVER\\pisga" }] },
  });
  assert.equal(disc.status, 200, JSON.stringify(disc.body));

  const jRaw = await job(plantId, label, "10.20.30.7", "ql-raster");
  const jA4 = await job(plantId, office, "win:Lexmark Office", "png-pages");
  const jFax = await job(plantId, office, "win:Lexmark Office", "fax");
  await job(plantId, supplierP, "10.20.30.8", "raw");

  // watch: the queue as it is, no payload, nothing taken; a supplier's printer is not the plant server's
  const peek = await agentCall(s.token, "jobs", { peek: true });
  assert.equal(peek.status, 200, JSON.stringify(peek.body));
  assert.deepEqual(peek.body.jobs.map((j: any) => j.id).sort(), [jRaw, jA4, jFax].sort());
  assert.ok(peek.body.jobs.every((j: any) => !("payload" in j)), "no payload in a peek");
  assert.equal(peek.body.jobs.find((j: any) => j.id === jA4).seen, "service", "from the server's own discovery");
  assert.equal((await jobRow(jRaw)).status, "queued", "a peek takes nothing");

  // no owned printer: the server takes nothing
  assert.deepEqual((await agentCall(s.token, "hello", { mode: "live" })).body.owned, []);
  assert.equal((await agentCall(s.token, "jobs", {})).body.job, null);

  // a server cannot give itself a printer through its own hello
  await serverCall("hello", { token: s.token, body: { status: { printOwner: { [label]: { at: "x" } }, modules: { print: { state: "watching" } } } } });
  assert.deepEqual(printOwners((await raw<{ status: unknown }>(`select status from servers where id = $1`, [s.serverId]))[0]!.status), []);

  // the owner, on the site: not a supplier's printer, not a queue only one user sees
  const sql = await getSql();
  assert.deepEqual(await setPrintOwner(sql, { plantId, userId: owner, serverId: s.serverId, printerId: supplierP, own: true }), { ok: false, why: "supplier" });
  assert.deepEqual(await setPrintOwner(sql, { plantId, userId: owner, serverId: s.serverId, printerId: faxQ, own: true }), { ok: false, why: "user-only" });
  assert.deepEqual(await setPrintOwner(sql, { plantId, userId: owner, serverId: s.serverId, printerId: label, own: true }), { ok: true });
  assert.deepEqual(await setPrintOwner(sql, { plantId, userId: owner, serverId: s.serverId, printerId: office, own: true }), { ok: true });
  // the owner survives the server's next hello
  await serverCall("hello", { token: s.token, body: { status: { modules: { print: { state: "printing" } } } } });
  assert.deepEqual((await agentCall(s.token, "hello", { mode: "live" })).body.owned.sort(), [label, office].sort());
  const ev = await raw<{ n: number }>(`select count(*)::int as n from server_events where server_id = $1 and kind = 'cutover' and detail->>'module' = 'print'`, [s.serverId]);
  assert.equal(ev[0]!.n, 2);

  // the old agent: the owned printers' raw and A4 jobs are the server's; the fax on the same printer stays its own
  const agentJob = await agentCall(npa, "jobs");
  assert.equal(agentJob.body.job?.id, jFax, JSON.stringify(agentJob.body));
  assert.equal((await agentCall(npa, "jobs")).body.job, null, "nothing else for the old agent");

  // the server takes its jobs, oldest first, never the fax
  const t1 = (await agentCall(s.token, "jobs", {})).body.job;
  assert.equal(t1.id, jRaw);
  assert.equal(t1.payload, "QUJD");
  assert.equal((await jobRow(jRaw)).agent_id, serverAgentId(s.serverId));
  const t2 = (await agentCall(s.token, "jobs", {})).body.job;
  assert.equal(t2.id, jA4);
  assert.equal(t2.seen, "service");
  assert.equal((await agentCall(s.token, "jobs", {})).body.job, null);

  // a result only for a job it took
  assert.deepEqual((await agentCall(s.token, "result", { id: jFax, ok: true })).body, { ok: false });
  assert.deepEqual((await agentCall(s.token, "result", { id: jRaw, ok: true })).body, { ok: true });
  assert.equal((await jobRow(jRaw)).status, "done");
  assert.equal((await jobRow(jRaw)).payload, null);

  // jA4 taken and never reported: the old agent's hello does not hand it out again; the server's own hello makes it unknown
  await raw(`update print_jobs set claimed_at = now() - interval '4 minutes' where id = $1`, [jA4]);
  await agentCall(npa, "hello", { computer: "GOLD-SERVER", version: "1.6.1", printers: [] });
  assert.equal((await jobRow(jA4)).status, "printing", "not back in the queue");
  await raw(`update print_jobs set claimed_at = now() - interval '6 minutes' where id = $1`, [jA4]);
  await agentCall(s.token, "hello", { mode: "live" });
  const stuck = await jobRow(jA4);
  assert.equal(stuck.status, "failed");
  assert.match(stuck.error, /לא ידוע אם הודפס/);

  // unknown reported by the server: failed, with what it said
  const jRaw2 = await job(plantId, label, "10.20.30.7", "raw");
  assert.equal((await agentCall(s.token, "jobs", {})).body.job.id, jRaw2);
  await agentCall(s.token, "result", { id: jRaw2, ok: false, unknown: true, error: "לא ידוע אם הודפס — החיבור נקטע" });
  assert.equal((await jobRow(jRaw2)).status, "failed");

  // the owner back to the old agent: it prints that printer again, the server takes nothing
  assert.deepEqual(await setPrintOwner(sql, { plantId, userId: owner, serverId: s.serverId, printerId: label, own: false }), { ok: true });
  const jRaw3 = await job(plantId, label, "10.20.30.7", "raw");
  assert.equal((await agentCall(s.token, "jobs", {})).body.job, null);
  assert.equal((await agentCall(npa, "jobs")).body.job?.id, jRaw3);

  // one owner per printer: a second server taking it removes it from the first
  const s2 = await server("print-only", ["print", "printers", "cache"]);
  await serverCall("discovery", { token: s2.token, body: { kind: "printers", part: "local", at: new Date().toISOString(), printers: [{ name: "Lexmark Office" }] } });
  assert.deepEqual(await setPrintOwner(sql, { plantId, userId: owner, serverId: s2.serverId, printerId: office, own: true }), { ok: true });
  assert.deepEqual((await agentCall(s.token, "hello", {})).body.owned, []);
  assert.deepEqual((await agentCall(s2.token, "hello", {})).body.owned, [office]);

  // a plant server without the print module, and a supplier's server: refused
  const noPrint = await server("main-server", ["backup", "monitor"]);
  assert.equal((await agentCall(noPrint.token, "jobs", { peek: true })).status, 403);
  assert.deepEqual(await setPrintOwner(sql, { plantId, userId: owner, serverId: noPrint.serverId, printerId: office, own: true }), { ok: false, why: "module" });
  const sup = await server("external-supplier", ["supplier-print", "printers"], partnerId);
  const supCall = await agentCall(sup.token, "jobs", { peek: true });
  assert.equal(supCall.status, 403);
  // an old agent key is still the old path
  assert.equal((await agentCall("npa_" + "0".repeat(48), "jobs")).status, 401);
});

// 16.12.2026 08:00–08:13: GOLD SERVER restarted, its old print agent stayed down, and MAIN SERVER (print role, watch) printed nothing:
// none of the plant's printers was installed in its Windows, and a server never took a job without a cutover. Now the site tells every
// print-role server which printers to have (same queue name, printer's address), and a server takes a printer's jobs while its print
// computer is silent. Before this change hello had no `wanted`, peek no `backup`, and jobs {} gave a server without an owned printer nothing.
test("rules: wanted queues from discovery or the agent's scan, never the fax or a user-only queue; backup only while the print computer is silent", () => {
  const f = (name: string, ip: string, driver = "HP LaserJet Pro M402-M403n PCL 6", seenOnlyBy = "") => ({ name, ip, driver, seenOnlyBy });
  const printers = [
    { queue_name: "win:M402n_glue", partner_id: "" },
    { queue_name: "win:Lexmark Universal Fax", partner_id: "" },
    { queue_name: "win:OKI_TAMIR", partner_id: "" },
    { queue_name: "win:UserOnly", partner_id: "" },
    { queue_name: "10.20.30.251", partner_id: "" },
    { queue_name: "win:Supplier", partner_id: "p1" },
  ];
  const w = wantedQueues(printers, [f("M402n_glue", "10.20.30.40"), f("Lexmark Universal Fax", "10.20.30.41", "Lexmark Universal Fax"), f("UserOnly", "10.20.30.42", "x", "GOLD\\u")], [
    { target: "win:OKI_TAMIR", ip: "10.20.30.43" },
    { target: "win:Supplier", ip: "10.20.30.44" },
  ]);
  assert.deepEqual(w, [
    { queue: "M402n_glue", ip: "10.20.30.40", driver: "HP LaserJet Pro M402-M403n PCL 6" },
    { queue: "OKI_TAMIR", ip: "10.20.30.43", driver: "" },
  ]);
  assert.deepEqual(wantedQueues([{ queue_name: "win:Pub", partner_id: "" }], [f("Pub", "8.8.8.8")], []), [], "never an address outside the plant");
  const findings = { ...NO_PRINTER_FINDINGS, local: [{ name: "M402n_glue", driver: "", port: "", ip: "", model: "", shared: false, seenOnlyBy: "", openPorts: [], known: false }] };
  const p = (id: string, queue_name: string, primaryOnline: boolean, ownedByOther = false) => ({ id, queue_name, partner_id: "", primaryOnline, ownedByOther });
  assert.deepEqual(backupPrinterIds([p("a", "win:M402n_glue", false), p("b", "win:M402n_glue", true), p("c", "win:Other", false), p("d", "10.20.30.7", false), p("e", "10.20.30.8", false, true)], findings), ["a", "d"]);
});

test("backup: a print-role server is told which printers to install, and prints a printer's jobs while its print computer is silent", async () => {
  process.env.GOLD_SERVER_TOKEN_SECRET = SECRET;
  const owner = `bk-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל גיבוי" })).plantId as string;
  const glue = `pr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into printers (id, plant_id, name, queue_name, paper) values ($1, $2, 'מדפסת הדבקה', 'win:M402n_glue', 'a4')`, [glue, plantId]);

  // GOLD SERVER's old agent sees the glue printer
  const npa = `npa_${randomBytes(24).toString("hex")}`;
  const agentId = `ag-bk-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into print_agents (id, plant_id, name, token_hash, computer, version) values ($1, $2, 'מחשב הדפסה', $3, 'GOLD-SERVER', '1.7.0')`, [agentId, plantId, await hashToken(npa)]);
  await agentCall(npa, "hello", { computer: "GOLD-SERVER", version: "1.7.0", printers: [{ target: "win:M402n_glue", name: "M402n_glue", ip: "10.20.30.40" }] });

  // MAIN SERVER: print role, watch. Its discovery does not have the queue yet: it is told to install it
  const main = await server("main-server", ["print", "printers", "cache"]);
  const h1 = (await agentCall(main.token, "hello", { mode: "watch" })).body;
  assert.deepEqual(h1.wanted, [{ queue: "M402n_glue", ip: "10.20.30.40", driver: "" }]);
  assert.deepEqual(h1.backup, [], "GOLD's agent is online");

  const j1 = await job(plantId, glue, "win:M402n_glue", "png-pages");
  assert.equal((await agentCall(main.token, "jobs", { peek: true })).body.backup, 0);
  assert.equal((await agentCall(main.token, "jobs", {})).body.job, null, "the print computer is online: not MAIN's job");

  // GOLD restarts: its agent goes silent. MAIN does not have the queue yet: still not its job (it would fail "not installed")
  await raw(`update print_agents set last_seen = now() - interval '20 minutes' where id = $1`, [agentId]);
  assert.equal((await agentCall(main.token, "jobs", {})).body.job, null);

  // the host installed it; MAIN's discovery reports the machine queue: MAIN prints it as backup
  await serverCall("discovery", { token: main.token, body: { kind: "printers", part: "local", at: new Date().toISOString(), printers: [{ name: "M402n_glue", ip: "10.20.30.40" }] } });
  assert.deepEqual((await agentCall(main.token, "hello", { mode: "watch" })).body.backup, [glue]);
  assert.equal((await agentCall(main.token, "jobs", { peek: true })).body.backup, 1);
  const taken = (await agentCall(main.token, "jobs", {})).body.job;
  assert.equal(taken?.id, j1);
  assert.equal(taken.seen, "service");
  assert.equal((await jobRow(j1)).agent_id, serverAgentId(main.serverId));
  assert.deepEqual((await agentCall(main.token, "result", { id: j1, ok: true })).body, { ok: true });

  // GOLD's agent is back: the printer is its own again
  await agentCall(npa, "hello", { computer: "GOLD-SERVER", version: "1.7.0", printers: [{ target: "win:M402n_glue", name: "M402n_glue", ip: "10.20.30.40" }] });
  await job(plantId, glue, "win:M402n_glue", "png-pages");
  assert.equal((await agentCall(main.token, "jobs", {})).body.job, null);
});
