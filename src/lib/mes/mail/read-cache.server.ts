/**
 * The same file is read once (INTAKE-E steps 1 + 5, owner 30.11: "מבזבז הרבה קרדיט"). Every read the reader finishes carries the
 * sha256 of the file's bytes (`PulledOrder.fileSha256`, set in `readOrderEvents`), and that read is already kept: a dropped file in
 * `order_read_snapshots.read`, a mail file in `mail_proposals.payload.order`. A file whose bytes were read before in this plant, within
 * `REUSE_DAYS`, gets that read back with no model call, no template and no registry lookup; the learned layers (item memory, rules)
 * are taken off so they are applied fresh by whoever applies them now.
 *
 * Only for the callers that ask (`reuse: true`): the order screen's drop and the Gmail intake. "Read again" on a queue item never
 * reuses: it exists to read the file anew.
 *
 * Tenant: every query is on `plant_id`. No new table or column: the key is inside JSON that is already stored.
 */
import { getSql } from "@/lib/db";
import { fmtDate } from "@/lib/mes/rules/dates";
import type { PulledOrder } from "@/lib/mes/po-read";
import { withoutMemory } from "@/lib/mes/rules/intake-item-memory";
import { withoutRules } from "@/lib/mes/rules/intake-rules";

/** How long a read is reused (a dropped file's read is kept 90 days; a mail's proposal stays longer) */
export const REUSE_DAYS = 30;

export type EarlierRead = {
  read: PulledOrder;
  /** where the read came from: a file dropped on the order screen, or a file that came by mail */
  from: "file" | "mail";
  at: Date;
  /** the mail's queue item, when the read came by mail */
  proposalId: string;
  /** that item's status (pending / approved / rejected / blocked) */
  status: string;
};

function parsed<T>(value: unknown): T | null {
  if (value && typeof value === "object") return value as T;
  try {
    return JSON.parse(String(value ?? "")) as T;
  } catch {
    return null;
  }
}

/** The read without what was learned on top of it: the memory's item codes and the rules' fields go back to what the reader gave */
export function plainRead(order: PulledOrder): PulledOrder {
  const base = withoutMemory(withoutRules(order));
  const { learned: _learned, memoryShadow: _shadow, historyShadow: _history, indexStats: _stats, ...rest } = base;
  return { ...rest, lines: rest.lines.map(({ memory: _memory, history: _filled, ...line }) => line) };
}

/**
 * The newest read of these bytes in this plant (mail first when both: its draft is what the office should open), or null.
 * textSha (the document's text layer, mail/fingerprint.ts textKey): the same document in other bytes — an ERP rebuilds the PDF at every
 * send, and a file saved from the mail and dropped on the screen may differ the same way. The bytes are looked up first.
 */
export async function earlierRead(plantId: string, fileSha256: string, textSha = ""): Promise<EarlierRead | null> {
  if (!/^[0-9a-f]{64}$/.test(fileSha256)) return null;
  const byBytes = await lookup(plantId, "fileSha256", fileSha256);
  if (byBytes || !/^[0-9a-f]{64}$/.test(textSha)) return byBytes;
  return (await lookup(plantId, "fileTextSha", textSha)) ?? (await byMailPrint(plantId, textSha));
}

async function lookup(plantId: string, key: "fileSha256" | "fileTextSha", value: string): Promise<EarlierRead | null> {
  const sql = await getSql();
  const [mail, file] = await Promise.all([
    sql<{ id: string; payload: string; status: string; created_at: Date | string }>`
      select id, payload, status, created_at from mail_proposals
      where plant_id = ${plantId} and created_at > now() - make_interval(days => ${REUSE_DAYS})
        and payload like ${`%${value}%`}
      order by created_at desc limit 5
    `,
    sql<{ read: unknown; created_at: Date | string }>`
      select read, created_at from order_read_snapshots
      where plant_id = ${plantId} and created_at > now() - make_interval(days => ${REUSE_DAYS}) and read ->> ${key} = ${value}
      order by created_at desc limit 1
    `,
  ]);
  for (const m of mail) {
    const order = parsed<{ order?: PulledOrder | null }>(m.payload)?.order;
    if (order && order[key] === value && Array.isArray(order.lines) && order.lines.length) {
      return { read: plainRead(order), from: "mail", at: new Date(m.created_at), proposalId: m.id, status: m.status };
    }
  }
  const snap = file[0] ? parsed<PulledOrder>(file[0].read) : null;
  if (snap && Array.isArray(snap.lines) && snap.lines.length) return { read: plainRead(snap), from: "file", at: new Date(file[0]!.created_at), proposalId: "", status: "" };
  return null;
}

/**
 * A mail read from before the reads carried their text key: the mail's own print (mail_messages.attachments, early dedupe) names the
 * file whose document this is, and the proposal of that file holds its read.
 */
async function byMailPrint(plantId: string, textSha: string): Promise<EarlierRead | null> {
  const sql = await getSql();
  const rows = await sql<{ id: string; payload: string; status: string; created_at: Date | string; attachments: string | null }>`
    select p.id, p.payload, p.status, p.created_at, m.attachments from mail_proposals p
    join mail_messages m on m.id = p.message_id and m.plant_id = p.plant_id
    where p.plant_id = ${plantId} and p.created_at > now() - make_interval(days => ${REUSE_DAYS}) and m.attachments like ${`%${textSha}%`}
    order by p.created_at desc limit 5
  `;
  for (const r of rows) {
    const files = parsed<{ name?: string; textSha?: string }[]>(r.attachments) ?? [];
    const named = files.filter((f) => f.textSha === textSha).map((f) => f.name ?? "");
    const payload = parsed<{ order?: PulledOrder | null; file?: string }>(r.payload);
    const order = payload?.order;
    if (!order || !Array.isArray(order.lines) || !order.lines.length) continue;
    if (!named.includes(payload?.file ?? "") && !(files.length === 1 && named.length === 1)) continue;
    return { read: plainRead(order), from: "mail", at: new Date(r.created_at), proposalId: r.id, status: r.status };
  }
  return null;
}

/** The note on a reused read, in Hebrew like every other read note (layoutNotes are shown as written) */
export function reuseNote(e: Pick<EarlierRead, "from" | "at" | "status">): string {
  const day = fmtDate(e.at);
  if (e.from === "mail") {
    const where = e.status === "pending" || e.status === "blocked" ? " — הפריט שלו ממתין במסך האישורים, עדיף לפתוח משם" : e.status === "approved" ? " — ההצעה שלו כבר טופלה" : "";
    return `הקובץ הזה כבר הגיע במייל ב־${day}${where}. נקרא מהקריאה הקודמת, בלי AI`;
  }
  return `הקובץ הזה כבר נקרא ב־${day}. נקרא מהקריאה הקודמת, בלי AI`;
}
