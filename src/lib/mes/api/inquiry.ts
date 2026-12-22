/**
 * שאילתא לפקע, חיפוש, תנועות וביטול, וגרפים.
 *
 * • searchWos: חיפוש לפי פקע, לקוח, מק״ט, קוד קומבינציה, הזמנה או תיאור. _ ו־% נחשבים אותיות רגילות.
 * • getInquiry: הפקע, האב והבנים שלה, וכל התנועות עם מי שביצע ומי שביטל. רק התנועה האחרונה (ושחזורי שלט) ניתנות לביטול.
 * • undoMovement: ביטול תנועה ושחזור המצב שלפניה. מקרים מיוחדים: תוויות מיכל (מחיקת התוויות והחזרת היתרה), דחיית אספקה
 *   (החזרת התאריך והמפרט ומחיקת הדחייה), משטח (מחיקת פקע הבת אם עוד לא התחילו לעבוד עליה). משלוח שנסגר לא ניתן לביטול.
 * • updateOrderNo / deleteWo: תיקון מספר הזמנת לקוח, ומחיקת פקע שעוד לא דווחה.
 * • loadChart / printedList / listWorkOrders: גרף עומס לפי תחנה, עבודות שהודפסו, ורשימת פקעות.
 *
 * לא עושה: לא כותב צילומי מצב (movements.ts) ולא מציג כרטיס פקע מלא (lookup.ts).
 */
import { leftOpening, legacyDisconnected, legacyTransfer, legacyUndoTarget, partialTransfer } from "@/lib/mes/rules/legacy-moves";
import { infoCenters } from "./info-steps";
import { createServerFn } from "@tanstack/react-start";
// trialAuthMiddleware: פעולות שנפתחו גם למפעלי ניסיון (בעלים 24.10, רצפת הניסיון) — הבידוד לפי plant_id, הנעילה ב־assertTrialOpen
import { authMiddleware, trialAuthMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { chainEnd, palletBalance, UNDO_TRANSPARENT } from "@/lib/mes/rules/undo";
import { assertCustomerInScope } from "./scope";
import { centerName, type WoDetail } from "@/lib/mes/catalog";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { auxFollowCard } from "./aux-items";
import { assertTrialOpen, MesError, obj, requireManager, requireMember, settle, str } from "./core";
import type { Result } from "./core";
import { applySnap, captureSnap, openRunsOf, settledSnap, settleRuns } from "./movements";
import { dieCenters, dieOnMachine } from "./dies";
import { readWo } from "./workorder";
import type { WoSnap } from "./movements";
import { holdSplit } from "./combo-split";
import { restoreComboParts } from "@/lib/mes/pallet-api";
import type { SheetSnapshot } from "./sheet";
import { likePattern } from "@/lib/mes/rules/text";
import { dieSearchKeys } from "@/lib/mes/rules/die-search";
import { afterStepMove } from "@/lib/mes/subcontract-hook";
import { fmtDate, fmtDateTime } from "@/lib/mes/rules/dates";
import { DUE_WAITING_TEXT } from "@/lib/mes/rules/due-waiting";
import { splitStepOf } from "@/lib/mes/rules/rework";

export type SearchHit = {
  id: string;
  woNo: string;
  status: string;
  customer: string;
  orderNo: string;
  itemCode: string;
  description: string;
  dueDate: string;
  /** "ממתין ללא תאריך" */
  dueWaiting: boolean;
  qty: number;
};

export const searchWos = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 40))
  .middleware([authMiddleware])
  .handler(async ({ data: q, context }): Promise<Result<SearchHit[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const sql = await getSql();
      const like = likePattern(q);
      // מספר מבלט (Dies PR A3): עבודה שאחד ממפתחות המבלט שלה הוא מה שהוקלד; פתוחות לפני היסטוריה
      const dieKeys = dieSearchKeys(q);
      const rows = await sql<{
        id: string;
        wo_no: string;
        status: string;
        customer: string;
        order_no: string;
        item_code: string;
        description: string;
        due_date: string;
        due_waiting: boolean;
        qty: number;
      }>`
        select x.id, x.wo_no, x.status, x.customer, x.order_no, x.item_code, x.description, x.due_date, x.due_waiting, x.qty
        from (
          select w.id, w.wo_no, w.status, o.customer, o.order_no,
                 coalesce(nullif(w.comb_code, ''), o.item_code) as item_code, o.description,
                 coalesce(w.due_date, o.due_date) as due_date, (w.due_date is null and o.due_waiting) as due_waiting, w.qty, w.created_at
          from work_orders w
          join orders o on o.id = w.order_id
          where w.plant_id = ${member.plantId}
            and (
              ${q} = ''
              or w.wo_no ilike ${like}
              or w.legacy_no ilike ${like}
              or o.customer ilike ${like}
              or o.item_code ilike ${like}
              or w.comb_code ilike ${like}
              or o.order_no ilike ${like}
              or o.description ilike ${like}
            )
          union
          -- זרוע המבלט נפרדת (Dies PR A3): OR עם ilike של "%…%" כופה סריקה מלאה, והאינדקס GIN (מיגרציה 0307) לא היה בשימוש
          select w.id, w.wo_no, w.status, o.customer, o.order_no,
                 coalesce(nullif(w.comb_code, ''), o.item_code) as item_code, o.description,
                 coalesce(w.due_date, o.due_date) as due_date, (w.due_date is null and o.due_waiting) as due_waiting, w.qty, w.created_at
          from orders o
          join work_orders w on w.order_id = o.id
          where o.plant_id = ${member.plantId}
            and mes_job_search_keys(o.center_traits, o.spec, o.description, o.details, o.item_code) && ${dieKeys}::text[]
        ) x
        order by (case when ${dieKeys.length > 0} and x.status in ('done', 'cancelled') then 1 else 0 end), x.created_at desc
        limit 40
      `;
      return rows.map((r) => ({
        id: r.id,
        woNo: r.wo_no,
        status: r.status,
        customer: r.customer,
        orderNo: r.order_no,
        itemCode: r.item_code,
        description: r.description,
        dueDate: String(r.due_date).slice(0, 10),
        dueWaiting: Boolean(r.due_waiting),
        qty: Number(r.qty),
      }));
    });
  });

export const updateOrderNo = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { woId: str(o.woId, 80), orderNo: str(o.orderNo, 40) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      if (!data.orderNo) throw new MesError("חסר מספר הזמנה");
      const wo = await readWo(member.plantId, data.woId);
      const sql = await getSql();
      await sql`update orders set order_no = ${data.orderNo} where id = ${wo.orderId} and plant_id = ${member.plantId}`;
      return true;
    });
  });

export const deleteWo = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([trialAuthMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { trial: true });
      await assertTrialOpen(member.plantId);
      requireManager(member);
      const wo = await readWo(member.plantId, woId);
      if (wo.locked || wo.activeRun) throw new MesError("אי אפשר למחוק פקע שכבר דווחה");
      const draftParent = (await (await getSql())<{ code: string; legacy_no: string | null }>`
        select coalesce(pw.comb_code, pw.wo_no) as code, pw.legacy_no from wo_parts p join work_orders pw on pw.id = p.parent_wo_id
        where p.child_wo_id = ${wo.id} and p.plant_id = ${member.plantId} and pw.plant_id = ${member.plantId} and pw.status = 'draft' limit 1
      `)[0];
      if (draftParent?.legacy_no) throw new MesError(`פקע ${wo.woNo} בגיליון ${draftParent.code} מהמערכת הישנה. מורידים את כל הגיליון במסך השחרור`);
      if (draftParent) throw new MesError(`פקע ${wo.woNo} באיחוד ${draftParent.code}. מוציאים אותה מהאיחוד במסך השחרור`);
      if (wo.parts.length > 0 && wo.status === "done") throw new MesError("אי אפשר למחוק גיליון שכבר יצא מהשטאנץ: הבנים כבר ברצפה. מבטלים את המשטח בשאילתא");
      // גיליון מאוחד: הבנים שעוד ממתינים לפיצול נמחקים איתו (ההזמנות שלהם חוזרות למסך הפתיחה), כדי שלא יישארו תקועים.
      // בטרנזקציה אחת — כשל במחיקת האב לא משאיר אותו בלי הבנים
      await withTransaction(async (sql) => {
        // ההזמנות שחוזרות למסך הפתיחה (של הפקע ושל הבנים שנמחקים איתה)
        const orderIds = (await sql<{ order_id: string }>`
          select w.order_id from work_orders w where w.plant_id = ${member.plantId}
            and (w.id = ${wo.id} or (w.status in ('held', 'draft') and w.id in (select x.child_wo_id from wo_parts x where x.parent_wo_id = ${wo.id} and x.plant_id = ${member.plantId})))
        `).map((r) => r.order_id);
        await sql`
          delete from work_orders where work_orders.plant_id = ${member.plantId} and status in ('held', 'draft')
            and id in (select x.child_wo_id from wo_parts x where x.parent_wo_id = ${wo.id} and x.plant_id = ${member.plantId})
            and not exists (select 1 from runs r where r.work_order_id = work_orders.id)
        `;
        await sql`delete from work_orders where id = ${wo.id} and plant_id = ${member.plantId}`;
        // הזמנה שנשארה בלי פקע חוזרת כמו שנכנסה: היחידות שהוזמנו, בלי יח׳ במבלט ובלי פחת (מה שנקבע בשחרור יורד)
        await sql`
          update orders set qty_for_wo = qty_ordered, gross_qty = qty_ordered, per_sheet = 1
          where plant_id = ${member.plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(orderIds)}::jsonb))
            and not exists (select 1 from work_orders x where x.order_id = orders.id and x.status <> 'cancelled')
        `;
        await auxFollowCard(sql, member.plantId, orderIds);
      });
      return true;
    });
  });

export type InquiryChild = {
  id: string;
  woNo: string;
  status: string;
  qty: number;
  itemCode: string;
  description: string;
  /** השלב הפעיל עכשיו (ריק אם אין) */
  station: string;
};

export type InquiryMove = {
  id: string;
  kind: string;
  summary: string;
  actorName: string;
  createdAt: string;
  undone: boolean;
  canUndo: boolean;
  /** מי ביטל את התנועה, ומתי. ריק אם לא בוטלה. */
  undoneByName: string;
  undoneAt: string;
  /** תנועה של הפקע המאוחדת שממנה הפקע הזו נפתחה (מספר הפקע המאוחדת). ריק = תנועה של הפקע עצמה */
  fromParent: string;
};

export type Inquiry = {
  wo: WoDetail;
  /** פקע אב. combo = פקע מאוחדת (קומבינציה) שממנה הפקע נפתחה אחרי השטאנץ */
  parent: { id: string; woNo: string; status: string; combo: boolean } | null;
  children: InquiryChild[];
  movements: InquiryMove[];
};

