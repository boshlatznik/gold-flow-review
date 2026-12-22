/**
 * עובדים, הרשאות מכונה ומכונות. כל הפעולות כאן שמורות למנהל.
 *
 * • createOperator: משתמש חדש עם אימייל וסיסמה — עובד (role 'operator', רואה רק מכונות ששויכו לו)
 *   או מנהל (role 'manager', רואה הכל). רק מנהל יכול ליצור משתמשים, כולל מנהלים.
 *   אם משהו נכשל באמצע, המשתמש החלקי נמחק כדי שהאימייל לא ייחסם.
 * • setMemberRole: הפיכת עובד למנהל ולהפך. אי אפשר להוריד את המנהל האחרון, ומנהל לא מוריד את עצמו.
 * • renameMember: שם התצוגה של משתמש.
 * • setGrants: אילו מכונות העובד רואה ומדווח עליהן.
 * • resetPassword: סיסמה חדשה לעובד או למנהל אחר (לא לעצמך — זה דרך החשבון).
 * • createMachine / updateMachine: מכונות. אי אפשר להשבית או להעביר תחנה למכונה שיש עליה דיווח פעיל.
 *
 * לא עושה: לא נוגע בסיסמאות של חשבונות מחוץ למפעל.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware, clockAuthMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { isCenterId, STAGE_PICK, type MachineRef } from "@/lib/mes/catalog";
import { normalizeUsername, passwordProblem, usernameProblem, workerEmail } from "@/lib/mes/rules/worker-login";
import { MesError, obj, requireRole, requireMember, settle, str, type Member } from "./core";
import { MANAGER_ROLES, rolesOf, type ManagerRole } from "@/lib/mes/rules/roles";
import type { Result } from "./core";
import { salesAgents } from "./sales-agents";
import { assertPlanAllows } from "./plan-limits";

export type Person = {
  userId: string;
  displayName: string;
  /** אימייל לכניסה. אצל עובד עם שם משתמש — ריק (הכתובת הפנימית לא מוצגת) */
  email: string;
  /** שם משתמש לכניסת עובד, בלי אימייל */
  username: string;
  role: "manager" | "operator";
  /** תפקידי ניהול (מנהל בלבד) */
  roles: ManagerRole[];
  machineIds: string[];
  /** מנהל שמקבל במייל בקשות "שכחתי סיסמה" ממסך הכניסה */
  getsRecovery: boolean;
  /** מנהל שמורשה לאשר פעולות מהמייל (מסך "ממתין לאישור") */
  canApproveMail: boolean;
  /** סוכן שטח: יש לו קישור פעיל לדף הסוכן (ניהול → מחירון → סוכנים) — שם הקישור */
  agentLink: string;
  /** סומן סוכן מכירות — מופיע ברשימות הסוכנים גם כשהוא עובד (בעלים 1.11, עובד א) */
  salesAgent: boolean;
  /** מספר הסוכן שלו בחשבשבת; 0 — לא נקבע */
  hashAgentNo: number;
  /** הטלפון שלו (members.phone) — לסוכן: הבוט והמשלוחים מעדכנים אותו לאן נוסעים (בכרטיס העובד, הבעלים 14.12.2026) */
  phone: string;
  /** כמה לקוחות שהוא הסוכן שלהם (customers.agent_user_id) — גם בלי הסימון "סוכן מכירות" הוא סוכן של לקוחות */
  agentCustomers: number;
  /** תמונת החתימה מכרטיס העובד (data URL) — נכנסת ל־C.O.C שהוא מנפיק. "" — אין */
  signature: string;
  /** הרשאות של מודולים לאדם (member_grants, src/modules/registry.ts), למשל "purchasing.receive" — מחסנאי */
  moduleGrants: string[];
  /** משתמש של ספק חיצוני (בעלים 10.11): רואה רק את התחנה שלו, סריקת משטחים ותעודות שלו. "" — עובד של המפעל */
  partnerId: string;
};

