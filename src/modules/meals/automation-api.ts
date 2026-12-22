/**
 * מסך אוטומציית הארוחות בניהול → ארוחות (מפרט 15.5): מצב היום, הפעולות שיצאו, השאלה הפתוחה, ה־worker של הוואטסאפ.
 * צפייה: אדמיניסטרציה והבעלים. שינוי ההגדרות (הפעלה, מצב בדיקה, קבוצות, צ׳אט הבעלים): הבעלים בלבד.
 * ההפעלה בפועל צריכה גם את המתג ב־Vercel (MEALS_AUTOMATION_ENABLED=true); מצב הבדיקה יורד רק כששני המתגים מאפשרים.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";
import { loadMenu } from "@/modules/meals/api";
import { israeliMobile, testIdem, testText, TEST_RATE_SECONDS } from "@/modules/meals/rules/relay-watch";
import { primaryCutover, type PrimaryCutover } from "@/modules/meals/rules/primary-cutover";
import { homePlantId, MesError, obj, requireMember, requireModule, requireRole, settle, str, type Member, type Result } from "@/lib/mes/api/core";

export type MealsAutomationView = {
  envOn: boolean;
  envDryRun: boolean;
  enabled: boolean;
  dryRun: boolean;
  restaurantChat: string;
  teamChat: string;
  photoSender: string;
  ownerChat: string;
  ownerEmail: string;
  relaySeenAt: string;
  relayConfigured: boolean;
  /** ה־workers של הוואטסאפ (מחשב הבוטים, עותק ההמתנה ב־GOLD-SERVER), ומפתח עותק ההמתנה */
  workers: MealsWorkerView[];
  standbyKeyAt: string;
  /** GOLD FLOW Server as the primary (watch / parity / live, rules/primary-cutover.ts): only the home plant sees a real state */
  primary: PrimaryCutover;
  /** הודעת הניסיון האחרונה לכל worker של המפעל הזה */
  tests: MealsWorkerTest[];
  /** מספר ברירת המחדל להודעת ניסיון: הטלפון של הבעלים אם שמור; ריק לכל מי שאינו הבעלים */
  testPhone: string;
  canEdit: boolean;
  /**
   * יום במקביל (מצב בדיקה): מה שהאוטומציה הייתה עושה מול מה שקרה באמת — התפריט החי, ההזמנה של הבוט הישן (meal_bot_sent)
   * ומספר ההזמנות באתר. 7 הימים האחרונים שיש בהם נתוני בדיקה
   */
  parallel: ParallelDay[];
  today: { day: string; menuPostedAt: string; orderSentAt: string; faxStatus: string; actions: { action: string; at: string }[]; question: string; jobs: { kind: string; status: string; dryRun: boolean; at: string; error: string }[] };
};

/** pending = ממתינה ל־worker · sending = ה־worker לקח · sent · failed (+ הסיבה) · expired */
export type MealsWorkerTest = { workerId: string; status: "pending" | "sending" | "sent" | "failed" | "expired"; error: string; at: string };

export type MealsWorkerView = {
  workerId: string;
  role: "primary" | "standby";
  seenAt: string;
  okAt: string;
  /** דקות מאז שפנה בוואטסאפ מחובר; null — לא היה מחובר מעולם */
  minutes: number | null;
  alive: boolean;
  waState: string;
  version: string;
  computer: string;
  /** הקוד לסריקה — רק כשהוא מחכה לקישור והקוד טרי (פחות מדקה וחצי) */
  qr: string;
};

/** worker שמחכה לסריקה: הקוד מתחלף כל ~20 שניות, אז רק קוד מהדקה וחצי האחרונות מוצג */
const QR_FRESH_MS = 90_000;

/**
 * The WhatsApp relay (meal_relay_workers, migration 0319) has no plant: it is one install, set up by the home plant (multi-plant push,
 * 8.12.2026). Until it carries its plant, only the home plant (core.homePlantId) sees its computers and the code to scan, makes the
 * standby key and sends a test message: a second plant that turns the lunch module on can't link its own phone into the relay, replace
 * its key or send from its number.
 */
