/**
 * אוטומציית ארוחות הצהריים, בתוך GOLD FLOW (הבעלים 26.11.2026 10:47; מפרט claude-meals-automation-spec.md).
 * במקום שגרות בוט הארוחות, שנכשלו כשהמפתח שלהן נעלם: אותו סדר יום, כאן, עם סודות קבועים בשרת.
 *
 * • tick(now): Vercel Cron כל 5 דקות (/api/control/meals-tick). ההחלטה "האם עכשיו" בשעון ישראל (rules/automation.ts duties).
 *   מחוץ לימי ההזמנה ולשעות 07:00–18:30 — יציאה בלי לפתוח את המסד (Neon נרדם).
 * • וואטסאפ: השרת כותב משימות ל־meal_wa_jobs; worker ליד סשן WhatsApp Web מריץ אותן ומחזיר תוצאה (server/relay.server.ts).
 *   השרת הוא מקור האמת; ה־worker לא מחליט כלום.
 * • כל פעולה חיצונית נרשמת קודם ב־meal_auto_actions (מפתח ייחודי ליום ולפעולה): טיק כפול לא שולח פעמיים.
 * • DRY_RUN (ברירת מחדל): משימות מסומנות dry_run — ה־worker לא שולח; אין פקס ואין מייל.
 *   יום במקביל (הבעלים 26.11: "יום מקביל בראשון, הגרוק בוט רק יבדוק"): במצב בדיקה לא נכתב שום דבר שהעובדים, המסעדה או הבוט הישן רואים —
 *   לא התפריט החי (writeMenu), לא meal_bot_sent, לא note_he בהזמנות, לא meal_delivery_fees ולא יומן הפקס. מה שהיה נכתב נשמר
 *   בשורת היום של האוטומציה (meal_auto_days.sent_snapshot.dry) ומוצג בניהול → ארוחות → אוטומציה ליד מה שקרה באמת.
 * • ההזמנה, ה־PDF, הפקס והתפריט — הפונקציות הקיימות (writeMenu / carryOrders, orderPdf, queueFax, sendPlantMail), בלי HTTP ובלי מפתח בוט.
 */
import { getSql, type Sql } from "@/lib/db";
import { plantHasModule } from "@/lib/mes/api/core";
import { addDaysYmd, israelInstant, israelYmd, minuteInIsrael } from "@/lib/mes/rules/dates";
import { cutoffText, isMealDay, lastMealDay, mealsOpen } from "@/modules/meals/rules/meals";
import {
  CATEGORIES,
  deliveryFee,
  duties,
  HANDWRITING_SEED,
  isGroupOrder,
  isResendRequest,
  ownerIncident,
  pickMenuPhoto,
  readAnswer,
  SCHEDULE,
  withoutLabel,
  snapshotChanged,
  texts,
  withLabel,
  buildMenu,
  type DayState,
  type OrderSnapshot,
  type Transcribed,
  type WaMessage,
} from "@/modules/meals/rules/automation";
import { groundTranscription, mergeByCategory, readingTrusted } from "@/modules/meals/rules/menu-grounding";
import { parseRestaurantCount } from "@/modules/meals/rules/post-close";
import { loadCutoff, loadMenu, writeMenu, type MenuInput } from "@/modules/meals/api";
import { monthPdfsOf, monthReportOf, monthTail, monthView, orderView } from "@/modules/meals/server/views.server";
import { checkMonthComplete } from "@/modules/meals/rules/month-report";
import { activeWorkers, alertEmails, israeliMobile, expireText, isTestIdem, LEASE_MINUTES, relayDecision, relayState, relayTexts, SEND_STALE_MINUTES, STALE_READ_HOURS, SUPERSEDED, TEST_EXPIRE_MINUTES, testExpiredText, waKey, waStateOf, workerState, workerTexts, type ExpireReason, type WorkerRow } from "@/modules/meals/rules/relay-watch";
import { isNtfIdem } from "@/modules/notify/rules/notify";
import { isIncIdem } from "@/lib/incidents/rules";
import { isDlvIdem } from "@/lib/mes/rules/dispatch-group";
import { clearIncident, reportIncident } from "@/lib/incidents/incidents.server";
import { isWsignIdem, waSignSendFailed } from "@/lib/mes/wa-sign-failed.server";

// ───────────── מתגים והגדרות ─────────────

/** המתג הכללי ב־Vercel: בלי MEALS_AUTOMATION_ENABLED=true שום דבר לא רץ */
export const automationOn = () => process.env.MEALS_AUTOMATION_ENABLED?.trim() === "true";
/** מצב בדיקה: כל עוד MEALS_AUTOMATION_DRY_RUN לא false במפורש — לא שולחים לקבוצות, לא פקס חי ולא מייל */
export const envDryRun = () => process.env.MEALS_AUTOMATION_DRY_RUN?.trim() !== "false";

export type AutoSettings = { plantId: string; plantName: string; enabled: boolean; dryRun: boolean; restaurantChat: string; teamChat: string; photoSender: string; ownerChat: string; ownerEmail: string; relaySeenAt: string };

export async function autoSettings(sql: Sql, plantId: string): Promise<AutoSettings> {
  const r = (
    await sql<{ enabled: boolean; dry_run: boolean; restaurant_chat: string; team_chat: string; photo_sender: string; owner_chat: string; owner_email: string; relay_seen_at: string | null; name: string }>`
      select s.enabled, s.dry_run, s.restaurant_chat, s.team_chat, s.photo_sender, s.owner_chat, s.owner_email, to_json(s.relay_seen_at)#>>'{}' as relay_seen_at, p.name
      from plants p left join meal_auto_settings s on s.plant_id = p.id where p.id = ${plantId}
    `
  )[0];
  return {
    plantId,
    plantName: r?.name ?? "",
    enabled: Boolean(r?.enabled),
    // ההגדרה במפעל או המתג ב־Vercel: מספיק אחד מהם כדי להישאר בבדיקה
    dryRun: envDryRun() || r?.dry_run !== false,
    restaurantChat: r?.restaurant_chat || "120363900000000002@g.us",
    teamChat: r?.team_chat || "972580000001-1500000001@g.us",
    photoSender: r?.photo_sender || "972580000002",
    ownerChat: r?.owner_chat ?? "",
    ownerEmail: r?.owner_email ?? "",
    relaySeenAt: r?.relay_seen_at ?? "",
  };
}

// ───────────── מניעת כפילות ותור הוואטסאפ ─────────────

/** תופס פעולה פעם אחת. true = שלי, אפשר לבצע. false = כבר נעשתה (או טיק אחר תפס אותה באותו רגע) */
export async function claim(sql: Sql, plantId: string, ref: string, action: string, at: Date, detail = ""): Promise<boolean> {
  const r = await sql<{ action: string }>`
    insert into meal_auto_actions (plant_id, ref, action, at, detail) values (${plantId}, ${ref}, ${action}, ${at.toISOString()}::timestamptz, ${detail.slice(0, 500)})
    on conflict do nothing returning action
  `;
  return r.length > 0;
}

async function claimedAt(sql: Sql, plantId: string, ref: string, action: string): Promise<Date | null> {
  const r = (await sql<{ at: string | Date }>`select at from meal_auto_actions where plant_id = ${plantId} and ref = ${ref} and action = ${action}`)[0];
  return r ? new Date(r.at) : null;
}

export type WaJobInput = { kind: "read" | "send_text" | "send_file"; chat: string; body?: string; fileKind?: "" | "order_pdf" | "image"; fileRef?: string; idem: string };

/** משימה לוואטסאפ. אותו idem פעם אחת בלבד */
export async function enqueueWa(sql: Sql, s: AutoSettings, job: WaJobInput, at: Date): Promise<boolean> {
  const tag = `${job.kind}:${job.idem.split(":")[0]}${s.dryRun ? ":dry" : ""}`;
  if (!job.chat) {
    console.log(`[meals-auto] not queued ${tag}: no chat set`);
    return false;
  }
  const r = await sql<{ id: string }>`
    insert into meal_wa_jobs (id, plant_id, kind, chat, body, file_kind, file_ref, idem, dry_run, created_at)
    values (${crypto.randomUUID()}, ${s.plantId}, ${job.kind}, ${job.chat}, ${job.body ?? ""}, ${job.fileKind ?? ""}, ${job.fileRef ?? ""}, ${job.idem}, ${s.dryRun}, ${at.toISOString()}::timestamptz)
    on conflict (plant_id, idem) do nothing returning id
  `;
  if (job.kind !== "read") console.log(`[meals-auto] ${r.length ? "queued" : "already queued"} ${tag}`);
  return r.length > 0;
}

/**
 * הודעה לבעלים בפרטי, פעם אחת לכל key ביום. ערוץ: צ׳אט פרטי מהמספר של הבוטים; בלי צ׳אט, או כשה־worker לא נראה 15 דקות — מייל.
 * רק אבני דרך וכשלים (מפרט 3.12). בלי סודות.
 */
export async function notifyOwner(sql: Sql, s: AutoSettings, day: string, key: string, text: string, at: Date): Promise<void> {
  if (!(await claim(sql, s.plantId, day, `owner:${key}`, at, text))) return;
  const r = await noticeToOwner(sql, s, day, key, text, at);
  const sent = r === "sent";
  // audit #8: "sent" was marked before anything went out. A mail that failed gives the claim back (the next tick tries again, like
  // alertMail); no channel at all is an owner task, and an incident even when the notice has no incident of its own
  if (r === "failed") await sql`delete from meal_auto_actions where plant_id = ${s.plantId} and ref = ${day} and action = ${`owner:${key}`}`;
  if (r === "no_recipient") await ownerTask(sql, s.plantId, day, `הודעת בוט הארוחות לא הגיעה לאף אחד: ${withoutLabel(text)}`.slice(0, 1500));
  // a failure is also an incident (the owner 10.12.2026: the owner chat alone was not seen). The notice just sent is its first message. Never throws
  // a milestone that reached nobody is "normal" (the screen and the weekly summary): the channel is missing, nothing failed
  const inc = ownerIncident(key) ?? (r === "failed" || r === "no_recipient" ? { kind: "owner-notice-lost", severity: "normal" as const, key: "meals:owner-notice-lost" } : null);
  if (inc) await reportIncident({ plantId: s.plantId, area: "meals", kind: inc.kind, severity: inc.severity, key: inc.key, message: withoutLabel(text), detail: { notice: key.split(":")[0], day, dryRun: s.dryRun, sent, delivery: r } }, { sql, now: at, told: sent });
}

/** "sent" = queued to a live WhatsApp chat or mailed; "dry" = test mode; "no_recipient" = no chat and no address; "failed" = the mail threw */
async function noticeToOwner(sql: Sql, s: AutoSettings, day: string, key: string, text: string, at: Date): Promise<"sent" | "dry" | "no_recipient" | "failed"> {
  const relayAlive = s.relaySeenAt && at.getTime() - Date.parse(s.relaySeenAt) < 15 * 60_000;
  if (s.ownerChat && relayAlive) {
    await enqueueWa(sql, s, { kind: "send_text", chat: s.ownerChat, body: text, idem: `owner:${key}:${day}` }, at);
    return s.dryRun ? "dry" : "sent";
  }
  // בלי צ׳אט חי — מייל: לבעלים, ואם אין לו כתובת — לנמעני ההתראות (MEALS_ALERT_EMAIL). 30.11: התראת 07:30 לא הגיעה לאף אחד,
  // כי ה־worker היה למטה ולא הוגדר owner_email
  const to = s.ownerEmail ? [s.ownerEmail] : alertEmails();
  if (s.dryRun) return "dry";
  if (!to.length) {
    console.log(`[meals-auto] owner notice ${key.split(":")[0]} not delivered: no live WhatsApp and no owner / MEALS_ALERT_EMAIL address`);
    return "no_recipient";
  }
  try {
    const { sendPlantMail } = await import("@/lib/mes/mail/send.server");
    await sendPlantMail(s.plantId, { to, subject: "בוט הארוחות", text, fromName: "בוט הארוחות" });
    return "sent";
  } catch (e) {
    console.error(`[meals-auto] owner mail failed: ${e instanceof Error ? e.message : String(e)}`);
    return "failed";
  }
}