/** שאילתא לפקע: סטטוס, בנים מקושרים, ותנועות שאפשר לבטל. */
export const getInquiry = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([trialAuthMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<Inquiry>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { trial: true });
      const wo = await readWo(member.plantId, woId);
      const sql = await getSql();
      await assertCustomerInScope(sql, member, wo.customer);
      const parentRows = wo.linked
        ? await sql<{ id: string; wo_no: string; status: string; sheet_ups: number }>`
            select id, wo_no, status, sheet_ups from work_orders
            where plant_id = ${member.plantId} and wo_no = ${wo.linked} and id <> ${wo.id}
            limit 1
          `
        : [];
      const childRows = await sql<{
        id: string;
        wo_no: string;
        status: string;
        qty: number;
        item_code: string;
        description: string;
        station: string | null;
      }>`
        select w.id, w.wo_no, w.status, w.qty, o.item_code, o.description,
               (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' limit 1) as station
        from work_orders w
        join orders o on o.id = w.order_id
        where w.plant_id = ${member.plantId} and w.linked = ${wo.woNo} and w.id <> ${wo.id}
        order by w.wo_no
      `;
      const moveRows = await sql<{
        id: string;
        kind: string;
        summary: string;
        created_at: string;
        undone_at: string | null;
        actor_name: string | null;
        undone_by_name: string | null;
      }>`
        select m.id, m.kind, m.summary, m.created_at::text as created_at, m.undone_at::text as undone_at,
               mem.display_name as actor_name, ub.display_name as undone_by_name
        from movements m
        left join people_names mem on mem.user_id = m.actor_id and mem.plant_id = m.plant_id
        left join people_names ub on ub.user_id = m.undone_by and ub.plant_id = m.plant_id
        where m.work_order_id = ${wo.id} and m.plant_id = ${member.plantId}
        order by m.created_at desc
      `;
      // קצה השרשרת: התנועה הפתוחה האחרונה שחוסמת (ביטול / תיעוד לא נחשבים)
      const latestOpen = chainEnd(moveRows)?.id ?? "";
      const parent = parentRows[0];
      // פקע שנפתחה מפקע מאוחדת: גם התנועות של המאוחדת (עד השטאנץ) הן חלק מההיסטוריה שלה
      const combo = Boolean(parent && Number(parent.sheet_ups) > 0);
      const parentMoves = combo
        ? await sql<{ id: string; kind: string; summary: string; created_at: string; undone_at: string | null; actor_name: string | null; undone_by_name: string | null }>`
            select m.id, m.kind, m.summary, m.created_at::text as created_at, m.undone_at::text as undone_at,
                   mem.display_name as actor_name, ub.display_name as undone_by_name
            from movements m
            left join people_names mem on mem.user_id = m.actor_id and mem.plant_id = m.plant_id
            left join people_names ub on ub.user_id = m.undone_by and ub.plant_id = m.plant_id
            where m.work_order_id = ${parent!.id} and m.plant_id = ${member.plantId}
          `
        : [];
      return {
        wo,
        parent: parent ? { id: parent.id, woNo: parent.wo_no, status: parent.status, combo } : null,
        children: childRows.map((row) => ({
          id: row.id,
          woNo: row.wo_no,
          status: row.status,
          qty: Number(row.qty),
          itemCode: row.item_code,
          description: row.description,
          station: row.station ?? "",
        })),
        movements: [
          ...moveRows.map((row) => ({
          id: row.id,
          kind: row.kind,
          summary: row.summary,
          actorName: row.actor_name ?? "",
          createdAt: row.created_at,
          undone: Boolean(row.undone_at),
          undoneByName: row.undone_by_name ?? "",
          undoneAt: row.undone_at ?? "",
          canUndo:
            member.role === "manager" &&
            !row.undone_at &&
            !undoStuck(row.kind, row.summary) &&
            (row.id === latestOpen || row.kind === "reprint" || row.kind === "stock"),
          fromParent: "",
        })),
          ...parentMoves.map((row) => ({
            id: row.id,
            kind: row.kind,
            summary: row.summary,
            actorName: row.actor_name ?? "",
            createdAt: row.created_at,
            undone: Boolean(row.undone_at),
            undoneByName: row.undone_by_name ?? "",
            undoneAt: row.undone_at ?? "",
            // ביטול תנועה של המאוחדת נעשה מהשאילתא שלה
            canUndo: false,
            fromParent: parent!.wo_no,
          })),
        ].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0)),
      };
    });
  });

/** שם קצר לסוג תנועה, להודעות */
export const MOVE_LABEL: Record<string, string> = {
  setup: "סטאפ",
  start: "תחילת ייצור",
  qty: "דיווח כמות",
  scrap: "דיווח פחת",
  merge: "איחוד משטח",
  unmerge: "הוצאה מאיחוד",
  combo_merge: "איחוד משטחי קומבינציה",
  clear: "עצירה / שחרור מכונה",
  finish: "סיום שלב",
  route: "ניתוב",
  stock: "תיקון מלאי",
  release: "שחרור לרצפה",
  pallet: "משטח",
  box: "תוויות מיכל",
  reprint: "הדפסה חוזרת",
  slip: "דחיית אספקה",
  shipped: "נשלחה ללקוח",
  split: "נפתחה מהפקע המאוחדת",
  delivered: "נמסר ללקוח",
  fix: "תיקון",
  undo: "ביטול תנועה",
  order: "עדכון הזמנת לקוח",
  trait: "תוספת מאפיין",
  mail: "הוראה מהמייל",
  sheet: "גיליון מאוחד",
  due: "שינוי תאריך אספקה",
  legacy: "מהמערכת הישנה",
  plan: "שינוי תכנון בגאנט",
  reopen: "ביטול קבלה",
};

const MACHINE_STATUS_TEXT = "סטטוס מכונה, אין מה לבטל. מבטלים משטחים ומעברים בין שלבים";

/** תנועות שלא מתבטלות, ולמה */
export const NOT_UNDOABLE: Record<string, string> = {
  shipped: "אי אפשר לבטל סגירה אחרי משלוח. תעודה חתומה כבר נקלטה",
  delivered: "אי אפשר לבטל מסירה ללקוח. התעודה החתומה כבר נקלטה",
  // WO 1003517/1 (the owner 7.12): the snapshot of a "ביטול קבלה" is the job after it reopened, and the note is not touched here — an undo from
  // the job's movements left the job at ship and the note "issued", and only wrote "ביטול". The note is restored from the note itself
  reopen: "ביטול קבלה לא מתבטל מכאן: התעודה לא הייתה חוזרת לנמסרה. פותחים את התעודה ומסמנים אותה שוב כנמסרה, או קולטים את התעודה החתומה",
  split: "הפקע נפתחה מהפקע המאוחדת אחרי השטאנץ. כדי לבטל, מבטלים את סיום השטאנץ בשאילתא של הפקע המאוחדת",
  undo: "זו תנועת ביטול. היא נשארת בתיעוד ולא מתבטלת",
  merge: "הכמות נלקחה למשטח של תת־פק״ע אחרת. כדי לבטל — מבטלים את המשטח בשאילתא של הפק״ע ההיא",
  unmerge: "משטח שהוצא מאיחוד. כדי להחזיר — מאחדים אותו שוב בתחנה (איחוד משטח)",
  order: "זה תיעוד של שינוי מספר הזמנה. כדי לתקן — מעדכנים שוב את המספר",
  trait: "זו תוספת מאפיין שנרשמה בתיעוד. כדי לתקן — עורכים את המאפיינים",
  mail: "הוראה מהמייל שאושרה ונכתבה לתחנה. לתיקון — עורכים את הערות התחנה בהזמנה",
  due: "תיעוד של שינוי תאריך שנעשה מפקע אחרת באותה הזמנה. הביטול — מהפקע ההיא, או שינוי תאריך חדש",
  legacy: "תיעוד מהמערכת הישנה. אפשר לבטל רק העברה בין תחנות, אחרי ההתנתקות מהמערכת הישנה",
  plan: "שינוי תכנון בגאנט. כדי לתקן — מזיזים שוב בגאנט (גם זה נרשם)",
  cartons: "קרטונים שנלקחו מהמשטח לתעודת משלוח. כדי להחזיר — מבטלים את התעודה, והקרטונים חוזרים לממתין למשלוח",
  setup: MACHINE_STATUS_TEXT,
  start: MACHINE_STATUS_TEXT,
  clear: MACHINE_STATUS_TEXT,
};

/** איחוד משטחים בתחנה, כפי שנרשם בפקע שאליה אוחד (בעלים 15.11, 192891): מתבטל משם, וכל משטח חוזר עם הכמות שלו */
export function isMergeInto(kind: string, summary: string): boolean {
  return kind === "merge" && summary.startsWith("איחוד משטחים ב");
}
/** משטח שאוחד לתוך אחר: התנועה שלו לא מתבטלת לבד. מבטלים את האיחוד בפקע שאליה אוחד */
function mergedAway(kind: string, summary: string): string | null {
  if (kind !== "merge") return null;
  return /^אוחד לתוך (\S+) ב/.exec(summary)?.[1] ?? null;
}
/** למה התנועה לא מתבטלת אף פעם, או ריק */
export function undoStuck(kind: string, summary: string): string {
  if (isMergeInto(kind, summary)) return "";
  const into = mergedAway(kind, summary);
  if (into) return `המשטח אוחד לתוך ${into}. כדי לבטל — מבטלים את האיחוד ב־${into}, והכמות חוזרת לכאן`;
  return NOT_UNDOABLE[kind] ?? "";
}

/** תנועה שצריך לבטל קודם (גם בפקע אחרת). block: למה גם היא לא מתבטלת, כשאין מה לבטל לפניה */
export type UndoStep = {
  moveId: string;
  woNo: string;
  label: string;
  summary: string;
  at: string;
  block?: string;
  /** איחוד של כמה משטחים: מוציאים ממנו רק את המשטח הזה (בעלים 15.11, 192891: "ביטול יבטל את כל הפיצול") */
  unmerge?: { woId: string; woNo: string; take: number };
};

export type UndoPreview = {
  moveId: string;
  kind: string;
  label: string;
  summary: string;
  at: string;
  /** מאיפה לאן הפקע חוזרת */
  fromStation: string;
  toStation: string;
  fromQty: number;
  toQty: number;
  fromStatus: string;
  toStatus: string;
  /** מה יקרה לפקעות קשורות (בנים, משטח) */
  effects: string[];
  /** אזהרות שלא חוסמות (תעודות משלוח, שילוט שהודפס) */
  warnings: string[];
  /** ריק = אפשר לבטל. אחרת הסיבה המדויקת */
  block: string;
  /** חסום: התנועה שמבטלים קודם (הבאה בשרשרת) */
  first?: UndoStep;
  /** חסום: כל מה שמבטלים לפני, לפי הסדר — הראשונה מתבטלת עכשיו (previewUndo) */
  chain?: UndoStep[];
  /** העברה מהישנה שהיא מנה מתוך כמה: הפקע נשארת בתחנה */
  legacyStays?: boolean;
  /** העברה מהישנה שיצאה מהפתיחה, בלי תחנה לפניה: הפקע חוזרת למסך השחרור */
  toRelease?: boolean;
};

type MoveRow = { id: string; kind: string; work_order_id: string; snapshot: string; undone_at: string | null; created_at: string; summary: string };

function activeCenter(steps: { centerId: string; status: string }[]): string {
  return steps.find((s) => s.status === "active")?.centerId ?? "";
}

function goodOf(runs: { goodQty?: number; good_qty?: number }[]): number {
  return runs.reduce((sum, r) => sum + Number(r.goodQty ?? r.good_qty ?? 0), 0);
}

