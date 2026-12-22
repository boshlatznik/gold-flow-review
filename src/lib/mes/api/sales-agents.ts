/**
 * מי סוכן מכירות במפעל — כלל אחד לכל הרשימות (קישורי סוכנים, הסוכן בכרטיס הלקוח ובפתיחת לקוח, שיוך לקוחות, הסוכנים
 * מחשבשבת): מנהל עם תפקיד מכירות, או חבר שסומן "סוכן" במסך העובדים (בעלים 1.11: "הסוכן עובד א הוא גם עובד — צריך
 * להוסיף במסך העובדים סימון שהוא סוכן"). hashAgentNo — מספר הסוכן בחשבשבת כשנקבע בכרטיס העובד ("שים לב שהוא סוכן גם
 * בחשבשבת"); השם בחשבשבת יכול להיות אחר ("מחאמיד אבראהים").
 */
import type { getSql } from "@/lib/db";
import { hasRole, rolesOf } from "@/lib/mes/rules/roles";
import { suggestAgentUser } from "@/lib/mes/rules/hash-agents";
import { MesError } from "./core";

type Sql = Awaited<ReturnType<typeof getSql>>;
export type SalesAgent = { userId: string; name: string; hashAgentNo: number | null };

type Row = { user_id: string; display_name: string; role: string; roles: string; sales_agent: boolean; hash_agent_no: number | null };

/** ברשימות: מנהל עם תפקיד מכירות (לא כל בעלים), או מי שסומן סוכן */
const isAgent = (r: Pick<Row, "role" | "roles" | "sales_agent">) => Boolean(r.sales_agent) || (r.role === "manager" && rolesOf(r.roles).includes("sales"));

export async function salesAgents(sql: Sql, plantId: string): Promise<SalesAgent[]> {
  const rows = await sql<Row>`
    select user_id, display_name, role, roles, sales_agent, hash_agent_no from members where plant_id = ${plantId} order by display_name
  `;
  return rows.filter(isAgent).map((r) => ({ userId: r.user_id, name: r.display_name, hashAgentNo: r.hash_agent_no == null ? null : Number(r.hash_agent_no) }));
}

/** הסוכן של לקוח חייב להיות סוכן במפעל — מנהל מכירות, בעלים (כמו עד היום), או מי שסומן סוכן */
export async function assertSalesAgent(sql: Sql, plantId: string, userId: string): Promise<void> {
  const row = (await sql<Row>`select user_id, display_name, role, roles, sales_agent, hash_agent_no from members where plant_id = ${plantId} and user_id = ${userId}`)[0];
  if (!row || !(isAgent(row) || hasRole({ role: row.role as "manager" | "operator", roles: rolesOf(row.roles) }, "sales"))) {
    throw new MesError("הסוכן שנבחר אינו מנהל מכירות, ולא עובד שסומן סוכן במפעל");
  }
}

/** הסוכן ב־GOLD FLOW של סוכן מחשבשבת: לפי המספר שנקבע בכרטיס העובד, אחרת לפי השם (סוכן אחד בלבד) */
export function agentForHash(agents: SalesAgent[], hashNo: number, hashName: string): string {
  const byNo = agents.filter((a) => a.hashAgentNo === hashNo);
  if (byNo.length === 1) return byNo[0]!.userId;
  return suggestAgentUser(hashName, agents);
}
