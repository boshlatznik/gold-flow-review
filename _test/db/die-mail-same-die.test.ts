// מבלט שכבר במחסן בכתיב אחר (משתמש, 15.10.2026): במייל W9206 ובמחסן lw9206; X2542 ו־DGLX2542 נפתחו פעמיים.
// מבלט (Mavlet) אות + 4 ספרות = אותו מבלט גם עם אותיות לפני. מיגרציה 0097 מנקה את מה שכבר נפתח.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { raw, asUser, execSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { noteMailDies } from "@/lib/mes/mail/die-mail.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
async function newPlant() {
  const uid = `same-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל מבלטים" }));
}
const count = async (q: string, plantId: string) => Number(((await raw(q, [plantId]))[0] as any).n);

test("a die already in stock under another spelling is not opened again from mail: W9206 = lw9206", async () => {
  const p = await newPlant();
  await raw(`insert into dies (id, plant_id, dot, dot_key, status, location) values ($1, $2, 'lw9206', 'LW9206', 'stock', 'מדף 3')`, [crypto.randomUUID(), p.plantId]);
  const r = await noteMailDies(p.plantId, { sender: "user94@example.com", subject: "מבלט W9206", body: "מבלט W9206 מוכן", texts: [] }, "supplier");
  assert.deepEqual(r.created, [], "in stock — nothing new");
  assert.equal(await count(`select count(*)::int as n from dies where plant_id = $1`, p.plantId), 1);
  assert.equal(await count(`select count(*)::int as n from tasks where plant_id = $1 and title like 'מבלט חדש%'`, p.plantId), 0);
});

test("X2542 and DGLX2542 in mail open one die, not two (one mail or two)", async () => {
  const p = await newPlant();
  const one = await noteMailDies(p.plantId, { sender: "user94@example.com", subject: "X2542", body: "מבלט X2542", texts: [] }, "supplier");
  assert.deepEqual(one.created, ["X2542"]);
  const two = await noteMailDies(p.plantId, { sender: "user94@example.com", subject: "DGLX2542", body: "מבלט DGLX2542", texts: [] }, "supplier");
  assert.deepEqual(two.created, []);
  assert.equal(await count(`select count(*)::int as n from dies where plant_id = $1`, p.plantId), 1);
  assert.equal(await count(`select count(*)::int as n from tasks where plant_id = $1 and title like 'מבלט חדש%'`, p.plantId), 1);
  const other = await noteMailDies(p.plantId, { sender: "user94@example.com", subject: "X9206", body: "מבלט X9206", texts: [] }, "supplier");
  assert.deepEqual(other.created, ["X9206"], "another letter is another die");
});

test("migration 0097 removes the mail die that duplicates one already there (and closes its task); real new dies and handled ones stay", async () => {
  const p = await newPlant();
  let t = Date.parse("2026-10-14T08:00:00Z");
  const die = async (dot: string, key: string, status: string, opts: { mail?: boolean; handled?: boolean } = {}) => {
    const id = crypto.randomUUID();
    t += 60_000;
    await raw(`insert into dies (id, plant_id, dot, dot_key, status, note, created_at) values ($1, $2, $3, $4, $5, $6, $7)`, [id, p.plantId, dot, key, status, opts.mail ? `זוהה במייל: ${dot}` : "", new Date(t).toISOString()]);
    if (opts.mail) {
      await raw(`insert into die_events (id, plant_id, die_id, kind, note) values ($1, $2, $3, 'mail', 'נפתח ממייל')`, [crypto.randomUUID(), p.plantId, id]);
      await raw(`insert into tasks (id, plant_id, title, status, priority, assignee_role, created_by_name) values ($1, $2, $3, 'todo', 'high', 'prepress', 'מייל')`, [crypto.randomUUID(), p.plantId, `מבלט חדש DOT ${dot} — לאשר (זוהה במייל)`]);
    }
    if (opts.handled) await raw(`insert into die_events (id, plant_id, die_id, kind, note) values ($1, $2, $3, 'location', 'נקלט')`, [crypto.randomUUID(), p.plantId, id]);
  };
  await die("lw9206", "LW9206", "stock");
  await die("W9206", "W9206", "ordered", { mail: true }); // כפול של המלאי — נמחק
  await die("X2542", "X2542", "ordered", { mail: true }); // הראשון — נשאר
  await die("DGLX2542", "DGLX2542", "ordered", { mail: true }); // כפול של X2542 — נמחק
  await die("164575", "164575", "ordered", { mail: true }); // חדש באמת — נשאר
  await die("MY171593", "MY171593", "stock");
  await die("DOT 171593", "171593", "ordered", { mail: true, handled: true }); // מישהו כבר טיפל — נשאר
  await die("X9206", "X9206", "ordered", { mail: true }); // אות אחרת — מבלט אחר, נשאר
  await execSql(fs.readFileSync("migrations/0097_mail_dies_same_die.sql", "utf8"));
  const left = (await raw(`select dot from dies where plant_id = $1 `, [p.plantId])).map((r: any) => r.dot).sort();
  assert.deepEqual(left, ["164575", "DOT 171593", "MY171593", "X2542", "X9206", "lw9206"]);
  const open = (await raw(`select title from tasks where plant_id = $1 and status <> 'done' order by title`, [p.plantId])).map((r: any) => r.title);
  assert.deepEqual(open, [
    "מבלט חדש DOT 164575 — לאשר (זוהה במייל)",
    "מבלט חדש DOT DOT 171593 — לאשר (זוהה במייל)",
    "מבלט חדש DOT X2542 — לאשר (זוהה במייל)",
    "מבלט חדש DOT X9206 — לאשר (זוהה במייל)",
  ]);
});
