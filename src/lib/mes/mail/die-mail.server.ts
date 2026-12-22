/**
 * מבלטים חדשים מהמייל:
 * • ספק מבלטים (MAVLET, ספק כו — לפי הדומיין) — כל מספר מבלט במייל (נושא, גוף, קבצים).
 * • הזמנת לקוח — מספר מבלט ליד "מבלט" / DOT / die, או בתבנית מוכרת (DGLW6583, MY171593, DOT163005).
 * מבלט שלא קיים במחסן (ולא בהיסטוריה) — נפתח "הוזמן" (ממתין למבלט) ונפתחת משימה לאשר אותו: למנהל קדם דפוס,
 * וגם מנהל הייצור ועובדי קדם הדפוס רואים אותה. מבלט שכבר "הוזמן" ומייל של ספק מודיע שנשלח / הגיע — הערה ביומן
 * ומשימה לקלוט אותו במחסן; הסטטוס לא משתנה (במלאי — רק כשנקלט עם מיקום). מבלט במלאי — לא נוגעים.
 * לא עושה: לא פותח פקעות, לא מקשר מבלט לפקע, ולא שואל AI.
 */
import { getSql, type Sql } from "@/lib/db";
import { dieDigits, diesInMail, dotKey, dotText } from "@/lib/mes/rules/dies";
import { israelYmd } from "@/lib/mes/rules/dates";
import { domainOf } from "@/lib/mes/mail/partners.server";

/** ספקי המבלטים (דומיין השולח, גם במייל שהועבר — השולח המקורי) */
export const DIE_SUPPLIER_DOMAINS = ["supplierm.com", "mavlet2.net", "mavlet.net", "supplierz.co.il"];

export function dieSupplier(sender: string): boolean {
  const d = domainOf(sender);
  return DIE_SUPPLIER_DOMAINS.some((s) => d === s || d.endsWith(`.${s}`));
}

/**
 * מייל בשרשור עם ספק מבלטים — לא רק כשהוא השולח: גם כשהוא בנמענים (קדם דפוס כותב ל־Mavlet, לקוח עם Mavlet בעותק)
 * או בשרשור המצוטט שבגוף (מייל שהועבר / תשובה).
 */
export function dieSupplierMail(mail: { sender: string; recipients?: string[]; body?: string }): boolean {
  if (dieSupplier(mail.sender) || (mail.recipients ?? []).some(dieSupplier)) return true;
  const quoted = String(mail.body ?? "").match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? [];
  return quoted.some(dieSupplier);
}

/**
 * לקוחות שהמספרים בהזמנות שלהם נראים כמו מבלטים ואינם המבלטים שלנו (משתמש, 15.10.2026: לקוח א —
 * S072867, SB72197 בהזמנת רכש 660158 נפתחו כ"מבלט חדש"). מייל מהם — לא פותח מבלטים ולא משימות.
 */
export const NO_DIE_DOMAINS = ["custa.co.il"];

/** המייל מלקוח כזה: השולח, או השולח המקורי במייל שהועבר (שורת "מאת:" / From: בגוף) */
export function noDieMail(mail: { sender: string; body?: string }): boolean {
  const theirs = (addr: string) => { const d = domainOf(addr); return NO_DIE_DOMAINS.some((s) => d === s || d.endsWith(`.${s}`)); };
  if (theirs(mail.sender)) return true;
  for (const line of String(mail.body ?? "").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:From|מאת)\s*:.*?([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/i);
    if (m && theirs(m[1]!)) return true;
  }
  return false;
}

/** הספק מודיע שהמבלט נשלח / מוכן / הגיע */
export function arrivalNotice(text: string): boolean {
  return /נשלח|נשלחו|יצא\s+למשלוח|במשלוח|הגיע|מוכן\s+לאיסוף|מוכנים|סופק|תעודת\s+משלוח|shipped|dispatched|delivered|ready\s+for\s+pick/i.test(text);
}

export type MailDieResult = { created: string[]; noted: string[]; known: string[] };

/** המשימה בחלון המשימות (תפקיד קדם דפוס). פתוחה כבר עם אותה כותרת — לא נפתחת שוב */
async function dieTask(sql: Sql, plantId: string, title: string, description: string) {
  const open = await sql<{ id: string }>`select id from tasks where plant_id = ${plantId} and title = ${title} and status <> 'done' limit 1`;
  if (open[0]) return;
  const today = israelYmd();
  await sql`
    insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, created_by_name)
    values (${crypto.randomUUID()}, ${plantId}, ${title.slice(0, 200)}, ${description.slice(0, 2000)}, 'todo', 'high', 'prepress', ${today}::date, ${today}::date, 'מייל')
  `;
}

