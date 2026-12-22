// הוספת מאפיין אחרי הייצור (בעלים 13.12.2026, 1003671D, "סוג UV"): החלון הציג רק תיבת טקסט — "חסר בחירה מרשימה".
// הכרטיס מחזיר לכל שדה ריק את סוג השדה והרשימה שלו, והחלון מציג את אותו שדה של ההזנה הרגילה (TraitInput): רשימה / מחסן / טקסט.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("retroactive attribute: an empty field on the job card carries its control and its list, and a value picked from the list is saved", async () => {
  const uid = `tl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל מאפיין מאוחר" }));
  const jobNo = String(620000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "קופסה", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["print", "uv", "die", "glue"] }));

  let card = must(await api.getJobCard(woId));
  const uv = card.traits.find((t) => t.centerId === "uv")!;
  const type = uv.empty.find((fd) => fd.key === "type") as { key: string; label: string; control?: string; options?: string[] } | undefined;
  assert.ok(type, "סוג UV is empty");
  assert.equal(type.control, "combo", "the field says it is a list");
  assert.ok(type.options?.includes("ספוט"), "with the list's values");
  const note = uv.empty.find((fd) => fd.key === "note") as { control?: string } | undefined;
  assert.equal(note?.control, "text", "a free-text field stays text");
  const die = card.traits.find((t) => t.centerId === "die")!.empty.find((fd) => fd.key === "dot") as { control?: string } | undefined;
  assert.ok(die?.control, "every field type is passed, not only lists");

  must(await api.addTraitLater({ woId, centerId: "uv", key: "type", value: "ספוט" }));
  card = must(await api.getJobCard(woId));
  assert.equal(card.traits.find((t) => t.centerId === "uv")!.filled.find((v) => v.key === "type")?.value, "ספוט");
});

test("retroactive attribute dialog uses the same field as the normal entry (list / store / text), not a bare text box", () => {
  const src = readFileSync("src/components/job-card.tsx", "utf8");
  const dialog = src.slice(src.indexOf("function TraitDialog"), src.indexOf("function Facet"));
  assert.match(dialog, /<TraitInput\b/, "the dialog renders TraitInput");
  assert.doesNotMatch(dialog, /<TextInput\b/, "no bare text box");
});
