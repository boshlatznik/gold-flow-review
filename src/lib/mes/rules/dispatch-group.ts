/**
 * The deliveries WhatsApp group for the logistics bot (the owner 15.12.2026: "האם יש אפשרות שתעביר הודעות מקבוצת המשלוחים לבוט המשלוחים
 * לביצוע הסידור", then "כן, קריאה + תשובה בקבוצה"). Pure rules: which chat counts as a group, the job tag, when the group is read,
 * and what the bot may post. The reading and sending go through the plant's WhatsApp relay (meal_wa_jobs, GOLD FLOW Server).
 */

/** idem prefix of the deliveries-group jobs in meal_wa_jobs: never the lunch logic, never a meals alert */
export const DLV_PREFIX = "dlv";
export const dlvIdem = (key: string) => `${DLV_PREFIX}:${key}`;
export const isDlvIdem = (idem: string) => idem.startsWith(`${DLV_PREFIX}:`);

/**
 * The special read that asks GOLD FLOW Server for the list of its WhatsApp groups (the owner 15.12: "כן, רשימת קבוצות במסך"; server 0.25.0,
 * gold-flow-server/app/src/wa-groups.mjs). Handed only to a worker that says caps=groups; the answer's messages are the groups.
 */
export const GROUPS_CHAT = "groups@list";

/** the "handled" mark on the group's messages in meal_wa_messages, so the meals automation never acts on them */
export const DLV_HANDLED = "dispatch";

/** the bot's scope for posting in the group; the owner gives it in ניהול → משאית → בוט לוגיסטיקה */
export const GROUP_SEND_SCOPE = "group:send";

/** a WhatsApp group id: digits, optionally "-digits", then @g.us. Spaces around are dropped; anything else is refused */
export function groupChatOf(input: unknown): string | null {
  const v = String(input ?? "").trim();
  if (v === "") return "";
  return /^\d{6,30}(-\d{6,20})?@g\.us$/.test(v) ? v : null;
}

/** read the group every this many minutes (the relay tick runs every 5) */
export const GROUP_READ_MINUTES = 4;
/** the bot may post at most this many messages an hour (a loop must not flood the group) */
export const GROUP_SENDS_PER_HOUR = 12;
export const GROUP_TEXT_MAX = 2000;

/** Israel weekday (0 = Sunday) and hour */
function israelDayHour(now: Date): { day: number; hour: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(now);
  const wd = parts.find((p) => p.type === "weekday")?.value ?? "Sun";
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  return { day: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(wd), hour };
}

/** the group is read Sunday–Thursday 06:00–21:00 and Friday 06:00–14:00 Israel time; never on Saturday */
export function groupReadTime(now: Date): boolean {
  const { day, hour } = israelDayHour(now);
  if (day >= 0 && day <= 4) return hour >= 6 && hour < 21;
  if (day === 5) return hour >= 6 && hour < 14;
  return false;
}

/** the bot posts in the group only in the same hours: nobody is woken at night or on Saturday */
export const groupSendTime = groupReadTime;

export type GroupSendCheck = { ok: true; text: string } | { ok: false; error: string };
/** what the bot sends: plain text, 1..GROUP_TEXT_MAX characters, within the hours and the hourly limit */
export function checkGroupSend(text: unknown, sentLastHour: number, now: Date): GroupSendCheck {
  const t = typeof text === "string" ? text.trim() : "";
  if (!t) return { ok: false, error: "send text: the message to post in the deliveries group" };
  if (t.length > GROUP_TEXT_MAX) return { ok: false, error: `text is too long: at most ${GROUP_TEXT_MAX} characters` };
  if (!groupSendTime(now)) return { ok: false, error: "outside group hours (Sun-Thu 06:00-21:00, Fri 06:00-14:00 Israel time): post it later" };
  if (sentLastHour >= GROUP_SENDS_PER_HOUR) return { ok: false, error: `at most ${GROUP_SENDS_PER_HOUR} group messages an hour: wait, or put several things in one message` };
  return { ok: true, text: t };
}
