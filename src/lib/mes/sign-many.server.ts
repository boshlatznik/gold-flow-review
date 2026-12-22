/**
 * One signature on several notes (owner 12.11), the core: the warehouse phone screen (/ship-sign → api/sign-many.ts signNotesTogether) and the one
 * app's queue (/api/app/action notes.sign). Server only, so none of it reaches the browser; the server function loads it inside its handler.
 */
import { withTransaction } from "@/lib/db";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { MAX_SIGN_NOTES, sharedSignNote, signListProblem } from "@/lib/mes/rules/sign-many";
import { afterSigned } from "@/lib/mes/api/delivery";
import { MesError, type Member } from "@/lib/mes/api/core";
import { MAX_PNG, requireSigner } from "@/lib/mes/api/sign-many";

export async function signNotesCore(member: Member, data: { ids: string[]; signer: string; png: string }): Promise<{ signed: string[]; closedJobs: string[] }> {
  requireSigner(member);
  if (!data.signer) throw new MesError("כותבים את השם המלא של מי שמקבל");
  if (!data.png || data.png.length > MAX_PNG || !/^[A-Za-z0-9+/=]+$/.test(data.png)) throw new MesError("צריך לחתום באצבע");
  if (data.ids.length === 0) throw new MesError("סורקים לפחות תעודה אחת");
  if (data.ids.length > MAX_SIGN_NOTES) throw new MesError(`עד ${MAX_SIGN_NOTES} תעודות בחתימה אחת`);
  // החתימה נשמרת ב־Blob לפני העסקה, אובייקט לכל תעודה (בלי שיתוף: ניקוי של אחת לא מוחק הוכחה של אחרת); בעסקה נכתבת רק ההפניה. כשל בעסקה: האובייקטים נמחקים
  const pod = await import("@/lib/mes/files/pod-store.server");
  const refs = new Map<string, string>();
  for (const id of new Set(data.ids)) refs.set(id, await pod.storePod(member.plantId, id, data.png));
  try {
  return await withTransaction(async (sql) => {
    const rows = await sql<{ id: string; doc_no: string; customer: string; status: string; pod_signer: string; pod_name: string }>`
      select id, doc_no, customer, status, pod_signer, pod_name from deliveries
      where plant_id = ${member.plantId} and id = any(${data.ids}::text[]) order by id for update
    `;
    if (rows.length !== data.ids.length) throw new MesError("אחת התעודות כבר לא נמצאה. מרעננים את הרשימה וסורקים שוב");
    // בסדר שבו נסרקו, כדי שההודעה תדבר על הלקוח של התעודה הראשונה
    const byId = new Map(rows.map((r) => [r.id, r]));
    const list = data.ids.map((id) => byId.get(id)!);
    const problem = signListProblem(list.map((r) => ({ docNo: docLabel(r.doc_no), customer: r.customer, status: r.status, signedBy: r.pod_signer || r.pod_name })));
    if (problem) throw new MesError(`${problem}. לא נחתמה אף תעודה`);
    const labels = list.map((r) => docLabel(r.doc_no));
    const closedJobs: string[] = [];
    for (const r of list) {
      const label = docLabel(r.doc_no);
      const done = await sql<{ id: string; doc_no: string }>`
        update deliveries
        set pod_name = ${`חתימה בטלפון המחסן · ${data.signer}`}, pod_mime = 'image/png', pod_data = ${refs.get(r.id) ?? data.png}, pod_signer = ${data.signer}, pod_signed_at = now(),
            pod_method = 'warehouse', pod_device_id = null, pod_gaps = '[]'::jsonb,
            status = 'shipped', shipped_at = now(), shipped_by_name = ${member.displayName}
        where id = ${r.id} and status = 'issued' and pod_name = ''
        returning id, doc_no
      `;
      if (!done[0]) throw new MesError(`${label} השתנתה בזמן החתימה. לא נחתמה אף תעודה`);
      await sql`
        insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
        values (${crypto.randomUUID()}, ${member.plantId}, ${r.id}, 'ship', ${`נחתמה בטלפון המחסן ע״י ${data.signer}${sharedSignNote(labels, label)}`.slice(0, 500)}, ${member.displayName})
      `;
      const closed = await afterSigned(member.plantId, member.userId, done[0], "נחתמה בטלפון המחסן", sql);
      await sql`update deliveries set pod_closed_wos = ${JSON.stringify(closed.ids)}::jsonb where id = ${r.id}`;
      closedJobs.push(...closed.woNos);
    }
    return { signed: labels, closedJobs: [...new Set(closedJobs)] };
  });
  } catch (e) {
    await pod.discardPod([...refs.values()]);
    throw e;
  }
}
