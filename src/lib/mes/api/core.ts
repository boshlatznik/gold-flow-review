/**
 * יסודות משותפים לכל פעולות השרת.
 *
 * • MesError: שגיאה שההודעה שלה מוצגת למשתמש כמו שהיא (בעברית). כל שגיאה אחרת מוחלפת בהודעה כללית ונרשמת ללוג.
 * • settle / ok / fail: עוטפים כל פעולת שרת ומחזירים תמיד { ok, data } או { ok: false, error }. המסכים לא צריכים try/catch.
 * • str / num / obj: ניקוי קלט מהדפדפן. str חותך אורך, num מחזיר מספר שלם לא שלילי, obj מחזיר אובייקט ריק לקלט לא תקין.
 * • loadMember / requireMember / requireManager: מי המשתמש, באיזה מפעל, ואילו מכונות מותרות לו. מנהל רואה הכל, עובד רק מכונות ששויכו לו.
 *   הפרופיל כולל גם את שלבי הייצור של המפעל (stages פעילים, stageNames כולם).
 * • formatOrderCode: מספר הזמנה פנימי בפורמט YY/00001. הסדרה מתחילה מחדש בכל שנה.
 * • specSummary: שורת סיכום קצרה של מפרט ההזמנה (חומר, צבעים, לכה, שטאנץ, הדבקה, אריזה) לשדה 'פרטים'.
 * • strMap / parseAfter / parseCenterTraits: קריאה בטוחה של JSON שנשמר במסד.
 *
 * לא עושה: אין כאן פעולה עסקית — רק יסודות שכל מודול משתמש בהם.
 */
import { rlsSwitch, setScopePlant } from "@/lib/db-scope";
import { dbSource, getSql, type Sql } from "@/lib/db";
import { cacheByKey } from "@/lib/mes/rules/cache-by-key";
import { isCenterId, type MachineRef, type OrderSpec, type Profile } from "@/lib/mes/catalog";
import { isBadDateError } from "@/lib/mes/rules/dates";
import { localeOf } from "@/lib/mes/rules/plant-locale";
import { hasRole, rolesOf, type ManagerRole } from "@/lib/mes/rules/roles";
import { activeCenters, plantStages } from "@/lib/mes/plant-stages";
import { trialLocked } from "@/lib/auth/trial-user";
import { moduleDef, type ModuleId } from "@/modules/registry";
import { moduleActive, plantModules, platformModule } from "@/lib/platform/module-registry";

export class MesError extends Error {}

type Ok<T> = { ok: true; data: T };

type Err = { ok: false; error: string };

export type Result<T> = Ok<T> | Err;

function ok<T>(data: T): Ok<T> {
  return { ok: true, data };
}

function fail(error: string): Err {
  return { ok: false, error };
}

/**
 * עוטף כל פעולת שרת: MesError מגיע למסך כמו שהוא, וכל תקלה אחרת נרשמת ביומן ומוצגת כהודעה כללית.
 * fallback: ההודעה הכללית של המודול (למשל "לא הצלחתי להפיק מדבקות").
 */
export async function settle<T>(fn: () => Promise<T>, fallback = "לא הצלחתי להשלים את הפעולה"): Promise<Result<T>> {
  try {
    return ok(await fn());
  } catch (e) {
    if (e instanceof MesError) return fail(e.message);
    // תאריך שהמסד סירב לו (2026-02-30): קלט שגוי של אדם, לא תקלה. הודעה ברורה, בלי דיווח ל־Sentry
    if (isBadDateError(e)) return fail("התאריך לא תקין — בדקו את התאריך ונסו שוב");
    console.error(e);
    // דיווח תקלות (Sentry) — רק כשמוגדר; לא זורק
    await import("@/lib/error-report/report.server").then((m) => m.reportServerError(e)).catch(() => {});
    return fail(fallback);
  }
}

export function parseAfter(raw: string): string[] {
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is string => typeof item === "string" && isCenterId(item));
  } catch {
    return [];
  }
}

export function str(v: unknown, max = 160): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

export function num(v: unknown, fallback = 0): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.round(n));
}

export function obj(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
}

