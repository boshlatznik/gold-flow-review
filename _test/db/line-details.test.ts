// "פרטים" של שורה (בעלים 22.11, תווית מיכל של 1003335): "שורת הפרטים במדבקה לא נכונה. שים לב לפרטים מההזמנה ריק. תקן את הבאג בכל האתר".
// בהזמנה PO26000094 השורה של 1003335 בלי פרטים, והתווית הראתה "קמומיל יש · הזמנת רכש": תקציר המפרט של כל ההזמנה (orders.details),
// שמתחיל בשם השורה הראשונה. "פרטים" של שורה הם orders.lot — מה שבעמודת "פרטים" בחלון ההזמנה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as box from "@/lib/mes/box-api";
import { noteLineDetails } from "@/lib/mes/rules/delivery-pack";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const SUMMARY = "קמומיל יש · הזמנת רכש";

test("1003335: a line with no details prints no details on its container label, not the order's summary; a line with details prints its own; reprints too", async () => {
  const uid = `ld-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל פרטים" }));
  const line = async (jobNo: string, item: string, description: string, lot: string) => {
    const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: "PO26000094", customer: "חברת תה", itemCode: item, description, details: lot, qty: 1000, gross: 1000, dueDate: "2026-12-02" }));
    // כמו בקליטה: details = תקציר המפרט של ההזמנה (זהה לכל השורות), lot = פרטים של השורה
    await raw(`update orders set details = $2, lot = $3 where id = $1`, [orderId, SUMMARY, lot]);
    const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
    must(await api.saveRoute({ woId, centers: ["glue", "ship"] }));
    must(await api.releaseWork([woId]));
    return woId;
  };
  const green = await line("903335", "BXYESH006", "תה ירוק נענע יש", "");
  const lemon = await line("903339", "7296073718956", "חליטת לימונית לואיזה", "לואיזה 20 שקיות");
  const machine = (await raw(`select id from machines where plant_id = $1 and center_id = 'glue' limit 1`, [p.plantId]))[0] as { id: string };

  must(await api.startSetup({ woId: green, machineId: machine.id }));
  must(await api.startRun(green));
  const made = must(await box.createBoxLabels({ woId: green, totalQty: 700, unitsPerBox: 350, spool: false } as never));
  assert.deepEqual(made.boxes.map((b) => b.details), ["", ""], "the line has no details: none on the label");
  assert.equal(made.boxes[0]!.description, "תה ירוק נענע יש");
  const again = must(await box.reprintLabel({ woId: green, spool: false } as never));
  assert.ok(again.boxes.length > 0 && again.boxes.every((b) => b.details === ""), "a reprint shows the same");
  must(await api.clearRun(green));

  must(await api.startSetup({ woId: lemon, machineId: machine.id }));
  must(await api.startRun(lemon));
  const own = must(await box.createBoxLabels({ woId: lemon, totalQty: 350, unitsPerBox: 350, spool: false } as never));
  assert.deepEqual(own.boxes.map((b) => b.details), ["לואיזה 20 שקיות"]);

  // תעודה, אישור הזמנה, שורת חלק בכרטיס: אותו כלל
  assert.equal(noteLineDetails(""), "");
  assert.equal(noteLineDetails(" לואיזה 20 שקיות "), "לואיזה 20 שקיות");
});
