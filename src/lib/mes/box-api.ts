/**
 * תווית מיכל: מדבקות ממוספרות, קיזוז יתרה, ורישום בתנועות.
 *
 * לא עושה: לא מדפיס בעצמו — שולח למדפסת דרך printer-api / סוכן ההדפסה.
 */
import { createServerFn } from "@tanstack/react-start";
import { specialKeyLabel, specialKeyOf, type SpecialKey } from "@/lib/mes/rules/special-key";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { centerName, parseSpec } from "@/lib/mes/catalog";
import { orderLang, type DocLang } from "@/lib/mes/rules/doc-lang";
import { printerForCenter, spoolLabel } from "@/lib/mes/printer-api";
import { renderQl800 } from "@/lib/mes/ql800";
import { getRequestUrl } from "@tanstack/react-start/server";
import { flowUrl } from "@/lib/mes/rules/flow";

import { plantStages } from "@/lib/mes/plant-stages";
import { assertPartnerWo, MesError, PARTNER_CLOSED, requireMember, settle as settleWith, type Result } from "@/lib/mes/api/core";
import { partnerOwnsPrinter } from "@/lib/mes/partner-printer";
import { canPrintFromQuery, rolesOf } from "@/lib/mes/rules/roles";
import { fmtDate, fmtDateTime } from "@/lib/mes/rules/dates";
import { isNoLogoTraits } from "@/lib/mes/rules/no-logo";
import { boxQrText } from "@/lib/mes/box-qr";
import { overMax } from "@/lib/mes/rules/over-report";
import { cartonQtys } from "@/lib/mes/rules/carton-count";
import { seriesCount } from "@/lib/mes/rules/pallet-run";
import { cartonOf, cleanCustomLabel, type CustomLabel } from "@/lib/mes/rules/custom-label";
import { plantTraitFields } from "@/lib/mes/api/trait-fields";
import { CENTER_TRAITS } from "@/lib/mes/traits";

class BoxError extends MesError {}

function str(v: unknown, max = 80): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
}

const settle = <T>(fn: () => Promise<T>) => settleWith(fn, "לא הצלחתי להפיק מדבקות");

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function boxCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return `BX${Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("")}`;
}

/** תאריך להדפסה לפי שעון המפעל, לא לפי אזור הזמן של השרת. */
function plantDate(value: Date | string = new Date()): string {
  return fmtDate(value);
}

/** תאריך ושעה להדפסה לפי שעון המפעל: 01.10.2026 15:31 */
function plantDateTime(value: Date | string = new Date()): string {
  return fmtDateTime(value);
}

async function rasterFor(boxes: BoxSticker[]) {
  const file = `/tmp/ql-${crypto.randomUUID()}.bin`;
  const { readFile, unlink } = await import("node:fs/promises");
  try {
    await renderQl800(boxes, file);
    return new Uint8Array(await readFile(file));
  } finally {
    // קובץ זמני לכל הדפסה: בלי מחיקה /tmp מתמלא
    await unlink(file).catch(() => undefined);
  }
}

export type BoxSticker = {
  id: string;
  code: string;
  boxNo: number;
  boxCount: number;
  qty: number;
  unitsPerBox: number;
  customer: string;
  orderNo: string;
  itemCode: string;
  description: string;
  woNo: string;
  center: string;
  date: string;
  /** פרטי ההזמנה מהפתיחה (orders.details) */
  details: string;
  /** תאריך ושעת ההדפסה */
  printedAt: string;
  operator: string;
  /** תוכן ה־QR: קוד המיכל, פקע, מק״ט וכמות (box-qr.ts) */
  qr: string;
  /** שפת המסמכים של ההזמנה: התווית באנגלית או בעברית */
  lang?: DocLang;
  /** הדפסה חוזרת: התווית מסומנת "העתק" */
  reprint?: boolean;
  /** תווית לפי בקשת הלקוח (rules/custom-label.ts): במקום התבנית הרגילה */
  custom?: CustomLabel | null;
  /** סוג הקרטון מנתוני האריזה — מוצג בתווית לפי בקשת הלקוח */
  carton?: string;
  /** "ללא לוגו" (rules/no-logo.ts): בלי שם הלקוח ובלי כתובת האתר ב־QR */
  noId?: boolean;
};

