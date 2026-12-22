/**
 * מסך הבית לפי תפקיד: לכל תפקיד של המנהל — מספרים קצרים עם קישור, ועד כמה שורות עבודה.
 * • מכירות: הלקוחות שלו, ההצעות, העבודות הפתוחות שלהם. • הדפסה: פנטונים בשימוש, יתרות, עבודות בהדפסה.
 * • ייצור: פתיחה ושחרור, מבלטים, משטחים בתחנות. • אדמיניסטרטיבי: אנשים, משלוחים ממתינים, מיילים לאישור.
 * • בעלים: סיכום קצר של הכל (אותם מספרים, בלי צמצום).
 */
import { extStats } from "./ext-route";
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { centerName } from "@/lib/mes/catalog";
import { DUE_WAITING_TEXT } from "@/lib/mes/rules/due-waiting";
import { canOpen, hasRole, ROLE_LABEL, type ManagerRole } from "@/lib/mes/rules/roles";
import type { TodayDot } from "@/lib/mes/rules/admin-nav";
import { parsePantones, pantoneLabel } from "@/lib/mes/rules/pantone";
import { SIDE_B_MARK } from "@/lib/mes/rules/two-sided";
import { requireManager, requireMember, settle } from "./core";
import { moduleActive } from "@/lib/platform/module-registry";
import type { Result } from "./core";
import { agentScope } from "./scope";
import { pantoneText } from "./pantones";
import { ymdShort } from "@/lib/mes/rules/dates";

export type HomeLink = { to: string; search?: Record<string, string> };
export type HomeStat = {
  /** מפתח תרגום (ext.home.*): אם יש, המסך מציג את התרגום במקום label */
  key?: string; label: string; value: number } & HomeLink;
export type HomeLine = { text: string; sub: string } & HomeLink;
export type HomeSection = { role: ManagerRole; title: string; stats: HomeStat[]; lines: HomeLine[] };

const n = (rows: { n: number }[]) => Number(rows[0]?.n ?? 0);

