/**
 * The groups after closing (the owner 9.12.2026: "אתה תוסיף ואתה תאשר בקבוצה. וזה יהיה נוהל בדיקה קבוע ואישור"). The automation keeps reading until the end
 * of the Israel day (rules/automation.ts `duties`), and every new text is sorted here (rules/post-close.ts):
 *   • an addition for a named person from an owner / admin is WRITTEN as an ordinary late meal (the same `createLate` as the late screen, so
 *     meal_late_log, the day total and both monthly PDFs count it) and confirmed in the meals group: "✅ נרשם אחרי סגירה: …. סה״כ היום: n";
 *   • the same kind of message that is not safe to write (ambiguous / missing name, sender not owner / admin) writes nothing: one question goes to the
 *     group and the late screen shows it;
 *   • the restaurant's count is stored per plant and day, and every day the check posts the result: "✅ תואם: 11" or "⚠️ המסעדה 11, במערכת 10"
 *     (a mismatch also by mail to MEALS_ALERT_EMAIL and as a red line on the late screen);
 *   • a day that ends with no count from the restaurant posts nothing and only logs it.
 * One row per WhatsApp message (meal_late_suggestions, unique plant + chat + message): a re-read never adds twice. Never anything to the restaurant:
 * every message here goes to the meals group (team_chat). Test mode writes no meal (it asks nothing live either: the jobs are dry-run jobs).
 * Called from `react` (automation.server.ts) after each read; every query is scoped by plant.
 */
import type { Sql } from "@/lib/db";
import { addDaysYmd, fmtDate, israelInstant, israelYmd } from "@/lib/mes/rules/dates";
import { loadBook, makeT } from "@/lib/i18n/t";
import { isMealDay, mealsOpen } from "@/modules/meals/rules/meals";
import { withLabel } from "@/modules/meals/rules/automation";
import { checkAction, classifyPostClose, type Addition, type Person } from "@/modules/meals/rules/post-close";
import { createLate, restaurantOverview } from "@/modules/meals/api";
import { alertEmails } from "@/modules/meals/rules/relay-watch";
import { dayTotal } from "@/modules/meals/server/late-notify.server";
import { claim, enqueueWa, type AutoSettings } from "@/modules/meals/server/automation.server";

const last9 = (phone: string) => phone.replace(/\D/g, "").slice(-9);

type Row = { chat: string; msg_id: string; from_me: boolean; sender: string; sender_name: string; kind: string; body: string; at: string | null };

const heT = async () => {
  await loadBook("he");
  return makeT("he").t;
};

/**
 * New texts of today in both groups, after the closing time. Returns what was done: "late-added", "late-asked", "restaurant-count",
 * "check-match", "check-mismatch". A message is handled once (meal_wa_messages.handled) and has one suggestion row, so a re-read writes nothing.
 */
