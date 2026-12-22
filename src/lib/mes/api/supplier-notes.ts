/**
 * תעודות משלוח אצל ספק חיצוני (בעלים 10.11).
 * • הספק סורק את השלטים שהוא הדפיס (api/ship-scan, אותה טיוטה לכל הזמנה), ולוחץ "סיימתי, שלח למשרד" (sendScanToOffice).
 *   הטיוטה ננעלת עד "החזרה לעריכה" (reopenScanDraft). למשרד נפתחת משימה, ואחרי 30 דקות בלי אישור — תזכורת (remindSupplierNotes, מהפעמון).
 * • המשרד מאשר כמו כל טיוטת סריקה (issueDelivery → confirmScanCore), ומקור + העתק יוצאים במדפסת השילוט של הספק (partnerNotePrinter).
 *   "הודפסה" נרשם רק כשהמחשב של הספק מדווח שהמקור יצא (print-agent.server result → logPartnerPrint).
 * • חתימה: סריקת ה־QR שבתעודה פותחת אצל הספק חתימה באצבע, קובץ חתום, או "נחתם פיזית" (supplierSign*).
 * לא עושה: לא מנפיק בלי המשרד, לא נוגע במספור ובחשבשבת (issueDeliveryCore).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { israelYmd } from "@/lib/mes/rules/dates";
import { MesError, obj, requireMember, requireRole, settle, str, type Member, type Result } from "./core";
import { loadDraft, loadDrafts, myScan, palletsWhere, shippedNotes, syncDraftDoc, type ScanDraft } from "./ship-scan";
import { afterSigned } from "./delivery";
import { addressOneLine } from "@/lib/mes/rules/delivery-pack";
export { partnerNotePrinter } from "@/lib/mes/partner-printer";

/** כמה זמן תעודה של ספק מחכה לאישור לפני תזכורת (בעלים 10.11) */
export const REMIND_MINUTES = 30;
const MAX_PNG = 400_000;
const MAX_FILE = 6_000_000;

async function requirePartner(userId: string): Promise<Member & { partnerId: string; partnerName: string }> {
  const member = await requireMember(userId, { partner: true });
  if (!member.partnerId) throw new MesError("הפעולה הזו לספקים חיצוניים");
  return member as Member & { partnerId: string; partnerName: string };
}

/** "סיימתי, שלח למשרד": הטיוטה ננעלת, ולמשרד נפתחת משימה */
export const sendScanToOffice = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ scanId: str(obj(input).scanId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ScanDraft[]>> => {
    return settle(async () => {
      const member = await requirePartner(context.userId);
      const sql = await getSql();
      const scan = await myScan(sql, member, data.scanId);
      if (!scan) throw new MesError("אין משטחים בטיוטה");
      let draft = await loadDraft(sql, member, scan.id);
      if (!draft || draft.pallets.length === 0) throw new MesError("אין משטחים בטיוטה");
      if (!draft.docId) {
        await syncDraftDoc(member, draft.id);
        draft = (await loadDraft(sql, member, scan.id))!;
      }
      // כל משטח עדיין בממתין ולא יצא: אחרת המשרד יקבל טיוטה שאי אפשר לאשר
      const rows = await palletsWhere(sql, member.plantId, { ids: draft.pallets.map((p) => p.woId) });
      const shipped = await shippedNotes(sql, rows.map((r) => r.id));
      for (const r of rows) {
        if (r.active_center !== "ship") throw new MesError(`פקע ${r.wo_no} כבר לא בממתין למשלוח: הסירו אותו מהטיוטה`);
        if (shipped.get(r.id)) throw new MesError(`פקע ${r.wo_no} כבר יצא בתעודה ${docLabel(shipped.get(r.id)!)}: הסירו אותו מהטיוטה`);
      }
      const day = israelYmd();
      const d = draft;
      await withTransaction(async (tx) => {
        const open = (await tx<{ sent: boolean }>`select sent_at is not null as sent from ship_scans where id = ${d.id} and plant_id = ${member.plantId} for update`)[0];
        if (!open) throw new MesError("הטיוטה כבר נסגרה במשרד");
        if (open.sent) return;
        const taskId = crypto.randomUUID();
        await tx`
          insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, created_by_name)
          values (${taskId}, ${member.plantId}, ${`תעודה מספק לאישור: ${docLabel(d.docNo)} · ${d.customer}`},
                  ${`${member.partnerName} סרק ${d.totals.pallets.toLocaleString("he-IL")} משטחים (${d.totals.qty.toLocaleString("he-IL")} יח׳) ושלח למשרד. מאשרים במשלוחים, בתעודה ${docLabel(d.docNo)}: מקור + העתק יוצאים במדפסת של הספק.`},
                  'todo', 'high', 'admin', ${day}::date, ${day}::date, ${member.displayName})
        `;
        await tx`update ship_scans set sent_at = now(), reminded_at = null, task_id = ${taskId} where id = ${d.id} and plant_id = ${member.plantId}`;
        await tx`update deliveries set partner_id = ${member.partnerId} where id = ${d.docId} and plant_id = ${member.plantId} and status = 'draft'`;
        await tx`
          insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
          values (${crypto.randomUUID()}, ${member.plantId}, ${d.docId}, 'note', ${`נשלחה למשרד לאישור מ${member.partnerName}, ${d.totals.pallets} משטחים`}, ${member.displayName})
        `;
      });
      return loadDrafts(sql, member);
    });
  });

