/**
 * מפעלי ניסיון (Trial plants): קונה מבחוץ נכנס, רואה מספר על אריזה או פקע על מסמך — על המכונות שלו — ומשאיר ליד.
 * הרכישה לא נבנית עכשיו. אות הזהב לא מושפעת: מפעל ניסיון הוא מפעל נפרד (plant_id חדש), וכל פעולה של המערכת סגורה לו
 * בשער (auth/middleware.ts) ובכל requireMember — חוץ מהפעולות כאן, קריאת קובץ (readOrderStream) וטעינת המפעל (bootstrap).
 *
 * • startTrial (ציבורי): הדלת — שם, מייל, סיסמה, שם מפעל, מדינה והתיבה על ההדגמה → משתמש "trial-…" ומפעל חדש.
 *   לא PLANT_SIGNUP=open, לא חשבון הדגמה קבוע, לא הצטרפות לאות הזהב. הדפדפן נכנס אחר כך עם המייל והסיסמה.
 *   לפני הכל — Vercel BotID (auth/bot-check.server.ts). נשמרות גרסת הודעת הפרטיות שהוצגה והסכמה לדיוור (תיבה נפרדת,
 *   לא מסומנת), ונשלח קישור לאישור המייל.
 * • verifyTrialEmail (ציבורי, מהקישור) / resendTrialVerify: אישור המייל — 8 הקריאות נפתחות רק אחריו.
 * • deleteMyTrial: הקונה מוחק את מפעל הניסיון וכל מה שבו (trial-care.server.ts). גם אחרי הנעילה.
 * • trialState: המפעל, המכונות, הקריאות והימים שנותרו, המחירון (לחישוב בדפדפן), וההצעות והפקעות שנשמרו.
 * • saveTrialMachines / saveTrialLang: כרטיסי המכונות (קרטון, חצי / מלא גיליון, שם לא חובה), התחנות שיש לו ברצפה, והשפה.
 * • trialPackPhoto ("Price a pack"): צילום המארז → אותו אלגוריתם של דף הסוכן (pack-pricing.server): זיהוי הקופסה של
 *   GOLD-NEST עם גיבוי ל־xAI, וסידור אמיתי על הגיליון של כל מכונה דלוקה שלו (יחידות במבלט ומדדי הסכין). קריאה אחת מתוך 8.
 * • saveTrialQuote ("Price a pack"): calcQuote עם המחירון של המפעל, רק על התחנות שלו → הצעה של מפעל הניסיון (insertQuote).
 * • saveTrialProfile: הפס אחרי ההצלחה הראשונה (תחום, עובדים, מה רץ היום, תפקיד), או סגירתו.
 * • confirmTrialOrder ("Open an order"): פתיחת הזמנה של המערכת (openPurchaseOrder) — פקעות במספור של מפעל הניסיון.
 * • takeTrialReading / finishTrialReading: 8 קריאות למפעל (קריאה, לא פקע) — readOrderStream קורא להם.
 * • listTrialPlants: לוח Trial plants לבעלים של אות הזהב. ליד חם — rules/trial.ts hotLead; ברגע שנעשה חם — מייל אחד לבעלים.
 * • requestTrialCall: "Request a call" — הצעד הבא; מסמן Call (חם מכל השאר), בלי מייל לקונה.
 * • אחרי 30 יום — כל כתיבה נדחית (קריאה בלבד); 60 יום אחר כך — נמחק (הריצה הלילית, trial-care.server.ts).
 *
 * לא עושה: לא שולח מייל ממפעל הניסיון (אין לו תיבה — המיילים לקונה יוצאים ב־OUT של GOLD FLOW), לא מדפיס, לא מסנכרן
 * מערכת ישנה, ולא נוגע בנתוני מפעל אחר.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware, publicMiddleware, trialAuthMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { emptySpec } from "@/lib/mes/catalog";
import { readQuoteInput, type QuoteInput } from "@/lib/mes/quote";
import type { QuoteRuleView } from "@/lib/mes/quote-rules";
import type { PulledOrder } from "@/lib/mes/po-read";
import { insertQuote, plantRules } from "@/lib/mes/quote-api";
import { putOnFloor, syncTrialFloor } from "./api-floor";
import type { GenParams } from "@/lib/mes/rules/die-layout";
import type { PhotoReply } from "@/lib/nest/nest.server";
import {
  defaultMachines,
  defaultStations,
  floorQuote,
  hotLead,
  machineTag,
  openingQuote,
  packGlue,
  packName,
  pickMachine,
  priceTrial,
  quoteChanged,
  readMachines,
  readMachineTag,
  readProfile,
  readStations,
  readSummary,
  sheetOfSize,
  SHEETS,
  stationsOk,
  summarizePulled,
  trialDaysLeft,
  trialDeletesAt,
  trialLocked,
  trialTimeZone,
  trialDue,
  TRIAL_DAYS,
  TRIAL_PRIVACY_VERSION,
  TRIAL_VERIFY_GAP_SECONDS,
  TRIAL_VERIFY_HOURS,
  TRIAL_VERIFY_MAX_SENDS,
  TRIAL_MAX_ORDERS,
  TRIAL_MAX_QUOTES,
  TRIAL_READINGS,
  TRIAL_READINGS_PER_DAY,
  TRIAL_SIGNUPS_PER_DAY,
  TRIAL_SIGNUPS_PER_IP_DAY,
  TRIAL_USER_PREFIX,
  type TrialMachine,
  type TrialLayout,
  type TrialPack,
  type TrialProfile,
  type TrialRead,
  type TrialStations,
} from "@/modules/trial_demo/rules/trial";
import { STYLE_EN, trialLangOf, trialText, type TrialLang, type TrialText } from "@/modules/trial_demo/rules/trial-text";
import { homePlantId, MesError, num, obj, orderYear, requireMember, requireRole, settle, str, type Member, type Result } from "@/lib/mes/api/core";
import { openPurchaseOrder, purchaseOrderInput } from "@/lib/mes/api/orders";
import { emailInUse, hashSignupPassword, insertCredentialUser, signupGate } from "@/lib/signup/signup-shared.server";
import { signupFieldIssue, signupRateIssue } from "@/lib/signup/signup-shared";
import { TRIAL_SIGNUP_ENV, trialSignupOpen } from "@/modules/trial_demo/rules/switch";

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

type TrialRow = {
  contact_name: string;
  email: string;
  country: string;
  lang: string;
  machines: string;
  stations: string;
  profile: string;
  profile_closed: boolean;
  readings: number;
  reading_limit: number;
  locks_at: string | Date;
  email_verified_at: string | Date | null;
  call_requested_at: string | Date | null;
};

/** הקונה: רק משתמש של מפעל ניסיון (משתמש של מפעל רגיל — לא כאן) */
async function trialMember(userId: string): Promise<Member> {
  const member = await requireMember(userId, { trial: true });
  if (!member.trial) throw new MesError("רק למפעל ניסיון");
  return member;
}