export const roleHome = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<HomeSection[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const plant = member.plantId;
      const owner = member.roles.includes("owner");
      const out: HomeSection[] = [];

      if (hasRole(member, "sales")) {
        const agent = agentScope(member);
        const mine = (alias: string) => `($2 = '' or exists (select 1 from customers c where c.plant_id = ${alias}.plant_id and c.name = ${alias}.customer and c.agent_user_id = $2))`;
        const customers = n(await sql.query<{ n: number }>(`select count(*)::int as n from customers where plant_id = $1 and ($2 = '' or agent_user_id = $2)`, [plant, agent]));
        // מודול הצעות המחיר כבוי (הבעלים 13.12.2026) = בלי מוני ההצעות
        const quotesOn = moduleActive(member, "quotes");
        const drafts = !quotesOn ? 0 : n(await sql.query<{ n: number }>(`select count(*)::int as n from quotes q where q.plant_id = $1 and q.order_id is null and q.status not in ('sent', 'cancelled') and (${mine("q")} or q.created_by = $2)`, [plant, agent]));
        const sent = !quotesOn ? 0 : n(await sql.query<{ n: number }>(`select count(*)::int as n from quotes q where q.plant_id = $1 and q.order_id is null and q.status = 'sent' and (${mine("q")} or q.created_by = $2)`, [plant, agent]));
        const jobs = await sql.query<{ wo_no: string; customer: string; status: string; station: string | null; due: string | null; waiting: boolean }>(
          `select w.wo_no, o.customer, w.status,
                  (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' limit 1) as station,
                  coalesce(w.due_date, o.due_date)::text as due, (w.due_date is null and o.due_waiting) as waiting
           from work_orders w join orders o on o.id = w.order_id
           where w.plant_id = $1 and w.status in ('draft', 'released', 'held') and ${mine("o")}
           order by (w.due_date is null and o.due_waiting), coalesce(w.due_date, o.due_date) nulls last limit 200`,
          [plant, agent],
        );
        out.push({
          role: "sales",
          title: owner ? ROLE_LABEL.sales : "הלקוחות שלי",
          stats: [
            { label: owner ? "לקוחות" : "לקוחות שלי", value: customers, to: "/customers" },
            ...(quotesOn
              ? [
                  { label: "הצעות בטיוטה", value: drafts, to: "/quote" },
                  { label: "הצעות שנשלחו", value: sent, to: "/quote" },
                ]
              : []),
            { label: "עבודות פתוחות", value: jobs.length, to: "/lookup" },
          ],
          lines: jobs.slice(0, owner ? 3 : 8).map((j) => ({
            text: `${j.wo_no} · ${j.customer}`,
            sub: [j.status === "draft" ? "בשחרור" : j.station ? `ב${centerName(j.station)}` : "", j.waiting ? DUE_WAITING_TEXT : j.due ? `אספקה ${ymdShort(j.due)}` : ""].filter(Boolean).join(" · "),
            to: "/lookup",
            search: { q: j.wo_no },
          })),
        });
      }

      if (hasRole(member, "print")) {
        const atPrint = await sql<{ id: string; wo_no: string; center_traits: string | null; spec: string | null }>`
          select w.id, w.wo_no, o.center_traits, o.spec from work_orders w join orders o on o.id = w.order_id
          where w.plant_id = ${plant} and w.status = 'released'
            and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'print' and s.status = 'active')
        `;
        const use = new Map<string, { code: string; coated: string; jobs: string[] }>();
        for (const j of atPrint) {
          for (const p of parsePantones(pantoneText(j.center_traits, j.spec))) {
            const key = `${p.code}|${p.coated}`;
            const cur = use.get(key) ?? { code: p.code, coated: p.coated, jobs: [] };
            cur.jobs.push(j.wo_no);
            use.set(key, cur);
          }
        }
        const stock = await sql<{ code: string; coated: string; balance_kg: number }>`select code, coated, balance_kg from pantones where plant_id = ${plant}`;
        const kgOf = (code: string, coated: string) => Number(stock.find((s) => s.code === code && s.coated === coated)?.balance_kg ?? 0);
        out.push({
          role: "print",
          title: ROLE_LABEL.print,
          stats: [
            { label: "עבודות בהדפסה", value: atPrint.length, to: "/queue/print" },
            { label: "פנטונים בשימוש", value: use.size, to: "/inks" },
            { label: "פנטונים במחסן", value: stock.length, to: "/inks" },
          ],
          lines: [...use.values()].slice(0, owner ? 3 : 8).map((p) => ({
            text: `פנטון ${pantoneLabel(p)}${p.jobs.length > 1 ? " · בכמה עבודות" : ""}`,
            sub: `פק״ע ${p.jobs.join(", ")} · במחסן ${kgOf(p.code, p.coated).toLocaleString("he-IL")} ק״ג`,
            to: "/inks",
          })),
        });
      }

      if (hasRole(member, "production")) {
        const toRelease = n(await sql<{ n: number }>`select count(*)::int as n from work_orders where plant_id = ${plant} and status = 'draft'`);
        // כמו מסך הפתיחה: פקע מבוטלת (איחוד שפורק) היא לא פקע, חוץ מעותק מהישנה; צד ב׳ לא מחכה לפתיחה בפני עצמו
        const toOpen = n(await sql<{ n: number }>`select count(*)::int as n from orders o where o.plant_id = ${plant} and o.cancelled_at is null and o.archived_at is null and not o.aux and o.item_code not like ${"%" + SIDE_B_MARK} and not exists (select 1 from work_orders w where w.order_id = o.id and (w.status <> 'cancelled' or coalesce(w.legacy_no, '') <> '')) and not exists (select 1 from wo_parts p join work_orders pw on pw.id = p.parent_wo_id where p.order_id = o.id and pw.status = 'draft')`);
        const dies = n(await sql<{ n: number }>`select count(*)::int as n from dies where plant_id = ${plant} and status in ('ordered', 'repair')`);
        const pallets = n(await sql<{ n: number }>`
          select count(*)::int as n from work_orders w where w.plant_id = ${plant} and w.status = 'released'
            and exists (select 1 from pallets p where p.dest_wo_id = w.id)
        `);
        const ext = await extStats(sql, plant);
        const queues = await sql<{ center_id: string; n: number }>`
          select s.center_id, count(*)::int as n from route_steps s join work_orders w on w.id = s.work_order_id
          where w.plant_id = ${plant} and w.status = 'released' and s.status = 'active' group by s.center_id order by n desc
        `;
        out.push({
          role: "production",
          title: ROLE_LABEL.production,
          stats: [
            { label: "ממתינות לפתיחה", value: toOpen, to: "/open" },
            { label: "ממתינות לשחרור", value: toRelease, to: "/release" },
            { label: "משטחים בתחנות", value: pallets, to: "/centers" },
            { label: "מבלטים בהזמנה / תיקון", value: dies, to: "/dies" },
            // ספק חיצוני (P1): רק במפעל שיש בו שלב כזה
            ...(ext.enabled
              ? [
                  { label: "לספק חיצוני — ממתין לניתוב", key: "ext.home.pending", value: ext.pending, to: "/ship", search: { view: "ext" } },
                  { label: "לספק חיצוני — נותב", key: "ext.home.routed", value: ext.routed, to: "/ship", search: { view: "ext" } },
                  { label: "אצל ספקים", key: "ext.home.at", value: ext.atSuppliers, to: "/ship", search: { view: "ext" } },
                  { label: "חזר חלקית", key: "ext.home.partial", value: ext.partial, to: "/ship", search: { view: "ext" } },
                ]
              : []),
          ],
          lines: queues.slice(0, owner ? 3 : 8).map((q) => ({ text: centerName(q.center_id), sub: `${Number(q.n)} פקעות בתור`, to: `/queue/${q.center_id}` })),
        });
      }

      if (hasRole(member, "admin")) {
        const people = n(await sql<{ n: number }>`select count(*)::int as n from members where plant_id = ${plant}`);
        const toShip = n(await sql<{ n: number }>`
          select count(*)::int as n from work_orders w join orders o on o.id = w.order_id where w.plant_id = ${plant} and w.status = 'released'
            and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'ship' and s.status = 'active')
            -- מחסן סופרמרקט (rules/supply-mode.ts) לא נספר כממתין למשלוח
            and (o.supply_mode = 'mto' or exists (select 1 from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id where cl.order_id = o.id and c.status in ('open', 'noted') and w.id = any(array(select jsonb_array_elements_text(cl.wo_ids)))))
        
        `);
        const drafts = n(await sql<{ n: number }>`select count(*)::int as n from deliveries where plant_id = ${plant} and status = 'draft'`);
        const mails = await sql<{ summary: string; status: string }>`
          select summary, status from mail_proposals where plant_id = ${plant} and status in ('pending', 'blocked') order by created_at desc limit 200
        `;
        out.push({
          role: "admin",
          title: ROLE_LABEL.admin,
          stats: [
            { label: "אנשים", value: people, to: "/manage", search: { tab: "people" } },
            { label: "ממתינות למשלוח", value: toShip, to: "/ship" },
            { label: "תעודות בטיוטה", value: drafts, to: "/ship" },
            { label: "מיילים לאישור", value: mails.length, to: "/approvals" },
          ],
          lines: mails.slice(0, owner ? 3 : 6).map((m) => ({ text: m.summary, sub: m.status === "blocked" ? "חסום — כפילות" : "ממתין לאישור", to: "/approvals" })),
        });
      }
      return out;
    });
  });

