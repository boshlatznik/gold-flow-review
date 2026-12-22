// מדפסת למכונה מסוימת (בעלים 4.11: "אפשר לי גם בחירת מדפסת למכונה ספציפית - אפשר אחת לכל השלב ללא בחירה למכונה אם רוצים"):
// מכונה בלי בחירה מדפיסה במדפסת של השלב, ומכונה עם בחירה — במדפסת שלה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pallet from "@/lib/mes/pallet-api";
import { printerForCenter, retirePrinter, savePrinter, setMachinePrinter, setStationPrinter } from "@/lib/mes/printer-api";
import { getStation } from "@/lib/mes/api/station";
import { listStageSetup } from "@/lib/mes/api/stages";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function setup() {
  const uid = `mp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מדפסות" }));
  const stagePrinter = must(await savePrinter({ id: "", name: "של השלב", queueName: "win:Stage", location: "", paper: "a4" } as never));
  const ownPrinter = must(await savePrinter({ id: "", name: "של המכונה", queueName: "win:Own", location: "", paper: "a4" } as never));
  must(await setStationPrinter({ centerId: "glue", printerId: stagePrinter.id, kind: "sign" } as never));
  must(await api.createMachine({ name: `מכונה שנייה ${uid}`, centerId: "glue" } as never));
  const machines = (await raw(`select id from machines where plant_id = $1 and center_id = 'glue' and active order by name`, [p.plantId])) as { id: string }[];
  assert.ok(machines.length >= 2, "two machines at the stage");
  return { p, stagePrinter, ownPrinter, one: machines[0]!.id, two: machines[1]!.id };
}

test("a machine with no choice prints on the stage's printer; a machine with its own prints there; clearing it or retiring the printer goes back to the stage", async () => {
  const { p, stagePrinter, ownPrinter, one, two } = await setup();
  const at = async (machine: string) => (await printerForCenter(p.plantId, "glue", "sign", machine))?.id;
  assert.equal(await at(one), stagePrinter.id, "no choice: the stage");
  must(await setMachinePrinter({ machineId: one, printerId: ownPrinter.id, kind: "sign" } as never));
  assert.equal(await at(one), ownPrinter.id, "its own");
  assert.equal(await at(two), stagePrinter.id, "the other machine isn't touched");
  assert.equal((await printerForCenter(p.plantId, "glue", "sign"))?.id, stagePrinter.id, "with no machine: the stage");

  // מסך השלבים רואה את הבחירה
  const stages = must(await listStageSetup()).stages;
  const row = stages.find((s) => s.id === "glue")!.machines.find((m) => m.id === one)!;
  assert.deepEqual([row.printerId, row.labelPrinterId], [ownPrinter.id, ""]);

  must(await setMachinePrinter({ machineId: one, printerId: "", kind: "sign" } as never));
  assert.equal(await at(one), stagePrinter.id, "cleared: back to the stage");
  must(await setMachinePrinter({ machineId: one, printerId: ownPrinter.id, kind: "sign" } as never));
  must(await retirePrinter(ownPrinter.id as never));
  assert.equal(await at(one), stagePrinter.id, "a retired printer: back to the stage");
  assert.equal(((await raw(`select count(*)::int as n from machine_printers where machine_id = $1`, [one]))[0] as any).n, 0);
});

test("the station shows the machine's printer, a pallet on that machine uses it, and a label printer needs a stage with labels", async () => {
  const { p, stagePrinter, ownPrinter, one, two } = await setup();
  must(await setMachinePrinter({ machineId: one, printerId: ownPrinter.id, kind: "sign" } as never));
  const n = String(620000 + Math.floor(Math.random() * 9999));
  const orderId = must(await api.createOrder({ jobNo: n, orderNo: `PO-${n}`, customer: "לקוח", itemCode: `IT-${n}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2036-12-01" })).id;
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["glue", "pack"] }));
  must(await api.releaseWork([woId]));
  const view = must(await getStation(woId as never)) as any;
  assert.equal(view.printer.id, stagePrinter.id, "the stage's printer stays the default");
  assert.equal(view.machinePrinters[one].sign.id, ownPrinter.id);
  assert.equal(view.machinePrinters[two], undefined);

  must(await api.startSetup({ woId, machineId: one }));
  must(await api.startRun(woId));
  const label = must(await pallet.createPallet({ woId, qty: 100, print: true }));
  assert.match(label.printerName, /של המכונה/, "on that machine, its printer");

  const refused = await setMachinePrinter({ machineId: `${p.plantId}-kba`, printerId: ownPrinter.id, kind: "label" } as never);
  assert.equal(refused.ok, false, "printing has no container labels");
  assert.match((refused as { error: string }).error, /אין מדבקות/);
});
