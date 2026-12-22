/**
 * ניהול ← שרתים (docs/specs/gold-flow-server.md §3): בעלים ומנהל אדמיניסטרציה. הרשימה, "הוספת שרת" (קוד חד-פעמי),
 * "נתק שרת" ופקודה מהרשימה הסגורה. הלוגיקה ב־gold-server.server.ts.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { MesError, obj, requireMember, requireRole, settle, str, type Result } from "./core";
import type { ServerKind, ServerProfile, ServerView } from "@/lib/mes/rules/gold-server";
import type { ServerDownload } from "@/lib/mes/rules/gold-server-release";
import type { Downloads } from "@/lib/mes/rules/downloads";

export type { Downloads, ServerDownload, ServerView };
export type ServersScreen = { configured: boolean; servers: ServerView[]; suppliers: { id: string; name: string }[]; now: string; /** the owner may switch a server's roles (set-roles) */ owner: boolean };

/** שגיאה של הלוגיקה → הודעה בעברית למסך (המסך מתרגם לפי הנוסח) */
async function admin<T>(fn: (lib: typeof import("@/lib/mes/gold-server.server")) => Promise<T>): Promise<T> {
  const lib = await import("@/lib/mes/gold-server.server");
  try {
    return await fn(lib);
  } catch (e) {
    if (e instanceof lib.ServerAdminError) {
      const m = e.message;
      if (m === "not-configured") throw new MesError("חיבור שרתים לא מוגדר באתר: חסר GOLD_SERVER_TOKEN_SECRET");
      if (m === "partner") throw new MesError("בחרו ספק");
      if (m === "server") throw new MesError("השרת לא נמצא או כבר נותק");
      if (m === "command:busy") throw new MesError("שינוי התפקידים הקודם עוד ממתין לשרת");
      if (m === "command:ci-token") throw new MesError("קוד הרישום של GitHub חסר או לא תקין");
      if (m.startsWith("command")) throw new MesError("פקודה לא מותרת");
      throw new MesError("בקשה לא תקינה");
    }
    throw e;
  }
}

export const getServersScreen = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<ServersScreen>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const lib = await import("@/lib/mes/gold-server.server");
      const [servers, suppliers] = await Promise.all([
        lib.serverViews(sql, member.plantId),
        sql<{ id: string; name: string }>`select id, name from partners where plant_id = ${member.plantId} and role in ('supplier', 'both') order by name limit 500`,
      ]);
      return { configured: lib.serversConfigured(), servers, suppliers, now: new Date().toISOString(), owner: (member.roles ?? []).includes("owner") };
    }),
  );

export const createServerCode = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const o = obj(input);
    return { profile: str(o.profile, 40), name: str(o.name, 60), partnerId: str(o.partnerId, 60) };
  })
  .handler(async ({ context, data }): Promise<Result<{ code: string; expiresAt: string; profile: ServerProfile; kind: ServerKind }>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      return admin((lib) => lib.createPairCode(sql, { plantId: member.plantId, userId: member.userId, profile: data.profile, name: data.name, partnerId: data.partnerId }));
    }),
  );

export const disconnectServer = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => ({ serverId: str(obj(input).serverId, 60) }))
  .handler(async ({ context, data }): Promise<Result<{ ok: true }>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      await admin((lib) => lib.revokeServer(sql, { plantId: member.plantId, userId: member.userId, serverId: data.serverId }));
      return { ok: true as const };
    }),
  );

export const sendServerCommand = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const o = obj(input);
    return { serverId: str(o.serverId, 60), verb: str(o.verb, 30), args: obj(o.args) };
  })
  .handler(async ({ context, data }): Promise<Result<{ id: string }>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      // turning a server's roles on or off installs software on that computer as SYSTEM: the owner only (the owner 15.12)
      if (data.verb === "set-roles") requireRole(member, "owner");
      // a pin moves that computer to another version of the server software now, outside its ring: the owner only (the owner 16.12)
      if (data.verb === "pin") requireRole(member, "owner");
      const sql = await getSql();
      return admin((lib) => lib.queueCommand(sql, { plantId: member.plantId, userId: member.userId, serverId: data.serverId, verb: data.verb, args: data.args }));
    }),
  );

export type { DutyScreen } from "@/lib/mes/gold-server-duty.server";

