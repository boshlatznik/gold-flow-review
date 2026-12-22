/**
 * חתימה אחת על כמה תעודות, בטלפון של מנהל המחסן (בעלים 12.11.2026: "מנהל המחסן סורק מספר תעודות משלוח (סורק את הברקוד שלהם)
 * לצורך חתימה במסך הטלפון שלו. חתימה עוברת למסך התעודות החתומות עבור כל תעודה (חתימה אחת מרוכזת)").
 * מסך: /ship-sign. אותה סגירה כמו בנהג, בקישור ובמשרד: חתימה, "נשלחה", שורה בהיסטוריה, תנועה בפקע וסגירה של מה שיצא כולו (afterSigned).
 * הכל או כלום: הלקוח חותם על הרשימה שהוא רואה. תעודה שהשתנתה בינתיים (בוטלה, נחתמה) עוצרת את כולן, והמסך אומר איזו.
 * מי: מנהל אדמיניסטרציה או ייצור (= מנהל המחסן, כמו סריקת משטחים), והבעלים תמיד. עובד בתחנה לא סוגר תעודות.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { readSignCode } from "@/lib/mes/rules/sign-code";
import { MAX_SIGN_NOTES, noteSignProblem, sharedSignNote, signListProblem, type SignNote } from "@/lib/mes/rules/sign-many";
import { canSignNotes } from "@/lib/mes/rules/roles";
import { afterSigned } from "./delivery";
import { MesError, obj, requireMember, settle, str, type Member, type Result } from "./core";
import { addressOneLine } from "@/lib/mes/rules/delivery-pack";

export const MAX_PNG = 400_000;

/** מה שנסרק (הכתובת שב־QR או הקוד) או הוקלד (M00123, 123, M00123/26): מזהה התעודה במפעל. "" = לא נמצאה */
export async function findNoteId(sql: Sql, plantId: string, query: string): Promise<string> {
  const code = readSignCode(query);
  if (code) return (await sql<{ id: string }>`select id from deliveries where plant_id = ${plantId} and sign_code = ${code}`)[0]?.id ?? "";
  const m = /^([MP])?0*(\d{1,6})(?:\/(\d{2}))?$/i.exec(query.trim());
  if (!m) return "";
  const year = m[3] ?? String(new Date().getFullYear()).slice(2);
  const docNo = `${year}/${(m[1] ?? "M").toUpperCase()}${m[2]!.padStart(5, "0")}`;
  return (await sql<{ id: string }>`select id from deliveries where plant_id = ${plantId} and doc_no = ${docNo}`)[0]?.id ?? "";
}

export type SignListNote = SignNote & {
  id: string;
  address: string;
  lines: { item: string; description: string; qty: number }[];
  /** למה לא נכנסת לרשימה. "" = אפשר לחתום */
  problem: string;
};

export function requireSigner(member: Member) {
  if (!canSignNotes(member, member.machines)) throw new MesError("חתימה על תעודות — למנהל המחסן (אדמיניסטרציה / ייצור) או לעובד בתחנת ממתין למשלוח");
}

/** התעודה שנסרקה, כמו שהיא עכשיו: לקוח, כתובת, שורות בלי מחירים, ומה עוצר אותה. לא משנה כלום */
export const noteToSign = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ query: str(obj(input).query, 200) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<SignListNote>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireSigner(member);
      const sql = await getSql();
      const id = await findNoteId(sql, member.plantId, data.query);
      if (!id) throw new MesError("התעודה לא נמצאה. סורקים את ה־QR שבתחתית התעודה, או מקלידים את המספר");
      const d = (await sql<{ doc_no: string; customer: string; status: string; pod_signer: string; pod_name: string; ship_address: string }>`
        select doc_no, customer, status, pod_signer, pod_name, ship_address from deliveries where id = ${id} and plant_id = ${member.plantId}
      `)[0];
      if (!d) throw new MesError("התעודה לא נמצאה. סורקים את ה־QR שבתחתית התעודה, או מקלידים את המספר");
      const lines = await sql<{ item_code: string; description: string; qty: number }>`
        select item_code, description, qty from delivery_lines where delivery_id = ${id} order by item_code
      `;
      const note: SignNote = { docNo: docLabel(d.doc_no), customer: d.customer, status: d.status, signedBy: d.pod_signer || d.pod_name };
      return { ...note, id, address: addressOneLine(d.ship_address), lines: lines.map((l) => ({ item: l.item_code, description: l.description, qty: Number(l.qty) })), problem: noteSignProblem(note) };
    });
  });

/**
 * החתימה עצמה: אותה חתימה נשמרת בכל תעודה, וכל אחת נסגרת כמו חתימה בודדת.
 * התעודות ננעלות לפני הבדיקה, כך שביטול או חתימה אחרת באותו רגע לא עוברים ביניהן.
 */
export const signNotesTogether = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      ids: Array.isArray(o.ids) ? [...new Set(o.ids.slice(0, MAX_SIGN_NOTES + 1).map((v) => str(v, 80)).filter(Boolean))] : [],
      signer: str(o.signer, 120),
      png: str(o.png, MAX_PNG + 1),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ signed: string[]; closedJobs: string[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      return (await import("@/lib/mes/sign-many.server")).signNotesCore(member, data);
    });
  });