async function workersView(sql: Sql, plantId: string, now = new Date()): Promise<{ workers: MealsWorkerView[]; standbyKeyAt: string }> {
  if (plantId !== (await homePlantId(sql))) return { workers: [], standbyKeyAt: "" };
  const { relayWorkers } = await import("@/modules/meals/server/automation.server");
  const { workerState } = await import("@/modules/meals/rules/relay-watch");
  const [workers, extra] = await Promise.all([
    relayWorkers(sql, now),
    sql<{ worker_id: string; qr: string; qr_at: string | null; token_created_at: string | null }>`select worker_id, qr, qr_at, token_created_at from meal_relay_workers`,
  ]);
  const by = new Map(extra.map((r) => [r.worker_id, r]));
  const standby = extra.find((r) => r.worker_id === STANDBY_WORKER);
  return {
    workers: workers.map((w) => {
      const st = workerState(w, now);
      const x = by.get(w.workerId);
      const qrFresh = w.waState === "waiting_qr" && x?.qr && x.qr_at && now.getTime() - Date.parse(new Date(x.qr_at).toISOString()) < QR_FRESH_MS;
      return { workerId: w.workerId, role: w.role, seenAt: iso(w.seenAt), okAt: iso(w.okAt), minutes: st.minutes, alive: !st.stale, waState: w.waState, version: w.version, computer: w.computer, qr: qrFresh ? x!.qr : "" };
    }),
    standbyKeyAt: iso(standby?.token_created_at),
  };
}

/** עותק ההמתנה ב־GOLD-SERVER */
export const STANDBY_WORKER = "gold-server";

export type ParallelDay = {
  day: string;
  /** מנות בתפריט שהאוטומציה בנתה (0 — לא נבנה) */
  dryDishes: number;
  /** ההשוואה לתפריט החי, רק כשהתפריט החי הוא של אותו יום */
  liveMenu: boolean;
  onlyDry: string[];
  onlyLive: string[];
  ourAt: string;
  oldBotAt: string;
  dryTotal: number | null;
  siteTotal: number;
  dryFee: number | null;
};

/** today: Israel's today; a test passes its own fixed day (the window is the 7 days before it) */
export async function parallelDays(sql: Sql, plantId: string, today = israelYmd()): Promise<ParallelDay[]> {
  const { dayData } = await import("@/modules/meals/server/automation.server");
  const rows = (
    await sql<{ day: string; order_sent_at: string | null; sent_snapshot: unknown }>`
      select to_char(day, 'YYYY-MM-DD') as day, order_sent_at, sent_snapshot from meal_auto_days
      where plant_id = ${plantId} and day >= ${today}::date - 7 order by day desc
    `
  )
    .map((r) => ({ ...r, dry: dayData(r.sent_snapshot).dry }))
    .filter((r) => r.dry);
  if (!rows.length) return [];
  const days = rows.map((r) => r.day);
  const [sent, counts, stamp] = await Promise.all([
    sql<{ ref: string; sent_at: string }>`select ref, sent_at from meal_bot_sent where plant_id = ${plantId} and kind = 'order' and ref = any(${days})`,
    sql<{ day: string; n: number }>`select to_char(day, 'YYYY-MM-DD') as day, count(*)::int as n from meal_orders where plant_id = ${plantId} and day = any(${days}::date[]) group by day`,
    sql<{ menu_day: string | null }>`select to_char(menu_day, 'YYYY-MM-DD') as menu_day from meal_settings where plant_id = ${plantId}`,
  ]);
  const liveDay = stamp[0]?.menu_day ?? "";
  const live = days.includes(liveDay) ? (await loadMenu(sql, plantId, liveDay)).flatMap((c) => c.items.map((i) => i.name)) : [];
  return rows.map((r) => {
    const dry = r.dry!;
    const ours = (dry.menu ?? []).flatMap((c) => c.items.map((i) => i.name));
    const sameDay = r.day === liveDay && ours.length > 0;
    return {
      day: r.day,
      dryDishes: ours.length,
      liveMenu: sameDay,
      onlyDry: sameDay ? ours.filter((d) => !live.includes(d)) : [],
      onlyLive: sameDay ? live.filter((d) => !ours.includes(d)) : [],
      ourAt: iso(r.order_sent_at),
      oldBotAt: iso(sent.find((x) => x.ref === r.day)?.sent_at),
      dryTotal: dry.total ?? null,
      siteTotal: Number(counts.find((c) => c.day === r.day)?.n ?? 0),
      dryFee: dry.fee ?? null,
    };
  });
}

