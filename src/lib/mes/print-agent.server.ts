/**
 * הצד של השרת שהסוכן מדבר איתו (server-only). כתובות תחת /api/print-agent/:
 *
 *   POST hello   { computer, version, printers: [{ target, name, model, kind }] }  (כל דקה)
 *                הסוכן מדווח שהוא חי ואילו מדפסות הוא רואה. מדפסת חדשה נכנסת לרשימת המדפסות של המפעל.
 *                עבודה שנלקחה ולא הסתיימה תוך 3 דקות חוזרת לתור. התשובה כוללת latest: גרסת הסוכן העדכנית
 *                (סוכן ישן מוריד את netiv-print-agent.ps1 ומחליף את עצמו).
 *   POST jobs    לוקח את העבודה הבאה בתור (אחת בכל פעם, כדי לא לעבור את מגבלת הגודל של Vercel).
 *                התשובה כוללת wait: כמה שניות לחכות עד הפנייה הבאה (rules/agent-wait.ts).
 *                פנייה כזו היא שתי שאילתות בלבד (המפתח, ולקיחת עבודה) — היא רצה אלפי פעמים ביום.
 *   POST result  { id, ok, error, status?, detail? } סיום עבודה. בפקס: status (sent_to_printer / fax_ok / fax_failed / dry_run / probe)
 *                ו־detail (בבדיקת מדפסת — מה שדפי הניהול שלה החזירו) עוברים ל־meal-fax.server.
 *   POST progress { id }  (סוכן 1.7.0, ביקורת 10.12 #17) העבודה עדיין מודפסת: מאריך את ה־lease (claimed_at), כך שהדפסה ארוכה לא חוזרת
 *                לתור אחרי 3 דקות ולא מודפסת פעמיים.
 *   POST event   { kind: "agent-update-rollback", from, to, why }  (סוכן 1.7.0, ביקורת #7) הגרסה החדשה לא עלתה והסוכן חזר לקודמת.
 *                נרשם ב־alerts_log (source agent), והאתר לא מציע לסוכן הזה את הגרסה הזו שוב במשך 6 שעות (heldLatest).
 *   POST enroll  { computer, version, shared }  בלי מפתח. התוכנית אצל הספק נרשמת ומקבלת קוד להצגה
 *                ומפתח (npa_) שנשמר אצלה. הקוד חד-פעמי ופג. עד שמדביקים אותו בניהול ← מדפסות
 *                אין עבודות. אחרי החיבור הסוכן שייך רק לאותו ספק.
 *
 * כל בקשה מלבד pair עם Authorization: Bearer <מפתח הסוכן>. בלי מפתח תקף: 401.
 */
import { incident } from "@/lib/incidents/hook";
import { routeKeptJobs } from "./printer-api";
import { heldLatest, logAgentRollback } from "@/lib/mes/agent-rollback.server";
export { ROLLBACK_HOLD_HOURS } from "@/lib/mes/agent-rollback.server";
import { SERVER_PRINT_FORMATS } from "@/lib/mes/rules/gold-server-print";
import { LINE_NEVER_BACK } from "@/lib/mes/rules/print-wait";
import { getSql } from "@/lib/db";
import { hashToken } from "@/lib/mes/print-agent";
import { afterDbPoll, afterFullHello, awakeFor, cachedAgent, fastHello, fastPathUsable, fastPoll, notePrintWork, printersHash, rememberAgent, workMark } from "@/lib/mes/print-wake.server";
import { AGENT_VERSION, AGENT_WAIT, agentOnlineInterval, agentOnlineMinutes, agentWait } from "@/lib/mes/rules/agent-wait";
import { reachAgents } from "@/lib/mes/print-reach.server";
import { aliasFor } from "@/lib/mes/rules/print-reach";
import { CONNECTOR_CODE_HOURS, CONNECTOR_VERSION, PAIRING_ALPHABET, formatPairingCode, normalizePairingCode, remoteTarget } from "@/lib/mes/rules/remote-printer";

/** גרסת הסוכן העדכנית — זהה ל־$Version ב־public/print-agent/netiv-print-agent.ps1 (בדיקה שומרת על זה) */
export { AGENT_VERSION } from "@/lib/mes/rules/agent-wait";

type Agent = { id: string; plant_id: string; backup: boolean; awake: boolean; partner_id: string };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

async function agentFrom(request: Request): Promise<Agent | null> {
  const header = request.headers.get("authorization") ?? "";
  const token = header.replace(/^Bearer\s+/i, "").trim();
  if (!/^npa_[0-9a-f]{48}$/.test(token)) return null;
  const tokenHash = await hashToken(token);
  // PRINT_FAST_PATH: שורת הסוכן מהזיכרון הזמני (15 דקות), בלי מסד. חסר — המסד כמו תמיד, ואז נשמר
  const cached = await cachedAgent(tokenHash);
  if (cached) return { ...cached, awake: await awakeFor(cached.plant_id) };
  const sql = await getSql();
  const rows = await sql<Agent>`select id, plant_id, backup, coalesce(wake_until > now(), false) as awake, partner_id from print_agents where token_hash = ${tokenHash}`;
  if (rows[0]) await rememberAgent(tokenHash, rows[0]);
  return rows[0] ?? null;
}

