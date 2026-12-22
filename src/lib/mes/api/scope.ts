/**
 * היקף הנתונים לפי תפקיד: מנהל מכירות בלבד (rules/roles.salesOnly) רואה רק לקוחות שהוא הסוכן שלהם —
 * והעבודות וההצעות שלהם. כל השאר רואים הכל.
 */
import type { Sql } from "@/lib/db";
import { salesOnly } from "@/lib/mes/rules/roles";
import { MesError, type Member } from "./core";

/** מזהה הסוכן לצמצום (ריק = בלי צמצום) */
export function agentScope(member: Member): string {
  return salesOnly(member) ? member.userId : "";
}

/** הלקוח (לפי שם) הוא של הסוכן הזה */
export async function isMyCustomer(sql: Sql, plantId: string, userId: string, customer: string): Promise<boolean> {
  const rows = await sql<{ n: number }>`
    select count(*)::int as n from customers where plant_id = ${plantId} and name = ${customer} and agent_user_id = ${userId}
  `;
  return Number(rows[0]?.n) > 0;
}

/** מנהל מכירות בלבד: עבודה / לקוח שלא שלו — לא נפתח */
export async function assertCustomerInScope(sql: Sql, member: Member, customer: string) {
  const agent = agentScope(member);
  if (agent && !(await isMyCustomer(sql, member.plantId, agent, customer))) throw new MesError("הלקוח הזה לא שלך — מנהל מכירות רואה רק לקוחות שהוא הסוכן שלהם");
}