/** עובדים, סיסמה, והרשאת מכונות. מנהל רואה הכל, עובד רק את המכונות ששויכו לו. */
export const listPeople = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ people: Person[]; machines: MachineRef[]; hashAgents: HashAgentRef[]; suppliers: { id: string; name: string }[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const people = await sql<{
        user_id: string;
        display_name: string;
        email: string;
        username: string | null;
        role: "manager" | "operator";
        roles: string;
        gets_recovery: boolean;
        can_approve_mail: boolean;
        agent_link: string | null;
        signature_image: string;
        sales_agent: boolean;
        hash_agent_no: number | null;
        phone: string | null;
        agent_customers: number;
        partner_id: string;
        module_grants: string[] | null;
      }>`
        select m.user_id, m.display_name, u.email, m.username, m.role, m.roles, m.gets_recovery, m.can_approve_mail, m.signature_image, m.sales_agent, m.hash_agent_no, m.phone, m.partner_id,
          (select count(*)::int from customers c where c.plant_id = m.plant_id and c.agent_user_id = m.user_id) as agent_customers,
          array(select g.grant_id from member_grants g where g.plant_id = m.plant_id and g.user_id = m.user_id order by g.grant_id) as module_grants,
          (select l.name from agent_links l where l.plant_id = m.plant_id and l.member_user_id = m.user_id and l.revoked_at is null
             and (l.expires_at is null or l.expires_at > now()) order by l.created_at desc limit 1) as agent_link
        from members m
        join "user" u on u.id = m.user_id
        where m.plant_id = ${member.plantId}
        order by m.role desc, m.display_name
      `;
      // רק מכונות פעילות — אותן מכונות שהמסך מציג. שיוך למכונה שהושבתה חזר בשמירה ונדחה "מכונה לא שייכת למפעל" (בעלים 1.11, דני)
      const grants = await sql<{ user_id: string; machine_id: string }>`
        select g.user_id, g.machine_id
        from machine_grants g
        join machines m on m.id = g.machine_id
        where m.plant_id = ${member.plantId} and m.active = true
      `;
      return {
        people: people.map((p) => ({
          userId: p.user_id,
          displayName: p.display_name,
          email: p.username ? "" : p.email,
          username: p.username ?? "",
          role: p.role,
          roles: p.role === "manager" ? rolesOf(p.roles) : [],
          machineIds: grants.filter((g) => g.user_id === p.user_id).map((g) => g.machine_id),
          getsRecovery: Boolean(p.gets_recovery),
          canApproveMail: Boolean(p.can_approve_mail),
          agentLink: p.agent_link ?? "",
          salesAgent: Boolean(p.sales_agent),
          hashAgentNo: Number(p.hash_agent_no) || 0,
          phone: p.phone ?? "",
          agentCustomers: Number(p.agent_customers) || 0,
          signature: p.signature_image ?? "",
          moduleGrants: p.module_grants ?? [],
          partnerId: p.partner_id ?? "",
        })),
        suppliers: await sql<{ id: string; name: string }>`
          select id, name from partners where plant_id = ${member.plantId} and role in ('supplier', 'both') order by name
        `,
        machines: member.machines,
        // הסוכנים מחשבשבת שרשומים בכרטיסי הלקוחות — לבחירת "הסוכן בחשבשבת" של עובד
        hashAgents: (
          await sql<{ no: number; name: string; customers: number }>`
            select hash_agent_no as no, max(hash_agent_name) as name, count(*)::int as customers from customers
            where plant_id = ${member.plantId} and hash_agent_no is not null and hash_agent_no > 0 group by hash_agent_no order by hash_agent_no
          `
        ).map((a) => ({ no: Number(a.no), name: a.name ?? "", customers: Number(a.customers) })),
      };
    });
  });

