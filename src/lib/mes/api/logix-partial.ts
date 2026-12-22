/**
 * LOGIX שלב 3 במסך (סידור משלוחים ← "מסירה ונייר"): המתגים, צילומי תעודות שנחתמו ביד שממתינים לאישור, חריגים, ודוח השער לחשבשבת.
 * הכללים בשרת: logix-partial.server.ts. מי:
 * - המתגים (מצב, ניסיון למשאית, שער חשבשבת, שעות לחריג): הבעלים בלבד.
 * - העלאת צילום: אדמיניסטרציה (והבעלים). אישור/דחייה ואישור לחשבשבת בלי חתימה: מנהל אדמיניסטרציה או ייצור (והבעלים). בוט — אף פעם.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";
import { hasRole } from "@/lib/mes/rules/roles";
import { isLogixMode, TRIAL_DAYS, type LogixMode } from "@/lib/mes/rules/logix-partial";
import { viewUrl } from "@/lib/mes/files/view-url";
import { MesError, obj, requireMember, requireRole, settle, str, type Result } from "./core";
// .server modules load inside the handlers, never at the top (TanStack Start import protection, CTO review on #84)
const deliveryActionsServer = () => import("@/lib/mes/delivery-actions.server");

async function server() {
  return import("@/lib/mes/logix-partial.server");
}

export type LogixView = {
  mode: LogixMode;
  paperHours: number;
  hashGate: boolean;
  owner: boolean;
  trucks: { id: string; name: string; trialUntil: string }[];
  proofs: { id: string; deliveryId: string; docNo: string; customer: string; url: string; mime: string; by: string; kind: string; at: string; hours: number }[];
  exceptions: { deliveryId: string; docNo: string; customer: string; issuedAt: string; hours: number; truck: string; proof: boolean }[];
  gate: { id: string; docNo: string; customer: string; status: string; podMethod: string; issuedAt: string; why: string }[];
};

export const logixView = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<LogixView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin", "production");
      const s = await server();
      const sql = await getSql();
      const settings = await s.logixSettingsOf(sql, member.plantId);
      const trucks = await sql<{ id: string; name: string; until: string | null }>`
        select id, name, logix_trial_until::text as until from driver_devices
        where plant_id = ${member.plantId} and revoked_at is null and coalesce(active, true) order by name
      `;
      const off = settings.mode === "off";
      return {
        ...settings,
        owner: hasRole(member, "owner"),
        trucks: trucks.map((t) => ({ id: t.id, name: t.name, trialUntil: t.until ?? "" })),
        proofs: off ? [] : (await s.openPaperProofs(sql, member.plantId)).map(({ ref, ...p }) => ({ ...p, url: viewUrl(ref) })),
        exceptions: await s.paperExceptions(sql, member.plantId),
        gate: await s.hashGateReport(sql, member.plantId),
      };
    });
  });

export const setLogixSettings = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const hours = Number(o.paperHours);
    return { mode: isLogixMode(o.mode) ? o.mode : null, paperHours: Number.isInteger(hours) && hours >= 1 && hours <= 720 ? hours : null, hashGate: o.hashGate === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      if (!data.mode) throw new MesError("בוחרים מצב");
      const sql = await getSql();
      await sql`
        insert into truck_settings (plant_id, logix_partial, logix_paper_hours, logix_hash_gate) values (${member.plantId}, ${data.mode}, ${data.paperHours}, ${data.hashGate})
        on conflict (plant_id) do update set logix_partial = excluded.logix_partial, logix_paper_hours = excluded.logix_paper_hours, logix_hash_gate = excluded.logix_hash_gate
      `;
      await (await deliveryActionsServer()).logUserAction(sql, member, "logixSettings", data, [], { strict: true });
      return true;
    });
  });

/** "קודם במשאית אחת לשבוע": ניסיון ל־7 ימים מהיום (כולל), או כיבוי */
export const setTruckTrial = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { deviceId: str(o.deviceId, 80), on: o.on === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ until: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const until = data.on ? addDaysYmd(israelYmd(), TRIAL_DAYS - 1) : null;
      const sql = await getSql();
      const rows = await sql`update driver_devices set logix_trial_until = ${until}::date where id = ${data.deviceId} and plant_id = ${member.plantId} returning id`;
      if (!rows[0]) throw new MesError("המשאית לא נמצאה");
      await (await deliveryActionsServer()).logUserAction(sql, member, "logixTrial", data, [data.deviceId], { strict: true });
      return { until: until ?? "" };
    });
  });

