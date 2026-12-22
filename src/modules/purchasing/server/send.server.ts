/**
 * מודול הרכש, חלק 4: הזמנה לספק — PDF, מייל מתיבת המפעל (sendPlantMail), או סימון "נמסרה בטלפון / WhatsApp".
 * מייל יוצא רק כשכל אלה נכונים (rules/send.ts mailBlockers): מאושרת, נמצאה בחשבשבת וזהה, המתג דולק, הספק ברשימה, יש כתובת.
 * ההגדרות (מתג, ספקים, ראש המסמך) — בעלים בלבד. הכתובות של ספק נשמרות מהשליחה הקודמת.
 */
import type { Sql } from "@/lib/db";
import type { Member } from "@/lib/mes/api/core";
import { MesError } from "@/lib/mes/api/core";
import { sendPlantMail } from "@/lib/mes/mail/send.server";
import { mailSubject, orderMailText, poNumberText } from "@/modules/purchasing/rules/order";
import { SEND_FAILED, SENT_VIA_HE, mailBlockers, parseEmails, type SentVia } from "@/modules/purchasing/rules/send";
import { loadOrder, logOrder, type OrderView } from "@/modules/purchasing/server/orders.server";
import { poPdf } from "@/modules/purchasing/server/po-pdf.server";
import { withoutCustomer } from "@/modules/purchasing/rules/po-doc";
import { plantLocale } from "@/lib/mes/plant-locale-read";
import { escapeHtml as esc } from "@/lib/html-escape";

export type PurchaseSettings = {
  mailOn: boolean;
  /** שידור הזמנות מאושרות לחשבשבת דרך הסוכן (בעלים 20.11) — מסמך אמיתי בחשבשבת */
  hashAuto: boolean;
  mailSuppliers: string[];
  letterhead: string;
  confirmText: string;
  updatedAt: string;
  updatedBy: string;
};

const DEFAULT_CONFIRM = "נא לאשר את קבלת ההזמנה ואת מועד האספקה בהשבה למייל זה";

export async function loadSettings(sql: Sql, plantId: string): Promise<PurchaseSettings> {
  const r = (
    await sql<{ mail_on: boolean; hash_auto: boolean; mail_suppliers: string[] | string; letterhead: string; confirm_text: string; updated_at: string; updated_by_name: string }>`
      select mail_on, hash_auto, mail_suppliers, letterhead, confirm_text, updated_at::text as updated_at, updated_by_name from purchase_settings where plant_id = ${plantId}
    `
  )[0];
  if (!r) return { mailOn: false, hashAuto: false, mailSuppliers: [], letterhead: "", confirmText: DEFAULT_CONFIRM, updatedAt: "", updatedBy: "" };
  const keys = Array.isArray(r.mail_suppliers) ? r.mail_suppliers : String(r.mail_suppliers).replace(/^\{|\}$/g, "").split(",").filter(Boolean);
  return { mailOn: r.mail_on, hashAuto: Boolean(r.hash_auto), mailSuppliers: keys, letterhead: r.letterhead, confirmText: r.confirm_text || DEFAULT_CONFIRM, updatedAt: r.updated_at, updatedBy: r.updated_by_name };
}

export async function saveSettings(sql: Sql, member: Member, s: { mailOn: boolean; hashAuto?: boolean; mailSuppliers: string[]; letterhead: string; confirmText: string }) {
  await sql`
    insert into purchase_settings (plant_id, mail_on, hash_auto, mail_suppliers, letterhead, confirm_text, updated_at, updated_by_name)
    values (${member.plantId}, ${s.mailOn}, ${s.hashAuto ?? false}, ${s.mailSuppliers}, ${s.letterhead}, ${s.confirmText || DEFAULT_CONFIRM}, now(), ${member.displayName})
    on conflict (plant_id) do update set mail_on = excluded.mail_on,
      hash_auto = coalesce(${s.hashAuto ?? null}::boolean, purchase_settings.hash_auto), mail_suppliers = excluded.mail_suppliers, letterhead = excluded.letterhead,
      confirm_text = excluded.confirm_text, updated_at = now(), updated_by_name = excluded.updated_by_name
  `;
}

export async function supplierEmails(sql: Sql, plantId: string, key: string): Promise<string> {
  if (!key.trim()) return "";
  return (await sql<{ emails: string }>`select emails from purchase_suppliers where plant_id = ${plantId} and upper(supplier_key) = upper(${key.trim()})`)[0]?.emails ?? "";
}

/** מה שהמסך צריך כדי להציג את השליחה */
export async function sendState(sql: Sql, plantId: string, o: OrderView) {
  const settings = await loadSettings(sql, plantId);
  const emails = await supplierEmails(sql, plantId, o.head.supplierKey);
  return { emails, blockers: mailBlockers({ status: o.status, hashState: o.hashState, supplierKey: o.head.supplierKey }, settings, parseEmails(emails).ok) };
}

