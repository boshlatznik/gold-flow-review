/**
 * כללים מתיקונים של המשרד, צד השרת (קליטה שלומדת שלב B; docs/specs/intake-learning-build.md סעיף 4). הכללים עצמם: rules/intake-rules.ts.
 *
 * • applyLearned — אחרי הקריאה ולפני שההצעה נכתבת: הכללים של הלקוח (שאילתה אחת, במטמון קצר) על הקריאה. בלי מודל.
 * • learnFromSave — אחרי שההזמנה נשמרה ויומן המקור נכתב: פגיעה / החטאה לכל שדה שכלל קבע, וכלל חדש בניסיון מכל תיקון.
 *   שלוש פגיעות בלי החטאה → מבוסס (on). החטאה של כלל בניסיון מורידה אותו מיד; של כלל מבוסס: ראשונה מסמנת, שנייה מכבה ופותחת משימה אחת.
 * • learnedExamples — התיקונים האחרונים של הפורמט, כדוגמה בהנחיה של המודל בקריאה הבאה (עד שתי הזמנות, רק השדות שתוקנו).
 *
 * המצב של המפעל (plants.intake_rules_mode): off — כלום, כמו היום. shadow — לומד ורושם מה היה משתנה, הקריאה לא משתנה. on — חל.
 * שום פונקציה כאן לא זורקת אל הקריאה או אל השמירה: כשל (גם טבלה שעוד לא קיימת, לפני מיגרציה 0310) נרשם ב־console והכול ממשיך כמו היום.
 * כל שאילתה לפי plant_id.
 */
import { getSql, type Sql } from "@/lib/db";
import type { Member } from "@/lib/mes/api/core";
import type { PulledOrder } from "@/lib/mes/po-read";
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import { cacheByKey } from "@/lib/mes/rules/cache-by-key";
import { israelYmd } from "@/lib/mes/rules/dates";
import {
  applyRules, isRuleField, replayBreaks, ruleAllowed, ruleFromCorrection, ruleKey, sameRule, withoutRules,
  type IntakeRule, type PastOrder, type RuleField, type RuleKind, type RulesMode, type RuleState,
} from "@/lib/mes/rules/intake-rules";
import { auditFields, type SavedOrder } from "@/lib/mes/rules/order-audit";
import { addWorkdays } from "@/lib/mes/rules/tasks";

/** כמה שמירות בלי שינוי הופכות כלל בניסיון למבוסס */
export const HITS_TO_ESTABLISH = 3;
/** כמה החטאות מכבות כלל מבוסס */
export const MISSES_TO_OFF = 2;
const BY = "המערכת";

const text = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();
const loose = (v: unknown) => text(v).toLowerCase().replace(/\s+/g, "");
const modeOf = (v: unknown): RulesMode => (v === "on" || v === "shadow" ? v : "off");
/** כשל נרשם ולא נזרק. טבלה / עמודה שעוד לא קיימת (לפני מיגרציה 0310) היא לא כשל: שקט, כמו מצב כבוי */
const fail = (what: string, error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  if (!/intake_rule(s|_events|s_mode)\b.*does not exist|does not exist.*intake_rule/.test(message)) console.error(`intake rules: ${what} failed: ${message}`);
};

type RuleRow = { id: string; customer: string; format_key: string; field: string; kind: string; pattern: string; value: string; state: string; hits: number; misses: number; pinned: boolean };
const ruleOf = (r: RuleRow): IntakeRule => ({
  id: r.id, customer: r.customer, formatKey: r.format_key, field: r.field, kind: r.kind as RuleKind, pattern: r.pattern, value: r.value,
  state: r.state as RuleState, hits: Number(r.hits), misses: Number(r.misses), pinned: Boolean(r.pinned),
});

