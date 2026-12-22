/**
 * מודול המשלוחים במסך (בעלים 17.11: "every capability must be fully operable by a human in the site UI too").
 * אותן פונקציות שהבוט מקבל ב־/api/bot (deliveries.server.ts), באותן הרשאות: חוסרים, דוח יומי, יומן פעולות.
 * ניהול המפתח של בוט הלוגיסטיקה ותיבת הדוחות שלו — לבעלים ולאדמיניסטרציה.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";
import { hasRole } from "@/lib/mes/rules/roles";
import { MesError, obj, requireManager, requireMember, settle, str, type Result } from "./core";

const ymd = (v: unknown) => {
  const s = str(v, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : israelYmd();
};
async function core() {
  return import("@/lib/mes/deliveries.server");
}

export type MissingView = Awaited<ReturnType<typeof import("@/lib/mes/deliveries.server").deliveriesMissing>>;
export type SummaryView = Awaited<ReturnType<typeof import("@/lib/mes/deliveries.server").deliveriesSummary>>;
export type ActionsView = import("@/lib/mes/delivery-actions.server").DeliveryActionRow[];
export type ChangesView = Awaited<ReturnType<typeof import("@/lib/mes/deliveries.server").deliveriesChanges>>;

/** מה השתנה ביום (מתחילת היום) — אותה רשימה שהבוט מקבל ב־changes */
export const deliveriesChangesView = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ day: ymd(obj(input).day) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ChangesView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const { israelInstant } = await import("@/lib/mes/rules/dates");
      return (await core()).deliveriesChanges(await getSql(), member, new Date(israelInstant(data.day, 0).getTime() - 1).toISOString(), { withBot: true });
    });
  });

/** מה חסר בכרטיסים ובתעודות, ואת מי לשאול — אותה רשימה שהבוט מקבל */
export const deliveriesMissingView = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ day: ymd(obj(input).day) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MissingView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return (await core()).deliveriesMissing(await getSql(), member, data.day);
    });
  });

/** דוח היום: יציאה, הגעה מול הצפי, נמסר / לא נמסר, בקשות, ספירה — אותו דוח שהבוט מקבל */
export const deliveriesSummaryView = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ day: ymd(obj(input).day) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<SummaryView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return (await core()).deliveriesSummary(await getSql(), member, data.day);
    });
  });

/** יומן הפעולות של היום: מי עשה מה בסידור, אדם או הבוט */
export const deliveryActionsView = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const actor = o.actor === "user" || o.actor === "bot" ? o.actor : "all";
    return { day: ymd(o.day), actor: actor as "all" | "user" | "bot", writesOnly: o.writesOnly !== false };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ActionsView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const { listDeliveryActions } = await import("@/lib/mes/delivery-actions.server");
      return listDeliveryActions(await getSql(), member.plantId, data.day, data.actor, data.writesOnly);
    });
  });

export type LogisticsBotView = { connected: boolean; keyAt: string; seenAt: string; scopes: string[]; groupChat: string; groupReadAt: string; groupList: import("@/lib/mes/dispatch-group.server").GroupListView; feedback: { id: string; kind: string; text: string; createdAt: string; readAt: string; verdict: string }[] };

function botAdmin(member: Awaited<ReturnType<typeof requireMember>>) {
  if (!hasRole(member, "owner", "admin")) throw new MesError("המפתח של בוט הלוגיסטיקה רק לבעלים ולאדמיניסטרציה");
}

export const logisticsBotView = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<LogisticsBotView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const b = (await sql<{ key_hash: string; key_at: string | null; seen_at: string | null; scopes: string[]; group_chat: string; group_read_at: string | null }>`
        select b.key_hash, b.key_at::text as key_at, b.seen_at::text as seen_at, b.scopes, b.group_chat,
          (select max(j.done_at)::text from meal_wa_jobs j where j.plant_id = b.plant_id and j.chat = b.group_chat and j.kind = 'read' and j.status = 'done') as group_read_at
        from logistics_bot b where b.plant_id = ${member.plantId}
      `)[0];
      const feedback = await sql<{ id: string; kind: string; text: string; created_at: string; read_at: string | null; verdict: string }>`
        select id, kind, text, created_at::text as created_at, read_at::text as read_at, verdict from bot_feedback where plant_id = ${member.plantId} order by created_at desc limit 30
      `;
      return {
        connected: Boolean(b?.key_hash),
        keyAt: b?.key_at ?? "",
        seenAt: b?.seen_at ?? "",
        scopes: b?.key_hash ? (b.scopes ?? []) : [],
        groupChat: b?.group_chat ?? "",
        groupReadAt: b?.group_read_at ?? "",
        groupList: await (await import("@/lib/mes/dispatch-group.server")).groupList(sql, member.plantId),
        feedback: feedback.map((f) => ({ id: f.id, kind: f.kind, text: f.text, createdAt: f.created_at, readAt: f.read_at ?? "", verdict: f.verdict })),
      };
    });
  });

