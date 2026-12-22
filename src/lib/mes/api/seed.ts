/**
 * פתיחת מפעל וגרסת הניסיון.
 *
 * • bootstrap: נקרא בכל כניסה. משתמש קיים מקבל את הפרופיל שלו. משתמש חדש מקבל מפעל חדש, הופך למנהל, והמפעל נזרע בנתוני הדגמה.
 * • seedFloor: 15 מכונות (מכונה לכל תחנה), 8 הזמנות לדוגמה, ו־3 פקעות שכבר ברצפה בשלבים שונים, כדי שכל מסך יראה נתונים מהרגע הראשון.
 *
 * לא עושה: לא מוסיף מנהלים או עובדים אחרי הפתיחה (people.ts).
 */
import { createServerFn } from "@tanstack/react-start";
import { profileAuthMiddleware } from "@/lib/auth/middleware";
import { dbSource, getSql } from "@/lib/db";
import { demoSpec, emptySpec, type Profile } from "@/lib/mes/catalog";
import { claimGatedFrom, seedAllowed } from "@/lib/mes/rules/signup-gate";
import { REFERENCE_COUNTRY, REFERENCE_CURRENCY, REFERENCE_TIME_ZONE } from "@/lib/mes/rules/plant-locale";
import { MesError, formatOrderCode, loadMember, memberOf, obj, orderYear, settle, str } from "./core";
import type { Result } from "./core";

const SEED_MACHINES: { key: string; center: string; name: string }[] = [
  { key: "kba", center: "print", name: "KBA" },
  { key: "hd", center: "print", name: "היידלברג" },
  { key: "pre", center: "prepress", name: "קדם דפוס" },
  { key: "bobst", center: "die", name: "בובסט" },
  { key: "foil", center: "foil", name: "פויל" },
  { key: "lam", center: "lam", name: "למינציה" },
  { key: "glue", center: "glue", name: "הדבקה" },
  { key: "win", center: "windows", name: "חלונות" },
  { key: "uv", center: "uv", name: "UV" },
  { key: "cut", center: "cut", name: "חיתוך" },
  { key: "mount", center: "mount", name: "הצמדה" },
  { key: "pack", center: "pack", name: "אריזה" },
  { key: "paper", center: "paper", name: "מחסן נייר" },
  { key: "recv", center: "recv", name: "קבלה" },
  { key: "ship", center: "ship", name: "משלוחים" },
];

type SeedOrder = {
  jobNo: string;
  orderNo: string;
  customer: string;
  item: string;
  desc: string;
  details: string;
  qty: number;
  per: number;
  gross: number;
  due: string;
  rate: number;
  type: string;
};