/**
 * משטח: פקע הבת נמחקת. בן שדווח בו, שעבר תחנה או שנסרק — ביטול מהאמצע: ימחק כמות שכבר לא שם. נחסם עם שם הבן, התחנה והתנועה האחרונה שלו.
 * סטאפ, ייצור ועצירה לא נחשבים (בעלים 5.11): הם רק מעצירים את המכונה. parent ריק: בלי בדיקת המאזן (תצוגה מקדימה של כמה משטחים).
 */
export async function checkPalletChild(sql: Sql, plantId: string, parent: { woNo: string; qty: number; boxedHere: number } | null, snap: WoSnap, toStation: string): Promise<{ block: string; effects: string[]; firstId?: string }> {
  const c = (await sql<{ wo_no: string; qty: number; station: string | null; born: string | null; pallet_qty: number | null; own_qty: number | null; papers: number; last_id: string | null; last_kind: string | null; last_summary: string | null; last_at: string | null }>`
    select w.wo_no, w.qty,
           (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' limit 1) as station,
           (select pl.to_center from pallets pl where pl.dest_wo_id = w.id limit 1) as born,
           (select pl.qty from pallets pl where pl.dest_wo_id = w.id limit 1) as pallet_qty,
           (select pl.own_qty from pallets pl where pl.dest_wo_id = w.id limit 1) as own_qty,
           ((select count(*)::int from ship_scan_pallets sp where sp.wo_id = w.id)
            + (select count(*)::int from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled')) as papers,
           m.id as last_id, m.kind as last_kind, m.summary as last_summary, m.created_at::text as last_at
    from work_orders w
    left join lateral (
      select mv.id, mv.kind, mv.summary, mv.created_at from movements mv
      where mv.work_order_id = w.id and mv.plant_id = ${plantId} and mv.undone_at is null and mv.kind not in (select jsonb_array_elements_text(${JSON.stringify(UNDO_TRANSPARENT)}::jsonb))
      order by mv.created_at desc limit 1
    ) m on true
    where w.id = ${snap.palletChildId ?? ""} and w.plant_id = ${plantId}
  `)[0];
  if (!c) return { block: "", effects: [] };
  if (Number(c.papers) > 0) return { block: `לא ניתן לבטל — פקע המשטח ${c.wo_no} כבר נסרקה או יצאה בתעודת משלוח. קודם מוציאים אותה משם`, effects: [] };
  if (c.last_kind || (c.born && c.station && c.station !== c.born)) {
    const where = c.station ? `עכשיו ב${centerName(c.station)}` : c.born && c.born !== "מחסן" ? `סיימה את ${centerName(c.born)}` : "כבר לא בתחנה שאליה יצא";
    const last = c.last_kind ? `, תנועה אחרונה: "${MOVE_LABEL[c.last_kind] ?? c.last_kind}: ${c.last_summary}" (${plantClock(c.last_at ?? "")})` : "";
    return { block: `לא ניתן לבטל מהאמצע — פקע המשטח ${c.wo_no} כבר התחילה לעבוד: ${where}${last}. ביטול עכשיו ימחק כמות שכבר לא שם. קודם מבטלים מהקצה, בשאילתא של ${c.wo_no}`, effects: [], ...(c.last_id ? { firstId: c.last_id } : {}) };
  }
  // המאזן: מה יוצא מפקע המשטח, מה חוזר לפקע. לא נסגר — לא מבטלים
  const palletQty = Number(c.pallet_qty ?? c.qty);
  const effects: string[] = [];
  if (parent) {
    // מה שבתחנה: היתרה ומה שקיבל תווית מיכל (משטח לוקח קודם ממה שקיבל תווית). בצילום ישן אין — רק היתרה
    const parentNow = (snap.boxedHere === undefined ? parent.qty : parent.qty + parent.boxedHere) + (snap.passedOn ?? 0);
    const before = typeof snap.qty === "number" ? snap.qty + (snap.boxedHere ?? 0) : null;
    const comboMove = Boolean(snap.comboParts?.length);
    const off = comboMove ? "" : palletBalance({ parentNow, parentBefore: before, own: c.own_qty === null ? null : Number(c.own_qty), childQty: Number(c.qty), palletQty });
    if (off) return { block: `המאזן לא נסגר, הביטול לא רץ: ${off}`, effects };
    effects.push(`יוצא: ${palletQty.toLocaleString("he-IL")} מפקע המשטח ${c.wo_no}${c.station ? ` (${centerName(c.station)})` : ""} — הפקע נמחקת`);
    if (before !== null && !comboMove) {
      effects.push(`חוזר: ${(before - parentNow).toLocaleString("he-IL")} ל־${parent.woNo}${toStation ? ` (${centerName(toStation)})` : ""} · יתרה ${parentNow.toLocaleString("he-IL")} → ${before.toLocaleString("he-IL")}`);
    } else {
      effects.push(`הכמות חוזרת ל־${parent.woNo}`);
    }
  }
  const stops = await sql<{ machine: string | null }>`
    select (select mc.name from machines mc where mc.id = r.machine_id) as machine from runs r
    where r.work_order_id = ${snap.palletChildId ?? ""} and r.plant_id = ${plantId} and r.finished_at is null
  `;
  for (const stop of stops) effects.push(`העבודה הפתוחה על ${stop.machine ?? "המכונה"} נעצרת`);
  return { block: "", effects };
}

/** התנועה שמבטלים כדי לבטל את moveId: היא עצמה, או לאיחוד משטח — האיחוד בפקע שאליה אוחד. null: לא מתבטלת */
export async function stepOf(sql: Sql, plantId: string, moveId: string): Promise<UndoStep | null> {
  const m = (await sql<{ id: string; kind: string; summary: string; created_at: string; wo_no: string; work_order_id: string }>`
    select m.id, m.kind, m.summary, m.created_at::text as created_at, w.wo_no, m.work_order_id
    from movements m join work_orders w on w.id = m.work_order_id
    where m.id = ${moveId} and m.plant_id = ${plantId} and m.undone_at is null
  `)[0];
  if (!m) return null;
  const into = mergedAway(m.kind, m.summary);
  if (into) {
    // נרשמה מיד אחריה בפקע שאליה אוחד, והמשטח הזה בסיכום שלה ("2,700 מ־192891/5")
    const cands = await sql<{ id: string; summary: string }>`
      select t.id, t.summary from movements t join work_orders w on w.id = t.work_order_id
      where t.plant_id = ${plantId} and t.undone_at is null and t.kind in ('merge', 'combo_merge') and w.wo_no = ${into}
        and (t.summary like 'איחוד משטחים ב%' or t.summary like 'איחוד משטחי קומבינציה%')
        and t.created_at >= ${m.created_at}::timestamptz and t.created_at < ${m.created_at}::timestamptz + interval '5 minutes'
      order by t.created_at
    `;
    const target = cands.find((t) => mergeParts(t.summary).some((x) => x.woNo === m.wo_no));
    if (!target) return null;
    const parts = mergeParts(target.summary);
    const mine = parts.find((x) => x.woNo === m.wo_no)!;
    if (isMergeInto("merge", target.summary) && parts.length > 1) {
      // שאר המשטחים נשארים מאוחדים: יוצא רק זה
      const at = (await sql<{ created_at: string }>`select created_at::text as created_at from movements where id = ${target.id}`)[0]?.created_at ?? "";
      return {
        moveId: target.id,
        woNo: into,
        label: MOVE_LABEL.unmerge!,
        summary: `${mine.take.toLocaleString("he-IL")} של ${m.wo_no} יוצאים מ־${into}. שאר המשטחים נשארים מאוחדים`,
        at,
        unmerge: { woId: m.work_order_id, woNo: m.wo_no, take: mine.take },
      };
    }
    return stepOf(sql, plantId, target.id);
  }
  if (undoStuck(m.kind, m.summary) && !(m.kind === "legacy" && legacyTransfer(m.summary))) return null;
  return { moveId: m.id, woNo: m.wo_no, label: MOVE_LABEL[m.kind] ?? m.kind, summary: m.summary, at: m.created_at };
}

/** מה אוחד, מהסיכום: "איחוד משטחים בהדבקה: 15,000 מ־192891/3, 2,700 מ־192891/5 · 15,000 → 47,700" */
export function mergeParts(summary: string): { take: number; woNo: string }[] {
  const body = summary.slice(summary.indexOf(":") + 1).split(" · ")[0] ?? "";
  // לא מפצלים בפסיק: הוא גם בתוך המספר ("2,700"). 192891 15.11: הפיצול קרא 700 במקום 2,700
  return [...body.matchAll(/(\d[\d,]*) מ־([^\s,]+)/g)].map((hit) => ({ take: Number(hit[1]!.replace(/,/g, "")), woNo: hit[2]! }));
}

/**
 * איחוד משטחים שנרשם לפני 15.11: בצילום אין את הכמות שלפני ואת המשטחים שאוחדו. משלימים מהתנועות שנרשמו באותו רגע
 * ("אוחד לתוך <פקע> ב…: N · נסגרה") ומהסיכום ("· 15,000 → 47,700"). לא מסתדר — חוסמים.
 */
async function fillMergeSnap(sql: Sql, plantId: string, move: MoveRow, snap: WoSnap): Promise<string> {
  if (snap.merged?.length && typeof snap.qty === "number") return "";
  const num = (t: string) => Number(t.replace(/,/g, ""));
  const qty = /· ([\d,]+) → ([\d,]+)$/.exec(move.summary);
  const wo = (await sql<{ wo_no: string; gross_qty: number }>`select wo_no, gross_qty from work_orders where id = ${move.work_order_id} and plant_id = ${plantId}`)[0];
  if (!qty || !wo) return "אי אפשר לשחזר את האיחוד: חסרה הכמות שלפניו";
  const merged: NonNullable<WoSnap["merged"]> = [];
  const out: string[] = [];
  for (const part of mergeParts(move.summary)) {
    // התנועה "אוחד לתוך" של אותו משטח, שנרשמה רגע לפני
    const d = (await sql<{ id: string; work_order_id: string }>`
      select m.id, m.work_order_id from movements m join work_orders w on w.id = m.work_order_id
      where m.plant_id = ${plantId} and m.kind = 'merge' and m.undone_at is null and w.wo_no = ${part.woNo}
        and m.summary like ${`אוחד לתוך ${likePattern(wo.wo_no)} ב%`}
        and m.created_at <= ${move.created_at}::timestamptz and m.created_at > ${move.created_at}::timestamptz - interval '5 minutes'
      order by m.created_at desc limit 1
    `)[0];
    if (d) merged.push({ woId: d.work_order_id, woNo: part.woNo, take: part.take, moveId: d.id });
    else if (await wasUnmerged(sql, plantId, move, part.woNo)) out.push(part.woNo);
  }
  const before = num(qty[1]!);
  const added = num(qty[2]!) - before;
  const parts = mergeParts(move.summary);
  // כל המשטחים כבר הוצאו (192891, 15.11): נשאר רק להחזיר את הפקע למצב שלפני האיחוד
  if (!parts.length || merged.length + out.length !== parts.length || parts.reduce((sum, m) => sum + m.take, 0) !== added) {
    return "אי אפשר לשחזר את האיחוד: המשטחים שאוחדו לא מסתדרים עם הכמות שנרשמה";
  }
  snap.merged = merged;
  // משטח שכבר הוצא מהאיחוד: הכמות שלו כבר ירדה מהפקע, ולפני האיחוד היא ממילא לא הייתה בה
  snap.qty = before;
  snap.grossQty = Math.max(before, Number(wo.gross_qty) - added);
  return "";
}