/** התבנית ששמורה על מנת מדבקות (box_labels.custom) */
function parseCustom(raw: string | null | undefined): CustomLabel | null {
  try {
    return raw ? cleanCustomLabel(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/**
 * התבנית של לקוח + מק״ט + פרטים (בעלים 16.11: "אם זה מדבקה, אם זה תווית מיוחדת או שילוט מיוחד, זה צריך להיות ... גם שם הלקוח, גם המקט
 * וגם הפרטים, ואז זה שומר את הערך המיוחד") — rules/special-key.ts. כל פקע עם אותו מפתח מדפיסה אותה; מפתח אחר — התווית הרגילה
 */
async function templateFor(plantId: string, key: SpecialKey): Promise<CustomLabel | null> {
  const sql = await getSql();
  const row = (await sql<{ data: string }>`
    select data from customer_labels where plant_id = ${plantId} and customer = ${key.customer} and item_code = ${key.itemCode} and details = ${key.details}
  `)[0];
  return parseCustom(row?.data);
}

async function jobFor(plantId: string, woId: string) {
  const sql = await getSql();
  const row = (await sql<{ customer: string; item_code: string; details: string; order_id: string }>`
    select o.customer, o.item_code, o.details, o.id as order_id from work_orders w join orders o on o.id = w.order_id where w.id = ${woId} and w.plant_id = ${plantId}
  `)[0];
  if (!row) throw new BoxError("הפקע לא נמצאה");
  return { ...row, key: specialKeyOf(row) };
}

/**
 * התווית שהפקע מדפיסה עכשיו (בעלים 16.11, 192891/1/3 בהדפסה חוזרת: "... פעולה אחרונה קובעת את הסטנדרט"): התבנית השמורה ללקוח + מק״ט + פרטים
 * של הפקע; בלי — התווית הרגילה. ההזמנה משותפת לפקע ולמשטחים שלה, ולכן גם הם. גם בהדפסה חוזרת ובמדבקות נוספות, לא מה שנשמר על המנה כשהודפסה
 */
async function currentTemplate(plantId: string, woId: string): Promise<CustomLabel | null> {
  return templateFor(plantId, (await jobFor(plantId, woId)).key);
}

/** cartonOptions: רשימת סוגי הקרטון של המפעל (שדה "סוג קרטון" באריזה, כמו בנתוני האריזה) */
/** template: התבנית של לקוח + מק״ט + פרטים של הפקע (null — התווית הרגילה) */
export type LabelTemplateView = { customer: string; itemCode: string; details: string; template: CustomLabel | null; cartonOptions: string[] };

async function cartonOptions(plantId: string): Promise<string[]> {
  const fields = await plantTraitFields(await getSql(), plantId);
  const field = (fields.pack ?? []).find((f) => f.key === "carton") ?? (CENTER_TRAITS.pack ?? []).find((f) => f.key === "carton");
  return (field?.options ?? []).filter((o) => o && o !== "לא");
}

/** התבנית לפי בקשת הלקוח שתודפס לפקע הזו (חלון "תווית לפי בקשת הלקוח") */
export const labelTemplate = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<LabelTemplateView>> => {
    return settle(async () => {
      const member = await memberOf(context.userId, woId);
      const job = await jobFor(member.plant_id, woId);
      return { ...job.key, template: await templateFor(member.plant_id, job.key), cartonOptions: await cartonOptions(member.plant_id) };
    });
  });

/** שמירת התבנית ללקוח + מק״ט + פרטים של הפקע. data: null = התבנית נמחקת, וחוזרים לתווית הרגילה */
export const saveLabelTemplate = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { woId: str(o.woId, 80), data: o.data === null ? null : cleanCustomLabel(o.data) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<LabelTemplateView>> => {
    return settle(async () => {
      const member = await memberOf(context.userId);
      const job = await jobFor(member.plant_id, data.woId);
      const { key } = job;
      if (!key.customer) throw new BoxError("לפקע אין לקוח");
      const sql = await getSql();
      if (!data.data) {
        await sql`delete from customer_labels where plant_id = ${member.plant_id} and customer = ${key.customer} and item_code = ${key.itemCode} and details = ${key.details}`;
      } else {
        await sql`
          insert into customer_labels (id, plant_id, customer, item_code, details, data, updated_by)
          values (${crypto.randomUUID()}, ${member.plant_id}, ${key.customer}, ${key.itemCode}, ${key.details}, ${JSON.stringify(data.data)}, ${member.display_name})
          on conflict (plant_id, customer, item_code, details) do update set data = excluded.data, updated_by = excluded.updated_by, updated_at = now()
        `;
      }
      await sql`
        insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
        values (${crypto.randomUUID()}, ${member.plant_id}, ${data.woId}, ${"trait"},
          ${`תווית מיכל לפי בקשת הלקוח: ${data.data ? "נשמרה" : "הוסרה"} · ${specialKeyLabel(key)}`}, ${context.userId}, ${"{}"})
      `;
      return { ...key, template: await templateFor(member.plant_id, key), cartonOptions: await cartonOptions(member.plant_id) };
    });
  });

export type BoxBatch = {
  boxes: BoxSticker[];
  remain: number;
  printerName: string;
  totalQty: number;
  /** אם ההדפסה נכשלה אחרי שהתוויות כבר נרשמו. ריק = יצא לתור. */
  printError: string;
};

/**
 * מי מדפיס. ספק חיצוני (members.partner_id, בעלים 10.11): רק על פקע שעוברת בשלב שיש לו בו מכונה (woId),
 * ובלי woId — לא בכלל. printerId: ספק מדפיס רק במדפסות שלו
 */
async function memberOf(userId: string, woId?: string, printerId?: string) {
  const sql = await getSql();
  const rows = await sql<{ plant_id: string; display_name: string; role: "manager" | "operator"; roles: string; partner_id: string }>`
    select plant_id, display_name, role, roles, partner_id from members where user_id = ${userId}
  `;
  const row = rows[0];
  if (!row) throw new BoxError("אין מפעל לחשבון");
  if (row.partner_id) {
    if (!woId) throw new BoxError(PARTNER_CLOSED);
    const member = await requireMember(userId, { partner: true });
    await assertPartnerWo(member, woId).catch((e: unknown) => {
      throw new BoxError(e instanceof Error ? e.message : PARTNER_CLOSED);
    });
    if (printerId && !(await partnerOwnsPrinter(row.plant_id, row.partner_id, printerId))) throw new BoxError("מדפיסים רק במדפסות שלכם");
    // ספק תמיד עובד, גם אם בשורה כתוב אחרת
    return { ...row, role: "operator" as const, roles: "" };
  }
  return row;
}

export const boxTotals = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<number>> => {
    return settle(async () => {
      const member = await memberOf(context.userId, woId);
      const sql = await getSql();
      const rows = await sql<{ n: number }>`
        select coalesce(sum(qty), 0)::int as n
        from box_labels
        where work_order_id = ${woId} and plant_id = ${member.plant_id} and not extra
      `;
      return Number(rows[0]?.n) || 0;
    });
  });

/**
 * מדבקות נוספות מהשאילתא (בעלים 3.11: "צריך גם לאפשר הדפסת מדבקות נוספות - באיזור 'שילוט ומדבקות שהודפסו'").
 * נרשמות, כדי שהקוד על המדבקה יימצא ושאפשר יהיה להדפיס שוב, אבל הן לא דיווח: שום כמות לא זזה. גם בפקע שכבר עברה את התחנה.
 */
export const extraBoxLabels = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { woId: str(o.woId, 80), totalQty: num(o.totalQty), unitsPerBox: Math.max(1, num(o.unitsPerBox) || 1) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<BoxBatch>> => {
    return settle(async () => {
      const count = Math.ceil(data.totalQty / data.unitsPerBox);
      const member = await memberOf(context.userId);
      if (!canPrintFromQuery({ role: member.role, roles: rolesOf(member.roles) })) throw new BoxError("מדבקות נוספות: למנהל ייצור ולאדמיניסטרציה");
      return extraLabelsCore(member, data.woId, data.totalQty, data.unitsPerBox, `מדבקות נוספות · ${count} · ${data.totalQty} יח׳ · ${data.unitsPerBox} בקופסה`, context.userId);
    });
  });

/**
 * תוויות מיכל למשטח שלא הודפסו לו תוויות (בעלים 16.11, 192378/1/1/11 בשחזור שלט: "שחזור שלט יהיה גם אפשרויות תוויות מיכל (גם אם לא
 * הודפסה למשטח מסויים)"). מהחלון "שחזור שלט": כמות המשטח, ביח׳ בקרטון שבחלון. כמו "מדבקות נוספות" — לא נוגע ביתרה ובכמויות,
 * ונרשם בתנועות. מי שעומד בתחנה של המשטח מדפיס (לא רק מנהל), כי זה המשטח שלו.
 */
export const palletBoxLabels = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { palletId: str(o.palletId, 80), unitsPerBox: Math.max(1, num(o.unitsPerBox) || 1) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<BoxBatch>> => {
    return settle(async () => {
      const sql = await getSql();
      const pallet = (await sql<{ dest_wo_id: string | null; qty: number; pallet_no: string; plant_id: string }>`
        select dest_wo_id, qty, pallet_no, plant_id from pallets where id = ${data.palletId}
      `)[0];
      if (!pallet?.dest_wo_id) throw new BoxError("המשטח לא נמצא");
      const member = await memberOf(context.userId, pallet.dest_wo_id);
      if (member.plant_id !== pallet.plant_id) throw new BoxError("המשטח לא נמצא");
      const qty = Number(pallet.qty);
      if (!(qty > 0)) throw new BoxError("אין כמות במשטח");
      const count = Math.ceil(qty / data.unitsPerBox);
      return extraLabelsCore(member, pallet.dest_wo_id, qty, data.unitsPerBox, `תוויות מיכל למשטח ${pallet.pallet_no} (לא הודפסו לו) · ${count} · ${qty} יח׳ · ${data.unitsPerBox} בקופסה`, context.userId);
    });
  });

/** מדבקות בלי שינוי ביתרה (extra): מדבקות נוספות מהשאילתא, ותוויות למשטח מחלון שחזור השלט */
async function extraLabelsCore(member: Awaited<ReturnType<typeof memberOf>>, woId: string, totalQty: number, unitsPerBox: number, summary: string, userId: string): Promise<BoxBatch> {
  const data = { woId, totalQty, unitsPerBox };
  if (data.totalQty < 1) throw new BoxError("חסרה כמות כוללת");
  const count = Math.ceil(data.totalQty / data.unitsPerBox);
  if (count > 200) throw new BoxError("יותר מדי מדבקות בבת אחת. הקטינו את הכמות או הגדילו את היחידות בקופסה");
  const sql = await getSql();
  const wo = (
    await sql<{ id: string; wo_no: string; qty: number; customer: string; order_no: string; item_code: string; description: string; details: string; spec: string | null; center_traits: string | null }>`
      select w.id, w.wo_no, w.qty, o.customer, o.order_no, coalesce(nullif(w.comb_code, ''), o.item_code) as item_code, o.description, coalesce(o.lot, '') as details, o.spec, o.center_traits
      from work_orders w join orders o on o.id = w.order_id
      where w.id = ${data.woId} and w.plant_id = ${member.plant_id} and w.status in ('released', 'done')
    `
  )[0];
  if (!wo) throw new BoxError("הפקע לא ברצפה");
  // התחנה שרשומה על המדבקה: האחרונה בניתוב שמדפיסה תוויות מיכל. אין בניתוב, זו התחנה הפעילה או האחרונה
  const steps = await sql<{ center_id: string; status: string }>`select center_id, status from route_steps where work_order_id = ${wo.id} order by seq`;
  const stages = await plantStages(member.plant_id);
  const withLabels = steps.filter((s) => stages.some((st) => st.id === s.center_id && st.boxLabels));
  const centerId = (withLabels.at(-1) ?? steps.find((s) => s.status === "active") ?? steps.at(-1))?.center_id ?? "";
  if (!centerId) throw new BoxError("אין לפקע ניתוב");
  const batchId = crypto.randomUUID();
  // מדבקות נוספות: התווית שהפקע מדפיסה עכשיו (בעלים 16.11), לא תמיד הרגילה
  const custom = await currentTemplate(member.plant_id, wo.id);
  const boxes = buildBoxes(wo, { count, totalQty: data.totalQty, unitsPerBox: data.unitsPerBox, centerId, operator: member.display_name, custom, carton: cartonOf(wo.center_traits), noId: isNoLogoTraits(wo.center_traits) });
  await sql`
    insert into box_labels (id, plant_id, work_order_id, batch_id, box_no, box_count, qty, units_per_box, center_id, code, operator_name, extra, custom)
    select x.id, ${member.plant_id}, ${wo.id}, ${batchId}, x.box_no, ${count}, x.qty, ${data.unitsPerBox}, ${centerId}, x.code, ${member.display_name}, true, ${custom ? JSON.stringify(custom) : null}
    from jsonb_to_recordset(${JSON.stringify(boxes.map((b) => ({ id: b.id, box_no: b.boxNo, qty: b.qty, code: b.code })))}::jsonb) as x(id text, box_no int, qty int, code text)
  `;
  await sql`
    insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
    values (${crypto.randomUUID()}, ${member.plant_id}, ${wo.id}, 'reprint', ${summary}, ${userId}, ${JSON.stringify({ batchId })})
  `;
  return { boxes, remain: Number(wo.qty), printerName: "", totalQty: data.totalQty, printError: "" };
}

export const createBoxLabels = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return {
      woId: str(o.woId, 80),
      totalQty: num(o.totalQty),
      unitsPerBox: Math.max(1, num(o.unitsPerBox) || 1),
      spool: o.spool !== false,
      /** מדבקות לפי משטח (rules/pallet-run.ts): המספור ממשיך את מה שכבר הודפס לפקע בתחנה, והסך הוא כל הקרטונים שיהיו בה */
      series: o.series === true,
      /** משטח חלקי מעל היתרה שהעובד אישר (שאלת דיווח־יתר): התוויות מכסות גם את העודף, עד תקרת 50% (rules/over-report) */
      overOk: o.overOk === true,
      /**
       * תוויות למשטח (rules/pallet-run.ts): כמות המשטח. השרת מתייג רק את מה שבמשטח ועוד אין לו תווית — palletQty פחות boxed_here כמו שהוא במסד עכשיו,
       * לא לפי מה שהמסך ראה (1003511/1, 13.12: משטח בוטל, המסך לא התרענן, ו־4,000 מתויגות קיבלו תווית שנייה — 4,000 יח׳ רפאים בהדבקה)
       */
      palletQty: Math.max(0, num(o.palletQty) || 0),
      /** תווית לפי בקשת הלקוח: "auto" — התווית הרגילה, ובפקע שנשמרה בה תבנית: התבנית; "none" — התווית הרגילה; אובייקט — תבנית לפעם הזו */
      custom: o.custom === "none" ? ("none" as const) : o.custom && typeof o.custom === "object" ? cleanCustomLabel(o.custom) : ("auto" as const),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<BoxBatch>> => {
    return settle(async () => {
      if (data.totalQty < 1 && data.palletQty < 1) throw new BoxError("חסרה כמות כוללת");
      const member = await memberOf(context.userId, data.woId);
      const sql = await getSql();
      const rows = await sql<{
        id: string;
        wo_no: string;
        qty: number;
        gross_qty: number;
        boxed_here: number;
        customer: string;
        order_no: string;
        item_code: string;
        description: string;
        details: string;
        lot: string;
        spec: string | null;
        order_item: string;
        center_traits: string | null;
      }>`
        select w.id, w.wo_no, w.qty, w.gross_qty, w.boxed_here, o.customer, o.order_no, o.center_traits,
               coalesce(nullif(w.comb_code, ''), o.item_code) as item_code, o.item_code as order_item, o.description, o.details, coalesce(o.lot, '') as lot, o.spec
        from work_orders w
        join orders o on o.id = w.order_id
        where w.id = ${data.woId} and w.plant_id = ${member.plant_id} and w.status = 'released'
      `;
      const wo = rows[0];
      if (!wo) throw new BoxError("הפקע לא משוחררת לרצפה");
      // משטח: מה שכבר מתויג בתחנה יוצא במשטח קודם; רק השאר מקבל תווית
      const totalQty = data.palletQty > 0 ? Math.max(0, data.palletQty - Number(wo.boxed_here)) : data.totalQty;
      if (totalQty < 1) return { boxes: [], remain: Number(wo.qty), printerName: "", totalQty: 0, printError: "" };
      const count = Math.ceil(totalQty / data.unitsPerBox);
      if (count > 200) throw new BoxError("יותר מדי מדבקות בבת אחת. הקטינו את הכמות או הגדילו את היחידות בקופסה");
      // התבנית של לקוח + מק״ט + פרטים (בעלים 16.11); בלי — התווית הרגילה (בעלים 8.11: לא תבנית של פריט אחר או של כל הלקוח)
      const custom = data.custom === "none" ? null : data.custom === "auto" ? await templateFor(member.plant_id, specialKeyOf({ customer: wo.customer, item_code: wo.order_item, details: wo.details })) : data.custom;
      // תווית לא עוברת את היתרה בתחנה
      // חריג: משטח חלקי מעל היתרה שאושר — התוויות מכסות גם את העודף (took = מה שירד מהיתרה, בלי העודף), עד תקרת 50% מהכמות שנפתחה
      const overBy = Math.max(0, totalQty - Number(wo.qty));
      if (overBy > 0) {
        const opened = Math.max(Number(wo.gross_qty) || 0, Number(wo.qty) + Number(wo.boxed_here));
        if (!data.overOk) throw new BoxError("הכמות גדולה מהיתרה בתחנה");
        if (Number(wo.boxed_here) + totalQty > overMax(opened)) throw new BoxError(`התוויות מעל התקרה: אפשר לכל היותר ${(overMax(opened) - Number(wo.boxed_here)).toLocaleString("he-IL")}`);
      }
      const took = Math.min(totalQty, Number(wo.qty));
      const steps = await sql<{ id: string; center_id: string; status: string }>`
        select id, center_id, status from route_steps where work_order_id = ${wo.id} and status = 'active' limit 1
      `;
      const active = steps[0];
      if (!active) throw new BoxError("אין שלב פעיל");
      const stages = await plantStages(member.plant_id);
      if (!stages.some((st) => st.id === active.center_id && st.boxLabels)) {
        const allowed = stages.filter((st) => st.boxLabels && st.active).map((st) => st.name);
        throw new BoxError(
          allowed.length
            ? `תווית מיכל קיימת רק בשלבים: ${allowed.join(", ")}. אפשר להוסיף שלב בניהול → שלבים`
            : "אין שלב עם תוויות מיכל. מסמנים את זה בניהול → שלבים",
        );
      }
      const onMachine = (await sql<{ machine_id: string }>`select machine_id from runs where work_order_id = ${wo.id} and plant_id = ${member.plant_id} and phase in ('setup', 'run') limit 1`)[0];
      const printer = await printerForCenter(member.plant_id, active.center_id, "label", onMachine?.machine_id ?? "");
      if (!printer && data.spool) throw new BoxError("לא הוגדרה מדפסת מדבקות ברירת מחדל לתחנה (ניהול → מדפסות)");
      const batchId = crypto.randomUUID();
      const openRuns = await sql<{ id: string; good_qty: number }>`
        select id, good_qty from runs
        where work_order_id = ${wo.id} and plant_id = ${member.plant_id} and phase in ('setup', 'run')
      `;
      // מקזזים את היתרה בפעולה אחת עם בדיקה: שתי הדפסות במקביל לא יקזזו את אותה כמות פעמיים
      const claimed = await sql<{ qty: number }>`
        update work_orders set qty = qty - ${took}, boxed_here = boxed_here + ${totalQty}
        where id = ${wo.id} and plant_id = ${member.plant_id} and status = 'released' and qty >= ${took}
          and (${data.palletQty}::int = 0 or boxed_here = ${Number(wo.boxed_here)})
        returning qty
      `;
      if (!claimed[0]) throw new BoxError("הכמות בפקע השתנתה בינתיים. רעננו את המסך ונסו שוב");
      const remain = Number(claimed[0].qty);
      // משטח אחרי משטח: מדבקה 41–80 מתוך כל הקרטונים של הפקע בתחנה (מה שכבר הודפס + המשטח הזה + מה שעוד לא קיבל מדבקה)
      const prior = data.series
        ? Number((await sql<{ n: number }>`select count(*)::int as n from box_labels where work_order_id = ${wo.id} and plant_id = ${member.plant_id} and center_id = ${active.center_id} and not extra`)[0]?.n) || 0
        : 0;
      const countAll = data.series ? seriesCount(prior, count, remain, data.unitsPerBox) : count;
      // מדבקות נוספות מהשאילתא לא נספרות בסדרה: הן לא קרטון של הפקע
      // "פרטים" בתווית: של השורה (orders.lot). המפתח של התווית המיוחדת נשאר wo.details
      const boxes = buildBoxes({ ...wo, details: wo.lot }, { count, totalQty: totalQty, unitsPerBox: data.unitsPerBox, centerId: active.center_id, operator: member.display_name, firstNo: prior, boxCount: countAll, custom, carton: cartonOf(wo.center_traits), noId: isNoLogoTraits(wo.center_traits) });
      const revert = async () => {
        await sql`delete from box_labels where batch_id = ${batchId} and plant_id = ${member.plant_id}`.catch(() => []);
        await sql`update work_orders set qty = qty + ${took}, boxed_here = greatest(0, boxed_here - ${totalQty}) where id = ${wo.id}`.catch(() => []);
        for (const run of openRuns) {
          await sql`update runs set good_qty = ${Number(run.good_qty)} where id = ${run.id}`.catch(() => []);
        }
      };
      try {
        // פנייה אחת למסד לכל המנה: 200 מדבקות לא עושות 200 סיבובים
        await sql`
          insert into box_labels (id, plant_id, work_order_id, batch_id, box_no, box_count, qty, units_per_box, center_id, code, operator_name, custom)
          select x.id, ${member.plant_id}, ${wo.id}, ${batchId}, x.box_no, ${countAll}, x.qty, ${data.unitsPerBox}, ${active.center_id}, x.code, ${member.display_name}, ${custom ? JSON.stringify(custom) : null}
          from jsonb_to_recordset(${JSON.stringify(boxes.map((b) => ({ id: b.id, box_no: b.boxNo, qty: b.qty, code: b.code })))}::jsonb) as x(id text, box_no int, qty int, code text)
        `;
        await sql`
          update runs set good_qty = greatest(0, good_qty - ${totalQty})
          where work_order_id = ${wo.id} and plant_id = ${member.plant_id} and phase in ('setup', 'run')
        `;
        const summary = `תוויות מיכל ${count} · ${totalQty} יח׳ · ${data.unitsPerBox} בקופסה · יתרה ${remain}${overBy > 0 ? ` · מעל היתרה: +${overBy}, באישור ${member.display_name}` : ""}${custom ? " · לפי בקשת הלקוח" : ""}`;
        // הנתונים לביטול התנועה: בלעדיהם אי אפשר להחזיר את היתרה, והתנועות שלפניה ננעלות
        const snapshot = {
          batchId,
          codes: boxes.map((box) => box.code),
          totalQty: totalQty,
          took,
          runs: openRuns.map((run) => ({ id: run.id, goodQty: Number(run.good_qty) })),
        };
        await sql`
          insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
          values (
            ${crypto.randomUUID()}, ${member.plant_id}, ${wo.id}, ${"box"},
            ${summary}, ${context.userId}, ${JSON.stringify(snapshot)}
          )
        `;
      } catch (error) {
        await revert();
        throw error;
      }
      // התוויות כבר נרשמו. כשל בהדפסה לא נזרק, אחרת העובד ידפיס שוב ויקזז פעם שנייה.
      let printError = "";
      if (!data.spool) {
        return { boxes, remain, printerName: printer ? `${printer.name} · ${printer.queueName}` : "", totalQty: totalQty, printError };
      }
      if (!printer) {
        throw new BoxError("לא הוגדרה מדפסת ברירת מחדל לתחנה");
      }
      try {
        const raster = await rasterFor(boxes);
        await spoolLabel({
          plantId: member.plant_id,
          printer,
          centerId: active.center_id,
          palletId: batchId,
          copies: count,
          body: boxes
            .map((box) => `${box.code} מיכל ${box.boxNo}/${box.boxCount} כמות ${box.qty} פקע ${box.woNo} ${box.itemCode}`)
            .join("\n"),
          raster,
        });
      } catch (error) {
        console.error(error);
        printError = "התוויות נרשמו, אבל לא נשלחו למדפסת. אפשר להדפיס שוב משחזור שלט";
      }
      return {
        boxes,
        remain,
        printerName: `${printer.name} · ${printer.queueName}`,
        totalQty: totalQty,
        printError,
      };
    });
  });

export const reprintLabel = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    if (typeof input === "string") return { woId: str(input, 80), spool: true, batchId: "", palletId: "", from: 0, to: 0, palletNo: "" };
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    // batchId / palletId: הדפסה חוזרת של מנה או משטח מסוימים (מהשאילתא). בלי — האחרונים
    // from / to: תוויות של משטח אחד — מיקום ברצף התוויות של הפקע, מ־1 (בעלים 8.11)
    return { woId: str(o.woId, 80), spool: o.spool !== false, batchId: str(o.batchId, 80), palletId: str(o.palletId, 80), from: num(o.from), to: num(o.to), palletNo: str(o.palletNo, 40) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data: input, context }): Promise<Result<BoxBatch>> => {
    const woId = input.woId;
    return settle(async () => {
      const member = await memberOf(context.userId, woId);
      const sql = await getSql();
      const latest = input.palletId
        ? []
        : await sql<{ batch_id: string; center_id: string }>`
            select batch_id, center_id from box_labels
            where work_order_id = ${woId} and plant_id = ${member.plant_id}
              and (${input.batchId} = '' or batch_id = ${input.batchId})
            order by created_at desc
            limit 1
          `;
      if (input.batchId && !latest[0]) throw new BoxError("מנת התוויות לא נמצאה");
      const batch = latest[0];
      if (!batch) {
        const slips = await sql<{
          id: string;
          pallet_no: string;
          qty: number;
          wo_no: string;
          customer: string;
          order_no: string;
          item_code: string;
          description: string;
          from_center: string;
        }>`
          select id, pallet_no, qty, wo_no, customer, order_no, item_code, description, from_center
          from pallets
          where source_wo_id = ${woId} and plant_id = ${member.plant_id}
            and (${input.palletId} = '' or id = ${input.palletId})
          order by created_at desc
          limit 1
        `;
        const slip = slips[0];
        if (!slip) throw new BoxError("אין עדיין שלט או תווית לשחזר");
        const printer = await printerForCenter(member.plant_id, slip.from_center, "sign");
        if (!printer) throw new BoxError("לא הוגדרה מדפסת שילוט ברירת מחדל לתחנה (ניהול → מדפסות)");
        await spoolLabel({
          plantId: member.plant_id,
          printer,
          centerId: slip.from_center,
          palletId: slip.id,
          copies: 1,
          body: `העתק · הדפסה חוזרת · משטח ${slip.pallet_no} פקע ${slip.wo_no} כמות ${slip.qty} ${slip.customer} ${slip.item_code}`,
        });
        await sql`
          insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
          values (
            ${crypto.randomUUID()}, ${member.plant_id}, ${woId}, ${"reprint"},
            ${`הדפסה חוזרת (העתק) · שלט משטח ${slip.pallet_no}`}, ${context.userId}, ${"{}"}
          )
        `;
        return { boxes: [], remain: 0, printerName: `${printer.name} · ${printer.queueName}`, totalQty: Number(slip.qty), printError: "" };
      }
      const printer = await printerForCenter(member.plant_id, batch.center_id, "label");
      if (!printer && input.spool) throw new BoxError("לא הוגדרה מדפסת מדבקות ברירת מחדל לתחנה (ניהול → מדפסות)");
      const rows = await sql<{
        id: string;
        code: string;
        box_no: number;
        box_count: number;
        qty: number;
        units_per_box: number;
        customer: string;
        order_no: string;
        item_code: string;
        description: string;
        wo_no: string;
        created_at: string;
        operator_name: string;
        details: string;
        spec: string | null;
        custom: string | null;
        center_traits: string | null;
      }>`
        select b.id, b.code, b.box_no, b.box_count, b.qty, b.units_per_box, b.created_at::text as created_at, b.operator_name, b.custom, o.center_traits,
               w.wo_no, o.customer, o.order_no, coalesce(nullif(w.comb_code, ''), o.item_code) as item_code, o.description, coalesce(o.lot, '') as details, o.spec
        from box_labels b
        join work_orders w on w.id = b.work_order_id
        join orders o on o.id = w.order_id
        where ((${input.from}::int > 0 and b.work_order_id = ${woId} and b.plant_id = ${member.plant_id} and not b.extra)
               or (${input.from}::int = 0 and b.batch_id = ${batch.batch_id}))
        order by b.created_at, b.box_no
      `;
      const picked = input.from > 0 ? rows.slice(input.from - 1, input.to) : rows;
      if (!picked.length) throw new BoxError("אין תוויות בטווח הזה");
      // אותה תווית — אבל בעיצוב שהפקע מדפיסה עכשיו: הבחירה האחרונה קובעת (בעלים 16.11), לא מה שנשמר על המנה כשהודפסה
      const custom = await currentTemplate(member.plant_id, woId);
      // שחזור מדפיס את אותה תווית: אותו זמן הדפסה
      const boxes: BoxSticker[] = picked.map((row) => {
        const box: BoxSticker = {
          id: row.id,
          code: row.code,
          boxNo: Number(row.box_no),
          boxCount: Number(row.box_count),
          qty: Number(row.qty),
          unitsPerBox: Number(row.units_per_box),
          customer: row.customer,
          orderNo: row.order_no,
          itemCode: row.item_code,
          description: row.description,
          woNo: row.wo_no,
          center: centerName(batch.center_id),
          date: plantDate(row.created_at),
          details: row.details ?? "",
          lang: orderLang(parseSpec(row.spec ?? "")),
          printedAt: plantDateTime(row.created_at),
          operator: row.operator_name,
          qr: "",
          reprint: true,
          custom,
          carton: cartonOf(row.center_traits),
          ...(isNoLogoTraits(row.center_traits) ? { noId: true } : {}),
        };
        box.qr = boxQr(box);
        return box;
      });
      if (!input.spool) {
        const qtyRow = await sql<{ qty: number }>`select qty from work_orders where id = ${woId}`;
        await sql`
          insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
          values (
            ${crypto.randomUUID()}, ${member.plant_id}, ${woId}, ${"reprint"},
            ${`הדפסה חוזרת (העתק) · ${boxes.length} תוויות מיכל${input.palletNo ? ` · משטח ${input.palletNo} · מיכלים ${input.from}–${input.to}` : ""}`}, ${context.userId}, ${"{}"}
          )
        `;
        return { boxes, remain: Number(qtyRow[0]?.qty) || 0, printerName: printer ? `${printer.name} · ${printer.queueName}` : "", totalQty: boxes.reduce((sum, box) => sum + box.qty, 0), printError: "" };
      }
      if (!printer) throw new BoxError("לא הוגדרה מדפסת ברירת מחדל לתחנה");
      const raster = await rasterFor(boxes);
      await spoolLabel({
        plantId: member.plant_id,
        printer,
        centerId: batch.center_id,
        palletId: batch.batch_id,
        copies: boxes.length,
        body: boxes.map((box) => `שחזור ${box.code} ${box.boxNo}/${box.boxCount}`).join("\n"),
        raster,
      });
      await sql`
        insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
        values (
          ${crypto.randomUUID()}, ${member.plant_id}, ${woId}, ${"reprint"},
          ${`הדפסה חוזרת (העתק) · ${boxes.length} תוויות מיכל`}, ${context.userId}, ${"{}"}
        )
      `;
      const qtyRow = await sql<{ qty: number }>`select qty from work_orders where id = ${woId}`;
      return {
        boxes,
        remain: Number(qtyRow[0]?.qty) || 0,
        printerName: `${printer.name} · ${printer.queueName}`,
        totalQty: boxes.reduce((sum, box) => sum + box.qty, 0),
        printError: "",
      };
    });
  });

