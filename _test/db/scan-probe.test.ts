// בדיקה ידנית: קריאת הזמנות אמיתיות דרך readOrderFile (אותו מסלול כמו העלאה במסך פתיחת הזמנה).
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";

const dir = path.join(process.env.USERPROFILE ?? "", "Documents", "הזמנות לדוגמא");
const files = (process.env.SCAN_FILES ?? "CCF_002665.pdf").split("|");

test("read sample orders", async () => {
  const uid = crypto.randomUUID();
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'מנהל', $2, true)`, [uid, `${uid}@t.test`]);
  asUser(uid);
  await api.bootstrap({});
  for (const name of files) {
    const bytes = fs.readFileSync(path.join(dir, name));
    const started = Date.now();
    const res: any = await api.readOrderFile({ name, mime: "application/pdf", data: bytes.toString("base64") });
    console.log(`\n=== ${name} (${Math.round((Date.now() - started) / 1000)}s)`);
    if (!res.ok) {
      console.log("שגיאה:", res.error);
      continue;
    }
    const p = res.data.pulled;
    console.log({ customer: p.customer, orderNo: p.orderNo, taxId: p.taxId, city: p.city, openedOn: p.openedOn, contact: p.contact });
    for (const line of p.lines) console.log("  •", line.itemCode, "|", line.description, "| כמות", line.qty, "| מחיר", line.unitPrice);
  }
});