/** מפתח חדש לבוט: מוצג פעם אחת, נשמר רק ה־sha256. מפתח קודם מפסיק לעבוד */
export const createLogisticsBotKey = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ key: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      botAdmin(member);
      const { randomBytes } = await import("node:crypto");
      const { hashToken } = await import("@/lib/mes/print-agent");
      const key = `gfl_${randomBytes(24).toString("hex")}`;
      const sql = await getSql();
      await sql`
        insert into logistics_bot (plant_id, key_hash, key_at, created_by_name) values (${member.plantId}, ${await hashToken(key)}, now(), ${member.displayName})
        on conflict (plant_id) do update set key_hash = excluded.key_hash, key_at = now(), seen_at = null, created_by_name = excluded.created_by_name
      `;
      const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
      await logUserAction(sql, member, "createLogisticsBotKey", {});
      return { key };
    });
  });

export const revokeLogisticsBotKey = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      botAdmin(member);
      const sql = await getSql();
      await sql`update logistics_bot set key_hash = '', seen_at = null where plant_id = ${member.plantId}`;
      const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
      await logUserAction(sql, member, "revokeLogisticsBotKey", {});
      return true;
    });
  });

/**
 * The deliveries WhatsApp group the logistics bot reads (the owner 15.12.2026; lib/mes/dispatch-group.server.ts). Owner or admin. The id is
 * the group's WhatsApp id (…@g.us); empty = off.
 */
export const setLogisticsBotGroup = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ chat: str(obj(input).chat, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ chat: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      botAdmin(member);
      const { groupChatOf } = await import("@/lib/mes/rules/dispatch-group");
      const chat = groupChatOf(data.chat);
      if (chat === null) throw new MesError("מזהה הקבוצה לא תקין. מזהה של קבוצת וואטסאפ נראה כך: 120363900000000003@g.us (ספרות, ובסוף @g.us). העתיקו אותו שוב, בלי רווחים ובלי קישור הזמנה");
      const sql = await getSql();
      const { setGroupChat } = await import("@/lib/mes/dispatch-group.server");
      const { before, after } = await setGroupChat(sql, member.plantId, chat);
      const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
      await logUserAction(sql, member, "setLogisticsBotGroup", { chat }, [], { before, after });
      return { chat };
    });
  });

/** The bot may post in the deliveries group (scope group:send). Owner only: it writes to people outside the site */
export const setLogisticsBotGroupSend = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ on: obj(input).on === true }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<string[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      if (!hasRole(member, "owner")) throw new MesError("רק הבעלים מרשה לבוט לכתוב בקבוצת המשלוחים");
      const { GROUP_SEND_SCOPE } = await import("@/lib/mes/rules/dispatch-group");
      const sql = await getSql();
      const row = (await sql<{ scopes: string[]; key_hash: string }>`select scopes, key_hash from logistics_bot where plant_id = ${member.plantId}`)[0];
      if (!row?.key_hash) throw new MesError("עוד אין מפתח לבוט: לוחצים קודם על \"יצירת מפתח לבוט\"");
      const before = row.scopes ?? [];
      const rest = before.filter((x) => x !== GROUP_SEND_SCOPE);
      const after = data.on ? [...rest, GROUP_SEND_SCOPE] : rest;
      await sql`update logistics_bot set scopes = ${JSON.stringify(after)}::jsonb where plant_id = ${member.plantId}`;
      const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
      await logUserAction(sql, member, "setLogisticsBotGroupSend", data, [], { before, after });
      return after;
    });
  });

/** Ask GOLD FLOW Server for its WhatsApp groups, for the picker (the owner 15.12). Owner or admin. false = a request is already waiting */
export const refreshLogisticsBotGroups = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ queued: boolean }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      botAdmin(member);
      const { requestGroupList } = await import("@/lib/mes/dispatch-group.server");
      return { queued: await requestGroupList(await getSql(), member.plantId, new Date()) };
    });
  });
