/**
 * The deliveries WhatsApp group for the logistics bot (the owner 15.12.2026, "כן, קריאה + תשובה בקבוצה"; rules in rules/dispatch-group.ts).
 *   • The owner picks the group in ניהול → משאית → בוט לוגיסטיקה (logistics_bot.group_chat, migration 0377).
 *   • The meals tick (every 5 minutes) queues a read of the group in group hours through the plant's WhatsApp relay (meal_wa_jobs,
 *     idem dlv:…, taken by GOLD FLOW Server). The messages land in meal_wa_messages like every read, marked handled 'dispatch' so the
 *     lunch automation never acts on them.
 *   • The bot reads them with GET /api/bot/group?since=… and posts with POST /api/bot/group-send { text } (scope group:send, the owner's).
 */
import type { getSql } from "@/lib/db";
import { DLV_HANDLED, GROUP_READ_MINUTES, GROUPS_CHAT, dlvIdem, groupChatOf, groupReadTime } from "@/lib/mes/rules/dispatch-group";

type Sql = Awaited<ReturnType<typeof getSql>>;

export async function groupChatOfPlant(sql: Sql, plantId: string): Promise<string> {
  return (await sql<{ group_chat: string }>`select group_chat from logistics_bot where plant_id = ${plantId}`)[0]?.group_chat ?? "";
}

/** one read per plant whose bot has a key and a group, in group hours, at most every GROUP_READ_MINUTES, never two waiting at once */
export async function queueGroupReads(sql: Sql, now: Date): Promise<number> {
  if (!groupReadTime(now)) return 0;
  const edge = new Date(now.getTime() - GROUP_READ_MINUTES * 60_000).toISOString();
  const plants = await sql<{ plant_id: string; group_chat: string }>`
    select plant_id, group_chat from logistics_bot
    where group_chat <> '' and key_hash <> '' and (group_read_at is null or group_read_at < ${edge}::timestamptz)
  `;
  let n = 0;
  for (const p of plants) {
    const pending = await sql`select 1 from meal_wa_jobs where plant_id = ${p.plant_id} and chat = ${p.group_chat} and kind = 'read' and status in ('pending', 'taken')`;
    await sql`update logistics_bot set group_read_at = ${now.toISOString()}::timestamptz where plant_id = ${p.plant_id}`;
    if (pending.length) continue;
    await sql`
      insert into meal_wa_jobs (id, plant_id, kind, chat, idem, dry_run, created_at)
      values (${crypto.randomUUID()}, ${p.plant_id}, 'read', ${p.group_chat}, ${dlvIdem(`read:${crypto.randomUUID()}`)}, false, ${now.toISOString()}::timestamptz)
    `;
    n++;
  }
  return n;
}

/** after a read of the group came back: its messages belong to the deliveries module, never to the lunch automation */
export async function onGroupRead(sql: Sql, plantId: string, chat: string): Promise<void> {
  await sql`update meal_wa_messages set handled = ${DLV_HANDLED} where plant_id = ${plantId} and chat = ${chat} and handled = ''`;
}

export type GroupMessage = { id: string; at: string; sender: string; senderName: string; fromMe: boolean; kind: string; text: string };
export type GroupSend = { id: string; at: string; status: string; error: string };

/**
 * What the bot reads: the group's messages that reached the site after `since` (the cursor is when the site stored them, so a message
 * read late is never skipped), oldest first, at most 200; `next` is the cursor for the following call. Also the bot's last posts and
 * whether each went out. Without a group: configured false and nothing else.
 */
export async function groupFeed(sql: Sql, plantId: string, since: string): Promise<{ configured: boolean; lastRead: string; messages: GroupMessage[]; next: string; more: boolean; sends: GroupSend[] }> {
  const b = (await sql<{ group_chat: string; group_read_at: string | null }>`select group_chat, to_json(group_read_at)#>>'{}' as group_read_at from logistics_bot where plant_id = ${plantId}`)[0];
  const chat = b?.group_chat ?? "";
  if (!chat) return { configured: false, lastRead: "", messages: [], next: since, more: false, sends: [] };
  const from = since && !Number.isNaN(Date.parse(since)) ? new Date(since).toISOString() : new Date(Date.now() - 24 * 3_600_000).toISOString();
  const rows = await sql<{ msg_id: string; at: string | null; sender: string; sender_name: string; from_me: boolean; kind: string; body: string; seen_at: string }>`
    select msg_id, to_json(at)#>>'{}' as at, sender, sender_name, from_me, kind, body, to_json(seen_at)#>>'{}' as seen_at
    from meal_wa_messages
    where plant_id = ${plantId} and chat = ${chat} and seen_at > ${from}::timestamptz
    order by seen_at, at nulls last, msg_id limit 201
  `;
  const more = rows.length > 200;
  const page = rows.slice(0, 200);
  const sends = await sql<{ id: string; created_at: string; status: string; error: string }>`
    select id, to_json(created_at)#>>'{}' as created_at, status, error from meal_wa_jobs
    where plant_id = ${plantId} and chat = ${chat} and kind = 'send_text' and split_part(idem, ':', 1) = 'dlv'
    order by created_at desc limit 10
  `;
  return {
    configured: true,
    lastRead: b?.group_read_at ?? "",
    messages: page
      .map((r) => ({ id: r.msg_id, at: r.at ?? r.seen_at, sender: r.sender, senderName: r.sender_name, fromMe: r.from_me, kind: r.kind, text: r.body }))
      .sort((a, z) => (a.at < z.at ? -1 : a.at > z.at ? 1 : 0)),
    next: page.length ? page[page.length - 1]!.seen_at : from,
    more,
    sends: sends.map((s) => ({ id: s.id, at: s.created_at, status: s.status === "done" ? "sent" : s.status === "failed" ? "failed" : "waiting", error: s.error })),
  };
}