async function trialRow(plantId: string): Promise<TrialRow> {
  const sql = await getSql();
  const row = (await sql<TrialRow>`
    select contact_name, email, country, lang, machines, stations, profile, profile_closed, readings, reading_limit, locks_at, email_verified_at, call_requested_at
    from trial_plants where plant_id = ${plantId}
  `)[0];
  if (!row) throw new MesError("רק למפעל ניסיון");
  return row;
}

/** כתיבה: אחרי 30 יום המפעל נעול — קריאה בלבד */
function requireOpen(row: TrialRow, t: TrialText) {
  if (trialLocked(row.locks_at)) throw new MesError(t.locked);
}

const settleTrial = <T>(fn: () => Promise<T>) => settle(fn, "Something went wrong · משהו השתבש");

/* ───────────── הדלת ───────────── */

/** הדלת: שם, מייל, סיסמה, שם מפעל, מדינה, והתיבה על ההדגמה. יוצר משתמש "trial-…", מפעל חדש, ומכונה דלוקה מראש */
export const startTrial = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      name: str(o.name, 80),
      email: str(o.email, 120).toLowerCase(),
      password: typeof o.password === "string" ? o.password.slice(0, 200) : "",
      plantName: str(o.plantName, 80),
      country: str(o.country, 60),
      demoAck: o.demoAck === true,
      // דיוור: תיבה נפרדת, לא מסומנת מראש — רק true מפורש
      marketing: o.marketing === true,
      lang: trialLangOf(o.lang),
      // מלכודת לרובוטים: שדה שאדם לא רואה
      website: str(o.website, 200),
    };
  })
  .middleware([publicMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ plantId: string }>> => {
    return settleTrial(async () => {
      const t = trialText(data.lang);
      // המתג של הפלטפורמה (rules/switch.ts): סגור = לא נפתחים מפעלי ניסיון חדשים. לפני כל בדיקה ולפני כל כתיבה
      if (!trialSignupOpen(process.env[TRIAL_SIGNUP_ENV])) throw new MesError(t.signupClosed);
      // הדלת המשותפת (lib/signup): מלכודת, בדיקת רובוט, שדות, הגבלות ומייל תפוס — כמו שהיו, באותו סדר
      const gate = await signupGate({ trap: data.website });
      if (gate === "trap") throw new MesError(t.tryAgain);
      if (gate === "bot") throw new MesError(t.botBlocked);
      const fieldIssue = signupFieldIssue(data);
      if (fieldIssue) throw new MesError(t[fieldIssue]);
      if (data.plantName.length < 2) throw new MesError(t.needPlant);
      if (data.country.length < 2) throw new MesError(t.needCountry);
      if (!data.demoAck) throw new MesError(t.needAck);
      const sql = await getSql();
      const ipHash = (context as { ipHash?: string }).ipHash ?? "";
      const day = (await sql<{ total: number; here: number }>`
        select count(*)::int as total, count(*) filter (where ${ipHash} <> '' and ip_hash = ${ipHash})::int as here
        from trial_plants where created_at > now() - interval '1 day'
      `)[0];
      const rate = signupRateIssue({ here: Number(day?.here), total: Number(day?.total) }, { perIpDay: TRIAL_SIGNUPS_PER_IP_DAY, perDay: TRIAL_SIGNUPS_PER_DAY });
      if (rate) throw new MesError(t[rate]);
      // מייל קיים (גם של אות הזהב) — לא מצטרפים אליו ולא משנים אותו
      if (await emailInUse(sql, data.email)) throw new MesError(t.emailTaken);
      const hash = await hashSignupPassword(data.password);
      const userId = `${TRIAL_USER_PREFIX}${crypto.randomUUID()}`;
      const plantId = crypto.randomUUID();
      const mail = await import("@/modules/trial_demo/server/mail.server");
      const verify = mail.newVerifyToken();
      try {
        await withTransaction(async (tx) => {
          // המייל לא מאומת עד הקישור (verifyTrialEmail)
          await insertCredentialUser(tx, { userId, name: data.name, email: data.email, passwordHash: hash });
          // מפעל ניסיון: מתגי הקליטה כבויים (אין לו מייל, והוא לא לומד) — גם כשברירת המחדל של מפעל רגיל היא "פעיל" (מיגרציה 0313)
          await tx`
            insert into plants (id, name, intake_auto_triage, intake_rules_mode, intake_item_memory, intake_model_choice, intake_learning_capture)
            values (${plantId}, ${data.plantName}, 'off', 'off', 'off', 'off', false)
          `;
          // בעלים של המפעל שלו בלבד; לא מקבל בקשות שחזור ולא מאשר מיילים — אין למפעל ניסיון מייל
          await tx`
            insert into members (user_id, plant_id, display_name, role, roles, can_approve_mail, gets_recovery, lang)
            values (${userId}, ${plantId}, ${data.name}, ${"manager"}, ${"owner"}, ${false}, ${false}, ${data.lang})
          `;
          // הודעת הפרטיות שהוצגה בדלת (גרסה ורגע), הסכמה לדיוור (רק אם סומנה), והקישור לאישור המייל (גיבוב בלבד)
          await tx`
            insert into trial_plants (plant_id, user_id, contact_name, email, country, lang, demo_ack, machines, reading_limit, ip_hash, locks_at,
                                      privacy_version, privacy_at, marketing_ok, marketing_at, verify_hash, verify_sent_at, verify_sends)
            values (${plantId}, ${userId}, ${data.name}, ${data.email}, ${data.country}, ${data.lang}, ${true},
                    ${JSON.stringify(defaultMachines())}, ${TRIAL_READINGS}, ${ipHash}, now() + make_interval(days => ${TRIAL_DAYS}),
                    ${TRIAL_PRIVACY_VERSION}, now(), ${data.marketing}, case when ${data.marketing}::boolean then now() end,
                    ${verify.hash}, now(), ${1})
          `;
          // התחנות והמכונות של המפעל למנוע הרצפה (באנגלית) — מפעל קרטון עד שישנה
          await syncTrialFloor(tx, plantId, defaultMachines(), defaultStations());
          // המספור של המפעל שלו: פקעות מ־1001, הזמנות והצעות מ־1
          await tx`
            insert into plant_counters (plant_id, next_order, next_job, order_year)
            values (${plantId}, ${1}, ${1001}, ${orderYear()})
          `;
        });
      } catch (error) {
        // אותו מייל נרשם באותו רגע
        if (await emailInUse(sql, data.email)) throw new MesError(t.emailTaken);
        throw error;
      }
      // הקישור לאישור המייל. לא נשלח (אין תיבה מחוברת) — הניסיון פתוח בכל זאת, ובמסך יש "שלחו את הקישור שוב"
      const contact = await mail.trialContact(plantId);
      if (contact) await mail.sendTrialVerify(contact, verify.token, await mail.requestOrigin());
      return { plantId };
    });
  });

