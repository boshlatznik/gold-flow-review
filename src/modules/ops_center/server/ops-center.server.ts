/**
 * מרכז תפעול (/ops): הנתונים. קריאה בלבד, בלי AI, שאילתות קטנות על אינדקסים קיימים, כולן עם plant_id של המשתמש (tenant-safe).
 * כל תחום נקרא בנפרד: תחום שנכשל מופיע כ"לא נקרא" ולא מפיל את המסך. הכללים והספים: rules/ops-center.ts.
 * GitHub (הבעיות הפתוחות ויומן הפתוחים): רק אם כבר יש בשרת טוקן (GITHUB_OPS_TOKEN, ובהיעדרו GITHUB_RESTORE_TOKEN שכבר קיים בגיבוי), לקריאה בלבד;
 * בלי טוקן, או כשהקריאה נכשלת — קישורים בלבד. שום כתיבה ל־GitHub מכאן.
 */
import type { Sql } from "@/lib/db";
import { buildIdFromEnv } from "@/lib/build-id";
import { plantHasModule } from "@/lib/mes/api/core";
import { agentVersionRows } from "@/lib/mes/agent-versions.server";
import { judgeVersions } from "@/lib/mes/rules/agent-versions";
import { intakeHealth } from "@/lib/mes/mail/intake-health.server";
import { isWorkTime } from "@/lib/mes/rules/agent-wait";
import { backupAgeMin, buildTiles, needsHuman, openCount, overall, parseLedger, sortItems, taskOwner, lowDisk, LIMITS, OPEN_ITEM_LIMIT, type GithubView, type OpenItem, type OpsCenter, type Raw, type TileId } from "@/modules/ops_center/rules/ops-center";
import { israelInstant, israelYmd } from "@/lib/mes/rules/dates";
import { LOCAL_BACKUP_COPIES, STALE_HOURS } from "@/lib/mes/rules/backup-health";
import { FREE_OVERRUN } from "@/lib/mes/rules/first-station";
import { unitScaledJobs } from "@/lib/mes/qty-unit-check.server";

export const OPS_REPO = "boshlatznik/GOLD_MES";
export const OPS_ALERT_URL = `https://github.com/${OPS_REPO}/issues?q=is%3Aissue+is%3Aopen+label%3Aops-alert`;
export const OPS_TODO_URL = `https://github.com/${OPS_REPO}/issues?q=is%3Aissue+is%3Aopen+label%3Aops-todo`;

/** פקעות באיחור, מאותו חישוב של /brief (risk-api computeRisk) — לא מועתק. נשמר דקה לכל מפעל, כדי שרענון המסך לא יחשב את הלוח כל פעם */
export type LateJobs = { count: number; rows: { woNo: string; customer: string; daysLate: number }[] };
const lateCache = new Map<string, { at: number; value: LateJobs }>();
export async function lateJobs(plantId: string): Promise<LateJobs> {
  const hit = lateCache.get(plantId);
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  const { computeRisk } = await import("@/lib/mes/risk-api");
  const board = await computeRisk(plantId, false);
  const late = board.rows.filter((r) => r.level === "late").sort((a, b) => b.daysLate - a.daysLate);
  const value: LateJobs = { count: board.counts.late, rows: late.slice(0, OPEN_ITEM_LIMIT).map((r) => ({ woNo: r.woNo, customer: r.customer, daysLate: r.daysLate })) };
  lateCache.set(plantId, { at: Date.now(), value });
  return value;
}

const mins = (since: string | Date | null, now: Date): number | null => (since ? Math.max(0, Math.floor((now.getTime() - new Date(since).getTime()) / 60000)) : null);
const num = (v: unknown) => Number(v ?? 0) || 0;

async function section<T>(id: TileId, failed: TileId[], run: () => Promise<T | null>): Promise<T | null> {
  try {
    return await run();
  } catch {
    failed.push(id);
    return null;
  }
}