/** החזרה לעריכה: רק לפני שהמשרד אישר. המשימה במשרד נסגרת */
export const reopenScanDraft = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ scanId: str(obj(input).scanId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ScanDraft[]>> => {
    return settle(async () => {
      const member = await requirePartner(context.userId);
      const sql = await getSql();
      const scan = await myScan(sql, member, data.scanId);
      if (!scan) throw new MesError("המשרד כבר אישר את התעודה");
      await withTransaction(async (tx) => {
        const open = (await tx<{ task_id: string; delivery_id: string | null }>`select task_id, delivery_id from ship_scans where id = ${scan.id} and plant_id = ${member.plantId} for update`)[0];
        if (!open) throw new MesError("המשרד כבר אישר את התעודה");
        await tx`update ship_scans set sent_at = null, reminded_at = null, task_id = '' where id = ${scan.id} and plant_id = ${member.plantId}`;
        if (open.task_id) await tx`update tasks set status = 'done', done_at = now(), updated_at = now() where id = ${open.task_id} and plant_id = ${member.plantId} and status <> 'done'`;
        if (open.delivery_id) {
          await tx`
            insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
            values (${crypto.randomUUID()}, ${member.plantId}, ${open.delivery_id}, 'note', ${`${member.partnerName} החזיר את הטיוטה לעריכה`}, ${member.displayName})
          `;
        }
      });
      return loadDrafts(sql, member);
    });
  });

export type SupplierNote = {
  id: string;
  docNo: string;
  customer: string;
  date: string;
  /** מה הספק רואה: אושרה והודפסה / ממתינה למדפסת / ההדפסה נכשלה / בוטלה, לא לשלוח / נחתמה */
  state: "printed" | "waiting" | "failed" | "issued" | "cancelled" | "signed";
  signedBy: string;
};

/** התעודות של הספק מ־14 הימים האחרונים */
export const mySupplierNotes = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<SupplierNote[]>> => {
    return settle(async () => {
      const member = await requirePartner(context.userId);
      const sql = await getSql();
      const rows = await sql<{ id: string; doc_no: string; customer: string; doc_date: string | null; status: string; pod_name: string; pod_signer: string; printed: boolean; waiting: boolean; failed: boolean }>`
        select d.id, d.doc_no, d.customer, d.doc_date::text as doc_date, d.status, d.pod_name, d.pod_signer,
               exists (select 1 from delivery_events e where e.delivery_id = d.id and e.action = 'print') as printed,
               exists (select 1 from print_jobs j where j.pallet_id = d.id and j.status in ('queued', 'printing')) as waiting,
               exists (select 1 from print_jobs j where j.pallet_id = d.id and j.status = 'failed') as failed
        from deliveries d
        where d.plant_id = ${member.plantId} and d.partner_id = ${member.partnerId} and d.status <> 'draft'
          and coalesce(d.issued_at, d.created_at) > now() - interval '14 days'
        order by coalesce(d.issued_at, d.created_at) desc
        limit 60
      `;
      return rows.map((r) => ({
        id: r.id,
        docNo: docLabel(r.doc_no),
        customer: r.customer,
        date: r.doc_date ?? "",
        state: r.status === "cancelled" ? "cancelled" : r.status === "shipped" ? "signed" : r.waiting ? "waiting" : r.printed ? "printed" : r.failed ? "failed" : "issued",
        signedBy: r.pod_signer || r.pod_name,
      }));
    });
  });

