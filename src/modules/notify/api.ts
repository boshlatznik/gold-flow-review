/**
 * WhatsApp alerts to managers (module "notify", the owner 2.12.2026; docs/specs/whatsapp-notify.md) — the screen's server functions.
 * ניהול → התראות וואטסאפ: the owner edits (the switch, test mode, the recipients × categories matrix, quiet hours, limits, the test
 * button, turning an opted-out person back on); the administration manager sees the settings and the send log. Every function refuses
 * while the module is off in the plant. Recipients are only members of the member's own plant (checked on save).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { MesError, obj, requireMember, requireModule, requireRole, settle, str, type Member, type Result } from "@/lib/mes/api/core";
import { hasRole } from "@/lib/mes/rules/roles";
import { isLang } from "@/lib/i18n/types";
import {
  CATEGORIES,
  cleanKinds,
  DEFAULT_CATEGORIES,
  isCategory,
  isHm,
  isLevel,
  type Category,
  type CategorySettings,
  type Level,
} from "@/modules/notify/rules/notify";

async function member(userId: string): Promise<Member> {
  const m = await requireMember(userId);
  requireModule(m, "notify");
  requireRole(m, "admin");
  return m;
}

/** A manager's own switch, from the home screen: not the owner's matrix */
async function me(userId: string): Promise<Member> {
  const m = await requireMember(userId);
  requireModule(m, "notify");
  if (m.role !== "manager") throw new MesError("ההתראות בוואטסאפ הן למנהלים");
  return m;
}

export type NotifyCell = { level: Level | null; kinds: string[] };
export type NotifyPerson = {
  userId: string;
  name: string;
  roles: string[];
  phoneTail: string;
  phoneOk: boolean;
  /** the language the messages use (the person's own choice here, else their screen language) */
  lang: string;
  /** chosen on this screen ('' = the screen language) */
  myLang: string;
  optedOutAt: string | null;
  cells: Record<Category, NotifyCell>;
  test: { status: string; at: string; error: string } | null;
};
export type NotifyView = {
  canEdit: boolean;
  serverOn: boolean;
  settings: { enabled: boolean; dryRun: boolean; dailyCap: number; digestAt: string };
  categories: CategorySettings[];
  people: NotifyPerson[];
  workers: { id: string; role: string; alive: boolean; state: string }[];
  today: number;
};

async function view(m: Member): Promise<NotifyView> {
  const sql = await getSql();
  const srv = await import("@/modules/notify/server/notify.server");
  const now = new Date();
  await srv.expireNotifyTests(sql, now);
  const [settings, cats, who, rcps] = await Promise.all([srv.plantSettings(sql, m.plantId), srv.categorySettings(sql, m.plantId), srv.people(sql, m.plantId), srv.recipients(sql, m.plantId)]);
  const rows = await sql<{ user_id: string; roles: string; role: string; phone: string; my_lang: string | null; opted_out_at: string | null }>`
    select m.user_id, m.roles, m.role, m.phone, n.lang as my_lang, to_json(n.opted_out_at)#>>'{}' as opted_out_at
    from members m left join notify_members n on n.plant_id = m.plant_id and n.user_id = m.user_id
    where m.plant_id = ${m.plantId} and m.role = 'manager' order by m.display_name
  `;
  const tests = await sql<{ user_id: string; status: string; at: string; error: string }>`
    select distinct on (s.user_id) s.user_id, coalesce(j.status, 'pending') as status, to_json(s.created_at)#>>'{}' as at, coalesce(j.error, '') as error
    from notify_sends s left join meal_wa_jobs j on j.id = s.wa_job_id
    where s.plant_id = ${m.plantId} and s.kind = 'test' and s.created_at > now() - interval '1 day' order by s.user_id, s.created_at desc
  `;
  const workers = await sql<{ worker_id: string; role: string; wa_state: string; ok_at: string | null }>`select worker_id, role, wa_state, to_json(ok_at)#>>'{}' as ok_at from meal_relay_workers order by role, worker_id`;
  const dayStart = (await import("@/lib/mes/rules/dates")).israelInstant((await import("@/lib/mes/rules/dates")).israelYmd(now), 0).toISOString();
  const today = (await sql<{ n: number }>`select count(distinct wa_job_id)::int as n from notify_sends where plant_id = ${m.plantId} and status <> 'held' and wa_job_id is not null and kind <> 'test' and created_at >= ${dayStart}::timestamptz`)[0]?.n ?? 0;
  const { phoneTail } = await import("@/modules/notify/rules/notify");
  return {
    canEdit: hasRole(m, "owner"),
    serverOn: srv.notifyServerOn(),
    settings,
    categories: CATEGORIES.map((c) => cats[c]),
    people: rows.map((r) => {
      const p = who.get(r.user_id);
      const t = tests.find((x) => x.user_id === r.user_id);
      const cells = Object.fromEntries(CATEGORIES.map((c) => {
        const x = rcps.find((y) => y.userId === r.user_id && y.category === c);
        return [c, { level: x?.level ?? null, kinds: x?.kinds ?? [] }];
      })) as Record<Category, NotifyCell>;
      return {
        userId: r.user_id,
        name: p?.name ?? "",
        roles: r.roles.split(",").map((x) => x.trim()).filter(Boolean),
        phoneTail: phoneTail(r.phone),
        phoneOk: Boolean(p?.phone),
        lang: p?.lang ?? "he",
        myLang: r.my_lang ?? "",
        optedOutAt: r.opted_out_at,
        cells,
        test: t ? { status: t.status, at: t.at, error: t.error } : null,
      };
    }),
    workers: workers.map((w) => ({ id: w.worker_id, role: w.role, alive: Boolean(w.ok_at && now.getTime() - Date.parse(w.ok_at) < 5 * 60_000), state: w.wa_state })),
    today,
  };
}

