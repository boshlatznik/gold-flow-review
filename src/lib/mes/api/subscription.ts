/**
 * מנוי וחבילות (הבעלים 8.12.2026; הפעלה ידנית, בלי ספק תשלומים — D-5).
 *
 * • getMySubscription (בעלים של המפעל): החבילה, משתמשים בשימוש/מותר, סוף הפיילוט.
 * • requestUpgrade (בעלים): פותח משימה לבעל הפלטפורמה (במפעל הבית). בקשה פתוחה אחת למפעל.
 * • listPlatformPlants / listPackages / savePackage / setPlantSubscription: בעל הפלטפורמה בלבד (requirePlatformOwner) — בעלים של מפעל הבית.
 *   כל שינוי מנוי נרשם ב־plant_subscription_log עם סיבה (חובה) ומי עשה.
 *
 * לא עושה: לא גובה כסף, לא שולח כלום החוצה, לא נוגע בנתוני המפעל עצמם.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { MesError, num, obj, requireMember, requireRole, settle, str, type Result } from "./core";
import { homePlantId, loadPlanState, requirePlatformOwner, type PlantPlanState } from "./plan-limits";
import { israelYmd } from "@/lib/mes/rules/dates";
import { REASON_MIN } from "@/lib/mes/rules/subscription";

export type PackageRow = { id: string; name: string; maxUsers: number | null; priceNote: string; active: boolean; sort: number };

export type MySubscription = {
  state: Omit<PlantPlanState, "pilotEndsAt"> & { pilotEndsAt: string };
  packages: PackageRow[];
  /** כבר נשלחה בקשת שדרוג שעוד לא טופלה */
  requested: boolean;
};

const marker = (plantId: string) => `[plan-upgrade:${plantId}]`;

async function packages(sql: Awaited<ReturnType<typeof getSql>>): Promise<PackageRow[]> {
  const rows = await sql<{ id: string; name: string; max_users: number | null; price_note: string; active: boolean; sort: number }>`
    select id, name, max_users, price_note, active, sort from plan_packages order by sort, id
  `;
  return rows.map((r) => ({ id: r.id, name: r.name, maxUsers: r.max_users === null ? null : Number(r.max_users), priceNote: r.price_note, active: r.active, sort: Number(r.sort) }));
}

export const getMySubscription = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<MySubscription>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const sql = await getSql();
      const state = await loadPlanState(member.plantId);
      const home = await homePlantId(sql);
      const open = home
        ? (await sql<{ n: number }>`select count(*)::int as n from tasks where plant_id = ${home} and status <> 'done' and description like ${`${marker(member.plantId)}%`}`)[0]?.n
        : 0;
      return { state: { ...state, pilotEndsAt: state.pilotEndsAt ? state.pilotEndsAt.toISOString() : "" }, packages: (await packages(sql)).filter((p) => p.active), requested: Number(open) > 0 };
    }),
  );

/** "שדרוג חבילה": משימה לבעל הפלטפורמה. מפעל פנימי — אין מה לבקש */
export const requestUpgrade = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { packageId: str(o.packageId, 40), note: str(o.note, 400).trim() };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ ok: true }>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const sql = await getSql();
      const state = await loadPlanState(member.plantId);
      if (state.exempt) throw new MesError("למפעל הזה אין מנוי · This plant has no subscription");
      const home = await homePlantId(sql);
      if (!home) throw new MesError("אין מפעל פלטפורמה לקבל את הבקשה");
      const pkg = data.packageId ? (await sql<{ name: string }>`select name from plan_packages where id = ${data.packageId} and active = true`)[0] : undefined;
      if (data.packageId && !pkg) throw new MesError("חבילה לא מוכרת");
      const dup = (await sql<{ n: number }>`select count(*)::int as n from tasks where plant_id = ${home} and status <> 'done' and description like ${`${marker(member.plantId)}%`}`)[0]?.n;
      if (Number(dup) > 0) throw new MesError("בקשת שדרוג כבר נשלחה ומחכה לטיפול · An upgrade request is already open");
      const plant = (await sql<{ name: string }>`select name from plants where id = ${member.plantId}`)[0];
      const today = israelYmd();
      await sql`
        insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, created_by, created_by_name)
        values (${crypto.randomUUID()}, ${home}, ${`בקשת שדרוג חבילה: ${plant?.name ?? member.plantId}`.slice(0, 200)},
                ${`${marker(member.plantId)}\nמפעל: ${plant?.name ?? ""}\nמבקש: ${member.displayName}\nחבילה מבוקשת: ${pkg?.name ?? "לא צוינה"}\nמשתמשים כעת: ${state.used}\n${data.note}`.slice(0, 2000)},
                'todo', 'high', 'owner', ${today}::date, ${today}::date, ${member.userId}, ${member.displayName})
      `;
      return { ok: true as const };
    }),
  );