/** המשטח כבר הוצא מהאיחוד הזה (תנועת "הוצאה מאיחוד" בפקע שאליה אוחד) */
async function wasUnmerged(sql: Sql, plantId: string, move: { work_order_id: string; created_at: string }, woNo: string): Promise<boolean> {
  const rows = await sql<{ id: string }>`
    select id from movements
    where work_order_id = ${move.work_order_id} and plant_id = ${plantId} and kind = 'unmerge' and undone_at is null
      and created_at > ${move.created_at}::timestamptz and summary like ${`%של ${likePattern(woNo)} %`}
    limit 1
  `;
  return rows.length > 0;
}

/** כמה פקעות פתוחות אחרות יש בהזמנה (לא מאוחדות). קובע אם ביטול שינוי תאריך חל על הפקע בלבד או על ההזמנה */
async function openSiblings(sql: Sql, plantId: string, orderId: string, woId: string): Promise<number> {
  const rows = await sql<{ n: number }>`
    select count(*)::int as n from work_orders
    where order_id = ${orderId} and plant_id = ${plantId} and id <> ${woId} and sheet_ups = 0
      and status in ('draft', 'released', 'held')
  `;
  return Number(rows[0]?.n ?? 0);
}

function plantClock(raw: string): string {
  return fmtDateTime(raw);
}

/**
 * מה יקרה בביטול התנועה, ומה חוסם אותו. משמש גם לדיאלוג (previewUndo) וגם לביצוע (undoMovement),
 * כך שהבדיקות בשרת והתצוגה תמיד זהות.
 */