type Loaded = { mode: RulesMode; rules: IntakeRule[] };
const KEY_SEP = "\u0000";
/** המצב של המפעל והכללים החיים של לקוח אחד, בשאילתה אחת. 60 שניות בזיכרון של מופע השרת */
async function load(key: string): Promise<Loaded> {
  const [plantId = "", customer = ""] = key.split(KEY_SEP);
  const sql = await getSql();
  const rows = await sql<Partial<RuleRow> & { mode: string }>`
    select p.intake_rules_mode as mode, r.id, r.customer, r.format_key, r.field, r.kind, r.pattern, r.value, r.state, r.hits, r.misses, r.pinned
    from plants p
    left join intake_rules r on r.plant_id = p.id and r.customer = ${customer} and r.state in ('trial', 'on')
    where p.id = ${plantId}
    order by r.created_at desc
  `;
  return { mode: modeOf(rows[0]?.mode), rules: rows.filter((r) => r.id).map((r) => ruleOf(r as RuleRow)) };
}
let cached = cacheByKey(load, 60_000, { max: 300 });
/** אחרי כל שינוי בכללים או במצב: הקריאה הבאה רואה אותו מיד (במופע הזה; מופע אחר — תוך דקה) */
export function forgetRules() {
  cached = cacheByKey(load, 60_000, { max: 300 });
}

/**
 * הכללים של הלקוח על קריאה אחת, אחרי הקריאה ולפני שההצעה נכתבת. off / אין לקוח / אין כללים / כשל — הקריאה חוזרת כמו שהיא.
 * shadow — רק נרשם על הקריאה מה היה משתנה.
 */
export async function applyLearned(plantId: string, order: PulledOrder | null): Promise<PulledOrder | null> {
  try {
    const customer = text(order?.customer);
    if (!order || !customer) return order;
    const got = await cached(`${plantId}${KEY_SEP}${customer}`);
    if (!got || got.mode === "off" || !got.rules.length) return order;
    return applyRules(order, got.rules, { shadow: got.mode === "shadow" });
  } catch (error) {
    fail("apply", error);
    return order;
  }
}

/** הטיוטות של מייל אחד (mailOrders): כל אחת עם הכללים של הלקוח שלה */
export async function applyLearnedToDrafts<T extends { order: PulledOrder | null }>(plantId: string, drafts: T[]): Promise<T[]> {
  const out: T[] = [];
  for (const d of drafts) out.push({ ...d, order: await applyLearned(plantId, d.order) });
  return out;
}

export async function rulesMode(plantId: string): Promise<RulesMode> {
  try {
    const sql = await getSql();
    return modeOf((await sql<{ mode: string }>`select intake_rules_mode as mode from plants where id = ${plantId}`)[0]?.mode);
  } catch {
    // לפני מיגרציה 0310
    return "off";
  }
}

export async function setRulesMode(plantId: string, mode: RulesMode): Promise<RulesMode> {
  const sql = await getSql();
  await sql`update plants set intake_rules_mode = ${mode} where id = ${plantId}`;
  forgetRules();
  return mode;
}

async function event(sql: Sql, plantId: string, ruleId: string, name: string, detail: string, orderCode: string, by: string) {
  await sql`insert into intake_rule_events (id, plant_id, rule_id, event, detail, order_code, by_name) values (${crypto.randomUUID()}, ${plantId}, ${ruleId}, ${name}, ${detail.slice(0, 400)}, ${orderCode}, ${by})`;
}

const FIELD_HE: Record<string, string> = { orderNo: "מספר הזמנה", customerPo: "הזמנת הלקוח", reference: "אסמכתה", dueDate: "מועד אספקה" };

/** כלל מבוסס שהחטיא פעמיים וכבה: משימה אחת למנהל האדמיניסטרציה */
async function offTask(sql: Sql, plantId: string, rule: IntakeRule) {
  try {
    const due = addWorkdays(israelYmd(), 0, isBusinessDay);
    await sql`
      insert into tasks (id, plant_id, title, description, admin_note, status, priority, assignee_role, start_date, due_date, created_by, created_by_name)
      values (${`intake-rule-${rule.id}`}, ${plantId}, ${`כלל קליטה כבה: ${rule.customer} · ${FIELD_HE[rule.field] ?? rule.field}`.slice(0, 200)},
        ${`הכלל תוקן פעמיים בשמירה ולכן כבה לבד. בודקים אותו בניהול ← תיבת ההזמנות ← דיוק הקריאה: מדליקים מחדש, מתקנים את הערך או משאירים כבוי.`},
        '', 'todo', 'normal', 'admin', ${due}::date, ${due}::date, '', ${BY})
      on conflict (id) do nothing
    `;
  } catch (error) {
    fail("task", error);
  }
}

