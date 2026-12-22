/**
 * קובץ ההזמנה של הלקוח מכל שלב של הפקע (הבעלים 16.12.2026): רשימה וקובץ אחד. מנהל בלבד (בהזמנה יש מחירים). הלוגיקה ב־order-docs.server.ts,
 * שנטען בתוך ה־handler בלבד (ייבוא סטטי של .server בקובץ שהדפדפן מגיע אליו שובר את npm run build).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { MesError, obj, requireManager, requireMember, settle, str } from "./core";
import type { Result } from "./core";
import type { OrderDoc, OrderRef } from "@/lib/mes/order-docs.server";

export type { OrderDoc } from "@/lib/mes/order-docs.server";

export function orderRefInput(input: unknown): OrderRef {
  const o = obj(input);
  const ref: OrderRef = { woId: str(o.woId, 80), orderId: str(o.orderId, 80), orderCode: str(o.orderCode, 40) };
  if (!ref.woId && !ref.orderId && !ref.orderCode) throw new MesError("חסרה הפקע או ההזמנה (woId / orderId / orderCode)");
  return ref;
}

/** קובצי ההזמנה של פקע / שורת הזמנה / קוד הזמנה */
export const listOrderFiles = createServerFn({ method: "GET" })
  .validator((input: unknown) => orderRefInput(input))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<OrderDoc[]>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const { listOrderDocs } = await import("@/lib/mes/order-docs.server");
      return listOrderDocs(await getSql(), member.plantId, data);
    }, "לא הצלחתי לטעון את קובצי ההזמנה. נסו שוב בעוד רגע"),
  );

/** קובץ אחד (base64), רק מתוך הרשימה של אותה פקע / הזמנה */
export const getOrderFile = createServerFn({ method: "GET" })
  .validator((input: unknown) => ({ ref: orderRefInput(input), id: str(obj(input).id, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ name: string; mime: string; data: string }>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      if (!data.id) throw new MesError("חסר מזהה הקובץ (id)");
      const { readOrderDoc } = await import("@/lib/mes/order-docs.server");
      const file = await readOrderDoc(await getSql(), member.plantId, data.ref, data.id);
      if (!file) throw new MesError("קובץ ההזמנה לא נמצא. רעננו את המסך ונסו שוב; אם זה חוזר, פתחו את המייל המקורי במסך האישורים");
      return { name: file.name, mime: file.mime, data: file.bytes.toString("base64") };
    }, "לא הצלחתי לפתוח את קובץ ההזמנה. נסו שוב בעוד רגע"),
  );