/**
 * גיבוי לכל תפקיד (הבעלים 16.12, "תוכנת השרת היא גיבוי אמיתי"): מי ראשי ומי גיבוי בכל תפקיד, מי עושה עכשיו, התרגיל האחרון, ומה חסר
 * לכל שרת כדי להיות גיבוי מלא. בעלים ומנהל אדמיניסטרציה רואים; תרגיל והשלמה לגיבוי מלא: הבעלים בלבד
 */
export const getServerDuty = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<import("@/lib/mes/gold-server-duty.server").DutyScreen>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const { dutyScreen } = await import("@/lib/mes/gold-server-duty.server");
      const screen = await dutyScreen(await getSql(), member.plantId);
      // the monitor's topic is a secret (whoever knows it reads the alerts): the owner's only
      return (member.roles ?? []).includes("owner") ? screen : { ...screen, topic: null, full: [] };
    }),
  );

/** תרגיל עכשיו: הראשי יוצא מהתפקידים היחידים ל־6 דקות, והגיבוי צריך להשתלט לבד. לא עוצר שום דבר במחשבים */
export const startServerDrill = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ until: string }>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const lib = await import("@/lib/mes/gold-server-duty.server");
      try {
        const d = await lib.startDrill(await getSql(), member.plantId, member.userId);
        return { until: new Date(d.until).toISOString() };
      } catch (e) {
        if (e instanceof lib.DrillError) throw new MesError(e.message === "running" ? "תרגיל כבר רץ עכשיו" : "יש רק שרת אחד מחובר: אין למי לעבור");
        throw e;
      }
    }),
  );

/** השלם לגיבוי מלא: שולח לשרת את התפקידים והסימונים שחסרים לו (אותה פקודת set-roles של עורך התפקידים) */
export const completeFullBackup = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => ({ serverId: str(obj(input).serverId, 60) }))
  .handler(async ({ context, data }): Promise<Result<{ id: string }>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const sql = await getSql();
      const { dutyScreen } = await import("@/lib/mes/gold-server-duty.server");
      const plan = (await dutyScreen(sql, member.plantId)).full.find((p) => p.serverId === data.serverId);
      if (!plan) throw new MesError("לשרת הזה לא חסר כלום כדי להיות גיבוי מלא");
      return admin((lib) =>
        lib.queueCommand(sql, { plantId: member.plantId, userId: member.userId, serverId: plan.serverId, verb: "set-roles", args: { on: plan.on.join(","), off: "", tickOn: plan.tickOn.join(",") } }),
      );
    }),
  );

/** הורדות (/downloads, הבעלים 2.12.2026): הבעלים ומנהל האדמיניסטרציה, שמגדירים את מחשבי השרת, את הטלפונים ואת הטאבלטים */
export const getDownloads = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<Downloads>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const lib = await import("@/lib/mes/downloads.server");
      return lib.downloads(await getSql());
    }),
  );

/**
 * The per-printer owner of the print module (stage 9, spec §10): give a printer to a GOLD FLOW Server, or back to the old print
 * agent. The owner role only: it moves who really prints. Nothing calls it on its own; the cutover screen comes with the cutover.
 */
export const setServerPrintOwner = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const o = obj(input);
    return { serverId: str(o.serverId, 60), printerId: str(o.printerId, 80), own: o.own === true };
  })
  .handler(async ({ context, data }): Promise<Result<{ ok: true }>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const sql = await getSql();
      const { setPrintOwner } = await import("@/lib/mes/gold-server-print.server");
      const r = await setPrintOwner(sql, { plantId: member.plantId, userId: member.userId, serverId: data.serverId, printerId: data.printerId, own: data.own });
      if (!r.ok) {
        const why: Record<string, string> = {
          server: "השרת לא נמצא או כבר נותק",
          printer: "המדפסת לא נמצאה",
          module: "בשרת הזה אין מודול הדפסה",
          supplier: "מדפסת של ספק לא עוברת לשרת של המפעל",
          target: "כתובת המדפסת לא מתאימה להדפסה מהשרת",
          "user-only": "רק משתמש אחד רואה את המדפסת הזו בשרת: היא נשארת אצל הסוכן הישן",
          "not-seen": "השרת לא רואה את המדפסת הזו",
        };
        throw new MesError(why[r.why] ?? "בקשה לא תקינה");
      }
      return { ok: true as const };
    }),
  );