/**
 * ה־QR של תווית המיכל (בעלים 29.10: "שיוביל לתצוגה של מן flow… מה שעבר הקרטון"): הכתובת של מסלול המיכל באתר — קצרה,
 * מודולים גדולים. c — הפקע, כך שסריקה בתחנה נכנסת לפקע כמו קודם (jobFromScan).
 */
/** המדבקות של מנה אחת: כל אחת עם קוד משלה. האחרונה לוקחת את מה שנשאר */
function buildBoxes(
  wo: { wo_no: string; customer: string; order_no: string; item_code: string; description: string; details: string; spec: string | null },
  // firstNo / boxCount: משטח אחרי משטח, מדבקה 41–80 מתוך כל הקרטונים של הפקע. custom, carton: התווית של הלקוח וסוג הקרטון
  o: { count: number; totalQty: number; unitsPerBox: number; centerId: string; operator: string; firstNo?: number; boxCount?: number; custom?: CustomLabel | null; carton?: string; noId?: boolean },
): BoxSticker[] {
  const date = plantDate();
  const printedAt = plantDateTime();
  const lang = orderLang(parseSpec(wo.spec ?? ""));
  // אותה חלוקה שהשלט מדפיס (cartonQtys): המלאים, ואחריהם הקרטון האחרון
  const qtys = cartonQtys(o.totalQty, o.unitsPerBox);
  return Array.from({ length: o.count }, (_, i) => {
    const qty = qtys[i] ?? 0;
    const box: BoxSticker = {
      id: crypto.randomUUID(),
      code: boxCode(),
      boxNo: (o.firstNo ?? 0) + i + 1,
      boxCount: o.boxCount ?? o.count,
      qty,
      unitsPerBox: o.unitsPerBox,
      customer: wo.customer,
      orderNo: wo.order_no,
      itemCode: wo.item_code,
      description: wo.description,
      woNo: wo.wo_no,
      center: centerName(o.centerId),
      date,
      details: wo.details ?? "",
      lang,
      printedAt,
      operator: o.operator,
      qr: "",
      ...(o.custom !== undefined ? { custom: o.custom } : {}),
      ...(o.carton !== undefined ? { carton: o.carton } : {}),
      ...(o.noId ? { noId: true } : {}),
    };
    box.qr = boxQr(box);
    return box;
  });
}