export async function handlePostClose(sql: Sql, s: AutoSettings, day: string, cutoff: number, now: Date): Promise<string[]> {
  // the day that ended (sorted again after midnight, release-1210) is closed whatever the clock says now
  if (!isMealDay(day) || (day === israelYmd(now) && mealsOpen(cutoff, now))) return [];
  const rows = await sql<Row>`
    select chat, msg_id, from_me, sender, sender_name, kind, body, to_json(at)#>>'{}' as at from meal_wa_messages
    where plant_id = ${s.plantId} and handled = '' and from_me = false and kind = 'text' and at is not null
      and at >= ${israelInstant(day, 0).toISOString()}::timestamptz and at < ${israelInstant(addDaysYmd(day, 1), 0).toISOString()}::timestamptz order by at
  `;
  const did: string[] = [];
  if (rows.length) {
    const [members, trusted] = await Promise.all([
      sql<{ user_id: string; display_name: string }>`select user_id, display_name from members where plant_id = ${s.plantId} and partner_id = '' and display_name <> ''`,
      sql<{ phone: string }>`select phone from members where plant_id = ${s.plantId} and phone <> '' and (',' || roles || ',' like '%,owner,%' or ',' || roles || ',' like '%,admin,%')`,
    ]);
    const people: Person[] = members.map((m) => ({ userId: m.user_id, name: m.display_name }));
    const trustedPhones = new Set(trusted.map((t) => last9(t.phone)).filter(Boolean));
    for (const r of rows) {
      const verdict = classifyPostClose(
        { chat: r.chat, fromMe: r.from_me, kind: r.kind, body: r.body, at: r.at ?? "" },
        { restaurantChat: s.restaurantChat, senderTrusted: trustedPhones.has(last9(r.sender)), people, cutoff },
      );
      const handled = (how: string) => sql`update meal_wa_messages set handled = ${how} where plant_id = ${s.plantId} and chat = ${r.chat} and msg_id = ${r.msg_id}`;
      if (verdict.kind === "add" || verdict.kind === "ask") {
        const a: Addition | null = verdict.addition;
        const reason = verdict.kind === "ask" ? verdict.why : "";
        // one row per WhatsApp message: a re-read finds it and writes nothing (a row stuck in 'pending' by a crash is retried)
        await sql`
          insert into meal_late_suggestions (id, plant_id, day, chat, msg_id, sender, sender_name, employee_user_id, name, note, source_text, trusted, ask_reason)
          values (${crypto.randomUUID()}, ${s.plantId}, ${day}::date, ${r.chat}, ${r.msg_id}, ${r.sender.slice(0, 60)}, ${r.sender_name.slice(0, 120)}, ${a?.userId ?? ""}, ${(a?.name ?? "").slice(0, 60)}, ${a?.note ?? ""}, ${r.body.slice(0, 500)}, ${verdict.kind === "add"}, ${reason})
          on conflict (plant_id, chat, msg_id) do nothing
        `;
        const row = (await sql<{ id: string; status: string; employee_user_id: string; name: string; note: string }>`
          select id, status, employee_user_id, name, note from meal_late_suggestions where plant_id = ${s.plantId} and chat = ${r.chat} and msg_id = ${r.msg_id}
        `)[0]!;
        if (row.status === "pending") {
          if (verdict.kind === "add") did.push((await addLate(sql, s, day, row, r.sender_name, now)) ? "late-added" : "late-asked");
          else {
            await sql`update meal_late_suggestions set status = 'asked' where id = ${row.id} and plant_id = ${s.plantId} and status = 'pending'`;
            await askInGroup(sql, s, row.id, now);
            did.push("late-asked");
          }
        }
        await handled(verdict.kind === "add" ? "late-add" : "late-ask");
      } else if (verdict.kind === "count") {
        // the latest message of the day wins
        await sql`
          insert into meal_restaurant_counts (plant_id, day, count, chat, msg_id, msg_at)
          values (${s.plantId}, ${day}::date, ${verdict.count}, ${r.chat}, ${r.msg_id}, ${r.at}::timestamptz)
          on conflict (plant_id, day) do update set count = excluded.count, chat = excluded.chat, msg_id = excluded.msg_id, msg_at = excluded.msg_at
          where meal_restaurant_counts.msg_at is null or excluded.msg_at >= meal_restaurant_counts.msg_at
        `;
        await handled("restaurant-count");
        did.push("restaurant-count");
      }
    }
  }
  const check = await dailyCheck(sql, s, day, cutoff, now);
  if (check) did.push(check);
  return did;
}

/** one short question in the meals group (never the restaurant), once per message */
async function askInGroup(sql: Sql, s: AutoSettings, id: string, now: Date) {
  const t = await heT();
  await enqueueWa(sql, s, { kind: "send_text", chat: s.teamChat, body: withLabel(t("mpc.msgAsk")), idem: `late-ask:${id}` }, now);
}

/**
 * Writes the late meal for a suggestion row, through the same path as the late screen, then confirms in the group.
 * Test mode writes nothing and asks as a dry-run job. Returns true when the meal was written. A refusal (the person already has a meal that day,
 * the day is not past closing) turns the row into a question.
 */