export const getNotify = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<NotifyView>> => settle(async () => view(await member(context.userId))));

const int = (v: unknown, min: number, max: number, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

type SaveInput = {
  enabled: boolean;
  dryRun: boolean;
  dailyCap: number;
  digestAt: string;
  categories: CategorySettings[];
  cells: { userId: string; category: Category; level: Level; kinds: string[] }[];
  langs: { userId: string; lang: string }[];
};

export function saveInput(input: unknown): SaveInput {
  const o = obj(input);
  const digestAt = str(o.digestAt, 5);
  const categories = (Array.isArray(o.categories) ? o.categories : []).flatMap((x): CategorySettings[] => {
    const c = obj(x);
    if (!isCategory(c.category)) return [];
    const d = DEFAULT_CATEGORIES[c.category];
    return [{
      category: c.category,
      quietFrom: isHm(c.quietFrom) ? c.quietFrom : d.quietFrom,
      quietTo: isHm(c.quietTo) ? c.quietTo : d.quietTo,
      quietWeekend: c.quietWeekend !== false,
      perHour: int(c.perHour, 1, 60, d.perHour),
      escalateAfterMin: int(c.escalateAfterMin, 0, 1440, d.escalateAfterMin),
      remindAfterMin: int(c.remindAfterMin, 0, 10080, d.remindAfterMin),
    }];
  });
  const cells = (Array.isArray(o.cells) ? o.cells : []).slice(0, 600).flatMap((x) => {
    const c = obj(x);
    const kinds = (Array.isArray(c.kinds) ? c.kinds : []).map((k) => str(k, 40)).filter(Boolean).slice(0, 20);
    return isCategory(c.category) && isLevel(c.level) ? [{ userId: str(c.userId, 80), category: c.category, level: c.level, kinds: cleanKinds(c.category, kinds) }] : [];
  });
  const langs = (Array.isArray(o.langs) ? o.langs : []).slice(0, 200).map((x) => {
    const c = obj(x);
    return { userId: str(c.userId, 80), lang: isLang(c.lang) ? c.lang : "" };
  });
  return { enabled: o.enabled === true, dryRun: o.dryRun !== false, dailyCap: int(o.dailyCap, 1, 1000, 150), digestAt: isHm(digestAt) ? digestAt : "07:30", categories, cells, langs };
}

/** The owner only. Recipients and languages only for managers of this plant; anything else is refused, nothing is saved */
export const saveNotify = createServerFn({ method: "POST" })
  .validator(saveInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<NotifyView>> =>
    settle(async () => {
      const m = await member(context.userId);
      requireRole(m, "owner");
      const sql = await getSql();
      const mine = new Set((await sql<{ user_id: string }>`select user_id from members where plant_id = ${m.plantId} and role = 'manager'`).map((r) => r.user_id));
      for (const c of [...data.cells, ...data.langs]) if (!mine.has(c.userId)) throw new MesError("אפשר לבחור רק מנהלים של המפעל");
      await withTransaction(async (tx) => {
        await tx`
          insert into notify_settings (plant_id, enabled, dry_run, daily_cap, digest_at, updated_by, updated_at)
          values (${m.plantId}, ${data.enabled}, ${data.dryRun}, ${data.dailyCap}, ${data.digestAt}, ${m.displayName}, now())
          on conflict (plant_id) do update set enabled = excluded.enabled, dry_run = excluded.dry_run, daily_cap = excluded.daily_cap,
            digest_at = excluded.digest_at, updated_by = excluded.updated_by, updated_at = now()
        `;
        for (const c of data.categories)
          await tx`
            insert into notify_categories (plant_id, category, quiet_from, quiet_to, quiet_weekend, per_hour, escalate_after_min, remind_after_min)
            values (${m.plantId}, ${c.category}, ${c.quietFrom}, ${c.quietTo}, ${c.quietWeekend}, ${c.perHour}, ${c.escalateAfterMin}, ${c.remindAfterMin})
            on conflict (plant_id, category) do update set quiet_from = excluded.quiet_from, quiet_to = excluded.quiet_to, quiet_weekend = excluded.quiet_weekend,
              per_hour = excluded.per_hour, escalate_after_min = excluded.escalate_after_min, remind_after_min = excluded.remind_after_min
          `;
        await tx`delete from notify_recipients where plant_id = ${m.plantId}`;
        for (const c of data.cells)
          await tx`insert into notify_recipients (plant_id, user_id, category, level, kinds) values (${m.plantId}, ${c.userId}, ${c.category}, ${c.level}, ${c.kinds}::text[]) on conflict do nothing`;
        for (const l of data.langs)
          await tx`
            insert into notify_members (plant_id, user_id, lang) values (${m.plantId}, ${l.userId}, ${l.lang})
            on conflict (plant_id, user_id) do update set lang = excluded.lang
          `;
      });
      return view(m);
    }, "לא הצלחתי לשמור את הגדרות ההתראות"),
  );

/** The test button: one real message to that person, in their language, whatever the switches (as the meals worker test, #285) */
export const testNotify = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ userId: str(obj(input).userId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<NotifyView>> =>
    settle(async () => {
      const m = await member(context.userId);
      requireRole(m, "owner");
      const sql = await getSql();
      const r = await (await import("@/modules/notify/server/notify.server")).queueNotifyTest(sql, m.plantId, data.userId, new Date());
      if (r === "not-member") throw new MesError("המנהל לא נמצא במפעל");
      if (r === "no-phone") throw new MesError("אין מספר נייד ישראלי תקין בכרטיס של המנהל");
      if (r === "rate") throw new MesError("נשלחה הודעת ניסיון לפני פחות מדקה. להמתין דקה.");
      return view(m);
    }, "לא הצלחתי לשלוח הודעת ניסיון"),
  );

/** Someone who answered "stop" gets messages again only when the owner turns them back on */
export const resumeNotify = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ userId: str(obj(input).userId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<NotifyView>> =>
    settle(async () => {
      const m = await member(context.userId);
      requireRole(m, "owner");
      const sql = await getSql();
      await sql`update notify_members set opted_out_at = null where plant_id = ${m.plantId} and user_id = ${data.userId}`;
      return view(m);
    }),
  );

export type MyNotify = { recipient: boolean; optedOutAt: string | null };

/** Is the signed-in manager a chosen recipient, and did they stop it. Only their own row, never another member's */
export const getMyNotify = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<MyNotify>> =>
    settle(async () => {
      const m = await me(context.userId);
      const sql = await getSql();
      const r = (await sql<{ recipient: boolean; opted_out_at: string | null }>`
        select exists (select 1 from notify_recipients r where r.plant_id = ${m.plantId} and r.user_id = ${m.userId}) as recipient,
               (select to_json(n.opted_out_at)#>>'{}' from notify_members n where n.plant_id = ${m.plantId} and n.user_id = ${m.userId}) as opted_out_at
      `)[0];
      return { recipient: Boolean(r?.recipient), optedOutAt: r?.opted_out_at ?? null };
    }),
  );