export async function opsRaw(sql: Sql, plantId: string, now: Date, late: LateJobs | null = null): Promise<Raw> {
  const failed: TileId[] = [];
  const at = now.toISOString();
  const dayStart = israelInstant(israelYmd(now), 0);
  const today = israelYmd(now);

  const intake = await section("intake", failed, async () => {
    const h = await intakeHealth(sql, plantId, now);
    const q = (await sql<{ pending: number; oldest: string | null; today: number }>`
      select count(*) filter (where status = 'pending')::int as pending,
             min(created_at) filter (where status = 'pending')::text as oldest,
             count(*) filter (where created_at >= ${dayStart})::int as today
      from mail_proposals where plant_id = ${plantId} and created_at > ${at}::timestamptz - interval '60 days'
    `)[0]!;
    return { mailAgeMin: mins(h?.lastOkPullAt ?? null, now), mailStale: Boolean(h?.stale), mailConnected: Boolean(h), pending: num(q.pending), pendingOldestMin: mins(q.oldest, now), newToday: num(q.today) };
  });

  const production = await section("production", failed, async () => {
    const q = (await sql<{ released: number; opened: number; done: number; stuck: number; overdue: number }>`
      select
        (select count(*) from work_orders w1 where w1.plant_id = ${plantId} and w1.status = 'released')::int as released,
        (select count(*) from work_orders w2 where w2.plant_id = ${plantId} and w2.created_at >= ${dayStart} and w2.status <> 'cancelled')::int as opened,
        (select count(*) from work_orders w3 where w3.plant_id = ${plantId} and w3.status = 'done' and w3.created_at >= ${dayStart})::int as done,
        (select count(*) from work_orders w where w.plant_id = ${plantId} and w.status = 'released'
           and coalesce((select max(m.created_at) from movements m where m.work_order_id = w.id and m.plant_id = ${plantId} and m.undone_at is null), w.created_at) < ${at}::timestamptz - interval '3 days')::int as stuck,
        (select count(*) from tasks t where t.plant_id = ${plantId} and t.status <> 'done' and t.due_date < ${today}::date)::int as overdue
    `)[0]!;
    return { released: num(q.released), openedToday: num(q.opened), doneToday: num(q.done), stuck: num(q.stuck), overdueTasks: num(q.overdue), late: late ? late.count : null };
  });

  const shipping = await section("shipping", failed, async () => {
    const q = (await sql<{ issued: number; drafts: number; proof: number }>`
      select count(*) filter (where status = 'issued' and issued_at >= ${dayStart})::int as issued,
             count(*) filter (where status = 'draft')::int as drafts,
             count(*) filter (where status = 'issued' and pod_name = '' and issued_at < ${at}::timestamptz - interval '3 days' and issued_at > ${at}::timestamptz - interval '60 days')::int as proof
      from deliveries where plant_id = ${plantId} and created_at > ${at}::timestamptz - interval '90 days'
    `)[0]!;
    // DISPATCH-V2: התראת עצירה — משאית שעומדת מעל הסף רחוק מתחנה מתוכננת ומהמפעל
    const stopped = await (await import("@/lib/mes/dispatch.server")).stopAlerts(sql, plantId, israelYmd(now), now.getTime());
    return { issuedToday: num(q.issued), drafts: num(q.drafts), awaitingProof: num(q.proof), stoppedTrucks: stopped.length };
  });

  const warehouse = await section("warehouse", failed, async () => {
    const q = (await sql<{ n: number }>`select count(*)::int as n from purchase_receipts where plant_id = ${plantId} and status = 'approved' and created_at >= ${dayStart}`)[0]!;
    return { receiptsToday: num(q.n) };
  });

  const purchasing = await section("purchasing", failed, async () => {
    const q = (await sql<{ drafts: number; today: number; failed: number; overdue: number; notrec: number; sendfail: number }>`
      with po as (
        select o.status, o.hash_state, o.created_at, o.approved_at,
               coalesce((select min(l.due_date) from purchase_lines l where l.order_id = o.id), o.due_date) as due,
               -- הניסיון האחרון לשלוח לספק נכשל ואין אחריו מסירה (כמו rules/send.ts lastSendFailed)
               coalesce((select e.action from purchase_order_events e where e.plant_id = o.plant_id and e.order_id = o.id and e.action in ('sent', 'send-failed') order by e.at desc, e.id desc limit 1) = 'send-failed', false) as send_failed,
               exists (select 1 from purchase_receipts r where r.plant_id = o.plant_id and r.po_number = o.number and r.status = 'approved') as received
        from purchase_orders o where o.plant_id = ${plantId} and o.created_at > ${at}::timestamptz - interval '90 days'
      )
      select count(*) filter (where status = 'draft')::int as drafts,
             count(*) filter (where status = 'approved' and created_at >= ${dayStart})::int as today,
             count(*) filter (where hash_state = 'failed')::int as failed,
             count(*) filter (where status = 'approved' and not received and due < ${today}::date)::int as overdue,
             count(*) filter (where status = 'approved' and not received and (due is null or due >= ${today}::date) and approved_at < ${at}::timestamptz - interval '3 days')::int as notrec,
             count(*) filter (where status = 'approved' and send_failed)::int as sendfail
      from po
    `)[0]!;
    return { drafts: num(q.drafts), approvedToday: num(q.today), hashFailed: num(q.failed), overdue: num(q.overdue), notReceived: num(q.notrec), sendFailed: num(q.sendfail) };
  });

  const hash = await section("hash", failed, async () => {
    const s = (await sql<{ last_seen: string | null; mode: string; last_error: string }>`select last_seen::text as last_seen, mode, last_error from hash_sync where plant_id = ${plantId}`)[0];
    if (!s) return null;
    const q = (await sql<{ failed: number; unsynced: number }>`
      select count(*) filter (where hash_status = 'failed')::int as failed,
             count(*) filter (where hash_status = 'sent' and issued_at < ${at}::timestamptz - interval '1 hour')::int as unsynced
      from deliveries where plant_id = ${plantId} and status = 'issued' and issued_at > ${at}::timestamptz - interval '14 days'
    `)[0]!;
    return { syncAgeMin: mins(s.last_seen, now), mode: s.mode, lastError: s.last_error !== "", notesFailed: num(q.failed), notesUnsynced: num(q.unsynced) };
  });

  const agents = await section("agents", failed, async () => {
    const a = (await sql<{ n: number; seen: string | null }>`select count(*)::int as n, max(last_seen)::text as seen from print_agents where plant_id = ${plantId} and backup = false`)[0]!;
    const j = (await sql<{ old: number; failed: number }>`
      select count(*) filter (where status = 'queued' and created_at < ${at}::timestamptz - interval '15 minutes')::int as old,
             count(*) filter (where status = 'failed' and created_at >= ${dayStart})::int as failed
      from print_jobs where plant_id = ${plantId} and created_at > ${at}::timestamptz - interval '2 days'
    `)[0]!;
    if (!num(a.n) && !num(j.old) && !num(j.failed)) return null;
    return { printAgents: num(a.n), printAgeMin: mins(a.seen, now), queuedOld: num(j.old), failedToday: num(j.failed) };
  });

  const hosts = await section("hosts", failed, async () => {
    const copies = await sql.query<{ computer: string; latest_day: string; free: string; error: string }>(`select computer, latest_day, free_bytes::text as free, error from ${LOCAL_BACKUP_COPIES} c where plant_id = $1 order by computer`, [plantId]);
    const workers = (await plantHasModule(plantId, "meals", sql))
      ? await sql<{ worker_id: string; ok_at: string | null }>`select worker_id, ok_at::text as ok_at from meal_relay_workers where seen_at > ${at}::timestamptz - interval '7 days' order by worker_id`
      : [];
    const versions = await agentVersionRows(sql, plantId, at);
    if (!copies.length && !workers.length && !versions.length) return null;
    return {
      backups: copies.map((c) => ({ computer: c.computer, ageMin: backupAgeMin(c.latest_day, now, (d) => israelInstant(d, 0)), error: c.error !== "", lowDisk: lowDisk(Number(c.free)) })),
      workers: workers.map((w) => ({ id: w.worker_id, ageMin: mins(w.ok_at, now) })),
      versions,
    };
  });

  const meals = await section("meals", failed, async () => {
    if (!(await plantHasModule(plantId, "meals", sql))) return null;
    const s = (await sql<{ enabled: boolean; dry_run: boolean }>`select enabled, dry_run from meal_auto_settings where plant_id = ${plantId}`)[0];
    if (!s) return null;
    const q = (await sql<{ last: string | null; today: number }>`select max(at)::text as last, count(*) filter (where at >= ${dayStart})::int as today from meal_auto_actions where plant_id = ${plantId} and at > ${at}::timestamptz - interval '2 days'`)[0]!;
    const r = (await sql<{ seen: string | null; pending: number }>`
      select (select max(relay_seen_at)::text from meal_auto_settings where plant_id = ${plantId} and enabled) as seen,
             (select count(*) from meal_wa_jobs where plant_id = ${plantId} and status = 'pending' and created_at < ${at}::timestamptz - interval '10 minutes')::int as pending
    `)[0]!;
    return { enabled: s.enabled, dryRun: s.dry_run, lastActionAgeMin: mins(q.last, now), todayActions: num(q.today), relayAgeMin: mins(r.seen, now), pendingOld: num(r.pending) };
  });

  // האתר ובסיס הנתונים ענו כדי שנגיע לכאן; בדיקות ה־CI וה־deploy חיות ב־ops-alert (GitHub)
  return { intake, production, shipping, warehouse, purchasing, hash, agents, hosts, meals, deploy: { buildId: buildIdFromEnv(process.env) }, failed };
}

