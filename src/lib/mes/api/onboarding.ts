/**
 * פתיחת מפעל עצמאית — /start (הבעלים 8.12.2026: "אני רוצה מערכת עובדת בתוך כמה ימים"; docs/platform/22-self-service-onboarding.md).
 * מפעל לקוח אמיתי (לא ניסיון) באותו מסד: plant_id חדש, וכל טבלה כבר לפי plant_id. אות הזהב ומפעלי הניסיון לא משתנים.
 *
 * • startOnboarding (ציבורי): שלב 1 — שם, מייל, סיסמה. אותן הגנות כמו הדלת של הניסיון (startTrial): Vercel BotID, מלכודת לרובוטים,
 *   הגבלה לכתובת IP וליום, מייל שכבר רשום (גם של אות הזהב) נדחה. נוצר משתמש רגיל (לא "trial-…") בלי מפעל, ושורת מסע
 *   (onboarding_journeys) עם השעון של 30 הדקות. נשלח קישור לאישור המייל מה־OUT של GOLD FLOW. הדפדפן נכנס אחר כך עם המייל והסיסמה.
 * • verifyOnboardingEmail (ציבורי, מהקישור) / resendOnboardingVerify: אישור המייל. בלי אישור המפעל לא נפתח.
 * • onboardingState: איפה המסע עומד (השלב, הטיוטה, המייל אושר?, השעון). משתמש של מפעל — "member"; בלי מסע — "none".
 * • saveOnboardingStep: שמירת הטיוטה אחרי כל שלב (rules/onboarding.ts readDraft) — אשף שנעצר ממשיך מאותה נקודה.
 * • finishOnboarding: "פתיחת המפעל" — טרנזקציה אחת: מפעל (edition 'pilot', מדינה, מטבע, אזור זמן, שפה, לוגו; מתגי הקליטה כבויים —
 *   אין לו תיבת מייל), הפותח בעלים, plant_stages (התחנות שנשארו ברשימה — פעילות, בסדר שלה, עם "אצל ספק"; מובנות שנמחקו — כבויות;
 *   ושלבים חדשים), מכונות, הצוות (משתמשים כמו
 *   createOperator: עובד עם שם משתמש וקוד בן 4 ספרות, מנהל עם מייל וסיסמה זמנית), plant_modules, והמסע מסומן נפתח.
 *   תקלה באמצע — שום דבר לא נשאר (גם לא משתמשי הצוות), והמסע ממשיך מאותה נקודה. לחיצה שנייה — אותו מפעל, בלי כפילות.
 *   הסיסמאות הזמניות חוזרות פעם אחת, לכרטיסי הכניסה שבמסך; נשמר רק הגיבוב.
 * • pilotChecklist: הרשימה במסך הבית של בעלי מפעל חדש (פקע ראשונה, פרטי חברה, לקוחות, מדפסות, חשבשבת). הפקע / ההזמנה הראשונה
 *   מסמנת את first_action_at במסע (מסמך 22 §1).
 *
 * לא עושה: לא נוגע באות הזהב או במפעל אחר, לא זורע נתוני הדגמה, לא מדליק מודול שצריך חשבשבת / מערכת ישנה / וואטסאפ / אישור של הבעלים,
 * לא שולח מייל לצוות, ולא כותב לחשבשבת.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware, publicMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { BUILTIN_CENTERS } from "@/lib/mes/catalog";
import { CENTER_EN } from "@/lib/mes/trial-mail-hook";
import { workerEmail } from "@/lib/mes/rules/worker-login";
import { vatOfCountry } from "@/lib/mes/rules/plant-locale";
import {
  checklist,
  companyReady,
  financeRequest,
  draftSuppliers,
  draftProblems,
  emptyDraft,
  isEmail,
  memberRoleOf,
  readDraft,
  resumeStep,
  startLangOf,
  usernameFrom,
  START_DEADLINE_MINUTES,
  START_EDITION,
  START_MODULES,
  START_PER_DAY,
  START_PER_IP_DAY,
  START_VERIFY_GAP_SECONDS,
  START_VERIFY_HOURS,
  START_VERIFY_MAX_SENDS,
  IT_CODE_HOURS,
  IT_INVITE_GAP_SECONDS,
  IT_INVITES_PER_DAY,
  SHIP,
  FLOOR_STEP,
  SERVER_STEP,
  START_STEPS,
  serverGate,
  stepProblems,
  type ChecklistItem,
  type StartDraft,
  type StartLang,
} from "@/lib/mes/rules/onboarding";
import { MesError, obj, plantHasModule, requireMember, requireRole, settle, str, type Result } from "./core";
import type { ServerDownload } from "@/lib/mes/rules/gold-server-release";
import type { BackupFacts, SecurityFacts, StorageFacts } from "@/lib/mes/rules/gold-server";

const settleStart = <T>(fn: () => Promise<T>) => settle(fn, "start.err.failed");

type JourneyRow = {
  id: string;
  user_id: string;
  plant_id: string | null;
  lang: string;
  step: number;
  draft: unknown;
  email_verified_at: string | Date | null;
  plant_ready_at: string | Date | null;
  started_at: string | Date;
  deadline_at: string | Date;
  verify_sends: number;
};

async function journeyOf(sql: Sql, userId: string): Promise<JourneyRow | null> {
  return (
    (await sql<JourneyRow>`
      select id, user_id, plant_id, lang, step, draft, email_verified_at, plant_ready_at, started_at, deadline_at, verify_sends
      from onboarding_journeys where user_id = ${userId}
    `)[0] ?? null
  );
}

/** המסע של המשתמש, כשהמפעל עוד לא נפתח (גם כשכבר נוצר וממתין, אחרי שלב 3). אחרת — שגיאה */
async function openJourney(sql: Sql, userId: string): Promise<JourneyRow> {
  const j = await journeyOf(sql, userId);
  if (!j) throw new MesError("start.err.noJourney");
  if (j.plant_ready_at) throw new MesError("start.err.alreadyOpen");
  return j;
}

const iso = (v: string | Date | null) => (v ? new Date(v).toISOString() : "");

/* ───────────── מיילים (OUT של GOLD FLOW, כמו הניסיון) ───────────── */