/** one open task a day for the plant's managers: an owner notice that reached nobody (audit #8). Never throws */
async function ownerTask(sql: Sql, plantId: string, day: string, text: string): Promise<void> {
  try {
    const rule = `meals-owner-lost:${day}`;
    const open = (await sql<{ id: string; description: string }>`select id, description from tasks where plant_id = ${plantId} and rule_id = ${rule} and status <> 'done' limit 1`)[0];
    if (open) {
      if (!open.description.includes(text.slice(0, 200))) await sql`update tasks set description = ${`${open.description}\n${text}`.slice(0, 2000)}, updated_at = now() where id = ${open.id}`;
      return;
    }
    await sql`
      insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, rule_id)
      values (${crypto.randomUUID()}, ${plantId}, 'הודעה של בוט הארוחות לא הגיעה לבעלים', ${`${text}\nהגדירו וואטסאפ לחירום: ${OWNER_CHAT_LINK}`.slice(0, 2000)}, 'todo', 'high', 'admin', ${day}::date, ${day}::date, ${rule})
    `;
  } catch (e) {
    console.error(`[meals-auto] owner task failed: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`);
  }
}

/** an owner notice queued to WhatsApp that failed after its retry or expired (audit #8): an incident (the pipeline's own channel) + a task */
async function ownerNoticeLost(sql: Sql, plantId: string, jobId: string, why: string, now: Date): Promise<void> {
  const body = (await sql<{ body: string }>`select body from meal_wa_jobs where plant_id = ${plantId} and id = ${jobId}`)[0]?.body ?? "";
  const text = `הודעה לבעלים לא יצאה בוואטסאפ (${why.slice(0, 120)}): ${withoutLabel(body)}`.slice(0, 1500);
  await ownerTask(sql, plantId, israelYmd(now), text);
  // a failure notice (photo, AI, month report…) is high; a milestone ("the order went out") that did not arrive is normal
  const notice = ((await sql<{ idem: string }>`select idem from meal_wa_jobs where plant_id = ${plantId} and id = ${jobId}`)[0]?.idem ?? "").replace(/^owner:/, "");
  await reportIncident({ plantId, area: "meals", kind: "owner-notice-lost", severity: ownerIncident(notice)?.severity ?? "normal", key: "meals:owner-notice-lost", message: text, detail: { job: jobId } }, { sql, now });
}

/**
 * the owner's WhatsApp chat for alerts: meal_auto_settings.owner_chat (ניהול → ארוחות → אוטומציה, "צ׳אט הבעלים"), else the mobile of the plant's
 * owner (members.roles has "owner", members.phone). Never hard-coded. "" = none set.
 */
export async function tomChat(sql: Sql, s: AutoSettings): Promise<string> {
  // the plant's emergency WhatsApp, one place for every module (the owner 13.12.2026), first
  const { emergencyChats } = await import("@/lib/mes/emergency-contact.server");
  const first = (await emergencyChats(sql, s.plantId))[0];
  if (first) return first;
  // the meals owner chat: a phone typed there ("+972 54…", "054…") is a chat too
  const typed = s.ownerChat.trim();
  const asMobile = israeliMobile(typed.replace(/@c\.us$/, ""));
  if (asMobile) return `${asMobile}@c.us`;
  if (typed) return typed;
  const rows = await sql<{ phone: string; roles: string }>`select phone, roles from members where plant_id = ${s.plantId} and role = 'manager' and phone <> '' order by user_id`;
  const owner = rows.find((r) => r.roles.split(",").map((x) => x.trim()).includes("owner"));
  const mobile = owner ? israeliMobile(owner.phone) : null;
  return mobile ? `${mobile}@c.us` : "";
}

/** the link where the owner sets the plant's emergency WhatsApp (ניהול → פרטי המפעל), used by every module */
export const OWNER_CHAT_LINK = "https://gold-mes.vercel.app/manage?tab=identity";
export const NO_NUMBER_NOTE = `\n\n⚠️ ההתראה הזאת הגיעה במייל ולא בוואטסאפ כי לא הוגדר מספר וואטסאפ לחירום. הגדר אותו כאן (שדה "וואטסאפ לחירום"): ${OWNER_CHAT_LINK}`;

/**
 * Every meals failure goes to the owner through here (the owner 10.12.2026: "תמיד במצב חירום לשלוח דרך וואטסאפ כל תקלה"). Once per key a day.
 * WhatsApp to the owner at once: no quiet hours, and live even in test mode (it reaches only the owner, never a group). Mail (owner_email, else
 * MEALS_ALERT_EMAIL) only when there is no number or the WhatsApp worker has not been seen for 15 minutes. The one place to switch to
 * the general incident pipeline (reportIncident) later.
 */
export async function alertTom(sql: Sql, s: AutoSettings, day: string, key: string, text: string, at: Date): Promise<"whatsapp" | "mail" | "none"> {
  if (!(await claim(sql, s.plantId, day, `owner:${key}`, at, text))) return "none";
  const sent = await sendToTom(sql, s, day, key, text, at);
  // the failure is also an incident (/incidents, a re-alert after 30 minutes and 2 hours while open, "נפתר"): the first message is the
  // one just sent, so the pipeline does not send it twice. When nothing went out, the pipeline tries its own channels. Never throws
  const inc = ownerIncident(key);
  if (inc) await reportIncident({ plantId: s.plantId, area: "meals", kind: inc.kind, severity: inc.severity, key: inc.key, message: withoutLabel(text), detail: { notice: key.split(":")[0], day, dryRun: s.dryRun, sent } }, { sql, now: at, told: sent !== "none" });
  return sent;
}

async function sendToTom(sql: Sql, s: AutoSettings, day: string, key: string, text: string, at: Date): Promise<"whatsapp" | "mail" | "none"> {
  const chat = await tomChat(sql, s);
  const relayAlive = s.relaySeenAt && at.getTime() - Date.parse(s.relaySeenAt) < 15 * 60_000;
  if (chat && relayAlive) {
    await enqueueWa(sql, { ...s, dryRun: false }, { kind: "send_text", chat, body: text, idem: `owner:${key}:${day}` }, at);
    return "whatsapp";
  }
  const to = s.ownerEmail ? [s.ownerEmail] : alertEmails();
  console.error(`[meals-auto] alert ${key.split(":")[0]} by mail: ${chat ? "the WhatsApp worker is down" : "no owner WhatsApp number set"}`);
  if (!to.length) {
    console.error(`[meals-auto] alert ${key.split(":")[0]} not delivered: no WhatsApp and no owner / MEALS_ALERT_EMAIL address`);
    return "none";
  }
  try {
    const { sendPlantMail } = await import("@/lib/mes/mail/send.server");
    await sendPlantMail(s.plantId, { to, subject: "בוט הארוחות: תקלה", text: chat ? text : text + NO_NUMBER_NOTE, fromName: "בוט הארוחות" });
    return "mail";
  } catch (e) {
    console.error(`[meals-auto] alert mail failed: ${e instanceof Error ? e.message : String(e)}`);
    return "none";
  }
}

// ───────────── היום ─────────────

const minutesBetween = (from: Date | string | null | undefined, to: Date) => (from ? Math.floor((to.getTime() - new Date(from).getTime()) / 60_000) : null);

function nextMealDay(day: string): string {
  let d = addDaysYmd(day, 1);
  for (let i = 0; i < 14 && !isMealDay(d); i++) d = addDaysYmd(d, 1);
  return d;
}

type DayRow = { cutoff_minute: number | null; menu_posted_at: string | null; order_sent_at: string | null; sent_snapshot: OrderSnapshot | string | null; fax_status: string; changes_checked_at: string | null };

async function dayRow(sql: Sql, plantId: string, day: string, cutoff: number): Promise<DayRow> {
  await sql`insert into meal_auto_days (plant_id, day, cutoff_minute) values (${plantId}, ${day}::date, ${cutoff}) on conflict do nothing`;
  return (
    await sql<DayRow>`
      select cutoff_minute, to_json(menu_posted_at)#>>'{}' as menu_posted_at, to_json(order_sent_at)#>>'{}' as order_sent_at, sent_snapshot, fax_status, to_json(changes_checked_at)#>>'{}' as changes_checked_at
      from meal_auto_days where plant_id = ${plantId} and day = ${day}::date
    `
  )[0]!;
}

/** מה שמצב בדיקה היה כותב, בשורת היום של האוטומציה בלבד */
export type DryDay = {
  menuDay?: string;
  menu?: ReturnType<typeof buildMenu>;
  /** הערות שתורגמו לעברית (מזהה עובד → עברית), במקום meal_orders.note_he */
  notes?: Record<string, string>;
  total?: number;
  fee?: number;
  faxSkipped?: boolean;
};
export type DayData = { order?: OrderSnapshot; dry?: DryDay };

/** sent_snapshot: { order, dry }. שורה ישנה (תמונת ההזמנה עצמה) נקראת כ־order */
export function dayData(v: unknown): DayData {
  const o = (typeof v === "string" ? JSON.parse(v) : v) as Record<string, unknown> | null;
  if (!o) return {};
  if ("total" in o && "text" in o) return { order: o as unknown as OrderSnapshot };
  return o as DayData;
}

const snapOf = (v: DayRow["sent_snapshot"]): OrderSnapshot | null => dayData(v).order ?? null;

async function saveDayData(sql: Sql, plantId: string, day: string, change: (d: DayData) => DayData): Promise<void> {
  const next = change(await dayRowData(sql, plantId, day));
  await sql`
    insert into meal_auto_days (plant_id, day, sent_snapshot) values (${plantId}, ${day}::date, ${JSON.stringify(next)}::jsonb)
    on conflict (plant_id, day) do update set sent_snapshot = excluded.sent_snapshot, updated_at = now()
  `;
}

async function dayRowData(sql: Sql, plantId: string, day: string): Promise<DayData> {
  const row = (await sql<{ sent_snapshot: unknown }>`select sent_snapshot from meal_auto_days where plant_id = ${plantId} and day = ${day}::date`)[0];
  return dayData(row?.sent_snapshot ?? null);
}

const withNamesOf = (input: MenuInput): NonNullable<DryDay["menu"]> =>
  input.map((c) => ({ name: c.name, names: c.names ?? {}, maxPicks: c.maxPicks, items: c.items.map((i) => (typeof i === "string" ? { name: i, names: {} } : { name: i.name, names: i.names ?? {} })) }));

const saveDry = (sql: Sql, plantId: string, day: string, patch: (d: DryDay) => DryDay) => saveDayData(sql, plantId, day, (d) => ({ ...d, dry: patch(d.dry ?? {}) }));

/**
 * האם להריץ בכלל, בלי מסד: יום הזמנה, 07:00–18:30 בשעון ישראל בכל טיק. אחרי 18:30 עד סוף היום (הבעלים 9.12.2026: ממשיכים לקרוא את הקבוצה אחרי הסגירה)
 * רק טיק אחד בכל רבע שעה פותח את המסד, כדי ש־Neon לא יישאר ער כל הלילה בלי צורך
 */
export function inWindow(now: Date): boolean {
  const day = israelYmd(now);
  const m = minuteInIsrael(now);
  // after midnight (00:00 and 00:15): the meal day that just ended — its last read and the messages written after 23:45 (release-1210)
  if (m < 30 && isMealDay(addDaysYmd(day, -1))) return m % 15 < 5;
  if (!isMealDay(day) || m < 7 * 60) return false;
  if (m < 18 * 60 + 30) return true;
  return m % 15 < 5;
}

export type TickLine = { plantId: string; day: string; did: string[]; error?: string };