/**
 * "Stop messages to me" — the same as answering "stop" in WhatsApp: it writes only the signed-in member's own opt-out and keeps the
 * first time. Turning it back on stays the owner's (resumeNotify).
 */
export const optOutMyNotify = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<MyNotify>> =>
    settle(async () => {
      const m = await me(context.userId);
      const sql = await getSql();
      await sql`
        insert into notify_members (plant_id, user_id, opted_out_at) values (${m.plantId}, ${m.userId}, now())
        on conflict (plant_id, user_id) do update set opted_out_at = coalesce(notify_members.opted_out_at, excluded.opted_out_at)
      `;
      const r = (await sql<{ recipient: boolean; opted_out_at: string | null }>`
        select exists (select 1 from notify_recipients r where r.plant_id = ${m.plantId} and r.user_id = ${m.userId}) as recipient,
               (select to_json(n.opted_out_at)#>>'{}' from notify_members n where n.plant_id = ${m.plantId} and n.user_id = ${m.userId}) as opted_out_at
      `)[0];
      return { recipient: Boolean(r?.recipient), optedOutAt: r?.opted_out_at ?? null };
    }, "לא הצלחתי להפסיק את ההתראות"),
  );

export type NotifyLogRow = {
  at: string;
  type: "send" | "reply";
  name: string;
  tail: string;
  kind: string;
  category: string;
  phase: string;
  what: string;
  status: string;
  error: string;
  code: string;
  action: string;
  result: string;
};

