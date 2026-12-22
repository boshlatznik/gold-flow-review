/**
 * פרטי לקוחות מאינדקס חשבשבת (בעלים, 20.10.2026: "תבדוק לקוחות פעילים בשלוש השנים האחרונות — תעדכן להם פרטים חסרים").
 * בדיקה: האלפון (RTF מחשבשבת) מול כרטיסי הלקוחות — התאמה לפי מספר לקוח (= מפתח החשבון), ח.פ. או שם זהה; כל לקוח שנמצא
 * (מ־1.11 — לא רק הפעילים; פעיל = הזמנה, הצעת מחיר או משלוח מ־3 השנים האחרונות, מוצג ראשון). מה שיתמלא — רק שדות ריקים (מס׳ לקוח, ח.פ., טלפון, כתובת, עיר); ערך שכבר
 * קיים לא נדרס, ושונה מחשבשבת — מוצג. עדכון: רק אחרי אישור, ושוב רק שדות שעדיין ריקים.
 * גם הקובץ שנמשך ישירות מחשבשבת (gold-flow-hash-customers.csv, בעלים 1.11: "כל פרטי הלקוח כולל הסוכן / ח.פ."): בנוסף
 * אימייל, תנאי תשלום והסוכן — סוכן חשבשבת לכרטיס שאין בו, וסוכן GOLD FLOW כשאין בכרטיס והשם מתאים למנהל מכירות אחד.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";
import { FILL_FIELDS, fillsFor, isCustomerAccount, matchAccount, parseHashIndexRtf, type CustomerFields, type IndexAccount } from "@/lib/mes/rules/hash-index";
import { parseHashCustomersCsv } from "@/lib/mes/rules/hash-customers";
import { agentForHash, salesAgents } from "./sales-agents";
import { MesError, obj, requireManager, requireMember, requireRole, settle, str, type Result } from "./core";

/** פעיל = פעילות במערכת בשנים האלה */
export const ACTIVE_YEARS = 3;

export type IndexRow = {
  id: string;
  name: string;
  accountKey: string;
  accountName: string;
  how: "key" | "tax" | "name";
  lastActivity: string | null;
  active: boolean;
  fills: Partial<CustomerFields>;
  differs: Partial<Record<keyof CustomerFields, [string, string]>>;
  /** הסוכן מחשבשבת לכרטיס שאין בו סוכן חשבשבת; userId — סוכן GOLD FLOW כשאין בכרטיס והשם מתאים למנהל מכירות אחד */
  agent: { no: number; name: string; userId: string; userName: string } | null;
};

export type IndexPreview = {
  accounts: number;
  customerAccounts: number;
  customers: number;
  /** כל הלקוחות שנמצאו באינדקס — הפעילים ראשונים */
  rows: IndexRow[];
  /** לקוחות פעילים במערכת שלא נמצאו באינדקס */
  unmatchedActive: { name: string; lastActivity: string }[];
  /** כמה כרטיסי לקוחות באינדקס לא מתאימים לאף לקוח במערכת */
  indexOnly: number;
  since: string;
  /** הפעילות הכי ותיקה שיש במערכת (עד שם אפשר לדעת "פעיל") */
  dataFrom: string | null;
};

async function manager(userId: string) {
  const m = await requireMember(userId);
  requireManager(m);
  requireRole(m, "admin");
  return m;
}

type CustRow = {
  id: string;
  name: string;
  customer_no: string;
  tax_id: string;
  phone: string;
  address: string;
  city: string;
  email: string;
  payment_terms: string;
  hash_agent_no: number | null;
  agent_user_id: string | null;
  last: string | null;
};

/** האלפון (RTF מדוח חשבשבת) או הקובץ שנמשך מה־SQL של חשבשבת (CSV, public/hashavshevet/hash-customers.ps1) */
function readAccounts(base64: string): IndexAccount[] {
  const buf = Buffer.from(base64, "base64");
  const head = buf.toString("latin1", 0, 16);
  if (head.startsWith("{\\rtf")) return parseHashIndexRtf(buf.toString("latin1"));
  const text = buf.toString("utf8");
  if (/AccountKey/i.test(text.slice(0, 400))) {
    try {
      return parseHashCustomersCsv(text);
    } catch (e) {
      throw new MesError(e instanceof Error ? e.message : "הקובץ לא נקרא");
    }
  }
  throw new MesError("הקובץ אינו RTF ולא קובץ הלקוחות מחשבשבת — מייצאים מחשבשבת את האלפון כ־RTF, או gold-flow-hash-customers.csv");
}