/** טיק אחד: לכל מפעל שהאוטומציה פעילה בו */
export async function tick(now = new Date()): Promise<TickLine[]> {
  if (!automationOn() || !inWindow(now)) return [];
  const sql = await getSql();
  const plants = await sql<{ plant_id: string }>`select plant_id from meal_auto_settings where enabled`;
  const out: TickLine[] = [];
  for (const p of plants) {
    if (!(await plantHasModule(p.plant_id, "meals", sql))) continue;
    // השומר קודם ובנפרד: כשל ביום עצמו לא מסתיר נפילה של ה־worker
    let watch: string | null = null;
    try {
      watch = await watchRelay(sql, await autoSettings(sql, p.plant_id), now);
    } catch (e) {
      console.error(`[meals-relay-watch] ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`);
      await reportIncident({ plantId: p.plant_id, area: "meals", kind: "relay-watch-error", severity: "high", key: "meals:relay-watch-error", message: "בדיקת ה־worker של הוואטסאפ נכשלה", detail: { error: e } }, { sql, now });
    }
    try {
      const line = await runPlant(sql, p.plant_id, now);
      out.push(watch ? { ...line, did: [watch, ...line.did] } : line);
    } catch (e) {
      out.push({ plantId: p.plant_id, day: israelYmd(now), did: [], error: e instanceof Error ? e.message.slice(0, 200) : String(e) });
      // the day's automation stopped in the middle (order, fax, reads): the platform owner hears of it now, not from a silent group
      await reportIncident({ plantId: p.plant_id, area: "meals", kind: "tick-error", severity: "high", key: "meals:tick-error", message: "אוטומציית הארוחות נעצרה באמצע הטיק", detail: { error: e }, fixHint: "ראו את הלוג [meals-tick] ב־Vercel; הטיק הבא ינסה שוב בעוד 5 דקות" }, { sql, now });
    }
  }
  return out;
}

// ───────────── השומר של ה־worker (תקלה 29–30.11) ─────────────

/** מפתח הנפילה הפתוחה: down:<key> בלי up:<key>. null — אין נפילה פתוחה */
async function openOutage(sql: Sql, plantId: string): Promise<string | null> {
  const r = await sql<{ action: string }>`
    select a.action from meal_auto_actions a
    where a.plant_id = ${plantId} and a.ref = 'relay' and a.action like 'down:%'
      and not exists (select 1 from meal_auto_actions u where u.plant_id = a.plant_id and u.ref = 'relay' and u.action = 'up:' || substr(a.action, 6))
    order by a.at desc limit 1
  `;
  return r[0] ? r[0].action.slice(5) : null;
}

/** מייל התראה לנמעני MEALS_ALERT_EMAIL. false = לא יצא (אין נמען — נרשם בלוג; כשל — הטענה מבוטלת, והטיק הבא ינסה שוב) */
async function alertMail(s: AutoSettings, subject: string, text: string): Promise<"sent" | "no_recipient" | "failed"> {
  const to = alertEmails();
  if (!to.length) {
    console.log(`[meals-relay-watch] MEALS_ALERT_EMAIL is not set: "${subject}" was not mailed`);
    return "no_recipient";
  }
  try {
    const { sendPlantMail } = await import("@/lib/mes/mail/send.server");
    await sendPlantMail(s.plantId, { to, subject, text, fromName: "בוט הארוחות" });
    return "sent";
  } catch (e) {
    console.error(`[meals-relay-watch] alert mail failed: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`);
    return "failed";
  }
}

/**
 * כל טיק, לפני היום עצמו: האם ה־worker פונה. נפילה (מעל RELAY_STALE_MINUTES) — מייל אחד; חזרה — מייל "חזר" אחד והודעה לבעלים.
 * המייל יוצא גם במצב בדיקה: הוא לא נוגע בקבוצות או במסעדה, והוא הולך רק לכתובות שהוגדרו לזה. מחזיר "relay_down" / "relay_up" / null
 */
export async function watchRelay(sql: Sql, s: AutoSettings, now: Date): Promise<string | null> {
  const state = relayState(s.relaySeenAt, now);
  const open = await openOutage(sql, s.plantId);
  const what = relayDecision(state, open);
  // ה־workers כל אחד לחוד — רק כשלפחות אחד חי (כשכולם למטה, ההתראה הכללית למטה היא שמכסה)
  if (!state.stale) await watchWorkers(sql, s, now);
  if (what === "down") {
    if (!(await claim(sql, s.plantId, "relay", `down:${state.key}`, now, `stale ${state.minutes ?? "never"} min`))) return null;
    console.log(`[meals-relay-watch] down: last seen ${state.minutes ?? "never"} min ago`);
    // the WhatsApp worker is the alert channel itself: an incident for the platform (it goes out by mail while the worker is down)
    const r = await alertMail(s, relayTexts.downSubject, relayTexts.down(state, s.plantName));
    // audit #27: with MEALS_ALERT_EMAIL empty this was a log line only. The incident pipeline sends it when the mail above did not go out
    await reportIncident({ area: "channel", kind: "relay-down", severity: "high", key: "channel:relay", message: `ה־worker של הוואטסאפ לא פנה ${state.minutes ?? "—"} דקות; הודעות לא יוצאות`, fixHint: "בדקו את מחשב הבוטים: GOLD FLOW Server פועל, וואטסאפ מחובר (סריקת QR)", detail: { minutes: state.minutes, plant: s.plantName, mail: r } }, { sql, now, told: r === "sent" });
    if (r === "failed") await sql`delete from meal_auto_actions where plant_id = ${s.plantId} and ref = 'relay' and action = ${`down:${state.key}`}`;
    return "relay_down";
  }
  if (what === "up" && open) {
    if (!(await claim(sql, s.plantId, "relay", `up:${open}`, now))) return null;
    console.log(`[meals-relay-watch] up again (outage from ${open})`);
    const text = relayTexts.up(open, s.plantName, now);
    const r = await alertMail(s, relayTexts.upSubject, text);
    await clearIncident(sql, null, "channel:relay", now, "the WhatsApp worker is back", { told: r === "sent" });
    if (r === "failed") {
      await sql`delete from meal_auto_actions where plant_id = ${s.plantId} and ref = 'relay' and action = ${`up:${open}`}`;
      return "relay_up";
    }
    // ה־worker חי שוב: אותה הודעה גם לבעלים בוואטסאפ (פעם אחת)
    if (s.ownerChat) await enqueueWa(sql, s, { kind: "send_text", chat: s.ownerChat, body: text, idem: `owner:relay-up:${open}` }, now);
    return "relay_up";
  }
  return null;
}

/** ה־workers שעוד נחשבים (נראו בשבוע האחרון), לתצוגה ולשומר */
export async function relayWorkers(sql: Sql, now: Date): Promise<WorkerRow[]> {
  const rows = await sql<{ worker_id: string; role: "primary" | "standby"; seen_at: string | null; ok_at: string | null; wa_state: string; version: string; computer: string }>`
    select worker_id, role, to_json(seen_at)#>>'{}' as seen_at, to_json(ok_at)#>>'{}' as ok_at, wa_state, version, computer from meal_relay_workers order by role, worker_id
  `;
  return activeWorkers(
    rows.map((r) => ({ workerId: r.worker_id, role: r.role, seenAt: r.seen_at, okAt: r.ok_at, waState: waStateOf(r.wa_state), version: r.version, computer: r.computer })),
    now,
  );
}

/**
 * worker אחד למטה כשהשני עובד (ok_at ישן מ־RELAY_STALE_MINUTES, או שלא היה מחובר מעולם): מייל אחד לכל נפילה ("ה־worker X לא מחובר,
 * השני ממשיך"), ומייל "חזר" אחד. לא בוואטסאפ: זה לא דחוף, והארוחות ממשיכות. טענה ב־meal_auto_actions, ref = relay:<worker>
 */
async function watchWorkers(sql: Sql, s: AutoSettings, now: Date): Promise<void> {
  for (const w of await relayWorkers(sql, now)) {
    const ref = `relay:${w.workerId}`;
    const st = workerState(w, now);
    const open = (
      await sql<{ action: string }>`
        select a.action from meal_auto_actions a
        where a.plant_id = ${s.plantId} and a.ref = ${ref} and a.action like 'down:%'
          and not exists (select 1 from meal_auto_actions u where u.plant_id = a.plant_id and u.ref = a.ref and u.action = 'up:' || substr(a.action, 6))
        order by a.at desc limit 1
      `
    )[0]?.action.slice(5);
    const what = relayDecision(st, open ?? null);
    if (what === "down") {
      if (!(await claim(sql, s.plantId, ref, `down:${st.key}`, now, `${w.waState} ${st.minutes ?? "never"} min`))) continue;
      console.log(`[meals-relay-watch] worker ${w.workerId} down: ${w.waState}, ok ${st.minutes ?? "never"} min ago`);
      const r = await alertMail(s, workerTexts.downSubject(w.workerId), workerTexts.down(w.workerId, w.role, st, w.waState, s.plantName));
      if (r === "failed") await sql`delete from meal_auto_actions where plant_id = ${s.plantId} and ref = ${ref} and action = ${`down:${st.key}`}`;
      // audit #27: an incident too, so an empty MEALS_ALERT_EMAIL still reaches the owner (the pipeline sends only when the mail did not go out)
      await reportIncident({ area: "channel", kind: "worker-down", severity: "high", key: `channel:worker:${w.workerId}`, message: `ה־worker ${w.workerId} (${w.role}) של הוואטסאפ לא תקין: ${w.waState}, ${st.minutes ?? "—"} דקות`, fixHint: "בדקו את מחשב הבוטים: GOLD FLOW Server פועל, וואטסאפ מחובר (סריקת QR)", detail: { worker: w.workerId, role: w.role, state: w.waState, minutes: st.minutes, mail: r } }, { sql, now, told: r === "sent" });
    } else if (what === "up" && open) {
      if (!(await claim(sql, s.plantId, ref, `up:${open}`, now))) continue;
      console.log(`[meals-relay-watch] worker ${w.workerId} up again`);
      const r = await alertMail(s, workerTexts.upSubject(w.workerId), workerTexts.up(w.workerId, s.plantName, now));
      await clearIncident(sql, null, `channel:worker:${w.workerId}`, now, "the worker is back", { told: r === "sent" });
      if (r === "failed") await sql`delete from meal_auto_actions where plant_id = ${s.plantId} and ref = ${ref} and action = ${`up:${open}`}`;
    }
  }
}