export const createOperator = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const machineIds = Array.isArray(o.machineIds)
      ? o.machineIds.map((id) => str(id, 80)).filter(Boolean)
      : [];
    return {
      name: str(o.name, 80),
      email: str(o.email, 120).toLowerCase(),
      username: normalizeUsername(str(o.username, 40)),
      password: typeof o.password === "string" ? o.password : "",
      machineIds,
      role: o.role === "manager" ? ("manager" as const) : ("operator" as const),
      roles: rolesOf(Array.isArray(o.roles) ? o.roles.map(String).join(",") : str(o.roles, 120)),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      // עובד — אדמיניסטרטיבי או בעלים; מנהל (עם תפקידים) — רק הבעלים
      if (data.role === "manager") requireRole(member, "owner");
      else requireRole(member, "admin");
      // מכסת החבילה ונעילת פיילוט (rules/subscription.ts): ה־N+1 נחסם. מפעל פנימי — לא
      await assertPlanAllows(member.plantId, "add_member");
      // מנהל נכנס עם אימייל. עובד נכנס עם שם משתמש (בלי אימייל), או עם אימייל כמו קודם
      if (!data.name) throw new MesError("חסר שם");
      if (data.role === "manager" && data.username) throw new MesError("מנהל נכנס עם אימייל, לא עם שם משתמש");
      if (data.username) {
        const problem = usernameProblem(data.username);
        if (problem) throw new MesError(problem);
      } else if (!data.email.includes("@")) {
        throw new MesError(data.role === "manager" ? "למנהל צריך אימייל תקין" : "לעובד צריך שם משתמש (או אימייל)");
      }
      if (data.role === "manager" && !data.roles.length) throw new MesError("בחרו לפחות תפקיד אחד למנהל");
      const loginEmail = data.username ? workerEmail(data.username) : data.email;
      if (data.username) {
        const taken = await (await getSql())<{ n: number }>`select count(*)::int as n from members where lower(username) = ${data.username}`;
        if (Number(taken[0]?.n) > 0) throw new MesError("שם המשתמש כבר תפוס");
      }
      const weak = passwordProblem(data.password, data.role);
      if (weak) throw new MesError(weak);
      // מנהל רואה את כל המכונות; שיוך מכונות רלוונטי רק לעובד
      const machineIds = data.role === "operator" ? await grantIds(await getSql(), member, data.machineIds) : [];
      const { hashPassword } = await import("better-auth/crypto");
      const hash = await hashPassword(data.password);
      const id = crypto.randomUUID();
      const sql = await getSql();
      try {
        await sql`
          insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
          values (${id}, ${data.name}, ${loginEmail}, ${true}, now(), now())
        `;
      } catch {
        throw new MesError(data.username ? "שם המשתמש כבר תפוס" : "האימייל כבר רשום");
      }
      try {
        await sql`
          insert into "account" (
            "id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt"
          ) values (
            ${crypto.randomUUID()}, ${id}, ${"credential"}, ${id}, ${hash}, now(), now()
          )
        `;
        await sql`
          insert into members (user_id, plant_id, display_name, role, username, roles)
          values (${id}, ${member.plantId}, ${data.name}, ${data.role}, ${data.username || null}, ${data.role === "manager" ? data.roles.join(",") : ""})
        `;
        for (const machineId of machineIds) {
          await sql`
            insert into machine_grants (user_id, machine_id) values (${id}, ${machineId})
          `;
        }
      } catch (error) {
        // משתמש בלי חשבון סיסמה נחסם לנצח על האימייל. מנקים כדי שאפשר יהיה לנסות שוב.
        await sql`delete from machine_grants where user_id = ${id}`.catch(() => []);
        await sql`delete from members where user_id = ${id}`.catch(() => []);
        await sql`delete from "account" where "userId" = ${id}`.catch(() => []);
        await sql`delete from "user" where "id" = ${id}`.catch(() => []);
        throw error;
      }
      return true;
    });
  });