/* ───────────── אישור המייל ───────────── */

/** הקישור מהמייל: תקף 48 שעות, לשימוש אחד. אחריו 8 הקריאות פתוחות. לא צריך להיות מחובר (הקישור הוא ההוכחה) */
export const verifyTrialEmail = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ token: str(obj(input).token, 200), lang: trialLangOf(obj(input).lang) }))
  .middleware([publicMiddleware])
  .handler(async ({ data }): Promise<Result<{ lang: TrialLang }>> => {
    return settleTrial(async () => {
      const t = trialText(data.lang);
      if (!data.token) throw new MesError(t.verifyBad);
      const { verifyHash } = await import("@/modules/trial_demo/server/mail.server");
      const sql = await getSql();
      const done = await sql<{ user_id: string; lang: string }>`
        update trial_plants set email_verified_at = now(), verify_hash = ''
        where verify_hash = ${verifyHash(data.token)} and verify_hash <> '' and email_verified_at is null
          and verify_sent_at > now() - make_interval(hours => ${TRIAL_VERIFY_HOURS})
        returning user_id, lang
      `;
      if (!done[0]) throw new MesError(t.verifyBad);
      await sql`update "user" set "emailVerified" = ${true}, "updatedAt" = now() where id = ${done[0].user_id}`;
      return { lang: trialLangOf(done[0].lang) };
    });
  });

/** "שלחו את הקישור שוב": קישור חדש (הקודם מפסיק לעבוד). לא יותר מפעם בדקה, ועד 5 קישורים לניסיון */
export const resendTrialVerify = createServerFn({ method: "POST" })
  .middleware([trialAuthMiddleware])
  .handler(async ({ context }): Promise<Result<{ sent: boolean }>> => {
    return settleTrial(async () => {
      const member = await trialMember(context.userId);
      const row = await trialRow(member.plantId);
      const t = trialText(trialLangOf(row.lang));
      if (row.email_verified_at) return { sent: false };
      const mail = await import("@/modules/trial_demo/server/mail.server");
      const verify = mail.newVerifyToken();
      const sql = await getSql();
      const took = await sql<{ verify_sends: number }>`
        update trial_plants set verify_hash = ${verify.hash}, verify_sent_at = now(), verify_sends = verify_sends + 1
        where plant_id = ${member.plantId} and email_verified_at is null and verify_sends < ${TRIAL_VERIFY_MAX_SENDS}
          and (verify_sent_at is null or verify_sent_at < now() - make_interval(secs => ${TRIAL_VERIFY_GAP_SECONDS}))
        returning verify_sends
      `;
      if (!took[0]) {
        const sends = Number((await sql<{ verify_sends: number }>`select verify_sends from trial_plants where plant_id = ${member.plantId}`)[0]?.verify_sends);
        throw new MesError(sends >= TRIAL_VERIFY_MAX_SENDS ? t.verifyTooMany : t.verifyWait);
      }
      const contact = await mail.trialContact(member.plantId);
      const sent = contact ? await mail.sendTrialVerify(contact, verify.token, await mail.requestOrigin()) : false;
      if (!sent) throw new MesError(t.tryAgain);
      return { sent: true };
    });
  });

/* ───────────── מחיקה ───────────── */

/** הקונה מוחק את מפעל הניסיון וכל מה שבו — זכות, לא כתיבה: מותר גם אחרי הנעילה */
export const deleteMyTrial = createServerFn({ method: "POST" })
  .middleware([trialAuthMiddleware])
  .handler(async ({ context }): Promise<Result<{ deleted: true }>> => {
    return settleTrial(async () => {
      const member = await trialMember(context.userId);
      const { deleteTrialPlant } = await import("@/modules/trial_demo/server/care.server");
      await deleteTrialPlant(member.plantId);
      return { deleted: true as const };
    });
  });

/* ───────────── מצב המפעל ───────────── */

type Tag = ReturnType<typeof readMachineTag>;
/** input / fileId — ההצעה כמו שנשמרה (לפתיחה מחדש מהבית); fileId — הצילום שלו שעליו נשמרה ("" — הדוגמה) */
export type TrialQuoteRow = { id: string; quoteNo: string; customer: string; description: string; qty: number; unit: number; total: number; createdAt: string; machine: Tag; input: QuoteInput; fileId: string };
/** woId / woStatus / station — הפקע ברצפה (api/trial-floor.ts): "" כשאינה ברצפה (ירדה ב"חזרה להזמנה"); cancelled — השורה בוטלה */
export type TrialJobRow = { jobNo: string; orderCode: string; orderNo: string; orderId: string; customer: string; itemCode: string; description: string; qty: number; due: string; createdAt: string; machine: Tag; woId: string; woStatus: string; station: string; cancelled: boolean };

export type TrialState = {
  plantName: string;
  contactName: string;
  email: string;
  country: string;
  lang: TrialLang;
  machines: TrialMachine[];
  /** התחנות שיש לו ברצפה (מפעל קרטון דלוק מראש) */
  stations: TrialStations;
  /** הפס אחרי ההצלחה הראשונה: מה שענה (null — עוד לא), ואם סגר אותו */
  profile: TrialProfile | null;
  profileClosed: boolean;
  /** אזור הזמן של המדינה שלו */
  tz: string;
  /** לחץ "Request a call" (null — עוד לא) */
  callRequestedAt: string | null;
  readings: { used: number; limit: number };
  locksAt: string;
  locked: boolean;
  daysLeft: number;
  /** מתי המפעל נמחק כולו (60 יום אחרי הנעילה) */
  deletesAt: string;
  /** המייל אושר — 8 הקריאות פתוחות */
  emailVerified: boolean;
  /** המחירון של המפעל — calcQuote בדפדפן (מפעל ניסיון: תעריפי הפתיחה) */
  book: QuoteRuleView;
  quotes: TrialQuoteRow[];
  jobs: TrialJobRow[];
};

