/**
 * בדיקות חשבשבת לפני שמירת הזמנה (בעלים 25.11.2026): פתיחת הזמנה ושינוי הזמנה קוראים כאן לפני השמירה, והמסך שואל לפי התשובה.
 * הכללים: rules/order-hash-checks.ts (אותם של בדיקת השליחה). הפריט בחשבשבת: order-hash-items.server.ts (קריאה בלבד, ממסר השאילתות).
 * לא חוסם ולא שומר כלום: ההחלטות (לפתוח כרטיס / פריט חסר) נשמרות עם ההזמנה, ב־spec.hashCard של השורה.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { codesToCheck, itemStateOf, orderLineHashChecks, type OrderLineFinding } from "@/lib/mes/rules/order-hash-checks";
import { obj, requireMember, requireRole, settle, str, type Result } from "./core";

export const checkOrderLines = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const lines = (Array.isArray(o.lines) ? o.lines.slice(0, 60) : []).map((item) => {
      const row = obj(item);
      // merged — שורה מאוחדת: המחיר שלה מחושב (D2), לא נבדק מול שורה 24 (כמו בשרת, orderHashRefusal)
      return { itemCode: str(row.itemCode, 80), description: str(row.description, 500), unitPrice: str(row.unitPrice, 40), merged: row.merged === true };
    });
    return { lines, foreign: o.foreign === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ lines: OrderLineFinding[] }>> => {
    return settle(async () => {
      // מפעל ניסיון נדחה ב־requireMember: אין לו חשבשבת
      const member = await requireMember(context.userId);
      requireRole(member, "admin", "sales");
      const checks = data.lines.map((l) => orderLineHashChecks(l, data.foreign || l.merged));
      const { hashItemStates } = await import("@/lib/mes/order-hash-items.server");
      const states = await hashItemStates(member.plantId, member.userId, codesToCheck(data.lines));
      return { lines: checks.map((c) => ({ ...c, item: itemStateOf(c, states) })) };
    });
  });