/** שורות הראש ביומן של ההזמנות הקודמות של הלקוח והפורמט (לבדיקה לאחור), בלי ההזמנה שנשמרה עכשיו */
async function pastOrders(sql: Sql, plantId: string, customer: string, formatKey: string, exceptCode: string): Promise<PastOrder[]> {
  const rows = await sql<{ order_code: string; field: string; outcome: string; read_value: string; saved_value: string }>`
    select a.order_code, a.field, a.outcome, a.read_value, a.saved_value
    from order_field_audit a
    where a.plant_id = ${plantId} and a.line_no = 0 and coalesce(a.format_key, '') = ${formatKey} and a.order_code <> ${exceptCode}
      and a.created_at > now() - interval '180 days'
      and a.order_code in (select x.order_code from orders x where x.plant_id = ${plantId} and x.customer = ${customer})
    order by a.created_at desc
    limit 700
  `;
  const by = new Map<string, PastOrder>();
  for (const r of rows) {
    const o = by.get(r.order_code) ?? {};
    o[r.field] = { outcome: r.outcome, read: r.read_value, saved: r.saved_value };
    by.set(r.order_code, o);
  }
  return [...by.values()];
}

function savedValue(saved: SavedOrder, field: RuleField): string {
  if (field === "orderNo") return text(saved.orderNo);
  if (field === "dueDate") return text(saved.due).slice(0, 10);
  return text(saved.spec[field]);
}

/**
 * אחרי שהזמנה נשמרה ממסמך. read — הקריאה שנשמרה עם ההצעה (אחרי הכללים, עם learned). לא זורק ולא מחזיר כלום שהשמירה תלויה בו.
 * מחזיר מה נעשה (לבדיקות): כללים שנוצרו, פגיעות והחטאות.
 */