async function member(userId: string): Promise<Member> {
  const m = await requireMember(userId);
  requireModule(m, "meals");
  requireRole(m, "admin");
  return m;
}

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : "");

async function view(sql: Sql, m: Member): Promise<MealsAutomationView> {
  const { autoSettings, automationOn, envDryRun } = await import("@/modules/meals/server/automation.server");
  const s = await autoSettings(sql, m.plantId);
  const day = israelYmd();
  const { expireTestJobs } = await import("@/modules/meals/server/automation.server");
  await expireTestJobs(sql, new Date());
  const [row, actions, question, jobs, parallel, workers, tests, me] = await Promise.all([
    sql<{ menu_posted_at: string | null; order_sent_at: string | null; fax_status: string }>`select menu_posted_at, order_sent_at, fax_status from meal_auto_days where plant_id = ${m.plantId} and day = ${day}::date`,
    sql<{ action: string; at: string }>`select action, at from meal_auto_actions where plant_id = ${m.plantId} and ref = ${day} order by at`,
    sql<{ category: string; status: string }>`select category, status from meal_pending_questions where plant_id = ${m.plantId} and day = ${day}::date order by created_at desc limit 1`,
    sql<{ kind: string; status: string; dry_run: boolean; created_at: string; error: string }>`select kind, status, dry_run, created_at, error from meal_wa_jobs where plant_id = ${m.plantId} and kind <> 'read' order by created_at desc limit 15`,
    parallelDays(sql, m.plantId),
    workersView(sql, m.plantId),
    sql<{ idem: string; status: string; error: string; created_at: string }>`
      select distinct on (split_part(idem, ':', 2)) idem, status, error, created_at from meal_wa_jobs
      where plant_id = ${m.plantId} and split_part(idem, ':', 1) = 'wtest' order by split_part(idem, ':', 2), created_at desc
    `,
    sql<{ phone: string }>`select phone from members where user_id = ${m.userId} and plant_id = ${m.plantId}`,
  ]);
  const roles = m.roles ?? [];
  const testViews: MealsWorkerTest[] = tests.map((t) => ({
    workerId: t.idem.split(":")[1] ?? "",
    status: t.status === "done" ? "sent" : t.status === "taken" ? "sending" : t.status === "pending" ? "pending" : t.error.startsWith("expired:") ? "expired" : "failed",
    error: t.status === "failed" && !t.error.startsWith("expired:") ? t.error : "",
    at: iso(t.created_at),
  }));
  return {
    envOn: automationOn(),
    envDryRun: envDryRun(),
    enabled: s.enabled,
    dryRun: s.dryRun,
    restaurantChat: s.restaurantChat,
    teamChat: s.teamChat,
    photoSender: s.photoSender,
    ownerChat: s.ownerChat,
    ownerEmail: s.ownerEmail,
    relaySeenAt: s.relaySeenAt ? iso(s.relaySeenAt) : "",
    relayConfigured: Boolean(process.env.MEALS_WA_RELAY_TOKEN?.trim()),
    workers: workers.workers,
    standbyKeyAt: workers.standbyKeyAt,
    tests: testViews,
    primary: primaryCutover(STANDBY_WORKER, workers.workers, testViews, new Date()),
    testPhone: roles.includes("owner") ? (israeliMobile(me[0]?.phone) ?? "") : "",
    canEdit: roles.includes("owner"),
    parallel,
    today: {
      day,
      menuPostedAt: iso(row[0]?.menu_posted_at),
      orderSentAt: iso(row[0]?.order_sent_at),
      faxStatus: row[0]?.fax_status ?? "",
      actions: actions.map((a) => ({ action: a.action, at: iso(a.at) })),
      question: question[0] ? `${question[0].category} · ${question[0].status}` : "",
      jobs: jobs.map((j) => ({ kind: j.kind, status: j.status, dryRun: j.dry_run, at: iso(j.created_at), error: j.error })),
    },
  };
}

export const mealsAutomation = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<MealsAutomationView>> => {
    return settle(async () => view(await getSql(), await member(context.userId)), "לא הצלחתי לטעון את אוטומציית הארוחות");
  });

const chatOf = (v: unknown) => str(v, 80).replace(/[^\w@.+-]/g, "");