/** הסוכנים ב־GOLD FLOW: מנהלי מכירות ועובדים שסומנו סוכן, עם מספר הסוכן בחשבשבת כשנקבע (api/sales-agents.ts) */
const salesManagers = salesAgents;

export const previewCustomerIndex = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ data: str(obj(input).data, 4_000_000) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<IndexPreview>> => {
    return settle(async () => {
      const m = await manager(context.userId);
      if (!data.data) throw new MesError("לא נבחר קובץ");
      const accounts = readAccounts(data.data);
      const customerAccounts = accounts.filter(isCustomerAccount);
      if (!customerAccounts.length) throw new MesError("לא נמצאו כרטיסי לקוחות בקובץ (קוד מיון 1xx)");
      const sql = await getSql();
      const sales = await salesManagers(sql, m.plantId);
      const since = new Date();
      since.setFullYear(since.getFullYear() - ACTIVE_YEARS);
      const sinceYmd = israelYmd(since);
      const rows = await sql<CustRow>`
        select c.id, c.name, c.customer_no, c.tax_id, c.phone, c.address, c.city, c.email, c.payment_terms, c.hash_agent_no, c.agent_user_id,
          greatest(
            (select max(greatest(o.due_date, o.created_at::date)) from orders o where o.plant_id = c.plant_id and o.customer = c.name),
            (select max(q.created_at)::date from quotes q where q.plant_id = c.plant_id and q.customer = c.name),
            (select max(d.created_at)::date from deliveries d where d.plant_id = c.plant_id and d.customer = c.name)
          )::text as last
        from customers c where c.plant_id = ${m.plantId} order by c.name
      `;
      const first = (await sql<{ d: string | null }>`
        select least((select min(least(o.due_date, o.created_at::date)) from orders o where o.plant_id = ${m.plantId}), (select min(q.created_at)::date from quotes q where q.plant_id = ${m.plantId}))::text as d
      `)[0]?.d ?? null;
      const used = new Set<string>();
      const out: IndexRow[] = [];
      const unmatchedActive: IndexPreview["unmatchedActive"] = [];
      for (const c of rows) {
        const last = c.last ? c.last.slice(0, 10) : null;
        const active = Boolean(last && last >= sinceYmd);
        const hit = matchAccount({ name: c.name, customerNo: c.customer_no, taxId: c.tax_id }, customerAccounts);
        if (!hit) {
          if (active) unmatchedActive.push({ name: c.name, lastActivity: last! });
          continue;
        }
        used.add(hit.account.key);
        // כל לקוח שנמצא באלפון — גם בלי פעילות ב־3 השנים (בעלים 1.11: "לא עברו כל פרטי הלקוח" — א. לקוח כב: ב־20.10 היה במערכת
        // רק שנה מהישנה, והבדיקה לפי פעילות דילגה עליו). הפעילות מוצגת, הפעילים ראשונים
        const { fills, differs } = fillsFor(
          { customerNo: c.customer_no, taxId: c.tax_id, phone: c.phone, address: c.address, city: c.city, email: c.email ?? "", paymentTerms: c.payment_terms ?? "" },
          hit.account,
        );
        // הסוכן מחשבשבת — רק סוכן פעיל (כמו בשיוך 30.10: סוכן שעזב לא נרשם; 1.11 בתצוגה: 202 מ־218 היו של סוכנים לא פעילים),
        // לכרטיס שאין בו; סוכן GOLD FLOW רק כשאין בכרטיס, לפי מספר הסוכן בכרטיס העובד או שם שמתאים לסוכן אחד
        const a = hit.account;
        const live = Boolean(a.agentNo && a.agentActive);
        const userId = live && !c.agent_user_id ? agentForHash(sales, a.agentNo!, a.agentName ?? "") : "";
        const agent = live && c.hash_agent_no == null ? { no: a.agentNo!, name: a.agentName ?? "", userId, userName: sales.find((u) => u.userId === userId)?.name ?? "" } : null;
        out.push({ id: c.id, name: c.name, accountKey: a.key, accountName: a.name, how: hit.how, lastActivity: last, active, fills, differs, agent });
      }
      out.sort((a, b) => Number(b.active) - Number(a.active));
      return {
        accounts: accounts.length,
        customerAccounts: customerAccounts.length,
        customers: rows.length,
        rows: out,
        unmatchedActive,
        indexOnly: customerAccounts.filter((a) => !used.has(a.key)).length,
        since: sinceYmd,
        dataFrom: first ? first.slice(0, 10) : null,
      };
    });
  });