function boxQr(box: BoxSticker): string {
  // "ללא לוגו": טקסט בלי כתובת האתר (box-qr.ts)
  if (box.noId) return boxQrText(box);
  let origin = "https://gold-mes.vercel.app";
  try {
    origin = getRequestUrl().origin;
  } catch {
    // מחוץ לבקשה (בדיקות) — הכתובת הקבועה
  }
  return flowUrl(origin, { code: box.woNo, box: box.code });
}

export type BoxTrace = {
  box: BoxSticker;
  woId: string;
  movements: { id: string; kind: string; summary: string; at: string; actor: string }[];
};

export const traceBox = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 40).toUpperCase())
  .middleware([authMiddleware])
  .handler(async ({ data: code, context }): Promise<Result<BoxTrace>> => {
    return settle(async () => {
      const member = await memberOf(context.userId);
      const sql = await getSql();
      const rows = await sql<{
        id: string;
        work_order_id: string;
        code: string;
        box_no: number;
        box_count: number;
        qty: number;
        units_per_box: number;
        center_id: string;
        created_at: string;
        customer: string;
        order_no: string;
        item_code: string;
        description: string;
        wo_no: string;
        operator_name: string;
        details: string;
        spec: string | null;
      }>`
        select b.id, b.work_order_id, b.code, b.box_no, b.box_count, b.qty, b.units_per_box, b.center_id,
               b.created_at::text as created_at, b.operator_name, w.wo_no, o.customer, o.order_no,
               coalesce(nullif(w.comb_code, ''), o.item_code) as item_code, o.description, coalesce(o.lot, '') as details, o.spec
        from box_labels b
        join work_orders w on w.id = b.work_order_id
        join orders o on o.id = w.order_id
        where b.code = ${code} and b.plant_id = ${member.plant_id}
      `;
      const row = rows[0];
      if (!row) throw new BoxError("המיכל לא נמצא");
      const moves = await sql<{ id: string; kind: string; summary: string; created_at: string; actor: string }>`
        select m.id, m.kind, m.summary, m.created_at::text as created_at, mem.display_name as actor
        from movements m
        left join people_names mem on mem.user_id = m.actor_id
        where m.work_order_id = ${row.work_order_id}
          and m.created_at <= ${row.created_at}::timestamptz + interval '3 seconds'
          and m.undone_at is null
        order by m.created_at
      `;
      return {
        woId: row.work_order_id,
        box: {
          id: row.id,
          code: row.code,
          boxNo: Number(row.box_no),
          boxCount: Number(row.box_count),
          qty: Number(row.qty),
          unitsPerBox: Number(row.units_per_box),
          customer: row.customer,
          orderNo: row.order_no,
          itemCode: row.item_code,
          description: row.description,
          woNo: row.wo_no,
          center: centerName(row.center_id),
          date: plantDate(row.created_at),
          details: row.details ?? "",
          printedAt: plantDateTime(row.created_at),
          operator: row.operator_name,
          qr: "",
        },
        movements: moves.map((move) => ({
          id: move.id,
          kind: move.kind,
          summary: move.summary,
          at: move.created_at,
          actor: move.actor || "",
        })),
      };
    });
  });