export const saveMealsAutomation = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      enabled: o.enabled === true,
      dryRun: o.dryRun !== false,
      restaurantChat: chatOf(o.restaurantChat),
      teamChat: chatOf(o.teamChat),
      photoSender: str(o.photoSender, 20).replace(/\D/g, ""),
      // a phone typed as a phone ("+972 54-…", "054…") is saved as its chat (13.12.2026: the field took only "972…@c.us")
      ownerChat: ((m) => (m ? `${m}@c.us` : chatOf(o.ownerChat)))(israeliMobile(str(o.ownerChat, 80).replace(/@c\.us$/, ""))),
      ownerEmail: str(o.ownerEmail, 120),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MealsAutomationView>> => {
    return settle(async () => {
      const m = await member(context.userId);
      requireRole(m, "owner");
      if (data.ownerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.ownerEmail)) throw new MesError("כתובת המייל לא תקינה");
      if (data.enabled && (!data.restaurantChat || !data.teamChat)) throw new MesError("חסרות הקבוצות (המסעדה והצוות)");
      const sql = await getSql();
      await sql`
        insert into meal_auto_settings (plant_id, enabled, dry_run, restaurant_chat, team_chat, photo_sender, owner_chat, owner_email, updated_at)
        values (${m.plantId}, ${data.enabled}, ${data.dryRun}, ${data.restaurantChat}, ${data.teamChat}, ${data.photoSender}, ${data.ownerChat}, ${data.ownerEmail}, now())
        on conflict (plant_id) do update set enabled = excluded.enabled, dry_run = excluded.dry_run, restaurant_chat = excluded.restaurant_chat, team_chat = excluded.team_chat,
          photo_sender = excluded.photo_sender, owner_chat = excluded.owner_chat, owner_email = excluded.owner_email, updated_at = now()
      `;
      return view(sql, m);
    }, "לא הצלחתי לשמור את הגדרות האוטומציה");
  });

/**
 * רק ה־workers, לרענון בזמן הקישור (הקוד לסריקה מתחלף כל ~20 שניות): המסך שואל כל 5 שניות, רק אחרי לחיצה על "הצגת הקוד",
 * עד 3 דקות או עד שהוא מחובר — לא רענון רקע
 */
export const mealsWorkers = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ workers: MealsWorkerView[]; standbyKeyAt: string }>> => {
    return settle(async () => {
      const m = await member(context.userId);
      return workersView(await getSql(), m.plantId);
    }, "לא הצלחתי לטעון את מצב הוואטסאפ");
  });

/**
 * מפתח לעותק ההמתנה ב־GOLD-SERVER (הבעלים 30.11: "תתקין וואטסאפ במחשב GOLD-SERVER"). הבעלים בלבד. מוצג פעם אחת, נשמר רק ה־sha256;
 * מפתח חדש מחליף את הקודם מיד (ההתקנה צריכה לרוץ שוב עם החדש). ה־worker מקבל את התפקיד standby: לוקח משימות רק כשהראשי למטה
 */
export const createMealsWorkerKey = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ key: string; view: MealsAutomationView }>> => {
    return settle(async () => {
      const m = await member(context.userId);
      requireRole(m, "owner");
      const { randomBytes } = await import("node:crypto");
      const { workerKeyHash } = await import("@/modules/meals/server/relay.server");
      const sql = await getSql();
      if (m.plantId !== (await homePlantId(sql))) throw new MesError("הוואטסאפ של הארוחות מוגדר במפעל אחר");
      const key = `gfw_${randomBytes(24).toString("hex")}`;
      await sql`
        insert into meal_relay_workers (worker_id, role, token_hash, token_created_at) values (${STANDBY_WORKER}, 'standby', ${workerKeyHash(key)}, now())
        on conflict (worker_id) do update set role = 'standby', token_hash = excluded.token_hash, token_created_at = now()
      `;
      return { key, view: await view(sql, m) };
    }, "לא הצלחתי ליצור מפתח ל־GOLD-SERVER");
  });

/**
 * GOLD FLOW Server becomes the meals WhatsApp primary, or goes back to standby (integration 10.12.2026; rules/primary-cutover.ts). The
 * owner only, the home plant only, a reason always. `live: true` only when the bar is met (parity); it swaps the roles in one
 * transaction: every other worker (the bots' computer) becomes the standby and keeps running, the program's worker becomes the primary.
 * `live: false` is the undo: the program back to standby, every other worker back to primary. Logged with before / after.
 */