export type PlatformPlant = {
  plantId: string;
  name: string;
  edition: string;
  packageId: string;
  packageName: string;
  status: string;
  used: number;
  maxUsers: number | null;
  readOnly: boolean;
  pilotEndsAt: string;
  createdAt: string;
  lastActivity: string;
  notes: string;
};

export const listPlatformPlants = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ plants: PlatformPlant[]; packages: PackageRow[] }>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      await requirePlatformOwner(member);
      const sql = await getSql();
      const plants = await sql<{ id: string; name: string; created_at: string | Date; last_at: string | Date | null; notes: string | null }>`
        select p.id, p.name, p.created_at,
               (select max(o.created_at) from orders o where o.plant_id = p.id) as last_at,
               (select s.notes from plant_subscriptions s where s.plant_id = p.id) as notes
        from plants p
        where not exists (select 1 from trial_plants t where t.plant_id = p.id)
        order by p.created_at, p.id
      `;
      const out: PlatformPlant[] = [];
      for (const p of plants) {
        const st = await loadPlanState(p.id, new Date(), sql);
        out.push({
          plantId: p.id,
          name: p.name,
          edition: st.edition,
          packageId: st.packageId,
          packageName: st.packageName,
          status: st.status,
          used: st.used,
          maxUsers: st.maxUsers,
          readOnly: st.readOnly,
          pilotEndsAt: st.pilotEndsAt ? st.pilotEndsAt.toISOString() : "",
          createdAt: new Date(p.created_at).toISOString(),
          lastActivity: p.last_at ? new Date(p.last_at).toISOString() : "",
          notes: p.notes ?? "",
        });
      }
      return { plants: out, packages: await packages(sql) };
    }),
  );

export const savePackage = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const max = o.maxUsers === null || o.maxUsers === "" || o.maxUsers === undefined ? null : Math.trunc(num(o.maxUsers));
    return { id: str(o.id, 40).replace(/[^a-z0-9_]/gi, "").toLowerCase(), name: str(o.name, 80).trim(), maxUsers: max, priceNote: str(o.priceNote, 200).trim(), active: o.active !== false };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ ok: true }>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      await requirePlatformOwner(member);
      if (!data.id || !data.name) throw new MesError("חסר שם חבילה");
      if (data.maxUsers !== null && data.maxUsers <= 0) throw new MesError("מספר המשתמשים חייב להיות חיובי, או ריק ללא הגבלה");
      const sql = await getSql();
      // שורה חדשה (חבילה מותאמת, למשל מפעל מעל 50) או עדכון של קיימת. סדר: אחרי האחרונה
      await sql`
        insert into plan_packages (id, name, max_users, price_note, active, sort)
        values (${data.id}, ${data.name}, ${data.maxUsers}, ${data.priceNote}, ${data.active}, (select coalesce(max(sort), 0) + 10 from plan_packages))
        on conflict (id) do update set name = excluded.name, max_users = excluded.max_users, price_note = excluded.price_note, active = excluded.active
      `;
      return { ok: true as const };
    }),
  );

export type SubAction = "set_package" | "activate" | "suspend";

