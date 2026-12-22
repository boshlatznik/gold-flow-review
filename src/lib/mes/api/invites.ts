/**
 * פתיחת מפעל בהזמנה בלבד (הבעלים 9.12.2026: "אני אשלח לינק ללקוח לפתיחה - זה יפתח הכל"; מיגרציה 0359, כללים ב־rules/invites.ts).
 *
 * • createInvite / listInvites / revokeInvite: בעל הפלטפורמה בלבד (requirePlatformOwner — בעלים של מפעל הבית). הקישור מוצג פעם אחת;
 *   נשמר רק הגיבוב (sha256). ברירת מחדל: 7 ימים, חד־פעמי, ניתן לביטול.
 * • checkInvite (ציבורי): /start שואל אם הקישור בתוקף, ומקבל את הרמז לשם המפעל ואת שם החבילה — שום דבר אחר.
 * • claimInvite (פנימי, מתוך startOnboarding באותה טרנזקציה): ההזמנה נוצלת ברגע שנפתח החשבון. שתי לשוניות עם אותו קישור — רק אחת.
 * • כל שימוש נרשם ב־plant_invite_events (נוצרה, נפתחה, נוצלה, נדחתה, בוטלה, המפעל נפתח).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware, publicMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { inviteDays, inviteRefusal, inviteStatus, inviteUrl, looksLikeInvite, type InviteStatus } from "@/lib/mes/rules/invites";
import { MesError, obj, requireMember, settle, str, type Result } from "./core";
import { requirePlatformOwner } from "./plan-limits";

async function sha256(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return `inv_${btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

export async function logInvite(sql: Sql, inviteId: string, action: string, e: { detail?: string; by?: string; ipHash?: string } = {}): Promise<void> {
  await sql`
    insert into plant_invite_events (invite_id, action, detail, by_user, ip_hash)
    values (${inviteId}, ${action}, ${(e.detail ?? "").slice(0, 300)}, ${e.by ?? ""}, ${e.ipHash ?? ""})
  `;
}

async function platformOwner(userId: string) {
  const member = await requireMember(userId);
  await requirePlatformOwner(member);
  return member;
}

type InviteRow = {
  id: string;
  plant_name_hint: string;
  package_id: string | null;
  package_name: string | null;
  note: string;
  expires_at: string | Date;
  created_by_name: string;
  created_at: string | Date;
  revoked_at: string | Date | null;
  used_at: string | Date | null;
  plant_id: string;
  plant_name: string | null;
};

export type InviteView = {
  id: string;
  hint: string;
  packageId: string;
  packageName: string;
  note: string;
  status: InviteStatus;
  expiresAt: string;
  createdAt: string;
  createdBy: string;
  usedAt: string;
  revokedAt: string;
  plantId: string;
  plantName: string;
  events: { action: string; detail: string; at: string }[];
};

const iso = (v: string | Date | null) => (v ? new Date(v).toISOString() : "");

/** הזמנה חדשה. הקישור חוזר פעם אחת בלבד */
export const createInvite = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { hint: str(o.hint, 80), packageId: str(o.packageId, 60), days: inviteDays(o.days), note: str(o.note, 300) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string; token: string; url: string; expiresAt: string }>> => {
    return settle(async () => {
      const member = await platformOwner(context.userId);
      const sql = await getSql();
      if (data.packageId) {
        const pkg = await sql<{ n: number }>`select count(*)::int as n from plan_packages where id = ${data.packageId} and active = true`;
        if (!Number(pkg[0]?.n)) throw new MesError("inv.err.package");
      }
      const id = crypto.randomUUID();
      const token = newToken();
      const rows = await sql<{ expires_at: string | Date }>`
        insert into plant_invites (id, token_hash, plant_name_hint, package_id, note, expires_at, created_by, created_by_name)
        values (${id}, ${await sha256(token)}, ${data.hint}, ${data.packageId || null}, ${data.note}, now() + make_interval(days => ${data.days}),
                ${member.userId}, ${member.displayName ?? ""})
        returning expires_at
      `;
      await logInvite(sql, id, "created", { by: member.userId, detail: `${data.days}d${data.packageId ? ` · ${data.packageId}` : ""}` });
      const { outSiteUrl } = await import("@/lib/mes/trial-mail-hook");
      return { id, token, url: inviteUrl(await outSiteUrl(), token), expiresAt: iso(rows[0]!.expires_at) };
    });
  });