export type Member = Profile;

/**
 * The home plant (אות הזהב): the first regular (not trial) plant of the install, opened before plant signup closed (seed.ts bootstrap).
 * What belongs to the whole install, not to one plant (the nightly database backups and their restore, the shared WhatsApp relay, the trial
 * leads board) is the home plant's only: a second plant in the same database never sees or drives it (multi-plant push, 8.12.2026).
 */
export async function homePlantId(sql?: Sql): Promise<string> {
  const db = sql ?? (await getSql());
  const row = await db<{ id: string }>`
    select p.id from plants p where not exists (select 1 from trial_plants t where t.plant_id = p.id) order by p.created_at, p.id limit 1
  `;
  return row[0]?.id ?? "";
}

/** מפעל הבית, פעם אחת לתהליך (לא משתנה). ריק (אין עדיין מפעל) — לא נשמר */
const homeRef = globalThis as typeof globalThis & { __gfHomePlant__?: string };
async function homeOnce(): Promise<string> {
  if (homeRef.__gfHomePlant__) return homeRef.__gfHomePlant__;
  const id = await homePlantId();
  if (id) homeRef.__gfHomePlant__ = id;
  return id;
}

async function machinesFor(
  plantId: string,
  userId: string,
  role: "manager" | "operator",
  /** ספק: רק המכונות שסומנו שלו, גם אם שויכה לו בטעות מכונה של המפעל */
  partnerId = "",
): Promise<MachineRef[]> {
  const sql = await getSql();
  const rows =
    role === "manager"
      ? await sql<{ id: string; name: string; center_id: string }>`
          select id, name, center_id from machines
          where plant_id = ${plantId} and active = true
          order by name
        `
      : await sql<{ id: string; name: string; center_id: string }>`
          select m.id, m.name, m.center_id
          from machines m
          join machine_grants g on g.machine_id = m.id
          where m.plant_id = ${plantId} and m.active = true and g.user_id = ${userId} and (${partnerId} = '' or m.partner_id = ${partnerId})
          order by m.name
        `;
  return rows.map((r) => ({ id: r.id, name: r.name, centerId: r.center_id }));
}