const LIM = OPEN_ITEM_LIMIT;

/**
 * הפריטים הפתוחים עצמם (לא רק מספרים): מה, בן כמה, ממי מחכה, והקישור. כל קריאה לפי plant_id, עד LIM מכל סוג, הישן קודם.
 * סוג שנכשל נשמט (האריח שלו כבר מראה "לא נקרא" דרך opsRaw), ולא מפיל את השאר.
 */
export async function opsItems(sql: Sql, plantId: string, now: Date, late: LateJobs | null = null): Promise<OpenItem[]> {
  const today = israelYmd(now);
  const at = now.toISOString();
  const out: OpenItem[] = [];
  const grab = async (run: () => Promise<OpenItem[]>) => {
    try {
      out.push(...(await run()));
    } catch {
      // סוג שלא נקרא לא מפיל את הרשימה
    }
  };
  const age = (v: string | null) => mins(v, now);
  const short = (t: string, n = 70) => (t.length > n ? `${t.slice(0, n)}…` : t);

  await grab(async () =>
    (await sql<{ summary: string; at: string }>`select summary, created_at::text as at from mail_proposals where plant_id = ${plantId} and status = 'pending' and created_at > ${at}::timestamptz - interval '60 days' order by created_at limit ${LIM}`).map((r) => ({ area: "intake", kind: "draft", label: short(r.summary || "—"), ageMin: age(r.at), owner: "admin", href: "/approvals" })),
  );
  await grab(async () =>
    (await sql<{ wo_no: string; at: string }>`
      select w.wo_no, coalesce((select max(m.created_at) from movements m where m.work_order_id = w.id and m.undone_at is null), w.created_at)::text as at
      from work_orders w where w.plant_id = ${plantId} and w.status = 'released'
        and coalesce((select max(m.created_at) from movements m where m.work_order_id = w.id and m.undone_at is null), w.created_at) < ${at}::timestamptz - interval '3 days'
      order by 2 limit ${LIM}`).map((r) => ({ area: "production", kind: "stuckWo", label: r.wo_no, ageMin: age(r.at), owner: "production", href: `/lookup?woNo=${encodeURIComponent(r.wo_no)}` })),
  );
  // שחרור: פקע בטיוטה עם מסלול, מעל יום במסך השחרור (listRelease: טיוטה, הזמנה שלא בארכיון ולא בוטלה). מי שמשחרר: ייצור
  await grab(async () =>
    (await sql<{ wo_no: string; customer: string; at: string }>`
      select w.wo_no, o.customer, w.created_at::text as at
      from work_orders w join orders o on o.id = w.order_id
      where w.plant_id = ${plantId} and w.status = 'draft' and o.archived_at is null and o.cancelled_at is null
        and w.created_at < ${at}::timestamptz - interval '1 day' and w.created_at > ${at}::timestamptz - interval '90 days'
        and exists (select 1 from route_steps s where s.work_order_id = w.id)
      order by w.created_at limit ${LIM}`).map((r) => ({ area: "production", kind: "jobRelease", label: short(`${r.wo_no} · ${r.customer}`), ageMin: age(r.at), owner: "production", href: `/release?wo=${encodeURIComponent(r.wo_no)}` })),
  );
  // יחידות בתחנת גיליונות (הבעלים 2.12, COMB/0066 בשטאנץ: 70,200 על גיליון של 13): כמות × יחידות בגיליון הרבה מעל מה שתוכנן
  await grab(async () =>
    (await unitScaledJobs(sql, plantId, LIM)).map((r) => ({ area: "production", kind: "qtyUnit", label: short(`${r.woNo} · ${r.qty.toLocaleString("he-IL")} × ${r.ups} · ${r.customer}`), ageMin: age(r.at), owner: "production", href: `/lookup?woNo=${encodeURIComponent(r.woNo)}` })),
  );
  // הפרש בתעודה: תעודה פתוחה (טיוטה / הונפקה ועוד לא נמסרה) שבה סך מה שיוצא להזמנה בכל התעודות שלא בוטלו עובר את ההזמנה ביותר מהחריגה החינמית (first-station FREE_OVERRUN)
  await grab(async () =>
    (await sql<{ id: string; doc_no: string; customer: string; at: string }>`
      select d.id, d.doc_no, d.customer, d.created_at::text as at from deliveries d
      where d.plant_id = ${plantId} and d.status in ('draft', 'issued') and d.created_at > ${at}::timestamptz - interval '30 days'
        and exists (
          select 1 from delivery_lines l join orders o on o.id = l.order_id
          where l.delivery_id = d.id and o.qty_ordered > 0
            and (select coalesce(sum(l2.qty), 0) from delivery_lines l2 join deliveries d2 on d2.id = l2.delivery_id where l2.order_id = l.order_id and d2.status <> 'cancelled') > o.qty_ordered * ${1 + FREE_OVERRUN}::numeric
        )
      order by d.created_at limit ${LIM}`).map((r) => ({ area: "shipping", kind: "noteDiff", label: short(`${r.doc_no} · ${r.customer}`), ageMin: age(r.at), owner: "admin", href: `/ship/${r.id}` })),
  );
  await grab(async () =>
    (await sql<{ title: string; role: string; due: string }>`select title, assignee_role as role, due_date::text as due from tasks where plant_id = ${plantId} and status <> 'done' and due_date < ${today}::date order by due_date limit ${LIM}`).map((r) => ({ area: "production", kind: "overdueTask", label: short(r.title), ageMin: age(`${r.due}T00:00:00Z`), owner: taskOwner(r.role), href: "/tasks" })),
  );
  await grab(async () =>
    (await sql<{ title: string; at: string }>`select title, created_at::text as at from tasks where plant_id = ${plantId} and status <> 'done' and assignee_role = 'owner' order by created_at limit ${LIM}`).map((r) => ({ area: "deploy", kind: "ownerTask", label: short(r.title), ageMin: age(r.at), owner: "owner", href: "/tasks" })),
  );
  await grab(async () =>
    (await sql<{ id: string; doc_no: string; customer: string; at: string }>`select id, doc_no, customer, created_at::text as at from deliveries where plant_id = ${plantId} and status = 'draft' and created_at < ${at}::timestamptz - interval '1 day' and created_at > ${at}::timestamptz - interval '90 days' order by created_at limit ${LIM}`).map((r) => ({ area: "shipping", kind: "noteDraft", label: short(`${r.doc_no} · ${r.customer}`), ageMin: age(r.at), owner: "admin", href: `/ship/${r.id}` })),
  );
  await grab(async () =>
    (await sql<{ id: string; doc_no: string; customer: string; st: string; at: string }>`
      select id, doc_no, customer, hash_status as st, issued_at::text as at from deliveries
      where plant_id = ${plantId} and status = 'issued' and issued_at > ${at}::timestamptz - interval '14 days'
        and (hash_status = 'failed' or (hash_status = 'sent' and issued_at < ${at}::timestamptz - interval '1 hour')) order by issued_at limit ${LIM}`).map((r) => ({ area: "hash", kind: r.st === "failed" ? "noteFailed" : "noteUnsynced", label: short(`${r.doc_no} · ${r.customer}`), ageMin: age(r.at), owner: "admin", href: `/ship/${r.id}` })),
  );
  await grab(async () =>
    (await sql<{ id: string; number: string | null; supplier_name: string; st: string; status: string; at: string }>`
      select id, number::text as number, supplier_name, hash_state as st, status, created_at::text as at from purchase_orders
      where plant_id = ${plantId} and created_at > ${at}::timestamptz - interval '90 days'
        and (hash_state = 'failed' or (status = 'draft' and created_at < ${at}::timestamptz - interval '2 days')) order by created_at limit ${LIM}`).map((r) => ({ area: "purchasing", kind: r.st === "failed" ? "poFailed" : "poDraft", label: short(`${r.number ?? "—"} · ${r.supplier_name}`), ageMin: age(r.at), owner: "admin", href: `/purchasing/${r.id}` })),
  );
  await grab(async () =>
    (await sql<{ id: string; number: string | null; supplier_name: string; at: string }>`
      select o.id, o.number::text as number, o.supplier_name,
             (select max(e.at) from purchase_order_events e where e.plant_id = o.plant_id and e.order_id = o.id and e.action = 'send-failed')::text as at
      from purchase_orders o
      where o.plant_id = ${plantId} and o.status = 'approved' and o.created_at > ${at}::timestamptz - interval '90 days' 
        and (select e.action from purchase_order_events e where e.plant_id = o.plant_id and e.order_id = o.id and e.action in ('sent', 'send-failed') order by e.at desc, e.id desc limit 1) = 'send-failed'
      order by 4 limit ${LIM}`).map((r) => ({ area: "purchasing", kind: "poSendFailed", label: short(`${r.number ?? "—"} · ${r.supplier_name}`), ageMin: age(r.at), owner: "admin", href: `/purchasing/${r.id}` })),
  );
  if (late) {
    // באיחור לפי /brief: הכי מאחרת קודם. הגיל — ימי עבודה שחלפו מהאספקה (כמו שהמסך שם אומר), במינימום יום
    out.push(...late.rows.map((r): OpenItem => ({ area: "production", kind: "lateDelivery", label: `${r.woNo} · ${r.customer}`.slice(0, 70), ageMin: Math.max(1, r.daysLate) * 1440, owner: "production", href: "/brief" })));
  }
  await grab(async () =>
    (await sql<{ id: string; number: string | null; supplier_name: string; due: string | null; at: string | null; late: boolean }>`
      with po as (
        select o.id, o.number, o.supplier_name, o.approved_at,
               coalesce((select min(l.due_date) from purchase_lines l where l.order_id = o.id), o.due_date) as due,
               exists (select 1 from purchase_receipts r where r.plant_id = o.plant_id and r.po_number = o.number and r.status = 'approved') as received
        from purchase_orders o where o.plant_id = ${plantId} and o.status = 'approved' and o.created_at > ${at}::timestamptz - interval '90 days'
      )
      select id, number::text as number, supplier_name, due::text as due, approved_at::text as at, (due < ${today}::date) as late
      from po where not received and (due < ${today}::date or approved_at < ${at}::timestamptz - interval '3 days')
      order by coalesce(due, approved_at::date) limit ${LIM}`).map((r) => ({
      area: "purchasing",
      kind: r.late ? "poOverdue" : "poNotReceived",
      label: short(`${r.number ?? "—"} · ${r.supplier_name}`),
      ageMin: r.late && r.due ? age(`${r.due}T00:00:00Z`) : age(r.at),
      owner: "admin",
      href: `/purchasing/${r.id}`,
    })),
  );
  await grab(async () => {
    const copies = await sql.query<{ computer: string; latest_day: string }>(`select computer, latest_day from ${LOCAL_BACKUP_COPIES} c where plant_id = $1`, [plantId]);
    if (!isWorkTime(now)) return [];
    return copies.flatMap((c) => {
      const a = backupAgeMin(c.latest_day, now, (d) => israelInstant(d, 0));
      return a !== null && a > STALE_HOURS * 60 ? [{ area: "hosts", kind: "backupOld", label: short(c.computer || "—"), ageMin: a, owner: "agent", href: "/manage?tab=backup" } as OpenItem] : [];
    });
  });
  await grab(async () => {
    if (!isWorkTime(now) || !(await plantHasModule(plantId, "meals", sql))) return [];
    const ws = await sql<{ worker_id: string; ok_at: string | null }>`select worker_id, ok_at::text as ok_at from meal_relay_workers where seen_at > ${at}::timestamptz - interval '7 days' order by worker_id`;
    return ws.flatMap((w) => {
      const a = mins(w.ok_at, now);
      return a === null || a > LIMITS.mealsRelay ? [{ area: "hosts", kind: "workerDown", label: short(w.worker_id), ageMin: a, owner: "agent", href: "/manage?tab=meals" } as OpenItem] : [];
    });
  });
  if (isWorkTime(now)) {
    await grab(async () =>
      (await sql<{ name: string; computer: string; seen: string }>`select name, computer, last_seen::text as seen from print_agents where plant_id = ${plantId} and backup = false and last_seen < ${at}::timestamptz - interval '30 minutes' order by last_seen limit ${LIM}`).map((r) => ({ area: "agents", kind: "agentOffline", label: short(r.computer || r.name || "—"), ageMin: age(r.seen), owner: "agent", href: "/manage?tab=printers" })),
    );
    await grab(async () =>
      (await sql<{ seen: string; computer: string }>`select last_seen::text as seen, computer from hash_sync where plant_id = ${plantId} and last_seen < ${at}::timestamptz - interval '30 minutes'`).map((r) => ({ area: "hash", kind: "hashAgentOffline", label: short(r.computer || "Hashavshevet"), ageMin: age(r.seen), owner: "agent", href: "/manage?tab=hash" })),
    );
  }
  await grab(async () =>
    (await sql<{ name: string; at: string }>`
      select coalesce(p.name, j.center_id) as name, j.created_at::text as at from print_jobs j left join printers p on p.id = j.printer_id
      where j.plant_id = ${plantId} and j.status = 'queued' and j.created_at < ${at}::timestamptz - interval '15 minutes' and j.created_at > ${at}::timestamptz - interval '2 days' order by j.created_at limit ${LIM}`).map((r) => ({ area: "agents", kind: "printStuck", label: short(r.name), ageMin: age(r.at), owner: "agent", href: "/manage?tab=prints" })),
  );
  await grab(async () =>
    (await sql<{ kind: string; at: string }>`select kind, created_at::text as at from meal_wa_jobs where plant_id = ${plantId} and status = 'pending' and created_at < ${at}::timestamptz - interval '10 minutes' order by created_at limit ${LIM}`).map((r) => ({ area: "meals", kind: "mealJob", label: r.kind, ageMin: age(r.at), owner: "system", href: "/manage?tab=meals" })),
  );
  return sortItems(out);
}

