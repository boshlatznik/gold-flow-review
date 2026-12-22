/**
 * קטלוג הדואר למסך ולבוט: מה נקלט ואיך סווג (קריאה), ותיקון של אדם (כתיבה). מנהל אדמיניסטרציה ובעלים.
 * המנוע והשמירה: mail/catalog. לא עושה: לא מחליט ולא פותח כלום — תיקון משנה רק את הקטגוריה שנמסרת למנויים.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { isMailCategory, type MailCategory } from "@/lib/mes/mail/catalog/categories";
import { MesError, num, obj, requireMember, requireRole, settle, str, type Result } from "./core";
import type { CatalogEntry } from "@/lib/mes/mail/catalog/catalog.server";

export type MailCatalogView = { items: Omit<CatalogEntry, "plantId">[]; counts: Record<string, number> };

export const listMailCatalog = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = obj(input ?? {});
    const category = str(o.category, 40);
    return { category: isMailCategory(category) ? category : ("" as MailCategory | ""), days: num(o.days) || 30, limit: num(o.limit) || 100 };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MailCatalogView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const { listCatalog } = await import("@/lib/mes/mail/catalog/catalog.server");
      const out = await listCatalog(member.plantId, { category: data.category || undefined, days: data.days, limit: data.limit });
      return { items: out.items.map(({ plantId: _plant, ...rest }) => rest), counts: out.counts };
    });
  });

export const correctMailCatalog = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const category = str(o.category, 40);
    if (!isMailCategory(category)) throw new MesError("סוג מייל לא מוכר");
    return { messageKey: str(o.messageKey, 300), category };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<Omit<CatalogEntry, "plantId">>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const { correctCatalog, publish } = await import("@/lib/mes/mail/catalog/catalog.server");
      const entry = await correctCatalog(member.plantId, data.messageKey, data.category, member.displayName);
      if (!entry) throw new MesError("המייל לא נמצא בקטלוג");
      // הסוג השתנה: המנויים של הסוג החדש מקבלים את המייל עכשיו
      await publish(entry);
      const { plantId: _plant, ...rest } = entry;
      return rest;
    });
  });