export async function learnFromSave(
  member: Pick<Member, "plantId" | "displayName" | "trial">,
  read: PulledOrder,
  saved: SavedOrder,
  order: { orderCode: string },
  days: Date[],
): Promise<{ created: number; proposed: number; hits: number; misses: number }> {
  const done = { created: 0, proposed: 0, hits: 0, misses: 0 };
  try {
    const customer = text(saved.customer);
    if (member.trial || !customer) return done;
    const plantId = member.plantId;
    if ((await rulesMode(plantId)) === "off") return done;
    const sql = await getSql();
    const formatKey = read.readBy?.formatKey ?? "";
    const rules = (
      await sql<RuleRow>`
        select id, customer, format_key, field, kind, pattern, value, state, hits, misses, pinned from intake_rules
        where plant_id = ${plantId} and customer = ${customer} and format_key = ${formatKey} and state in ('trial', 'on', 'proposed')
      `
    ).map(ruleOf);
    const byId = new Map(rules.map((r) => [r.id, r]));
    let changed = false;

    // 1. כל שדה שכלל קבע (או היה קובע, בצל): נשמר כמו שהכלל אמר — פגיעה; אחרת החטאה
    for (const m of read.learned ?? []) {
      const rule = byId.get(m.ruleId);
      if (!rule || (rule.state !== "trial" && rule.state !== "on") || !isRuleField(m.field)) continue;
      changed = true;
      if (loose(savedValue(saved, m.field)) === loose(m.value)) {
        done.hits += 1;
        rule.hits += 1;
        const established = rule.state === "trial" && rule.hits >= HITS_TO_ESTABLISH && rule.misses === 0;
        if (established) rule.state = "on";
        await sql`update intake_rules set hits = ${rule.hits}, state = ${rule.state}, updated_at = now() where id = ${rule.id} and plant_id = ${plantId}`;
        await event(sql, plantId, rule.id, "hit", m.shadow ? "בצל: נשמר כמו שהכלל היה שם" : "", order.orderCode, member.displayName);
        if (established) await event(sql, plantId, rule.id, "established", `${HITS_TO_ESTABLISH} שמירות בלי שינוי`, order.orderCode, BY);
        continue;
      }
      done.misses += 1;
      rule.misses += 1;
      const detail = `הכלל: ${m.value} · נשמר: ${savedValue(saved, m.field) || "ריק"}`;
      if (rule.state === "trial") {
        rule.state = "off";
        await sql`update intake_rules set misses = ${rule.misses}, state = 'off', updated_at = now() where id = ${rule.id} and plant_id = ${plantId}`;
        await event(sql, plantId, rule.id, "dropped", detail, order.orderCode, member.displayName);
      } else if (rule.misses >= MISSES_TO_OFF && !rule.pinned) {
        rule.state = "off";
        await sql`update intake_rules set misses = ${rule.misses}, state = 'off', updated_at = now() where id = ${rule.id} and plant_id = ${plantId}`;
        await event(sql, plantId, rule.id, "off", detail, order.orderCode, BY);
        await offTask(sql, plantId, rule);
      } else {
        await sql`update intake_rules set misses = ${rule.misses}, updated_at = now() where id = ${rule.id} and plant_id = ${plantId}`;
        await event(sql, plantId, rule.id, "flagged", detail, order.orderCode, member.displayName);
      }
    }

    // 2. כל תיקון של המשרד מול מה שהקורא נתן (לפני הכללים) הוא כלל בניסיון
    const original = withoutRules(read);
    const corrections = auditFields(original, saved, days).filter((r) => r.lineNo === 0 && isRuleField(r.field) && (r.outcome === "changed" || r.outcome === "filled"));
    let past: PastOrder[] | null = null;
    for (const row of corrections) {
      const shape = ruleFromCorrection(original, row.field, savedValue(saved, row.field as RuleField));
      if (!shape || !ruleAllowed(shape.field, shape.kind)) continue;
      const key = ruleKey(shape);
      const sameKey = rules.filter((r) => r.field === shape.field && ruleKey(r) === key);
      const live = sameKey.filter((r) => r.state === "trial" || r.state === "on");
      // הכלל כבר אומר את זה, או שכלל מבוסס מחזיק את השדה (ההחטאות שלו מכריעות)
      if (live.some((r) => sameRule(r, shape)) || live.some((r) => r.state === "on")) continue;
      for (const old of live) {
        old.state = "off";
        await sql`update intake_rules set state = 'off', updated_at = now() where id = ${old.id} and plant_id = ${plantId}`;
        await event(sql, plantId, old.id, "dropped", "תיקון חדש החליף אותו", order.orderCode, member.displayName);
      }
      const waiting = sameKey.filter((r) => r.state === "proposed");
      const seenBefore = waiting.find((r) => sameRule(r, shape));
      let state: "trial" | "proposed" = "trial";
      let note = "";
      // תאריך אחד לא מוכיח כלום: רק מההפרש הזהה השני
      if (shape.kind === "date-offset" && !seenBefore) {
        state = "proposed";
        note = "הפרש תאריך שנראה פעם אחת";
      }
      if (state === "trial") {
        past ??= await pastOrders(sql, plantId, customer, formatKey, order.orderCode).catch(() => []);
        const breaks = replayBreaks(shape, past);
        if (breaks) {
          state = "proposed";
          note = `בבדיקה לאחור היה משנה ${breaks} קריאות שהיו נכונות`;
        }
      }
      for (const old of waiting.filter((r) => r !== seenBefore || state === "proposed")) {
        old.state = "rejected";
        await sql`delete from intake_rules where id = ${old.id} and plant_id = ${plantId} and state = 'proposed'`;
      }
      const evidence = JSON.stringify({ orderCode: order.orderCode, read: row.read, saved: row.saved, at: new Date().toISOString() });
      let id = seenBefore && state === "trial" ? seenBefore.id : "";
      if (id) {
        seenBefore!.state = "trial";
        await sql`update intake_rules set state = 'trial', note = '', evidence = ${evidence}, updated_at = now() where id = ${id} and plant_id = ${plantId}`;
      } else {
        id = crypto.randomUUID();
        await sql`
          insert into intake_rules (id, plant_id, customer, format_key, field, kind, pattern, value, state, author, evidence, note)
          values (${id}, ${plantId}, ${customer}, ${formatKey}, ${shape.field}, ${shape.kind}, ${shape.pattern}, ${shape.value}, ${state}, 'system', ${evidence}, ${note})
        `;
        rules.push({ id, customer, formatKey, ...shape, state, hits: 0, misses: 0, pinned: false });
      }
      await event(sql, plantId, id, state === "trial" ? "created" : "proposed", note || `מתיקון אחד: ${row.read || "ריק"} → ${row.saved}`, order.orderCode, member.displayName);
      if (state === "trial") done.created += 1;
      else done.proposed += 1;
      changed = true;
    }
    if (changed) forgetRules();
  } catch (error) {
    fail("learn", error);
  }
  return done;
}

