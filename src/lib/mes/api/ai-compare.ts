/**
 * השוואת מודלים לקריאת הזמנות (מנהל): הזמנות שהגיעו ב־Gmail (הקובץ שנשמר + מה שנקלט אז), קבצים שמעלים למסך,
 * ורשימת הפורמטים שנלמדו (איזה מודל לכל לקוח / פורמט). כל השוואה — אחת לבקשה (קריאה במודלים לוקחת עד דקה וחצי).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { aiRoute, gatewayState } from "@/lib/mes/ai/client";
import type { PulledOrder } from "@/lib/mes/po-read";
import { requireRole, MesError, obj, requireManager, requireMember, settle, str, type Result } from "./core";

export type CompareSource = { kind: "mail-file" | "mail-body"; id: string; from: string; subject: string; received: string; name: string };
export type OrderFormatRow = { key: string; label: string; bestModel: string; decidedBy: string; reads: number; decidedAt: string };

export const listCompareSources = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ route: string; gatewayRefusal: string; models: string[]; mail: CompareSource[]; formats: OrderFormatRow[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      requireRole(member, "owner");
      const sql = await getSql();
      const { compareModelList } = await import("@/lib/mes/ai/compare.server");
      // הזמנות מהמייל: לכל קובץ הזמנה שנשמר — שורה; מייל בלי קובץ — גוף המייל
      const files = await sql<{ id: string; from_address: string; subject: string; received: string | null; name: string }>`
        select f.id, m.from_address, m.subject, coalesce(m.received_at, m.created_at)::text as received, f.name
        from mail_files f join mail_messages m on m.id = f.message_id
        where f.plant_id = ${member.plantId}
          and exists (select 1 from mail_proposals p where p.message_id = m.id and p.kind = 'new_order')
          and (lower(f.name) ~ '\\.(pdf|jpe?g|png|webp)$' or f.mime ~ 'pdf|image')
        order by coalesce(m.received_at, m.created_at) desc limit 120
      `;
      const bodies = await sql<{ id: string; from_address: string; subject: string; received: string | null }>`
        select p.id, m.from_address, m.subject, coalesce(m.received_at, m.created_at)::text as received
        from mail_proposals p join mail_messages m on m.id = p.message_id
        where p.plant_id = ${member.plantId} and p.kind = 'new_order' and coalesce(p.payload::jsonb ->> 'file', '') = ''
          and not exists (select 1 from mail_files f where f.message_id = m.id)
        order by coalesce(m.received_at, m.created_at) desc limit 60
      `;
      // ספק בלבד (ניהול → ספקים ולקוחות) — לא "לקוח / פורמט" (בעלים 25.10: "סומנו כלקוחות אך הם ספקים!"): לפי ח.פ., השם או הדומיין
      const formats = await sql<{ format_key: string; label: string; best_model: string; decided_by: string; reads: number; decided_at: string | null }>`
        select f.format_key, f.label, f.best_model, f.decided_by, f.reads, f.decided_at::text as decided_at
        from order_formats f
        where f.plant_id = ${member.plantId}
          and not exists (
            select 1 from partners p
            where p.plant_id = f.plant_id and p.role = 'supplier'
              and case split_part(split_part(f.format_key, '|', 1), ':', 1)
                    when 'tax' then p.tax_id <> '' and p.tax_id = split_part(split_part(f.format_key, '|', 1), ':', 2)
                    when 'name' then lower(p.name) = split_part(split_part(f.format_key, '|', 1), ':', 2)
                    when 'domain' then (' ' || replace(lower(p.domains), ',', ' ') || ' ') like '% ' || split_part(split_part(f.format_key, '|', 1), ':', 2) || ' %'
                    else false
                  end
          )
        order by f.updated_at desc
      `;
      return {
        route: aiRoute(),
        gatewayRefusal: gatewayState().refusal,
        models: compareModelList(),
        mail: [
          ...files.map((f) => ({ kind: "mail-file" as const, id: f.id, from: f.from_address, subject: f.subject, received: f.received ?? "", name: f.name })),
          ...bodies.map((b) => ({ kind: "mail-body" as const, id: b.id, from: b.from_address, subject: b.subject, received: b.received ?? "", name: "" })),
        ],
        formats: formats.map((f) => ({ key: f.format_key, label: f.label, bestModel: f.best_model, decidedBy: f.decided_by, reads: f.reads, decidedAt: f.decided_at ?? "" })),
      };
    });
  });

type CompareOut = Awaited<ReturnType<typeof import("@/lib/mes/ai/compare.server").compareFile>>;

/** הזמנה אחת מהמייל: הקובץ שנשמר (או גוף המייל), מול מה שנקלט אז */
export const compareMailOrder = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { kind: o.kind === "mail-body" ? ("mail-body" as const) : ("mail-file" as const), id: str(o.id, 80) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<CompareOut>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      requireRole(member, "owner");
      if (!aiRoute()) throw new MesError("אין מפתח AI באתר");
      const sql = await getSql();
      const { compareFile, compareBody } = await import("@/lib/mes/ai/compare.server");
      if (data.kind === "mail-body") {
        const p = (await sql<{ payload: string; subject: string; from_address: string; excerpt: string }>`
          select p.payload, m.subject, m.from_address, m.excerpt from mail_proposals p join mail_messages m on m.id = p.message_id where p.id = ${data.id} and p.plant_id = ${member.plantId}
        `)[0];
        if (!p) throw new MesError("המייל לא נמצא");
        const intake = (JSON.parse(p.payload || "{}") as { order?: PulledOrder | null }).order ?? null;
        return compareBody(member.plantId, `נושא: ${p.subject}\nשולח: ${p.from_address}\n\n${p.excerpt}`, { title: `${p.from_address} · ${p.subject}`, intake });
      }
      const f = (await sql<{ name: string; mime: string; data: string; message_id: string; subject: string; from_address: string }>`
        select f.name, f.mime, f.data, f.message_id, m.subject, m.from_address from mail_files f join mail_messages m on m.id = f.message_id where f.id = ${data.id} and f.plant_id = ${member.plantId}
      `)[0];
      if (!f) throw new MesError("הקובץ לא נמצא");
      // מה שנקלט אז מהקובץ הזה (או מהמייל, כשיש קובץ אחד)
      const props = await sql<{ payload: string }>`select payload from mail_proposals where message_id = ${f.message_id} and kind = 'new_order'`;
      const parsed = props.map((r) => JSON.parse(r.payload || "{}") as { order?: PulledOrder | null; file?: string });
      const intake = (parsed.find((x) => x.file === f.name) ?? (parsed.length === 1 ? parsed[0] : undefined))?.order ?? null;
      // dynamic: a .server module imported at the top of this file would break the client bundle (npm run build)
      const { loadMailFile } = await import("@/lib/mes/files/mail-file-store.server");
      const bytes = await loadMailFile(f.data);
      if (!bytes) throw new MesError("הקובץ לא נמצא באחסון");
      return compareFile(member.plantId, { bytes, mime: f.mime, name: f.name }, { title: `${f.from_address} · ${f.name}`, intake, source: "mail" });
    });
  });

/** קובץ שמעלים למסך (כמו גרירה למסך פתיחת ההזמנה) */
export const compareUploadedOrder = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { name: str(o.name, 200), mime: str(o.mime, 80), data: typeof o.data === "string" ? o.data.slice(0, 12_000_000) : "" };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<CompareOut>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      requireRole(member, "owner");
      if (!aiRoute()) throw new MesError("אין מפתח AI באתר");
      if (!data.data) throw new MesError("אין קובץ");
      const { compareFile } = await import("@/lib/mes/ai/compare.server");
      // mail-files-guard: allow — קובץ שהועלה למסך (נתוני הדפדפן), לא שורה של mail_files
      return compareFile(member.plantId, { bytes: Buffer.from(data.data, "base64"), mime: data.mime || "application/pdf", name: data.name }, { source: "file" });
    });
  });