/** how many posts the bot queued for the group in the last hour */
export async function groupSendsLastHour(sql: Sql, plantId: string, now: Date): Promise<number> {
  const edge = new Date(now.getTime() - 3_600_000).toISOString();
  return Number(
    (await sql<{ n: number }>`select count(*)::int as n from meal_wa_jobs where plant_id = ${plantId} and kind = 'send_text' and split_part(idem, ':', 1) = 'dlv' and created_at > ${edge}::timestamptz`)[0]?.n ?? 0,
  );
}

/** the bot's post in the group: one send job, real (not a dry run): the owner said yes to posting in the group on 15.12 */
export async function queueGroupSend(sql: Sql, plantId: string, chat: string, text: string, now: Date): Promise<string> {
  const id = crypto.randomUUID();
  await sql`
    insert into meal_wa_jobs (id, plant_id, kind, chat, body, idem, dry_run, created_at)
    values (${id}, ${plantId}, 'send_text', ${chat}, ${text}, ${dlvIdem(`send:${id}`)}, false, ${now.toISOString()}::timestamptz)
  `;
  return id;
}

/** the owner/admin setting: the group (empty = off). Returns before/after for the action log */
export async function setGroupChat(sql: Sql, plantId: string, chat: string): Promise<{ before: string; after: string }> {
  const row = (await sql<{ group_chat: string }>`select group_chat from logistics_bot where plant_id = ${plantId}`)[0];
  if (!row) {
    await sql`insert into logistics_bot (plant_id, group_chat) values (${plantId}, ${chat})`;
    return { before: "", after: chat };
  }
  await sql`update logistics_bot set group_chat = ${chat}, group_read_at = null where plant_id = ${plantId}`;
  return { before: row.group_chat, after: chat };
}

/**
 * The deliveries-group picker (the owner 15.12: "כן, רשימת קבוצות במסך"): ask GOLD FLOW Server (0.25.0+) for its WhatsApp groups. One request
 * waiting at most; the answer lands in storeGroupList. Returns false when one is already waiting.
 */
export async function requestGroupList(sql: Sql, plantId: string, now: Date): Promise<boolean> {
  const edge = new Date(now.getTime() - GROUP_LIST_WAIT_MS).toISOString();
  // an unanswered request older than 3 minutes is dropped, so a new one can go (e.g. after the server was updated)
  await sql`update meal_wa_jobs set status = 'failed', error = 'no answer', done_at = ${now.toISOString()}::timestamptz where plant_id = ${plantId} and chat = ${GROUPS_CHAT} and kind = 'read' and status in ('pending', 'taken') and created_at < ${edge}::timestamptz`;
  const pending = await sql`select 1 from meal_wa_jobs where plant_id = ${plantId} and chat = ${GROUPS_CHAT} and kind = 'read' and status in ('pending', 'taken')`;
  if (pending.length) return false;
  await sql`
    insert into meal_wa_jobs (id, plant_id, kind, chat, idem, dry_run, created_at)
    values (${crypto.randomUUID()}, ${plantId}, 'read', ${GROUPS_CHAT}, ${dlvIdem(`groups:${crypto.randomUUID()}`)}, false, ${now.toISOString()}::timestamptz)
  `;
  return true;
}

/** the server's answer replaces the plant's list: id = the group id (…@g.us), body = its name. Kept in meal_wa_messages under GROUPS_CHAT */
export async function storeGroupList(sql: Sql, plantId: string, messages: unknown[], now: Date): Promise<number> {
  await sql`delete from meal_wa_messages where plant_id = ${plantId} and chat = ${GROUPS_CHAT}`;
  let n = 0;
  for (const raw of messages.slice(0, 500)) {
    const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const id = groupChatOf(o.id);
    if (!id) continue;
    await sql`
      insert into meal_wa_messages (plant_id, chat, msg_id, kind, body, at, handled)
      values (${plantId}, ${GROUPS_CHAT}, ${id}, 'text', ${String(o.body ?? "").slice(0, 200)}, ${now.toISOString()}::timestamptz, ${DLV_HANDLED})
      on conflict (plant_id, chat, msg_id) do update set body = excluded.body, at = excluded.at
    `;
    n++;
  }
  return n;
}

const GROUP_LIST_WAIT_MS = 3 * 60_000;

export type GroupListView = { groups: { id: string; name: string }[]; listedAt: string; waiting: boolean; failed: string };
export async function groupList(sql: Sql, plantId: string): Promise<GroupListView> {
  const rows = await sql<{ msg_id: string; body: string; at: string | null }>`
    select msg_id, body, to_json(at)#>>'{}' as at from meal_wa_messages where plant_id = ${plantId} and chat = ${GROUPS_CHAT} order by body, msg_id
  `;
  const last = (await sql<{ status: string; error: string; created_at: string }>`
    select status, error, to_json(created_at)#>>'{}' as created_at from meal_wa_jobs where plant_id = ${plantId} and chat = ${GROUPS_CHAT} and kind = 'read' order by created_at desc limit 1
  `)[0];
  const open = last ? last.status === "pending" || last.status === "taken" : false;
  // no answer in 3 minutes: no server that can list groups is connected (WhatsApp down, or older than 0.25.0). Said, not waited on forever
  const late = open && Date.now() - Date.parse(last!.created_at) > GROUP_LIST_WAIT_MS;
  return {
    groups: rows.map((r) => ({ id: r.msg_id, name: r.body })),
    listedAt: rows[0]?.at ?? "",
    waiting: open && !late,
    failed: last?.status === "failed" ? last.error || "failed" : late ? "no answer" : "",
  };
}