/** שינוי מנוי של מפעל. סיבה חובה; נרשם ביומן. מפעל פנימי / ניסיון — אין מנוי לשנות */
export const setPlantSubscription = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const action = str(o.action, 20);
    return { plantId: str(o.plantId, 80), action: action as SubAction, packageId: str(o.packageId, 40), reason: str(o.reason, 300).trim() };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ ok: true }>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      await requirePlatformOwner(member);
      if (!["set_package", "activate", "suspend"].includes(data.action)) throw new MesError("פעולה לא מוכרת");
      if (data.reason.length < REASON_MIN) throw new MesError("צריך לרשום סיבה");
      await withTransaction(async (tx) => {
        const before = await loadPlanState(data.plantId, new Date(), tx);
        if (before.exempt) throw new MesError("מפעל פנימי או ניסיון: אין לו מנוי לשנות");
        const prev = (await tx<{ package_id: string | null; status: string; pilot_ends_at: string | Date | null }>`
          select package_id, status, pilot_ends_at from plant_subscriptions where plant_id = ${data.plantId} for update
        `)[0];
        const packageTo = data.packageId || prev?.package_id || before.packageId;
        const pkg = (await tx<{ id: string; max_users: number | null }>`select id, max_users from plan_packages where id = ${packageTo}`)[0];
        if (!pkg) throw new MesError("חבילה לא מוכרת");
        if (data.packageId && !(await tx<{ active: boolean }>`select active from plan_packages where id = ${data.packageId}`)[0]?.active) throw new MesError("החבילה לא פעילה");
        // מורידים חבילה מתחת למספר המשתמשים הקיים? מותר, אבל אז אי אפשר להוסיף עד שיורדים — זה נאמר ביומן ובמסך
        const statusTo = data.action === "activate" ? "active" : data.action === "suspend" ? "suspended" : (prev?.status ?? "pilot");
        const pilotEnds = prev?.pilot_ends_at ?? (before.pilotEndsAt ? before.pilotEndsAt.toISOString() : null);
        await tx`
          insert into plant_subscriptions (plant_id, package_id, status, pilot_ends_at, activated_by, updated_at)
          values (${data.plantId}, ${pkg.id}, ${statusTo}, ${pilotEnds}, ${data.action === "activate" ? member.userId : null}, now())
          on conflict (plant_id) do update set package_id = excluded.package_id, status = excluded.status, pilot_ends_at = coalesce(plant_subscriptions.pilot_ends_at, excluded.pilot_ends_at),
            activated_by = case when excluded.status = 'active' then excluded.activated_by else plant_subscriptions.activated_by end, updated_at = now()
        `;
        await tx`
          insert into plant_subscription_log (plant_id, action, package_from, package_to, status_from, status_to, reason, by_user, by_name)
          values (${data.plantId}, ${data.action}, ${prev?.package_id ?? null}, ${pkg.id}, ${prev?.status ?? "pilot"}, ${statusTo}, ${data.reason}, ${member.userId}, ${member.displayName})
        `;
      });
      return { ok: true as const };
    }),
  );

export type SubLogRow = { at: string; action: string; packageFrom: string; packageTo: string; statusFrom: string; statusTo: string; reason: string; byName: string };

export const listSubscriptionLog = createServerFn({ method: "GET" })
  .validator((input: unknown) => ({ plantId: str(obj(input).plantId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<SubLogRow[]>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      await requirePlatformOwner(member);
      const rows = await (await getSql())<{ at: string | Date; action: string; package_from: string | null; package_to: string | null; status_from: string | null; status_to: string | null; reason: string; by_name: string }>`
        select at, action, package_from, package_to, status_from, status_to, reason, by_name from plant_subscription_log where plant_id = ${data.plantId} order by at desc, id desc limit 50
      `;
      return rows.map((r) => ({ at: new Date(r.at).toISOString(), action: r.action, packageFrom: r.package_from ?? "", packageTo: r.package_to ?? "", statusFrom: r.status_from ?? "", statusTo: r.status_to ?? "", reason: r.reason, byName: r.by_name }));
    }),
  );