async function addLate(sql: Sql, s: AutoSettings, day: string, row: { id: string; employee_user_id: string; name: string; note: string }, senderName: string, now: Date): Promise<boolean> {
  const fail = async (reason: string) => {
    await sql`update meal_late_suggestions set status = 'asked', ask_reason = ${reason} where id = ${row.id} and plant_id = ${s.plantId} and status = 'pending'`;
    await askInGroup(sql, s, row.id, now);
    return false;
  };
  if (s.dryRun) return fail("dry-run");
  try {
    const actor = { plantId: s.plantId, userId: "", displayName: senderName ? `בוט הארוחות (${senderName})` : "בוט הארוחות" };
    const { name } = await createLate(sql, actor, { day, userId: row.employee_user_id, name: row.name, note: row.note }, row.id);
    const t = await heT();
    const total = await dayTotal(sql, s.plantId, day);
    const body = row.note ? t("mpc.msgAdded", { name, note: row.note, n: total }) : t("mpc.msgAddedNoNote", { name, n: total });
    await enqueueWa(sql, s, { kind: "send_text", chat: s.teamChat, body: withLabel(body), idem: `late-ok:${row.id}` }, now);
    return true;
  } catch (e) {
    console.log(`[meals-auto] late meal not written: ${e instanceof Error ? e.message.slice(0, 120) : String(e)}`);
    return fail("refused");
  }
}

/** the one-line text of the mismatch, as shown on the late screen and in the mail (Hebrew) */
export async function mismatchText(o: { restaurant: number; system: number }): Promise<string> {
  const t = await heT();
  return t("mpc.line", { restaurant: o.restaurant, system: o.system });
}

/**
 * The fixed check procedure: when the restaurant's count is known, the result goes to the meals group once per outcome per day ("✅ תואם: 11" /
 * "⚠️ המסעדה 11, במערכת 10"; claims in meal_auto_actions, ref = day). A mismatch also goes by mail to MEALS_ALERT_EMAIL (live mode only, once; a
 * failed mail drops only its own claim so the next read retries). Returns "check-match" / "check-mismatch" when something was posted now.
 */
export async function dailyCheck(sql: Sql, s: AutoSettings, day: string, cutoff: number, now: Date): Promise<string | null> {
  if (!isMealDay(day) || mealsOpen(cutoff, now)) return null;
  const o = await restaurantOverview(sql, s.plantId, day);
  if (o.state === "unknown" || o.count === null) return null;
  const t = await heT();
  const text = o.state === "match" ? t("mpc.msgMatch", { n: o.count }) : t("mpc.msgMismatch", { restaurant: o.count, system: o.system });
  let posted: string | null = null;
  if (await claim(sql, s.plantId, day, checkAction(o.state), now, text)) {
    posted = o.state === "match" ? "check-match" : "check-mismatch";
    await enqueueWa(sql, s, { kind: "send_text", chat: s.teamChat, body: withLabel(text), idem: `check:${o.state}:${day}` }, now);
  }
  if (o.state === "mismatch" && !s.dryRun && (await claim(sql, s.plantId, day, checkAction("mail"), now, text))) {
    const to = alertEmails();
    if (!to.length) {
      console.log("[meals-auto] MEALS_ALERT_EMAIL is not set: the count mismatch was not mailed");
    } else {
      try {
        const { sendPlantMail } = await import("@/lib/mes/mail/send.server");
        await sendPlantMail(s.plantId, { to, subject: t("mpc.mailSubject", { day: fmtDate(day) }), text: `${await mismatchText({ restaurant: o.count, system: o.system })}\n${t("mpc.mailTail")}`, fromName: "בוט הארוחות" });
      } catch (e) {
        console.error(`[meals-auto] mismatch mail failed: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`);
        await sql`delete from meal_auto_actions where plant_id = ${s.plantId} and ref = ${day} and action = ${checkAction("mail")}`;
      }
    }
  }
  return posted;
}

/** end of the day, no count from the restaurant: nothing is posted, only logged (once) */
export async function logNoCount(sql: Sql, s: AutoSettings, day: string, now: Date): Promise<boolean> {
  if (!isMealDay(day)) return false;
  const has = await sql`select 1 from meal_restaurant_counts where plant_id = ${s.plantId} and day = ${day}::date`;
  if (has.length || !(await claim(sql, s.plantId, day, checkAction("nocount"), now))) return false;
  console.log(`[meals-auto] ${day}: the restaurant sent no count today; nothing posted`);
  return true;
}
