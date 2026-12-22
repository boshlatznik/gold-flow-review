/**
 * קובץ ההזמנה של הלקוח, לפתיחה מכל שלב של הפקע (הבעלים 16.12.2026, שלב 1 של "שמירת PDF הזמנות לקוח בשרת המפעל").
 *
 * עד עכשיו הקובץ נשמר ואף מסך לא החזיר אותו: גרירה למסך פתיחת ההזמנה → order_files (לפי מספר ההזמנה), והזמנה מהמייל → mail_files
 * של ההודעה, שנראתה רק במסך האישורים. כאן אין טבלה חדשה ואין מיגרציה: הקישור נגזר ממה שכבר נשמר.
 *   • order_files: order_no = מספר ההזמנה של הלקוח, או הקוד הפנימי כשאין מספר (orders.ts כותב `orderNo || issued.code`).
 *   • מייל: הצעת new_order שאושרה ותוצאתה "נפתחה הזמנה <קוד>" (orders.ts, בכל פתיחה מהצעה) → ההודעה → קובצי PDF / תמונה שלה,
 *     בלי לוגו / חתימה ובלי גרפיקה (אותו כלל של order-files.ts).
 * פקע → ההזמנה שלה, וגם ההזמנות של הפריטים בפקע מאוחדת (wo_parts). מנהל בלבד: בהזמנה יש מחירים.
 * מזהה קובץ: "u:<order_files.id>" או "m:<mail_files.id>". קריאה בלבד: שום דבר לא נכתב.
 */
import type { Sql } from "@/lib/db";
import { GRAPHIC_BYTES, isPdfFile, logoImage } from "@/lib/mes/mail/order-files";

export type OrderDoc = { id: string; name: string; mime: string; size: number; source: "upload" | "mail"; at: string };
export type OrderRef = { woId?: string; orderId?: string; orderCode?: string };

const RESULT_PREFIX = "נפתחה הזמנה ";

/** הקודים הפנימיים ומספרי ההזמנה של מה שנשאל: פקע (כולל פריטי איחוד), שורת הזמנה, או קוד הזמנה */
async function ordersOf(sql: Sql, plantId: string, ref: OrderRef): Promise<{ codes: string[]; nos: string[] }> {
  const rows = ref.woId
    ? await sql<{ code: string | null; no: string | null }>`
        select o.order_code as code, o.order_no as no from orders o
        where o.plant_id = ${plantId}
          and (o.id in (select w.order_id from work_orders w where w.id = ${ref.woId} and w.plant_id = ${plantId})
               or o.id in (select p.order_id from wo_parts p where p.parent_wo_id = ${ref.woId} and p.plant_id = ${plantId}))
      `
    : ref.orderId
      ? await sql<{ code: string | null; no: string | null }>`select order_code as code, order_no as no from orders where id = ${ref.orderId} and plant_id = ${plantId}`
      : ref.orderCode
        ? await sql<{ code: string | null; no: string | null }>`select order_code as code, order_no as no from orders where order_code = ${ref.orderCode} and plant_id = ${plantId}`
        : [];
  const codes = [...new Set(rows.map((r) => (r.code ?? "").trim()).filter(Boolean))];
  const nos = [...new Set(rows.map((r) => (r.no ?? "").trim()).filter(Boolean))];
  return { codes, nos };
}

/** קובץ ממייל שהוא קובץ הזמנה: PDF, או תמונה שאינה לוגו / חתימה; לא גרפיקה גדולה */
export function orderLikeMailFile(f: { name: string; mime: string; size: number }): boolean {
  if (f.size > GRAPHIC_BYTES) return false;
  if (isPdfFile(f)) return true;
  return /^image\//i.test(f.mime) && !logoImage(f);
}

/** קובצי ההזמנה של פקע / הזמנה, החדש ראשון */
export async function listOrderDocs(sql: Sql, plantId: string, ref: OrderRef): Promise<OrderDoc[]> {
  const { codes, nos } = await ordersOf(sql, plantId, ref);
  if (codes.length === 0) return [];
  const keys = [...new Set([...nos, ...codes])];
  const uploads = await sql<{ id: string; file_name: string; mime: string; bytes: number; at: string }>`
    select id, file_name, mime, (length(data) * 3 / 4)::int as bytes, created_at::text as at
    from order_files where plant_id = ${plantId} and order_no = any(${keys})
  `;
  const results = codes.flatMap((c) => [RESULT_PREFIX + c, RESULT_PREFIX + c + " ·%"]);
  const mail = await sql<{ id: string; name: string; mime: string; size: number; at: string }>`
    select f.id, f.name, f.mime, f.size, f.created_at::text as at
    from mail_files f
    where f.plant_id = ${plantId}
      and f.message_id in (
        select p.message_id from mail_proposals p
        where p.plant_id = ${plantId} and p.kind = 'new_order' and p.status = 'approved' and p.result like any(${results})
      )
  `;
  const seen = new Set<string>();
  const docs: OrderDoc[] = [];
  for (const u of uploads) docs.push({ id: `u:${u.id}`, name: u.file_name, mime: u.mime, size: Number(u.bytes), source: "upload", at: u.at });
  for (const m of mail) {
    const f = { name: m.name, mime: m.mime, size: Number(m.size) };
    if (!orderLikeMailFile(f)) continue;
    // אותו קובץ בכמה עותקים של המייל (העברה, תשובה): פעם אחת
    const key = `${m.name}:${m.size}`;
    if (seen.has(key)) continue;
    seen.add(key);
    docs.push({ id: `m:${m.id}`, ...f, source: "mail", at: m.at });
  }
  return docs.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** הקובץ עצמו, רק אם הוא של המפעל ונמצא ברשימה של אותה פקע / הזמנה. null — לא נמצא */
export async function readOrderDoc(sql: Sql, plantId: string, ref: OrderRef, id: string): Promise<{ name: string; mime: string; bytes: Buffer } | null> {
  const docs = await listOrderDocs(sql, plantId, ref);
  const doc = docs.find((d) => d.id === id);
  if (!doc) return null;
  if (doc.source === "upload") {
    const row = (await sql<{ data: string }>`select data from order_files where id = ${id.slice(2)} and plant_id = ${plantId}`)[0];
    if (!row) return null;
    // order_files.data: base64 בלי קידומת data: (read-file.ts). זו לא עמודת mail_files
    const b64 = row.data.startsWith("data:") ? row.data.slice(row.data.indexOf(",") + 1) : row.data;
    return { name: doc.name, mime: doc.mime, bytes: Buffer.from(b64, "base64") };
  }
  const row = (await sql<{ data: string }>`select data from mail_files where id = ${id.slice(2)} and plant_id = ${plantId}`)[0];
  if (!row) return null;
  const { loadMailFile } = await import("@/lib/mes/files/mail-file-store.server");
  const bytes = await loadMailFile(row.data);
  return bytes ? { name: doc.name, mime: doc.mime, bytes } : null;
}