async function sendVerify(to: string, name: string, lang: StartLang, token: string): Promise<boolean> {
  const { loadBook, makeT } = await import("@/lib/i18n/t");
  await loadBook(lang);
  const { t } = makeT(lang);
  const mail = await import("@/lib/mes/trial-mail-hook");
  const url = `${await mail.outSiteUrl()}/start/verify?token=${encodeURIComponent(token)}&lang=${lang}`;
  return mail.sendOutMail(
    to,
    lang === "he" ? "he" : "en",
    { subject: t("start.mail.subject"), intro: t("start.mail.intro", { name }), link: { url, label: t("start.mail.link") }, note: t("start.mail.note") },
    "start verify",
  );
}

/* ───────────── שלב 1: החשבון ───────────── */

export const startOnboarding = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      name: str(o.name, 80),
      email: str(o.email, 120).toLowerCase(),
      password: typeof o.password === "string" ? o.password.slice(0, 200) : "",
      lang: startLangOf(o.lang),
      consent: o.consent === true,
      // מלכודת לרובוטים: שדה שאדם לא רואה
      website: str(o.website, 200),
      // הקישור מההזמנה (הבעלים 9.12: "אני אשלח לינק ללקוח לפתיחה"): בלעדיו /start לא פותח חשבון
      invite: str(o.invite, 80),
    };
  })
  .middleware([publicMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ mailSent: boolean }>> => {
    return settleStart(async () => {
      if (data.website) throw new MesError("start.err.failed");
      const { isBotRequest } = await import("@/lib/auth/bot-check.server");
      if (await isBotRequest()) throw new MesError("start.err.bot");
      if (data.name.length < 2) throw new MesError("start.err.name");
      if (!isEmail(data.email)) throw new MesError("start.err.email");
      if (data.password.length < 8) throw new MesError("start.err.password");
      if (!data.consent) throw new MesError("start.err.consent");
      const { looksLikeInvite, unconfirmedAbandoned } = await import("@/lib/mes/rules/invites");
      if (!looksLikeInvite(data.invite)) throw new MesError("start.err.inviteOnly");
      const sql = await getSql();
      const ipHash = (context as { ipHash?: string }).ipHash ?? "";
      const day = (await sql<{ total: number; here: number }>`
        select count(*)::int as total, count(*) filter (where ${ipHash} <> '' and ip_hash = ${ipHash})::int as here
        from onboarding_journeys where started_at > now() - interval '1 day'
      `)[0];
      if (Number(day?.here) >= START_PER_IP_DAY) throw new MesError("start.err.tooManyHere");
      if (Number(day?.total) >= START_PER_DAY) throw new MesError("start.err.busy");
      // מייל קיים (גם של אות הזהב או של מפעל ניסיון) — לא מצטרפים אליו ולא משנים אותו. חריג אחד (סגירת "תפיסת מייל"): חשבון שנפתח
      // כאן ולא אישר את המייל תוך 24 שעות, בלי מפעל ובלי שיוך למפעל — נטוש. המייל שלו מתפנה (החשבון נמחק באותה טרנזקציה)
      const owners = await sql<{ id: string; journey: boolean; members: number; email_verified_at: string | Date | null; plant_id: string | null; started_at: string | Date | null }>`
        select u.id, j.id is not null as journey, (select count(*)::int from members m where m.user_id = u.id) as members,
               j.email_verified_at, j.plant_id, j.started_at
        from "user" u left join onboarding_journeys j on j.user_id = u.id where lower(u.email) = ${data.email}
      `;
      const stale = owners.find((u) => u.journey && Number(u.members) === 0 && u.started_at && unconfirmedAbandoned({ email_verified_at: u.email_verified_at, plant_id: u.plant_id, started_at: u.started_at }));
      if (owners.length > (stale ? 1 : 0)) throw new MesError("start.err.emailTaken");
      const { hashPassword } = await import("better-auth/crypto");
      const hash = await hashPassword(data.password);
      // משתמש רגיל של מפעל (לא "trial-…"): השער לא חוסם אותו, ועד שהמפעל נפתח אין לו members — אף פעולה של המערכת לא עונה לו
      const userId = crypto.randomUUID();
      const mail = await import("@/lib/signup/signup-shared.server");
      const verify = mail.newVerifyToken();
      const draft: StartDraft = emptyDraft(data.lang);
      const journeyId = crypto.randomUUID();
      const { claimInvite, noteRefused } = await import("./invites");
      try {
        await withTransaction(async (tx) => {
          // re-checked in the delete itself: an owner who confirms, or whose plant opens, between the check and here keeps the account
          if (stale)
            await tx`
              delete from "user" where id = ${stale.id} and not exists (select 1 from members m where m.user_id = ${stale.id})
                and exists (select 1 from onboarding_journeys j where j.user_id = ${stale.id} and j.email_verified_at is null and j.plant_id is null)
            `;
          // ההזמנה נוצלת כאן, באותה טרנזקציה: נכשל משהו — ההזמנה לא נשרפת
          const invite = await claimInvite(tx, data.invite, { userId, journeyId, ipHash });
          if (invite.hint) draft.factory.name = invite.hint;
          await tx`
            insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
            values (${userId}, ${data.name}, ${data.email}, ${false}, now(), now())
          `;
          await tx`
            insert into "account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt")
            values (${crypto.randomUUID()}, ${userId}, ${"credential"}, ${userId}, ${hash}, now(), now())
          `;
          await tx`
            insert into onboarding_journeys (id, user_id, lang, step, draft, ip_hash, verify_hash, verify_sent_at, verify_sends, deadline_at, invite_id)
            values (${journeyId}, ${userId}, ${data.lang}, ${2}, ${JSON.stringify(draft)}::jsonb, ${ipHash}, ${verify.hash}, now(), ${1},
                    now() + make_interval(mins => ${START_DEADLINE_MINUTES}), ${invite.id})
          `;
        });
      } catch (error) {
        if (error instanceof MesError && error.message.startsWith("start.err.invite")) {
          await noteRefused(sql, data.invite, error.message, ipHash);
          throw error;
        }
        // אותו מייל נרשם באותו רגע
        const again = await sql<{ n: number }>`select count(*)::int as n from "user" where lower(email) = ${data.email}`;
        if (Number(again[0]?.n) > 0) throw new MesError("start.err.emailTaken");
        throw error;
      }
      // לא נשלח (אין תיבה מחוברת) — האשף ממשיך, ובמסך "שלחו שוב"
      const mailSent = await sendVerify(data.email, data.name, data.lang, verify.token);
      return { mailSent };
    });
  });