/** כל ההזמנות, החדשות קודם, עם המצב והיומן */
export const listInvites = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<InviteView[]>> => {
    return settle(async () => {
      await platformOwner(context.userId);
      const sql = await getSql();
      const rows = await sql<InviteRow>`
        select i.id, i.plant_name_hint, i.package_id, p.name as package_name, i.note, i.expires_at, i.created_by_name, i.created_at,
               i.revoked_at, i.used_at, i.opened_plant_id as plant_id, pl.name as plant_name
        from plant_invites i
        left join plan_packages p on p.id = i.package_id
        left join plants pl on pl.id = nullif(i.opened_plant_id, '')
        order by i.created_at desc limit 200
      `;
      const ids = rows.map((r) => r.id);
      const events = ids.length
        ? await sql<{ invite_id: string; action: string; detail: string; at: string | Date }>`
            select invite_id, action, detail, at from plant_invite_events where invite_id = any(${ids}::text[]) order by at desc
          `
        : [];
      const now = new Date();
      return rows.map((r) => ({
        id: r.id,
        hint: r.plant_name_hint,
        packageId: r.package_id ?? "",
        packageName: r.package_name ?? "",
        note: r.note,
        status: inviteStatus(r, now),
        expiresAt: iso(r.expires_at),
        createdAt: iso(r.created_at),
        createdBy: r.created_by_name,
        usedAt: iso(r.used_at),
        revokedAt: iso(r.revoked_at),
        plantId: r.plant_id,
        plantName: r.plant_name ?? "",
        events: events.filter((e) => e.invite_id === r.id).slice(0, 20).map((e) => ({ action: e.action, detail: e.detail, at: iso(e.at) })),
      }));
    });
  });

/** ביטול הזמנה שעוד לא נוצלה. הזמנה שנוצלה — המפעל כבר נפתח ממנה, לא מבטלים */
export const revokeInvite = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 60) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ revoked: boolean }>> => {
    return settle(async () => {
      const member = await platformOwner(context.userId);
      const sql = await getSql();
      const done = await sql<{ id: string }>`
        update plant_invites set revoked_at = now(), revoked_by = ${member.userId}
        where id = ${data.id} and revoked_at is null and used_at is null returning id
      `;
      if (!done[0]) throw new MesError("inv.err.notRevocable");
      await logInvite(sql, data.id, "revoked", { by: member.userId });
      return { revoked: true };
    });
  });

type ByToken = { id: string; plant_name_hint: string; package_name: string | null; used_at: string | Date | null; revoked_at: string | Date | null; expires_at: string | Date };

async function byToken(sql: Sql, token: string): Promise<ByToken | null> {
  if (!looksLikeInvite(token)) return null;
  return (
    (await sql<ByToken>`
      select i.id, i.plant_name_hint, p.name as package_name, i.used_at, i.revoked_at, i.expires_at
      from plant_invites i left join plan_packages p on p.id = i.package_id
      where i.token_hash = ${await sha256(token)}
    `)[0] ?? null
  );
}

/** /start: הקישור בתוקף? רמז לשם וחבילה בלבד. קישור לא קיים / לא בתוקף — הודעה אחת, בלי פרטים */
export const checkInvite = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ token: str(obj(input).token, 80) }))
  .middleware([publicMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ hint: string; packageName: string }>> => {
    return settle(async () => {
      const sql = await getSql();
      const row = await byToken(sql, data.token);
      if (!row) throw new MesError("start.err.inviteOnly");
      const status = inviteStatus(row);
      const ipHash = (context as { ipHash?: string }).ipHash ?? "";
      if (status !== "active") {
        await logInvite(sql, row.id, "refused", { detail: status, ipHash });
        throw new MesError(inviteRefusal(status));
      }
      await logInvite(sql, row.id, "opened", { ipHash });
      return { hint: row.plant_name_hint, packageName: row.package_name ?? "" };
    }, "start.err.failed");
  });

/**
 * ניצול ההזמנה בתוך הטרנזקציה של פתיחת החשבון (startOnboarding). מחזיר את ההזמנה, או זורק את ההודעה המתאימה.
 * העדכון מותנה (לא נוצלה, לא בוטלה, בתוקף): שתי בקשות עם אותו קישור — רק אחת מצליחה.
 */
export async function claimInvite(tx: Sql, token: string, e: { userId: string; journeyId: string; ipHash: string }): Promise<{ id: string; hint: string; packageId: string }> {
  if (!looksLikeInvite(token)) throw new MesError("start.err.inviteOnly");
  const hash = await sha256(token);
  const took = await tx<{ id: string; plant_name_hint: string; package_id: string | null }>`
    update plant_invites set used_at = now(), used_by_user = ${e.userId}, journey_id = ${e.journeyId}
    where token_hash = ${hash} and used_at is null and revoked_at is null and expires_at > now()
    returning id, plant_name_hint, package_id
  `;
  if (!took[0]) {
    const row = (await tx<ByToken>`select id, plant_name_hint, null::text as package_name, used_at, revoked_at, expires_at from plant_invites where token_hash = ${hash}`)[0];
    throw new MesError(inviteRefusal(row ? inviteStatus(row) : "missing"));
  }
  await logInvite(tx, took[0].id, "used", { by: e.userId, ipHash: e.ipHash });
  return { id: took[0].id, hint: took[0].plant_name_hint, packageId: took[0].package_id ?? "" };
}

/** ניסיון שנדחה מתוך startOnboarding (מחוץ לטרנזקציה שהתבטלה): נרשם ביומן של ההזמנה, אם יש כזו */
export async function noteRefused(sql: Sql, token: string, why: string, ipHash: string): Promise<void> {
  const row = await byToken(sql, token).catch(() => null);
  if (row) await logInvite(sql, row.id, "refused", { detail: why, ipHash }).catch(() => undefined);
}