/**
 * המכונות לשיוך: מכונה של המפעל, או "stage:<שלב>" — שלב פעיל בלי מכונות (בעלים 1.11: "נוסף שלב דו״צ אך לא נראה באפשרות
 * הוספה לעובד"). לשלב כזה נוצרת מכונה בשם השלב (כמו פויל, חיתוך, אריזה), פעם אחת, והיא שמשויכת
 */
async function grantIds(sql: Sql, member: Member, ids: string[]): Promise<string[]> {
  const allowed = new Set(member.machines.map((m) => m.id));
  const out: string[] = [];
  for (const id of ids) {
    if (!id.startsWith(STAGE_PICK)) {
      if (!allowed.has(id)) throw new MesError("מכונה לא שייכת למפעל");
      out.push(id);
      continue;
    }
    const stage = member.stages.find((st) => st.id === id.slice(STAGE_PICK.length));
    if (!stage) throw new MesError("השלב לא פעיל במפעל");
    const existing = (await sql<{ id: string }>`
      select id from machines where plant_id = ${member.plantId} and center_id = ${stage.id} and active = true order by name limit 1
    `)[0];
    if (existing) {
      out.push(existing.id);
      continue;
    }
    const machineId = crypto.randomUUID();
    await sql`insert into machines (id, plant_id, center_id, name) values (${machineId}, ${member.plantId}, ${stage.id}, ${stage.name})`;
    out.push(machineId);
  }
  return [...new Set(out)];
}

export type HashAgentRef = { no: number; name: string; customers: number };

/**
 * סוכן (בעלים 1.11: "הסוכן עובד א הוא גם עובד — צריך להוסיף במסך העובדים סימון שהוא סוכן — יראה ברשימת הסוכנים";
 * "שים לב שהוא סוכן גם בחשבשבת"). salesAgent — מופיע ברשימות הסוכנים (api/sales-agents.ts); hashAgentNo — מספר הסוכן
 * בחשבשבת (השם שם יכול להיות אחר: "מחאמיד אבראהים"). כשנקבע מספר — כרטיסי הלקוחות שהסוכן שלהם בחשבשבת הוא המספר הזה
 * ואין להם סוכן ב־GOLD FLOW משויכים אליו (סוכן קיים לא מוחלף). מחזיר כמה לקוחות שויכו
 */
export const setMemberAgent = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { userId: str(o.userId, 80), salesAgent: o.salesAgent === true, hashAgentNo: Math.max(0, Math.trunc(Number(o.hashAgentNo) || 0)) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ customers: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const done = await sql<{ user_id: string }>`
        update members set sales_agent = ${data.salesAgent}, hash_agent_no = ${data.hashAgentNo || null}
        where user_id = ${data.userId} and plant_id = ${member.plantId} returning user_id
      `;
      if (!done[0]) throw new MesError("העובד לא נמצא במפעל");
      if (!data.hashAgentNo || !(await salesAgents(sql, member.plantId)).some((a) => a.userId === data.userId)) return { customers: 0 };
      const rows = await sql<{ id: string }>`
        update customers set agent_user_id = ${data.userId}
        where plant_id = ${member.plantId} and hash_agent_no = ${data.hashAgentNo} and agent_user_id is null returning id
      `;
      return { customers: rows.length };
    });
  });

/**
 * המשתמש הוא של ספק חיצוני (בעלים 10.11). רק עובד: ספק לא מקבל תפקיד ניהול. הכניסה שלו נחסמת בכל מה שלא נפתח לספקים.
 * "" — חוזר להיות עובד של המפעל
 */