/** שורת המדדים במסך ניהול הייצור: פקעות ברצפה, הצעות מהמייל שממתינות לאישור (באיחור / בסיכון — riskCounts) */
export const floorStats = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ onFloor: number; waiting: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      // two plant-wide counts for the floor's header: once per 30 s per plant, not per open (audit 2026-12, PR-7)
      const { cachedForPlant } = await import("@/lib/mes/plant-cache.server");
      return cachedForPlant("floor-stats", member.plantId, async () => {
        const onFloor = (await sql<{ n: number }>`select count(*)::int as n from work_orders where plant_id = ${member.plantId} and status = 'released'`)[0]?.n ?? 0;
        const waiting = (await sql<{ n: number }>`select count(*)::int as n from mail_proposals where plant_id = ${member.plantId} and status = 'pending'`)[0]?.n ?? 0;
        return { onFloor: Number(onFloor), waiting: Number(waiting) };
      }, 30);
    });
  });

export const LATE_DOT_CACHE = "late-dot";

/**
 * הנקודה על «היום» בתפריט הניהול (Grok, 25.10): מה שהתפקיד רואה — איחור רק למי שרואה סיכון אספקה, ממתין לאישור רק
 * למי שרואה אישורים, ומשימות שלו שעבר זמנן. מבלט שממתין — לא. נקרא עם המסך ופעם בדקה כשהלשונית גלויה.
 */
export const todayDot = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<TodayDot>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const { lateCountFor } = await import("@/lib/mes/risk-api");
      const { overdueTaskCount } = await import("./tasks");
      const { cachedForPlant } = await import("@/lib/mes/plant-cache.server");
      // נקרא פעם בדקה מכל לשונית ניהול פתוחה; ספירת האיחורים עוברת על כל הפקעות הפתוחות — פעם בדקה למפעל מספיק
      const late = canOpen(member, "/brief") ? await cachedForPlant(LATE_DOT_CACHE, member.plantId, () => lateCountFor(member.plantId), 60) : 0;
      const waiting = canOpen(member, "/approvals") ? n(await sql<{ n: number }>`select count(*)::int as n from mail_proposals where plant_id = ${member.plantId} and status = 'pending'`) : 0;
      return { late, waiting, overdue: await overdueTaskCount(member) };
    });
  });