/** ה־PDF של ההזמנה (מאושרת), עם החתימה של מי שאישר */
export async function orderPdf(sql: Sql, plantId: string, o: OrderView): Promise<Uint8Array> {
  if (o.status !== "approved" || !o.number || !o.docDate) throw new MesError("PDF — רק להזמנה מאושרת");
  const settings = await loadSettings(sql, plantId);
  const signer = (
    await sql<{ display_name: string; signature_image: string }>`
      select m.display_name, m.signature_image from purchase_orders o join members m on m.user_id = o.approved_by and m.plant_id = o.plant_id
      where o.id = ${o.id} and o.plant_id = ${plantId}
    `
  )[0];
  // שם הלקוח שלנו לא יוצא לספק (CTO 29.11) — גם משורות ישנות ששמרו אותו בפרטים
  const jobs = [...new Set(o.lines.map((l) => l.jobNo.trim()).filter(Boolean))];
  const customers = jobs.length
    ? (
        await sql<{ customer: string }>`
          select distinct o.customer from orders o where o.plant_id = ${plantId} and o.customer <> ''
            and o.job_no in (select jsonb_array_elements_text(${JSON.stringify(jobs)}::jsonb))
        `
      ).map((r) => r.customer)
    : [];
  return poPdf({
    letterhead: settings.letterhead.split("\n").map((l) => l.trim()).filter(Boolean),
    numberText: poNumberText(o.number),
    docDate: o.docDate,
    supplierName: o.head.supplierName,
    supplierKey: o.head.supplierKey,
    lines: o.lines.map((l) => ({ itemKey: l.itemKey, itemName: l.itemName, details: withoutCustomer(l.details, customers), qty: l.qty, unit: l.unit, price: l.price, currency: l.currency, due: l.due ?? o.head.due })),
    note: o.head.note,
    confirmText: settings.confirmText,
    urgency: o.head.urgency,
    vatRate: (await plantLocale(plantId)).vatRate,
    signer: { name: signer?.display_name || o.approvedBy, image: signer?.signature_image ?? "" },
  });
}


/** מייל לספק עם ה־PDF. כל התנאים נבדקים כאן שוב (לא סומכים על המסך) */
export async function sendOrderMail(sql: Sql, member: Member, id: string, emailsText: string): Promise<{ to: string[] }> {
  const o = await loadOrder(sql, member.plantId, id);
  const { ok, bad } = parseEmails(emailsText);
  if (bad.length) throw new MesError(`כתובת לא תקינה: ${bad.join(", ")}`);
  const settings = await loadSettings(sql, member.plantId);
  const blockers = mailBlockers({ status: o.status, hashState: o.hashState, supplierKey: o.head.supplierKey }, settings, ok);
  if (blockers.length) throw new MesError(`לא נשלח: ${blockers.join(" · ")}`);
  const pdf = await orderPdf(sql, member.plantId, o);
  const no = poNumberText(o.number);
  const company = settings.letterhead.split("\n")[0]?.trim() || member.plantName;
  const text = orderMailText({ no, company, confirmText: settings.confirmText, urgency: o.head.urgency, sender: member.displayName });
  const html = `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:14px">${text
    .split("\n")
    .map((l) => (l ? `<p style="margin:0 0 6px">${esc(l)}</p>` : "<br>"))
    .join("")}</div>`;
  const who = { id: member.userId, name: member.displayName };
  // ניסיון שנכשל נרשם ביומן (send-failed) לפני שהשגיאה חוזרת למסך: ה־/ops מציג אותו עד שליחה חוזרת שמצליחה
  let rejected: string[];
  try {
    ({ rejected } = await sendPlantMail(member.plantId, {
      to: ok,
      subject: mailSubject(no, company, o.head.urgency),
      text,
      html,
      fromName: member.displayName,
      attachments: [{ filename: `PO-${no.replace("/", "-")}.pdf`, content: Buffer.from(pdf), contentType: "application/pdf" }],
    }));
  } catch (error) {
    const why = (error instanceof Error ? error.message : String(error)).slice(0, 300) || "שגיאה לא ידועה";
    await logOrder(sql, member.plantId, id, who, SEND_FAILED, { via: "mail", to: ok, why });
    throw new MesError(`השליחה לספק נכשלה, ההזמנה לא סומנה כנשלחה: ${why}`);
  }
  const delivered = ok.filter((a) => !rejected.includes(a));
  if (!delivered.length) {
    await logOrder(sql, member.plantId, id, who, SEND_FAILED, { via: "mail", to: ok, rejected, why: "השרת סירב לכל הכתובות" });
    throw new MesError(`השרת סירב לכל הכתובות: ${rejected.join(", ")}`);
  }
  await sql`
    update purchase_orders set sent_at = now(), sent_via = 'mail', sent_to = ${delivered.join(", ")}, sent_by_name = ${member.displayName}, sent_note = ''
    where id = ${id} and plant_id = ${member.plantId}
  `;
  await sql`
    insert into purchase_suppliers (plant_id, supplier_key, emails) values (${member.plantId}, ${o.head.supplierKey.trim()}, ${ok.join(", ")})
    on conflict (plant_id, supplier_key) do update set emails = excluded.emails, updated_at = now()
  `;
  await logOrder(sql, member.plantId, id, who, "sent", { via: "mail", to: delivered, rejected });
  return { to: delivered };
}

/** נמסרה בלי מייל (טלפון / WhatsApp / אחר). רק אחרי אישור */
export async function markSent(sql: Sql, member: Member, id: string, via: SentVia, note: string) {
  if (via === "mail") throw new MesError("מייל — דרך כפתור השליחה");
  const o = await loadOrder(sql, member.plantId, id);
  if (o.status !== "approved") throw new MesError("רק הזמנה מאושרת נמסרת לספק");
  await sql`
    update purchase_orders set sent_at = now(), sent_via = ${via}, sent_to = '', sent_by_name = ${member.displayName}, sent_note = ${note}
    where id = ${id} and plant_id = ${member.plantId}
  `;
  await logOrder(sql, member.plantId, id, { id: member.userId, name: member.displayName }, "sent", { via, note, label: SENT_VIA_HE[via] });
}
