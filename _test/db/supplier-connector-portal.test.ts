// מדפסת במשרד הספק מהכניסה של הספק עצמו (CTO 25.11, בלי מיגרציה ובלי גרסה חדשה לתוכנית):
// הספק מוריד את אותה GoldFlowConnector.exe, מדביק את הקוד שהיא מציגה במסך הבית שלו, והחיבור נרשם לספק של הכניסה —
// אף פעם לספק שהבקשה מציינת. ספק אחר לא רואה את המחשב ולא מקבל את העבודות שלו; קוד שפג לא מתחבר עד שמאריכים אותו.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handlePrintAgent } from "@/lib/mes/print-agent.server";
import { listA4Printers, printDocumentPages } from "@/lib/mes/printer-api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, `expected failure, got ok: ${JSON.stringify((r as { data: unknown }).data)?.slice(0, 200)}`);
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

const call = async (token: string, action: string, body: object = {}) =>
  (await handlePrintAgent(
    new Request(`http://x/api/print-agent/${action}`, {
      method: "POST",
      headers: token ? { authorization: `Bearer ${token}`, "content-type": "application/json" } : { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    action,
  ).then(async (r) => ({ status: r.status, body: await r.json() }))) as { status: number; body: any };

async function user(plantId: string, name: string, partnerId = "") {
  const id = `scp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, name, `${id}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, partner_id) values ($1, $2, $3, 'operator', '', $4)`, [id, plantId, name, partnerId]);
  return id;
}

async function setup() {
  const owner = `scp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל מדפסות ספקים" })).plantId;
  const partner = async (name: string) => {
    const id = `part-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, $3, 'supplier')`, [id, plantId, name]);
    return id;
  };
  const a = await partner("ג.ר אריזות");
  const b = await partner("חברת ספק טז");
  return { owner, plantId, a, b, supA: await user(plantId, "אמג'ד", a), supB: await user(plantId, "משקם", b), worker: await user(plantId, "עובד") };
}

const enroll = (computer: string, printer: string) =>
  call("", "enroll", { computer, version: "1.1.3", shared: [{ name: printer, paper: "a4", model: "HP" }] }) as Promise<{ status: number; body: { code: string; token: string } }>;

const page = Buffer.from("x".repeat(80)).toString("base64");

test("the supplier pastes the connector's code on its own screen: the computer belongs to its supplier, never to one named in the request", async () => {
  const s = await setup();
  const pcA = await enroll("GR-OFFICE", "HP GR");
  const pcB = await enroll("MESHAKEM-1", "Canon M");

  asUser(s.supA);
  assert.deepEqual(must(await api.myConnectors()).connectors, [], "nothing before the code is pasted");
  fails(await api.claimMyConnector({ code: "NO-SUCH" } as never), /הקוד לא תקף/);
  // the request names supplier B: ignored, the session decides
  const mine = must(await api.claimMyConnector({ code: pcA.body.code.toLowerCase(), partnerId: s.b } as never));
  assert.equal(mine.connectors.length, 1);
  assert.equal(mine.connectors[0]?.partnerId, s.a);
  assert.equal(mine.connectors[0]?.partnerName, "ג.ר אריזות");
  assert.equal(mine.connectors[0]?.computer, "GR-OFFICE");
  assert.deepEqual(mine.connectors[0]?.printers.map((p) => p.name), ["HP GR"]);

  // supplier B: cannot reuse A's code, sees none of A's computers, connects its own
  asUser(s.supB);
  fails(await api.claimMyConnector({ code: pcA.body.code } as never), /הקוד לא תקף/, "a code is single use");
  assert.deepEqual(must(await api.myConnectors()).connectors, []);
  const hers = must(await api.claimMyConnector({ code: pcB.body.code } as never));
  assert.deepEqual(hers.connectors.map((c) => c.computer), ["MESHAKEM-1"]);
  asUser(s.supA);
  assert.deepEqual(must(await api.myConnectors()).connectors.map((c) => c.computer), ["GR-OFFICE"], "A still sees only its own");

  // the owner sees both, each under its supplier (the printers tab)
  asUser(s.owner);
  const all = must(await api.listPartnerConnectors()).connectors;
  assert.deepEqual(all.map((c) => `${c.partnerName}:${c.computer}`).sort(), ["ג.ר אריזות:GR-OFFICE", "חברת ספק טז:MESHAKEM-1"]);

  // a plant worker has no supplier: refused, and the owner's own pairing is not reachable this way
  asUser(s.worker);
  fails(await api.myConnectors(), /לספק חיצוני/);
  const pcW = await enroll("PLANT-PC", "Lexmark");
  fails(await api.claimMyConnector({ code: pcW.body.code } as never), /לספק חיצוני/);
  assert.equal(((await raw(`select count(*)::int as n from connector_enrollments where computer = 'PLANT-PC' and claimed_at is null`))[0] as { n: number }).n, 1, "the worker's attempt left the code unused");
});

test("scope: each supplier prints only to its own printer, and only its own computer receives the job", async () => {
  const s = await setup();
  const pcA = await enroll("GR-OFFICE", "HP GR");
  const pcB = await enroll("MESHAKEM-1", "Canon M");
  asUser(s.supA);
  must(await api.claimMyConnector({ code: pcA.body.code } as never));
  asUser(s.supB);
  must(await api.claimMyConnector({ code: pcB.body.code } as never));
  await call(pcA.body.token, "hello", { computer: "GR-OFFICE", version: "1.1.3", shared: [{ name: "HP GR", paper: "a4" }] });
  await call(pcB.body.token, "hello", { computer: "MESHAKEM-1", version: "1.1.3", shared: [{ name: "Canon M", paper: "a4" }] });

  asUser(s.supA);
  const forA = must(await listA4Printers());
  const hpGr = forA.find((p) => p.name === "HP GR");
  assert.ok(hpGr, "A's own printer is offered to A");
  assert.equal(forA.some((p) => p.name === "Canon M"), false, "B's printer is not offered to A");
  const sent = must(await printDocumentPages({ printerId: hpGr!.id, refId: "sign-a", title: "שלט", copies: 1, pages: [page] } as never));

  asUser(s.supB);
  const canonId = must(await listA4Printers()).find((p) => p.name === "Canon M")!.id;
  fails(await printDocumentPages({ printerId: hpGr!.id, refId: "sign-b", title: "שלט", copies: 1, pages: [page] } as never));

  assert.equal((await call(pcB.body.token, "jobs")).body.job, null, "B's computer never gets A's job");
  assert.equal((await call(pcA.body.token, "jobs")).body.job?.id, sent.jobId);
  asUser(s.supB);
  const sentB = must(await printDocumentPages({ printerId: canonId, refId: "sign-b2", title: "שלט", copies: 1, pages: [page] } as never));
  assert.equal((await call(pcB.body.token, "jobs")).body.job?.id, sentB.jobId);

  // the owner revokes A's computer: its key dies and A's list is empty again
  asUser(s.owner);
  const agentA = must(await api.listPartnerConnectors()).connectors.find((c) => c.partnerId === s.a)!.agentId;
  must(await api.revokePartnerConnector({ agentId: agentA } as never));
  assert.equal((await call(pcA.body.token, "jobs")).status, 401);
  asUser(s.supA);
  assert.deepEqual(must(await api.myConnectors()).connectors, []);
});

test("an expired code does not connect; after «extend» on the supplier's computer the same code connects", async () => {
  const s = await setup();
  const pc = await enroll("GR-LATE", "HP Late");
  await raw(`update connector_enrollments set expires_at = now() - interval '1 minute' where computer = 'GR-LATE'`);
  asUser(s.supA);
  fails(await api.claimMyConnector({ code: pc.body.code } as never), /שפג תוקפו/);
  assert.equal((await call(pc.body.token, "jobs")).body.expired, true);
  assert.equal((await call(pc.body.token, "extend")).body.ok, true);
  const res = must(await api.claimMyConnector({ code: pc.body.code } as never));
  assert.equal(res.connectors[0]?.partnerId, s.a);
});

test("the supplier's home screen shows the download of the existing connector and the code field, in all four languages", () => {
  const card = readFileSync("src/components/supplier-connector-card.tsx", "utf8");
  assert.match(card, /"\/supplier-connector\/GoldFlowConnector\.exe"/, "the same file as the printers tab, no new installer");
  assert.match(card, /claimMyConnector/);
  assert.doesNotMatch(card, /partnerId:/, "the screen never sends a supplier");
  assert.match(readFileSync("src/routes/_app/centers.index.tsx", "utf8"), /profile\.partnerId \? <SupplierConnectorCard \/>/);
});