export const setMealsPrimary = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { live: o.live === true, reason: str(o.reason, 300) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MealsAutomationView>> => {
    return settle(async () => {
      const m = await member(context.userId);
      requireRole(m, "owner");
      const sql = await getSql();
      if (m.plantId !== (await homePlantId(sql))) throw new MesError("הוואטסאפ של הארוחות מוגדר במפעל אחר");
      if (data.reason.trim().length < 3) throw new MesError("חובה לכתוב סיבה");
      const before = (await view(sql, m)).primary;
      if (data.live && before.mode === "live") return view(sql, m);
      if (data.live && !before.ready) throw new MesError("GOLD FLOW Server עוד לא מוכן להיות הראשי: צריך וואטסאפ מחובר והודעת ניסיון שנשלחה ממנו ב־24 השעות האחרונות");
      if (!data.live && before.mode !== "live") return view(sql, m);
      const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
      await withTransaction(async (tx) => {
        if (data.live) {
          await tx`update meal_relay_workers set role = 'standby' where worker_id <> ${STANDBY_WORKER} and role = 'primary'`;
          await tx`update meal_relay_workers set role = 'primary' where worker_id = ${STANDBY_WORKER}`;
        } else {
          await tx`update meal_relay_workers set role = 'standby' where worker_id = ${STANDBY_WORKER}`;
          await tx`update meal_relay_workers set role = 'primary' where worker_id <> ${STANDBY_WORKER}`;
        }
        await logUserAction(tx, m, "mealsPrimary", { live: data.live }, [STANDBY_WORKER], { before: before.mode, after: data.live ? "live" : "watch", reason: data.reason.trim() });
      });
      console.log(`[meals-auto] ${STANDBY_WORKER} ${data.live ? "is now the primary" : "is the standby again"}`);
      return view(sql, m);
    }, "לא הצלחתי להחליף את הוואטסאפ הראשי");
  });

/**
 * הודעת ניסיון ל־worker מסוים (הבעלים 1.12.2026: "תבצע שליחת הודעת ניסיון לטלפון שלי"). הבעלים בלבד, ורק ל־worker מחובר וחי של המערכת.
 * משימת send_text אחת עם טקסט קבוע, אמיתית (dry_run false — גם כשהאוטומציה במצב בדיקה: זה כל העניין), ש־worker אחד בלבד לוקח (idem wtest:<worker>:<uuid>),
 * לא נשלחת פעמיים ופגה אחרי 10 דקות. הודעה אחת בדקה לכל worker. התוצאה חוזרת דרך המסך הקיים (tests).
 */
export const sendMealsWorkerTest = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { workerId: str(o.workerId, 40), phone: str(o.phone, 40) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MealsAutomationView>> => {
    return settle(async () => {
      const m = await member(context.userId);
      requireRole(m, "owner");
      const to = israeliMobile(data.phone);
      if (!to) throw new MesError("מספר נייד ישראלי לא תקין (למשל 050-1234567)");
      const sql = await getSql();
      const now = new Date();
      const w = (await workersView(sql, m.plantId, now)).workers.find((x) => x.workerId === data.workerId);
      if (!w) throw new MesError("ה־worker לא נמצא");
      if (!w.alive || w.waState !== "connected") throw new MesError("הוואטסאפ של ה־worker הזה לא מחובר עכשיו");
      const recent = await sql`select 1 from meal_wa_jobs where split_part(idem, ':', 1) = 'wtest' and split_part(idem, ':', 2) = ${w.workerId} and created_at > ${new Date(now.getTime() - TEST_RATE_SECONDS * 1000).toISOString()}::timestamptz`;
      if (recent.length) throw new MesError("נשלחה הודעת ניסיון ל־worker הזה לפני פחות מדקה. להמתין דקה.");
      await sql`
        insert into meal_wa_jobs (id, plant_id, kind, chat, body, idem, dry_run, created_at)
        values (${crypto.randomUUID()}, ${m.plantId}, 'send_text', ${`${to}@c.us`}, ${testText(w.workerId, now)}, ${testIdem(w.workerId, crypto.randomUUID())}, false, ${now.toISOString()}::timestamptz)
      `;
      console.log(`[meals-auto] queued wtest for ${w.workerId}`);
      return view(sql, m);
    }, "לא הצלחתי לשלוח הודעת ניסיון");
  });