/** הקישור מהמייל: 48 שעות, לשימוש אחד. לא צריך להיות מחובר (הקישור הוא ההוכחה) */
export const verifyOnboardingEmail = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ token: str(obj(input).token, 200) }))
  .middleware([publicMiddleware])
  .handler(async ({ data }): Promise<Result<{ lang: StartLang }>> => {
    return settleStart(async () => {
      if (!data.token) throw new MesError("start.err.verifyBad");
      const { verifyHash } = await import("@/lib/signup/signup-shared.server");
      const sql = await getSql();
      const done = await sql<{ user_id: string; lang: string }>`
        update onboarding_journeys set email_verified_at = now(), verify_hash = '', updated_at = now()
        where verify_hash = ${verifyHash(data.token)} and verify_hash <> '' and email_verified_at is null
          and verify_sent_at > now() - make_interval(hours => ${START_VERIFY_HOURS})
        returning user_id, lang
      `;
      if (!done[0]) throw new MesError("start.err.verifyBad");
      await sql`update "user" set "emailVerified" = ${true}, "updatedAt" = now() where id = ${done[0].user_id}`;
      return { lang: startLangOf(done[0].lang) };
    });
  });

/** "שלחו את הקישור שוב": קישור חדש (הקודם מפסיק לעבוד), לא יותר מפעם בדקה, עד 5 */
export const resendOnboardingVerify = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ sent: boolean }>> => {
    return settleStart(async () => {
      const sql = await getSql();
      const j = await openJourney(sql, context.userId);
      if (j.email_verified_at) return { sent: false };
      const mail = await import("@/lib/signup/signup-shared.server");
      const verify = mail.newVerifyToken();
      const took = await sql<{ verify_sends: number }>`
        update onboarding_journeys set verify_hash = ${verify.hash}, verify_sent_at = now(), verify_sends = verify_sends + 1, updated_at = now()
        where id = ${j.id} and email_verified_at is null and verify_sends < ${START_VERIFY_MAX_SENDS}
          and (verify_sent_at is null or verify_sent_at < now() - make_interval(secs => ${START_VERIFY_GAP_SECONDS}))
        returning verify_sends
      `;
      if (!took[0]) throw new MesError(Number(j.verify_sends) >= START_VERIFY_MAX_SENDS ? "start.err.verifyTooMany" : "start.err.verifyWait");
      const user = (await sql<{ email: string; name: string }>`select email, name from "user" where id = ${context.userId}`)[0];
      const sent = user ? await sendVerify(user.email, user.name, startLangOf(j.lang), verify.token) : false;
      if (!sent) throw new MesError("start.err.mailFailed");
      return { sent: true };
    });
  });

/* ───────────── שלב 5: GOLD FLOW Server ───────────── */

/** שרת של המפעל (מחשב של המפעל, לא מנותק) שאמר hello */
async function plantHelloed(sql: Sql, plantId: string): Promise<boolean> {
  const rows = await sql<{ n: number }>`
    select count(*)::int as n from servers where plant_id = ${plantId} and kind = 'plant' and revoked_at is null and last_hello_at is not null
  `.catch(() => [{ n: 0 }]);
  return Number(rows[0]?.n) > 0;
}

/** אפשר להתקין עכשיו: יש גרסה מפורסמת להורדה, וחיבור השרתים מוגדר באתר */
async function installable(sql: Sql): Promise<{ download: ServerDownload; configured: boolean }> {
  const lib = await import("@/lib/mes/gold-server.server");
  const download = await lib.serverDownload(sql).catch(() => null);
  return { download, configured: lib.serversConfigured() };
}

/** שלב 5: "" — מותר להמשיך (השרת התחבר, או שבחרו במפורש להמשיך בלי) */
async function serverCheck(sql: Sql, plantId: string, draft: StartDraft): Promise<"" | "start.err.serverFirst"> {
  const helloed = await plantHelloed(sql, plantId);
  if (helloed) return "";
  return serverGate({ helloed, later: draft.serverLater });
}

/** שרת אחד של המפעל, ומה שהוא דיווח — לבדיקה "הכל תקין" (rules/server-checks) */
export type StartServerRow = {
  id: string;
  name: string;
  computer: string;
  roles: string[];
  lastHelloAt: string | null;
  modules: string[];
  moduleStates: Record<string, string>;
  diskFreeGb: number | null;
  version: string;
  printersFound: number;
  cache: StorageFacts | null;
  security: SecurityFacts | null;
  /** עותק הגיבוי המקומי (status.modules.backup): live והיום החדש ביותר, לשורת הגיבוי בחלק 5 */
  backup: BackupFacts | null;
};

export type StartServerView = {
  download: ServerDownload;
  configured: boolean;
  /** השרתים של המפעל (לא מנותקים) */
  servers: StartServerRow[];
  helloed: boolean;
  now: string;
  /** מסכי הכניסה (שעון נוכחות) של המפעל — לכל אחד קישור ברשת המקומית לשרת. ריק כשמודול הנוכחות כבוי */
  entrances: { id: string; name: string }[];
};

/** בעלים של המפעל הממתין (או שכבר נפתח) */
async function startOwner(userId: string) {
  const member = await requireMember(userId);
  requireRole(member, "owner");
  return member;
}

/** מסכי הכניסה הפעילים (attendance_devices), רק כשמודול הנוכחות דולק */
async function entranceDevices(sql: Sql, plantId: string): Promise<{ id: string; name: string }[]> {
  if (!(await plantHasModule(plantId, "attendance", sql))) return [];
  const rows = await sql<{ id: string; name: string }>`select id::text as id, name from attendance_devices where plant_id = ${plantId} and revoked_at is null order by created_at, name`;
  return rows.map((r) => ({ id: r.id, name: r.name }));
}

/** שלב 5: מה להוריד, האם החיבור מוגדר, והשרתים של המפעל — המסך שואל שוב עד שהשרת אומר hello */
export const startServerState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<StartServerView>> => {
    return settleStart(async () => {
      const member = await startOwner(context.userId);
      const sql = await getSql();
      const lib = await import("@/lib/mes/gold-server.server");
      const [inst, views, entrances] = await Promise.all([installable(sql), lib.serverViews(sql, member.plantId), entranceDevices(sql, member.plantId)]);
      const servers = views
        .filter((v) => v.kind === "plant" && !v.revokedAt)
        .map((v): StartServerRow => ({
          id: v.id,
          name: v.name,
          computer: v.computer,
          roles: v.roles,
          lastHelloAt: v.lastHelloAt,
          modules: v.modules,
          moduleStates: v.moduleStates,
          diskFreeGb: v.diskFreeGb,
          version: v.version,
          printersFound: v.printers.local.length + v.printers.network.length,
          cache: v.cache,
          security: v.security,
          backup: v.backup,
        }));
      return { ...inst, servers, helloed: servers.some((v) => v.lastHelloAt), now: new Date().toISOString(), entrances };
    });
  });