export const setMemberPartner = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { userId: str(o.userId, 80), partnerId: str(o.partnerId, 80) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const target = (await sql<{ role: string }>`select role from members where user_id = ${data.userId} and plant_id = ${member.plantId}`)[0];
      if (!target) throw new MesError("המשתמש לא נמצא במפעל");
      if (data.partnerId && target.role === "manager") throw new MesError("ספק הוא תמיד עובד. קודם הופכים אותו לעובד");
      if (data.partnerId) {
        const ok = (await sql<{ id: string }>`select id from partners where id = ${data.partnerId} and plant_id = ${member.plantId} and role in ('supplier', 'both')`)[0];
        if (!ok) throw new MesError("הספק לא נמצא (ניהול ← ספקים ולקוחות)");
      }
      await sql`update members set partner_id = ${data.partnerId} where user_id = ${data.userId} and plant_id = ${member.plantId}`;
      return true;
    });
  });

export const setGrants = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const machineIds = Array.isArray(o.machineIds)
      ? o.machineIds.map((id) => str(id, 80)).filter(Boolean)
      : [];
    return { userId: str(o.userId, 80), machineIds };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const targets = await sql<{ role: string }>`
        select role from members where user_id = ${data.userId} and plant_id = ${member.plantId}
      `;
      if (!targets[0]) throw new MesError("העובד לא נמצא במפעל");
      if (targets[0].role === "manager") throw new MesError("למנהל יש גישה לכל המכונות");
      const machineIds = await grantIds(sql, member, data.machineIds);
      await sql`
        delete from machine_grants
        where user_id = ${data.userId}
          and machine_id in (select id from machines where plant_id = ${member.plantId})
      `;
      for (const machineId of machineIds) {
        await sql`
          insert into machine_grants (user_id, machine_id) values (${data.userId}, ${machineId})
        `;
      }
      return true;
    });
  });

export const resetPassword = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      userId: str(o.userId, 80),
      password: typeof o.password === "string" ? o.password : "",
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const targets = await sql<{ role: string }>`
        select role from members where user_id = ${data.userId} and plant_id = ${member.plantId}
      `;
      if (!targets[0]) throw new MesError("המשתמש לא נמצא במפעל");
      const weak = passwordProblem(data.password, targets[0].role === "manager" ? "manager" : "operator");
      if (weak) throw new MesError(weak);
      if (data.userId === member.userId) throw new MesError("את הסיסמה שלך מחליפים דרך החשבון, לא כאן");
      const { hashPassword } = await import("better-auth/crypto");
      const hash = await hashPassword(data.password);
      const updated = await sql`
        update "account"
        set "password" = ${hash}, "updatedAt" = now()
        where "userId" = ${data.userId} and "providerId" = 'credential'
        returning "id"
      `;
      // עובד שיובא מהמערכת הישנה נוצר בלי סיסמה (הסיסמה הישנה לא עוברת). הסיסמה הראשונה יוצרת לו חשבון כניסה
      if (!updated[0]) {
        await sql`
          insert into "account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt")
          values (${crypto.randomUUID()}, ${data.userId}, ${"credential"}, ${data.userId}, ${hash}, now(), now())
        `;
      }
      return true;
    });
  });

export const createMachine = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { name: str(o.name, 80), centerId: str(o.centerId, 40) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      // קדם דפוס — המכונות בלשונית השלבים (בעלים 2.11.2026)
      requireRole(member, "production", "prepress");
      if (!data.name) throw new MesError("חסר שם מכונה");
      if (!isCenterId(data.centerId)) throw new MesError("תחנה לא מוכרת");
      if (!member.stages.some((s) => s.id === data.centerId)) throw new MesError("השלב הוסר מהרשימה. החזירו אותו לפני הוספת מכונה");
      const id = crypto.randomUUID();
      const sql = await getSql();
      await sql`
        insert into machines (id, plant_id, center_id, name)
        values (${id}, ${member.plantId}, ${data.centerId}, ${data.name})
      `;
      return { id };
    });
  });