export const trialState = createServerFn({ method: "GET" })
  .middleware([trialAuthMiddleware])
  .handler(async ({ context }): Promise<Result<TrialState>> => {
    return settleTrial(async () => {
      const member = await trialMember(context.userId);
      const row = await trialRow(member.plantId);
      const sql = await getSql();
      const events = await sql<{ kind: string; ref: string; machine: string; file_id: string }>`
        select kind, ref, machine, file_id from trial_events where plant_id = ${member.plantId}
      `;
      const machineOf = (kind: string, ref: string) => readMachineTag(events.find((e) => e.kind === kind && e.ref === ref)?.machine ?? "");
      const fileOf = (kind: string, ref: string) => events.find((e) => e.kind === kind && e.ref === ref)?.file_id ?? "";
      const quotes = await sql<{ id: string; quote_no: string; customer: string; description: string; payload: string; total: number; unit_price: number; created_at: string }>`
        select id, quote_no, customer, description, payload, total, unit_price, created_at::text as created_at
        from quotes where plant_id = ${member.plantId} order by created_at desc limit 30
      `;
      const jobs = await sql<{ id: string; job_no: string; order_code: string; order_no: string; customer: string; item_code: string; description: string; qty_ordered: number; due_date: string; created_at: string; cancelled_at: string | null; wo_id: string | null; wo_status: string | null; station: string | null }>`
        select o.id, o.job_no, o.order_code, o.order_no, o.customer, o.item_code, o.description, o.qty_ordered, o.due_date, o.created_at::text as created_at, o.cancelled_at::text as cancelled_at,
               w.id as wo_id, w.status as wo_status,
               (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' limit 1) as station
        from orders o
        left join work_orders w on w.order_id = o.id and w.plant_id = o.plant_id and w.wo_no = o.job_no and w.status <> 'cancelled'
        where o.plant_id = ${member.plantId} order by o.created_at desc, o.job_no limit 40
      `;
      const locksAt = new Date(row.locks_at);
      return {
        plantName: member.plantName,
        contactName: row.contact_name,
        email: row.email,
        country: row.country,
        lang: trialLangOf(row.lang),
        machines: readMachines(row.machines),
        stations: readStations(row.stations),
        profile: readProfile(row.profile),
        profileClosed: Boolean(row.profile_closed),
        tz: trialTimeZone(row.country),
        readings: { used: Number(row.readings) || 0, limit: Number(row.reading_limit) || TRIAL_READINGS },
        locksAt: locksAt.toISOString(),
        locked: trialLocked(locksAt),
        daysLeft: trialDaysLeft(locksAt),
        deletesAt: trialDeletesAt(locksAt).toISOString(),
        emailVerified: Boolean(row.email_verified_at),
        book: await plantRules(member.plantId),
        callRequestedAt: row.call_requested_at ? new Date(row.call_requested_at).toISOString() : null,
        quotes: quotes.map((q) => {
          let input: QuoteInput;
          try {
            input = readQuoteInput(JSON.parse(q.payload));
          } catch {
            input = readQuoteInput({});
          }
          return { id: q.id, quoteNo: q.quote_no, customer: q.customer, description: q.description, qty: input.qty, unit: Number(q.unit_price) || 0, total: Number(q.total) || 0, createdAt: q.created_at, machine: machineOf("quote", q.quote_no), input, fileId: fileOf("quote", q.quote_no) };
        }),
        jobs: jobs.map((j) => ({
          jobNo: j.job_no,
          orderCode: j.order_code,
          orderNo: j.order_no,
          orderId: j.id,
          woId: j.wo_id ?? "",
          woStatus: j.wo_status ?? "",
          station: j.station ?? "",
          cancelled: Boolean(j.cancelled_at),
          customer: j.customer,
          itemCode: j.item_code,
          description: j.description,
          qty: Number(j.qty_ordered) || 0,
          due: String(j.due_date).slice(0, 10),
          createdAt: j.created_at,
          machine: machineOf("order", j.order_code),
        })),
      };
    });
  });

/* ───────────── המכונות והשפה ───────────── */

/**
 * כרטיסי המכונות (קרטון, חצי / מלא גיליון, שם לא חובה — תמיד אחת דלוקה) והתחנות שיש לו ברצפה.
 * חסר — לא משתנה. בלי דפוס ובלי שטאנץ — נדחה.
 */
export const saveTrialMachines = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { machines: o.machines === undefined ? null : readMachines(o.machines), stations: o.stations === undefined ? null : readStations(o.stations) };
  })
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ machines: TrialMachine[]; stations: TrialStations }>> => {
    return settleTrial(async () => {
      const member = await trialMember(context.userId);
      const row = await trialRow(member.plantId);
      const t = trialText(trialLangOf(row.lang));
      requireOpen(row, t);
      const machines = data.machines ?? readMachines(row.machines);
      const stations = data.stations ?? readStations(row.stations);
      if (!stationsOk(stations)) throw new MesError(t.needPressOrDie);
      const sql = await getSql();
      await withTransaction(async (tx) => {
        await tx`update trial_plants set machines = ${JSON.stringify(machines)}, stations = ${JSON.stringify(stations)} where plant_id = ${member.plantId}`;
        await syncTrialFloor(tx, member.plantId, machines, stations);
      });
      return { machines, stations };
    });
  });

/** הפס אחרי ההצלחה הראשונה: ארבע תשובות, או "סגור" — ולא שואלים שוב (גם אחרי הנעילה: זו לא עבודה במפעל) */
export const saveTrialProfile = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { profile: readProfile(o.profile), close: o.close === true };
  })
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ profile: TrialProfile | null; profileClosed: boolean }>> => {
    return settleTrial(async () => {
      const member = await trialMember(context.userId);
      const sql = await getSql();
      if (data.close) {
        await sql`update trial_plants set profile_closed = true where plant_id = ${member.plantId}`;
      } else {
        const t = trialText(trialLangOf((await trialRow(member.plantId)).lang));
        if (!data.profile) throw new MesError(t.needProfile);
        await sql`update trial_plants set profile = ${JSON.stringify(data.profile)}, profile_closed = true where plant_id = ${member.plantId}`;
      }
      const row = await trialRow(member.plantId);
      return { profile: readProfile(row.profile), profileClosed: Boolean(row.profile_closed) };
    });
  });

/** שפת המסכים (גם אחרי 30 יום — זו העדפת תצוגה, לא נתון) */
export const saveTrialLang = createServerFn({ method: "POST" })
  .validator((input: unknown) => trialLangOf(input))
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<TrialLang>> => {
    return settleTrial(async () => {
      const member = await trialMember(context.userId);
      const sql = await getSql();
      await sql`update trial_plants set lang = ${data} where plant_id = ${member.plantId}`;
      await sql`update members set lang = ${data} where user_id = ${member.userId} and plant_id = ${member.plantId}`;
      return data;
    });
  });