/** שלב 5: קוד חיבור למפעל הזה (מחשב של המפעל — kind plant), כמו "הוספת שרת" בניהול ← שרתים */
export const startPairCode = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ code: string; expiresAt: string }>> => {
    return settleStart(async () => {
      const member = await startOwner(context.userId);
      const sql = await getSql();
      const lib = await import("@/lib/mes/gold-server.server");
      try {
        const made = await lib.createPairCode(sql, { plantId: member.plantId, userId: member.userId, profile: "customer-default", name: `${member.plantName} · GOLD FLOW Server`.slice(0, 60) });
        return { code: made.code, expiresAt: made.expiresAt };
      } catch (e) {
        if (e instanceof lib.ServerAdminError && e.message === "not-configured") throw new MesError("start.err.serversOff");
        throw e;
      }
    });
  });

/**
 * שלב 5: "שלחו את הקישור לאיש ה־IT" — מייל מה־OUT של GOLD FLOW לכתובת שהבעלים הקליד: הורדה, תעודה, בדיקת SHA-256, מה לעשות באנטי־וירוס,
 * ומה אם אין הרשאות מנהל — וקוד חיבור של המפעל הזה, בתוקף 24 שעות לשימוש אחד (כמו כל קוד חיבור: חמישה ניסיונות והוא נשרף).
 * מי שיכול לשלוח: הבעלים של המפעל הממתין. הגבלות (המייל יוצא החוצה): אחד בדקה, שלושה ביום למפעל. אין טקסט חופשי בגוף המייל.
 */
export const sendServerToIT = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { to: str(o.to, 120).toLowerCase(), lang: o.lang === undefined ? null : startLangOf(o.lang) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ expiresAt: string }>> => {
    return settleStart(async () => {
      const member = await startOwner(context.userId);
      if (!isEmail(data.to)) throw new MesError("start.err.itEmail");
      const sql = await getSql();
      const lib = await import("@/lib/mes/gold-server.server");
      if (!lib.serversConfigured()) throw new MesError("start.err.serversOff");
      const inst = await installable(sql);
      if (!inst.download) throw new MesError("start.err.itNoRelease");
      // הגבלת קצב: נרשם לפני השליחה, כך ששתי לחיצות במקביל לא עוקפות אותה
      const taken = await sql<{ last_s: number | null; day: number }>`
        select extract(epoch from now() - max(sent_at))::int as last_s, count(*) filter (where sent_at > now() - interval '1 day')::int as day
        from start_it_invites where plant_id = ${member.plantId}
      `;
      if (taken[0]?.last_s != null && Number(taken[0].last_s) < IT_INVITE_GAP_SECONDS) throw new MesError("start.err.itWait");
      if (Number(taken[0]?.day) >= IT_INVITES_PER_DAY) throw new MesError("start.err.itTooMany");
      const journey = await journeyOf(sql, member.userId);
      const lang = data.lang ?? startLangOf(journey?.lang);
      const made = await lib.createPairCode(sql, {
        plantId: member.plantId,
        userId: member.userId,
        profile: "customer-default",
        name: `${member.plantName} · GOLD FLOW Server`.slice(0, 60),
        minutes: IT_CODE_HOURS * 60,
      });
      const inviteId = crypto.randomUUID();
      await sql`insert into start_it_invites (id, plant_id, user_id, to_email) values (${inviteId}, ${member.plantId}, ${member.userId}, ${data.to})`;
      const sent = await sendItMail(data.to, lang, member.plantName, member.displayName, inst.download, made.code, made.expiresAt);
      if (!sent) {
        // לא יצא — לא נספר נגד ההגבלה, והבעלים יכול לנסות שוב
        await sql`delete from start_it_invites where id = ${inviteId} and plant_id = ${member.plantId}`;
        throw new MesError("start.err.mailFailed");
      }
      return { expiresAt: made.expiresAt };
    });
  });

async function sendItMail(to: string, lang: StartLang, plant: string, owner: string, dl: NonNullable<ServerDownload>, code: string, expiresAt: string): Promise<boolean> {
  const { loadBook, makeT } = await import("@/lib/i18n/t");
  await loadBook(lang);
  const { t } = makeT(lang);
  const { sendPreparedOutMail, escapeHtml } = await import("@/lib/mes/trial-mail-hook");
  const { HASH_COMMAND, TRUST_COMMAND } = await import("@/lib/mes/rules/gold-server-release");
  const until = new Date(expiresAt).toISOString().replace("T", " ").slice(0, 16) + " UTC";
  const lines = [
    t("start.it.mail.intro", { owner, plant }),
    "",
    `1. ${t("start.it.mail.s1")}`,
    dl.msixUrl,
    dl.cerUrl,
    `2. ${t("start.it.mail.s2")}`,
    HASH_COMMAND,
    `3. ${t("start.it.mail.s3")}`,
    TRUST_COMMAND,
    `4. ${t("start.it.mail.s4")}`,
    `5. ${t("start.it.mail.s5", { until })}`,
    code,
    "",
    t("start.it.mail.av"),
    t("start.it.mail.admin"),
    t("start.it.mail.safe"),
  ];
  const html = `<div dir="${lang === "he" ? "rtl" : "ltr"}" style="font-family:Arial,sans-serif;font-size:15px">${lines
    .map((l) => (l === "" ? "<br>" : /^https?:\/\//.test(l) ? `<p><a href="${escapeHtml(l)}">${escapeHtml(l)}</a></p>` : l === code ? `<p dir="ltr"><b style="font-size:20px;letter-spacing:2px">${escapeHtml(l)}</b></p>` : `<p>${escapeHtml(l)}</p>`))
    .join("\n")}</div>`;
  return sendPreparedOutMail(to, { subject: t("start.it.mail.subject", { plant }), text: lines.join("\n"), html }, "start it invite");
}

/* ───────────── המצב והשמירה ───────────── */

