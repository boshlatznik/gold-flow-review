// מדפסת במשרד של ספק: הקוד נוצר בתוכנית, מודבק באתר, והעבודה מגיעה רק אליה.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPrintAgent, listPrintAgents } from "@/lib/mes/print-agent";
import { handlePrintAgent } from "@/lib/mes/print-agent.server";
import { listA4Printers, listFloorPrinters, listPrinterSetup, printDocumentPages, printLabelPages, savePrinter } from "@/lib/mes/printer-api";
import { CONNECTOR_VERSION, normalizePairingCode, printerOptionLabel } from "@/lib/mes/rules/remote-printer";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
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

test("pairing code shape", () => {
  assert.equal(normalizePairingCode("ABCD-EFG0"), null);
  assert.equal(normalizePairingCode(" abcd-efg2 "), "ABCDEFG2");
  assert.equal(printerOptionLabel({ name: "מדפסת משרד ב" }, " · דף A4"), "מדפסת משרד איש ה־IT לשעבר · דף A4");
  assert.equal(printerOptionLabel({ name: "HP", remote: true, online: true, partnerName: "לקוח א" }), "לקוח א · HP · מחובר");
  const scriptBytes = readFileSync("public/supplier-connector/gold-flow-connector.ps1");
  assert.deepEqual([...scriptBytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], "Windows PowerShell needs a UTF-8 BOM");
  const script = scriptBytes.toString("utf8");
  assert.ok(script.includes(`$Version = "${CONNECTOR_VERSION}"`));
  assert.match(script, /\/api\/print-agent\/\$Action/);
  assert.match(script, /enroll/);
  assert.match(script, /png-pages/);
  assert.match(script, /ql-raster/);
  assert.match(script, /"pdf"/);
  assert.match(readFileSync("src/routes/_app/manage.tsx", "utf8"), /GoldFlowConnector\.exe/);
});