/* ───────────── Price a pack ───────────── */

/**
 * שמירת הצעה: calcQuote עם המחירון של המפעל (מחיר מכירה = עלות × (1 + מרווח)), על גיליון של מכונה שלו.
 * נרשם אם הקובץ שלו (קריאה של מפעל הניסיון) ואם ההצעה שונתה מהדוגמה שנפתחה — מכאן "ליד חם".
 */
export const saveTrialQuote = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { input: readQuoteInput(o.input), fileId: str(o.fileId, 80), machineId: str(o.machineId, 10) };
  })
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ quoteNo: string; changed: boolean; ownFile: boolean }>> => {
    return settleTrial(async () => {
      const member = await trialMember(context.userId);
      const row = await trialRow(member.plantId);
      const t = trialText(trialLangOf(row.lang));
      requireOpen(row, t);
      const machines = readMachines(row.machines);
      const machine = pickMachine(machines, data.machineId);
      let input = data.input;
      // המספר על המכונות שלו: גיליון של מכונה דלוקה שלו (ס״מ) — אחר נדחה לגיליון של המכונה שנבחרה
      const sheet = sheetOfSize(input.sheetW, input.sheetL);
      if (!sheet || !machines.some((m) => m.on && m.sheet === sheet)) input = { ...input, sheetW: SHEETS[machine.sheet].w, sheetL: SHEETS[machine.sheet].l };
      input = { ...input, machines: { ...input.machines, print: machine.id } };
      const names = { customer: t.exampleCustomer, description: t.examplePack };
      if (!input.customer.trim()) input = { ...input, customer: names.customer };
      if (input.qty <= 0 || !input.tiers.length) throw new MesError(t.needQty);
      const sql = await getSql();
      const count = Number((await sql<{ n: number }>`select count(*)::int as n from quotes where plant_id = ${member.plantId}`)[0]?.n);
      if (count >= TRIAL_MAX_QUOTES) throw new MesError(t.tooManyQuotes);
      const file = data.fileId
        ? (await sql<{ id: string; summary: string }>`select id, summary from trial_files where id = ${data.fileId} and plant_id = ${member.plantId} and kind = 'pack'`)[0]
        : undefined;
      // רק התחנות שיש לו ברצפה נכנסות למחיר (גם בדוגמה שנפתחה — כך "שינוי" נמדד על אותה רצפה)
      const stations = readStations(row.stations);
      input = floorQuote(input, stations).input;
      const read = readSummary(file?.summary);
      const pack = read?.pack ? packName(read.pack, trialLangOf(row.lang)) : undefined;
      const opening = floorQuote(openingQuote(pickMachine(machines, data.machineId), read, { ...names, pack }), stations).input;
      const { calc, sale } = priceTrial(input, await plantRules(member.plantId));
      const toSave = { ...input, sale };
      // שם המארז שזוהה, בכל שפה — לא שינוי
      const changed = quoteChanged(opening, toSave, read?.pack ? [packName(read.pack, "en"), packName(read.pack, "he")] : []);
      const saved = await insertQuote(member.plantId, member.userId, toSave, calc);
      await sql`
        insert into trial_events (id, plant_id, kind, file_id, own_file, changed, ref, machine)
        values (${crypto.randomUUID()}, ${member.plantId}, 'quote', ${file?.id ?? ""}, ${Boolean(file)}, ${changed}, ${saved.quoteNo}, ${machineTag(machines, machine)})
      `;
      await mailIfHot(member.plantId);
      return { quoteNo: saved.quoteNo, changed, ownFile: Boolean(file) };
    });
  });

/* ───────────── ליד חם → מייל לבעלים ───────────── */

/** אחרי הצעה / הזמנה: אם המפעל חם עכשיו — מייל אחד לבעלים של אות הזהב (פעם אחת לליד). תקלה במייל לא עוצרת את השמירה */
async function mailIfHot(plantId: string): Promise<void> {
  try {
    const sql = await getSql();
    const events = await sql<{ kind: string; own_file: boolean; changed: boolean }>`
      select kind, own_file, changed from trial_events where plant_id = ${plantId}
    `;
    const call = (await sql<{ call_requested_at: string | null }>`select call_requested_at from trial_plants where plant_id = ${plantId}`)[0]?.call_requested_at;
    const lead = hotLead(
      events.map((e) => ({ kind: e.kind === "order" ? ("order" as const) : ("quote" as const), ownFile: Boolean(e.own_file), changed: Boolean(e.changed) })),
      Boolean(call),
    );
    if (!lead.hot) return;
    const { sendHotLeadMail } = await import("@/modules/trial_demo/server/mail.server");
    await sendHotLeadMail(plantId, lead.why);
  } catch (error) {
    console.error("hot lead mail", error instanceof Error ? error.message : error);
  }
}

/**
 * "Request a call" (בעלים 24.10, סעיף 8): הצעד הבא אחרי הצעה או הזמנה — שיחה שמחליפה את מחירון הדוגמה במחירון שלו.
 * לא שולח מייל לקונה; מסמן את הליד Call (חם מצילום בלבד), ומכאן המייל לבעלים של אות הזהב אם עוד לא נשלח.
 * מותר גם אחרי הנעילה (זה לא נתון של המפעל). פעם אחת — לחיצה שנייה לא משנה.
 */
export const requestTrialCall = createServerFn({ method: "POST" })
  .middleware([trialAuthMiddleware])
  .handler(async ({ context }): Promise<Result<{ callRequestedAt: string }>> => {
    return settleTrial(async () => {
      const member = await trialMember(context.userId);
      const sql = await getSql();
      await sql`update trial_plants set call_requested_at = now() where plant_id = ${member.plantId} and call_requested_at is null`;
      const row = await trialRow(member.plantId);
      await mailIfHot(member.plantId);
      return { callRequestedAt: new Date(row.call_requested_at ?? new Date()).toISOString() };
    });
  });

/* ───────────── Price a pack: צילום המארז ───────────── */

type PhotoImage = { bytes: Buffer; mediaType: string };
type PhotoReader = (images: PhotoImage[]) => Promise<PhotoReply>;
let photoReader: PhotoReader | null = null;

/** בדיקות: תשובה מדומה של זיהוי הקופסה (במקום המודל). null — המודל האמיתי */
export function useTrialPhotoReader(reader: PhotoReader | null): void {
  photoReader = reader;
}