/** המבלט כבר מוכר: רשומה במחסן, רשימת הישנה, או פקע שבה הוא רשום */
async function knownDie(sql: Sql, plantId: string, key: string): Promise<{ id: string; status: string; dot: string } | "history" | null> {
  // אותו מבלט גם בכתיב אחר: עד 4 אותיות לפני אותן 5+ ספרות (MTA134511 = 134511) או אותה אות + 4 ספרות (LW9206 = W9206) — dieDigits
  const same = dieDigits(key) ? `^[A-Z]{0,4}${dieDigits(key)}$` : `^${key.replace(/[^A-Z0-9]/g, "")}$`;
  const rec = (await sql<{ id: string; status: string; dot: string }>`
    select id, status, dot from dies where plant_id = ${plantId} and (dot_key = ${key} or dot_key ~ ${same}) order by (dot_key = ${key}) desc limit 1
  `)[0];
  if (rec) return rec;
  const old = await sql<{ n: number }>`select count(*)::int as n from die_legacy_uses where plant_id = ${plantId} and (dot_key = ${key} or dot_key ~ ${same})`;
  if (Number(old[0]?.n)) return "history";
  const digits = key.replace(/\D/g, "");
  if (digits.length >= 4) {
    const jobs = await sql<{ center_traits: string | null; description: string | null }>`
      select center_traits, description from orders where plant_id = ${plantId} and not aux
        and (center_traits ilike ${`%${digits}%`} or description ilike ${`%${digits}%`}) limit 50
    `;
    if (jobs.some((j) => diesInMail(`${j.center_traits ?? ""}\n${j.description ?? ""}`, false).some((d) => dotKey(d) === key))) return "history";
  }
  return null;
}

/**
 * המבלטים שבמייל → "ממתין למבלט" + משימה. kind: supplier (ספק מבלטים) / customer (הזמנת לקוח).
 * texts — טקסט הקבצים (PDF) והשורות שנקראו.
 */
export async function noteMailDies(
  plantId: string,
  mail: { sender: string; subject: string; body: string; texts?: string[]; files?: string[] },
  kind: "supplier" | "customer",
): Promise<MailDieResult> {
  // הזמנה של לקוח שהמספרים שלו אינם מבלטים שלנו (לקוח א) — לא נוגעים במחסן המבלטים
  if (kind === "customer" && noDieMail(mail)) return { created: [], noted: [], known: [] };
  const sql = await getSql();
  // גם שמות הקבצים: "DOT167178-T_v2.pdf", "W9914 1-1.pdf", "x2975-A4.pdf"
  const all = [mail.subject, mail.body, ...(mail.files ?? []), ...(mail.texts ?? [])].join("\n");
  const found = diesInMail(all, kind === "supplier");
  // קובץ שנקרא בשם המבלט בלבד ("158148_gold.pdf" — "דוגמה קודמת + מבלט"): 6 ספרות בתחילת השם, במייל של מבלטים
  if (kind === "supplier" || /מבלט/.test(all)) {
    const known = new Set(found.map(dotKey));
    for (const name of mail.files ?? []) {
      const n = /^(\d{6})(?:[_\-\s.]|$)/.exec(name.trim())?.[1];
      if (n && !known.has(dotKey(n))) {
        known.add(dotKey(n));
        found.push(n);
      }
    }
  }
  const out: MailDieResult = { created: [], noted: [], known: [] };
  const from = kind === "supplier" ? `הספק ${mail.sender}` : `הזמנת לקוח (${mail.sender})`;
  for (const dot of found) {
    const key = dotKey(dot);
    if (!key) continue;
    const known = await knownDie(sql, plantId, key);
    if (known === "history") {
      out.known.push(dot);
      continue;
    }
    if (known && known.status !== "ordered") {
      out.known.push(known.dot);
      continue;
    }
    if (known) {
      // כבר הוזמן: ספק מודיע שנשלח / הגיע — הערה ומשימה לקלוט; הסטטוס נשאר
      if (kind === "supplier" && arrivalNotice(all)) {
        await sql`insert into die_events (id, plant_id, die_id, kind, note) values (${crypto.randomUUID()}, ${plantId}, ${known.id}, 'mail', ${`${from}: ${mail.subject}`.slice(0, 500)})`;
        await dieTask(sql, plantId, `מבלט ${dotText(known.dot)} — הספק מודיע שנשלח / הגיע: לקלוט במחסן עם מיקום`, `${from}\nנושא: ${mail.subject}\n\nקליטה: מחסן מבלטים → ממתין למבלט → "קליטה במחסן".`);
        out.noted.push(known.dot);
      } else out.known.push(known.dot);
      continue;
    }
    const id = crypto.randomUUID();
    const added = await sql<{ id: string }>`
      insert into dies (id, plant_id, dot, dot_key, status, note) values (${id}, ${plantId}, ${dot}, ${key}, 'ordered', ${`זוהה במייל: ${mail.subject}`.slice(0, 300)})
      on conflict (plant_id, dot_key) do nothing returning id
    `;
    if (!added[0]) continue;
    await sql`insert into die_events (id, plant_id, die_id, kind, note) values (${crypto.randomUUID()}, ${plantId}, ${id}, 'mail', ${`נפתח ממייל — ${from}: ${mail.subject}`.slice(0, 500)})`;
    await dieTask(
      sql,
      plantId,
      `מבלט חדש ${dotText(dot)} — לאשר (זוהה במייל)`,
      `${from}\nנושא: ${mail.subject}\n\nהמבלט נרשם "הוזמן" ומופיע במחסן המבלטים → ממתין למבלט. לאשר שזה מבלט שלנו; כשהוא מגיע — "קליטה במחסן" עם מיקום. לא שלנו — "הסרה".`,
    );
    out.created.push(dot);
  }
  return out;
}

/** משפט ליומן המיילים */
export function mailDieSummary(r: MailDieResult): string {
  const parts = [
    r.created.length ? `מבלטים חדשים לאישור: ${r.created.map(dotText).join(", ")}` : "",
    r.noted.length ? `הספק מודיע שנשלח/הגיע: ${r.noted.map(dotText).join(", ")}` : "",
  ].filter(Boolean);
  return parts.join(" · ");
}