test("the connector mints a code, the owner pastes it, and only that supplier receives jobs", async () => {
  const uid = `rp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל ספק" }));
  const partners = must(await api.savePartner({ id: "", name: "לקוח א", role: "supplier", taxId: "", domains: "custa.test" } as never));
  must(await api.savePartner({ id: "", name: "ספק יד", role: "both", taxId: "", domains: "hadera.test" } as never));
  const custa = partners.find((p) => p.name === "לקוח א")!;
  const hadera = must(await api.listPartners()).find((p) => p.name === "ספק יד")!;

  const enrolled = await call("", "enroll", {
    computer: "OFFICE-1",
    version: "1.1.0",
    shared: [{ name: "HP Office", paper: "a4", model: "HP" }],
  });
  assert.equal(enrolled.status, 200);
  assert.match(enrolled.body.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.match(enrolled.body.token, /^npa_[0-9a-f]{48}$/);
  const token = enrolled.body.token as string;

  // before the code is pasted there is no printer and no job
  const waiting = await call(token, "jobs");
  assert.equal(waiting.body.linked, false);
  assert.equal(waiting.body.job, null);
  assert.equal((await listPartnerConnectorsSafe()).length, 0);
  const before = must(await listA4Printers());
  const gil = before.find((p) => p.name === "מדפסת משרד ב")!;
  assert.equal(gil.ready, false);
  assert.match(gil.why, /אין מחשב הדפסה מחובר/);

  // a later hello can add a label printer before the code is pasted
  await call(token, "hello", { computer: "OFFICE-1", version: "1.1.0", shared: [{ name: "HP Office", paper: "a4", model: "HP" }, { name: "Brother QL-820", paper: "label", model: "QL-820" }] });

  assert.equal((await api.claimRemotePrinter({ code: "NO-SUCH", partnerId: custa.id } as never)).ok, false);
  const claimed = must(await api.claimRemotePrinter({ code: enrolled.body.code.toLowerCase(), partnerId: custa.id } as never));
  assert.equal(claimed.connectors.length, 1);
  assert.equal(claimed.connectors[0]?.partnerName, "לקוח א");
  assert.equal((await api.claimRemotePrinter({ code: enrolled.body.code, partnerId: hadera.id } as never)).ok, false, "a code is single use");

  const a4 = must(await listA4Printers());
  const remote = a4.find((p) => p.remote && p.name === "HP Office")!;
  assert.equal(remote.partnerName, "לקוח א");
  assert.equal(remote.online, true);
  assert.equal(printerOptionLabel(remote), "לקוח א · HP Office · מחובר");
  assert.ok(a4.findIndex((p) => p.remote) > a4.findLastIndex((p) => !p.remote));
  assert.equal(a4.find((p) => p.id === gil.id)?.ready, false);
  assert.equal(must(await listPrinterSetup()).printers.some((p) => p.name === "HP Office"), false);
  assert.equal(must(await listPrintAgents()).some((a) => a.computer === "OFFICE-1"), false);
  const label = must(await listFloorPrinters()).find((p) => p.name === "Brother QL-820")!;
  assert.equal(label.paper, "label");

  const linked = await call(token, "hello", { computer: "OFFICE-1", version: "1.1.0", shared: [{ name: "HP Office", paper: "a4" }, { name: "Brother QL-820", paper: "label" }] });
  assert.equal(linked.body.linked, true);

  const page = Buffer.from("x".repeat(80)).toString("base64");
  const sent = must(await printDocumentPages({ printerId: remote.id, refId: "sign-1", title: "שלט", copies: 1, pages: [page] } as never));
  const line = Buffer.alloc(90, 1).toString("base64");
  const labels = must(await printLabelPages({ printerId: label.id, centerId: "pack", refId: "box-1", pages: [{ lines: line, rows: 1 }] } as never));

  const other = await call("", "enroll", { computer: "OFFICE-2", version: "1.1.0", shared: [{ name: "Other", paper: "a4" }] });
  must(await api.claimRemotePrinter({ code: other.body.code, partnerId: hadera.id } as never));

  const plant = must(await createPrintAgent({ data: "מחשב הדפסה" } as never));
  await call(plant.token, "hello", { computer: "GOLD-SERVER", printers: [{ target: gil.queueName, name: "Lexmark" }, { target: remote.queueName, name: "nope" }] });
  const plantJobId = crypto.randomUUID();
  await raw(
    `insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, target, format, payload, created_at) values ($1, (select plant_id from printers where id = $2), $2, 'pack', 1, 'queued', 'שלט מפעל', $3, 'png-pages', '{}', now() - interval '1 second')`,
    [plantJobId, gil.id, gil.queueName],
  );

  const takenBySupplier = await call(token, "jobs");
  assert.equal(takenBySupplier.body.job?.id, sent.jobId);
  assert.ok(String(takenBySupplier.body.job?.target).startsWith("remote:"));
  assert.equal((await call(other.body.token, "jobs")).body.job, null);
  assert.equal((await call(plant.token, "jobs")).body.job?.id, plantJobId);
  await call(token, "result", { id: sent.jobId, ok: true });
  const labelJob = await call(token, "jobs");
  assert.equal(labelJob.body.job?.id, labels.jobId);
  assert.equal(labelJob.body.job?.format, "ql-raster");

  const keptRemote = must(await printDocumentPages({ printerId: remote.id, refId: "note-r", title: "תעודה לספק", copies: 1, pages: [page], keep: true } as never));
  const hakama = before.find((p) => p.name === "מדפסת הקמה")!;
  const keptPlant = must(await printDocumentPages({ printerId: hakama.id, refId: "note-p", title: "תעודה", copies: 1, pages: [page], keep: true } as never));
  assert.equal(keptPlant.printer, "מדפסת משרד ב");
  await call(plant.token, "hello", { computer: "GOLD-SERVER", printers: [{ target: gil.queueName, name: "Lexmark" }] });
  assert.equal(((await raw(`select target from print_jobs where id = $1`, [keptRemote.jobId]))[0] as { target: string }).target, remote.queueName);

  await raw(`update connector_enrollments set expires_at = now() - interval '1 minute' where claimed_at is null`);
  const stale = await call("", "enroll", { computer: "OLD", version: "1.1.0", shared: [{ name: "Z", paper: "a4" }] });
  await raw(`update connector_enrollments set expires_at = now() - interval '1 minute' where id = (select id from connector_enrollments where computer = 'OLD')`);
  assert.equal((await api.claimRemotePrinter({ code: stale.body.code, partnerId: custa.id } as never)).ok, false);
  // קוד שפג (בעלים 10.11: "צריך אפשרות הארכה"): התוכנית לא נעצרת — היא מקבלת "פג", מאריכה, ואותו קוד מודבק
  const expired = await call(stale.body.token, "jobs");
  assert.equal(expired.status, 401);
  assert.equal(expired.body.expired, true, "the connector can tell an expired code from a revoked key");
  const extended = await call(stale.body.token, "extend");
  assert.equal(extended.body.ok, true);
  assert.ok(Date.parse(extended.body.expiresAt) > Date.now() + 71 * 3600_000, "72 more hours");
  assert.equal((await call(stale.body.token, "jobs")).body.linked, false, "the same token works again");
  must(await api.claimRemotePrinter({ code: stale.body.code, partnerId: custa.id } as never));
  assert.deepEqual((await call(stale.body.token, "extend")).body, { ok: true, linked: true }, "after pasting there is nothing to extend");
  assert.equal((await call("npa_" + "0".repeat(48), "extend")).status, 401, "a made-up key extends nothing");
  assert.match(script(), /"extend"/);
  assert.match(script(), /הארכת הקוד/);

  assert.equal((await call(token, "backup", {})).status, 403);
  assert.equal((await savePrinter({ id: remote.id, name: "אחר", queueName: "win:X", location: "" } as never)).ok, false);
  must(await api.revokePartnerConnector({ agentId: claimed.connectors[0]!.agentId } as never));
  assert.equal((await call(token, "jobs")).status, 401);
  assert.equal(must(await listA4Printers()).some((p) => p.id === remote.id), false);
});

async function listPartnerConnectorsSafe() {
  const res = await api.listPartnerConnectors();
  if (!res.ok) throw new Error(res.error);
  return res.data.connectors;
}

function script() {
  return readFileSync("public/supplier-connector/gold-flow-connector.ps1", "utf8");
}
