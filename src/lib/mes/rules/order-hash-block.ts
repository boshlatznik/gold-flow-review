/**
 * האם שורת הזמנה נחסמת בשמירה (CTO 25.11: הגנה מלאה בפתיחת ההזמנה): חסר מק״ט, תיאור מעל 100 תווים, או מחיר שלא נכנס לשורה 24.
 * בקובץ משלו, בלי ייבוא בזמן ריצה: המסך (components/order-hash-checks.tsx) טוען רק אותו, ולא את hash-guard / hashavshevet —
 * כך הדפדפן לא מקבל עוד קובץ משותף (_test/build/no-dsn.test.mjs, עד 130 קבצים). הכלל עצמו נשאר אחד: order-hash-checks.ts מייצא אותו
 */
export const blocksSave = (c: { noCode: boolean; longName: unknown; price: unknown }): boolean => c.noCode || Boolean(c.longName) || Boolean(c.price);