export async function loadMember(userId: string): Promise<Member | null> {
  const sql = await getSql();
  const rows = await sql<{
    user_id: string;
    plant_id: string;
    plant_name: string;
    display_name: string;
    role: "manager" | "operator";
    roles: string;
    lang: string;
    email: string;
    trial_locks_at: string | Date | null;
    trial_readings: number | null;
    trial_limit: number | null;
    sales_agent: boolean | null;
    hash_agent_no: number | null;
    partner_id: string | null;
    partner_name: string | null;
    modules: string[] | null;
    modules_off: string[] | null;
    grants: string[] | null;
    country: string | null;
    vat_rate: string | number | null;
    currency: string | null;
    time_zone: string | null;
    date_format: string | null;
    punch_source: string | null;
    login_allowed: boolean | null;
    login_changed_at: string | Date | null;
    clock_exempt: boolean | null;
    login_needs_punch: boolean | null;
  }>`
    select m.user_id, m.plant_id, p.name as plant_name, m.display_name, m.role, m.roles, m.lang, u.email, m.punch_source,
           m.login_allowed, m.login_changed_at, m.clock_exempt,
           (select s.login_needs_punch from attendance_settings s where s.plant_id = m.plant_id) as login_needs_punch,
           p.country, p.vat_rate, p.currency, p.time_zone,
           -- פורמט התאריך (מיגרציה 0378). דרך to_jsonb, כדי שהקריאה לא תיפול לפני שהמיגרציה רצה (אז: לפי המדינה)
           to_jsonb(p) ->> 'date_format' as date_format,
           t.locks_at as trial_locks_at, t.readings as trial_readings, t.reading_limit as trial_limit,
           m.sales_agent, m.hash_agent_no, m.partner_id, part.name as partner_name,
           array(
             select pm.module_id from plant_modules pm where pm.plant_id = m.plant_id and pm.enabled
             -- מודול המערכת הישנה לפני מיגרציה 0311 (ראו plantHasModule למטה): אין שורה + יש סנכרון + לא מפעל ניסיון = דולק
             union select 'legacy' where t.plant_id is null
               and exists (select 1 from legacy_sync ls where ls.plant_id = m.plant_id)
               and not exists (select 1 from plant_modules pl where pl.plant_id = m.plant_id and pl.module_id = 'legacy')
             order by 1
           ) as modules,
           -- מודול שכבה הבעלים: מודול שדולק כברירת מחדל (registry defaultOn) נשאר כבוי רק בשורה כזו
           array(select pm.module_id from plant_modules pm where pm.plant_id = m.plant_id and not pm.enabled order by 1) as modules_off,
           array(select g.grant_id from member_grants g where g.plant_id = m.plant_id and g.user_id = m.user_id order by g.grant_id) as grants
    from members m
    join plants p on p.id = m.plant_id
    join "user" u on u.id = m.user_id
    left join trial_plants t on t.plant_id = m.plant_id
    left join partners part on part.id = m.partner_id and part.plant_id = m.plant_id
    where m.user_id = ${userId}
  `;
  const r = rows[0];
  if (!r) return null;
  // ספק: תמיד עובד, אף פעם לא מנהל — גם אם שורה במסד אומרת אחרת
  const partnerId = r.partner_id ?? "";
  if (partnerId) r.role = "operator";
  // בכל קריאה לשרת: המכונות והשלבים לא תלויים זה בזה, אז במקביל (ביצועים, בעלים 7.11)
  const [machines, stages] = await Promise.all([machinesFor(r.plant_id, r.user_id, r.role, partnerId), plantStages(r.plant_id)]);
  const locksAt = r.trial_locks_at ? new Date(r.trial_locks_at) : null;
  return {
    userId: r.user_id,
    plantId: r.plant_id,
    plantName: r.plant_name,
    displayName: r.display_name,
    role: r.role,
    roles: r.role === "manager" ? rolesOf(r.roles) : [],
    lang: r.lang || "he",
    email: r.email,
    machines,
    stages: activeCenters(stages),
    stageNames: stages.map((s) => ({ id: s.id, name: s.name })),
    salesAgent: Boolean(r.sales_agent),
    hashAgentNo: r.hash_agent_no == null ? null : Number(r.hash_agent_no),
    trial: locksAt
      ? { locksAt: locksAt.toISOString(), locked: trialLocked(locksAt), readings: Number(r.trial_readings) || 0, limit: Number(r.trial_limit) || 0 }
      : null,
    partnerId,
    partnerName: partnerId ? r.partner_name || "ספק" : "",
    // ספק חיצוני לא מקבל מודולים: המסכים שלו קבועים (PARTNER_SCREENS)
    // מודולים: המפעל. ספק חיצוני מקבל אותם רק דרך הרשאה אישית (grants) — אז הוא רואה רק את מסכי ההרשאה
    // הסט הפעיל (src/lib/platform/module-registry.ts): מודול דולק שכל המודולים שהוא דורש פעילים, ומתגי הניסיון כמו שהם
    modules: plantModules(r.modules ?? [], r.modules_off ?? []),
    modulesOff: r.modules_off ?? [],
    grants: r.grants ?? [],
    // מדינה, מע״מ, מטבע ואזור זמן של המפעל (מיגרציה 0354). ריק — אות הזהב (rules/plant-locale.ts)
    locale: localeOf(r),
    clockPunch: r.punch_source === "goldflow",
    // site login from the clock (migration 0374, rules/login-gate.ts): the plant's switch and this member's flag
    clockGate: {
      on: Boolean(r.login_needs_punch),
      allowed: Boolean(r.login_allowed),
      changedAt: r.login_changed_at ? new Date(r.login_changed_at).toISOString() : "",
      exempt: Boolean(r.clock_exempt),
    },
  };
}

/**
 * המשתמש והמפעל שלו. מפעל ניסיון (קונה מבחוץ) נדחה כאן — אלא אם הפעולה נפתחה לניסיון במפורש ({ trial: true }:
 * api/trial.ts, קריאת קובץ). כך גם פעולה שנשכחה מאחורי השער (middleware) לא נפתחת למפעל ניסיון.
 */