/** העדכון שאושר: לכל לקוח — רק שדות שעדיין ריקים */
export const applyCustomerIndex = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const list = Array.isArray(obj(input).changes) ? (obj(input).changes as unknown[]) : [];
    return {
      changes: list.slice(0, 2000).map((x) => {
        const o = obj(x);
        const f = obj(o.fills);
        const ag = obj(o.agent);
        return {
          id: str(o.id, 80),
          fills: Object.fromEntries(FILL_FIELDS.filter((k) => typeof f[k] === "string" && f[k]).map((k) => [k, str(f[k], k === "email" ? 500 : 200)])) as Partial<CustomerFields>,
          agent: { no: Math.max(0, Math.trunc(Number(ag.no) || 0)), name: str(ag.name, 120), userId: str(ag.userId, 80) },
        };
      }),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ customers: number; fields: number }>> => {
    return settle(async () => {
      const m = await manager(context.userId);
      const sql = await getSql();
      const allowed = new Set((await salesManagers(sql, m.plantId)).map((u) => u.userId));
      let customers = 0;
      let fields = 0;
      for (const ch of data.changes) {
        const f = ch.fills;
        const ag = ch.agent;
        const agentUser = ag.no && allowed.has(ag.userId) ? ag.userId : "";
        if (!ch.id || (!Object.keys(f).length && !ag.no)) continue;
        const done = await sql<{ n: number }>`
          with before as (select bc.customer_no, bc.tax_id, bc.phone, bc.address, bc.city, bc.email, bc.payment_terms, bc.hash_agent_no, bc.agent_user_id from customers bc where bc.id = ${ch.id} and bc.plant_id = ${m.plantId})
          update customers c set
            customer_no = case when c.customer_no = '' and ${f.customerNo ?? ""} <> '' then ${f.customerNo ?? ""} else c.customer_no end,
            tax_id = case when c.tax_id = '' and ${f.taxId ?? ""} <> '' then ${f.taxId ?? ""} else c.tax_id end,
            phone = case when c.phone = '' and ${f.phone ?? ""} <> '' then ${f.phone ?? ""} else c.phone end,
            address = case when c.address = '' and ${f.address ?? ""} <> '' then ${f.address ?? ""} else c.address end,
            city = case when c.city = '' and ${f.city ?? ""} <> '' then ${f.city ?? ""} else c.city end,
            email = case when c.email = '' and ${f.email ?? ""} <> '' then ${f.email ?? ""} else c.email end,
            payment_terms = case when c.payment_terms = '' and ${f.paymentTerms ?? ""} <> '' then ${f.paymentTerms ?? ""} else c.payment_terms end,
            hash_agent_no = case when c.hash_agent_no is null and ${ag.no} > 0 then ${ag.no} else c.hash_agent_no end,
            hash_agent_name = case when c.hash_agent_no is null and ${ag.no} > 0 then ${ag.name} else c.hash_agent_name end,
            agent_user_id = case when c.agent_user_id is null and ${agentUser} <> '' then ${agentUser} else c.agent_user_id end
          from before b
          where c.id = ${ch.id} and c.plant_id = ${m.plantId}
          returning ((b.customer_no <> c.customer_no)::int + (b.tax_id <> c.tax_id)::int + (b.phone <> c.phone)::int + (b.address <> c.address)::int + (b.city <> c.city)::int
                     + (b.email <> c.email)::int + (b.payment_terms <> c.payment_terms)::int + (b.hash_agent_no is distinct from c.hash_agent_no)::int
                     + (b.agent_user_id is distinct from c.agent_user_id)::int) as n
        `;
        const n = Number(done[0]?.n ?? 0);
        if (n) {
          customers++;
          fields += n;
        }
      }
      return { customers, fields };
    });
  });