export async function analyzeUndo(plantId: string, moveId: string): Promise<{ preview: UndoPreview; move: MoveRow | null }> {
  const sql = await getSql();
  const rows = await sql<MoveRow>`
    select id, kind, work_order_id, snapshot, undone_at::text as undone_at, created_at::text as created_at, summary
    from movements where id = ${moveId} and plant_id = ${plantId}
  `;
  const move = rows[0] ?? null;
  const preview: UndoPreview = {
    moveId,
    kind: move?.kind ?? "",
    label: MOVE_LABEL[move?.kind ?? ""] ?? move?.kind ?? "",
    summary: move?.summary ?? "",
    at: move?.created_at ?? "",
    fromStation: "",
    toStation: "",
    fromQty: 0,
    toQty: 0,
    fromStatus: "",
    toStatus: "",
    effects: [],
    warnings: [],
    block: "",
  };
  if (!move) return { preview: { ...preview, block: "התנועה לא נמצאה" }, move };
  if (move.undone_at) return { preview: { ...preview, block: `התנועה כבר בוטלה (${plantClock(move.undone_at)})` }, move };
  const oldTransfer = move.kind === "legacy" ? legacyTransfer(move.summary) : null;
  const stuck = undoStuck(move.kind, move.summary);
  if (stuck && !oldTransfer) {
    const first = mergedAway(move.kind, move.summary) ? await stepOf(sql, plantId, move.id) : null;
    return { preview: { ...preview, block: stuck, ...(first ? { first } : {}) }, move };
  }

  // הדפסה חוזרת לא משנה את מצב הפקע: אפשר לבטל את רישום ההדפסה בלי קשר לסדר
  if (move.kind === "reprint") return { preview: { ...preview, effects: ["רישום ההדפסה החוזרת יסומן כמבוטל. מה שהודפס לא נמחק"] }, move };
  // תיקון מלאי להזמנה (stock_fixes): לא תלוי במצב הפקע, ולכן בלי "מהקצה"
  if (move.kind === "stock") return { preview: { ...preview, effects: ["תיקון המלאי יבוטל: הכמות יורדת שוב ממה שבמחסן להזמנה. הפקע והתעודות לא משתנים"] }, move };

  // מהקצה בלבד: אסור שתהיה אחריה תנועה פתוחה שחוסמת. תנועת ביטול ותיעוד (מאפיין, מספר הזמנה, מייל, ישנה) לא חוסמות —
  // אחרי ביטול, התנועה שלפניו היא הקצה החדש
  const newer = await sql<{ id: string; kind: string; summary: string; created_at: string }>`
    select id, kind, summary, created_at::text as created_at from movements
    where work_order_id = ${move.work_order_id} and plant_id = ${plantId} and undone_at is null
      and kind not in (select jsonb_array_elements_text(${JSON.stringify(UNDO_TRANSPARENT)}::jsonb))
      and created_at > ${move.created_at}::timestamptz
    order by created_at desc
  `;
  if (newer.length) {
    const end = newer[0]!;
    const endStuck = undoStuck(end.kind, end.summary);
    // הבאה בשרשרת: זו שמיד אחריה. היא חסומה בתורה ע"י מה שאחריה, וכך כל השרשרת עד הקצה (previewUndo)
    const first = await stepOf(sql, plantId, newer[newer.length - 1]!.id);
    return {
      preview: {
        ...preview,
        ...(first ? { first } : {}),
        block:
          `חסום: ביטול רק מהקצה. אחריה נרשמה ${newer.length > 1 ? `${newer.length} תנועות; האחרונה: ` : ""}"${MOVE_LABEL[end.kind] ?? end.kind}: ${end.summary}" (${plantClock(end.created_at)}). ` +
          (endStuck ? `התנועה הזו לא מתבטלת (${endStuck}), ולכן גם מה שלפניה נשאר` : "קודם מבטלים אותה"),
      },
      move,
    };
  }

  const wo = await readWo(plantId, move.work_order_id);
  const curRuns = await sql<{ good_qty: number }>`select good_qty from runs where work_order_id = ${wo.id} and plant_id = ${plantId}`;
  preview.fromStation = activeCenter(wo.steps);
  preview.fromQty = goodOf(curRuns);
  preview.fromStatus = wo.status;

  // אזהרות: תעודות משלוח על ההזמנה, שילוט/מדבקות שכבר הודפסו
  const notes = await sql<{ doc_no: string; status: string }>`
    select distinct d.doc_no, d.status from deliveries d join delivery_lines l on l.delivery_id = d.id
    where l.order_id = ${wo.orderId} and d.plant_id = ${plantId} and d.status <> 'cancelled'
  `;
  if (notes.length) {
    preview.warnings.push(`על ההזמנה כבר יצאו תעודות משלוח: ${notes.map((n) => docLabel(n.doc_no)).join(", ")}. הביטול לא משנה אותן`);
  }
  const printed = await sql<{ n: number }>`
    select count(*)::int as n from movements
    where work_order_id = ${wo.id} and plant_id = ${plantId} and undone_at is null and kind in ('pallet', 'box', 'reprint')
  `;
  if (Number(printed[0]?.n) > 0 && move.kind !== "box" && move.kind !== "pallet") {
    preview.warnings.push("לפקע הזו כבר הודפסו שילוט או מדבקות. מה שהודפס לא מתבטל — כדאי לבדוק שהוא לא יוצא ללקוח");
  }

  // העברה שדווחה בישנה: אין לה צילום מצב. חוזרים לתחנה הקודמת בניתוב (בעלים 1.11: "לחזור אחורה לפי הניתוב")
  if (oldTransfer) {
    const sync = (await sql<{ mode: string | null; synced: boolean }>`
      select (select mode from legacy_sync where plant_id = ${plantId}) as mode, w.legacy_sync as synced from work_orders w where w.id = ${wo.id}
    `)[0];
    if (!legacyDisconnected(sync?.mode, Boolean(sync?.synced))) {
      return { preview: { ...preview, block: "המערכת הישנה עדיין מחוברת, והסנכרון היה מחזיר את התנועה. אחרי ההתנתקות (ניהול ← מערכת ישנה) אפשר לבטל" }, move };
    }
    const laterMove = await sql<{ summary: string }>`
      select summary from movements
      where work_order_id = ${wo.id} and plant_id = ${plantId} and undone_at is null and kind = 'legacy' and summary like 'העברה:%' and created_at > ${move.created_at}::timestamptz
      order by created_at desc limit 1
    `;
    if (laterMove[0]) return { preview: { ...preview, block: `ביטול רק מהקצה: קודם מבטלים את "${laterMove[0].summary}"` }, move };
    // מנה מתוך כמה, או העברה בתוך התחנה: הפקע נשארת, ורק הכמות יורדת מהדיווח
    const others = await sql<{ id: string; summary: string }>`
      select id, summary from movements
      where work_order_id = ${wo.id} and plant_id = ${plantId} and undone_at is null and kind = 'legacy' and summary like 'העברה:%' and id <> ${move.id}
    `;
    if (partialTransfer(oldTransfer, others.flatMap((o) => legacyTransfer(o.summary) ?? []))) {
      preview.legacyStays = true;
      preview.toStation = preview.fromStation;
      preview.toQty = preview.fromQty;
      preview.toStatus = wo.status;
      preview.effects.push(`המנה הזו (${oldTransfer.qty.toLocaleString("he-IL")} יח׳) יורדת מהדיווח, והפקע נשארת איפה שהיא`);
      preview.effects.push("מעכשיו הפקע מתעדכנת רק כאן, לא מהמערכת הישנה");
      return { preview, move };
    }
    const infoIds = await infoCenters(sql, plantId);
    const target = legacyUndoTarget(wo.steps, infoIds);
    if (!target) return { preview: { ...preview, block: "הפקע בתחנה הראשונה בניתוב: אין תחנה לחזור אליה" }, move };
    if (!target.back) {
      // אין תחנה לפני (גם נייר מדולג בדרך חזרה, בעלים 5.11): מה שיצא מהפתיחה חוזר למסך השחרור. בן של גיליון ומשטח לא חוזרים לשם לבד
      const part = (await sql<{ part: boolean }>`
        select exists (select 1 from wo_parts where child_wo_id = ${wo.id}) or exists (select 1 from pallets where dest_wo_id = ${wo.id}) as part
      `)[0]?.part;
      if (part || wo.status === "cancelled" || !leftOpening(oldTransfer, infoIds.map(centerName))) {
        return { preview: { ...preview, block: "הפקע בתחנה הראשונה בניתוב: אין תחנה לחזור אליה" }, move };
      }
      const kids = await sql<{ wo_no: string }>`
        select c.wo_no from wo_parts p join work_orders c on c.id = p.child_wo_id
        where p.parent_wo_id = ${wo.id} and c.status not in ('held', 'draft', 'cancelled')
        order by c.wo_no
      `;
      if (kids.length) return { preview: { ...preview, block: `לא ניתן לבטל — פקעות הבנים כבר עבדו אחרי הפיצול: ${kids.map((k) => k.wo_no).join(" · ")}. ביטול היה מנתק אותן מהעבודה שנעשתה` }, move };
      preview.toRelease = true;
      preview.toStation = "";
      preview.toQty = 0;
      preview.toStatus = "draft";
      preview.effects.push("הפקע חוזרת למסך השחרור, ומשם משחררים אותה מחדש");
      if (preview.fromQty) preview.effects.push(`הדיווח מהישנה בתחנה הזו (${preview.fromQty.toLocaleString("he-IL")} יח׳) יורד, ומדווחים בה מחדש`);
      preview.effects.push("מעכשיו הפקע מתעדכנת רק כאן, לא מהמערכת הישנה");
      return { preview, move };
    }
    const report = await sql<{ good: number }>`
      select coalesce(sum(good_qty), 0)::int as good from runs where step_id = ${target.back.id} and plant_id = ${plantId} and id like 'lgr-%'
    `;
    const back = Number(report[0]?.good ?? 0);
    preview.toStation = target.back.centerId;
    preview.toQty = preview.fromQty - back;
    preview.toStatus = wo.status === "done" ? "released" : wo.status;
    preview.effects.push(`הפקע חוזרת ל${centerName(target.back.centerId)}, לפי הניתוב`);
    if (back) preview.effects.push(`הדיווח מהישנה בתחנה הזו (${back.toLocaleString("he-IL")} יח׳) יורד, ומדווחים בה מחדש`);
    preview.effects.push("מעכשיו הפקע מתעדכנת רק כאן, לא מהמערכת הישנה");
    return { preview, move };
  }

  if (move.kind === "sheet") {
    let body: { originals?: { wo_no: string }[] } = {};
    try {
      body = JSON.parse(move.snapshot) as typeof body;
    } catch {
      return { preview: { ...preview, block: "אי אפשר לשחזר את הגיליון" }, move };
    }
    if (wo.status !== "draft") return { preview: { ...preview, block: "הגיליון כבר שוחרר לרצפה. ביטול רק לפני השחרור" }, move };
    const kids = await sql<{ wo_no: string; runs: number; moves: number }>`
      select w.wo_no,
             (select count(*)::int from runs r where r.work_order_id = w.id) as runs,
             (select count(*)::int from movements m where m.work_order_id = w.id and m.undone_at is null) as moves
      from wo_parts p join work_orders w on w.id = p.child_wo_id where p.parent_wo_id = ${wo.id}
    `;
    const busy = kids.filter((k) => k.runs > 0 || k.moves > 0);
    if (busy.length) return { preview: { ...preview, block: `לא ניתן לבטל — כבר נרשמו תנועות על התת־פקעות: ${busy.map((k) => k.wo_no).join(", ")}` }, move };
    preview.toStation = "";
    preview.toQty = 0;
    preview.toStatus = "draft";
    preview.effects.push(`הפקע המאוחדת ${wo.woNo} תבוטל, והפקעות ${(body.originals ?? []).map((o) => o.wo_no).join(", ")} יחזרו לשחרור כמו שהיו (כמות ותהליך)`);
    return { preview, move };
  }
  if (move.kind === "box") {
    let body: { batchId?: string; totalQty?: number; took?: number } = {};
    try {
      body = JSON.parse(move.snapshot) as typeof body;
    } catch {
      return { preview: { ...preview, block: "אי אפשר לשחזר את התוויות" }, move };
    }
    if (!body.batchId || !body.totalQty) return { preview: { ...preview, block: "תנועה ישנה: אי אפשר לבטל תוויות מיכל שהונפקו לפני העדכון" }, move };
    preview.toStation = preview.fromStation;
    preview.toQty = preview.fromQty;
    preview.toStatus = wo.status;
    // תנועה מלפני 3.11, בלי took: בפקע שמיגרציה 0150 החזירה לה את הכמות, רק מה שעוד רשום כתווית. בכל פקע אחרת הכל ירד מהיתרה וחוזר אליה
    const raised = (await sql<{ id: string }>`select id from movements where id = ${`lgb-${wo.id}`} and plant_id = ${plantId}`)[0];
    preview.effects.push(`תוויות המיכל של המנה הזו יבוטלו (הקודים לא ייסרקו יותר), ויתרת הפקע תגדל ב־${Number(body.took ?? (raised ? Math.min(body.totalQty, wo.boxedHere) : body.totalQty)).toLocaleString("he-IL")}`);
    return { preview, move };
  }
  if (move.kind === "slip") {
    let body: { fromDate?: string; orderId?: string; fromWaiting?: boolean; toWaiting?: boolean; twin?: { jobNo?: string } } = {};
    try {
      body = JSON.parse(move.snapshot) as typeof body;
    } catch {
      return { preview: { ...preview, block: "אי אפשר לשחזר את תאריך האספקה" }, move };
    }
    preview.toStation = preview.fromStation;
    preview.toQty = preview.fromQty;
    preview.toStatus = wo.status;
    const others = body.orderId ? await openSiblings(sql, plantId, body.orderId, move.work_order_id) : 0;
    preview.effects.push(
      body.fromWaiting
        ? `ההזמנה תחזור ל"${DUE_WAITING_TEXT}"${others ? ` — גם ${others} פקעות נוספות בהזמנה` : ""}`
        : body.fromDate
          ? `תאריך האספקה של הפקע הזו יחזור ל־${fmtDate(body.fromDate)}${others ? ` · ${others} פקעות נוספות בהזמנה נשארות ${body.toWaiting ? `"${DUE_WAITING_TEXT}"` : "בתאריך החדש"}` : ""}`
          : "הדחייה תבוטל",
    );
    // פקע דו־צדדית: השינוי חל על שני הצדדים — גם הביטול (כשההזמנה עצמה חוזרת)
    if (body.twin?.jobNo && (body.fromWaiting || !others)) preview.effects.push(`גם הצד השני (${body.twin.jobNo}) חוזר`);
    return { preview, move };
  }

  let snap: WoSnap;
  try {
    snap = JSON.parse(move.snapshot) as WoSnap;
  } catch {
    return { preview: { ...preview, block: "אי אפשר לשחזר את התנועה" }, move };
  }
  if (!snap || !Array.isArray(snap.steps) || !Array.isArray(snap.runs)) return { preview: { ...preview, block: "אי אפשר לשחזר את התנועה" }, move };
  if (isMergeInto(move.kind, move.summary)) {
    const bad = await fillMergeSnap(sql, plantId, move, snap);
    if (bad) return { preview: { ...preview, block: bad }, move };
    // הביצוע (undoFromSnap) משחזר מהצילום המלא
    move.snapshot = JSON.stringify(snap);
  }
  preview.toStation = activeCenter(snap.steps);
  preview.toQty = goodOf(snap.runs);
  preview.toStatus = snap.status;

  // ביטול רק מחזיר לתחנה (בעלים 5.11), ולא תלוי במכונה. מה שעובד בתחנה אחרת נעצר, והחלון אומר את זה
  const backStep = snap.steps.find((s) => s.status === "active")?.id ?? "";
  const stops = await sql<{ machine: string | null }>`
    select (select mc.name from machines mc where mc.id = r.machine_id) as machine
    from runs r where r.work_order_id = ${wo.id} and r.plant_id = ${plantId} and r.finished_at is null and (r.step_id <> ${backStep} or ${snap.status !== "released"}::boolean)
  `;
  for (const stop of stops) preview.effects.push(`העבודה הפתוחה על ${stop.machine ?? "המכונה"} נעצרת`);

  if (snap.palletChildId) {
    const child = await checkPalletChild(sql, plantId, { woNo: wo.woNo, qty: wo.qty, boxedHere: wo.boxedHere }, snap, preview.toStation);
    if (child.block) {
      const first = child.firstId ? await stepOf(sql, plantId, child.firstId) : null;
      return { preview: { ...preview, block: child.block, ...(first ? { first } : {}) }, move };
    }
    preview.effects.push(...child.effects);
  }
  // משטח של קומבינציה שיצא מהשטאנץ: הבנים כבר בתחנה הבאה. מבטלים רק אם אף אחד מהם לא עבד, אחרת הביטול מוחק עבודה שנעשתה
  const outOfDie = (snap.comboParts ?? []).filter((c) => c.released);
  if (outOfDie.length) {
    const kids = await sql<{ wo_no: string; runs: number; moves: number; scans: number; notes: number; last: string | null }>`
      select w.wo_no,
             (select count(*)::int from runs r where r.work_order_id = w.id) as runs,
             (select count(*)::int from movements m where m.work_order_id = w.id and m.undone_at is null and m.kind <> 'split' and m.kind not in (select jsonb_array_elements_text(${JSON.stringify(UNDO_TRANSPARENT)}::jsonb))) as moves,
             (select count(*)::int from ship_scan_pallets sp where sp.wo_id = w.id) as scans,
             ((select count(*)::int from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled')
              + (select count(*)::int from delivery_lines l join deliveries d on d.id = l.delivery_id where l.order_id = w.order_id and d.status <> 'cancelled' and d.created_at > ${move.created_at}::timestamptz)) as notes,
             (select m.summary from movements m where m.work_order_id = w.id and m.undone_at is null and m.kind <> 'split' and m.kind not in (select jsonb_array_elements_text(${JSON.stringify(UNDO_TRANSPARENT)}::jsonb)) order by m.created_at desc limit 1) as last
      from work_orders w
      where w.id in (select jsonb_array_elements_text(${JSON.stringify(outOfDie.map((c) => c.subId ?? c.childId))}::jsonb)) and w.plant_id = ${plantId}
      order by w.wo_no
    `;
    const busy = kids.filter((k) => k.runs > 0 || k.moves > 0 || k.scans > 0 || k.notes > 0);
    if (busy.length) {
      return {
        preview: {
          ...preview,
          block: `לא ניתן לבטל — הבנים כבר עבדו אחרי השטאנץ: ${busy.map((k) => `${k.wo_no}${k.last ? ` (${k.last})` : k.notes > 0 ? " (יצאה תעודת משלוח)" : k.scans > 0 ? " (נסרק לתעודה)" : ""}`).join(" · ")}. ביטול היה מוחק את העבודה שנעשתה`,
        },
        move,
      };
    }
    preview.effects.push(`${kids.map((k) => k.wo_no).join(", ")} ייצאו מהתחנה הבאה, והכמות תחזור לגיליון ולבנים`);
  }
  for (const m of snap.comboMerge ?? []) preview.effects.push(`${m.woNo} חוזר לתחנה עם ${m.qty.toLocaleString("he-IL")}, והבנים שלו חוזרים איתו`);
  // משטח שאוחד: הכמות חוזרת לתת־פק״עות שנתנו אותה — רק אם לא נרשם בהן דבר אחרי האיחוד
  for (const m of snap.merged ?? []) {
    const gone = (await sql<{ open: boolean }>`select (undone_at is null) as open from movements where id = ${m.moveId}`)[0];
    if (!gone?.open) continue; // הוצא מהאיחוד קודם, או שבוטל
    const later = await sql<{ id: string }>`
      select id from movements
      where work_order_id = ${m.woId} and plant_id = ${plantId} and undone_at is null and kind not in (select jsonb_array_elements_text(${JSON.stringify(UNDO_TRANSPARENT)}::jsonb))
        and created_at > (select created_at from movements where id = ${m.moveId})
      order by created_at
    `;
    if (later.length) {
      const first = await stepOf(sql, plantId, later[0]!.id);
      return { preview: { ...preview, block: `לא ניתן לבטל — ב־${m.woNo} נרשמו תנועות אחרי האיחוד. קודם מבטלים אותן שם`, ...(first ? { first } : {}) }, move };
    }
    preview.effects.push(isMergeInto(move.kind, move.summary) ? `${m.woNo} חוזר לתחנה עם ${m.take.toLocaleString("he-IL")}` : `${m.take.toLocaleString("he-IL")} יחזרו ל־${m.woNo}`);
  }

  // פקע מאוחדת שפוצלה בשטאנץ: אפשר לאחד חזרה רק אם אף בן לא עבד
  const dieDone = splitStepOf(snap.steps)?.status === "done";
  if (!dieDone) {
    const kids = await sql<{ wo_no: string; status: string; runs: number; moves: number; last: string | null }>`
      select w.wo_no, w.status,
             (select count(*)::int from runs r where r.work_order_id = w.id) as runs,
             (select count(*)::int from movements m where m.work_order_id = w.id and m.undone_at is null and m.kind <> 'split' and m.kind not in (select jsonb_array_elements_text(${JSON.stringify(UNDO_TRANSPARENT)}::jsonb))) as moves,
             (select m.summary from movements m where m.work_order_id = w.id and m.undone_at is null and m.kind <> 'split' and m.kind not in (select jsonb_array_elements_text(${JSON.stringify(UNDO_TRANSPARENT)}::jsonb)) order by m.created_at desc limit 1) as last
      from wo_parts p join work_orders w on w.id = p.child_wo_id
      where p.parent_wo_id = ${wo.id} and w.plant_id = ${plantId}
      order by w.wo_no
    `;
    const busy = kids.filter((k) => k.runs > 0 || k.moves > 0);
    if (busy.length) {
      return {
        preview: {
          ...preview,
          block: `לא ניתן לבטל — פקעות הבנים כבר עבדו אחרי הפיצול: ${busy.map((k) => `${k.wo_no}${k.last ? ` (${k.last})` : ""}`).join(" · ")}. ביטול היה מנתק אותן מהעבודה שנעשתה`,
        },
        move,
      };
    }
    const released = kids.filter((k) => k.status === "released");
    if (released.length) preview.effects.push(`פקעות הבנים ${released.map((k) => k.wo_no).join(", ")} יחזרו להמתנה לפיצול, והפקע המאוחדת תיפתח שוב`);
  }
  return { preview, move };
}