const SEED_ORDERS: SeedOrder[] = [
  {
    jobNo: "241101",
    orderNo: "SO-7781",
    customer: "אריזות כרמל",
    item: "BOX-440",
    desc: "קופסת מכסה טלסקופית",
    details: "קרטון דו-גלי לבן",
    qty: 5000,
    per: 1,
    gross: 5200,
    due: "2026-10-12",
    rate: 8000,
    type: "רגיל",
  },
  {
    jobNo: "241102",
    orderNo: "SO-7804",
    customer: "תה ירוק בע״מ",
    item: "LBL-12",
    desc: "שרוול כסף למארז",
    details: "הטבעה קרה",
    qty: 12000,
    per: 8,
    gross: 12600,
    due: "2026-10-06",
    rate: 9000,
    type: "רגיל",
  },
  {
    jobNo: "241103",
    orderNo: "SO-7810",
    customer: "דפוס נוף",
    item: "BOX-18",
    desc: "מגש חלון שקוף",
    details: "חלון PET",
    qty: 3000,
    per: 2,
    gross: 3150,
    due: "2026-10-20",
    rate: 4500,
    type: "רגיל",
  },
  {
    jobNo: "241104",
    orderNo: "SO-7822",
    customer: "קופסאות הגליל",
    item: "SHP-90",
    desc: "מארז משלוח ורוד",
    details: "הדפסה מלאה",
    qty: 8000,
    per: 1,
    gross: 8400,
    due: "2026-10-28",
    rate: 7000,
    type: "רגיל",
  },
  {
    jobNo: "241105",
    orderNo: "SO-7830",
    customer: "מאפיית השרון",
    item: "BAG-2",
    desc: "שקית חלון לפרי",
    details: "נייר חום + חלון",
    qty: 15000,
    per: 4,
    gross: 15600,
    due: "2026-10-09",
    rate: 10000,
    type: "רגיל",
  },
  {
    jobNo: "241106",
    orderNo: "SO-7844",
    customer: "סטודיו אור",
    item: "FLD-7",
    desc: "תקייה עם לכה UV",
    details: "כריכה רכה",
    qty: 2000,
    per: 1,
    gross: 2100,
    due: "2026-11-02",
    rate: 3500,
    type: "רגיל",
  },
  {
    jobNo: "241107",
    orderNo: "SO-7851",
    customer: "יקב הכרם",
    item: "BOX-W6",
    desc: "מארז בקבוק עם פויל",
    details: "פויל זהב סלקטיבי",
    qty: 1800,
    per: 1,
    gross: 1900,
    due: "2026-10-15",
    rate: 2500,
    type: "רגיל",
  },
  {
    jobNo: "241108",
    orderNo: "SO-7860",
    customer: "פארם צפון",
    item: "CTN-30",
    desc: "קרטון תרופה עם ברקוד",
    details: "הדבקת סגירה",
    qty: 20000,
    per: 6,
    gross: 20800,
    due: "2026-10-22",
    rate: 12000,
    type: "רגיל",
  },
];

async function seedFloor(plantId: string, userId: string) {
  const sql = await getSql();
  // מפעל שנפתח באשף /start (edition 'pilot'), או של משתמש שיש לו מסע באשף, לא מקבל נתוני הדגמה לעולם (מסמך 22 §7, מתאם 1)
  const edition = (await sql<{ edition: string }>`select edition from plants where id = ${plantId}`.catch(() => []))[0]?.edition ?? "internal";
  const onboarding = await import("./onboarding");
  if (!seedAllowed({ edition, hasJourney: await onboarding.hasAnyJourney(userId) })) throw new MesError("start.err.noDemoData");
  for (const m of SEED_MACHINES) {
    await sql`
      insert into machines (id, plant_id, center_id, name)
      values (${`${plantId}-${m.key}`}, ${plantId}, ${m.center}, ${m.name})
    `;
  }
  const orderIds = new Map<string, string>();
  const internalByOrder = new Map<string, number>();
  let nextInternal = 1;
  for (const o of SEED_ORDERS) {
    const id = crypto.randomUUID();
    orderIds.set(o.jobNo, id);
    if (!internalByOrder.has(o.orderNo)) internalByOrder.set(o.orderNo, nextInternal++);
    const internalNo = internalByOrder.get(o.orderNo) ?? nextInternal;
    const orderCode = formatOrderCode(internalNo);
    await sql`
      insert into orders (
        id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details,
        qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type,
        units_per_hour, created_by, spec
      ) values (
        ${id}, ${plantId}, ${o.jobNo}, ${o.orderNo}, ${internalNo}, ${orderCode}, ${o.customer}, ${o.item},
        ${o.desc}, ${o.details}, ${o.qty}, ${o.per}, ${o.qty}, ${o.gross},
        ${o.due}, ${o.type}, ${o.rate}, ${userId},
        ${JSON.stringify(demoSpec(o.jobNo) ?? emptySpec())}
      )
    `;
  }
  const routed: { jobNo: string; centers: string[]; atShip: boolean }[] = [
    { jobNo: "241101", centers: ["print", "die", "pack", "ship"], atShip: true },
    { jobNo: "241102", centers: ["print", "foil", "die", "pack", "ship"], atShip: false },
    { jobNo: "241107", centers: ["print", "foil", "pack", "ship"], atShip: true },
  ];
  for (const item of routed) {
    const order = SEED_ORDERS.find((o) => o.jobNo === item.jobNo);
    const orderId = orderIds.get(item.jobNo);
    if (!order || !orderId) continue;
    const woId = crypto.randomUUID();
    await sql`
      insert into work_orders (
        id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by
      ) values (
        ${woId}, ${plantId}, ${item.jobNo}, ${orderId}, ${order.qty}, ${order.gross},
        ${order.type}, ${""}, ${"released"}, ${userId}
      )
    `;
    for (let i = 0; i < item.centers.length; i++) {
      const last = i === item.centers.length - 1;
      const status = item.atShip ? (last ? "active" : "done") : i === 0 ? "active" : "pending";
      await sql`
        insert into route_steps (id, work_order_id, seq, center_id, status)
        values (
          ${crypto.randomUUID()}, ${woId}, ${i + 1}, ${item.centers[i]},
          ${status}
        )
      `;
    }
  }
  const maxJob = SEED_ORDERS.reduce((top, order) => Math.max(top, Number(order.jobNo) || 0), 0);
  await sql`
    insert into plant_counters (plant_id, next_order, next_job, order_year)
    values (${plantId}, ${nextInternal}, ${maxJob + 1}, ${orderYear()})
    on conflict (plant_id) do update set
      next_order = greatest(plant_counters.next_order, excluded.next_order),
      next_job = greatest(plant_counters.next_job, excluded.next_job)
  `;
}