export type StartState =
  | { kind: "none" }
  | { kind: "member" }
  | {
      kind: "journey";
      name: string;
      email: string;
      lang: StartLang;
      step: number;
      draft: StartDraft;
      emailVerified: boolean;
      startedAt: string;
      deadlineAt: string;
      now: string;
      /** נוצר בסוף שלב 3 (ממתין); "" — עוד לא */
      plantId: string;
      /** "פתיחת המפעל" כבר נלחץ */
      ready: boolean;
      /** התחנות הפעילות של המפעל הממתין (plant_stages.id), בסדר — לשלב 4 (שדות לכל תחנה) */
      stationIds: string[];
    };

export const onboardingState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<StartState>> => {
    return settleStart(async () => {
      const sql = await getSql();
      const j = await journeyOf(sql, context.userId);
      if (!j) {
        const member = await sql<{ n: number }>`select count(*)::int as n from members where user_id = ${context.userId}`;
        return Number(member[0]?.n) > 0 ? { kind: "member" as const } : { kind: "none" as const };
      }
      const user = (await sql<{ email: string; name: string }>`select email, name from "user" where id = ${context.userId}`)[0];
      const draft = readDraft(j.draft);
      return {
        kind: "journey" as const,
        name: user?.name ?? "",
        email: user?.email ?? "",
        lang: startLangOf(j.lang),
        // שלבים 4 והלאה רק אחרי שהמפעל נוצר (סוף שלב 3); שלב שיש בו מה לתקן — חוזרים אליו
        step: await (async () => {
          const at = Math.min(resumeStep(Number(j.step), draft, user?.email ?? ""), j.plant_id ? START_STEPS : FLOOR_STEP);
          return at > SERVER_STEP && j.plant_id && (await serverCheck(sql, j.plant_id, draft)) ? SERVER_STEP : at;
        })(),
        draft,
        emailVerified: Boolean(j.email_verified_at),
        startedAt: iso(j.started_at),
        deadlineAt: iso(j.deadline_at),
        now: new Date().toISOString(),
        plantId: j.plant_id ?? "",
        ready: Boolean(j.plant_ready_at),
        stationIds: j.plant_id ? await stationIdsOf(sql, j.plant_id) : [],
      };
    });
  });

/** הטיוטה אחרי שלב (2–5). השלב נשמר רק כשאין בו מה לתקן; step — השלב שהמסך עובר אליו */
export const saveOnboardingStep = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { step: Math.min(START_STEPS, Math.max(2, Math.trunc(Number(o.step)) || 2)), draft: readDraft(o.draft), lang: o.lang === undefined ? null : startLangOf(o.lang) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ step: number }>> => {
    return settleStart(async () => {
      const sql = await getSql();
      const j = await openJourney(sql, context.userId);
      const user = (await sql<{ email: string }>`select email from "user" where id = ${context.userId}`)[0];
      // אחרי שהמפעל נוצר (סוף שלב 3) התחנות כבר במפעל: הטיוטה שומרת את מה שנוצר, לא מה שהדפדפן שלח
      const draft = j.plant_id ? { ...data.draft, stages: readDraft(j.draft).stages } : data.draft;
      // לא מדלגים קדימה מעל שלב שעוד יש בו מה לתקן
      // שלבים 4 והלאה רק אחרי שהמפעל נוצר (createPendingPlant בסוף שלב 3)
      let step = Math.min(data.step, resumeStep(START_STEPS, draft, user?.email ?? ""), j.plant_id ? START_STEPS : FLOOR_STEP);
      // שלב 5 חובה: אחריו רק כששרת של המפעל אמר hello (או "השלמה מאוחר יותר" כשאין עדיין מה להתקין)
      if (step > SERVER_STEP && j.plant_id && (await serverCheck(sql, j.plant_id, draft))) step = SERVER_STEP;
      await sql`
        update onboarding_journeys set draft = ${JSON.stringify(draft)}::jsonb, step = greatest(step, ${step}), lang = coalesce(${data.lang}, lang), updated_at = now()
        where id = ${j.id} and plant_ready_at is null
      `;
      return { step };
    });
  });

/* ───────────── פתיחת המפעל ───────────── */

/** כרטיס כניסה לאדם מהצוות: מוצג פעם אחת, להדפסה */
export type LoginCard = { name: string; role: string; login: string; password: string; worker: boolean };

/** בדיקות בלבד: תקלה מכוונת באמצע (אחרי שלב) — לבדוק שלא נשאר כלום */
let fault: ((stage: string) => void) | null = null;
export function setFinishFault(fn: ((stage: string) => void) | null): void {
  fault = fn;
}

function tempPassword(worker: boolean): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  if (worker) return Array.from(bytes.slice(0, 4), (b) => String(b % 10)).join("");
  const abc = "abcdefghjkmnpqrstuvwxyz23456789";
  return Array.from(bytes.slice(0, 10), (b) => abc[b % abc.length]).join("");
}

/** שם ברירת המחדל של שלב מובנה שלא נבחר (נשמר כבוי): בעברית כמו אות הזהב, בשאר השפות באנגלית */
const builtinName = (id: string, lang: StartLang) => (lang === "he" ? BUILTIN_CENTERS.find((c) => c.id === id)?.name : CENTER_EN[id]) ?? id;

/**
 * סוף שלב 3: המפעל נוצר — ממתין (plant_ready_at ריק), כי שלבים 4–5 (שדות לכל תחנה, מדפסות ומדבקות) כותבים אליו.
 * טרנזקציה אחת: מפעל (edition 'pilot', מתגי הקליטה כבויים), הפותח בעלים, plant_stages, מכונות, והמסע מקבל את plant_id.
 * עד "פתיחת המפעל" bootstrap מחזיר את הבעלים לאשף (hasOpenJourney), כך שהמפעל לא בשימוש. מייל מאושר — חובה.
 * כבר נוצר — אותו מפעל, בלי כפילות (שתי לחיצות במקביל: המסע ננעל).
 */
