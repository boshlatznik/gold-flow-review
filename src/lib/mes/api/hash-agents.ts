/**
 * סוכנים מחשבשבת → כרטיסי הלקוחות (בעלים 29.10.2026: "תשייך כל לקוח לסוכן שלו").
 *
 * • previewHashAgents: קובץ הסוכנים מחשבשבת (rules/hash-agents) מול כרטיסי הלקוחות — התאמה כמו באלפון (מספר לקוח = מפתח
 *   החשבון, ח.פ., שם זהה; שם שמתאים לשני חשבונות לא מותאם). לכל סוכן בחשבשבת: כמה לקוחות יש לו שם וכמה נמצאו כאן, והסוכן
 *   ב־GOLD FLOW שמתאים לשמו (מנהל עם תפקיד מכירות).
 * • applyHashAgents: השיוך שאושר — לכל כרטיס נרשם הסוכן שלו בחשבשבת (מספר ושם, גם בלי משתמש ב־GOLD FLOW — בעלים 30.10),
 *   וכשנבחר לו סוכן ב־GOLD FLOW — גם הסוכן במערכת.
 * בעלים / אדמיניסטרטיבי, כמו שיוך סוכן במסך הלקוחות.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { matchAccount } from "@/lib/mes/rules/hash-index";
import { parseHashAgentsCsv, type AgentAccount } from "@/lib/mes/rules/hash-agents";
import { agentForHash, salesAgents } from "./sales-agents";
import { MesError, obj, requireManager, requireMember, requireRole, settle, str, type Result } from "./core";

export type HashAgent = {
  no: number;
  name: string;
  active: boolean;
  /** לקוחות בחשבשבת שהסוכן רשום עליהם */
  accounts: number;
  /** מהם — כרטיסי לקוח כאן */
  cards: number;
  suggestedUserId: string;
};

export type HashAgentRow = {
  customerId: string;
  name: string;
  accountKey: string;
  accountName: string;
  how: "key" | "tax" | "name";
  agentNo: number;
  agentName: string;
  currentUserId: string;
  /** הסוכן מחשבשבת שכבר רשום בכרטיס (null — עוד לא נרשם) */
  currentHashAgentNo: number | null;
};

/** לקוח של סוכן בחשבשבת שאין לו כרטיס כאן (בעלים 8.11, סוכן 4: "גם חלק מהלקוחות שלו לא מופיעים") */
export type HashAgentMissing = { key: string; name: string; taxId: string; city: string; agentNo: number; agentName: string };

export type HashAgentsPreview = {
  missing: HashAgentMissing[];
  agents: HashAgent[];
  users: { userId: string; name: string }[];
  rows: HashAgentRow[];
  /** כרטיסי לקוח במערכת, וכמה מהם נמצאו בחשבשבת */
  customers: number;
  matched: number;
  /** כרטיסים שנמצאו בחשבשבת בלי סוכן */
  noAgent: number;
};

async function admin(userId: string) {
  const m = await requireMember(userId);
  requireManager(m);
  requireRole(m, "admin");
  return m;
}

/** הסוכנים ב־GOLD FLOW: מנהלי מכירות ועובדים שסומנו סוכן (בעלים 1.11 — עובד א) */
const salesUsers = salesAgents;