// ───────────── ייבוא חד־פעמי ממה שהבוט אסף (הבעלים 26.11) ─────────────

export type MealsImportKind = "fees" | "handwriting" | "manual";
export type MealsImportPreview = {
  kind: MealsImportKind;
  /** sha256 של הקובץ: הכתיבה מקבלת רק את הקובץ שנבדק */
  fingerprint: string;
  add: number;
  same: number;
  conflicts: string[];
  errors: string[];
  warnings: string[];
  /** מה ייכנס, לתצוגה לפני הכתיבה */
  lines: string[];
  /** דמי משלוח: מנות בקובץ מול ההזמנות באתר, ביום שיש הפרש (לתצוגה בלבד) */
  portions: { day: string; file: number; site: number }[];
  written?: number;
};

const importInput = (input: unknown) => {
  const o = obj(input);
  return { kind: (o.kind === "handwriting" || o.kind === "manual" ? o.kind : "fees") as MealsImportKind, text: typeof o.text === "string" ? o.text.slice(0, 500_000) : "", fingerprint: str(o.fingerprint, 80) };
};

async function planImport(sql: Sql, plantId: string, kind: MealsImportKind, text: string) {
  const { createHash } = await import("node:crypto");
  const fingerprint = createHash("sha256").update(text).digest("hex");
  const rules = await import("@/modules/meals/rules/import");
  if (kind === "fees") {
    const site = (await sql<{ day: string; portions: number; fee_nis: number }>`select day::text as day, portions, fee_nis from meal_delivery_fees where plant_id = ${plantId}`).map((r) => ({ day: r.day, portions: Number(r.portions), fee: Number(r.fee_nis) }));
    const file = rules.parseFeeFile(text);
    const plan = rules.planFees(file, site);
    const days = [...new Set(file.rows.filter((r) => r.portions !== null).map((r) => r.day))];
    const counts = days.length
      ? Object.fromEntries((await sql<{ day: string; n: number }>`select to_char(day, 'YYYY-MM-DD') as day, count(*)::int as n from meal_orders where plant_id = ${plantId} and day = any(${days}::date[]) group by day`).map((r) => [r.day, Number(r.n)]))
      : {};
    return {
      fingerprint,
      plan,
      preview: {
        kind,
        fingerprint,
        add: plan.add.length,
        same: plan.same.length,
        conflicts: plan.conflicts.map((c) => `${c.file.day}: בקובץ ${c.file.fee} ₪${c.file.portions === null ? "" : ` (${c.file.portions} מנות)`}, באתר ${c.site.fee} ₪ (${c.site.portions} מנות) — לא נכתב`),
        errors: plan.errors,
        warnings: plan.warnings,
        lines: plan.add.map((r) => `${r.day} · ${r.portions ?? "?"} מנות · ${r.fee} ₪`),
        portions: file.errors.length ? [] : rules.portionDiffs(file.rows, counts),
      } satisfies MealsImportPreview,
    };
  }
  if (kind === "manual") {
    const file = rules.parseManualFile(text);
    const months = [...new Set(file.rows.map((r) => r.month))];
    const site = months.length
      ? (await sql<{ month: string; name: string; meals: number; from_day: string; to_day: string }>`select month, name, meals, from_day::text as from_day, to_day::text as to_day from meal_manual_counts where plant_id = ${plantId} and month = any(${months}::text[])`).map((r) => ({ month: r.month, name: r.name, meals: Number(r.meals), from: r.from_day, to: r.to_day }))
      : [];
    const plan = rules.planManual(file, site);
    return {
      fingerprint,
      plan,
      preview: {
        kind,
        fingerprint,
        add: plan.add.length,
        same: plan.same.length,
        conflicts: plan.conflicts.map((c) => `${c.file.name}: בקובץ ${c.file.meals} (${c.file.from}–${c.file.to}), באתר ${c.site.meals} (${c.site.from}–${c.site.to}) — לא נכתב`),
        errors: plan.errors,
        warnings: plan.warnings,
        lines: plan.add.map((r) => `${r.name} · ${r.meals} · ${r.from}–${r.to}`),
        portions: [],
      } satisfies MealsImportPreview,
    };
  }
  const site = (await sql<{ dish: string; category: string; variants: string[] | string; context: string; source: string }>`select dish, category, variants, context, source from meal_handwriting where plant_id = ${plantId}`).map((r) => ({
    dish: r.dish,
    category: r.category,
    variants: typeof r.variants === "string" ? (JSON.parse(r.variants) as string[]) : r.variants,
    context: r.context,
    source: r.source,
  }));
  const plan = rules.planHandwriting(rules.parseHandwritingFile(text), site);
  return {
    fingerprint,
    plan,
    preview: {
      kind,
      fingerprint,
      add: plan.add.length,
      same: plan.same.length,
      conflicts: plan.conflicts.map((c) => `${c.file.dish}: בקובץ ${c.file.variants.join(" / ") || "—"}, באתר ${c.site.variants.join(" / ") || "—"} — לא נכתב`),
      errors: plan.errors,
      warnings: plan.warnings,
      lines: plan.add.map((r) => `${r.dish}${r.category ? ` · ${r.category}` : ""}${r.variants.length ? ` · ${r.variants.join(" / ")}` : ""}`),
      portions: [],
    } satisfies MealsImportPreview,
  };
}