export async function runPlant(sql: Sql, plantId: string, now: Date): Promise<TickLine> {
  const s = await autoSettings(sql, plantId);
  const day = israelYmd(now);
  const minute = minuteInIsrael(now);
  const cutoff = await loadCutoff(sql, plantId);
  // release-1210 (#480 follow-up): the evening's last read is at ~23:45 and its result was sorted by the next day's tick, which only looks
  // at the new day, so what was written after it was never handled. After midnight the day that ended gets one more read (00:00) and its
  // unhandled post-close messages are sorted (00:00 and 00:15); nothing else of that day runs again
  const prev = addDaysYmd(day, -1);
  if (minute < 30 && isMealDay(prev)) {
    if (minute < 15) for (const chat of [s.restaurantChat, s.teamChat]) await enqueueWa(sql, s, { kind: "read", chat, idem: `read:${chat}:${prev}:after-midnight` }, now);
    const caught = await (await import("@/modules/meals/server/post-close.server")).handlePostClose(sql, s, prev, cutoff, now);
    return { plantId, day: prev, did: [...(minute < 15 ? ["read"] : []), ...caught] };
  }
  const row = await dayRow(sql, plantId, day, cutoff);
  const [stamp, lastRead, question, faxAt, monthTry, oldBotSent] = await Promise.all([
    sql<{ menu_day: string | null }>`select menu_day::text as menu_day from meal_settings where plant_id = ${plantId}`,
    sql<{ at: string | null }>`select to_json(max(created_at))#>>'{}' as at from meal_wa_jobs where plant_id = ${plantId} and kind = 'read' and created_at >= ${israelInstant(day, 0).toISOString()}::timestamptz`,
    sql<{ id: string; asked_at: string | null; last_reminder_at: string | null }>`select id, to_json(asked_at)#>>'{}' as asked_at, to_json(last_reminder_at)#>>'{}' as last_reminder_at from meal_pending_questions where plant_id = ${plantId} and day = ${day}::date and status = 'open' order by created_at limit 1`,
    claimedAt(sql, plantId, day, "fax"),
    sql<{ at: string | null }>`select to_json(max(at))#>>'{}' as at from meal_auto_actions where plant_id = ${plantId} and ref = ${day.slice(0, 7)} and action like 'month_try:%'`,
    sql<{ n: number }>`select count(*)::int as n from meal_bot_sent where plant_id = ${plantId} and kind = 'order' and ref = ${day}`,
  ]);
  const month = day.slice(0, 7);
  const monthSent = (await sql<{ n: number }>`select count(*)::int as n from meal_bot_sent where plant_id = ${plantId} and kind = 'month' and ref = ${month}`)[0]!.n > 0;
  const q = question[0];
  const state: DayState = {
    mealDay: isMealDay(day),
    minute,
    cutoff,
    // במצב בדיקה התפריט "שלנו" הוא מה שנבנה בשורת היום, לא התפריט החי
    menuToday: stamp[0]?.menu_day === day || (s.dryRun && dayData(row.sent_snapshot).dry?.menuDay === day),
    sinceRead: minutesBetween(lastRead[0]?.at, now),
    watchdogDone: Boolean(await claimedAt(sql, plantId, day, "watchdog")),
    warnDone: Boolean(await claimedAt(sql, plantId, day, "warn")),
    // ההזמנה כבר יצאה: אצלנו, או בידי הבוט הישן (meal_bot_sent) — לא שולחים פעמיים. ביום במקביל (מצב בדיקה) הבוט הישן הוא השולח,
    // והאוטומציה ממשיכה לבנות את ההזמנה שלה כדי שאפשר יהיה להשוות
    orderSent: Boolean(row.order_sent_at) || (!s.dryRun && oldBotSent[0]!.n > 0) || Boolean(await claimedAt(sql, plantId, day, "order")),
    sinceFax: minutesBetween(faxAt, now),
    faxSettled: ["done", "failed", "late", "none"].includes(row.fax_status),
    sinceChanges: minutesBetween(row.changes_checked_at, now),
    questionOpen: Boolean(q),
    sinceQuestion: q ? minutesBetween(q.last_reminder_at ?? q.asked_at, now) : null,
    lastWorkday: day === lastMealDay(month),
    monthSent,
    sinceMonthTry: minutesBetween(monthTry[0]?.at, now),
  };
  const did: string[] = [];
  for (const duty of duties(state)) {
    did.push(duty);
    if (duty === "read") {
      const bucket = String(Math.floor(minute / 10) * 10).padStart(4, "0");
      for (const chat of [s.restaurantChat, s.teamChat]) await enqueueWa(sql, s, { kind: "read", chat, idem: `read:${chat}:${day}:${bucket}` }, now);
    } else if (duty === "watchdog") {
      if (await claim(sql, plantId, day, "watchdog", now)) await notifyOwner(sql, s, day, "watchdog", texts.ownerWatchdog(), now);
    } else if (duty === "warn") {
      if (await claim(sql, plantId, day, "warn", now)) await enqueueWa(sql, s, { kind: "send_text", chat: s.teamChat, body: texts.fiveMinutes(cutoff), idem: `warn:${day}` }, now);
    } else if (duty === "send_order") {
      await sendOrder(sql, s, day, now);
    } else if (duty === "check_fax") {
      await checkFax(sql, s, day, now, state.sinceFax ?? 0);
    } else if (duty === "check_changes") {
      await checkChanges(sql, s, day, now, snapOf(row.sent_snapshot));
    } else if (duty === "remind_question" && q) {
      await sql`update meal_pending_questions set last_reminder_at = ${now.toISOString()}::timestamptz where id = ${q.id}`;
      const qrow = (await sql<{ photo_ref: string }>`select photo_ref from meal_pending_questions where id = ${q.id}`)[0];
      if (qrow?.photo_ref) await enqueueWa(sql, s, { kind: "send_file", chat: s.restaurantChat, fileKind: "image", fileRef: qrow.photo_ref, body: texts.unclearReminder(), idem: `q:${q.id}:${now.toISOString().slice(0, 16)}` }, now);
    } else if (duty === "expire_question" && q) {
      const cat = (await sql<{ category: string }>`update meal_pending_questions set status = 'expired' where id = ${q.id} returning category`)[0];
      await notifyOwner(sql, s, day, `expired:${q.id}`, texts.ownerExpired(cat?.category ?? ""), now);
    } else if (duty === "month_report") {
      await monthReport(sql, s, month, now);
    }
  }
  // a menu photo that was not read: retries, the photo to the team 30 minutes before closing, and the health check (incident 10.12.2026)
  if (state.mealDay && !state.menuToday && minute < SCHEDULE.dutiesUntil) {
    if (minute < cutoff) did.push(...(await photoFollowUp(sql, s, day, now, cutoff)));
    const h = await menuHealth(sql, s, day, now, cutoff);
    if (h) did.push(h);
  }
  // the morning AI credit check (13.12.2026): low or refused credit reaches the owner before the menu photo does
  if (state.mealDay && minute >= AI_CREDIT_MINUTE && minute < cutoff) {
    const c = await aiCreditCheck(sql, s, day, now).catch((e) => (console.error(`[meals-auto] ai credit check: ${errText(e)}`), null));
    if (c) did.push(c);
  }
  // end of the day: no count from the restaurant = nothing posted, only a log line (the owner 9.12.2026)
  if (minute >= 23 * 60 + 30 && (await (await import("@/modules/meals/server/post-close.server")).logNoCount(sql, s, day, now))) did.push("no_count");
  return { plantId, day, did };
}

// ───────────── הזמנה למסעדה (מפרט 7.7–7.9) ─────────────

async function translateNotes(sql: Sql, s: AutoSettings, day: string, now: Date): Promise<void> {
  const view = await orderView(sql, s.plantId, s.plantName, day, day);
  if (!view.notesToTranslate.length) return;
  const { mealsVision } = await import("@/modules/meals/server/vision.server");
  let failed = 0;
  const done: Record<string, string> = {};
  for (const n of view.notesToTranslate) {
    const he = await mealsVision().toHebrew(n.note).catch(() => "");
    if (!he) failed++;
    else if (s.dryRun) done[n.id] = he;
    else await sql`update meal_orders set note_he = ${he} where plant_id = ${s.plantId} and user_id = ${n.id} and day = ${day}::date and note <> ''`;
  }
  if (s.dryRun && Object.keys(done).length) await saveDry(sql, s.plantId, day, (d) => ({ ...d, notes: { ...(d.notes ?? {}), ...done } }));
  if (failed) await alertTom(sql, s, day, "notes", texts.ownerFailed(`לא הצלחתי לתרגם ${failed} הערות לעברית; הן יוצאות למסעדה כמו שנכתבו`), now);
}

async function sendOrder(sql: Sql, s: AutoSettings, day: string, now: Date): Promise<void> {
  if (!(await claim(sql, s.plantId, day, "order", now))) return;
  await translateNotes(sql, s, day, now);
  const view = await orderView(sql, s.plantId, s.plantName, day, day);
  if (view.sendTotal === 0) {
    await enqueueWa(sql, s, { kind: "send_text", chat: s.restaurantChat, body: texts.noOrdersToday(), idem: `order:${day}:none` }, now);
    await notifyOwner(sql, s, day, "no-orders", texts.ownerNoOrders(), now);
    return;
  }
  await enqueueWa(sql, s, { kind: "send_file", chat: s.restaurantChat, fileKind: "order_pdf", fileRef: day, body: texts.orderCaption(view.sendTotal), idem: `order:${day}:pdf` }, now);
}