export const updateMachine = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      id: str(o.id, 80),
      name: str(o.name, 80),
      centerId: str(o.centerId, 40),
      active: o.active === false ? false : o.active === true ? true : null,
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "production", "prepress");
      if (!data.id) throw new MesError("חסרה מכונה");
      if (data.centerId && !isCenterId(data.centerId)) throw new MesError("תחנה לא מוכרת");
      if (data.centerId && !member.stages.some((s) => s.id === data.centerId)) throw new MesError("השלב הוסר מהרשימה. בחרו שלב פעיל");
      const sql = await getSql();
      if (data.active === false || data.centerId) {
        const busy = await sql<{ id: string }>`
          select r.id from runs r
          where r.machine_id = ${data.id} and r.plant_id = ${member.plantId} and r.phase in ('setup', 'run')
          limit 1
        `;
        if (busy[0]) throw new MesError("יש דיווח פעיל על המכונה. שחררו אותו לפני השבתה או העברה לתחנה אחרת");
      }
      if (data.name) {
        await sql`
          update machines set name = ${data.name}
          where id = ${data.id} and plant_id = ${member.plantId}
        `;
      }
      if (data.centerId) {
        await sql`
          update machines set center_id = ${data.centerId}
          where id = ${data.id} and plant_id = ${member.plantId}
        `;
      }
      if (data.active !== null) {
        await sql`
          update machines set active = ${data.active}
          where id = ${data.id} and plant_id = ${member.plantId}
        `;
      }
      const rows = await sql<{ id: string }>`
        select id from machines where id = ${data.id} and plant_id = ${member.plantId}
      `;
      if (!rows[0]) throw new MesError("המכונה לא נמצאה");
      return true;
    });
  });

/** עובד ↔ מנהל. השרת שומר שתמיד יישאר לפחות מנהל אחד. */
export const setMemberRole = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      userId: str(o.userId, 80),
      role: o.role === "manager" ? ("manager" as const) : ("operator" as const),
      // עובד עם שם משתמש שהופך למנהל: אימייל לכניסה (הסיסמה נשארת), ותפקידים — באותו צעד
      email: str(o.email, 120).toLowerCase(),
      roles: rolesOf(Array.isArray(o.roles) ? o.roles.map(String).join(",") : str(o.roles, 120)),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      if (data.userId === member.userId && data.role !== "manager") {
        throw new MesError("מנהל לא יכול להוריד את עצמו. מנהל אחר עושה את זה");
      }
      const sql = await getSql();
      if (data.role === "manager") {
        const target = await sql<{ username: string | null }>`select username from members where user_id = ${data.userId} and plant_id = ${member.plantId}`;
        if (!target[0]) throw new MesError("המשתמש לא נמצא במפעל");
        // מנהל נכנס עם אימייל: עובד שנכנס עם שם משתמש מקבל אימייל לכניסה; הסיסמה שלו לא משתנה
        if (target[0].username) {
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) throw new MesError("מנהל נכנס עם אימייל — צריך אימייל תקין");
          const taken = await sql<{ id: string }>`select id from "user" where lower(email) = ${data.email} and id <> ${data.userId}`;
          if (taken[0]) throw new MesError("האימייל כבר רשום למשתמש אחר");
          await sql`update "user" set email = ${data.email}, "updatedAt" = now() where id = ${data.userId}`;
          await sql`update members set username = null where user_id = ${data.userId} and plant_id = ${member.plantId}`;
        }
      }
      // תנאי "נשאר מנהל" בתוך אותה פקודה, כדי ששתי הורדות במקביל לא ישאירו מפעל בלי מנהל
      const rows = await sql<{ user_id: string }>`
        update members set role = ${data.role}, gets_recovery = (gets_recovery and ${data.role}::text = 'manager'),
               roles = case when ${data.role} = 'manager' then roles else '' end
        where user_id = ${data.userId} and plant_id = ${member.plantId}
          and (
            ${data.role} = 'manager'
            or (select count(*) from members where plant_id = ${member.plantId} and role = 'manager' and user_id <> ${data.userId}) > 0
          )
        returning user_id
      `;
      if (!rows[0]) {
        const exists = await sql<{ role: string }>`select role from members where user_id = ${data.userId} and plant_id = ${member.plantId}`;
        if (!exists[0]) throw new MesError("המשתמש לא נמצא במפעל");
        throw new MesError("זה המנהל האחרון במפעל. קודם מוסיפים מנהל אחר");
      }
      if (data.role === "manager") {
        // למנהל אין שיוך מכונות: הוא רואה הכל
        await sql`delete from machine_grants where user_id = ${data.userId}`;
        const roles = MANAGER_ROLES.filter((r) => data.roles.includes(r));
        if (roles.length) await sql`update members set roles = ${roles.join(",")} where user_id = ${data.userId} and plant_id = ${member.plantId}`;
      }
      return true;
    });
  });

