/**
 * מדפסת במשרד של ספק או לקוח (ניהול ← מדפסות).
 *
 * התוכנית אצל הספק מציגה קוד. כאן מדביקים אותו ובוחרים את הספק.
 * • claimRemotePrinter: הקוד חד-פעמי ופג. אחרי החיבור המדפסות נכנסות לרשימה עם שם הספק.
 * • listPartnerConnectors: מה מחובר.
 * • revokePartnerConnector: המפתח מת, המדפסות יורדות מהבחירה.
 *
 * הספק בעצמו (CTO 25.11, בלי מיגרציה ובלי גרסה חדשה לתוכנית): במסך הבית שלו (/centers) מורידים את אותה תוכנית,
 * והקוד שהיא מציגה מודבק שם. הספק נלקח מהכניסה (members.partner_id), אף פעם לא מהדפדפן:
 * • myConnectors: רק המחשבים והמדפסות של הספק הזה.
 * • claimMyConnector: אותו claimConnectorCode, עם הספק של המשתמש.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { MesError, obj, requireMember, requireRole, settle, str, type Result } from "./core";
import { agentOnlineInterval } from "@/lib/mes/rules/agent-wait";
import type { PrinterPaper } from "@/lib/mes/printer-api";
// .server modules load inside the handlers, never at the top (TanStack Start import protection, CTO review on #84)
const printAgentServer = () => import("@/lib/mes/print-agent.server");

export type RemotePrinterCard = { id: string; name: string; paper: PrinterPaper; active: boolean };
export type PartnerConnector = {
  partnerId: string;
  partnerName: string;
  agentId: string;
  computer: string;
  version: string;
  online: boolean;
  lastSeen: string;
  printers: RemotePrinterCard[];
};
export type PartnerConnectors = { connectors: PartnerConnector[] };

async function ownerPlant(userId: string) {
  const member = await requireMember(userId);
  requireRole(member, "owner");
  return member;
}

/** משתמש של ספק חיצוני בלבד: הספק שלו הוא כל ההרשאה */
async function partnerMember(userId: string) {
  const member = await requireMember(userId, { partner: true });
  const partnerId = member.partnerId ?? "";
  if (!partnerId) throw new MesError("המסך הזה לספק חיצוני. המדפסות של המפעל מחוברות בניהול ← מדפסות");
  return { plantId: member.plantId, partnerId };
}

/** המחשבים המחוברים והמדפסות שלהם. partnerId ריק = כל הספקים (הבעלים) */
async function connectorsOf(plantId: string, partnerId: string): Promise<PartnerConnector[]> {
  const sql = await getSql();
  const agents = await sql<{ id: string; partner_id: string; partner_name: string; computer: string; version: string; last_seen: string | null; online: boolean }>`
    select a.id, a.partner_id, part.name as partner_name, a.computer, a.version, a.last_seen::text as last_seen,
           coalesce(a.last_seen > now() - ${agentOnlineInterval(new Date())}::interval, false) as online
    from print_agents a
    join partners part on part.id = a.partner_id and part.plant_id = a.plant_id
    where a.plant_id = ${plantId} and a.partner_id <> '' and (${partnerId} = '' or a.partner_id = ${partnerId})
    order by part.name, a.created_at
  `;
  const printers = await sql<{ id: string; name: string; paper: string; active: boolean; agent_id: string | null }>`
    select id, name, paper, active, agent_id from printers
    where plant_id = ${plantId} and partner_id <> '' and (${partnerId} = '' or partner_id = ${partnerId})
    order by name
  `;
  return agents.map((a) => ({
    partnerId: a.partner_id,
    partnerName: a.partner_name,
    agentId: a.id,
    computer: a.computer,
    version: a.version,
    online: Boolean(a.online),
    lastSeen: a.last_seen ?? "",
    printers: printers
      .filter((p) => p.agent_id === a.id)
      .map((p) => ({ id: p.id, name: p.name, paper: p.paper === "label" ? "label" : "a4", active: p.active })),
  }));
}

export const listPartnerConnectors = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<PartnerConnectors>> => {
    return settle(async () => {
      const member = await ownerPlant(context.userId);
      return { connectors: await connectorsOf(member.plantId, "") };
    }, "לא הצלחתי לטעון את המדפסות המרוחקות");
  });

/** הספק המחובר: רק המחשבים והמדפסות שלו */
export const myConnectors = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<PartnerConnectors>> => {
    return settle(async () => {
      const member = await partnerMember(context.userId);
      return { connectors: await connectorsOf(member.plantId, member.partnerId) };
    }, "לא הצלחתי לטעון את המדפסות");
  });

/** הספק מדביק את הקוד שהתוכנית הציגה. הספק נלקח מהכניסה, לא מהבקשה */
export const claimMyConnector = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(obj(input).code, 40))
  .middleware([authMiddleware])
  .handler(async ({ data: code, context }): Promise<Result<PartnerConnectors>> => {
    return settle(async () => {
      const member = await partnerMember(context.userId);
      const linked = await (await printAgentServer()).claimConnectorCode(member.plantId, member.partnerId, code);
      if (linked === "partner") throw new MesError("החשבון של הספק מושבת. פנו למפעל");
      if (!linked) throw new MesError("הקוד לא תקף, שפג תוקפו, או שכבר נוצל. קוד שפג: לחיצה ימנית על האייקון ליד השעון ← «הארכת הקוד», ואז מדביקים שוב את אותו קוד");
      return { connectors: await connectorsOf(member.plantId, member.partnerId) };
    }, "לא הצלחתי לחבר את המדפסת");
  });

/** הדבקת הקוד שהתוכנית הציגה, ושיוך לספק או ללקוח */
export const claimRemotePrinter = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { code: str(o.code, 40), partnerId: str(o.partnerId, 80) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PartnerConnectors>> => {
    return settle(async () => {
      const member = await ownerPlant(context.userId);
      if (!data.partnerId) throw new MesError("בחרו ספק או לקוח");
      const linked = await (await printAgentServer()).claimConnectorCode(member.plantId, data.partnerId, data.code);
      if (linked === "partner") throw new MesError("הספק לא נמצא, או שהוא מושבת");
      if (!linked) throw new MesError("הקוד לא תקף, שפג תוקפו, או שכבר נוצל. קוד שפג: אצל הספק, לחיצה ימנית על האייקון ליד השעון ← «הארכת הקוד», ואז מדביקים שוב את אותו קוד");
      const res = await listPartnerConnectors();
      if (!res.ok) throw new MesError(res.error);
      return res.data;
    }, "לא הצלחתי לחבר את המדפסת");
  });

/** ביטול המחשב: המפתח מת, המדפסות יורדות מהבחירה. השורות נשארות כדי שעבודות ישנות לא יישברו */
export const revokePartnerConnector = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(obj(input).agentId, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: agentId, context }): Promise<Result<PartnerConnectors>> => {
    return settle(async () => {
      const member = await ownerPlant(context.userId);
      if (!agentId) throw new MesError("חסר חיבור");
      const sql = await getSql();
      const gone = await sql<{ id: string }>`
        delete from print_agents where id = ${agentId} and plant_id = ${member.plantId} and partner_id <> '' returning id
      `;
      if (!gone[0]) throw new MesError("החיבור לא נמצא");
      await (await import("@/lib/mes/print-wake.server")).forgetAgent(agentId);
      await sql`update printers set active = false where agent_id = ${agentId} and plant_id = ${member.plantId} and partner_id <> ''`;
      const res = await listPartnerConnectors();
      if (!res.ok) throw new MesError(res.error);
      return res.data;
    }, "לא הצלחתי לבטל את החיבור");
  });