/* ───────────── המסך: רשימה ופעולות של אדם ───────────── */

export type RuleCard = IntakeRule & { note: string; author: string; updatedAt: string };
export type RulesView = { mode: RulesMode; rules: RuleCard[]; more: number };

const STATE_ORDER = "case state when 'trial' then 0 when 'proposed' then 1 when 'on' then 2 when 'off' then 3 else 4 end";

/** כל הכללים של המפעל, מה שדורש עין קודם (ניסיון, מוצעים), עם גבול. לפני המיגרציה: רשימה ריקה, מצב כבוי */
export async function listRules(plantId: string, limit = 10): Promise<RulesView> {
  try {
    const sql = await getSql();
    const take = Math.min(Math.max(Math.round(limit) || 10, 1), 200);
    const rows = await sql.query<RuleRow & { note: string; author: string; updated_at: string; total: number }>(
      `select id, customer, format_key, field, kind, pattern, value, state, hits, misses, pinned, note, author, updated_at::text as updated_at, count(*) over ()::int as total
       from intake_rules where plant_id = $1 order by ${STATE_ORDER}, misses desc, updated_at desc limit $2`,
      [plantId, take],
    );
    return { mode: await rulesMode(plantId), rules: rows.map((r) => ({ ...ruleOf(r), note: r.note, author: r.author, updatedAt: r.updated_at })), more: Math.max(Number(rows[0]?.total ?? 0) - rows.length, 0) };
  } catch {
    return { mode: "off", rules: [], more: 0 };
  }
}

export type RuleAction = "off" | "on" | "pin" | "unpin" | "reject" | "edit";