/** The send log: messages and replies of the last 14 days, newest first (up to 300) */
export const getNotifyLog = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<NotifyLogRow[]>> =>
    settle(async () => {
      const m = await member(context.userId);
      const sql = await getSql();
      const sends = await sql<{ at: string; name: string | null; tail: string; kind: string; category: string; phase: string; what: string; status: string; job: string | null; error: string | null; code: string | null; ekind: string | null }>`
        select to_json(s.created_at)#>>'{}' as at, mb.display_name as name, s.chat_tail as tail, s.kind, s.category, s.phase, s.first_line as what,
               s.status, j.status as job, j.error, e.code, e.kind as ekind
        from notify_sends s left join meal_wa_jobs j on j.id = s.wa_job_id left join members mb on mb.user_id = s.user_id and mb.plant_id = s.plant_id
          left join notify_events e on e.id = s.event_id
        where s.plant_id = ${m.plantId} and s.created_at > now() - interval '14 days' order by s.created_at desc limit 300
      `;
      const replies = await sql<{ at: string; name: string | null; tail: string; body: string; action: string; result: string; code: string | null }>`
        select to_json(r.created_at)#>>'{}' as at, mb.display_name as name, r.chat_tail as tail, r.body, r.action, r.result, e.code
        from notify_replies r left join members mb on mb.user_id = r.user_id and mb.plant_id = r.plant_id left join notify_events e on e.id = r.event_id
        where r.plant_id = ${m.plantId} and r.created_at > now() - interval '14 days' order by r.created_at desc limit 300
      `;
      const rows: NotifyLogRow[] = [
        ...sends.map((s) => ({
          at: s.at,
          type: "send" as const,
          name: s.name ?? "",
          tail: s.tail,
          kind: s.ekind ?? s.kind,
          category: s.category,
          phase: s.phase.split(":")[0] ?? "",
          what: s.what,
          // held / dry run as written; a queued one shows its WhatsApp job (pending, taken, done, failed)
          status: s.status === "queued" ? (s.job ?? "pending") : s.status,
          error: s.error ?? "",
          code: s.code ?? "",
          action: "",
          result: "",
        })),
        // an unknown sender's message is not shown in full: only that it was ignored
        ...replies.map((r) => ({ at: r.at, type: "reply" as const, name: r.name ?? "", tail: r.tail, kind: "", category: "", phase: "", what: r.name ? r.body.slice(0, 120) : "", status: "", error: "", code: r.code ?? "", action: r.action, result: r.result })),
      ];
      return rows.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 300);
    }),
  );