/** מי מקבל במייל בקשות שחזור סיסמה (סימון וי של מנהל). רק מנהלים, ותמיד נשאר לפחות אחד */
export const setRecoveryReceiver = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { userId: str(o.userId, 80), on: o.on === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const target = (await sql<{ role: string }>`select role from members where user_id = ${data.userId} and plant_id = ${member.plantId}`)[0];
      if (!target) throw new MesError("המשתמש לא נמצא במפעל");
      if (target.role !== "manager") throw new MesError("רק מנהל מקבל בקשות שחזור סיסמה");
      if (!data.on) {
        const others = await sql<{ n: number }>`
          select count(*)::int as n from members where plant_id = ${member.plantId} and role = 'manager' and gets_recovery and user_id <> ${data.userId}
        `;
        if (!Number(others[0]?.n)) throw new MesError("צריך לפחות מנהל אחד שמקבל בקשות שחזור. קודם מסמנים מנהל אחר");
      }
      await sql`update members set gets_recovery = ${data.on} where user_id = ${data.userId} and plant_id = ${member.plantId}`;
      return true;
    });
  });

export const renameMember = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { userId: str(o.userId, 80), name: str(o.name, 80).trim() };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      if (data.name.length < 2) throw new MesError("שם צריך לפחות 2 תווים");
      const sql = await getSql();
      const rows = await sql<{ user_id: string }>`
        update members set display_name = ${data.name}
        where user_id = ${data.userId} and plant_id = ${member.plantId}
        returning user_id
      `;
      if (!rows[0]) throw new MesError("המשתמש לא נמצא במפעל");
      await sql`update "user" set name = ${data.name}, "updatedAt" = now() where id = ${data.userId}`;
      return true;
    });
  });

/**
 * הסרת עובד (או מנהל). העובד עובר לטבלת משתמשי העבר — נעולה ואינפורמטיבית בלבד — כדי שבהיסטוריה
 * (פתיחת פקע, מפעיל בתחנה, תנועות) עדיין יופיע שמו. הכניסה שלו נחסמת: בלי חשבון סיסמה, בלי סשנים פתוחים,
 * והאימייל / שם המשתמש שלו מתפנים לעובד חדש. אי אפשר להסיר את עצמך או את המנהל האחרון.
 */
export const removeMember = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ userId: str(obj(input).userId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ name: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      if (data.userId === member.userId) throw new MesError("אי אפשר להסיר את עצמך. מנהל אחר עושה את זה");
      return withTransaction(async (sql) => {
        const target = (await sql<{ display_name: string; username: string | null; role: string }>`
          select display_name, username, role from members where user_id = ${data.userId} and plant_id = ${member.plantId} for update
        `)[0];
        if (!target) throw new MesError("המשתמש לא נמצא במפעל");
        if (target.role === "manager") {
          const others = await sql<{ n: number }>`select count(*)::int as n from members where plant_id = ${member.plantId} and role = 'manager' and user_id <> ${data.userId}`;
          if (Number(others[0]?.n) === 0) throw new MesError("זה המנהל האחרון של המפעל. קודם מוסיפים מנהל אחר");
        }
        await sql`
          insert into past_users (user_id, plant_id, display_name, username, source)
          values (${data.userId}, ${member.plantId}, ${target.display_name}, ${target.username ?? ""}, 'removed')
        `;
        await sql`delete from machine_grants where user_id = ${data.userId}`;
        await sql`delete from members where user_id = ${data.userId} and plant_id = ${member.plantId}`;
        await sql`delete from "session" where "userId" = ${data.userId}`;
        await sql`delete from "account" where "userId" = ${data.userId}`;
        // האימייל (או הכתובת הפנימית של שם המשתמש) מתפנה, כדי שאפשר יהיה לפתוח אותו שוב לעובד חדש
        await sql`update "user" set email = ${`removed-${data.userId}@workers.nativ.invalid`}, "updatedAt" = now() where id = ${data.userId}`;
        return { name: target.display_name };
      });
    });
  });