/**
 * פרטי המשתמש (תפקיד, מכונות, שלבים) נקראים בכל קריאה לשרת: 3 שאילתות. מטמון של 30 שניות לכל מופע שרת (ביצועים, בעלים 7.11) —
 * שינוי הרשאה או מכונות נקלט תוך 30 שניות לכל היותר. בבדיקות (PGlite) בלי מטמון: בדיקה שמשנה תפקיד באמצע רואה אותו מיד
 */
export const MEMBER_TTL_MS = 30_000;
const cachedMember = cacheByKey(loadMember, MEMBER_TTL_MS);
/**
 * The member through the same 30 s cache as requireMember (audit 2026-12, PR-7: bootstrap, on every full page load, read it fresh:
 * 3 queries). No member (a new account) is never cached, so the first plant is still opened exactly once
 */
export const memberOf = (userId: string) => (dbSource === "neon" ? cachedMember(userId) : loadMember(userId));

/**
 * partner: הפעולה נפתחה גם למשתמש של ספק חיצוני (בעלים 10.11). בלי זה הוא נדחה כאן, כמו מפעל ניסיון:
 * פעולה חדשה שנשכחה לא חושפת לספק לקוחות, מחירים ועבודות של אחרים.
 */
export async function requireMember(userId: string, opts: { trial?: boolean; partner?: boolean } = {}): Promise<Member> {
  const member = dbSource === "neon" ? await cachedMember(userId) : await loadMember(userId);
  if (!member) throw new MesError("עדיין אין מפעל לחשבון הזה");
  if (member.trial && !opts.trial) throw new MesError(TRIAL_CLOSED);
  if (member.partnerId && !opts.partner) throw new MesError(PARTNER_CLOSED);
  // המפעל של הבקשה במסד (lib/db-scope.ts): RLS כשהמתג DB_RLS=on, ומדידת העלות לכל מפעל. מפעל הבית — בלי RLS
  // the home plant is looked up only when RLS is on: with the switch off this adds no query (release-1210 review)
  setScopePlant(member.plantId, rlsSwitch() ? member.plantId === (await homeOnce().catch(() => "")) : false);
  // מפעל + תפקיד לתגיות של דיווח תקלות (בלי שם)
  await import("@/lib/error-report/report.server").then((m) => m.noteMember(member)).catch(() => {});
  return member;
}

/** פעולה שכותבת במפעל ניסיון אחרי 30 יום — נדחית (קריאה בלבד). מפעל רגיל — כלום */
export async function assertTrialOpen(plantId: string): Promise<void> {
  const row = (await (await getSql())<{ locks_at: string | Date }>`select locks_at from trial_plants where plant_id = ${plantId}`)[0];
  if (row && new Date(row.locks_at).getTime() <= Date.now()) throw new MesError("The 30-day trial has ended: your plant is read-only · הניסיון הסתיים");
}

/** מה שמפעל ניסיון רואה כשהוא מגיע לפעולה של המערכת שלא נפתחה לו */
export const TRIAL_CLOSED = "Not available in the trial · לא זמין בגרסת הניסיון";

/** מה שמשתמש של ספק רואה כשהוא מגיע לפעולה שלא נפתחה לו */
export const PARTNER_CLOSED = "הפעולה הזו לא פתוחה לספקים";
export const PARTNER_JOB = "הפקע הזו לא עוברת אצלכם";

/** השלבים שיש לספק בהם מכונה */
export function partnerCenters(member: Member): string[] {
  return [...new Set(member.machines.map((m) => m.centerId))];
}

/**
 * שלבים שמשותפים ליותר מצד אחד: מכונות פעילות של ספקים שונים, או של ספק ושל המפעל, באותו שלב ("ספק חיצוני": אמג'ד / ספק טז / הקמה במפעל).
 * שם הסינון לפי השלב לבדו הראה לכל ספק את כל העבודות של האחרים (דליפה, 23.11): משתמש ג.ר ראה את ספק טז ואת העבודות במפעל.
 */