async function createFloor(userId: string): Promise<string> {
  const sql = await getSql();
  const first = await journeyOf(sql, userId);
  if (!first) throw new MesError("start.err.noJourney");
  if (first.plant_id) return first.plant_id;
  if (!first.email_verified_at) throw new MesError("start.err.verifyFirst");
  const user = (await sql<{ name: string; email: string }>`select name, email from "user" where id = ${userId}`)[0];
  if (!user) throw new MesError("start.err.noJourney");
  const member = await sql<{ n: number }>`select count(*)::int as n from members where user_id = ${userId}`;
  if (Number(member[0]?.n) > 0) throw new MesError("start.err.alreadyOpen");
  const draft = readDraft(first.draft);
  const problems = [...stepProblems(2, draft), ...stepProblems(FLOOR_STEP, draft)];
  if (problems.length) throw new MesError(problems[0]!);
  const plantId = crypto.randomUUID();
  const lang = draft.factory.lang;
  return withTransaction(async (tx) => {
    const locked = (await tx<{ plant_id: string | null }>`select plant_id from onboarding_journeys where id = ${first.id} for update`)[0];
    if (!locked) throw new MesError("start.err.noJourney");
    if (locked.plant_id) return locked.plant_id;
    // מתגי הקליטה כבויים — אין לו תיבת מייל (כמו מפעל ניסיון; ברירת המחדל של מפעל רגיל היא "פעיל", מיגרציה 0313)
    await tx`
      insert into plants (id, name, edition, country, currency, time_zone, date_format, vat_rate, lang, logo_image,
                          intake_auto_triage, intake_rules_mode, intake_item_memory, intake_model_choice, intake_learning_capture)
      values (${plantId}, ${draft.factory.name}, ${START_EDITION}, ${draft.factory.country}, ${draft.factory.currency}, ${draft.factory.timeZone},
              ${draft.factory.dateFormat}, ${vatOfCountry(draft.factory.country)}, ${lang}, ${draft.factory.logo}, 'off', 'off', 'off', 'off', false)
    `;
    // הפותח — בעלים, ומקבל בקשות שחזור סיסמה של הצוות
    await tx`
      insert into members (user_id, plant_id, display_name, role, roles, can_approve_mail, gets_recovery, lang)
      values (${userId}, ${plantId}, ${user.name || draft.factory.name}, ${"manager"}, ${"owner"}, ${true}, ${true}, ${lang})
    `;
    fault?.("owner");
    // ההזמנה שממנה נפתח המסע: החבילה שבעל הפלטפורמה בחר נרשמת למפעל (פיילוט), והמפעל נרשם בהזמנה וביומן שלה
    const invited = (await tx<{ id: string; package_id: string | null }>`
      select i.id, i.package_id from onboarding_journeys j join plant_invites i on i.id = j.invite_id where j.id = ${first.id}
    `)[0];
    if (invited) {
      await tx`update plant_invites set opened_plant_id = ${plantId} where id = ${invited.id}`;
      if (invited.package_id) {
        await tx`
          insert into plant_subscriptions (plant_id, package_id, status, activated_by, notes)
          values (${plantId}, ${invited.package_id}, 'pilot', ${userId}, ${"invite"}) on conflict (plant_id) do nothing
        `;
      }
      const { logInvite } = await import("./invites");
      await logInvite(tx, invited.id, "plant", { by: userId, detail: plantId });
    }
    // התחנות שנשארו ברשימה — פעילות, בשם ובסדר שלה; "ממתין למשלוח" תמיד אחרון (כל פקע נגמרת בו), גם אם הדפדפן שלח סדר אחר
    const chosen = [...draft.stages.filter((st) => st.id !== SHIP), ...draft.stages.filter((st) => st.id === SHIP)];
    const ids = chosen.map((st) => st.id || `s-${crypto.randomUUID().slice(0, 8)}`);
    // הספקים של התחנות "אצל ספק" — כמו ניהול ← ספקים ולקוחות (savePartner): partners (role supplier, decided_by manager) ואיש קשר במייל.
    // אותו שם בכמה תחנות = ספק אחד. הספק נשמר כברירת המחדל של התחנה (plant_stages.default_partner_id), לבונה K
    const partnerOf = new Map<string, string>();
    for (const sp of draftSuppliers(chosen)) {
      const partnerId = crypto.randomUUID();
      partnerOf.set(sp.name.toLowerCase(), partnerId);
      const note = sp.phone && !sp.email ? sp.phone : "";
      await tx`insert into partners (id, plant_id, name, role, decided_by, note) values (${partnerId}, ${plantId}, ${sp.name}, 'supplier', 'manager', ${note})`;
      if (sp.email) {
        await tx`
          insert into partner_contacts (id, plant_id, partner_id, email, name, phone, mails)
          values (${crypto.randomUUID()}, ${plantId}, ${partnerId}, ${sp.email}, ${sp.name}, ${sp.phone}, 0)
          on conflict (plant_id, email) do nothing
        `;
      }
    }
    const rows: { id: string; name: string; col: number; position: number; active: boolean; builtin: boolean; box: boolean; outsource: boolean; partner: string }[] = [];
    chosen.forEach((st, i) => {
      const c = BUILTIN_CENTERS.find((x) => x.id === ids[i]);
      const partner = st.outsource && st.supplier.name ? (partnerOf.get(st.supplier.name.toLowerCase()) ?? "") : "";
      rows.push({ id: ids[i]!, name: st.name, col: c?.column ?? 0, position: rows.length, active: true, builtin: Boolean(c), box: st.boxLabels, outsource: st.outsource, partner });
    });
    // תחנות מובנות שנמחקו ברשימה — נשמרות כבויות (כמו "הסרה" בניהול ← שלבים), כדי שהמסכים יכירו אותן ואפשר להחזיר
    for (const c of BUILTIN_CENTERS.filter((x) => !rows.some((r) => r.id === x.id))) {
      rows.push({ id: c.id, name: builtinName(c.id, lang), col: c.column, position: rows.length, active: false, builtin: true, box: Boolean(c.boxLabels), outsource: false, partner: "" });
    }
    await tx`
      insert into plant_stages (plant_id, id, name, col, position, active, builtin, box_labels, outsource, default_partner_id)
      select ${plantId}, x.id, x.name, x.col, x.position, x.active, x.builtin, x.box, x.outsource, x.partner
      from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as x(id text, name text, col int, position int, active boolean, builtin boolean, box boolean, outsource boolean, partner text)
    `;
    const machines = chosen.flatMap((st, i) => st.machines.map((m) => ({ id: crypto.randomUUID(), center: ids[i]!, name: m.name })));
    if (machines.length) {
      await tx`
        insert into machines (id, plant_id, center_id, name, active)
        select x.id, ${plantId}, x.center, x.name, true from jsonb_to_recordset(${JSON.stringify(machines)}::jsonb) as x(id text, center text, name text)
      `;
    }
    fault?.("machines");
    await tx`update onboarding_journeys set plant_id = ${plantId}, step = greatest(step, ${FLOOR_STEP + 1}), updated_at = now() where id = ${first.id}`;
    return plantId;
  });
}