/**
 * מה מבטלים לפני, לפי הסדר (בעלים 15.11, 192891: "צריך לתת אפשרויות ביטול של מה שצריך לפקע המדוברת"): הולכים מהתנועה החסומה
 * לזו שחוסמת אותה, גם בפקע אחרת (משטח שאוחד, פקע משטח שהמשיכה), עד תנועה שמתבטלת עכשיו. מוחזר מהראשונה לביטול.
 * אחרונה שחסומה בלי המשך (משלוח, תעודה) — נשארת עם הסיבה, ואז אין מה לבטל מכאן.
 */
export async function undoChain(plantId: string, moveId: string, first: UndoStep): Promise<UndoStep[]> {
  const chain: UndoStep[] = [];
  const seen = new Set([moveId]);
  let next: UndoStep | undefined = first;
  while (next && chain.length < 20 && !seen.has(next.moveId + (next.unmerge?.woId ?? ""))) {
    seen.add(next.moveId + (next.unmerge?.woId ?? ""));
    const p: UndoPreview = next.unmerge ? await analyzeUnmerge(plantId, next.moveId, next.unmerge.woId) : (await analyzeUndo(plantId, next.moveId)).preview;
    chain.push(p.block && !p.first ? { ...next, block: p.block } : next);
    next = p.block ? p.first : undefined;
  }
  return chain.reverse();
}

export const previewUndo = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([trialAuthMiddleware])
  .handler(async ({ data: moveId, context }): Promise<Result<UndoPreview>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { trial: true });
      requireManager(member);
      const { preview } = await analyzeUndo(member.plantId, moveId);
      if (preview.block && preview.first) preview.chain = await undoChain(member.plantId, moveId, preview.first);
      return preview;
    });
  });

/** ביטול שמשחזר מצילום: מה שלפני התנועה, עם המשטח, הבנים והחלוקה שלו. בתוך הטרנזקציה של הקורא */
export async function undoFromSnap(tx: Sql, member: { plantId: string; userId: string }, move: { id: string; work_order_id: string; summary: string; snapshot: string }, reason: string) {
  const snap = JSON.parse(move.snapshot) as WoSnap;
  const openBefore = await openRunsOf(member.plantId, move.work_order_id, tx);
  await applySnap(member.plantId, move.work_order_id, settledSnap(snap, openBefore), tx);
  await settleRuns(member.plantId, move.work_order_id, snap, openBefore, tx);
  if (snap.comboParts?.length) await restoreComboParts(tx, member.plantId, move.work_order_id, snap.comboParts);
  for (const m of snap.comboMerge ?? []) {
    for (const p of m.parts) {
      await tx`update wo_parts set qty = qty - ${p.partQty} where id = ${p.tPartId} and plant_id = ${member.plantId}`;
      await tx`update work_orders set qty = qty - ${p.kidQty}, gross_qty = gross_qty - ${p.kidGross} where id = ${p.tKidId} and plant_id = ${member.plantId}`;
      await tx`update work_orders set status = 'held' where id = ${p.dKidId} and plant_id = ${member.plantId} and status = 'cancelled'`;
      if (p.swap) {
        // הפקעות הראשיות חוזרות למשטח שלהן
        await tx`update wo_parts set child_wo_id = case when id = ${p.tPartId} then ${p.swap.tKid} else ${p.swap.dKid} end where id in (${p.tPartId}, ${p.swap.dPartId}) and plant_id = ${member.plantId}`;
        await tx`update work_orders set linked = ${p.swap.tLinked} where id = ${p.swap.tKid} and plant_id = ${member.plantId}`;
        await tx`update work_orders set linked = ${p.swap.dLinked} where id = ${p.swap.dKid} and plant_id = ${member.plantId}`;
      }
    }
    await applySnap(member.plantId, m.woId, m.snap, tx);
    await tx`update movements set undone_at = now(), undone_by = ${member.userId} where id = ${m.moveId} and plant_id = ${member.plantId} and undone_at is null`;
  }
  if (snap.palletChildId) {
    // מבלט שעל המכונה בשביל הבן חוזר למחסן
    const dieIds = await dieCenters(tx, member.plantId);
    const onDie = await tx<{ id: string }>`select r.id from runs r join route_steps s on s.id = r.step_id where r.work_order_id = ${snap.palletChildId} and r.plant_id = ${member.plantId} and r.finished_at is null and s.center_id = any(${dieIds}) limit 1`;
    if (onDie[0]) await dieOnMachine(tx, member.plantId, snap.palletChildId, false);
    await tx`delete from pallets where dest_wo_id = ${snap.palletChildId} and plant_id = ${member.plantId}`;
    await tx`delete from work_orders where id = ${snap.palletChildId} and plant_id = ${member.plantId}`;
  }
  for (const m of snap.merged ?? []) {
    const row = (await tx<{ snapshot: string }>`
      update movements set undone_at = now(), undone_by = ${member.userId}
      where id = ${m.moveId} and plant_id = ${member.plantId} and undone_at is null
      returning snapshot
    `)[0];
    if (!row) continue;
    const donorSnap = (typeof row.snapshot === "string" ? JSON.parse(row.snapshot) : row.snapshot) as WoSnap;
    // איחוד משטחים מלפני 15.11: בצילום של המשטח אין כמות — כולה עברה באיחוד
    const intoMerge = move.summary.startsWith("איחוד משטחים ב");
    if (intoMerge && typeof donorSnap.qty !== "number") donorSnap.qty = m.take;
    const before = await captureSnap(member.plantId, m.woId, tx);
    await applySnap(member.plantId, m.woId, donorSnap, tx);
    const into = intoMerge ? ((await tx<{ wo_no: string }>`select wo_no from work_orders where id = ${move.work_order_id} and plant_id = ${member.plantId}`)[0]?.wo_no ?? "") : "";
    const text = intoMerge
      ? `ביטול איחוד: ${m.take.toLocaleString("he-IL")} חזרו מ־${into}, הפקע חזרה לתחנה`
      : `ביטול איחוד: ${m.take.toLocaleString("he-IL")} חזרו מהמשטח שבוטל ב־${move.summary.split(" · ")[0]}`;
    await tx`
      insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
      values (${crypto.randomUUID()}, ${member.plantId}, ${m.woId}, 'undo', ${`${text}${reason ? ` · סיבה: ${reason}` : ""}`.slice(0, 900)}, ${member.userId}, ${JSON.stringify(before)})
    `;
  }
  const dieDone = splitStepOf(snap.steps)?.status === "done";
  if (!dieDone) await holdSplit(member.plantId, move.work_order_id, tx);
}

/**
 * הוצאת משטח אחד מאיחוד משטחים (בעלים 15.11, 192891: "ביטול יבטל את כל הפיצול"): 192891/5 אוחד עם /3 ו־/4 לתוך /1,
 * וצריך לבטל רק אותו. היתרה של הפקע שאליה אוחד יורדת בכמות שלו, והוא חוזר לתחנה עם הכמות שלו; שאר המשטחים נשארים מאוחדים.
 * רק מהקצה של הפקע שאליה אוחד (אחרי האיחוד לא נרשם בה דבר), כדי שצילומים של תנועות מאוחרות לא יחזירו את הכמות.
 * נרשמת תנועת "הוצאה מאיחוד" שקופה: ביטול האיחוד כולו אחר כך מחזיר את הפקע לכמות שלפני האיחוד, ואת שאר המשטחים.
 */
async function unmergeFacts(sql: Sql, plantId: string, mergeId: string, donorId: string) {
  const merge = (await sql<{ id: string; work_order_id: string; kind: string; summary: string; created_at: string; undone_at: string | null }>`
    select id, work_order_id, kind, summary, created_at::text as created_at, undone_at::text as undone_at from movements where id = ${mergeId} and plant_id = ${plantId}
  `)[0];
  const target = merge ? (await sql<{ id: string; wo_no: string; qty: number; gross_qty: number; status: string }>`
    select id, wo_no, qty, gross_qty, status from work_orders where id = ${merge.work_order_id} and plant_id = ${plantId}
  `)[0] : undefined;
  const donor = (await sql<{ id: string; wo_no: string }>`select id, wo_no from work_orders where id = ${donorId} and plant_id = ${plantId}`)[0];
  const donorMove = target && donor ? (await sql<{ id: string; snapshot: string; created_at: string }>`
    select id, snapshot, created_at::text as created_at from movements
    where work_order_id = ${donor.id} and plant_id = ${plantId} and kind = 'merge' and undone_at is null
      and summary like ${`אוחד לתוך ${likePattern(target.wo_no)} ב%`}
    order by created_at desc limit 1
  `)[0] : undefined;
  const take = merge && donor ? mergeParts(merge.summary).find((x) => x.woNo === donor.wo_no)?.take ?? 0 : 0;
  return { merge, target, donor, donorMove, take };
}