export async function sharedCenters(sql: import("@/lib/db").Sql, plantId: string): Promise<Set<string>> {
  const rows = await sql<{ center_id: string }>`
    select center_id from machines where plant_id = ${plantId} and active = true
    group by center_id having count(distinct coalesce(partner_id, '')) > 1
  `;
  return new Set(rows.map((r) => r.center_id));
}

/** השלבים של המפעל שמסומנים outsource (ספק חיצוני): ניתוב והסריקה לספק, ולא "מי שיש לו מכונה בשלב" */
/**
 * הסכמה של ספק חיצוני (migration 0300) קיימת? בלי זה כל הענף הזה מדלג — סריקה, תור ו־/ship לא נשברים לפני ההעלאה.
 * בדיקה דרך information_schema (לא שגיאה, אז בטוחה גם בתוך טרנזקציה). "כן" נשמר; "לא" נבדק שוב אחרי חצי דקה.
 */
let schemaOkAt = 0;
let schemaOk = false;
export async function extSchemaReady(sql: import("@/lib/db").Sql): Promise<boolean> {
  if (schemaOk) return true;
  if (Date.now() - schemaOkAt < 30_000 && schemaOkAt) return false;
  schemaOkAt = Date.now();
  const r = await sql<{ n: number }>`
    select count(*)::int as n from information_schema.columns
    where table_schema = current_schema()
      and ((table_name = 'plant_stages' and column_name = 'outsource') or (table_name = 'ext_routes' and column_name = 'status') or (table_name = 'ext_allocations' and column_name = 'status'))
  `;
  schemaOk = Number(r[0]?.n ?? 0) >= 3;
  return schemaOk;
}

/** לבדיקות: מנקה את הזיכרון של extSchemaReady */
export function resetExtSchemaCache(): void {
  schemaOk = false;
  schemaOkAt = 0;
}

export async function outsourceCentersOf(sql: import("@/lib/db").Sql, plantId: string): Promise<string[]> {
  if (!(await extSchemaReady(sql))) return [];
  return (await sql<{ id: string }>`select id from plant_stages where plant_id = ${plantId} and outsource and active`).map((r) => r.id);
}

/**
 * מצבי יעד שבהם הספק רואה את העבודה בתור שלו ופותח אותה בתחנה. מרגע הניתוב אליו (בעלים 30.11: "נותב לספק חיצוני אבל לא מופיע אצלו"):
 * עד אז רק אחרי סריקה במחסן, ועבודה שנותבה ולא נסרקה לא הופיעה אצל אף אחד. רק היעד שלו — לא של ספק אחר, לא של המפעל ולא מה שלא נותב
 */
export const SUPPLIER_VISIBLE = ["routed", "shipped_to_supplier", "at_supplier", "returned"] as const;

/**
 * ספק: הפקע עוברת בשלב שיש לו בו מכונה (עכשיו, קודם או אחר כך) — ובשלב משותף (sharedCenters) רק אם היא שלו: עבדו עליה במכונה של הספק (ריצה),
 * או שמשטח שלה יצא ממכונה שלו. עבודה שעוד לא נוכחה כשל ספק מסוים — לא מוצגת לאף ספק עד שמנהל הייצור מנתב אותה (שלב ניתוב הספק החיצוני).
 * משתמש של המפעל: תמיד עובר. sql — בתוך טרנזקציה של מי שקורא
 */