/** פעולה של בעלים / מנהל אדמיניסטרציה על כלל של המפעל שלו. edit — ערך חדש (גרסה חדשה, המונים מתאפסים). מחזיר false כשהכלל לא נמצא */
export async function actOnRule(plantId: string, id: string, action: RuleAction, by: string, value = ""): Promise<boolean> {
  const sql = await getSql();
  const rule = (await sql<RuleRow>`select id, customer, format_key, field, kind, pattern, value, state, hits, misses, pinned from intake_rules where id = ${id} and plant_id = ${plantId}`)[0];
  if (!rule) return false;
  if (!ruleAllowed(rule.field, rule.kind)) throw new Error("השדה הזה לא נקבע על ידי כלל");
  if (action === "edit") {
    const next = text(value).slice(0, 300);
    if (!next || rule.kind === "source") throw new Error("אין ערך לעריכה בכלל הזה");
    if (rule.kind === "date-offset" && (!/^-?\d{1,2}$/.test(next) || Number(next) === 0)) throw new Error("הפרש בימי עבודה: מספר שלם שאינו אפס");
    await sql`update intake_rules set value = ${next}, version = version + 1, hits = 0, misses = 0, author = ${by}, updated_at = now() where id = ${id} and plant_id = ${plantId}`;
    await event(sql, plantId, id, "edited", `${rule.value} → ${next}`, "", by);
  } else if (action === "pin" || action === "on") {
    await sql`update intake_rules set state = 'on', pinned = ${action === "pin" ? true : rule.pinned}, misses = 0, note = '', updated_at = now() where id = ${id} and plant_id = ${plantId}`;
    await event(sql, plantId, id, action === "pin" ? "pinned" : "on", "", "", by);
  } else if (action === "unpin") {
    await sql`update intake_rules set pinned = false, updated_at = now() where id = ${id} and plant_id = ${plantId}`;
    await event(sql, plantId, id, "unpinned", "", "", by);
  } else {
    const state = action === "reject" ? "rejected" : "off";
    await sql`update intake_rules set state = ${state}, pinned = false, updated_at = now() where id = ${id} and plant_id = ${plantId}`;
    await event(sql, plantId, id, state, "", "", by);
  }
  forgetRules();
  return true;
}

/* ───────────── הקורא לומד גם: דוגמה בהנחיה ───────────── */

const EXAMPLE_FIELDS = ["orderNo", "customerPo", "reference", "requestedDate", "dueDate"];
const FIELD_EN: Record<string, string> = { orderNo: "orderNo", customerPo: "customerPo", reference: "reference", requestedDate: "requested delivery date", dueDate: "delivery date" };

/**
 * התיקונים של שתי ההזמנות האחרונות של הפורמט הזה (רק שדות הראש שתוקנו; בלי כמויות ומחירים), כטקסט להנחיה של המודל.
 * "" — המצב אינו on, אין מפתח, אין תיקונים, או כשל. בלי קריאה נוספת למודל: הטקסט מצטרף לקריאה שכבר יוצאת.
 */
export async function learnedExamples(plantId: string, formatKey: string): Promise<string> {
  try {
    if (!formatKey || (await rulesMode(plantId)) !== "on") return "";
    const sql = await getSql();
    const rows = await sql<{ order_code: string; field: string; read_value: string; saved_value: string }>`
      with latest as (
        select a.order_code, max(a.created_at) as at
        from order_field_audit a
        where a.plant_id = ${plantId} and a.format_key = ${formatKey} and a.line_no = 0 and a.outcome in ('changed', 'filled')
          and a.field in (select jsonb_array_elements_text(${JSON.stringify(EXAMPLE_FIELDS)}::jsonb)) and a.reader not like 'rule:%'
        group by a.order_code
        order by max(a.created_at) desc
        limit 2
      )
      select a.order_code, a.field, a.read_value, a.saved_value
      from order_field_audit a join latest l on l.order_code = a.order_code
      where a.plant_id = ${plantId} and a.line_no = 0 and a.outcome in ('changed', 'filled')
        and a.field in (select jsonb_array_elements_text(${JSON.stringify(EXAMPLE_FIELDS)}::jsonb)) and a.reader not like 'rule:%'
      order by l.at desc, a.field
    `;
    if (!rows.length) return "";
    const lines: string[] = [];
    let last = "";
    let n = 0;
    for (const r of rows) {
      if (r.order_code !== last) {
        last = r.order_code;
        n += 1;
        lines.push(`Earlier order ${n} of this sender:`);
      }
      lines.push(`- ${FIELD_EN[r.field] ?? r.field}: you read ${r.read_value ? JSON.stringify(r.read_value.slice(0, 120)) : "nothing"}; the correct value was ${JSON.stringify(r.saved_value.slice(0, 120))}`);
    }
    return [
      "Corrections our office made on earlier orders in this same document format. They show where each value is found in this layout. Read the values of THIS document; never copy a value from the examples.",
      ...lines,
    ].join("\n");
  } catch (error) {
    fail("examples", error);
    return "";
  }
}