export type LabelBatch = { batchId: string; boxes: number; qty: number; center: string; createdAt: string };

/** מנות תוויות המיכל של הפקע (לבחירה בשחזור), מהחדשה לישנה */
export const listLabelBatches = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<LabelBatch[]>> => {
    return settle(async () => {
      const member = await memberOf(context.userId, woId);
      const sql = await getSql();
      const rows = await sql<{ batch_id: string; boxes: number; qty: number; center_id: string; created_at: string }>`
        select batch_id, count(*)::int as boxes, coalesce(sum(qty), 0)::int as qty, min(center_id) as center_id, min(created_at)::text as created_at
        from box_labels where work_order_id = ${woId} and plant_id = ${member.plant_id}
        group by batch_id order by min(created_at) desc limit 30
      `;
      return rows.map((r) => ({ batchId: r.batch_id, boxes: Number(r.boxes), qty: Number(r.qty), center: centerName(r.center_id), createdAt: r.created_at }));
    });
  });

/** הדפסה חוזרת של שלט משטח מהמסך: רק הרישום בתנועות (ההדפסה עצמה מהדפדפן דרך סוכן ההדפסה) */
export const logSignReprint = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { woId: str(o.woId, 80), palletId: str(o.palletId, 80), printer: str(o.printer, 120) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await memberOf(context.userId, data.woId);
      const sql = await getSql();
      const pallet = (await sql<{ pallet_no: string; wo_no: string; printer_name: string; own_qty: number | null; from_stock: number }>`select pallet_no, wo_no, printer_name, own_qty, from_stock from pallets where id = ${data.palletId} and plant_id = ${member.plant_id}`)[0];
      if (!pallet) throw new BoxError("המשטח לא נמצא");
      // ההדפסה הראשונה של משטח מהמלאי במחסן היא המקור ולא חוזרת: מכאן והלאה זה כבר העתק
      if (((pallet.own_qty !== null && Number(pallet.own_qty) === 0) || Number(pallet.from_stock) > 0) && !pallet.printer_name && data.printer) {
        await sql`update pallets set printer_name = ${data.printer} where id = ${data.palletId} and plant_id = ${member.plant_id}`;
        return true;
      }
      await sql`
        insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
        values (${crypto.randomUUID()}, ${member.plant_id}, ${data.woId}, 'reprint', ${`הדפסה חוזרת (העתק) · שלט משטח ${pallet.pallet_no || pallet.wo_no}${data.printer ? ` · ${data.printer}` : ""}`}, ${context.userId}, '{}')
      `;
      return true;
    });
  });