export type SupplierNoteView = { id: string; docNo: string; customer: string; address: string; date: string; status: string; signedBy: string; lines: { item: string; description: string; qty: number }[] };

/** תעודה אחת של הספק, לחתימה. תעודה של מישהו אחר — "לא נמצאה" */
async function partnerNote(sql: Sql, member: Member, id: string) {
  return (
    await sql<{ id: string; doc_no: string; customer: string; ship_address: string; doc_date: string | null; status: string; pod_name: string; pod_signer: string }>`
      select id, doc_no, customer, ship_address, doc_date::text as doc_date, status, pod_name, pod_signer
      from deliveries where id = ${id} and plant_id = ${member.plantId} and partner_id = ${member.partnerId ?? ""} and partner_id <> ''
    `
  )[0];
}

export const supplierNoteView = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<SupplierNoteView>> => {
    return settle(async () => {
      const member = await requirePartner(context.userId);
      const sql = await getSql();
      const doc = await partnerNote(sql, member, id);
      if (!doc) throw new MesError("התעודה לא נמצאה");
      const lines = await sql<{ item_code: string; description: string; qty: number }>`select item_code, description, qty from delivery_lines where delivery_id = ${id} and delivery_id in (select id from deliveries where plant_id = ${member.plantId}) order by item_code`;
      return {
        id: doc.id,
        docNo: docLabel(doc.doc_no),
        customer: doc.customer,
        address: addressOneLine(doc.ship_address),
        date: doc.doc_date ?? "",
        status: doc.status,
        signedBy: doc.pod_signer || doc.pod_name,
        lines: lines.map((l) => ({ item: l.item_code, description: l.description, qty: Number(l.qty) })),
      };
    });
  });

type SignedHow = { kind: "finger"; signer: string; png: string } | { kind: "file"; name: string; mime: string; data: string } | { kind: "paper"; signer: string };

/** סגירת התעודה כחתומה אצל הספק: אותה סגירה כמו אצל הנהג (afterSigned) */
async function closeSigned(member: Member & { partnerName: string }, id: string, how: SignedHow): Promise<{ docNo: string; closedJobs: string[] }> {
  const who = member.partnerName;
  // סוג לפי התוכן לקובץ שהספק מעלה (PNG / JPEG / WEBP / HEIC / PDF בלבד, עד תקרת גודל), ההעלאה ל־Blob לפני העסקה, ובכל כשל האובייקט נמחק
  const pod = await import("@/lib/mes/files/pod-store.server");
  const fileType = how.kind === "file" ? pod.checkPodUpload(how.data) : null;
  const set =
    how.kind === "finger"
      ? { name: `חתימה אצל ${who} · ${how.signer}`, mime: "image/png", data: how.png, signer: how.signer, method: "supplier", text: `נחתמה אצל ${who} ע״י ${how.signer}` }
      : how.kind === "file"
        ? { name: how.name || `תעודה חתומה · ${who}`, mime: fileType!.mime, data: how.data, signer: "", method: "supplier_file", text: `${who} העלה תעודה חתומה (${how.name || "קובץ"})` }
        : { name: `נחתם פיזית · ${who}${how.signer ? ` · ${how.signer}` : ""}`, mime: "", data: "", signer: how.signer, method: "paper", text: `${who} סימן שהתעודה נחתמה פיזית${how.signer ? ` ע״י ${how.signer}` : ""}. המקור החתום על הנייר` };
  const podData = await pod.storePod(member.plantId, id, set.data);
  try {
    return await withTransaction(async (sql) => {
      const doc = (await sql<{ id: string; doc_no: string }>`
        update deliveries
        set pod_name = ${set.name}, pod_mime = ${set.mime}, pod_data = ${podData}, pod_signer = ${set.signer}, pod_signed_at = now(), pod_method = ${set.method},
            status = 'shipped', shipped_at = now(), shipped_by_name = ${member.displayName}
        where id = ${id} and plant_id = ${member.plantId} and partner_id = ${member.partnerId ?? ""} and partner_id <> '' and status = 'issued' and pod_name = ''
        returning id, doc_no
      `)[0];
      if (!doc) {
        const cur = await partnerNote(sql, member, id);
        if (!cur) throw new MesError("התעודה לא נמצאה");
        if (cur.status === "cancelled") throw new MesError("התעודה בוטלה: לא שולחים את הסחורה איתה");
        if (cur.status === "draft") throw new MesError("המשרד עוד לא אישר את התעודה");
        throw new MesError(`התעודה כבר נחתמה (${cur.pod_signer || cur.pod_name})`);
      }
      await sql`
        insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
        values (${crypto.randomUUID()}, ${member.plantId}, ${doc.id}, 'ship', ${set.text}, ${member.displayName})
      `;
      const closed = await afterSigned(member.plantId, member.userId, doc, `נחתמה אצל ${who}`, sql);
      await sql`update deliveries set pod_closed_wos = ${JSON.stringify(closed.ids)}::jsonb where id = ${doc.id}`;
      return { docNo: docLabel(doc.doc_no), closedJobs: closed.woNos };
    });
  } catch (e) {
    await pod.discardPod([podData]);
    throw e;
  }
}