/** אחרי שה־worker אישר שההזמנה יצאה: sent, תמונת מצב, דמי משלוח, ואז פקס (רק כשיש מנות) */
async function afterOrderSent(sql: Sql, s: AutoSettings, day: string, now: Date): Promise<void> {
  const view = await orderView(sql, s.plantId, s.plantName, day, day);
  const snap: OrderSnapshot = { total: view.sendTotal, text: view.text, csv: view.csv };
  await sql`update meal_auto_days set order_sent_at = ${now.toISOString()}::timestamptz, changes_checked_at = ${now.toISOString()}::timestamptz, updated_at = now() where plant_id = ${s.plantId} and day = ${day}::date`;
  await saveDayData(sql, s.plantId, day, (d) => ({ ...d, order: snap }));
  // מצב בדיקה: לא meal_bot_sent (הבוט הישן והאתר קוראים אותו כ"נשלח באמת"), לא דמי משלוח, לא פקס — רק בשורת היום
  if (s.dryRun) {
    await saveDry(sql, s.plantId, day, (d) => ({ ...d, total: view.sendTotal, fee: deliveryFee(view.sendTotal), faxSkipped: view.sendTotal > 0 }));
    await sql`update meal_auto_days set fax_status = 'none' where plant_id = ${s.plantId} and day = ${day}::date`;
    return;
  }
  await sql`insert into meal_bot_sent (plant_id, kind, ref) values (${s.plantId}, 'order', ${day}) on conflict do nothing`;
  await saveFee(sql, s.plantId, day, view.sendTotal);
  if (view.sendTotal === 0) {
    await sql`update meal_auto_days set fax_status = 'none' where plant_id = ${s.plantId} and day = ${day}::date`;
    return;
  }
  await notifyOwner(sql, s, day, "order-sent", texts.ownerOrderSent(view.sendTotal), now);
  if (!(await claim(sql, s.plantId, day, "fax", now))) return;
  const fax = await import("@/modules/meals/server/fax.server");
  try {
    const { duplicate } = await fax.queueFax(s.plantId, s.plantName, { day, kind: "order", requestedBy: "בוט הארוחות" });
    if (duplicate) await sql`update meal_auto_days set fax_status = 'done' where plant_id = ${s.plantId} and day = ${day}::date`;
    else if (!(await fax.agentOnline(sql, s.plantId))) await alertTom(sql, s, day, "fax-offline", texts.ownerFailed("הפקס למסעדה לא יצא: gold-server לא מחובר"), now);
  } catch (e) {
    // הפקס כבוי / לא יום הזמנה: כלום, בלי רעש (מפרט 7.8)
    await sql`update meal_auto_days set fax_status = 'none' where plant_id = ${s.plantId} and day = ${day}::date`;
    console.log(`[meals-auto] fax not queued: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function saveFee(sql: Sql, plantId: string, day: string, total: number) {
  await sql`
    insert into meal_delivery_fees (plant_id, day, portions, fee_nis) values (${plantId}, ${day}::date, ${total}, ${deliveryFee(total)})
    on conflict (plant_id, day) do update set portions = excluded.portions, fee_nis = excluded.fee_nis, updated_at = now()
    where meal_delivery_fees.source <> 'import'
  `;
}

async function checkFax(sql: Sql, s: AutoSettings, day: string, now: Date, since: number): Promise<void> {
  const fax = await import("@/modules/meals/server/fax.server");
  const st = await fax.faxStatus(s.plantId, day);
  const set = (v: string) => sql`update meal_auto_days set fax_status = ${v}, fax_checked_at = ${now.toISOString()}::timestamptz where plant_id = ${s.plantId} and day = ${day}::date`;
  // בבדיקה הפקס הוא dryRun, ו־faxStatus מסתכל רק על החיים: אין מה לעקוב
  if (s.dryRun || st.status === "none") return void (await set("none"));
  if (/fail/.test(st.status)) {
    await set("failed");
    return void (await alertTom(sql, s, day, "fax-failed", texts.ownerFailed(`הפקס למסעדה לא עבר: ${st.error || st.status}`), now));
  }
  if (["queued", "printing", "pending"].includes(st.status)) {
    if (since >= 20) {
      await set("late");
      return void (await alertTom(sql, s, day, "fax-late", texts.ownerFailed("הפקס למסעדה עדיין בתור אחרי 20 דקות"), now));
    }
    return void (await set(st.status));
  }
  await set("done");
}

async function checkChanges(sql: Sql, s: AutoSettings, day: string, now: Date, sent: OrderSnapshot | null): Promise<void> {
  await sql`update meal_auto_days set changes_checked_at = ${now.toISOString()}::timestamptz where plant_id = ${s.plantId} and day = ${day}::date`;
  if (!sent) return;
  await translateNotes(sql, s, day, now);
  const view = await orderView(sql, s.plantId, s.plantName, day, day);
  const snap: OrderSnapshot = { total: view.sendTotal, text: view.text, csv: view.csv };
  if (!snapshotChanged(sent, snap)) return;
  const key = `orderupd:${day}:${now.toISOString().slice(0, 16)}`;
  if (view.sendTotal === 0) await enqueueWa(sql, s, { kind: "send_text", chat: s.restaurantChat, body: texts.noOrdersToday(), idem: key }, now);
  else await enqueueWa(sql, s, { kind: "send_file", chat: s.restaurantChat, fileKind: "order_pdf", fileRef: day, body: texts.orderCaption(view.sendTotal), idem: key }, now);
}

async function afterOrderUpdated(sql: Sql, s: AutoSettings, day: string, now: Date): Promise<void> {
  const view = await orderView(sql, s.plantId, s.plantName, day, day);
  const snap: OrderSnapshot = { total: view.sendTotal, text: view.text, csv: view.csv };
  await saveDayData(sql, s.plantId, day, (d) => ({ ...d, order: snap }));
  if (s.dryRun) await saveDry(sql, s.plantId, day, (d) => ({ ...d, total: view.sendTotal, fee: deliveryFee(view.sendTotal) }));
  else await saveFee(sql, s.plantId, day, view.sendTotal);
}

// ───────────── הדוח החודשי (מפרט 7.10) ─────────────

/** The report's recipients: the plant's own list "meals_month" (plant_profile.recipients, migration 0351). None — the report waits */
async function monthRecipients(sql: Sql, plantId: string): Promise<string[]> {
  const { plantRecipients } = await import("@/lib/mes/plant-profile.server");
  return plantRecipients(sql, plantId, "meals_month");
}

async function monthReport(sql: Sql, s: AutoSettings, month: string, now: Date): Promise<void> {
  const hour = String(minuteInIsrael(now) / 60 | 0).padStart(2, "0");
  if (!(await claim(sql, s.plantId, month, `month_try:${hour}`, now))) return;
  // הבדיקה הקבועה (הבעלים 30.11.2026 18:50): היום האחרון בחודש נספר, כולל הזמנותיו ודמי המשלוח שלו. לא — לא שולחים: הסיבה נרשמת,
  // הבעלים מקבל התראה (וואטסאפ / מייל, ו־MEALS_ALERT_EMAIL) פעם אחת לכל סיבה, והטענה של השעה משוחררת כדי שהטיק הבא ינסה שוב.
  // הדוח יוצא פעם אחת בלבד, כשהיום שלם (meal_bot_sent)
  const report = await monthReportOf(sql, s.plantId, s.plantName, month);
  const problems = checkMonthComplete(report, await monthTail(sql, s.plantId, month));
  if (problems.length) {
    const reason = problems.map((p) => p.text).join("; ");
    console.log(`[meals-auto] month ${month} held: ${problems.map((p) => p.key).join(", ")}`);
    await sql`delete from meal_auto_actions where plant_id = ${s.plantId} and ref = ${month} and action = ${`month_try:${hour}`}`;
    await claim(sql, s.plantId, month, `month_held:${now.toISOString()}`, now, reason);
    const key = `month-held:${month}:${problems.map((p) => p.key).join(",")}`;
    const text = texts.ownerFailed(`הדוח החודשי ${month} לא נשלח: ${reason}. ננסה שוב אוטומטית כל 5 דקות עד 18:00.`);
    await alertTom(sql, s, israelYmd(now), key, text, now);
    if (!s.dryRun && (await claim(sql, s.plantId, month, `alert:${key}`, now, reason)) && (await alertMail(s, `בוט הארוחות: הדוח החודשי ${month} לא נשלח`, text)) === "failed")
      await sql`delete from meal_auto_actions where plant_id = ${s.plantId} and ref = ${month} and action = ${`alert:${key}`}`;
    return;
  }
  const view = await monthView(sql, s.plantId, s.plantName, month, israelYmd(now));
  if (s.dryRun) return;
  const to = await monthRecipients(sql, s.plantId);
  if (!to.length) {
    // no list set (a new plant): nothing goes to anyone; the owner hears once, and the next tick tries again after the list is set
    await sql`delete from meal_auto_actions where plant_id = ${s.plantId} and ref = ${month} and action = ${`month_try:${hour}`}`;
    await notifyOwner(sql, s, israelYmd(now), `month-no-recipients:${month}`, texts.ownerFailed(`הדוח החודשי ${month} לא נשלח: לא הוגדרו נמענים לדוח (ניהול ← פרטי המפעל במסמכים).`), now);
    return;
  }
  try {
    const { sendPlantMail } = await import("@/lib/mes/mail/send.server");
    await sendPlantMail(s.plantId, {
      to,
      subject: view.subject,
      text: texts.ownerMonthSent(month).split("\n")[0] + "\n" + view.body,
      fromName: "בוט הארוחות",
      // שני קובצי PDF (הבעלים 30.11.2026): להנהלת חשבונות ולמסעדה. הנמענים והשעה כמו קודם
      attachments: await monthPdfsOf(report),
    });
    await sql`insert into meal_bot_sent (plant_id, kind, ref) values (${s.plantId}, 'month', ${month}) on conflict do nothing`;
    await notifyOwner(sql, s, israelYmd(now), `month:${month}`, texts.ownerMonthSent(month), now);
  } catch (e) {
    if (minuteInIsrael(now) >= 17 * 60) await alertTom(sql, s, israelYmd(now), `month-failed:${month}`, texts.ownerFailed(`הדוח החודשי ${month} לא נשלח במייל: ${e instanceof Error ? e.message.slice(0, 120) : "שגיאה"}`), now);
  }
}

// ───────────── הודעות מהקבוצות (אחרי קריאה של ה־worker) ─────────────

type MsgRow = { chat: string; msg_id: string; from_me: boolean; sender: string; sender_name: string; kind: string; body: string; at: string | null; media_ref: string; handled: string };
const toMsg = (r: MsgRow): WaMessage => ({ id: r.msg_id, chat: r.chat, fromMe: r.from_me, sender: r.sender, senderName: r.sender_name, kind: r.kind, body: r.body, at: r.at ?? "", mediaRef: r.media_ref, handled: r.handled });

async function markHandled(sql: Sql, plantId: string, m: WaMessage, how: string) {
  await sql`update meal_wa_messages set handled = ${how} where plant_id = ${plantId} and chat = ${m.chat} and msg_id = ${m.id}`;
}

/** תגובה להודעות חדשות: תמונת תפריט, תשובה לשאלה, "שלח שוב", מישהו שמזמין בקבוצה */
export async function react(sql: Sql, plantId: string, now: Date): Promise<string[]> {
  const s = await autoSettings(sql, plantId);
  if (!s.enabled || !automationOn() || !(await plantHasModule(plantId, "meals", sql))) return [];
  const day = israelYmd(now);
  const did: string[] = [];
  const rows = (await sql<MsgRow>`
    select chat, msg_id, from_me, sender, sender_name, kind, body, to_json(at)#>>'{}' as at, media_ref, handled from meal_wa_messages
    where plant_id = ${plantId} and handled = '' and at >= ${israelInstant(day, 0).toISOString()}::timestamptz order by at
  `).map(toMsg);
  const cutoff = await loadCutoff(sql, plantId);

  // 1. תמונת התפריט מהמסעדה
  const photo = pickMenuPhoto(rows.filter((m) => m.chat === s.restaurantChat), { photoSender: s.photoSender, day, dayOf: (at) => israelYmd(new Date(at)) });
  if (photo) {
    did.push("photo");
    await handlePhoto(sql, s, photo, now, cutoff);
  }

  // 2. תשובה לשאלה הפתוחה: הטקסט הראשון מהמסעדה אחרי השאלה
  const q = (await sql<{ id: string; day: string; category: string; before_dish: string; asked_at: string | null }>`
    select id, day::text as day, category, before_dish, to_json(asked_at)#>>'{}' as asked_at from meal_pending_questions where plant_id = ${plantId} and status in ('open', 'expired') and day >= ${addDaysYmd(day, -1)}::date order by created_at desc limit 1
  `)[0];
  for (const m of rows) {
    if (m.chat !== s.restaurantChat || m.fromMe || m.kind !== "text" || !q || !q.asked_at || Date.parse(m.at) <= Date.parse(q.asked_at)) continue;
    // the restaurant's day count ("11 היום") is not an answer to a menu question: it goes to the post-close check (release-1209 review of
    // #480 — an expired 10:00 question took the 8.12 count as its answer, so no count was stored and the mismatch never posted)
    if (parseRestaurantCount(m.body) !== null) continue;
    const answer = readAnswer(m.body);
    if (!answer) continue;
    did.push("answer");
    await markHandled(sql, plantId, m, "answer");
    await applyAnswer(sql, s, q, answer, now, cutoff);
    break;
  }

  // 3. "שלח שוב את ההזמנה" ממנהל, ו־4. מי שמזמין בקבוצה
  const managers = new Set((await sql<{ phone: string }>`select phone from members where plant_id = ${plantId} and role = 'manager' and phone <> ''`).map((r) => r.phone.replace(/\D/g, "").slice(-9)));
  const dishes = (await loadMenu(sql, plantId, day)).flatMap((c) => c.items.map((i) => i.name));
  for (const m of rows) {
    if (m.fromMe || m.kind !== "text" || m.handled) continue;
    if (isResendRequest(m.body) && managers.has(m.sender.replace(/\D/g, "").slice(-9))) {
      did.push("resend");
      await markHandled(sql, plantId, m, "resend");
      const view = await orderView(sql, plantId, s.plantName, day, day);
      if (view.sendTotal > 0) await enqueueWa(sql, s, { kind: "send_file", chat: s.restaurantChat, fileKind: "order_pdf", fileRef: day, body: texts.orderCaption(view.sendTotal), idem: `resend:${day}:${m.id}` }, now);
    } else if (m.chat === s.teamChat && mealsOpen(cutoff, now) && isGroupOrder(m.body, dishes)) {
      did.push("group-order");
      await markHandled(sql, plantId, m, "group-order");
      await enqueueWa(sql, s, { kind: "send_text", chat: m.chat, body: texts.orderInGroup(cutoff), idem: `reply:${m.chat}:${m.id}` }, now);
    }
  }
  // 5. after closing (the owner 9.12.2026): an addition for a named person = a pending suggestion, the restaurant's count ("11 היום") is stored, and a
  // difference between the counts = one alert per day. After 3 and 4, so "send again" and a group order are handled as before (a handled message is skipped)
  did.push(...(await (await import("@/modules/meals/server/post-close.server")).handlePostClose(sql, s, day, cutoff, now)));
  return did;
}

async function handwritingIndex(sql: Sql, plantId: string) {
  // פעם ראשונה במפעל: האינדקס ההתחלתי מהמפרט
  const n = (await sql<{ n: number }>`select count(*)::int as n from meal_handwriting where plant_id = ${plantId}`)[0]!.n;
  if (!n)
    for (const e of HANDWRITING_SEED)
      await sql`insert into meal_handwriting (plant_id, dish, category, variants, context) values (${plantId}, ${e.dish}, ${CATEGORIES[e.category].he}, ${JSON.stringify(e.variants)}::jsonb, ${e.context ?? ""}) on conflict do nothing`;
  return (await sql<{ dish: string; category: string; variants: string[] | string; context: string }>`select dish, category, variants, context from meal_handwriting where plant_id = ${plantId} order by dish`).map((r) => ({
    dish: r.dish,
    category: r.category,
    variants: typeof r.variants === "string" ? (JSON.parse(r.variants) as string[]) : r.variants,
    context: r.context,
  }));
}

async function handlePhoto(sql: Sql, s: AutoSettings, photo: WaMessage, now: Date, cutoff: number): Promise<void> {
  const today = israelYmd(now);
  if (!(await claim(sql, s.plantId, today, `photo:${photo.id}`, now))) return;
  await markHandled(sql, s.plantId, photo, "menu-photo");
  await readPhoto(sql, s, photo, now, cutoff, 1);
}

// ───────────── a menu photo that was not read (incident 10.12.2026: "אסור שדבר כזה יקרה") ─────────────

/** the first reading + 3 more, 10 minutes apart, while orders are open */
export const PHOTO_TRIES = 4;
export const PHOTO_RETRY_MINUTES = 10;
/** the photo itself goes to the team group this many minutes before closing when the menu is still not in */
export const PHOTO_FINAL_MINUTES = 30;
/** the health check: a menu photo arrived and no menu was posted within this many minutes = a mail to MEALS_ALERT_EMAIL */
export const MENU_HEALTH_MINUTES = 15;

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/data:[^\s"']+/g, "[image]").replace(/\s+/g, " ").slice(0, 600);

/**
 * A reading that did not give a menu. Never silent: the reason goes to the log and to meal_auto_actions (photo-fail:<n>:<photo>, detail =
 * the reason, no image data); the owner hears once per photo, with the reason; the team group hears once a day that we are checking
 * (only while today's orders are open — a photo after closing is for the next day). The tick retries it (retryPhoto).
 */
async function photoFailed(sql: Sql, s: AutoSettings, photo: WaMessage, now: Date, cutoff: number, attempt: number, why: string, o: { ownerTold?: boolean } = {}): Promise<void> {
  const today = israelYmd(now);
  const open = isMealDay(today) && minuteInIsrael(now) < cutoff;
  const left = open ? Math.max(0, PHOTO_TRIES - attempt) : 0;
  console.error(`[meals-auto] menu photo not read (try ${attempt}/${PHOTO_TRIES}${left ? `, ${left} more` : ", no more"}): ${why}`);
  await claim(sql, s.plantId, today, `photo-fail:${attempt}:${photo.id}`, now, why);
  if (!o.ownerTold) await alertTom(sql, s, today, `photo-ai:${photo.id}`, texts.ownerPhotoFailed(why, left), now);
  if (open && (await claim(sql, s.plantId, today, "team_wait", now))) await enqueueWa(sql, s, { kind: "send_text", chat: s.teamChat, body: texts.teamMenuWait(), idem: `team_wait:${today}` }, now);
}

/** one reading of a stored menu photo → the menu, or photoFailed with the real reason. attempt = 1 for the photo's arrival */
async function readPhoto(sql: Sql, s: AutoSettings, photo: WaMessage, now: Date, cutoff: number, attempt: number): Promise<void> {
  const today = israelYmd(now);
  // the day's menu was entered by the lunch bot or on the screen: keep it, don't read (the owner 16.12.2026)
  const target = isMealDay(today) && minuteInIsrael(now) < cutoff ? today : nextMealDay(today);
  if (await menuEnteredElsewhere(sql, s, target)) {
    console.warn(`[meals-auto] menu photo ${photo.id} not read: the menu of ${target} was already entered by the bot or on the screen`);
    await claim(sql, s.plantId, target, `photo-kept:${photo.id}`, now, "the menu was already entered");
    return;
  }
  const { readStored } = await import("@/lib/mes/files/blob.server");
  const stored = await readStored(photo.mediaRef).catch(() => null);
  if (!stored) return photoFailed(sql, s, photo, now, cutoff, attempt, "תמונת התפריט הגיעה, אבל לא הצלחתי לפתוח אותה מהאחסון");
  const index = await handwritingIndex(sql, s.plantId);
  const { mealsVision } = await import("@/modules/meals/server/vision.server");
  const image = { mime: stored.contentType || "image/jpeg", data: stored.bytes.toString("base64") };
  console.warn(`[meals-auto] reading menu photo ${photo.id} from ${photo.senderName || "?"} (${photo.at}), ${image.mime}, ${stored.bytes.length} bytes, try ${attempt}`);
  // a bad answer: one more try at once; the reason of each is kept (the tick tries again later)
  const reasons: string[] = [];
  const once = () =>
    mealsVision()
      .transcribe({ image })
      .then((r) => (r ? r : (reasons.push("תשובה לא מובנת מהמודל"), null)))
      .catch((e) => (reasons.push(errText(e)), null));
  let read = await once();
  if (!read) read = await once();
  // nothing reaches the menu on the strength of the index alone: every dish must match the line written in the image (menu-grounding.ts)
  const grounded = read ? groundTranscription(read, index) : null;
  if (!read || !grounded) return photoFailed(sql, s, photo, now, cutoff, attempt, [...new Set(reasons)].join(" · ") || "אין תשובה");
  if (grounded.lines === 0 && !grounded.read.categories.some((c) => c.items.length)) return photoFailed(sql, s, photo, now, cutoff, attempt, "המודל לא קרא אף מנה בתמונה");

  // היום, כל עוד ההזמנות פתוחות; אחרי הסגירה או בערב — יום ההזמנה הבא (writeMenu מסרב לשנות יום שנסגר)
  const day = isMealDay(today) && minuteInIsrael(now) < cutoff ? today : nextMealDay(today);
  // sanity gate: when too few of the model's lines are grounded in what is written, nothing is written; the owner gets the photo
  if (!readingTrusted(grounded)) {
    await alertTom(sql, s, day, `photo-gate:${photo.id}`, texts.ownerGate(grounded.kept, grounded.lines), now);
    const chat = await tomChat(sql, s);
    if (chat) await enqueueWa(sql, { ...s, dryRun: false }, { kind: "send_file", chat, fileKind: "image", fileRef: photo.mediaRef, body: texts.ownerGate(grounded.kept, grounded.lines), idem: `owner:gate-photo:${photo.id}` }, now);
    return photoFailed(sql, s, photo, now, cutoff, attempt, `שער הבדיקה: רק ${grounded.kept} מתוך ${grounded.lines} שורות נקראו בבירור`, { ownerTold: true });
  }
  // the two readings must agree before anything is written (the owner 15.12.2026: an invented menu was posted on 14.12 and 15.12)
  if (read.blocked) {
    const text = texts.ownerBlocked(read.blocked);
    await alertTom(sql, s, day, `photo-blocked:${photo.id}`, text, now);
    const chat = await tomChat(sql, s);
    if (chat) await enqueueWa(sql, { ...s, dryRun: false }, { kind: "send_file", chat, fileKind: "image", fileRef: photo.mediaRef, body: text, idem: `owner:blocked-photo:${photo.id}` }, now);
    return photoFailed(sql, s, photo, now, cutoff, attempt, read.blocked, { ownerTold: true });
  }
  if (read.truncated) await alertTom(sql, s, day, `photo-partial:${photo.id}`, texts.ownerPartial(), now);
  // two models did not agree on the photo (14.12.2026): the menu goes up without the categories only one of them saw, and the owner gets the photo
  if (read.disagree) {
    const text = texts.ownerDisagree(read.disagree);
    await alertTom(sql, s, day, `photo-disagree:${photo.id}`, text, now);
    const chat = await tomChat(sql, s);
    if (chat) await enqueueWa(sql, { ...s, dryRun: false }, { kind: "send_file", chat, fileKind: "image", fileRef: photo.mediaRef, body: text, idem: `owner:disagree-photo:${photo.id}` }, now);
  }
  read = grounded.read;
  let menu = buildMenu(read);
  // a second photo the same morning: the categories it has replace theirs, the others stay as the first photo left them
  const posted = (await sql<{ n: number }>`select count(*)::int as n from meal_auto_days where plant_id = ${s.plantId} and day = ${day}::date and menu_posted_at is not null`)[0]!.n > 0;
  if (posted) {
    const had = s.dryRun ? (await dayRowData(sql, s.plantId, day)).dry?.menu : (await loadMenu(sql, s.plantId, day)).map((c) => ({ name: c.name, names: c.names, maxPicks: c.maxPicks, items: c.items.map((i) => ({ name: i.name, names: i.names })) }));
    if (had?.length) {
      const present = new Set(read.categories.filter((c) => c.items.length).map((c) => CATEGORIES[c.key].he));
      menu = mergeByCategory(had as typeof menu, menu, present, Object.values(CATEGORIES).map((c) => c.he));
    }
  }
  // מצב בדיקה: התפריט החי של העובדים לא משתנה; התפריט שהיינו מעלים נשמר בשורת היום
  if (s.dryRun) await saveDry(sql, s.plantId, day, (d) => ({ ...d, menuDay: day, menu }));
  else await writeMenu(s.plantId, menu, "bot", day);
  await sql`
    insert into meal_auto_days (plant_id, day, cutoff_minute, photo_msg_id, photo_ref, menu_posted_at) values (${s.plantId}, ${day}::date, ${cutoff}, ${photo.id}, ${photo.mediaRef}, ${now.toISOString()}::timestamptz)
    on conflict (plant_id, day) do update set photo_msg_id = excluded.photo_msg_id, photo_ref = excluded.photo_ref, menu_posted_at = excluded.menu_posted_at, updated_at = now()
  `;
  // seen: only for dishes that were kept
  for (const c of read.categories) for (const i of c.items) await sql`update meal_handwriting set seen = seen + 1, updated_at = now() where plant_id = ${s.plantId} and dish = ${i.he}`;

  if (await claim(sql, s.plantId, day, "team_open", now)) await enqueueWa(sql, s, { kind: "send_text", chat: s.teamChat, body: texts.teamMenuUp(cutoff), idem: `team_open:${day}` }, now);
  if (await claim(sql, s.plantId, day, "thanks", now)) await enqueueWa(sql, s, { kind: "send_text", chat: s.restaurantChat, body: texts.restaurantThanks(), idem: `thanks:${day}` }, now);
  // the photo was read (perhaps on a retry): an open incident of a failed read is over
  await clearIncident(sql, s.plantId, "meals:menu-photo-read", now, "the photo was read on a later try");
  await clearIncident(sql, s.plantId, "meals:menu-photo-open", now, "the photo was opened on a later try");
  await notifyOwner(sql, s, day, "menu-in", texts.ownerMenuIn(menu.reduce((n, c) => n + c.items.length, 0), { unclear: read.unclear.map((u) => u.written), dropped: grounded.dropped.map((d) => (d.written ? `${d.he} ("${d.written}")` : d.he)) }), now);

  // unclear lines: one question at a time, each with a red-marked photo; the rest wait in the question's row and are asked after each answer
  const [u, ...rest] = read.unclear;
  if (!u || !(await claim(sql, s.plantId, day, "question", now))) return;
  await askUnclear(sql, s, day, stored.bytes, u, rest, 1, now);
}

type PhotoFail = { attempt: number; photoId: string; at: string };

/** today's menu came from a photo (live or test mode: handlePhoto stamps menu_posted_at on the automation's day row in both) */
const menuPosted = async (sql: Sql, plantId: string, day: string) =>
  (await sql<{ n: number }>`select count(*)::int as n from meal_auto_days where plant_id = ${plantId} and day = ${day}::date and menu_posted_at is not null`)[0]!.n > 0;

/**
 * The day's menu is already in, and not from this automation's photo reading: the lunch bot posted it through the API, or a manager entered it
 * on the screen (the owner 16.12.2026: the bot entered today's menu from the owner's photo; "don't let the automation overwrite today's menu with a reading
 * of the photo"). Then the photo is not read, nothing is overwritten, and no retry, team photo or "menu missing" alert follows.
 * Test mode never writes the live menu, so there it is always false.
 */
async function menuEnteredElsewhere(sql: Sql, s: AutoSettings, day: string): Promise<boolean> {
  if (s.dryRun) return false;
  const set = (await sql<{ d: string | null }>`select menu_day::text as d from meal_settings where plant_id = ${s.plantId}`)[0];
  return set?.d === day && !(await menuPosted(sql, s.plantId, day));
}
/** the day's menu is in, whoever put it there */
const menuIn = async (sql: Sql, s: AutoSettings, day: string) => (await menuPosted(sql, s.plantId, day)) || (await menuEnteredElsewhere(sql, s, day));

/** today's last failed reading (photo-fail:<n>:<photo id>), or null */
async function lastPhotoFail(sql: Sql, plantId: string, day: string): Promise<PhotoFail | null> {
  const r = (await sql<{ action: string; at: string }>`
    select action, to_json(at)#>>'{}' as at from meal_auto_actions where plant_id = ${plantId} and ref = ${day} and action like 'photo-fail:%' order by at desc, action desc limit 1
  `)[0];
  if (!r) return null;
  const [, n, ...id] = r.action.split(":");
  return { attempt: Number(n) || 1, photoId: id.join(":"), at: r.at };
}

async function photoMessage(sql: Sql, s: AutoSettings, photoId: string): Promise<WaMessage | null> {
  const r = (await sql<MsgRow>`
    select chat, msg_id, from_me, sender, sender_name, kind, body, to_json(at)#>>'{}' as at, media_ref, handled from meal_wa_messages
    where plant_id = ${s.plantId} and chat = ${s.restaurantChat} and msg_id = ${photoId} and media_ref <> '' limit 1
  `)[0];
  return r ? toMsg(r) : null;
}

/**
 * Each tick while today's orders are open and today's menu is not in: a failed photo is read again, 10 minutes after the last try, up to
 * PHOTO_TRIES in all; 30 minutes before closing the photo itself goes to the team group ("הזמינו מהתמונה בהודעה לסדרן") and the owner is
 * alerted again. Returns what it did, for the tick line.
 */
async function photoFollowUp(sql: Sql, s: AutoSettings, day: string, now: Date, cutoff: number): Promise<string[]> {
  const fail = await lastPhotoFail(sql, s.plantId, day);
  if (!fail) return [];
  // the menu was entered meanwhile by the bot or on the screen: no retry, no photo to the team, no alert
  if (await menuEnteredElsewhere(sql, s, day)) return [];
  const minute = minuteInIsrael(now);
  const did: string[] = [];
  const since = minutesBetween(fail.at, now) ?? 0;
  if (fail.attempt < PHOTO_TRIES && since >= PHOTO_RETRY_MINUTES) {
    const photo = await photoMessage(sql, s, fail.photoId);
    if (photo && (await claim(sql, s.plantId, day, `photo-retry:${fail.attempt + 1}:${fail.photoId}`, now))) {
      did.push("photo_retry");
      console.log(`[meals-auto] menu photo: try ${fail.attempt + 1}/${PHOTO_TRIES}`);
      await readPhoto(sql, s, photo, now, cutoff, fail.attempt + 1);
      // read now: nothing more to do
      if (await menuPosted(sql, s.plantId, day)) return did;
    }
  }
  if (minute >= cutoff - PHOTO_FINAL_MINUTES && (await claim(sql, s.plantId, day, "photo_to_team", now, `after ${fail.attempt} tries`))) {
    const photo = await photoMessage(sql, s, fail.photoId);
    did.push("photo_to_team");
    if (photo) await enqueueWa(sql, s, { kind: "send_file", chat: s.teamChat, fileKind: "image", fileRef: photo.mediaRef, body: texts.teamOrderFromPhoto(), idem: `team_photo:${day}` }, now);
    else await enqueueWa(sql, s, { kind: "send_text", chat: s.teamChat, body: texts.teamOrderFromPhoto(), idem: `team_photo:${day}` }, now);
    await alertTom(sql, s, day, `photo-final:${fail.photoId}`, texts.ownerPhotoFinal(cutoff), now);
  }
  return did;
}

/**
 * The health check (the owner 10.12.2026: the system checks itself): a menu photo from the restaurant arrived before closing and no menu for today
 * was posted within MENU_HEALTH_MINUTES = one mail to MEALS_ALERT_EMAIL a day, with the last reason. Also when the photo never got its
 * file from the worker. Goes out in test mode too (like the relay watch): it only reaches the alert addresses.
 */
async function menuHealth(sql: Sql, s: AutoSettings, day: string, now: Date, cutoff: number): Promise<string | null> {
  const edge = new Date(Math.min(now.getTime() - MENU_HEALTH_MINUTES * 60_000, israelInstant(day, cutoff).getTime())).toISOString();
  const first = (await sql<{ at: string | null }>`
    select to_json(min(at))#>>'{}' as at from meal_wa_messages
    where plant_id = ${s.plantId} and chat = ${s.restaurantChat} and kind = 'image' and not from_me
      and at >= ${israelInstant(day, 0).toISOString()}::timestamptz and at <= ${edge}::timestamptz
  `)[0]?.at;
  if (!first || (await menuIn(sql, s, day))) return null;
  if (!(await claim(sql, s.plantId, day, "health:menu", now))) return null;
  const fail = (await sql<{ detail: string }>`select detail from meal_auto_actions where plant_id = ${s.plantId} and ref = ${day} and action like 'photo-fail:%' order by at desc limit 1`)[0];
  const at = new Date(first);
  const hm = `${String(Math.floor(minuteInIsrael(at) / 60)).padStart(2, "0")}:${String(minuteInIsrael(at) % 60).padStart(2, "0")}`;
  const text = [
    `בדיקת הבריאות של בוט הארוחות (${s.plantName}, ${day}):`,
    `תמונת תפריט הגיעה מהמסעדה ב־${hm}, ואחרי ${minutesBetween(first, now)} דקות התפריט של היום עדיין לא עלה.`,
    fail ? `הסיבה האחרונה: ${fail.detail}` : "לא נרשם ניסיון קריאה של התמונה (ייתכן שהקובץ לא הגיע מה־worker).",
    `סגירה: ${cutoffText(cutoff)}. אפשר להכניס את התפריט ידנית בניהול → ארוחות.`,
  ].join("\n");
  console.error(`[meals-auto] health: menu photo at ${hm} and no menu after ${minutesBetween(first, now)} min`);
  await alertTom(sql, s, day, "health:menu", withLabel(`❗ ${text}`), now);
  return "menu_health";
}

/** 06:30 Israel: before the restaurant's photo (usually 09:30–10:30), early enough to top up */
export const AI_CREDIT_MINUTE = 6 * 60 + 30;

/** once a meal day: the Gateway balance and xAI's answer; trouble = alertTom with the links to top up */
async function aiCreditCheck(sql: Sql, s: AutoSettings, day: string, now: Date): Promise<string | null> {
  if (!(await claim(sql, s.plantId, day, "ai-credit", now))) return null;
  const { probeAiCredit, creditTrouble } = await import("@/modules/meals/server/ai-credit.server");
  const probe = await probeAiCredit();
  const trouble = creditTrouble(probe);
  await sql`update meal_auto_actions set detail = ${JSON.stringify(probe).slice(0, 500)} where plant_id = ${s.plantId} and ref = ${day} and action = 'ai-credit'`;
  if (!trouble.length) {
    // topped up: the credit incident ends ("נפתר" once). Before 14.12.2026 it stayed open, so it never said the credit was back
    await clearIncident(sql, s.plantId, "meals:ai-credit", now, "the morning credit check passed");
    return null;
  }
  console.error(`[meals-auto] ai credit: ${trouble.join(" | ").slice(0, 300)}`);
  await alertTom(sql, s, day, "ai-credit", withLabel(`❗ בדיקת הקרדיט של ה־AI (${s.plantName}):\n${trouble.join("\n")}`), now);
  return "ai_credit_alert";
}

type Unclear = Transcribed["unclear"][number];

async function askUnclear(sql: Sql, s: AutoSettings, day: string, photo: Uint8Array, u: Unclear, rest: Unclear[], n: number, now: Date): Promise<void> {
  const { markLine } = await import("@/modules/meals/server/mark.server");
  const marked = markLine(photo, u.box);
  if (!marked) return void (await alertTom(sql, s, day, `mark:${n}`, texts.ownerFailed("שורה בתפריט לא נקראה, ולא הצלחתי לסמן אותה בתמונה; לא נשאלה המסעדה"), now));
  const { saveBytes } = await import("@/lib/mes/files/blob.server");
  const ref = await saveBytes(s.plantId, "meals", marked, "image/jpeg");
  if (!ref) return void (await alertTom(sql, s, day, `mark-store:${n}`, texts.ownerFailed("שורה בתפריט לא נקראה, ולא הצלחתי לשמור את התמונה המסומנת; לא נשאלה המסעדה"), now));
  const id = crypto.randomUUID();
  const category = CATEGORIES[u.category].he;
  await sql`
    insert into meal_pending_questions (id, plant_id, day, category, before_dish, after_dish, mark, photo_ref, asked_at, answer)
    values (${id}, ${s.plantId}, ${day}::date, ${category}, ${u.before}, ${u.after}, ${JSON.stringify({ ...u.box, written: u.written, n, rest })}::jsonb, ${ref}, ${now.toISOString()}::timestamptz, '')
  `;
  await enqueueWa(sql, s, { kind: "send_file", chat: s.restaurantChat, fileKind: "image", fileRef: ref, body: texts.unclear({ category, before: u.before, after: u.after }), idem: `q:${id}:0` }, now);
}

async function applyAnswer(sql: Sql, s: AutoSettings, q: { id: string; day: string; category: string; before_dish: string }, answer: string, now: Date, cutoff: number): Promise<void> {
  const qrow = (await sql<{ status: string; mark: { written?: string; n?: number; rest?: Transcribed["unclear"] } | string | null }>`
    update meal_pending_questions set status = case when status = 'open' then 'answered' else status end, answer = ${answer}, answered_at = ${now.toISOString()}::timestamptz where id = ${q.id} and plant_id = ${s.plantId}
    returning status, mark
  `)[0];
  const mark = typeof qrow?.mark === "string" ? (JSON.parse(qrow.mark) as { written?: string; n?: number; rest?: Transcribed["unclear"] }) : (qrow?.mark ?? {});
  // אינדקס כתב היד: באותו רצף, גם כשהתשובה מאוחרת (מפרט 7.4)
  const variants = mark?.written && mark.written !== answer ? [mark.written] : [];
  await sql`
    insert into meal_handwriting (plant_id, dish, category, variants, context, seen, notes, source)
    values (${s.plantId}, ${answer}, ${q.category}, ${JSON.stringify(variants)}::jsonb, ${q.before_dish ? `אחרי ${q.before_dish}` : ""}, 1, ${`תשובת המסעדה ${q.day}`}, 'answer')
    on conflict (plant_id, dish) do update set
      variants = (select jsonb_agg(distinct v) from jsonb_array_elements(meal_handwriting.variants || excluded.variants) v),
      seen = meal_handwriting.seen + 1, updated_at = now()
  `;
  // תפריט שכבר נסגר / הזמנה שכבר יצאה: רק האינדקס
  const sentOrClosed = qrow?.status !== "answered" || !mealsOpen(cutoff, now) || q.day !== israelYmd(now);
  if (sentOrClosed) return;
  // more unclear lines in the same photo: the next one is asked once this one is answered (one open question at a time)
  const askNext = async () => {
    const [next, ...left] = mark.rest ?? [];
    if (!next) return;
    const n = (mark.n ?? 1) + 1;
    if (!(await claim(sql, s.plantId, q.day, `question:${n}`, now))) return;
    const photo = (await sql<{ photo_ref: string }>`select photo_ref from meal_auto_days where plant_id = ${s.plantId} and day = ${q.day}::date`)[0]?.photo_ref;
    const { readStored } = await import("@/lib/mes/files/blob.server");
    const stored = photo ? await readStored(photo) : null;
    if (!stored) return void (await alertTom(sql, s, q.day, `photo-next:${n}`, texts.ownerFailed("שורה נוספת בתפריט לא נקראה, ולא הצלחתי לפתוח את התמונה כדי לשאול עליה"), now));
    await askUnclear(sql, s, q.day, stored.bytes, next, left, n, now);
  };
  const dry = s.dryRun ? (await dayRowData(sql, s.plantId, q.day)).dry : undefined;
  if (s.dryRun && !dry?.menu) return askNext();
  const menu = dry?.menu ?? (await loadMenu(sql, s.plantId, q.day));
  if (menu.some((c) => c.items.some((i) => i.name === answer))) return askNext();
  const { mealsVision } = await import("@/modules/meals/server/vision.server");
  const names = await mealsVision().translateDish(answer).catch(() => ({}));
  const input: MenuInput = menu.map((c) => {
    const items: MenuInput[number]["items"] = c.items.map((i) => ({ name: i.name, names: i.names }));
    if (c.name === q.category) {
      const at = items.findIndex((i) => (typeof i === "string" ? i : i.name) === q.before_dish);
      items.splice(at >= 0 ? at + 1 : items.length, 0, { name: answer, names });
    }
    return { name: c.name, names: c.names, maxPicks: c.maxPicks, items };
  });
  if (s.dryRun) await saveDry(sql, s.plantId, q.day, (d) => ({ ...d, menu: withNamesOf(input) }));
  else await writeMenu(s.plantId, input, "bot", q.day);
  await enqueueWa(sql, s, { kind: "send_text", chat: s.teamChat, body: texts.teamMenuUpdated(cutoff), idem: `team_upd:${q.id}` }, now);
  await askNext();
}

// ───────────── תוצאות מה־worker ─────────────

const GROUP_NAME = (s: AutoSettings, chat: string) => (chat === s.teamChat ? "צוות אות הזהב" : chat === s.restaurantChat ? "אות הזהב הזמנת אוכל" : "הצ׳אט");

/**
 * ה־worker סיים משימה. ok:false מה־worker נשלח רק אחרי שווידא בקריאה שההודעה לא יצאה (מפרט 12): אז ניסיון אחד נוסף, ואחריו לבעלים.
 */
export async function onJobResult(sql: Sql, job: { id: string; plant_id: string; kind: string; chat: string; idem: string; attempts: number }, ok: boolean, waMessageId: string, error: string, now: Date): Promise<void> {
  // הודעת ניסיון: בלי ניסיון חוזר (לא נשלחת פעמיים), בלי הודעה לבעלים, בלי לוגיקת הזמנה — התוצאה רק מוצגת על שורת ה־worker
  if (isTestIdem(job.idem)) {
    if (ok) await sql`update meal_wa_jobs set status = 'done', wa_message_id = ${waMessageId.slice(0, 200)}, done_at = ${now.toISOString()}::timestamptz, error = '' where id = ${job.id} and plant_id = ${job.plant_id}`;
    else await sql`update meal_wa_jobs set status = 'failed', error = ${error.slice(0, 300)}, done_at = ${now.toISOString()}::timestamptz where id = ${job.id} and plant_id = ${job.plant_id}`;
    return;
  }
  // a notification to a manager (module notify, idem ntf:…) or an incident to the platform owner (inc:…): one retry, no owner notice and
  // no lunch logic. The notify log / incident_alerts read the job's status
  if (isNtfIdem(job.idem) || isIncIdem(job.idem) || isDlvIdem(job.idem)) {
    if (ok) await sql`update meal_wa_jobs set status = 'done', wa_message_id = ${waMessageId.slice(0, 200)}, done_at = ${now.toISOString()}::timestamptz, error = '' where id = ${job.id} and plant_id = ${job.plant_id}`;
    else if (job.kind !== "read" && job.attempts < 2) await sql`update meal_wa_jobs set status = 'pending', error = ${error.slice(0, 300)} where id = ${job.id} and plant_id = ${job.plant_id}`;
    else await sql`update meal_wa_jobs set status = 'failed', error = ${error.slice(0, 300)}, done_at = ${now.toISOString()}::timestamptz where id = ${job.id} and plant_id = ${job.plant_id}`;
    return;
  }
  const s = await autoSettings(sql, job.plant_id);
  if (!ok) {
    if (job.kind !== "read" && job.attempts < 2) {
      await sql`update meal_wa_jobs set status = 'pending', error = ${error.slice(0, 300)} where id = ${job.id} and plant_id = ${job.plant_id}`;
      return;
    }
    await sql`update meal_wa_jobs set status = 'failed', error = ${error.slice(0, 300)}, done_at = ${now.toISOString()}::timestamptz where id = ${job.id} and plant_id = ${job.plant_id}`;
    // a signature link to a customer (audit #9): back to the office (the notes' log + an office task), never to the meals bot's owner
    if (isWsignIdem(job.idem)) {
      await waSignSendFailed(sql, job.plant_id, job.idem, error, now);
      return;
    }
    // a notice to the owner that did not go out (audit #8): the incident pipeline (emergency WhatsApp, mail) + a task, not silence
    if (job.idem.startsWith("owner:")) {
      await ownerNoticeLost(sql, job.plant_id, job.id, error, now);
      return;
    }
    if (job.kind !== "read") await alertTom(sql, s, israelYmd(now), `wa:${job.idem}`, texts.ownerFailed(`ההודעה ל${GROUP_NAME(s, job.chat)} לא יצאה`), now);
    return;
  }
  await sql`update meal_wa_jobs set status = 'done', wa_message_id = ${waMessageId.slice(0, 200)}, done_at = ${now.toISOString()}::timestamptz, error = '' where id = ${job.id} and plant_id = ${job.plant_id}`;
  const [kind, day] = job.idem.split(":");
  if (kind === "order" && day) await afterOrderSent(sql, s, day, now);
  if (kind === "orderupd" && day) await afterOrderUpdated(sql, s, day, now);
}

/** מה שה־worker קרא בקבוצה. מחזיר את ההודעות שצריך להעלות להן תמונה */
export async function ingestRead(sql: Sql, job: { plant_id: string; chat: string }, messages: unknown[], now: Date): Promise<string[]> {
  const want: string[] = [];
  const day = israelYmd(now);
  for (const raw of messages.slice(0, 100)) {
    const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const id = String(o.id ?? "").slice(0, 200);
    if (!id) continue;
    const at = typeof o.at === "string" && !Number.isNaN(Date.parse(o.at)) ? new Date(o.at).toISOString() : null;
    const kind = ["text", "image", "document", "sticker", "other"].includes(String(o.kind)) ? String(o.kind) : "other";
    // אותה הודעה, שנקראה ע״י ה־worker השני תחת מזהה בצורה אחרת (WhatsApp Web מול GOLD-SERVER): כבר קיימת — לא נקלטת פעמיים
    const key = waKey(id);
    if (key && key !== id) {
      const twin = await sql`select 1 from meal_wa_messages where plant_id = ${job.plant_id} and chat = ${job.chat} and msg_id = ${key}`;
      if (twin.length) continue;
    } else if (key) {
      const twin = await sql`select 1 from meal_wa_messages where plant_id = ${job.plant_id} and chat = ${job.chat} and msg_id <> ${key} and split_part(msg_id, '_', 3) = ${key} and split_part(msg_id, '_', 1) in ('true', 'false')`;
      if (twin.length) continue;
    }
    const r = await sql<{ media_ref: string }>`
      insert into meal_wa_messages (plant_id, chat, msg_id, from_me, sender, sender_name, kind, body, at)
      values (${job.plant_id}, ${job.chat}, ${id}, ${o.fromMe === true}, ${String(o.sender ?? "").slice(0, 60)}, ${String(o.senderName ?? "").slice(0, 120)}, ${kind}, ${String(o.body ?? "").slice(0, 2000)}, ${at}::timestamptz)
      on conflict (plant_id, chat, msg_id) do update set body = excluded.body
      returning media_ref
    `;
    if (kind === "image" && o.fromMe !== true && !r[0]?.media_ref && at && israelYmd(new Date(at)) === day) want.push(id);
  }
  return want;
}

/** הודעת ניסיון שלא יצאה תוך 10 דקות (לא נלקחה, או נלקחה ולא חזרה): פגה, לא נשלחת באיחור. בלי הודעה לבעלים */
export async function expireTestJobs(sql: Sql, now: Date): Promise<number> {
  const edge = new Date(now.getTime() - TEST_EXPIRE_MINUTES * 60_000).toISOString();
  const r = await sql<{ id: string }>`
    update meal_wa_jobs set status = 'failed', done_at = ${now.toISOString()}::timestamptz, error = ${testExpiredText}
    where split_part(idem, ':', 1) = 'wtest' and status in ('pending', 'taken') and created_at < ${edge}::timestamptz
    returning id
  `;
  return r.length;
}

/**
 * לפני כל חלוקת משימות ל־worker: מה שהתיישן לא יוצא באיחור (תקלה 30.11: 22 קריאות ומשימות מאתמול חיכו לו).
 * מיום קודם — אף פעם (גם קריאה, גם שליחה; ההזמנה, הפקס וההודעות של אותו יום מוגנים בנפרד ב־meal_auto_actions);
 * קריאה בת יותר מ־6 שעות, או שיש אחריה קריאה ממתינה של אותו צ׳אט — מיותרת, ה־worker קורא את הצ׳אט כפי שהוא עכשיו;
 * שליחה של היום שממתינה יותר משעה — לא נשלחת באיחור, והבעלים מקבל הודעה אחת עליה.
 * משימה שנלקחה ועוד בתוך זמן הלקיחה (10 דקות) לא נוגעים בה. הסימון: status failed + error שמתחיל ב־"expired:".
 */
export async function expireStaleJobs(sql: Sql, now: Date): Promise<{ id: string; plant_id: string; kind: string; idem: string; reason: ExpireReason }[]> {
  await expireTestJobs(sql, now);
  const dayStart = israelInstant(israelYmd(now), 0).toISOString();
  const leaseEdge = new Date(now.getTime() - LEASE_MINUTES * 60_000).toISOString();
  const readEdge = new Date(now.getTime() - STALE_READ_HOURS * 3_600_000).toISOString();
  const sendEdge = new Date(now.getTime() - SEND_STALE_MINUTES * 60_000).toISOString();
  const rows = await sql<{ id: string; plant_id: string; kind: string; idem: string; chat: string; reason: ExpireReason }>`
    with stale as (
      select id,
        case when created_at < ${dayStart}::timestamptz then 'past_day'
             when kind = 'read' then 'stale_read' else 'stale_send' end as reason
      from meal_wa_jobs
      where (status = 'pending' or (status = 'taken' and taken_at < ${leaseEdge}::timestamptz))
        and split_part(idem, ':', 1) <> 'wtest'
        and (created_at < ${dayStart}::timestamptz
          or (kind = 'read' and created_at < ${readEdge}::timestamptz)
          or (kind <> 'read' and created_at < ${sendEdge}::timestamptz))
      for update skip locked
    )
    update meal_wa_jobs j set status = 'failed', done_at = ${now.toISOString()}::timestamptz,
      error = case stale.reason when 'past_day' then ${expireText.past_day} when 'stale_read' then ${expireText.stale_read} else ${expireText.stale_send} end
    from stale where j.id = stale.id
    returning j.id, j.plant_id, j.kind, j.idem, j.chat, stale.reason
  `;
  const superseded = await sql<{ id: string }>`
    update meal_wa_jobs j set status = 'failed', done_at = ${now.toISOString()}::timestamptz, error = ${SUPERSEDED}
    where j.kind = 'read' and j.status = 'pending'
      and exists (select 1 from meal_wa_jobs n where n.plant_id = j.plant_id and n.chat = j.chat and n.kind = 'read' and n.status = 'pending' and n.created_at > j.created_at)
    returning j.id
  `;
  if (rows.length || superseded.length) {
    const count = (r: ExpireReason) => rows.filter((x) => x.reason === r).length;
    console.log(`[meals-relay] expired past_day=${count("past_day")} stale_read=${count("stale_read")} stale_send=${count("stale_send")} superseded=${superseded.length}`);
  }
  // שליחה של היום שלא יצאה בזמן: הודעה אחת לבעלים לכל משימה (לא על הודעות לבעלים עצמו — שלא ייצור לולאה)
  for (const r of rows) {
    if (r.kind === "read" || isNtfIdem(r.idem) || isIncIdem(r.idem) || isDlvIdem(r.idem)) continue;
    // a signature link or an owner notice that never went out (audit #8 #9), whatever the reason (also from a past day)
    if (isWsignIdem(r.idem)) {
      await waSignSendFailed(sql, r.plant_id, r.idem, r.reason === "past_day" ? expireText.past_day : expireText.stale_send, now);
      continue;
    }
    if (r.idem.startsWith("owner:")) {
      await ownerNoticeLost(sql, r.plant_id, r.id, r.reason === "past_day" ? expireText.past_day : expireText.stale_send, now);
      continue;
    }
    if (r.reason !== "stale_send") continue;
    const s = await autoSettings(sql, r.plant_id);
    await alertTom(sql, s, israelYmd(now), `expired-job:${r.idem}`, relayTexts.expired(GROUP_NAME(s, r.chat)), now);
  }
  return rows.map(({ chat: _chat, ...r }) => r);
}