/** כניסה למפעל: טוען את המשתמש, המכונות שלו, ומזריע מפעל ניסיון אם אין נתונים. */
/** פתיחת מפעל חדש מותרת רק בהגדרה מפורשת (בדיקות, פיתוח מקומי) — או כשאין עדיין אף מפעל */
export function plantSignupOpen(): boolean {
  return process.env.PLANT_SIGNUP === "open";
}

export const bootstrap = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const plantName = str(obj(input).plantName, 80);
    return { plantName };
  })
  // גם מפעל ניסיון טוען כאן את הפרופיל שלו (trial) — ומשם המסך מעביר אותו ל־/trial. גם בלי הרשאת כניסה מהשעון: המסך מציג את המצב (loginGate)
  .middleware([profileAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<Profile>> => {
    return settle(async () => {
      const cached = await memberOf(context.userId);
      // site login from the clock (the owner 14.12.2026, rules/login-gate.ts): this session's state; a stale "not allowed" is read again
      const gate = cached ? await (await import("@/lib/mes/login-gate-hook")).loginGateState(context.userId, context.session ?? null, cached) : null;
      const existing = gate?.member ? { ...gate.member, loginGate: gate.state } : cached;
      // נרשם ב־/start (api/onboarding.ts): עד "פתיחת המפעל" — לאשף, גם כשהמפעל כבר נוצר וממתין (אחרי שלב 3). שאילתה אחת לפי user_id
      const onboarding = await import("./onboarding");
      if (await onboarding.hasOpenJourney(context.userId)) throw new MesError(onboarding.ONBOARDING_OPEN);
      if (existing) return withDocProfile(existing);
      const sql = await getSql();
      // פיתוח מקומי בלי התחברות (VITE_AUTH_ENABLED=false, PGlite בזיכרון): המשתמש "dev-user" נפתח מעצמו. ב־Neon (האתר) זה לא קורה
      if (dbSource === "pglite" && context.userId === "dev-user") {
        await sql`insert into "user" (id, name, email, "emailVerified") values (${"dev-user"}, ${"מפתח מקומי"}, ${"dev-user@localhost.test"}, true) on conflict (id) do nothing`;
      }
      const users = await sql<{ id: string; name: string; email: string }>`
        select id, name, email from "user" where id = ${context.userId}
      `;
      const user = users[0];
      if (!user) throw new MesError("החשבון לא נמצא");
      // פתיחת מפעל חדש סגורה (משתמש, 19.10.2026: "כל אחד יכול לפתוח מפעל — רק אני יכול לפתוח"). מפעל ראשון בהתקנה חדשה —
      // כן; אחר כך מנהלים ועובדים נוספים רק דרך ניהול ← עובדים ומנהלים. PLANT_SIGNUP=open — בדיקות ופיתוח מקומי
      // מפעל ניסיון של קונה מבחוץ (api/trial.ts) לא נחשב "כבר יש מפעל"
      if (!plantSignupOpen() && (await sql<{ any: boolean }>`select exists (select 1 from plants p where not exists (select 1 from trial_plants t where t.plant_id = p.id)) as any`)[0]?.any) {
        throw new MesError("אין לחשבון הזה גישה למפעל. מנהלים ועובדים מתווספים על ידי בעל המפעל, בניהול ← עובדים ומנהלים");
      }
      // התקנה שמחכה לתביעה (NATIV_SIGNUP_CLAIM_GATED) לא פותחת מפעל לאף אחד, גם לא למשתמש הראשון (מסמך 22 §7, מתאם 4)
      if (claimGatedFrom(process.env.NATIV_SIGNUP_CLAIM_GATED)) throw new MesError("אין לחשבון הזה גישה למפעל");
      // משתמש שנרשם ב־/start (גם אחרי שהמסע נסגר) לא מקבל מפעל הדגמה: המפעל שלו נפתח רק באשף
      if (await onboarding.hasAnyJourney(context.userId)) throw new MesError("אין לחשבון הזה גישה למפעל. מנהלים ועובדים מתווספים על ידי בעל המפעל, בניהול ← עובדים ומנהלים");
      const plantId = crypto.randomUUID();
      const plantName = data.plantName || "מפעל הייצור";
      // הגדרות מדינה מפורשות (מיגרציה 0354): אות הזהב ושאר מפעלי ה־bootstrap — 18% (ברירת המחדל של העמודה), ILS, Asia/Jerusalem
      await sql`insert into plants (id, name, country, currency, time_zone) values (${plantId}, ${plantName}, ${REFERENCE_COUNTRY}, ${REFERENCE_CURRENCY}, ${REFERENCE_TIME_ZONE})`;
      // מתגי הקליטה דולקים כברירת מחדל (מיגרציה 0313). INTAKE_MODES_DEFAULT=off — רק בבדיקות (_test/db/register.mjs), כמו MACHINE_BREAKS:
      // בדיקה שאינה על הקליטה פותחת מפעל שבו המיון, הכללים והזיכרון לא פועלים מעצמם; הבדיקות של הקליטה מדליקות. באתר המשתנה לא קיים
      if (process.env.INTAKE_MODES_DEFAULT === "off") {
        await sql`update plants set intake_auto_triage = 'off', intake_rules_mode = 'off', intake_item_memory = 'off', intake_model_choice = 'off', intake_learning_capture = false where id = ${plantId}`.catch(() => []);
      }
      try {
        await sql`
          insert into members (user_id, plant_id, display_name, role, can_approve_mail, roles)
          values (${user.id}, ${plantId}, ${user.name || "מנהל"}, ${"manager"}, ${true}, ${"owner"})
        `;
      } catch (e) {
        const again = await loadMember(context.userId);
        if (again) return again;
        throw e;
      }
      await seedFloor(plantId, user.id);
      const created = await loadMember(context.userId);
      if (!created) throw new MesError("לא הצלחתי לפתוח את המפעל");
      return withDocProfile(created);
    });
  });

/**
 * The plant's identity for its documents (plant_profile, migration 0351), once per tab with the profile: every document on the screen,
 * in print and in the PDF reads it from there (lib/mes/plant-profile-context.tsx). A read that fails leaves it out; documents print blank.
 */
async function withDocProfile(member: Profile): Promise<Profile> {
  try {
    const { loadDocProfile } = await import("@/lib/mes/plant-profile.server");
    return { ...member, docProfile: await loadDocProfile(await getSql(), member.plantId) };
  } catch {
    return member;
  }
}
