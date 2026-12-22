/**
 * קליטת תעודות חתומות מ־PDF (הבעלים 7.12, rules/signed-import.ts): השרת רק מוצא את התעודות לפי הקודים והמספרים שזוהו בדפדפן,
 * ולפי מספר שהוקלד ביד. הקליטה עצמה היא receiveSignedNote הקיים (api/delivery.ts), תעודה אחר תעודה: אותו שינוי סטטוס,
 * אותו לוג, אותו אחסון קבצים ואותה נעילה של תעודה חתומה. שום דבר לא נכתב כאן, ושום דבר לא נשלח לחשבשבת.
 * מי: אדמיניסטרציה והבעלים.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { readSignCode } from "@/lib/mes/rules/sign-code";
import type { FoundNote, Lookup } from "@/lib/mes/rules/signed-import";
import { findNoteId } from "./sign-many";
import { obj, requireMember, requireRole, settle, str, type Result } from "./core";

type Row = { id: string; doc_no: string; customer: string; status: string; kind: string | null; pod_name: string; sign_code: string | null };

const toNote = (r: Row): FoundNote => ({
  id: r.id,
  docNo: r.doc_no,
  customer: r.customer,
  status: r.status,
  // רשומת H<פקע> (התאמה מול חשבשבת) וחיוב בלי תעודה אינם תעודה ללקוח
  kind: r.doc_no.startsWith("H") ? "record" : r.kind || "note",
  signed: Boolean(r.pod_name),
  signCode: r.sign_code ?? "",
});

const list = (v: unknown, max: number) => (Array.isArray(v) ? v.map((x) => str(x, 40)).filter(Boolean).slice(0, max) : []);

export const signedImportLookup = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { codes: list(o.codes, 200).map(readSignCode).filter(Boolean), docNos: list(o.docNos, 200).filter((d) => /^\d{2}\/[MP]\d{5}$/.test(d)) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<Lookup>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const rows = await sql<Row>`
        select id, doc_no, customer, status, kind, pod_name, sign_code from deliveries
        where plant_id = ${member.plantId}
          and (sign_code in (select jsonb_array_elements_text(${JSON.stringify(data.codes)}::jsonb))
            or doc_no in (select jsonb_array_elements_text(${JSON.stringify(data.docNos)}::jsonb)))
      `;
      const mine = new Set(rows.map((r) => r.sign_code).filter(Boolean));
      const missing = data.codes.filter((c) => !mine.has(c));
      // קוד של מפעל אחר: אומרים רק שהוא לא שלנו, בלי שום פרט של התעודה
      const other = missing.length
        ? await sql<{ sign_code: string }>`
            select sign_code from deliveries where plant_id <> ${member.plantId}
              and sign_code in (select jsonb_array_elements_text(${JSON.stringify(missing)}::jsonb))
          `
        : [];
      return { notes: rows.map(toNote), otherPlant: other.map((r) => r.sign_code) };
    });
  });

/** בחירה ביד: מספר תעודה שהוקלד (M00123, M00123/26) או קוד. null = לא נמצאה במפעל */
export const signedImportFind = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ query: str(obj(input).query, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<FoundNote | null>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const id = await findNoteId(sql, member.plantId, data.query.replace(/\s+/g, ""));
      if (!id) return null;
      const rows = await sql<Row>`select id, doc_no, customer, status, kind, pod_name, sign_code from deliveries where id = ${id} and plant_id = ${member.plantId}`;
      return rows[0] ? toNote(rows[0]) : null;
    });
  });