export const supplierSign = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), signer: str(o.signer, 120), png: str(o.png, MAX_PNG + 1) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ docNo: string; closedJobs: string[] }>> => {
    return settle(async () => {
      const member = await requirePartner(context.userId);
      if (!data.signer) throw new MesError("כותבים את השם של מי שחותם");
      if (!data.png || data.png.length > MAX_PNG || !/^[A-Za-z0-9+/=]+$/.test(data.png)) throw new MesError("צריך לחתום באצבע");
      return closeSigned(member, data.id, { kind: "finger", signer: data.signer, png: data.png });
    });
  });

export const supplierSignFile = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), name: str(o.name, 180), mime: str(o.mime, 80), data: str(o.data, MAX_FILE + 1) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ docNo: string; closedJobs: string[] }>> => {
    return settle(async () => {
      const member = await requirePartner(context.userId);
      if (!data.data) throw new MesError("בוחרים צילום או PDF של התעודה החתומה");
      if (data.data.length > MAX_FILE) throw new MesError("הקובץ גדול מדי (עד כ־4.5MB). צלמו שוב או שמרו PDF קטן יותר");
      if (data.mime && !/^(image\/|application\/pdf)/.test(data.mime)) throw new MesError("אפשר להעלות תמונה או PDF בלבד");
      return closeSigned(member, data.id, { kind: "file", name: data.name, mime: data.mime, data: data.data });
    });
  });

export const supplierSignPaper = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), signer: str(o.signer, 120) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ docNo: string; closedJobs: string[] }>> => {
    return settle(async () => {
      const member = await requirePartner(context.userId);
      return closeSigned(member, data.id, { kind: "paper", signer: data.signer });
    });
  });

export type SupplierPending = { deliveryId: string; docNo: string; customer: string; partner: string; sentAt: string; pallets: number; late: boolean };

/** במשרד: טיוטות של ספקים שנשלחו ומחכות לאישור */
export const supplierPending = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<SupplierPending[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const rows = await sql<{ delivery_id: string; doc_no: string; customer: string; partner: string; sent_at: string; pallets: number; late: boolean }>`
        select s.delivery_id, d.doc_no, s.customer, coalesce(p.name, 'ספק') as partner, s.sent_at::text as sent_at,
               (select count(*)::int from ship_scan_pallets x where x.scan_id = s.id) as pallets,
               s.sent_at < now() - make_interval(mins => ${REMIND_MINUTES}) as late
        from ship_scans s
        join deliveries d on d.id = s.delivery_id and d.status = 'draft'
        left join partners p on p.id = s.partner_id
        where s.plant_id = ${member.plantId} and s.sent_at is not null
        order by s.sent_at
      `;
      return rows.map((r) => ({ deliveryId: r.delivery_id, docNo: docLabel(r.doc_no), customer: r.customer, partner: r.partner, sentAt: r.sent_at, pallets: Number(r.pallets), late: Boolean(r.late) }));
    });
  });

