// הדפסת דף A4 דרך סוכן ההדפסה: אילו מדפסות זמינות באמת, ומי לוקח את העבודה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPrintAgent } from "@/lib/mes/print-agent";
import { handlePrintAgent } from "@/lib/mes/print-agent.server";
import { listA4Printers, listKeptPrints, printDocumentPages, retryKeptPrint, savePrinter } from "@/lib/mes/printer-api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const call = async (token: string, action: string, body: object = {}) =>
  (await handlePrintAgent(
    new Request(`http://x/api/print-agent/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }),
    action,
  ).then((r) => r.json())) as any;

test("documents aren't lost (owner 1.11): with no printer available a delivery note or order waits, past the 15 minutes, and goes out when a printer connects; a sign still expires", async () => {
  const uid = `pk-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מסמכים" }));
  const printers = must(await listA4Printers());
  const gil = printers.find((x) => x.name === "מדפסת משרד ב")!;
  const glue = printers.find((x) => x.name === "מדפסת הדבקה")!;
  const page = Buffer.from("x".repeat(200)).toString("base64");
  const kept = must(await listKeptPrints());
  assert.deepEqual(kept, []);

  // no print computer at all: the order waits, and says for which printer
  const sent = must(await printDocumentPages({ printerId: "", refId: "order-1", title: "אישור הזמנה 26/1", copies: 1, pages: [page], keep: true } as never));
  assert.equal(sent.held, true);
  assert.equal(sent.printer, "מדפסת משרד ב");
  // a sign with no printer is still refused at once, as before
  assert.equal((await printDocumentPages({ printerId: gil.id, refId: "s", title: "שלט", copies: 1, pages: [page] } as never)).ok, false);

  // an hour later it's still there, with its file; a sign of that age isn't
  await raw(`update print_jobs set created_at = now() - interval '1 hour' where id = $1`, [sent.jobId]);
  const signId = crypto.randomUUID();
  await raw(`insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, target, format, payload, created_at) values ($1, $2, $3, 'pack', 1, 'queued', 'שלט', $4, 'png-pages', '{}', now() - interval '1 hour')`, [signId, p.plantId, gil.id, gil.queueName]);

  // only the glue printer connects: the order goes there, not lost and not waiting for the former IT person
  const pc = must(await createPrintAgent({ data: "מחשב הדפסה" } as never));
  await call(pc.token, "hello", { computer: "GOLD-SERVER", printers: [{ target: glue.queueName, name: "HP" }] });
  const sign = (await raw(`select status, payload from print_jobs where id = $1`, [signId]))[0] as { status: string; payload: string | null };
  assert.deepEqual([sign.status, sign.payload], ["failed", null], "a sign expires");
  const job = (await call(pc.token, "jobs")).job;
  assert.equal(job?.id, sent.jobId);
  assert.equal(job?.target, glue.queueName);
  assert.ok(JSON.parse(job.payload).pages.length === 1, "the file is still there");

  // it fails at the printer: the file stays, and can be sent again
  await call(pc.token, "result", { id: sent.jobId, ok: false, error: "נגמר הנייר" });
  let rows = must(await listKeptPrints());
  assert.deepEqual([rows[0]?.status, rows[0]?.error, rows[0]?.printer], ["failed", "נגמר הנייר", "מדפסת הדבקה"]);
  const stored = (await raw(`select payload from print_jobs where id = $1`, [sent.jobId]))[0] as { payload: string | null };
  assert.ok(stored.payload, "the file isn't deleted");
  must(await retryKeptPrint(sent.jobId as never));
  assert.equal((await call(pc.token, "jobs")).job?.id, sent.jobId);
  await call(pc.token, "result", { id: sent.jobId, ok: true });
  // and it says where it printed
  rows = must(await listKeptPrints());
  assert.deepEqual([rows[0]?.status, rows[0]?.printer], ["done", "מדפסת הדבקה"]);

  // the former IT person's office connects: the default, and the chosen one that isn't available moves to it
  await call(pc.token, "hello", { computer: "GOLD-SERVER", printers: [{ target: glue.queueName, name: "HP" }, { target: gil.queueName, name: "Lexmark" }] });
  const hakama = printers.find((x) => x.name === "מדפסת הקמה")!;
  const moved = must(await printDocumentPages({ printerId: hakama.id, refId: "n", title: "תעודה", copies: 1, pages: [page], keep: true } as never));
  assert.deepEqual([moved.held, moved.printer], [false, "מדפסת משרד ב"]);
  // a stuck kept job returns to the queue even after the 15 minutes
  await call(pc.token, "jobs");
  await raw(`update print_jobs set created_at = now() - interval '1 hour', claimed_at = now() - interval '10 minutes' where id = $1`, [moved.jobId]);
  await call(pc.token, "hello", { computer: "GOLD-SERVER", printers: [{ target: gil.queueName, name: "Lexmark" }] });
  assert.equal(((await raw(`select status from print_jobs where id = $1`, [moved.jobId]))[0] as { status: string }).status, "queued");
});

test("A4 printing: only a Windows printer that a connected print computer sees is offered; an agent takes only jobs for printers it sees", async () => {
  const uid = `pa-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל הדפסה" }));
  const printers = must(await listA4Printers());
  const gil = printers.find((x) => x.name === "מדפסת משרד ב")!;
  const hakama = printers.find((x) => x.name === "מדפסת הקמה")!;
  assert.ok(printers.every((x) => x.paper === "a4"), "label printers are not offered");
  assert.equal(gil.ready, false);
  assert.match(gil.why, /אין מחשב הדפסה מחובר/);
  // מחשב הדפסה מתחבר ומדווח מה הוא רואה
  const office = must(await createPrintAgent({ data: "מחשב הדפסה" } as never));
  await call(office.token, "hello", { computer: "GOLD-SERVER", printers: [{ target: gil.queueName, name: "Lexmark" }] });
  const after = must(await listA4Printers());
  assert.equal(after.find((x) => x.id === gil.id)?.ready, true);
  assert.match(after.find((x) => x.id === hakama.id)!.why, /כתובת IP/, "an IP printer can't print A4 pages");
  // מדפסת win: שמחשב ההדפסה לא רואה
  must(await savePrinter({ id: hakama.id, name: hakama.name, queueName: "win:NOT-THERE", location: hakama.location }));
  assert.match(must(await listA4Printers()).find((x) => x.id === hakama.id)!.why, /לא רואה אותה/);
  // עבודה למדפסת שהמחשב לא רואה — לא נלקחת על ידו; עבודה למדפסת שהוא רואה — נלקחת
  const page = Buffer.from("x".repeat(200)).toString("base64");
  // שליחה למדפסת שאף מחשב לא רואה — נעצרת מיד עם הסיבה (לא נשארת בתור)
  const refused = await printDocumentPages({ printerId: hakama.id, refId: "t", title: "t", copies: 1, pages: [page] } as never);
  assert.equal(refused.ok, false);
  assert.match((refused as { error: string }).error, /לא רואה אותה/);
  // עבודה ישנה שכבר בתור למדפסת כזו — לא נלקחת על ידי מחשב שלא רואה אותה
  await raw(`insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, target, format, payload) values ($1, $2, $3, 'ship', 1, 'queued', 't', 'win:NOT-THERE', 'png-pages', '{}')`, [crypto.randomUUID(), p.plantId, hakama.id]);
  assert.equal((await call(office.token, "jobs")).job, null, "not taken by a computer that doesn't see the printer");
  const sent = must(await printDocumentPages({ printerId: gil.id, refId: "t", title: "t", copies: 1, pages: [page] } as never));
  const job = (await call(office.token, "jobs")).job;
  assert.equal(job?.id, sent.jobId);
  assert.equal(job?.target, gil.queueName);
  // מדפסת שסומנה בניהול "כבויה": Windows היה מקבל את העבודה ושום דבר לא יוצא — לא מוצעת ולא נשלחת
  must(await savePrinter({ id: gil.id, name: gil.name, queueName: gil.queueName, location: "כבויה, בלי כתובת" }));
  const off = must(await listA4Printers()).find((x) => x.id === gil.id)!;
  assert.equal(off.ready, false);
  // 16.12.2026: the reason also says how to print on it again (rules/a4-why.ts)
  assert.match(off.why, /^מסומנת בניהול ככבויה\. כדי להדפיס בה/);
  assert.equal((await printDocumentPages({ printerId: gil.id, refId: "t", title: "t", copies: 1, pages: [page] } as never)).ok, false);
});

// בעלים 17.12.2026 08:04: "למה לא הדפיס כשהיוזר לא היה מחובר ב gold server?" — הסוכן הישן כבוי, השרת חי ורואה את המדפסת
test("17.12: the old agent is off but a live plant server sees the printer: the page is offered and the job is made (the server prints it as backup)", async () => {
  const uid = `pa-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל גיבוי" }));
  const gil = must(await listA4Printers()).find((x) => x.name === "מדפסת משרד ב")!;
  const queue = gil.queueName.replace(/^win:/, "");
  const office = must(await createPrintAgent({ data: "מחשב הדפסה" } as never));
  await call(office.token, "hello", { computer: "GOLD-SERVER", printers: [{ target: gil.queueName, name: "Lexmark" }] });
  // the old agent went silent last night
  await raw(`update print_agents set last_seen = now() - interval '11 hours' where plant_id = $1`, [p.plantId]);
  const page = Buffer.from("x".repeat(200)).toString("base64");
  const before = await printDocumentPages({ printerId: gil.id, refId: "t", title: "t", copies: 1, pages: [page] } as never);
  assert.equal(before.ok, false, "no server: refused as before");
  assert.match((before as { error: string }).error, /GOLD-SERVER/);
  const status = (state: string) => JSON.stringify({ modules: { print: { state } }, discovery: { printers: { local: [{ name: queue }] } } });
  const sid = crypto.randomUUID();
  await raw(`insert into servers (id, plant_id, kind, name, computer, public_key, last_hello_at, status) values ($1, $2, 'plant', 'חשבשבת', 'MAIN_SERVER', 'k', now() - interval '1 minute', $3::jsonb)`, [sid, p.plantId, status("backup")]);
  assert.equal(must(await listA4Printers()).find((x) => x.id === gil.id)?.ready, true, "offered");
  const sent = must(await printDocumentPages({ printerId: gil.id, refId: "t", title: "t", copies: 1, pages: [page] } as never));
  assert.ok(sent.jobId, "the job is made");
  // a server that stopped saying hello, or whose print module is in error, does not count
  await raw(`update servers set last_hello_at = now() - interval '20 minutes' where id = $1`, [sid]);
  assert.equal(must(await listA4Printers()).find((x) => x.id === gil.id)?.ready, false, "stale hello");
  await raw(`update servers set last_hello_at = now(), status = $2::jsonb where id = $1`, [sid, status("error")]);
  assert.equal(must(await listA4Printers()).find((x) => x.id === gil.id)?.ready, false, "module in error");
});