/** pack — מה שזוהה (null: לא זוהתה קופסה — הדוגמה נפתחת בכל זאת); svg — קו הסכין שנבנה */
export type TrialPackAnswer = { fileId: string; used: number; limit: number; pack: TrialPack | null; svg: string; error: string };

/**
 * צילום מארז (1–3 תמונות של אותה קופסה): קריאה אחת מתוך 8 — נספרת גם כשלא זוהה. סגנון מוכר → המידות שלו; קופסה אחרת →
 * קו סכין מהתמונה (photoBlank). הקו נבנה במחולל ומסודר על הגיליון של המכונה שנבחרה → יחידות במבלט. לא נפתחת הזמנה.
 */
export const trialPackPhoto = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const list = Array.isArray(o.images) ? o.images : [];
    return { images: list.slice(0, 3).map((x) => ({ type: str(obj(x).type, 40), data: str(obj(x).data, 2_500_000) })).filter((x) => x.data), machineId: str(o.machineId, 10) };
  })
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<TrialPackAnswer>> => {
    return settleTrial(async () => {
      const member = await trialMember(context.userId);
      const row = await trialRow(member.plantId);
      const t = trialText(trialLangOf(row.lang));
      requireOpen(row, t);
      if (!data.images.length) throw new MesError(t.packNoPhoto);
      const { isBotRequest } = await import("@/lib/auth/bot-check.server");
      if (await isBotRequest()) throw new MesError(t.botBlocked);
      const taken = await takeTrialReading(member, { kind: "pack", name: "pack-photo", mime: data.images[0]!.type });
      const machine = pickMachine(readMachines(row.machines), data.machineId);
      let pack: TrialPack | null = null;
      let svg = "";
      try {
        const core = await import("@/lib/mes/pack-pricing.server");
        const images = data.images.map((img) => ({ bytes: Buffer.from(img.data, "base64"), mediaType: img.type }));
        const box = await core.recognizeBox(images, { plantId: await homePlantId(), who: "agent", ...(photoReader ? { read: photoReader } : {}) });
        if (box.kind !== "retry") {
          const style = box.kind === "box" ? box.style : "photoBlank";
          const params: GenParams = box.kind === "box" ? { L: box.L, W: box.W, D: box.D, material: box.material, ...(box.photoHoles ? { photoHoles: box.photoHoles } : {}) } : { description: box.description };
          svg = box.svg;
          // סידור על הגיליון של כל מכונה דלוקה — החלפת מכונה בדוגמה לוקחת את הסידור שלה, לא הערכה
          const sheets = [...new Set([machine.sheet, ...readMachines(row.machines).filter((m) => m.on).map((m) => m.sheet)])];
          const layouts: TrialLayout[] = [];
          for (const sheet of sheets) {
            const got = await core.nestBox(style, params, SHEETS[sheet], "trial");
            if (got.ups > 0) layouts.push({ sheet, ups: got.ups, metrics: got.metrics });
          }
          pack = {
            style,
            L: box.kind === "box" ? box.L : 0,
            W: box.kind === "box" ? box.W : 0,
            D: box.kind === "box" ? box.D : 0,
            size: box.kind === "blank" ? box.size : "",
            ups: layouts.find((l) => l.sheet === machine.sheet)?.ups ?? 0,
            sheet: machine.sheet,
            glue: packGlue(style),
            layouts,
            params,
          };
        }
      } catch {
        pack = null;
        svg = "";
      }
      const summary: TrialRead | null = pack ? { customer: "", orderNo: "", lines: [], pack } : null;
      const sql = await getSql();
      await sql`
        update trial_files set ok = ${Boolean(pack)}, summary = ${summary ? JSON.stringify(summary) : ""}
        where id = ${taken.id} and plant_id = ${member.plantId}
      `;
      return { fileId: taken.id, used: taken.used, limit: taken.limit, pack, svg: pack ? svg : "", error: pack ? "" : t.packNotRead };
    });
  });

/* ───────────── Price a pack: מהאטלס ───────────── */

/** סוג באטלס של מפעל הניסיון: השם בשפת המסך, הצלמית, והמידות שמזינים (L / W / D) */
export type TrialAtlasStyle = { id: string; name: string; svg: string; params: { key: "L" | "W" | "D"; def: number | null }[] };

/**
 * האטלס — אותם סוגים ואותן צלמיות כמו בדף הסוכן (pack-pricing.server atlasStyles). בחירה מהאטלס לא קוראת ל־AI ולא נספרת
 * בקריאות. סוג בלי מידות להזנה (קו סכין מתמונה) — לא באטלס.
 */
export const trialAtlas = createServerFn({ method: "GET" })
  .middleware([trialAuthMiddleware])
  .handler(async ({ context }): Promise<Result<TrialAtlasStyle[]>> => {
    return settleTrial(async () => {
      const member = await trialMember(context.userId);
      const lang = trialLangOf((await trialRow(member.plantId)).lang);
      const { atlasStyles } = await import("@/lib/mes/pack-pricing.server");
      return (await atlasStyles())
        .filter((s) => s.params.length && s.id !== "photoBlank")
        .map((s) => ({ id: s.id, name: lang === "en" ? (STYLE_EN[s.id] ?? s.short) : s.short, svg: s.svg, params: s.params.map((p) => ({ key: p.key as "L" | "W" | "D", def: p.def })) }));
    });
  });

/**
 * קופסה מהאטלס: הסוג והמידות שהקונה הזין → אותו קו סכין ואותו סידור על הגיליון של כל מכונה דלוקה שלו כמו בצילום — בלי
 * קריאה מתוך 8 (אין AI). מחזיר את מה שנקרא (pack) ואת קו הסכין.
 */