/** התחנות הפעילות של המפעל, בסדר שלהן */
async function stationIdsOf(sql: Sql, plantId: string): Promise<string[]> {
  return (await sql<{ id: string }>`select id from plant_stages where plant_id = ${plantId} and active order by position, created_at`).map((r) => r.id);
}

/** "המשך" בסוף שלב 3: המפעל נוצר (ממתין) — שלבים 4–7 כותבים אליו. stationIds — לשלב 4 */
export const createPendingPlant = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ plantId: string; stationIds: string[] }>> => {
    return settleStart(async () => {
      const plantId = await createFloor(context.userId);
      return { plantId, stationIds: await stationIdsOf(await getSql(), plantId) };
    });
  });

/**
 * "פתיחת המפעל" (שלב 7): המפעל (נוצר אחרי שלב 3; אם לא — נוצר עכשיו), ואז טרנזקציה אחת: פרטי המפעל משלב 2 (אם שונו), הצוות
 * (כמו createOperator), המודולים, והמסע מסומן פתוח (plant_ready_at). תקלה — הצוות והמודולים לא נשמרים, המפעל נשאר ממתין, ממשיכים.
 */
export const finishOnboarding = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ plantId: string; cards: LoginCard[] }>> => {
    return settleStart(async () => {
      const sql = await getSql();
      const first = await journeyOf(sql, context.userId);
      if (!first) throw new MesError("start.err.noJourney");
      // לחיצה שנייה / רענון אחרי הפתיחה: אותו מפעל, בלי כפילות
      if (first.plant_id && first.plant_ready_at) return { plantId: first.plant_id, cards: [] };
      if (!first.email_verified_at) throw new MesError("start.err.verifyFirst");
      const user = (await sql<{ name: string; email: string }>`select name, email from "user" where id = ${context.userId}`)[0];
      if (!user) throw new MesError("start.err.noJourney");
      const draft = readDraft(first.draft);
      const problems = draftProblems(draft, user.email);
      if (problems.length) throw new MesError(problems[0]!);
      // מיילים של הצוות שכבר רשומים — לפני הטרנזקציה (הודעה ברורה); בתוכה ייחודיות המייל במסד עוצרת מרוץ
      const emails = draft.team.filter((m) => m.role !== "worker").map((m) => m.email);
      if (emails.length) {
        const taken = await sql<{ email: string }>`select lower(email) as email from "user" where lower(email) = any(${emails}::text[])`;
        if (taken[0]) throw new MesError("start.err.teamTaken");
      }
      const plantId = await createFloor(context.userId);
      const gate = await serverCheck(sql, plantId, draft);
      if (gate) throw new MesError(gate);
      const { hashPassword } = await import("better-auth/crypto");
      // הסיסמאות הזמניות והגיבובים — לפני הטרנזקציה (הגיבוב איטי); כרטיסים חוזרים רק אם הכל נשמר
      const people = await Promise.all(
        draft.team.map(async (m) => {
          const worker = m.role === "worker";
          const password = tempPassword(worker);
          return { ...m, worker, password, hash: await hashPassword(password) };
        }),
      );
      const lang = draft.factory.lang;
      const cards = await withTransaction(async (tx) => {
        // המסע ננעל: שתי לחיצות במקביל — רק אחת פותחת
        const locked = (await tx<{ plant_ready_at: string | Date | null }>`select plant_ready_at from onboarding_journeys where id = ${first.id} for update`)[0];
        if (!locked) throw new MesError("start.err.noJourney");
        if (locked.plant_ready_at) return null;
        // פרטי המפעל משלב 2 — אפשר היה לחזור ולשנות אחרי שהמפעל נוצר
        const f = draft.factory;
        await tx`
          update plants set name = ${f.name}, country = ${f.country}, currency = ${f.currency}, time_zone = ${f.timeZone}, date_format = ${f.dateFormat}, vat_rate = ${vatOfCountry(f.country)}, lang = ${lang}, logo_image = ${f.logo}
          where id = ${plantId}
        `;
        // הצוות: כמו createOperator. עובד — שם משתמש (ייחודי בכל המערכת) וקוד; מנהל — מייל וסיסמה זמנית
        const out: LoginCard[] = [];
        for (const p of people) {
          const id = crypto.randomUUID();
          const { role, roles } = memberRoleOf(p.role);
          let username = "";
          if (p.worker) {
            const base = usernameFrom(p.name);
            username = base;
            for (let n = 2; ; n += 1) {
              const clash = await tx<{ n: number }>`
                select (select count(*) from members where lower(username) = ${username})::int + (select count(*) from "user" where lower(email) = ${workerEmail(username)})::int as n
              `;
              if (Number(clash[0]?.n) === 0) break;
              username = `${base}${n}`;
            }
          }
          const login = p.worker ? workerEmail(username) : p.email;
          await tx`
            insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
            values (${id}, ${p.name}, ${login}, ${p.worker}, now(), now())
          `;
          await tx`
            insert into "account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt")
            values (${crypto.randomUUID()}, ${id}, ${"credential"}, ${id}, ${p.hash}, now(), now())
          `;
          await tx`
            insert into members (user_id, plant_id, display_name, role, username, roles, sales_agent, lang, phone)
            values (${id}, ${plantId}, ${p.name}, ${role}, ${username || null}, ${roles}, ${p.role === "sales"}, ${p.lang || lang}, ${p.phone})
          `;
          out.push({ name: p.name, role: p.role, login: p.worker ? username : p.email, password: p.password, worker: p.worker });
        }
        fault?.("team");
        // מודולים: רק הבטוחים למפעל חדש — שורה לכל אחד (דולק / כבוי במפורש, גם למודול שדולק כברירת מחדל)
        for (const m of START_MODULES) {
          await tx`
            insert into plant_modules (plant_id, module_id, enabled, updated_by, updated_by_name)
            values (${plantId}, ${m.id}, ${draft.modules.includes(m.id)}, ${context.userId}, ${user.name})
            on conflict (plant_id, module_id) do update set enabled = excluded.enabled, updated_at = now()
          `;
        }
        await tx`update onboarding_journeys set plant_ready_at = now(), step = ${START_STEPS}, updated_at = now() where id = ${first.id}`;
        fault?.("done");
        return out;
      });
      // הנהלת החשבונות (פער 8): פנייה אלינו עם המערכת ומספר התיק — רק רישום, שום חיבור או כתיבה לחשבשבת. אחרי הפתיחה ומחוץ לטרנזקציה:
      // פנייה שלא נפתחה לא עוצרת את המפעל (הפרטים נשארים בטיוטה, onboarding_journeys.draft)
      const request = cards ? financeRequest(draft.finance) : "";
      if (request) {
        const { captureIssue } = await import("@/lib/mes/support.server");
        await captureIssue({ kind: "help_request", source: "user", plantId, userId: context.userId, userName: user.name, lang, screen: "/start", step: String(START_STEPS), what: request }).catch(() => null);
      }
      return { plantId, cards: cards ?? [] };
    });
  });