export async function analyzeUnmerge(plantId: string, mergeId: string, donorId: string): Promise<UndoPreview> {
  const sql = await getSql();
  const f = await unmergeFacts(sql, plantId, mergeId, donorId);
  const preview: UndoPreview = {
    moveId: mergeId,
    kind: "unmerge",
    label: MOVE_LABEL.unmerge!,
    summary: f.merge?.summary ?? "",
    at: f.merge?.created_at ?? "",
    fromStation: "",
    toStation: "",
    fromQty: 0,
    toQty: 0,
    fromStatus: "",
    toStatus: "",
    effects: [],
    warnings: [],
    block: "",
  };
  if (!f.merge || f.merge.undone_at || !isMergeInto(f.merge.kind, f.merge.summary)) return { ...preview, block: "האיחוד לא נמצא, או שכבר בוטל" };
  if (!f.target || !f.donor || !f.donorMove || !f.take) return { ...preview, block: "המשטח הזה כבר לא באיחוד" };
  const newer = await sql<{ id: string; kind: string; summary: string; created_at: string }>`
    select id, kind, summary, created_at::text as created_at from movements
    where work_order_id = ${f.target.id} and plant_id = ${plantId} and undone_at is null
      and kind not in (select jsonb_array_elements_text(${JSON.stringify(UNDO_TRANSPARENT)}::jsonb))
      and created_at > ${f.merge.created_at}::timestamptz
    order by created_at desc
  `;
  if (newer.length) {
    const end = newer[0]!;
    const first = await stepOf(sql, plantId, newer[newer.length - 1]!.id);
    return {
      ...preview,
      ...(first ? { first } : {}),
      block: `חסום: ב־${f.target.wo_no} נרשמו תנועות אחרי האיחוד; האחרונה: "${MOVE_LABEL[end.kind] ?? end.kind}: ${end.summary}" (${plantClock(end.created_at)}). קודם מבטלים אותן`,
    };
  }
  const later = await sql<{ id: string }>`
    select id from movements
    where work_order_id = ${f.donor.id} and plant_id = ${plantId} and undone_at is null
      and kind not in (select jsonb_array_elements_text(${JSON.stringify(UNDO_TRANSPARENT)}::jsonb))
      and created_at > ${f.donorMove.created_at}::timestamptz
  `;
  if (later.length) return { ...preview, block: `ב־${f.donor.wo_no} נרשמו תנועות אחרי האיחוד` };
  const wo = await readWo(plantId, f.target.id);
  const station = activeCenter(wo.steps);
  if (f.target.status !== "released" || !station) return { ...preview, block: `${f.target.wo_no} לא בתחנה` };
  const qty = Number(f.target.qty);
  if (qty < f.take) return { ...preview, block: `ב־${f.target.wo_no} נשארו ${qty.toLocaleString("he-IL")}, פחות מ־${f.take.toLocaleString("he-IL")} של ${f.donor.wo_no}` };
  const runs = await sql<{ good_qty: number }>`select good_qty from runs where work_order_id = ${f.target.id} and plant_id = ${plantId}`;
  preview.fromStation = station;
  preview.toStation = station;
  preview.fromQty = goodOf(runs);
  preview.toQty = preview.fromQty;
  preview.fromStatus = f.target.status;
  preview.toStatus = f.target.status;
  const rest = mergeParts(f.merge.summary).filter((x) => x.woNo !== f.donor!.wo_no);
  preview.effects.push(`יוצא מ־${f.target.wo_no}: ${f.take.toLocaleString("he-IL")} · יתרה ${qty.toLocaleString("he-IL")} → ${(qty - f.take).toLocaleString("he-IL")}`);
  preview.effects.push(`${f.donor.wo_no} חוזר ל${centerName(station)} עם ${f.take.toLocaleString("he-IL")}`);
  if (rest.length) preview.effects.push(`נשארים מאוחדים ב־${f.target.wo_no}: ${rest.map((x) => x.woNo).join(", ")}`);
  return preview;
}

export const previewUnmerge = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { moveId: str(o.moveId, 80), woId: str(o.woId, 80) };
  })
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<UndoPreview>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { trial: true });
      requireManager(member);
      const preview = await analyzeUnmerge(member.plantId, data.moveId, data.woId);
      if (preview.block && preview.first) preview.chain = await undoChain(member.plantId, data.moveId + data.woId, preview.first);
      return preview;
    });
  });

export const unmergePallet = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { moveId: str(o.moveId, 80), woId: str(o.woId, 80), reason: str(o.reason, 300).trim() };
  })
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { trial: true });
      await assertTrialOpen(member.plantId);
      requireManager(member);
      if (data.reason.length < 3) throw new MesError("חובה לכתוב סיבת ביטול");
      const preview = await analyzeUnmerge(member.plantId, data.moveId, data.woId);
      if (preview.block) throw new MesError(preview.block);
      await withTransaction(async (tx) => {
        const f = await unmergeFacts(tx, member.plantId, data.moveId, data.woId);
        if (!f.target || !f.donor || !f.donorMove || !f.take) throw new MesError("המשטח הזה כבר לא באיחוד");
        const qty = Number(f.target.qty);
        const took = await tx<{ id: string }>`
          update work_orders set qty = qty - ${f.take}, gross_qty = greatest(qty - ${f.take}, gross_qty - ${f.take})
          where id = ${f.target.id} and plant_id = ${member.plantId} and qty = ${qty} and status = 'released'
          returning id
        `;
        if (!took[0]) throw new MesError("הכמות בפקע השתנתה בינתיים. רעננו ונסו שוב");
        const mark = await tx<{ id: string }>`
          update movements set undone_at = now(), undone_by = ${member.userId} where id = ${f.donorMove.id} and plant_id = ${member.plantId} and undone_at is null returning id
        `;
        if (!mark[0]) throw new MesError("המשטח כבר הוצא מהאיחוד");
        const donorSnap = (typeof f.donorMove.snapshot === "string" ? JSON.parse(f.donorMove.snapshot) : f.donorMove.snapshot) as WoSnap;
        if (typeof donorSnap.qty !== "number") donorSnap.qty = f.take;
        const before = await captureSnap(member.plantId, f.donor.id, tx);
        await applySnap(member.plantId, f.donor.id, donorSnap, tx);
        const why = ` · סיבה: ${data.reason}`;
        await tx`
          insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
          values (${crypto.randomUUID()}, ${member.plantId}, ${f.donor.id}, 'undo',
                  ${`ביטול איחוד: ${f.take.toLocaleString("he-IL")} חזרו מ־${f.target.wo_no}, הפקע חזרה לתחנה${why}`.slice(0, 900)}, ${member.userId}, ${JSON.stringify(before)})
        `;
        await tx`
          insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
          values (${crypto.randomUUID()}, ${member.plantId}, ${f.target.id}, 'unmerge',
                  ${`הוצאה מאיחוד: ${f.take.toLocaleString("he-IL")} של ${f.donor.wo_no} חזרו אליה · ${qty.toLocaleString("he-IL")} → ${(qty - f.take).toLocaleString("he-IL")}${why}`.slice(0, 900)}, ${member.userId}, '{}')
        `;
      });
      return true;
    });
  });

/**
 * ביטול תנועה מהקצה (התנועה הפתוחה האחרונה), עם סיבה (חובה). הכל בטרנזקציה אחת:
 * שחזור המצב (תחנה וכמות שלפני התנועה), התנועה המקורית מסומנת "בוטלה" (לא נמחקת), ונרשמת תנועת נגד "ביטול תנועה"
 * עם הסיבה. תנועת הנגד היא תיעוד ולא חוסמת: אחריה התנועה שלפני היא הקצה החדש (rules/undo).
 */