const MAX_FILE = 6_000_000;

/** המשרד מעלה צילום של תעודה שנחתמה ביד. התעודה לא נחתמת עד שמנהל מאשר */
export const uploadPaperProof = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), mime: str(o.mime, 80), data: str(o.data, MAX_FILE + 1) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      if (!data.id || !data.data) throw new MesError("חסר הצילום");
      if (data.data.length > MAX_FILE) throw new MesError("הקובץ גדול מדי (עד כ־4.5MB). צלמו שוב או שמרו PDF קטן יותר");
      const mime = data.mime || "image/jpeg";
      if (!/^(image\/(jpeg|png|webp)|application\/pdf)$/.test(mime)) throw new MesError("אפשר להעלות תמונה או PDF בלבד");
      const base64 = data.data.replace(/^data:[\w/+.-]+;base64,/, "");
      if (!/^[A-Za-z0-9+/=]+$/.test(base64)) throw new MesError("הקובץ לא נקרא");
      const s = await server();
      const sql = await getSql();
      if (!(await s.paperOnFor(sql, member.plantId, data.id))) throw new MesError("קליטת תעודה חתומה ביד לא פעילה לתעודה הזו");
      const doc = (await sql<{ status: string; pod_name: string }>`select status, pod_name from deliveries where id = ${data.id} and plant_id = ${member.plantId}`)[0];
      if (!doc) throw new MesError("התעודה לא נמצאה");
      if (doc.status !== "issued" || doc.pod_name !== "") throw new MesError("אפשר להעלות רק לתעודה שהונפקה ועוד לא נחתמה");
      const { saveDataUrl } = await import("@/lib/mes/files/blob.server");
      const ref = await saveDataUrl(member.plantId, "paper", `data:${mime};base64,${base64}`);
      const id = await withTransaction(async (tx) => {
        await tx`update deliveries set pod_photos = pod_photos || ${JSON.stringify([{ ref, kind: "paper", at: new Date().toISOString() }])}::jsonb where id = ${data.id} and plant_id = ${member.plantId}`;
        return s.addPaperProof(tx, { plantId: member.plantId, deliveryId: data.id, ref, mime, by: member.displayName, kind: "office" });
      });
      await (await deliveryActionsServer()).logUserAction(sql, member, "paperUpload", { id: data.id }, [data.id]);
      return { id };
    });
  });

export const decidePaperProof = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), approve: o.approve === true, note: str(o.note, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ docNo: string; approved: boolean; closedJobs: string[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin", "production");
      const s = await server();
      const r = await withTransaction((sql) => s.decidePaperProof(sql, member, data));
      const sql = await getSql();
      await (await import("@/lib/mes/dispatch.server")).refreshTrucks(sql, member.plantId, r.trucks);
      await (await deliveryActionsServer()).logUserAction(sql, member, "paperDecide", data, [data.id]);
      if (r.approved && (await s.hashGateOn(sql, member.plantId))) await (await import("@/lib/mes/hash-sync-flag")).wantHashSync(member.plantId);
      return { docNo: r.docNo, approved: r.approved, closedJobs: r.closedJobs };
    });
  });

/** החלטת בעלים 3: מנהל מאשר שתעודה תעבור לחשבשבת בלי חתימה. רק היתר לשער; לא חתימה ולא "נמסר" */
export const releaseHashWithoutSignature = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), reason: str(o.reason, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ docNo: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const s = await server();
      const r = await withTransaction((sql) => s.releaseHash(sql, member, data));
      const sql = await getSql();
      await (await deliveryActionsServer()).logUserAction(sql, member, "hashRelease", data, [data.id]);
      if (await s.hashGateOn(sql, member.plantId)) await (await import("@/lib/mes/hash-sync-flag")).wantHashSync(member.plantId);
      return r;
    });
  });
