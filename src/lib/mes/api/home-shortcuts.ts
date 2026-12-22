/**
 * קיצורים בדף הבית לכל מנהל (בעלים 16.11.2026) — נשמרים למשתמש במסד (home_shortcuts), כך שהם אותם קיצורים בכל מחשב וטלפון.
 * • myShortcuts: הרשימה שלו לפי הסדר; בלי שמירה — ברירת המחדל לפי התפקיד (rules/home-shortcuts defaultShortcuts).
 * • saveShortcuts: הוספה, הסרה וסידור — הרשימה כולה בכל שמירה.
 * • resetShortcuts: חזרה לברירת המחדל של התפקיד.
 * מה מוצג בפועל (רק מה שבתפקיד) — במסך, לפי visibleShortcuts. ספק חיצוני ומפעל ניסיון נדחים ב־requireMember.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { cleanShortcutIds, defaultShortcuts } from "@/lib/mes/rules/home-shortcuts";
import { obj, requireManager, requireMember, settle, type Member, type Result } from "./core";

export type MyShortcuts = { ids: string[]; saved: boolean };

async function readShortcuts(sql: Sql, member: Member): Promise<MyShortcuts> {
  const row = (
    await sql<{
      ids: unknown;
    }>`select ids from home_shortcuts where plant_id = ${member.plantId} and user_id = ${member.userId}`
  )[0];
  if (!row) return { ids: defaultShortcuts(member), saved: false };
  const ids = typeof row.ids === "string" ? (JSON.parse(row.ids) as unknown) : row.ids;
  return { ids: cleanShortcutIds(ids), saved: true };
}

export const myShortcuts = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<MyShortcuts>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return readShortcuts(await getSql(), member);
    }, "לא הצלחתי לטעון את הקיצורים");
  });

export const saveShortcuts = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ ids: cleanShortcutIds(obj(input).ids) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MyShortcuts>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      await sql`
        insert into home_shortcuts (plant_id, user_id, ids, updated_at) values (${member.plantId}, ${member.userId}, ${JSON.stringify(data.ids)}::jsonb, now())
        on conflict (plant_id, user_id) do update set ids = excluded.ids, updated_at = now()
      `;
      return readShortcuts(sql, member);
    }, "לא הצלחתי לשמור את הקיצורים");
  });

export const resetShortcuts = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<MyShortcuts>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      await sql`delete from home_shortcuts where plant_id = ${member.plantId} and user_id = ${member.userId}`;
      return readShortcuts(sql, member);
    }, "לא הצלחתי לחזור לברירת המחדל");
  });
