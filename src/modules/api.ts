/**
 * ניהול ← מודולים: הבעלים מדליק ומכבה מודול במפעל (src/modules/registry.ts). בעלים בלבד.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { MesError, legacyOnByData, obj, requireMember, settle, str, type Result } from "@/lib/mes/api/core";
import { hasRole } from "@/lib/mes/rules/roles";
import { MODULES, SWITCHES, allGrants, hasModule, isModuleId, isSwitchId } from "@/modules/registry";

export type ModuleRow = { id: string; name: string; nameEn: string; description: string; needs: string; enabled: boolean; updatedAt: string; updatedBy: string; kind: "module" | "switch" };

export const listModules = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<ModuleRow[]>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      if (!hasRole(member, "owner")) throw new MesError("מודולים — לבעלים בלבד");
      const sql = await getSql();
      const rows = await sql<{ module_id: string; enabled: boolean; updated_at: string; updated_by_name: string }>`
        select module_id, enabled, updated_at::text as updated_at, updated_by_name from plant_modules where plant_id = ${member.plantId}
      `;
      // מודול המערכת הישנה בלי שורה: דולק כשלמפעל כבר יש סנכרון (core.ts legacyOnByData, עד מיגרציה 0311). המסך מראה את מה שהשרת אוכף
      const legacyByData = rows.some((x) => x.module_id === "legacy") ? false : await legacyOnByData(sql, member.plantId);
      const state = (id: string) => {
        const r = rows.find((x) => x.module_id === id);
        // אין שורה: מודול שדולק כברירת מחדל (תחום שיצא מהליבה) דולק
        const byDefault = MODULES.some((m) => m.id === id && m.defaultOn);
        return { enabled: r ? Boolean(r.enabled) : byDefault || (id === "legacy" && legacyByData), updatedAt: r?.updated_at ?? "", updatedBy: r?.updated_by_name ?? "" };
      };
      return [
        ...MODULES.map((m) => ({ id: m.id, name: m.name.he, nameEn: m.name.en, description: m.description, needs: m.needs, ...state(m.id), kind: "module" as const })),
        // מתגי ניסיון של הליבה (LOGIX), באותה טבלה
        ...SWITCHES.map((w) => ({ id: w.id, name: w.name.he, nameEn: w.name.en, description: w.description, needs: "", ...state(w.id), kind: "switch" as const })),
      ];
    }),
  );

export const setModule = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 40), enabled: o.enabled === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ ok: true }>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      if (!hasRole(member, "owner")) throw new MesError("מודולים — לבעלים בלבד");
      if (!isModuleId(data.id) && !isSwitchId(data.id)) throw new MesError("מודול לא מוכר");
      const sql = await getSql();
      await sql`
        insert into plant_modules (plant_id, module_id, enabled, updated_at, updated_by, updated_by_name)
        values (${member.plantId}, ${data.id}, ${data.enabled}, now(), ${member.userId}, ${member.displayName})
        on conflict (plant_id, module_id) do update set enabled = excluded.enabled, updated_at = now(), updated_by = excluded.updated_by, updated_by_name = excluded.updated_by_name
      `;
      return { ok: true as const };
    }),
  );

/** הרשאה של מודול לאדם (מחסנאי וכו'): בעלים ואדמיניסטרציה, רק כשהמודול דולק */
export const setMemberGrant = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { userId: str(o.userId, 80), grantId: str(o.grantId, 60), on: o.on === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ ok: true }>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      if (!hasRole(member, "admin")) throw new MesError("הרשאות — לבעלים ולאדמיניסטרציה");
      const g = allGrants().find((x) => x.id === data.grantId);
      if (!g) throw new MesError("הרשאה לא מוכרת");
      if (g.ownerOnly && !member.roles.includes("owner")) throw new MesError("את ההרשאה הזו נותן ומוריד רק הבעלים");
      if (g.module && !hasModule(member, g.module)) throw new MesError("המודול לא פעיל במפעל");
      const sql = await getSql();
      const person = (await sql<{ user_id: string }>`select user_id from members where user_id = ${data.userId} and plant_id = ${member.plantId}`)[0];
      if (!person) throw new MesError("העובד לא נמצא במפעל");
      if (data.on)
        await sql`insert into member_grants (plant_id, user_id, grant_id, by_name) values (${member.plantId}, ${data.userId}, ${data.grantId}, ${member.displayName}) on conflict do nothing`;
      else await sql`delete from member_grants where plant_id = ${member.plantId} and user_id = ${data.userId} and grant_id = ${data.grantId}`;
      return { ok: true as const };
    }),
  );