/* ───────────── הרשימה במסך הבית ───────────── */

export type PilotChecklist = { items: ChecklistItem[]; firstActionAt: string } | null;

/** בעלים של מפעל שנפתח ב־/start: הצעד הבא. כל השאר — null (גם לפני שהמיגרציה רצה) */
export const pilotChecklist = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<PilotChecklist>> => {
    return settle(async () => {
      const sql = await getSql();
      const plant = (
        await sql<{ plant_id: string; roles: string; edition: string; country: string; currency: string; time_zone: string }>`
          select m.plant_id, m.roles, p.edition, p.country, p.currency, p.time_zone
          from members m join plants p on p.id = m.plant_id where m.user_id = ${context.userId}
        `.catch(() => [])
      )[0];
      if (!plant || plant.edition !== START_EDITION || !`,${plant.roles},`.includes(",owner,")) return null;
      const id = plant.plant_id;
      const facts = (
        await sql<{ jobs: boolean; customers: boolean; printers: boolean; direct: boolean; server: boolean; numbering: boolean; runs: boolean; meals_on: boolean; meals: boolean; attendance_on: boolean; attendance: boolean }>`
          select exists (select 1 from orders where plant_id = ${id}) or exists (select 1 from work_orders where plant_id = ${id}) as jobs,
                 exists (select 1 from runs where plant_id = ${id}) as runs,
                 exists (select 1 from plant_modules where plant_id = ${id} and module_id = 'meals' and enabled) as meals_on,
                 exists (select 1 from meal_menu_items where plant_id = ${id}) and exists (select 1 from meal_settings where plant_id = ${id}) as meals,
                 exists (select 1 from plant_modules where plant_id = ${id} and module_id = 'attendance' and enabled) as attendance_on,
                 exists (select 1 from attendance_devices where plant_id = ${id} and revoked_at is null) and exists (select 1 from attendance_passkeys where plant_id = ${id} and revoked_at is null) as attendance,
                 exists (select 1 from numbering_log where plant_id = ${id}) as numbering,
                 exists (select 1 from customers where plant_id = ${id}) as customers,
                 exists (select 1 from printers where plant_id = ${id}) as printers,
                 exists (select 1 from print_agents where plant_id = ${id}) as direct,
                 exists (select 1 from servers where plant_id = ${id} and kind = 'plant' and revoked_at is null and last_hello_at is not null) as server
        `
      )[0];
      // המפעל במסמכים (שלב 8): ח.פ. וכתובת — לא מדינה / מטבע, ששלב 2 כבר מחייב
      const profile = (await sql<{ tax_id: string; address_he: string; address_en: string }>`select tax_id, address_he, address_en from plant_profile where plant_id = ${id}`)[0];
      // הפעולה הראשונה (מסמך 22 §1): נרשמת פעם אחת, כשנמצאה הזמנה / פקע ראשונה
      const journey = (await sql<{ first_action_at: string | Date | null; draft: unknown }>`select first_action_at, draft from onboarding_journeys where plant_id = ${id} limit 1`)[0];
      let firstAt = journey?.first_action_at ?? null;
      const picked = readDraft(journey?.draft);
      if (facts?.jobs && !firstAt) {
        firstAt = (await sql<{ first_action_at: string | Date }>`
          update onboarding_journeys set first_action_at = now(), updated_at = now() where plant_id = ${id} and first_action_at is null returning first_action_at
        `)[0]?.first_action_at ?? null;
      }
      return {
        items: checklist({ server: Boolean(facts?.server), company: companyReady(profile), numbering: Boolean(facts?.numbering), firstJob: Boolean(facts?.jobs), customers: Boolean(facts?.customers), printers: Boolean(facts?.printers), directPrint: Boolean(facts?.direct), serverSkipped: picked.serverNoPc ? "noPc" : picked.serverLater ? "later" : "", stationScreens: Boolean(facts?.runs), meals: facts?.meals_on ? Boolean(facts.meals) : undefined, attendance: facts?.attendance_on ? Boolean(facts.attendance) : undefined, finance: picked.finance.system !== "" }),
        firstActionAt: iso(firstAt),
      };
    });
  });

/** bootstrap (api/seed.ts): משתמש שיש לו מסע פתוח (גם כשהמפעל כבר נוצר וממתין אחרי שלב 3) — לאשף, לא למסכים, לא לפתיחת מפעל הדגמה ולא ל"אין גישה" */
export async function hasOpenJourney(userId: string): Promise<boolean> {
  try {
    const sql = await getSql();
    const rows = await sql<{ n: number }>`select count(*)::int as n from onboarding_journeys where user_id = ${userId} and plant_ready_at is null`;
    return Number(rows[0]?.n) > 0;
  } catch {
    // לפני שמיגרציה 0343 רצה — אין מסעות
    return false;
  }
}

/** יש למשתמש מסע באשף (פתוח או שנסגר) — מפעל הדגמה לא נפתח לו לעולם (api/seed.ts) */
export async function hasAnyJourney(userId: string): Promise<boolean> {
  try {
    const sql = await getSql();
    const rows = await sql<{ n: number }>`select count(*)::int as n from onboarding_journeys where user_id = ${userId}`;
    return Number(rows[0]?.n) > 0;
  } catch {
    // לפני שמיגרציה 0343 רצה — אין מסעות
    return false;
  }
}

/** ההודעה ש־bootstrap מחזיר למשתמש כזה; _app.tsx מעביר אותו ל־/start */
export const ONBOARDING_OPEN = "ONBOARDING_OPEN";