/**
 * תזכורת אחרי 30 דקות בלי אישור (בעלים 10.11): משימה שנייה, פעם אחת לכל שליחה. רץ מהפעמון (tasks.taskBadge),
 * כמו בדיקת המשאיות השקטות — בלי שעון נוסף בשרת
 */
export async function remindSupplierNotes(sql: Sql, plantId: string): Promise<number> {
  const due = await sql<{ id: string; delivery_id: string | null; customer: string; partner: string }>`
    update ship_scans s set reminded_at = now()
    from partners p
    where s.plant_id = ${plantId} and s.sent_at is not null and s.reminded_at is null
      and s.sent_at < now() - make_interval(mins => ${REMIND_MINUTES}) and p.id = s.partner_id
    returning s.id, s.delivery_id, s.customer, p.name as partner
  `;
  if (!due.length) return 0;
  const day = israelYmd();
  for (const r of due) {
    const doc = r.delivery_id ? (await sql<{ doc_no: string; status: string }>`select doc_no, status from deliveries where id = ${r.delivery_id}`)[0] : undefined;
    if (!doc || doc.status !== "draft") continue;
    await sql`
      insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, created_by_name)
      values (${crypto.randomUUID()}, ${plantId}, ${`תזכורת: ${r.partner} מחכה לאישור ${docLabel(doc.doc_no)} · ${r.customer}`},
              ${`נשלחה למשרד לפני יותר מ־${REMIND_MINUTES} דקות. הסחורה מחכה אצל הספק עד שהתעודה מאושרת ומודפסת אצלו.`},
              'todo', 'high', 'admin', ${day}::date, ${day}::date, 'GOLD FLOW')
    `;
  }
  return due.length;
}

/**
 * דיווח מהמחשב של הספק על עבודת הדפסה של תעודה (print-agent.server result). המקור יצא — "הודפסה" נרשם, ומעכשיו הדפסה חוזרת היא העתק.
 * עבודה שנכשלה: רישום, ומשימה למשרד לשלוח שוב (ניהול ← מדפסות)
 */
export async function logPartnerPrint(jobId: string, ok: boolean, error: string): Promise<void> {
  const sql = await getSql();
  const job = (await sql<{ delivery_id: string; plant_id: string; detail: string; partner: string; doc_no: string }>`
    select d.id as delivery_id, d.plant_id, j.detail, coalesce(p.name, 'ספק') as partner, d.doc_no
    from print_jobs j join deliveries d on d.id = j.pallet_id and d.plant_id = j.plant_id and d.partner_id <> ''
    join printers pr on pr.id = j.printer_id and pr.partner_id = d.partner_id
    left join partners p on p.id = d.partner_id
    where j.id = ${jobId}
  `)[0];
  if (!job) return;
  const original = job.detail.includes("מקור");
  if (ok) {
    await sql`
      insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
      values (${crypto.randomUUID()}, ${job.plant_id}, ${job.delivery_id}, ${original ? "print" : "note"}, ${`הודפסה אצל ${job.partner} · ${job.detail}`}, ${job.partner})
    `;
    return;
  }
  await sql`
    insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
    values (${crypto.randomUUID()}, ${job.plant_id}, ${job.delivery_id}, 'note', ${`ההדפסה אצל ${job.partner} נכשלה: ${error || "בלי פירוט"} · ${job.detail}`}, ${job.partner})
  `;
  const day = israelYmd();
  await sql`
    insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, created_by_name)
    values (${crypto.randomUUID()}, ${job.plant_id}, ${`ההדפסה נכשלה אצל ${job.partner}: ${docLabel(job.doc_no)}`},
            ${`${job.detail}. ${error || ""} שולחים שוב מניהול ← מדפסות (עבודות שממתינות), או מדפיסים שוב מהתעודה.`},
            'todo', 'high', 'admin', ${day}::date, ${day}::date, 'GOLD FLOW')
  `;
}