export async function assertPartnerWo(member: Member, woId: string, sql?: import("@/lib/db").Sql): Promise<void> {
  if (!member.partnerId) return;
  const db = sql ?? (await getSql());
  const shared = [...(await sharedCenters(db, member.plantId))];
  const outsource = await outsourceCentersOf(db, member.plantId);
  // טבלאות ext_* לא מופיעות ב־SQL הראשי (לפני 0300 הן לא קיימות); ההתאמה נקראת כאן, רק כשיש שלב outsource
  const allocated = outsource.length
    ? (await db<{ id: string }>`select pallet_wo_id as id from ext_allocations where pallet_wo_id = ${woId} and plant_id = ${member.plantId} and partner_id = ${member.partnerId} and status in (select jsonb_array_elements_text(${JSON.stringify(SUPPLIER_VISIBLE)}::jsonb))`).map((r) => r.id)
    : [];
  const hit = await db<{ id: string }>`
    select w.id from work_orders w
    where w.id = ${woId} and w.plant_id = ${member.plantId}
      and exists (
        select 1 from route_steps s
        where s.work_order_id = w.id and s.center_id in (select jsonb_array_elements_text(${JSON.stringify(partnerCenters(member))}::jsonb))
          and (
            case
              -- שלב של ספק חיצוני (outsource): רק מה שנותב אליו (ext_allocations, SUPPLIER_VISIBLE) — לא לפי הריצות, ולא מה שעוד לא נסרק
              when s.center_id in (select jsonb_array_elements_text(${JSON.stringify(outsource)}::jsonb)) then
                w.id in (select jsonb_array_elements_text(${JSON.stringify(allocated)}::jsonb))
                -- משטחי הפלט של הספק עצמו (אין להם ניתוב): אחרי שסיים הוא פותח, מדביק תווית וסורק אותם לתעודת המשלוח שלו (תהליך ג.ר היום)
                or exists (
                  select 1 from pallets p join machines m on m.plant_id = p.plant_id and m.partner_id = ${member.partnerId} and m.name = p.machine_name and m.center_id = p.from_center
                  where p.dest_wo_id = w.id and p.from_center = s.center_id
                )
              else
                s.center_id not in (select jsonb_array_elements_text(${JSON.stringify(shared)}::jsonb))
                or exists (select 1 from runs r join machines m on m.id = r.machine_id where r.work_order_id = w.id and m.partner_id = ${member.partnerId} and m.center_id = s.center_id)
                or exists (
                  select 1 from pallets p join machines m on m.plant_id = p.plant_id and m.partner_id = ${member.partnerId} and m.name = p.machine_name and m.center_id = p.from_center
                  where p.dest_wo_id = w.id and p.from_center = s.center_id
                )
            end
          )
      )
  `;
  if (!hit[0]) throw new MesError(PARTNER_JOB);
}

/** מחיר, הנחה, תנאי תשלום, איש מכירות והערה פנימית — לא יוצאים לספק (בעלים 10.11) */
export const PARTNER_HIDDEN_SPEC = ["unitPrice", "discountPct", "paymentTerms", "salesperson", "internalNote"] as const;

export function specForPartner<T extends object>(member: Pick<Member, "partnerId">, spec: T): T {
  if (!member.partnerId || !spec) return spec;
  const out = { ...spec } as Record<string, unknown>;
  for (const key of PARTNER_HIDDEN_SPEC) if (key in out) out[key] = typeof out[key] === "number" ? 0 : "";
  return out as T;
}

export function requireManager(member: Member) {
  if (member.role !== "manager") throw new MesError("הפעולה הזו שמורה למנהל");
}

/** מנהל עם אחד התפקידים (בעלים — תמיד). אחרת: הפעולה לא בתפקיד שלו */
export function requireRole(member: Member, ...roles: ManagerRole[]) {
  requireManager(member);
  if (!hasRole(member, ...roles)) throw new MesError("הפעולה הזו לא בתפקיד שלך");
}

/**
 * מודול כבוי במפעל = כאילו אין אותו (src/modules/registry.ts). כל פעולת שרת של מודול קוראת לזה אחרי requireMember:
 * המסך מוסתר ב־canOpen / canTab, וזו השורה שסוגרת גם קריאה ישירה לפעולה.
 */
export function requireModule(member: Pick<Member, "modules" | "modulesOff">, id: ModuleId) {
  if (!moduleActive(member, id)) throw new MesError(`מודול ${moduleDef(id).name.he} לא פעיל במפעל`);
}

/**
 * אותו דבר למי שאין לו משתמש מחובר — בוט עם מפתח, משימה ברקע, שקע של הליבה: המודול דולק במפעל?
 * שקע של מודול לא כותב שאילתה משלו מול plant_modules, הוא קורא לזו. db: כשהקורא כבר מחזיק חיבור (או טרנזקציה).
 */