export const undoMovement = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    if (typeof input === "string") return { id: str(input, 80), reason: "" };
    const o = obj(input);
    return { id: str(o.id, 80), reason: str(o.reason, 300) };
  })
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { trial: true });
      await assertTrialOpen(member.plantId);
      requireManager(member);
      const { preview, move } = await analyzeUndo(member.plantId, data.id);
      if (!move || preview.block) throw new MesError(preview.block || "התנועה לא נמצאה");
      const reason = data.reason.trim();
      if (move.kind !== "reprint" && reason.length < 3) throw new MesError("חובה לכתוב סיבת ביטול");
      const counterSnap = await captureSnap(member.plantId, move.work_order_id);
      const backTo = preview.toStation ? centerName(preview.toStation) : "";
      const counter = `ביטול: ${preview.label} — ${move.summary}${reason ? ` · סיבה: ${reason}` : ""}${
        preview.toRelease ? " · חזרה למסך השחרור" : backTo && preview.toStation !== preview.fromStation ? ` · חזרה ל${backTo}` : ""
      }${preview.toQty !== preview.fromQty ? ` · כמות ${preview.fromQty.toLocaleString("he-IL")} → ${preview.toQty.toLocaleString("he-IL")}` : ""}`;

      await withTransaction(async (tx) => {
        // התנועה עדיין בתוקף? (שתי לחיצות במקביל: רק אחת מבטלת)
        const mark = await tx<{ id: string }>`
          update movements set undone_at = now(), undone_by = ${member.userId}
          where id = ${move.id} and plant_id = ${member.plantId} and undone_at is null returning id
        `;
        if (!mark[0]) throw new MesError("התנועה כבר בוטלה");
        if (move.kind === "legacy") {
          if (!preview.legacyStays) {
            const steps = await tx<{ id: string; seq: number; center_id: string; status: string }>`select id, seq, center_id, status from route_steps
              where work_order_id = ${move.work_order_id} and work_order_id in (select id from work_orders where plant_id = ${member.plantId})`;
            const route = steps.map((s) => ({ id: s.id, seq: Number(s.seq), centerId: s.center_id, status: s.status }));
            const target = legacyUndoTarget(route, await infoCenters(tx, member.plantId));
            if (!target) throw new MesError("הפקע בתחנה הראשונה בניתוב: אין תחנה לחזור אליה");
            if (target.back) {
              for (const step of [target.current, ...target.skipped]) {
                if (step) await tx`update route_steps set status = 'pending' where id = ${step.id} and work_order_id in (select id from work_orders where plant_id = ${member.plantId})`;
              }
              await tx`update route_steps set status = 'active' where id = ${target.back.id} and work_order_id in (select id from work_orders where plant_id = ${member.plantId})`;
              // הצילום של תנועת הנגד שומר מה היה דווח. מכאן מדווחים בתחנה מחדש, והסנכרון לא נוגע בפקע
              await tx`delete from runs where step_id = ${target.back.id} and plant_id = ${member.plantId} and id like 'lgr-%'`;
              await tx`update work_orders set status = case when status = 'done' then 'released' else status end where id = ${move.work_order_id} and plant_id = ${member.plantId}`;
            } else {
              // חזרה למסך השחרור: כמו טיוטה, השלב הראשון פעיל, ובשחרור הנייר מדולג שוב. מה שנרשם בישנה עד כאן כבר לא בתוקף
              const first = [...route].sort((a, b) => a.seq - b.seq)[0]!;
              await tx`update route_steps set status = case when id = ${first.id} then 'active' else 'pending' end
                where work_order_id = ${move.work_order_id} and work_order_id in (select id from work_orders where plant_id = ${member.plantId})`;
              await tx`delete from runs where work_order_id = ${move.work_order_id} and plant_id = ${member.plantId} and id like 'lgr-%'`;
              await tx`update work_orders set status = 'draft' where id = ${move.work_order_id} and plant_id = ${member.plantId}`;
              await tx`
                update movements set undone_at = now(), undone_by = ${member.userId}
                where work_order_id = ${move.work_order_id} and plant_id = ${member.plantId} and kind = 'legacy' and undone_at is null
                  and (summary like 'העברה:%' or summary = 'שחרור לרצפה')
              `;
            }
          }
          await tx`update work_orders set legacy_sync = false where id = ${move.work_order_id} and plant_id = ${member.plantId}`;
        } else if (move.kind === "sheet") {
          const body = JSON.parse(move.snapshot) as SheetSnapshot;
          // התת־פקעות והקומבינציה יוצאות; הפקעות המקוריות חוזרות עם אותו מזהה, מספר, כמות ותהליך
          await tx`delete from work_orders where id in (select child_wo_id from wo_parts where parent_wo_id = ${move.work_order_id}) and plant_id = ${member.plantId}`;
          await tx`delete from work_orders where id = ${move.work_order_id} and plant_id = ${member.plantId}`;
          for (const o of body.originals) {
            await tx`
              insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by)
              values (${o.id}, ${member.plantId}, ${o.wo_no}, ${o.order_id}, ${o.qty}, ${o.gross_qty}, ${o.job_type}, ${o.linked}, 'draft', ${o.created_by})
            `;
            for (const st of o.steps) {
              await tx`insert into route_steps (id, work_order_id, seq, center_id, status) values (${st.id}, ${o.id}, ${st.seq}, ${st.center_id}, ${st.status})`;
            }
            await tx`
              insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
              values (${crypto.randomUUID()}, ${member.plantId}, ${o.id}, 'undo', ${`ביטול גיליון מאוחד — הפקע חזרה לשחרור${reason ? ` · סיבה: ${reason}` : ""}`}, ${member.userId}, '{}')
            `;
          }
          return;
        }
        if (move.kind === "box") {
          const body = JSON.parse(move.snapshot) as { batchId: string; totalQty: number; took?: number; runs?: { id: string; goodQty: number }[] };
          await tx`delete from box_labels where batch_id = ${body.batchId} and plant_id = ${member.plantId}`;
          // took: מה שירד מהיתרה (דיווח מעל היתרה באישור מנהל: פחות מסך התוויות).
          // תנועה מלפני 3.11 בלי took: בפקע שמיגרציה 0150 החזירה לה את הכמות, רק מה שעוד רשום כתווית; בכל פקע אחרת הכל ירד מהיתרה וחוזר אליה
          const raised = (await tx<{ id: string }>`select id from movements where id = ${`lgb-${move.work_order_id}`} and plant_id = ${member.plantId}`)[0];
          await tx`
            update work_orders set qty = qty + coalesce(${body.took ?? null}::int, case when ${Boolean(raised)}::boolean then least(${body.totalQty}::int, boxed_here) else ${body.totalQty}::int end),
                   boxed_here = greatest(0, boxed_here - ${body.totalQty})
            where id = ${move.work_order_id} and plant_id = ${member.plantId}
          `;
          for (const run of body.runs ?? []) {
            await tx`update runs set good_qty = ${run.goodQty} where id = ${run.id} and plant_id = ${member.plantId}`;
          }
        } else if (move.kind === "slip") {
          const body = JSON.parse(move.snapshot) as {
            orderId?: string;
            slipId?: string;
            fromDate?: string;
            toDate?: string;
            fromWaiting?: boolean;
            toWaiting?: boolean;
            oldSpec?: string;
            twin?: { orderId?: string; fromDate?: string; fromWaiting?: boolean; oldSpec?: string };
          };
          const others = body.orderId ? await openSiblings(tx, member.plantId, body.orderId, move.work_order_id) : 0;
          // פקע דו־צדדית: הצד השני חוזר יחד עם ההזמנה (לא כשרק הפקע הזו חוזרת)
          const twin = body.twin;
          if (twin?.orderId && twin.fromDate && body.fromDate && (body.fromWaiting || !others)) {
            if (typeof twin.oldSpec === "string") {
              await tx`update orders set due_date = ${twin.fromDate}, due_waiting = ${Boolean(twin.fromWaiting)}, spec = ${twin.oldSpec} where id = ${twin.orderId} and plant_id = ${member.plantId}`;
            } else {
              await tx`update orders set due_date = ${twin.fromDate}, due_waiting = ${Boolean(twin.fromWaiting)} where id = ${twin.orderId} and plant_id = ${member.plantId}`;
            }
            await tx`update work_orders set due_date = null where order_id = ${twin.orderId} and plant_id = ${member.plantId} and status in ('draft', 'released', 'held')`;
          }
          if (body.orderId && body.fromDate && body.fromWaiting) {
            // חזרה ל"ממתין ללא תאריך": זה מצב של ההזמנה (אין המתנה לפקע אחת) — ההזמנה חוזרת להמתין, וכל פקע שהולכת לפי ההזמנה איתה
            await tx`update work_orders set due_date = null where id = ${move.work_order_id} and plant_id = ${member.plantId}`;
            if (typeof body.oldSpec === "string") {
              await tx`update orders set due_date = ${body.fromDate}, due_waiting = true, spec = ${body.oldSpec} where id = ${body.orderId} and plant_id = ${member.plantId}`;
            } else {
              await tx`update orders set due_date = ${body.fromDate}, due_waiting = true where id = ${body.orderId} and plant_id = ${member.plantId}`;
            }
          } else if (body.orderId && body.fromDate && others > 0) {
            // יש עוד פקעות פתוחות בהזמנה: רק הפקע הזו חוזרת לתאריך הקודם שלה, ההזמנה והאחיות לא משתנות
            await tx`update work_orders set due_date = ${body.fromDate} where id = ${move.work_order_id} and plant_id = ${member.plantId}`;
          } else if (body.orderId && body.fromDate) {
            // הפקע היחידה הפתוחה בהזמנה: ההזמנה עצמה חוזרת לתאריך הקודם (כמו קודם)
            await tx`update work_orders set due_date = null where id = ${move.work_order_id} and plant_id = ${member.plantId}`;
            if (typeof body.oldSpec === "string") {
              await tx`update orders set due_date = ${body.fromDate}, due_waiting = false, spec = ${body.oldSpec} where id = ${body.orderId} and plant_id = ${member.plantId}`;
            } else {
              await tx`update orders set due_date = ${body.fromDate}, due_waiting = false where id = ${body.orderId} and plant_id = ${member.plantId}`;
            }
          }
          if (body.slipId) {
            await tx`delete from delivery_slips where id = ${body.slipId} and plant_id = ${member.plantId}`;
          } else if (body.toDate) {
            await tx`
              delete from delivery_slips where id = (
                select id from delivery_slips
                where work_order_id = ${move.work_order_id} and plant_id = ${member.plantId} and to_date = ${body.toDate}
                order by created_at desc limit 1
              )
            `;
          }
        } else if (move.kind === "stock") {
          // תיקון מלאי להזמנה: הביטול מבטל את התיקון. הפקע עצמה לא זזה
          const body = JSON.parse(move.snapshot || "{}") as { stockFixId?: string };
          // החזרה ממסירה חלקית (LOGIX שלב 3): ביטול כאן היה משאיר את הכמות החלקית בתעודה והשארית לא נספרת בשום מקום
          const fromNote = await tx`select 1 from stock_fixes where id = ${body.stockFixId ?? ""} and plant_id = ${member.plantId} and delivery_id is not null`;
          if (fromNote.length) throw new MesError("ההחזרה הזו למלאי שייכת למסירה חלקית של תעודה. מבטלים אותה בביטול הקבלה של התעודה");
          await tx`update stock_fixes set undone_at = now() where id = ${body.stockFixId ?? ""} and plant_id = ${member.plantId} and undone_at is null`;
        } else if (move.kind !== "reprint" && move.kind !== "legacy") {
          await undoFromSnap(tx, member, move, reason);
        }
        if (move.kind !== "reprint") {
          await tx`
            insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
            values (${crypto.randomUUID()}, ${member.plantId}, ${move.work_order_id}, 'undo', ${counter.slice(0, 900)}, ${member.userId}, ${JSON.stringify(counterSnap)})
          `;
        }
      });
      // ספק חיצוני (spec 2.7): שלב שבוטל — ניתוב שעוד לא נסרק מתבטל, ושורות הטיוטה בהזמנות הרכש יוצאות. אחרי הטרנזקציה, לא זורק
      if (!member.trial) await afterStepMove(member.plantId, move.work_order_id);
      return true;
    });
  });

export type LoadRow = { centerId: string; openCount: number; good: number; scrap: number };

export const loadChart = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<LoadRow[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const sql = await getSql();
      const open = await sql<{ center_id: string; n: number }>`
        select s.center_id, count(*) as n
        from route_steps s
        join work_orders w on w.id = s.work_order_id
        where w.plant_id = ${member.plantId}
          and w.status = 'released'
          and s.status in ('active', 'pending')
        group by s.center_id
      `;
      const made = await sql<{ center_id: string; good: number; scrap: number }>`
        select s.center_id, coalesce(sum(r.good_qty), 0) as good, coalesce(sum(r.scrap_qty), 0) as scrap
        from runs r
        join route_steps s on s.id = r.step_id
        where r.plant_id = ${member.plantId} and r.phase = 'done'
        group by s.center_id
      `;
      return member.stages.map((c) => ({
        centerId: c.id,
        openCount: Number(open.find((r) => r.center_id === c.id)?.n ?? 0),
        good: Number(made.find((r) => r.center_id === c.id)?.good ?? 0),
        scrap: Number(made.find((r) => r.center_id === c.id)?.scrap ?? 0),
      }));
    });
  });

export const printedList = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<SearchHit[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const sql = await getSql();
      const rows = await sql<{
        id: string;
        wo_no: string;
        status: string;
        customer: string;
        order_no: string;
        item_code: string;
        description: string;
        due_date: string;
        due_waiting: boolean;
        qty: number;
      }>`
        select w.id, w.wo_no, w.status, o.customer, o.order_no,
               coalesce(nullif(w.comb_code, ''), o.item_code) as item_code, o.description,
               coalesce(w.due_date, o.due_date) as due_date, (w.due_date is null and o.due_waiting) as due_waiting, w.qty
        from work_orders w
        join orders o on o.id = w.order_id
        join route_steps s on s.work_order_id = w.id
        where w.plant_id = ${member.plantId}
          and s.center_id = 'print'
          and s.status = 'done'
        order by w.created_at desc
        limit 50
      `;
      return rows.map((r) => ({
        id: r.id,
        woNo: r.wo_no,
        status: r.status,
        customer: r.customer,
        orderNo: r.order_no,
        itemCode: r.item_code,
        description: r.description,
        dueDate: String(r.due_date).slice(0, 10),
        dueWaiting: Boolean(r.due_waiting),
        qty: Number(r.qty),
      }));
    });
  });

export const listWorkOrders = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<SearchHit[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const rows = await sql<{
        id: string;
        wo_no: string;
        status: string;
        customer: string;
        order_no: string;
        item_code: string;
        description: string;
        due_date: string;
        due_waiting: boolean;
        qty: number;
      }>`
        select w.id, w.wo_no, w.status, o.customer, o.order_no,
               coalesce(nullif(w.comb_code, ''), o.item_code) as item_code, o.description,
               coalesce(w.due_date, o.due_date) as due_date, (w.due_date is null and o.due_waiting) as due_waiting, w.qty
        from work_orders w
        join orders o on o.id = w.order_id
        where w.plant_id = ${member.plantId}
        order by w.created_at desc
        limit 80
      `;
      return rows.map((r) => ({
        id: r.id,
        woNo: r.wo_no,
        status: r.status,
        customer: r.customer,
        orderNo: r.order_no,
        itemCode: r.item_code,
        description: r.description,
        dueDate: String(r.due_date).slice(0, 10),
        dueWaiting: Boolean(r.due_waiting),
        qty: Number(r.qty),
      }));
    });
  });