/**
 * תפקידי מנהל (בעלים בלבד): אחד או כמה — הוא רואה את האיחוד. תמיד נשאר לפחות בעלים אחד במפעל.
 */
export const setMemberRoles = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { userId: str(o.userId, 80), roles: rolesOf(Array.isArray(o.roles) ? o.roles.map(String).join(",") : str(o.roles, 120)) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ManagerRole[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      if (!data.roles.length) throw new MesError("למנהל צריך לפחות תפקיד אחד. כדי להוריד אותו — מחליפים לעובד");
      const roles = MANAGER_ROLES.filter((r) => data.roles.includes(r));
      const sql = await getSql();
      // בתוך אותה פקודה: הורדת הבעלים האחרון לא עוברת
      const rows = await sql<{ user_id: string }>`
        update members set roles = ${roles.join(",")}
        where user_id = ${data.userId} and plant_id = ${member.plantId} and role = 'manager'
          and (
            ${roles.includes("owner")}
            or (select count(*) from members where plant_id = ${member.plantId} and role = 'manager' and user_id <> ${data.userId}
                and (',' || roles || ',') like '%,owner,%') > 0
          )
        returning user_id
      `;
      if (!rows[0]) {
        const exists = await sql<{ role: string }>`select role from members where user_id = ${data.userId} and plant_id = ${member.plantId}`;
        if (!exists[0]) throw new MesError("המשתמש לא נמצא במפעל");
        if (exists[0].role !== "manager") throw new MesError("תפקידים — רק למנהל. עובד רואה את המכונות שלו");
        throw new MesError("זה הבעלים האחרון במפעל. קודם נותנים תפקיד בעלים למנהל אחר");
      }
      return roles;
    });
  });

/**
 * השפה ממסך הכניסה (בעלים 1.11.2026: "בחירת השפה וכניסה ראשונית תגדיר לעובד את שפת הממשק"). picked — העובד בחר עכשיו: גובר.
 * לא בחר, והמסך כבר היה בשפה הזו מהפעם הקודמת במכשיר: חל רק על מי שעוד בברירת המחדל (עברית); עובד שכבר קבע שפה נשאר בה.
 */
export const setLoginLang = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const row = (input ?? {}) as { lang?: unknown; picked?: unknown };
    return { lang: str(row.lang, 4), picked: row.picked === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<string>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      if (!["he", "en", "th", "hi"].includes(data.lang)) throw new MesError("שפה לא מוכרת");
      const sql = await getSql();
      await sql`update members set lang = ${data.lang} where user_id = ${member.userId} and plant_id = ${member.plantId} and (${data.picked} or lang = 'he')`;
      return data.lang;
    });
  });

/** שפת מסכי העובד של המשתמש עצמו (נשמרת לכל המכשירים שלו) */
export const setMyLang = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 4))
  // also before the entry punch (site login from the clock): the punch screen speaks the worker's language
  .middleware([clockAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<string>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { partner: true });
      if (!["he", "en", "th", "hi"].includes(data)) throw new MesError("שפה לא מוכרת");
      const sql = await getSql();
      await sql`update members set lang = ${data} where user_id = ${member.userId} and plant_id = ${member.plantId}`;
      return data;
    });
  });