export const trialPackBox = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const mm = (v: unknown) => Math.round(Number(v) || 0);
    return { style: str(o.style, 40), L: mm(o.L), W: mm(o.W), D: mm(o.D), machineId: str(o.machineId, 10) };
  })
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ pack: TrialPack; svg: string }>> => {
    return settleTrial(async () => {
      const member = await trialMember(context.userId);
      const row = await trialRow(member.plantId);
      const t = trialText(trialLangOf(row.lang));
      requireOpen(row, t);
      const core = await import("@/lib/mes/pack-pricing.server");
      const style = (await core.atlasStyles()).find((s) => s.id === data.style && s.id !== "photoBlank");
      if (!style) throw new MesError(t.packNotRead);
      const dims: Record<string, number> = { L: data.L, W: data.W, D: data.D };
      if (style.params.some((p) => !(dims[p.key]! >= 5 && dims[p.key]! <= 2000))) throw new MesError(t.atlasSizes);
      const params: GenParams = { L: data.L, W: data.W, D: data.D, material: "duplex" };
      const machine = pickMachine(readMachines(row.machines), data.machineId);
      const sheets = [...new Set([machine.sheet, ...readMachines(row.machines).filter((m) => m.on).map((m) => m.sheet)])];
      const layouts: TrialLayout[] = [];
      for (const sheet of sheets) {
        const got = await core.nestBox(style.id, params, SHEETS[sheet], "trial");
        if (got.ups > 0) layouts.push({ sheet, ups: got.ups, metrics: got.metrics });
      }
      if (!layouts.length) throw new MesError(t.atlasNoFit);
      return {
        pack: { style: style.id, L: data.L, W: data.W, D: data.D, size: "", ups: layouts.find((l) => l.sheet === machine.sheet)?.ups ?? 0, sheet: machine.sheet, glue: packGlue(style.id), layouts, params },
        svg: await core.boxSvg(style.id, params),
      };
    });
  });

/* ───────────── Open an order ───────────── */

/**
 * אישור ההזמנה: אותה פתיחת הזמנה של המערכת (לקוח, מספור, שורה = פקע, קובץ ההזמנה) — במפעל הניסיון בלבד.
 * הקובץ נשמר רק כשהוא הקובץ שהמפעל קרא (קריאה שלו). נרשם אם הקובץ שלו — מכאן "ליד חם".
 */
export const confirmTrialOrder = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const lines = (Array.isArray(o.lines) ? o.lines : []).slice(0, 12).map((item) => {
      const row = obj(item);
      const due = str(row.due, 10);
      return { itemCode: str(row.itemCode, 60), description: str(row.description, 400), qty: num(row.qty), due: ISO_DAY.test(due) ? due : "" };
    });
    return {
      fileId: str(o.fileId, 80),
      machineId: str(o.machineId, 10),
      customer: str(o.customer, 120),
      orderNo: str(o.orderNo, 80),
      lines,
      fileName: str(o.fileName, 180),
      fileMime: str(o.fileMime, 80),
      fileData: str(o.fileData, 8_000_001),
    };
  })
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ orderCode: string; jobNos: string[]; jobs: { woId: string; woNo: string }[] }>> => {
    return settleTrial(async () => {
      const member = await trialMember(context.userId);
      const row = await trialRow(member.plantId);
      const t = trialText(trialLangOf(row.lang));
      requireOpen(row, t);
      const lines = data.lines.filter((line) => line.qty > 0 || line.itemCode || line.description);
      if (!lines.length || lines.some((line) => line.qty <= 0 || (!line.itemCode && !line.description))) throw new MesError(t.needLine);
      const sql = await getSql();
      const opened = Number((await sql<{ n: number }>`select count(distinct order_no)::int as n from orders where plant_id = ${member.plantId}`)[0]?.n);
      if (opened >= TRIAL_MAX_ORDERS) throw new MesError(t.tooManyOrders);
      const file = data.fileId
        ? (await sql<{ id: string }>`select id from trial_files where id = ${data.fileId} and plant_id = ${member.plantId} and kind = 'order'`)[0]
        : undefined;
      const orderNo = data.orderNo || `EX-${1001 + opened}`;
      const taken = await sql<{ n: number }>`select count(*)::int as n from orders where plant_id = ${member.plantId} and order_no = ${orderNo}`;
      if (Number(taken[0]?.n) > 0) throw new MesError(t.orderTaken(orderNo));
      const machines = readMachines(row.machines);
      const machine = pickMachine(machines, data.machineId);
      const result = await openPurchaseOrder(
        member,
        purchaseOrderInput({
          customer: data.customer || t.exampleCustomer,
          orderNo,
          dueDate: lines.find((line) => line.due)?.due || trialDue(trialTimeZone(row.country)),
          orderSource: "הזמנת רכש",
          spec: emptySpec(),
          lines: lines.map((line) => ({ itemCode: line.itemCode, description: line.description, qty: line.qty, due: line.due })),
          registerCustomer: true,
          ...(file && data.fileData ? { fileName: data.fileName || "order", fileMime: data.fileMime, fileData: data.fileData } : {}),
        }),
      );
      await sql`
        insert into trial_events (id, plant_id, kind, file_id, own_file, changed, ref, machine)
        values (${crypto.randomUUID()}, ${member.plantId}, 'order', ${file?.id ?? ""}, ${Boolean(file)}, ${false}, ${result.orderCode}, ${machineTag(machines, machine)})
      `;
      // הפקעות עולות לרצפה (api/trial-floor.ts): ניתוב על התחנות שלו, קדם דפוס עובר מעצמו, ממתינות בתחנה הראשונה שמייצרת
      const stations = readStations(row.stations);
      const orderLines = await sql<{ id: string }>`select id from orders where plant_id = ${member.plantId} and order_code = ${result.orderCode} and not aux order by job_no`;
      const jobs = await withTransaction(async (tx) => {
        const out: { woId: string; woNo: string }[] = [];
        for (const line of orderLines) out.push(await putOnFloor(tx, member, line.id, stations, t));
        return out;
      });
      await mailIfHot(member.plantId);
      return { orderCode: result.orderCode, jobNos: result.jobNos, jobs };
    });
  });

/* ───────────── הקריאות (readOrderStream) ───────────── */

/**
 * קריאה אחת מתוך 8 (צילום אריזה / מסמך הזמנה): נספרת לפני הקריאה, גם אם תיכשל — קריאה, לא פקע.
 * נעול אחרי 30 יום. במקביל בכל האתר — עד TRIAL_READINGS_PER_DAY ביום.
 */
export async function takeTrialReading(member: Member, file: { kind: "pack" | "order"; name: string; mime: string }): Promise<{ id: string; used: number; limit: number }> {
  const row = await trialRow(member.plantId);
  const t = trialText(trialLangOf(row.lang));
  requireOpen(row, t);
  // הקריאות (AI, עולות כסף) — רק אחרי אישור המייל. הדוגמה עובדת גם בלי
  if (!row.email_verified_at) throw new MesError(t.verifyFirst(row.email));
  const sql = await getSql();
  const today = Number((await sql<{ n: number }>`select count(*)::int as n from trial_files where created_at > now() - interval '1 day'`)[0]?.n);
  if (today >= TRIAL_READINGS_PER_DAY) throw new MesError(t.readBusy);
  const took = await sql<{ readings: number; reading_limit: number }>`
    update trial_plants set readings = readings + 1
    where plant_id = ${member.plantId} and readings < reading_limit and locks_at > now()
    returning readings, reading_limit
  `;
  if (!took[0]) throw new MesError(trialLocked((await trialRow(member.plantId)).locks_at) ? t.locked : t.noReadings);
  const id = crypto.randomUUID();
  await sql`
    insert into trial_files (id, plant_id, kind, name, mime) values (${id}, ${member.plantId}, ${file.kind}, ${file.name.slice(0, 180)}, ${file.mime.slice(0, 80)})
  `;
  return { id, used: Number(took[0].readings), limit: Number(took[0].reading_limit) };
}