export async function plantHasModule(plantId: string, id: ModuleId, db?: Sql): Promise<boolean> {
  const sql = db ?? (await getSql());
  const r = await sql<{ enabled: boolean }>`select enabled from plant_modules where plant_id = ${plantId} and module_id = ${id} limit 1`;
  // אין שורה: כבוי, חוץ ממודול שדולק כברירת מחדל (תחום שיצא מהליבה) ומהמערכת הישנה של מפעל שכבר מסנכרן
  const on = r.length ? Boolean(r[0]!.enabled) : moduleDef(id).defaultOn ? true : id === "legacy" ? await legacyOnByData(sql, plantId) : false;
  if (!on) return false;
  // פעיל = דולק וגם כל מה שהוא דורש פעיל (הליבה תמיד). היום כל מודול דורש רק את הליבה, אז אין כאן שאילתה נוספת
  for (const dep of platformModule(id)?.dependsOn ?? []) {
    if (dep !== "core" && !(await plantHasModule(plantId, dep, sql))) return false;
  }
  return true;
}

/**
 * מודול המערכת הישנה (src/modules/legacy) נהיה מודול ב־26.11.2026, והשורה ב־plant_modules למפעל שכבר מסנכרן נכתבת במיגרציה 0311.
 * קוד שעולה לפני שהמיגרציה רצה היה מכבה למפעל את הלשונית ואת הסוכן (שהפנייה שלו היא גם הדופק של משיכת המיילים). לכן:
 * אין שורה למודול + יש למפעל סנכרון (legacy_sync) + לא מפעל ניסיון = דולק. שורה קיימת (דולק או כבוי) תמיד קובעת, כך שבעלים שכיבה נשאר כבוי.
 * אותו כלל בשאילתה של loadMember (Profile.modules) ובמסך המודולים. אחרי שהמיגרציה רצה בכל הסביבות הכלל לא משנה כלום ואפשר להסיר אותו.
 */
export async function legacyOnByData(sql: Sql, plantId: string): Promise<boolean> {
  const r = await sql`
    select 1 from legacy_sync ls where ls.plant_id = ${plantId}
      and not exists (select 1 from trial_plants t where t.plant_id = ls.plant_id)
      and not exists (select 1 from plant_modules pm where pm.plant_id = ls.plant_id and pm.module_id = 'legacy')
    limit 1
  `;
  return r.length > 0;
}

export function orderYear() {
  return new Date().getFullYear();
}

export function formatOrderCode(seq: number, year = orderYear()) {
  const yy = String(year % 100).padStart(2, "0");
  return `${yy}/${String(seq).padStart(5, "0")}`;
}

export function specSummary(spec: OrderSpec): string {
  const colors =
    spec.colorsFace || spec.colorsBack ? `הדפסה ${spec.colorsFace || "0"}/${spec.colorsBack || "0"}` : "";
  const parts = [
    spec.docTitle,
    spec.orderSource,
    spec.endCustomer && `לקוח סופי: ${spec.endCustomer}`,
    [spec.material, spec.gsm && `${spec.gsm} גרם`].filter(Boolean).join(" "),
    colors,
    spec.varnish && spec.varnish !== "אין" ? spec.varnish : "",
    spec.die === "כן" ? `שטאנץ ${spec.dieTool}`.trim() : "",
    spec.glue && `הדבקה: ${spec.glue}`,
    spec.packType && `אריזה: ${spec.packType}`,
    spec.internalNote,
  ];
  return parts.filter(Boolean).join(" · ").slice(0, 800);
}

export function strMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string" && key.length <= 40) out[key.slice(0, 40)] = value.trim().slice(0, 40);
  }
  return out;
}

export function parseCenterTraits(raw: string | null): Record<string, Record<string, string>> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, Record<string, string>> = {};
    for (const [centerId, row] of Object.entries(parsed as Record<string, unknown>)) {
      if (!row || typeof row !== "object") continue;
      const values: Record<string, string> = {};
      for (const [key, value] of Object.entries(row as Record<string, unknown>)) {
        if (typeof value === "string") values[key] = value;
      }
      out[centerId] = values;
    }
    return out;
  } catch {
    return {};
  }
}