export const previewHashAgents = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    // accounts: נמשך ישירות מחשבשבת במסך (בעלים 8.11: "אתה מחובר לחשבשבת"), במקום קובץ
    const raw = obj(input).accounts;
    const accounts: AgentAccount[] | null = Array.isArray(raw)
      ? raw.slice(0, 5000).map((x) => {
          const o = obj(x);
          return { key: str(o.key, 40), name: str(o.name, 160), sort: "100", city: str(o.city, 80), address: "", taxId: str(o.taxId, 40), phone: str(o.phone, 40), agentNo: Math.max(0, Math.trunc(Number(o.agentNo) || 0)), agentName: str(o.agentName, 120), agentActive: o.agentActive !== false, lastDoc: str(o.lastDoc, 20) || null };
        })
      : null;
    return { csv: str(obj(input).csv, 4_000_000), accounts };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<HashAgentsPreview>> => {
    return settle(async () => {
      const m = await admin(context.userId);
      let accounts: AgentAccount[];
      try {
        accounts = data.accounts ?? parseHashAgentsCsv(data.csv);
      } catch (e) {
        throw new MesError(e instanceof Error ? e.message : "לא הצלחתי לקרוא את הקובץ");
      }
      if (!accounts.length) throw new MesError("אין לקוחות בקובץ");
      const sql = await getSql();
      const cards = await sql<{ id: string; name: string; customer_no: string; tax_id: string; agent_user_id: string | null; hash_agent_no: number | null }>`
        select id, name, customer_no, tax_id, agent_user_id, hash_agent_no from customers where plant_id = ${m.plantId} order by name
      `;
      const users = await salesUsers(sql, m.plantId);
      const rows: HashAgentRow[] = [];
      let matched = 0;
      let noAgent = 0;
      const found = new Set<string>();
      for (const c of cards) {
        const hit = matchAccount({ name: c.name, customerNo: c.customer_no, taxId: c.tax_id }, accounts);
        if (!hit) continue;
        matched++;
        found.add(hit.account.key);
        const a = accounts.find((x) => x.key === hit.account.key)!;
        if (!a.agentNo) {
          noAgent++;
          continue;
        }
        rows.push({
          customerId: c.id,
          name: c.name,
          accountKey: a.key,
          accountName: a.name,
          how: hit.how,
          agentNo: a.agentNo,
          agentName: a.agentName || `סוכן ${a.agentNo}`,
          currentUserId: c.agent_user_id ?? "",
          currentHashAgentNo: c.hash_agent_no === null ? null : Number(c.hash_agent_no),
        });
      }
      const byNo = new Map<number, HashAgent>();
      for (const a of accounts) {
        if (!a.agentNo) continue;
        const cur = byNo.get(a.agentNo) ?? { no: a.agentNo, name: a.agentName || `סוכן ${a.agentNo}`, active: a.agentActive, accounts: 0, cards: 0, suggestedUserId: "" };
        cur.accounts++;
        byNo.set(a.agentNo, cur);
      }
      for (const r of rows) byNo.get(r.agentNo)!.cards++;
      const agents = [...byNo.values()]
        .map((a) => ({ ...a, suggestedUserId: a.active ? agentForHash(users, a.no, a.name) : "" }))
        .sort((x, y) => Number(y.active) - Number(x.active) || y.cards - x.cards || x.no - y.no);
      const missing = accounts.filter((a) => a.agentNo && a.name && !found.has(a.key)).map((a) => ({ key: a.key, name: a.name, taxId: a.taxId, city: a.city, agentNo: a.agentNo, agentName: a.agentName || `סוכן ${a.agentNo}` }));
      return { missing, agents, users, rows, customers: cards.length, matched, noAgent };
    });
  });

/**
 * השיוך שאושר: לכל כרטיס — הסוכן שלו בחשבשבת (מספר ושם), ואם נבחר סוכן ב־GOLD FLOW (agentUserId) — גם הוא; ריק = רק סוכן
 * חשבשבת, הסוכן במערכת לא משתנה. סוכן במערכת חייב להיות מנהל מכירות במפעל.
 */
export const applyHashAgents = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const list = Array.isArray(obj(input).assignments) ? (obj(input).assignments as unknown[]) : [];
    const toCreate = Array.isArray(obj(input).create) ? (obj(input).create as unknown[]) : [];
    return {
      create: toCreate.slice(0, 5000).map((x) => {
        const o = obj(x);
        return { key: str(o.key, 40), name: str(o.name, 160), taxId: str(o.taxId, 40), city: str(o.city, 80), agentUserId: str(o.agentUserId, 80), agentNo: Math.max(0, Math.trunc(Number(o.agentNo) || 0)), agentName: str(o.agentName, 120) };
      }),
      assignments: list.slice(0, 5000).map((x) => {
        const o = obj(x);
        return { customerId: str(o.customerId, 80), agentUserId: str(o.agentUserId, 80), hashAgentNo: Math.max(0, Math.trunc(Number(o.hashAgentNo) || 0)), hashAgentName: str(o.hashAgentName, 120) };
      }),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ customers: number; created: number }>> => {
    return settle(async () => {
      const m = await admin(context.userId);
      const sql = await getSql();
      const allowed = new Set((await salesUsers(sql, m.plantId)).map((u) => u.userId));
      if ([...data.assignments, ...data.create].some((a) => a.agentUserId && !allowed.has(a.agentUserId))) throw new MesError("הסוכן צריך להיות מנהל מכירות במפעל");
      let customers = 0;
      for (const a of data.assignments) {
        if (!a.customerId || !a.hashAgentNo) continue;
        const done = await sql<{ id: string }>`
          update customers set
            hash_agent_no = ${a.hashAgentNo},
            hash_agent_name = ${a.hashAgentName},
            agent_user_id = case when ${a.agentUserId} <> '' then ${a.agentUserId} else agent_user_id end
          where id = ${a.customerId} and plant_id = ${m.plantId}
            and (hash_agent_no is distinct from ${a.hashAgentNo} or hash_agent_name <> ${a.hashAgentName}
                 or (${a.agentUserId} <> '' and agent_user_id is distinct from ${a.agentUserId}))
          returning id
        `;
        customers += done.length;
      }
      let created = 0;
      for (const c of data.create) {
        if (!c.name || !c.agentNo) continue;
        const made = await sql<{ id: string }>`
          insert into customers (id, plant_id, name, customer_no, tax_id, city, hash_agent_no, hash_agent_name, agent_user_id)
          values (${crypto.randomUUID()}, ${m.plantId}, ${c.name}, ${c.key}, ${c.taxId}, ${c.city}, ${c.agentNo}, ${c.agentName}, ${c.agentUserId || null})
          on conflict (plant_id, name) do nothing
          returning id
        `;
        created += made.length;
      }
      return { customers, created };
    });
  });
