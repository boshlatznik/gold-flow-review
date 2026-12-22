// תור האישורים מהמייל (/approvals) נחתך ב־100 בלי דפדוף: 73 מתוך 173 ממתינים לא נראו (18.11).
// עכשיו: דף של 100, סך הכול לכל לשונית, ודף הבא באותו סדר — כל פריט מגיע, אף אחד לא פעמיים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { proposalQuery } from "@/lib/mes/api/mail";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant(name: string) {
  const uid = `ip-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name })) as { plantId: string; userId: string };
  await raw(`update members set can_approve_mail = true where plant_id = $1`, [p.plantId]);
  return { ...p, uid };
}

/** n הצעות במצב status, כל אחת דקה אחרי הקודמת; שתיים באותו רגע בדיוק — כדי שהסדר יהיה יציב גם בתיקו */
async function seed(plantId: string, mailboxId: string, status: string, n: number, tag: string) {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const mid = crypto.randomUUID();
    const pid = crypto.randomUUID();
    const at = `2026-11-01T08:00:00Z`;
    const minutes = i === 1 ? 0 : i; // 0 ו־1 באותו רגע
    await raw(
      `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state)
       values ($1, $2, $3, $4, $4, 'buyer@client.test', $5, 'הזמנה', 'processed')`,
      [mid, plantId, mailboxId, `${tag}-${i}`, `${tag} ${i}`],
    );
    await raw(
      `insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status, created_at, decided_at)
       values ($1, $2, $3, 'new_order', $4, '{}', $5, $6::timestamptz + make_interval(mins => $7::int), case when $5 in ('approved', 'rejected') then $6::timestamptz + make_interval(mins => $7::int + 1) end)`,
      [pid, plantId, mid, `${tag} ${i}`, status, at, minutes],
    );
    ids.push(pid);
  }
  return ids;
}

test("approvals queue: 173 pending show 100 with the total, the next page brings the other 73 in the same order, nothing twice; blocked and done count apart; a page never exceeds 300", async () => {
  const p = await plant("מפעל תור ארוך");
  const mailboxId = `box-${p.plantId}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address) values ($1, $2, $3, 'orders@client.test')`, [mailboxId, p.plantId, p.uid]);
  const pending = await seed(p.plantId, mailboxId, "pending", 173, "pend");
  const blocked = await seed(p.plantId, mailboxId, "blocked", 3, "blk");
  const done = [...(await seed(p.plantId, mailboxId, "approved", 120, "ok")), ...(await seed(p.plantId, mailboxId, "rejected", 5, "no"))];

  // כמו פעם: רק שם הלשונית → הדף הראשון של 100, אבל עם הסך הכול
  const first = must(await (api.listProposals as any)("pending"));
  assert.equal(first.items.length, 100);
  assert.equal(first.total, 173, "the screen can say 100 of 173");
  assert.equal(first.counts.pending, 173);
  assert.equal(first.counts.blocked, 3);

  // דפדוף עד הסוף: כל 173 מגיעים, כל אחד פעם אחת. ברירת המחדל מ־18.11 (תוכנית הקליטה P2): המייל החדש קודם —
  // 73 החדשים היו אלה שלא נראו. הסדר הישן (הוותיק קודם) נשאר ב־sort: "old"
  const seen: string[] = [];
  for (let offset = 0; offset < 1000; ) {
    const page = must(await (api.listProposals as any)({ tab: "pending", offset, limit: 100 }));
    assert.equal(page.total, 173);
    if (!page.items.length) break;
    seen.push(...page.items.map((x: { id: string }) => x.id));
    offset += page.items.length;
  }
  assert.equal(seen.length, 173, "every pending item is reachable");
  assert.equal(new Set(seen).size, 173, "none twice");
  assert.deepEqual(new Set(seen), new Set(pending));
  const order = (await raw(`select id from mail_proposals where plant_id = $1 and status = 'pending' order by created_at desc, id`, [p.plantId])).map((r: any) => r.id);
  assert.deepEqual(seen, order, "newest first, stable on ties");
  const oldest: string[] = [];
  for (let offset = 0; offset < 1000; ) {
    const page = must(await (api.listProposals as any)({ tab: "pending", offset, limit: 100, sort: "old" }));
    if (!page.items.length) break;
    oldest.push(...page.items.map((x: { id: string }) => x.id));
    offset += page.items.length;
  }
  const before = (await raw(`select id from mail_proposals where plant_id = $1 and status = 'pending' order by created_at, id`, [p.plantId])).map((r: any) => r.id);
  assert.deepEqual(oldest, before, "sort: old is the order as before, oldest first, stable on ties");
  assert.deepEqual(seen.slice(0, 100), first.items.map((x: { id: string }) => x.id), "page one by name equals page one by offset");

  // טעינה מחדש אחרי פעולה: אותו מספר שכבר הוצג, עד 300 — לא כל התור
  const big = must(await (api.listProposals as any)({ tab: "pending", offset: 0, limit: 5000 }));
  assert.equal(big.items.length, 173);
  const noFilter = { q: "", from: "", to: "", customer: "", kind: "", sort: "new", conf: "", triage: "" };
  assert.deepEqual(proposalQuery({ tab: "done", limit: 5000 }), { tab: "done", offset: 0, limit: 300, ...noFilter }, "a page never exceeds 300");
  assert.deepEqual(proposalQuery("blocked"), { tab: "blocked", offset: 0, limit: 100, ...noFilter });
  assert.deepEqual(proposalQuery({ tab: "evil", offset: -3, limit: 0 }), { tab: "pending", offset: 0, limit: 100, ...noFilter });

  // "טופל": הסך הכול כולל אושרו ונדחו, והדף השני משלים
  const d1 = must(await (api.listProposals as any)({ tab: "done", offset: 0 }));
  const d2 = must(await (api.listProposals as any)({ tab: "done", offset: d1.items.length }));
  assert.equal(d1.items.length, 100);
  assert.equal(d2.items.length, 25);
  assert.deepEqual(new Set([...d1.items, ...d2.items].map((x: { id: string }) => x.id)), new Set(done));

  const b = must(await (api.listProposals as any)({ tab: "blocked" }));
  assert.equal(b.total, 3);
  assert.deepEqual(new Set(b.items.map((x: { id: string }) => x.id)), new Set(blocked));

  // קלט גרוע לא פותח את התור כולו ולא נופל
  const bad = must(await (api.listProposals as any)({ tab: "pending", offset: -5, limit: "x" }));
  assert.equal(bad.items.length, 100);
  assert.deepEqual(bad.items.map((x: { id: string }) => x.id), seen.slice(0, 100));
});