/** בדיקה בלבד: מה ייכנס, מה כבר קיים, ומה מתנגש. לא כותב כלום */
export const previewMealsImport = createServerFn({ method: "POST" })
  .validator(importInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MealsImportPreview>> => {
    return settle(async () => {
      const m = await member(context.userId);
      return (await planImport(await getSql(), m.plantId, data.kind, data.text)).preview;
    }, "לא הצלחתי לבדוק את הקובץ");
  });

/**
 * הכתיבה: רק מה שבתצוגה ("add"), ורק כשהקובץ הוא אותו קובץ שנבדק (fingerprint). מסומן source = 'import'.
 * קיים באותו ערך — לא נכתב שוב; קיים בערך אחר — לא נכתב (on conflict do nothing גם מול כתיבה שקרתה בינתיים).
 */
export const runMealsImport = createServerFn({ method: "POST" })
  .validator(importInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MealsImportPreview>> => {
    return settle(async () => {
      const m = await member(context.userId);
      const sql = await getSql();
      const { fingerprint, plan, preview } = await planImport(sql, m.plantId, data.kind, data.text);
      if (data.fingerprint !== fingerprint) throw new MesError("הקובץ השתנה מאז הבדיקה. בודקים שוב ואז מייבאים");
      if (plan.errors.length) throw new MesError("בקובץ יש שגיאות: לא יובא כלום");
      let written = 0;
      if (data.kind === "fees") {
        for (const r of plan.add as { day: string; portions: number | null; fee: number }[]) {
          const hit = await sql`
            insert into meal_delivery_fees (plant_id, day, portions, fee_nis, source, imported_at, imported_by)
            values (${m.plantId}, ${r.day}::date, ${r.portions ?? 0}, ${r.fee}, 'import', now(), ${m.displayName})
            on conflict (plant_id, day) do nothing returning day
          `;
          written += hit.length;
        }
      } else if (data.kind === "manual") {
        for (const r of plan.add as { month: string; name: string; meals: number; from: string; to: string }[]) {
          const hit = await sql`
            insert into meal_manual_counts (plant_id, month, name, meals, from_day, to_day, imported_by)
            values (${m.plantId}, ${r.month}, ${r.name}, ${r.meals}, ${r.from}::date, ${r.to}::date, ${m.displayName})
            on conflict (plant_id, month, name) do nothing returning name
          `;
          written += hit.length;
        }
      } else {
        for (const r of plan.add as { dish: string; category: string; variants: string[]; context: string }[]) {
          const hit = await sql`
            insert into meal_handwriting (plant_id, dish, category, variants, context, source, imported_at)
            values (${m.plantId}, ${r.dish}, ${r.category}, ${JSON.stringify(r.variants)}::jsonb, ${r.context}, 'import', now())
            on conflict (plant_id, dish) do update set category = excluded.category, variants = excluded.variants, context = excluded.context, source = 'import', imported_at = now(), updated_at = now()
            where meal_handwriting.source = 'seed'
            returning dish
          `;
          written += hit.length;
        }
      }
      return { ...preview, written };
    }, "לא הצלחתי לייבא את הקובץ");
  });