const cache = new Map<string, { at: number; value: GithubView }>();

/** GitHub, קריאה בלבד, אם כבר יש טוקן. כשל או בלי טוקן — קישורים. נשמר דקה בזיכרון */
export async function githubView(env: Record<string, string | undefined> = process.env, fetcher: typeof fetch = fetch): Promise<GithubView> {
  const links = { read: false as const, alertsUrl: OPS_ALERT_URL, todoUrl: OPS_TODO_URL };
  const token = (env.GITHUB_OPS_TOKEN || env.GITHUB_RESTORE_TOKEN || "").trim();
  if (!token) return links;
  const hit = cache.get(token.slice(-6));
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  const get = async (labels: string) => {
    const res = await fetcher(`https://api.github.com/repos/${OPS_REPO}/issues?state=open&labels=${labels}&per_page=50`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) throw new Error(String(res.status));
    return ((await res.json()) as { number: number; title: string; html_url: string; updated_at: string; created_at: string; body: string | null; pull_request?: unknown }[]).filter((i) => !i.pull_request);
  };
  try {
    const [alerts, todo] = await Promise.all([get("ops-alert"), get("ops-todo")]);
    const first = todo[0];
    const sections = first ? parseLedger(first.body ?? "") : [];
    const value: GithubView = {
      read: true,
      alertsUrl: OPS_ALERT_URL,
      todoUrl: OPS_TODO_URL,
      alerts: alerts.map((i) => ({ number: i.number, title: i.title, url: i.html_url, updatedAt: i.updated_at, createdAt: i.created_at })),
      ledger: first ? { url: first.html_url, sections, open: openCount(sections) } : null,
    };
    cache.set(token.slice(-6), { at: Date.now(), value });
    return value;
  } catch {
    return links;
  }
}

export async function opsCenter(sql: Sql, plantId: string, now = new Date(), github: () => Promise<GithubView> = githubView, late: (plantId: string) => Promise<LateJobs> = lateJobs): Promise<OpsCenter> {
  const lateNow = await late(plantId).catch(() => null);
  const [raw, gh, items] = await Promise.all([opsRaw(sql, plantId, now, lateNow), github(), opsItems(sql, plantId, now, lateNow)]);
  const tiles = buildTiles(raw, now);
  return { at: now.toISOString(), level: overall(tiles), tiles, needs: needsHuman(tiles), buildId: raw.deploy?.buildId ?? "", github: gh, items, versions: judgeVersions(raw.hosts?.versions ?? [], now) };
}
