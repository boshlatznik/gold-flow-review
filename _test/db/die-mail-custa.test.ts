// לקוח א (משתמש, 15.10.2026): המספרים בהזמנות הרכש שלהם (S072867, SB72197) נפתחו כ"מבלט חדש" — הם לא המבלטים שלנו.
// מייל מלקוח א (גם מועבר מ־office@) לא פותח מבלטים; מייל של לקוח אחר עדיין כן. מיגרציה 0096 מנקה את מה שכבר נפתח.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { raw, asUser, execSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { noDieMail, noteMailDies } from "@/lib/mes/mail/die-mail.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
async function newPlant() {
  const uid = `inf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל מבלטים" }));
}

const FORWARDED = "מאת: Sample Buyer <user86@example.com>\nנשלח: יום רביעי, 14 באוקטובר 2026\nנושא: הזמנת רכש 660158\n\nשלום, מצ\"ב הזמנת רכש 660158";

test("Custa mail is recognised — direct, or forwarded from our office (the original sender in the body); another customer is not", () => {
  assert.equal(noDieMail({ sender: "user86@example.com" }), true);
  assert.equal(noDieMail({ sender: "user18@example.com", body: FORWARDED }), true);
  assert.equal(noDieMail({ sender: "buyer@lumiere.example", body: "מבלט DOT164433" }), false);
});

test("an Custa order does not open dies or tasks; another customer's order with a new die still does", async () => {
  const p = await newPlant();
  const text = "מבלט S072867 · מבלט SB72197";
  const inf = await noteMailDies(p.plantId, { sender: "user18@example.com", subject: "FW: הזמנת רכש 660158", body: FORWARDED, texts: [text] }, "customer");
  assert.deepEqual(inf.created, []);
  assert.equal(((await raw(`select count(*)::int as n from dies where plant_id = $1`, [p.plantId]))[0] as any).n, 0);
  assert.equal(((await raw(`select count(*)::int as n from tasks where plant_id = $1 and title like 'מבלט חדש%'`, [p.plantId]))[0] as any).n, 0);
  const other = await noteMailDies(p.plantId, { sender: "buyer@lumiere.example", subject: "PO 4500-7781", body: "מבלט חדש DOT171002 להזמנה", texts: [] }, "customer");
  assert.deepEqual(other.created, ["DOT171002"]);
});

test("migration 0096 removes the dies already opened from Custa mail (and closes their tasks); a die someone handled, or from another customer, stays", async () => {
  const p = await newPlant();
  const box = crypto.randomUUID();
  await raw(`insert into mailboxes (id, plant_id, user_id, address) values ($1, $2, 'u', 'user18@example.com')`, [box, p.plantId]);
  const msg = async (subject: string, from: string, excerpt: string) =>
    raw(`insert into mail_messages (id, plant_id, mailbox_id, graph_id, from_address, subject, excerpt) values ($1, $2, $3, $4, $5, $6, $7)`, [crypto.randomUUID(), p.plantId, box, crypto.randomUUID(), from, subject, excerpt]);
  await msg("FW: הזמנת רכש 660158", "user18@example.com", FORWARDED);
  await msg("PO 4500-7781", "buyer@lumiere.example", "מבלט חדש DOT171002");
  const die = async (dot: string, subject: string, extra = false) => {
    const id = crypto.randomUUID();
    await raw(`insert into dies (id, plant_id, dot, dot_key, status, note) values ($1, $2, $3, $3, 'ordered', $4)`, [id, p.plantId, dot, `זוהה במייל: ${subject}`]);
    await raw(`insert into die_events (id, plant_id, die_id, kind, note) values ($1, $2, $3, 'mail', 'נפתח ממייל')`, [crypto.randomUUID(), p.plantId, id]);
    if (extra) await raw(`insert into die_events (id, plant_id, die_id, kind, note) values ($1, $2, $3, 'location', 'נקלט')`, [crypto.randomUUID(), p.plantId, id]);
    await raw(`insert into tasks (id, plant_id, title, status, priority, assignee_role, created_by_name) values ($1, $2, $3, 'todo', 'high', 'prepress', 'מייל')`, [crypto.randomUUID(), p.plantId, `מבלט חדש DOT ${dot} — לאשר (זוהה במייל)`]);
  };
  await die("S072867", "FW: הזמנת רכש 660158");
  await die("SB72197", "FW: הזמנת רכש 660158");
  await die("SZ72376", "FW: הזמנת רכש 660158", true); // מישהו כבר טיפל בו — נשאר
  await die("DOT171002", "PO 4500-7781"); // לקוח אחר — נשאר
  await execSql(fs.readFileSync("migrations/0096_custa_not_dies.sql", "utf8"));
  const left = (await raw(`select dot from dies where plant_id = $1 order by dot`, [p.plantId])).map((r: any) => r.dot);
  assert.deepEqual(left, ["DOT171002", "SZ72376"]);
  const open = (await raw(`select title from tasks where plant_id = $1 and status <> 'done' order by title`, [p.plantId])).map((r: any) => r.title);
  assert.deepEqual(open, ["מבלט חדש DOT DOT171002 — לאשר (זוהה במייל)", "מבלט חדש DOT SZ72376 — לאשר (זוהה במייל)"]);
});