async function body(request: Request): Promise<Record<string, unknown>> {
  try {
    const value = (await request.json()) as unknown;
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** כתובת יעד תקינה: IPv4 עם פורט אופציונלי, או win:<שם מדפסת>. */
function validTarget(target: string): boolean {
  return /^(\d{1,3}\.){3}\d{1,3}(:\d{2,5})?$/.test(target) || /^win:.{1,200}$/.test(target);
}

async function hello(agent: Agent, input: Record<string, unknown>) {
  if (agent.partner_id) return helloPartner(agent, input);
  // PRINT_FAST_PATH, מחוץ לשעות העבודה: אותן מדפסות ואין עבודה חדשה מאז ה־hello המלא האחרון — פעימה בזיכרון בלבד, בלי מסד (מפרט 03b).
  // hello מלא לפחות כל 6 שעות. ביום תמיד מלא
  const hash = printersHash(text(input.computer, 80), text(input.version, 20), Array.isArray(input.printers) ? input.printers.slice(0, 60) : []);
  // an agent that is not on the latest version always takes the full hello: that is where a rolled-back version is held (heldLatest)
  const quick = text(input.version, 20) === AGENT_VERSION ? await fastHello(agent, hash) : null;
  if (quick) return { ...quick, latest: AGENT_VERSION };
  const swept = await workMark(agent.plant_id);
  const sql = await getSql();
  const computer = text(input.computer, 80);
  await sql`
    update print_agents set last_seen = now(), computer = ${computer}, version = ${text(input.version, 20)}
    where id = ${agent.id} and plant_id = ${agent.plant_id}
  `;
  const printers = Array.isArray(input.printers) ? input.printers.slice(0, 60) : [];
  // הסוכן לא מוסיף מדפסות לבד: רק המדפסות שהמנהל הגדיר זמינות.
  // מדפסת מוגדרת שהסוכן רואה מקבלת את הסוכן. כל מה שנמצא נשמר ברשימה לעזרה בשיוך כתובות.
  const discovered: { target: string; name: string; model: string; fax?: boolean; ip?: string }[] = [];
  let matched = 0;
  for (const item of printers) {
    const row = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const target = text(row.target, 220);
    if (!validTarget(target)) continue;
    // fax / ip (סוכן 1.2.0): המדפסת יכולה לשלוח פקס, וכתובת ה־IP שלה (לפקס דרך פורט 9100)
    discovered.push({ target, name: text(row.name, 80) || target, model: text(row.model, 80), ...(row.fax === true ? { fax: true } : {}), ...(text(row.ip, 40) ? { ip: text(row.ip, 40) } : {}) });
    const linked = await sql<{ id: string }>`
      update printers set agent_id = ${agent.id}
      where plant_id = ${agent.plant_id} and queue_name = ${target} and partner_id = ''
      returning id
    `;
    if (linked[0]) matched += 1;
  }
  await sql`update print_agents set discovered = ${JSON.stringify(discovered)} where id = ${agent.id}`;
  // עבודה שסוכן לקח ולא סיים (נפל באמצע) חוזרת לתור — פעם בדקה כאן, לא בכל פנייה לעבודה — רק כשהיא טרייה.
  // עבודה ישנה לא מודפסת "פתאום": תקועה — לא ידוע אם הודפסה; בתור — פג תוקף (משתמש, 15.10.2026: שילוט הודפס
  // לבד ברגע אחר לגמרי). העובד מדפיס שוב מהמסך אם צריך.
  const requeued = await sql<{ id: string }>`
    update print_jobs set status = 'queued', claimed_at = null, agent_id = null
    where plant_id = ${agent.plant_id} and status = 'printing' and claimed_at < now() - interval '3 minutes'
      and format not in ('fax', 'fax-probe')
      -- a job a GOLD FLOW Server took is never handed out again: its own hello makes it "unknown" (ADR-007 §6)
      and coalesce(agent_id, '') not like 'server:%'
      and (keep or (expires_at is not null and expires_at > now()) or created_at > now() - make_interval(mins => ${JOB_FRESH_MIN}))
      and printer_id in (select id from printers where plant_id = ${agent.plant_id} and partner_id = '')
    returning id
  `;
  if (requeued.length) await notePrintWork(agent.plant_id);
  // פקס שנלקח ולא דווח — לא נשלח שוב לבד: אולי כבר יצא, ופקס כפול למסעדה גרוע יותר (בעלים 15.11)
  const stuckFax = await sql<{ id: string }>`
    update print_jobs set status = 'failed', finished_at = now(), payload = null, error = 'לא ידוע אם הפקס נשלח — הסוכן לא דיווח'
    where plant_id = ${agent.plant_id} and status = 'printing' and format in ('fax', 'fax-probe') and claimed_at < now() - interval '5 minutes'
    returning id
  `;
  {
    const fax = await import("@/modules/meals/server/fax.server");
    for (const j of stuckFax) await sql`update meal_fax_log set status = 'failed', error = 'לא ידוע אם הפקס נשלח — הסוכן לא דיווח. לבדוק ביומן הפקס של המדפסת לפני שליחה חוזרת', updated_at = now() where job_id = ${j.id}`;
    await fax.expireFaxes(sql, agent.plant_id);
  }
  const expired = await sql<{ id: string }>`
    update print_jobs
    set status = 'failed', finished_at = now(), payload = null,
        error = case when status = 'printing' then 'לא ידוע אם הודפס — הסוכן לא דיווח. להדפיס שוב מהמסך אם צריך'
                     else 'לא הודפס בזמן — הסוכן לא היה מחובר. להדפיס שוב מהמסך' end
    where plant_id = ${agent.plant_id} and status in ('queued', 'printing') and not keep and expires_at is null and created_at <= now() - make_interval(mins => ${JOB_FRESH_MIN})
      and printer_id in (select id from printers where plant_id = ${agent.plant_id} and partner_id = '')
    returning id
  `;
  if (expired.length) await incident({ plantId: agent.plant_id, area: "print", kind: "print-expired", severity: "normal", key: "print:expired", message: `${expired.length} עבודות הדפסה לא הודפסו בזמן — הסוכן לא היה מחובר`, detail: { jobs: expired.length }, fixHint: "בדקו שהמחשב של סוכן ההדפסה דולק; הדפיסו שוב מהמסך" });
  if (stuckFax.length) await incident({ plantId: agent.plant_id, area: "meals", kind: "fax-unknown", severity: "high", key: "meals:fax-unknown", message: "לא ידוע אם הפקס נשלח — הסוכן לא דיווח", detail: { jobs: stuckFax.length }, fixHint: "בדקו ביומן הפקס של המדפסת לפני שליחה חוזרת" });
  // a sign / label that waited for the plant's line (rules/print-wait.ts) and the line did not come back in 12 hours: not printed
  await sql`
    update print_jobs set status = 'failed', finished_at = now(), payload = null, error = ${LINE_NEVER_BACK}
    where plant_id = ${agent.plant_id} and status = 'queued' and not keep and expires_at is not null and expires_at <= now()
      and format not in ('fax', 'fax-probe')
      and printer_id in (select id from printers where plant_id = ${agent.plant_id} and partner_id = '')
  `;
  // תעודה או הזמנה שמחכה למדפסת: אם המדפסת שלה לא זמינה, ואחרת כן, היא עוברת אליה (משרד איש ה־IT לשעבר, משרד אחר, ואז הראשונה)
  await routeKeptJobs(agent.plant_id);
  await afterFullHello(agent, hash, swept, matched);
  return { ok: true, added: 0, matched, latest: await heldLatest(agent.id, text(input.version, 20), AGENT_VERSION) };
}

/**
 * POST progress (agent 1.7.0+, audit #17): the job is still printing. A job not finished 3 minutes after it was taken goes back to the
 * queue (hello), and a long print (a slow driver, many pages) was then printed twice. The agent calls this every minute while it prints.
 */
async function progress(agent: Agent, input: Record<string, unknown>) {
  const sql = await getSql();
  const rows = await sql<{ id: string }>`
    update print_jobs set claimed_at = now()
    where id = ${text(input.id, 80)} and plant_id = ${agent.plant_id} and agent_id = ${agent.id} and status = 'printing'
    returning id
  `;
  return { ok: Boolean(rows[0]) };
}

/** עבודת הדפסה שחיכתה יותר מזה לא מודפסת עוד — שלט / תווית שנשלחו מזמן היו מודפסים ברגע לא צפוי */
export const JOB_FRESH_MIN = 15;

/** סוכן ראשי "מחובר" = פנה ב־3 הדקות האחרונות (בלילה 8 — הוא שואל כל 5.5 דקות; rules/agent-wait) */
const mainAlive = () => agentOnlineInterval(new Date());

async function nextJob(agent: Agent) {
  // PRINT_FAST_PATH (מפרט 03b): "אין עבודה" בלי מסד כשהמונה לא עלה מאז שהמסד ראה שאין. כל מקרה לא ברור — המסד, כמו קודם
  const fast = await fastPoll(agent);
  if (fast) return fast;
  const mark = await workMark(agent.plant_id);
  const sql = await getSql();
  // סוכן גיבוי (משתמש, 18.10.2026: ה־NUC גיבוי, כל ההדפסות יוצאות מ־GOLD-SERVER): כל עוד סוכן ראשי מחובר —
  // לא לוקח עבודה, ושואל שוב רק בעוד דקה. נפל הראשי — הגיבוי עובד כרגיל עד שהראשי חוזר.
  if (agent.backup) {
    const main = await sql<{ alive: boolean }>`
      select exists (
        select 1 from print_agents
        where plant_id = ${agent.plant_id} and backup = false and partner_id = '' and last_seen > now() - ${mainAlive()}::interval
      ) as alive
    `;
    if (main[0]?.alive) return { job: null, wait: AGENT_WAIT.idle };
  }
  // שאילתה אחת: לוקחים עבודה, ובאותה פנייה — מתי הסוכן הזה הדפיס לאחרונה (לחישוב ההמתנה: מהר רק כשמדפיסים דרכו בפועל)
  const rows = await sql<{ id: string | null; target: string; format: string; payload: string; copies: number; since_last: number | null }>`
    with claimed as (
    update print_jobs set status = 'printing', claimed_at = now(), agent_id = ${agent.id}
    where id = (
      select id from print_jobs
      where plant_id = ${agent.plant_id} and status = 'queued'
        -- רק עבודה טרייה: שלט שחיכה יותר מרבע שעה לא מודפס ברגע אקראי (פג תוקף ב־hello).
        -- פקס (expires_at) — לפי הזמן שלו, ונסיון חוזר רק אחרי not_before (בעלים 15.11)
        and (keep or (expires_at is not null and expires_at > now()) or (expires_at is null and created_at > now() - make_interval(mins => ${JOB_FRESH_MIN})))
        and (not_before is null or not_before <= now())
        and (
          -- תוכנית של ספק: רק המדפסות שהוא שיתף
          (${agent.partner_id} <> '' and printer_id in (
            select id from printers where agent_id = ${agent.id} and partner_id = ${agent.partner_id} and active = true
          ))
          or
          -- סוכן המפעל: כמו קודם, ובלי עבודה ששייכת למדפסת של ספק (גם אם היעד לא win:)
          (${agent.partner_id} = '' and printer_id in (
            select id from printers where plant_id = ${agent.plant_id} and partner_id = ''
          )
          -- GOLD FLOW Server (stage 9): a printer whose owner is a server is printed by that server, in its formats only (never
          -- the fax): the old agent skips those jobs, so a job is never taken twice (rules/gold-server-print.ts)
          and not (format = any(${SERVER_PRINT_FORMATS as unknown as string[]}::text[]) and printer_id in (
            select jsonb_object_keys(case when jsonb_typeof(s.status->'printOwner') = 'object' then s.status->'printOwner' else '{}'::jsonb end)
            from servers s where s.plant_id = ${agent.plant_id} and s.kind = 'plant' and s.revoked_at is null
          ))
          and (
            target not like 'win:%' or lower(target) in (
              select lower(x->>'target') from print_agents pa, jsonb_array_elements(coalesce(nullif(pa.discovered, ''), '[]')::jsonb) x
              where pa.id = ${agent.id} and pa.plant_id = ${agent.plant_id}
            )
          ))
        )
      order by created_at
      limit 1
      for update skip locked
    )
    returning id, target, format, payload, copies
    )
    select c.id, c.target, c.format, c.payload, c.copies,
           (select extract(epoch from now() - max(claimed_at))::float8 from print_jobs where agent_id = ${agent.id}) as since_last
    from (select 1) one left join claimed c on true
  `;
  const row = rows[0];
  let job = row?.id ? { id: row.id, target: row.target, format: row.format, payload: row.payload, copies: Number(row.copies) || 1 } : null;
  // the computer that has the Windows queue is down: this agent takes it through its own queue to the same printer (16.12.2026)
  if (!job && agent.partner_id === "") job = await aliasJob(sql, agent);
  // עבודה שמחכה ל־not_before (ניסיון חוזר של פקס) נהיית זמינה בלי כתיבה: אז "אין עבודה" לא נרשם. שאילתה אחת, רק בפנייה ריקה שהלכה למסד
  const hold = !job && mark != null && fastPathUsable() && (await sql`select 1 from print_jobs where plant_id = ${agent.plant_id} and status = 'queued' and not_before > now() limit 1`).length > 0;
  await afterDbPoll(agent, mark, Boolean(job), new Date(), hold);
  return { job, wait: job ? 0 : agentWait(new Date(), row?.since_last == null ? null : Number(row.since_last), Boolean(agent.awake)) };
}

/**
 * Failover by printer address (sticker printer outage 16.12.2026, rules/print-reach.ts): a fresh job to a Windows queue this agent does
 * not have, while no online agent has that queue, and this agent has its own queue to the same printer address (from the scans). The
 * job is taken as usual (status printing, this agent), and the agent is given ITS queue name; the row keeps the original target.
 * Same filters as the claim above (fresh, not_before, plant printer, not a server-owned printer). Read first, then one guarded update.
 */
async function aliasJob(sql: Awaited<ReturnType<typeof getSql>>, agent: Agent) {
  const cands = await sql<{ id: string; target: string }>`
    select j.id, j.target from print_jobs j
    where j.plant_id = ${agent.plant_id} and j.status = 'queued' and j.target like 'win:%'
      and (j.keep or (j.expires_at is not null and j.expires_at > now()) or (j.expires_at is null and j.created_at > now() - make_interval(mins => ${JOB_FRESH_MIN})))
      and (j.not_before is null or j.not_before <= now())
      and j.printer_id in (select id from printers where plant_id = ${agent.plant_id} and partner_id = '')
      and not (j.format = any(${SERVER_PRINT_FORMATS as unknown as string[]}::text[]) and j.printer_id in (
        select jsonb_object_keys(case when jsonb_typeof(s.status->'printOwner') = 'object' then s.status->'printOwner' else '{}'::jsonb end)
        from servers s where s.plant_id = ${agent.plant_id} and s.kind = 'plant' and s.revoked_at is null
      ))
      and lower(j.target) not in (
        select lower(x->>'target') from print_agents pa, jsonb_array_elements(coalesce(nullif(pa.discovered, ''), '[]')::jsonb) x
        where pa.id = ${agent.id} and pa.plant_id = ${agent.plant_id} and x->>'target' is not null
      )
    order by j.created_at
    limit 20
  `;
  if (!cands.length) return null;
  const now = new Date();
  // this agent is calling right now: online, whatever its last_seen says
  const agents = (await reachAgents(sql, agent.plant_id, now, agentOnlineMinutes(now))).map((a) => (a.id === agent.id ? { ...a, online: true } : a));
  for (const c of cands) {
    const alias = aliasFor(c.target, agent.id, agents);
    if (!alias) continue;
    const got = (
      await sql<{ id: string; format: string; payload: string; copies: number }>`
        update print_jobs set status = 'printing', claimed_at = now(), agent_id = ${agent.id}
        where id = ${c.id} and plant_id = ${agent.plant_id} and status = 'queued'
        returning id, format, payload, copies
      `
    )[0];
    if (got) {
      console.log(`[print-agent] failover: job ${got.id} ${c.target} -> ${alias} via ${agent.id.slice(0, 8)}`);
      return { id: got.id, target: alias, format: got.format, payload: got.payload, copies: Number(got.copies) || 1 };
    }
  }
  return null;
}

async function result(agent: Agent, input: Record<string, unknown>) {
  const sql = await getSql();
  const ok = input.ok === true;
  const jobId = text(input.id, 80);
  const kind = (await sql<{ format: string }>`select format from print_jobs where id = ${jobId} and plant_id = ${agent.plant_id} and agent_id = ${agent.id} and status = 'printing'`)[0]?.format ?? "";
  // פקס: ניסיון חוזר צריך את התוכן, אז קודם יומן הפקס ואז סגירת העבודה (בעלים 15.11)
  if (kind === "fax" || kind === "fax-probe") {
    await import("@/modules/meals/server/fax.server")
      .then((m) => m.onFaxResult(jobId, ok, text(input.error, 300), text(input.status, 30), typeof input.detail === "string" ? input.detail.slice(0, 20000) : ""))
      .catch((e: unknown) => console.error(e));
  }
  const done = await sql<{ id: string }>`
    update print_jobs
    set status = ${ok ? "done" : "failed"}, finished_at = now(), error = ${ok ? "" : text(input.error, 300) || "ההדפסה נכשלה"},
        agent_id = ${agent.id},
        -- תעודה או הזמנה שנכשלה: הקובץ נשאר, ואפשר לשלוח שוב מניהול ← מדפסות
        payload = case when keep and not ${ok} then payload else null end
    where id = ${jobId} and plant_id = ${agent.plant_id}
      and ((agent_id = ${agent.id} and status = 'printing')
        -- audit #17: the result came late (the agent could not reach the site after printing) and the job already went back to the queue.
        -- Nobody took it again yet: it was printed, so it is done, and it is not printed a second time
        or (${ok} and status = 'queued' and agent_id is null and claimed_at is null))
    returning id
  `;
  // תעודה של ספק: "הודפסה" נרשם רק עכשיו, כשהמחשב שלו מדווח שהמקור יצא (בעלים 10.11). תקלה כאן לא מפילה את הדיווח
  if (done[0]) {
    const why = ok ? "" : text(input.error, 300);
    await import("@/lib/mes/api/supplier-notes").then((m) => m.logPartnerPrint(done[0]!.id, ok, why)).catch((e: unknown) => console.error(e));
    // incidents: one per PRINTER (14.12.2026: per format, a good print on another printer cleared it and the owner was never told);
    // only a good print on the same printer clears it. print-incident.server.ts
    const pi = await import("@/lib/mes/print-incident.server");
    if (!ok) {
      const computer = (await sql<{ name: string; computer: string }>`select name, computer from print_agents where id = ${agent.id}`)[0];
      await pi.reportPrintFailure(sql, { plantId: agent.plant_id, jobId: done[0].id, error: why || "ההדפסה נכשלה", agentId: agent.id, computer: computer?.name || computer?.computer || "", format: kind });
    } else await pi.clearPrintFailure(sql, agent.plant_id, done[0].id, kind);
  }
  return { ok: Boolean(done[0]) };
}

/**
 * דיווח של העותק המקומי של הגיבוי הלילי (public/backup/gold-flow-backup.ps1) — דרך מפתח סוכן ההדפסה של אותו מחשב,
 * בלי מפתח נוסף. נשמר ב־backup_copies ומוצג בניהול ← גיבוי (משתמש, 19.10.2026).
 */
async function backupReport(agent: Agent, input: Record<string, unknown>) {
  const sql = await getSql();
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
  const day = text(input.latestDay, 10);
  await sql`
    insert into backup_copies (agent_id, plant_id, computer, reported_at, dir, kept, latest_day, total_bytes, free_bytes, error)
    values (${agent.id}, ${agent.plant_id}, ${text(input.computer, 80)}, now(), ${text(input.dir, 200)}, ${num(input.kept)},
            ${/^\d{4}-\d{2}-\d{2}$/.test(day) ? day : ""}, ${num(input.totalBytes)}, ${num(input.freeBytes)}, ${text(input.error, 300)})
    on conflict (agent_id) do update set computer = excluded.computer, reported_at = now(), dir = excluded.dir, kept = excluded.kept,
      latest_day = excluded.latest_day, total_bytes = excluded.total_bytes, free_bytes = excluded.free_bytes, error = excluded.error
  `;
  return { ok: true };
}

/** hello של תוכנית ספק: רושם רק את המדפסות שהוא בחר לשתף, ולא נוגע במדפסות המפעל */
async function helloPartner(agent: Agent, input: Record<string, unknown>) {
  const sql = await getSql();
  const computer = text(input.computer, 80);
  await sql`
    update print_agents set last_seen = now(), computer = ${computer}, version = ${text(input.version, 20)}
    where id = ${agent.id} and plant_id = ${agent.plant_id}
  `;
  const partner = (await sql<{ name: string }>`select name from partners where id = ${agent.partner_id} and plant_id = ${agent.plant_id}`)[0];
  const partnerName = partner?.name || "";
  const shared = Array.isArray(input.shared) ? input.shared.slice(0, 30) : [];
  const kept: string[] = [];
  const discovered: { target: string; name: string; model: string }[] = [];
  for (const item of shared) {
    const row = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const name = text(row.name, 80);
    if (!name) continue;
    const paper = row.paper === "label" ? "label" : "a4";
    const model = text(row.model, 80);
    const target = remoteTarget(agent.id, name);
    kept.push(target);
    discovered.push({ target, name, model });
    const existing = (await sql<{ id: string }>`select id from printers where plant_id = ${agent.plant_id} and queue_name = ${target}`)[0];
    if (existing) {
      await sql`
        update printers set name = ${name}, location = ${partnerName}, model = ${model}, paper = ${paper},
          active = true, agent_id = ${agent.id}, partner_id = ${agent.partner_id}
        where id = ${existing.id}
      `;
    } else {
      await sql`
        insert into printers (id, plant_id, name, queue_name, location, model, paper, active, agent_id, partner_id)
        values (${crypto.randomUUID()}, ${agent.plant_id}, ${name}, ${target}, ${partnerName}, ${model}, ${paper}, true, ${agent.id}, ${agent.partner_id})
      `;
    }
  }
  if (kept.length) {
    await sql`
      update printers set active = false
      where plant_id = ${agent.plant_id} and agent_id = ${agent.id} and partner_id = ${agent.partner_id} and not (queue_name = any(${kept}))
    `;
  } else {
    await sql`
      update printers set active = false
      where plant_id = ${agent.plant_id} and agent_id = ${agent.id} and partner_id = ${agent.partner_id}
    `;
  }
  await sql`update print_agents set discovered = ${JSON.stringify(discovered)} where id = ${agent.id}`;
  const partnerRequeued = await sql<{ id: string }>`
    update print_jobs set status = 'queued', claimed_at = null, agent_id = null
    where plant_id = ${agent.plant_id} and status = 'printing' and claimed_at < now() - interval '3 minutes'
      and (keep or (expires_at is not null and expires_at > now()) or created_at > now() - make_interval(mins => ${JOB_FRESH_MIN}))
      and printer_id in (select id from printers where agent_id = ${agent.id} and partner_id = ${agent.partner_id})
    returning id
  `;
  if (partnerRequeued.length) await notePrintWork(agent.plant_id);
  await sql`
    update print_jobs
    set status = 'failed', finished_at = now(), payload = null,
        error = 'לא הודפס בזמן — המחשב של הספק לא היה מחובר. להדפיס שוב מהמסך'
    where plant_id = ${agent.plant_id} and status in ('queued', 'printing') and not keep and expires_at is null
      and created_at <= now() - make_interval(mins => ${JOB_FRESH_MIN})
      and printer_id in (select id from printers where agent_id = ${agent.id} and partner_id = ${agent.partner_id})
  `;
  // made while the supplier's computer was not connected (rules/print-wait.ts): it waited 12 hours and the computer did not come back
  await sql`
    update print_jobs set status = 'failed', finished_at = now(), payload = null, error = ${LINE_NEVER_BACK}
    where plant_id = ${agent.plant_id} and status = 'queued' and not keep and expires_at is not null and expires_at <= now()
      and format not in ('fax', 'fax-probe')
      and printer_id in (select id from printers where agent_id = ${agent.id} and partner_id = ${agent.partner_id})
  `;
  return { ok: true, linked: true, agentId: agent.id, added: kept.length, matched: kept.length, latest: CONNECTOR_VERSION };
}

type Pending = { id: string; expired: boolean };

function bearer(request: Request): string {
  return (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
}

/** מדפסות שהתוכנית בחרה לשתף. שם ריק נזרק. */
function sharedOf(input: unknown): { name: string; paper: "label" | "a4"; model: string }[] {
  const list = Array.isArray(input) ? input.slice(0, 30) : [];
  const out: { name: string; paper: "label" | "a4"; model: string }[] = [];
  for (const item of list) {
    const row = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const name = text(row.name, 80);
    if (!name) continue;
    out.push({ name, paper: row.paper === "label" ? "label" : "a4", model: text(row.model, 80) });
  }
  return out;
}

/** התוכנית נרשמת ומקבלת קוד להצגה. בלי משתמש ובלי ספק — הספק נקבע כשמדביקים את הקוד באתר. */
async function enroll(input: Record<string, unknown>): Promise<{ code: string; token: string; expiresAt: string } | null> {
  const sql = await getSql();
  await sql`delete from connector_enrollments where claimed_at is null and expires_at < now()`;
  const open = (await sql<{ n: number }>`select count(*)::int as n from connector_enrollments where claimed_at is null and expires_at > now()`)[0];
  if (Number(open?.n) > 200) return null;
  const { randomBytes } = await import("node:crypto");
  const token = `npa_${randomBytes(24).toString("hex")}`;
  const bytes = randomBytes(8);
  let raw = "";
  for (const b of bytes) raw += PAIRING_ALPHABET[b % PAIRING_ALPHABET.length]!;
  const id = crypto.randomUUID();
  const shared = JSON.stringify(sharedOf(input.shared));
  const row = (await sql<{ expires_at: string }>`
    insert into connector_enrollments (id, code_hash, token_hash, computer, version, shared, expires_at)
    values (${id}, ${await hashToken(raw)}, ${await hashToken(token)}, ${text(input.computer, 80)}, ${text(input.version, 20)}, ${shared}, now() + make_interval(hours => ${CONNECTOR_CODE_HOURS}))
    returning expires_at::text as expires_at
  `)[0];
  if (!row) return null;
  return { code: formatPairingCode(raw), token, expiresAt: row.expires_at };
}

async function pendingFrom(token: string): Promise<Pending | null> {
  if (!/^npa_[0-9a-f]{48}$/.test(token)) return null;
  const sql = await getSql();
  const row = (await sql<{ id: string; fresh: boolean }>`
    select id, expires_at > now() as fresh from connector_enrollments
    where token_hash = ${await hashToken(token)} and claimed_at is null
  `)[0];
  if (!row) return null;
  return { id: row.id, expired: !row.fresh };
}

/** הקוד שהתוכנית מציגה חוזר להיות תקף ל־CONNECTOR_CODE_HOURS מעכשיו. רק לפני שהודבק באתר; אחרי החיבור אין תוקף בכלל */
async function extendPending(pending: Pending) {
  const sql = await getSql();
  const row = (await sql<{ expires_at: string }>`
    update connector_enrollments set expires_at = now() + make_interval(hours => ${CONNECTOR_CODE_HOURS}), last_seen = now()
    where id = ${pending.id} and claimed_at is null
    returning expires_at::text as expires_at
  `)[0];
  return row ? { ok: true, linked: false, expiresAt: row.expires_at } : { ok: false, linked: false };
}

async function pendingHello(pending: Pending, input: Record<string, unknown>) {
  const sql = await getSql();
  const shared = Array.isArray(input.shared) ? JSON.stringify(sharedOf(input.shared)) : null;
  await sql`
    update connector_enrollments
    set last_seen = now(), computer = ${text(input.computer, 80)}, version = ${text(input.version, 20)},
        shared = coalesce(${shared}, shared)
    where id = ${pending.id} and claimed_at is null
  `;
  return { ok: true, linked: false, latest: CONNECTOR_VERSION };
}

/**
 * הדבקת הקוד בניהול ← מדפסות. יוצר את הסוכן עם אותו מפתח שהתוכנית כבר מחזיקה, ורושם את המדפסות.
 * קוד שגוי, שפג או שכבר נוצל: null. הספק לא במפעל: "partner".
 */
export async function claimConnectorCode(plantId: string, partnerId: string, rawCode: string): Promise<{ agentId: string; partnerName: string } | "partner" | null> {
  const code = normalizePairingCode(rawCode);
  if (!code) return null;
  const sql = await getSql();
  const row = (await sql<{ id: string; token_hash: string; computer: string; version: string; shared: string; fresh: boolean }>`
    select id, token_hash, computer, version, shared, expires_at > now() as fresh
    from connector_enrollments
    where code_hash = ${await hashToken(code)} and claimed_at is null
  `)[0];
  if (!row || !row.fresh) return null;
  const partner = (await sql<{ id: string; name: string; active: boolean }>`
    select id, name, active from partners where id = ${partnerId} and plant_id = ${plantId}
  `)[0];
  if (!partner || !partner.active) return "partner";
  const agentId = crypto.randomUUID();
  await sql`
    insert into print_agents (id, plant_id, name, token_hash, computer, version, partner_id, last_seen)
    values (${agentId}, ${plantId}, ${partner.name}, ${row.token_hash}, ${row.computer}, ${row.version}, ${partnerId}, now())
  `;
  const used = await sql<{ id: string }>`
    update connector_enrollments set claimed_at = now(), agent_id = ${agentId}
    where id = ${row.id} and claimed_at is null
    returning id
  `;
  if (!used[0]) {
    await sql`delete from print_agents where id = ${agentId}`;
    return null;
  }
  let shared: unknown = [];
  try {
    shared = JSON.parse(row.shared) as unknown;
  } catch {
    shared = [];
  }
  await helloPartner(
    { id: agentId, plant_id: plantId, backup: false, awake: false, partner_id: partnerId },
    { shared, computer: row.computer, version: row.version },
  );
  return { agentId, partnerName: partner.name };
}

export async function handlePrintAgent(request: Request, action: string): Promise<Response> {
  if (request.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const input = await body(request);
    if (action === "enroll") {
      const created = await enroll(input);
      if (!created) return json({ error: "לא הצלחתי ליצור קוד" }, 429);
      return json({ ok: true, code: created.code, token: created.token, expiresAt: created.expiresAt });
    }
    // a GOLD FLOW Server's token (gfs_…): its own path, the print module (stage 9). The npa_ key below is unchanged
    if (bearer(request).startsWith("gfs_")) {
      const { handleServerPrintAgent } = await import("@/lib/mes/gold-server-print.server");
      return await handleServerPrintAgent(request, action, input);
    }
    const agent = await agentFrom(request);
    if (!agent) {
      const pending = await pendingFrom(bearer(request));
      if (!pending) return json({ error: "מפתח סוכן לא תקף" }, 401);
      // הארכה (בעלים 10.11: "צריך אפשרות הארכה"): גם קוד שפג, כל עוד לא הודבק. אותו קוד, עוד 72 שעות
      if (action === "extend") return json(await extendPending(pending));
      if (pending.expired) return json({ error: "הקוד פג", expired: true }, 401);
      if (action === "hello") return json(await pendingHello(pending, input));
      if (action === "jobs") return json({ job: null, wait: 15, linked: false });
      if (action === "result") return json({ ok: false });
      if (action === "backup") return json({ error: "לא זמין" }, 403);
      return json({ error: "unknown action" }, 404);
    }
    // כבר מחובר: אין קוד להאריך
    if (action === "extend") return json({ ok: true, linked: true });
    if (action === "hello") return json(await hello(agent, input));
    if (action === "jobs") return json(await nextJob(agent));
    if (action === "result") return json(await result(agent, input));
    if (action === "progress") return json(await progress(agent, input));
    if (action === "event") return json(await logAgentRollback(agent.plant_id, agent.id, agent.partner_id ? "תוכנית החיבור" : "סוכן ההדפסה", input));
    if (action === "backup") {
      if (agent.partner_id) return json({ error: "לא זמין" }, 403);
      return json(await backupReport(agent, input));
    }
    return json({ error: "unknown action" }, 404);
  } catch (error) {
    console.error("[print-agent]", error);
    return json({ error: "שגיאת שרת" }, 500);
  }
}