/** סוף הקריאה: מה זוהה (לפתיחת הדוגמה ולשאלה אם נקרא) */
export async function finishTrialReading(plantId: string, fileId: string, pulled: PulledOrder | null): Promise<void> {
  const summary = summarizePulled(pulled);
  const sql = await getSql();
  await sql`
    update trial_files set ok = ${Boolean(summary)}, summary = ${summary ? JSON.stringify(summary) : ""}
    where id = ${fileId} and plant_id = ${plantId}
  `;
}

/* ───────────── לוח Trial plants ───────────── */

export type TrialPlantRow = {
  plantId: string;
  plantName: string;
  contactName: string;
  email: string;
  country: string;
  createdAt: string;
  lastAt: string;
  daysLeft: number;
  locked: boolean;
  /** מתי נמחק (60 יום אחרי הנעילה) */
  deletesAt: string;
  /** המייל אושר */
  verified: boolean;
  /** הסכים לקבל עדכונים (תיבה נפרדת בדלת) — רק אז פונים אליו בדיוור */
  marketing: boolean;
  readings: number;
  limit: number;
  /** המכונות הדלוקות: שם (ריק — מכונה N) וגיליון */
  machines: NonNullable<Tag>[];
  /** התחנות שסימן */
  stations: string[];
  /** מה שענה בפס (תחום, עובדים, מה רץ היום, תפקיד); null — לא ענה */
  profile: TrialProfile | null;
  /** שמר / אישר רק על הדוגמה — לא קרא אף קובץ משלו */
  sampleOnly: boolean;
  /** לחץ "Request a call" — מתי (null — לא) */
  callRequestedAt: string | null;
  files: number;
  filesRead: number;
  quotes: number;
  quotesChanged: number;
  orders: number;
  hot: boolean;
  why: string;
};

/** הלוח: כל מפעלי הניסיון, חמים קודם. רק לבעלים של אות הזהב (מפעל הבית) — לא לבעלים של מפעל אחר; מפעל ניסיון נדחה כבר בשער */
export const listTrialPlants = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<TrialPlantRow[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      if (member.plantId !== (await homePlantId())) throw new MesError("אין גישה");
      const sql = await getSql();
      const plants = await sql<{
        plant_id: string;
        plant_name: string;
        contact_name: string;
        email: string;
        country: string;
        machines: string;
        stations: string;
        profile: string;
        readings: number;
        reading_limit: number;
        created_at: string | Date;
        locks_at: string | Date;
        email_verified_at: string | Date | null;
        marketing_ok: boolean;
        call_requested_at: string | Date | null;
        last_at: string | Date;
        files: number;
        files_read: number;
        quotes: number;
        orders: number;
      }>`
        select t.plant_id, p.name as plant_name, t.contact_name, t.email, t.country, t.machines, t.stations, t.profile, t.readings, t.reading_limit,
               t.created_at, t.locks_at, t.email_verified_at, t.marketing_ok, t.call_requested_at,
               greatest(t.created_at,
                        (select max(f.created_at) from trial_files f where f.plant_id = t.plant_id),
                        (select max(e.created_at) from trial_events e where e.plant_id = t.plant_id)) as last_at,
               (select count(*)::int from trial_files f where f.plant_id = t.plant_id) as files,
               (select count(*)::int from trial_files f where f.plant_id = t.plant_id and f.ok) as files_read,
               (select count(*)::int from quotes q where q.plant_id = t.plant_id) as quotes,
               (select count(distinct o.order_no)::int from orders o where o.plant_id = t.plant_id) as orders
        from trial_plants t join plants p on p.id = t.plant_id
        order by t.created_at desc
        limit 500
      `;
      const events = await sql<{ plant_id: string; kind: string; own_file: boolean; changed: boolean }>`
        select e.plant_id, e.kind, e.own_file, e.changed from trial_events e join trial_plants t on t.plant_id = e.plant_id
      `;
      const rows = plants.map((p): TrialPlantRow => {
        const mine = events.filter((e) => e.plant_id === p.plant_id).map((e) => ({ kind: e.kind === "order" ? ("order" as const) : ("quote" as const), ownFile: Boolean(e.own_file), changed: Boolean(e.changed) }));
        const lead = hotLead(mine, Boolean(p.call_requested_at));
        const all = readMachines(p.machines);
        return {
          plantId: p.plant_id,
          plantName: p.plant_name,
          contactName: p.contact_name,
          email: p.email,
          country: p.country,
          createdAt: new Date(p.created_at).toISOString(),
          lastAt: new Date(p.last_at ?? p.created_at).toISOString(),
          daysLeft: trialDaysLeft(p.locks_at),
          locked: trialLocked(p.locks_at),
          deletesAt: trialDeletesAt(p.locks_at).toISOString(),
          verified: Boolean(p.email_verified_at),
          marketing: Boolean(p.marketing_ok),
          callRequestedAt: p.call_requested_at ? new Date(p.call_requested_at).toISOString() : null,
          readings: Number(p.readings) || 0,
          limit: Number(p.reading_limit) || TRIAL_READINGS,
          machines: all.filter((m) => m.on).map((m) => ({ name: m.name, n: all.indexOf(m) + 1, sheet: m.sheet })),
          stations: Object.entries(readStations(p.stations))
            .filter(([, on]) => on)
            .map(([id]) => id),
          profile: readProfile(p.profile),
          sampleOnly: mine.length > 0 && !(Number(p.files) > 0),
          files: Number(p.files) || 0,
          filesRead: Number(p.files_read) || 0,
          quotes: Number(p.quotes) || 0,
          quotesChanged: mine.filter((e) => e.kind === "quote" && e.changed).length,
          orders: Number(p.orders) || 0,
          hot: lead.hot,
          why: lead.why,
        };
      });
      // ביקשו שיחה קודם, אחר כך חמים, ואז לפי הפעילות האחרונה
      return rows.sort((a, b) => Number(Boolean(b.callRequestedAt)) - Number(Boolean(a.callRequestedAt)) || Number(b.hot) - Number(a.hot) || b.lastAt.localeCompare(a.lastAt));
    });
  });
