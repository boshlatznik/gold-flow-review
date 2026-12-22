/**
 * מסך העובד בתחנה: תור, סטאפ, ריצה, כמויות וסיום שלב.
 *
 * • listQueue: הפקעות שממתינות בתחנה, לפי הסדר שהמנהל קבע במסך זמן אמת (queue_pos), ואחר כך לפי תאריך אספקה.
 * • getStation: הפקע, המכונות שהעובד מורשה להן בשלב הזה, הפקע הבאה בתור, ומדפסת התחנה.
 * • startSetup → startRun → (משטח חדש / reportScrap) → finishStep: מחזור עבודה על מכונה. כל צעד נרשם כתנועה עם צילום מצב.
 * • finishStep: רק הלחיצה הראשונה סוגרת את השלב (שני טאבלטים / לחיצה כפולה). אחרי שטאנץ בקומבינציה, החלקים משתחררים לרצפה (releaseSplit).
 * • clearRun: עצירה / שחרור מכונה בלי לסגור את השלב.
 *
 * לא עושה: לא מחליט מה מותר לבטל (inquiry.ts) ולא שומר תנועות בעצמו (movements.ts).
 */
import { createServerFn } from "@tanstack/react-start";
import { mergedPalletOf } from "./pallet-merged";
import { canonicalJobCode } from "./combo-code";
import { skipInfoSteps } from "@/lib/mes/api/info-steps";
import { afterStepMove } from "@/lib/mes/subcontract-hook";
// trialAuthMiddleware: פעולות שנפתחו גם למפעלי ניסיון (בעלים 24.10, רצפת הניסיון) — הבידוד לפי plant_id, הנעילה ב־assertTrialOpen
import { authMiddleware, trialAuthMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { machinePrintersOf, printerForCenter } from "@/lib/mes/printer-api";
import type { PrintKindId, PrintLayout } from "@/lib/mes/rules/browser-print";
import { builtinKind, centerName, isCenterId, type MachineRef, type WoDetail } from "@/lib/mes/catalog";
import { kindOfStage, plantStages, stageKinds } from "@/lib/mes/plant-stages";
import { assertPartnerWo, assertTrialOpen, MesError, num, obj, parseAfter, partnerCenters, requireMember, settle, sharedCenters, specForPartner, str, SUPPLIER_VISIBLE } from "./core";
import type { Member, Result } from "./core";
import { captureSnap, writeMovement } from "./movements";
import { releaseSplit, closeLeftoverShares } from "./combo-split";
import { unitsOut } from "@/lib/mes/rules/combo-out";
import { readWo } from "./workorder";
import { convertsToUnits, cutMultipliesAt, cutStepOf, splitStepOf } from "@/lib/mes/rules/rework";
import { isSheetCombo, stepUnit, unitJobOf } from "@/lib/mes/rules/qty-unit";

import { diePlaceGate, routeHasDie } from "./die-asks";
import { dieCenters, dieGate, dieOnMachine, dieProblem, isDieCenter, jobDot, usesDieStore, recordDieCut } from "./dies";
import { dotKey } from "@/lib/mes/rules/dies";
import { prepressView, type PrepressView } from "./prepress";
import { MASTER_PACK_CENTERS, packCheck, packGate, type PackCheck } from "./master-pack";
import { jobPackHost } from "./pack-host";
import { fillJobDefaults } from "./dot-defaults";
import { sheetsAtDie } from "@/lib/mes/rules/dies";
import { needsSetup, reportOnly, SHIP_WAIT_REFUSAL, shipWait, sinceProblem } from "@/lib/mes/rules/station-print";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { samePalletNo } from "@/lib/mes/rules/pallet-merge";
import { openAtStation, sharesFor } from "./old-stations";
import { ensureExtRoutes, EXT_AWAITING, EXT_UNROUTED, extArrived, extAwaiting, outsourceCenters } from "./ext-route";
import { breakPlan, lunchBack, sweepBreaks, type BreakPlan } from "./machine-break";
import { scrapLog } from "./scrap-log";
import { mergeHereOf, mixedKidsOf, palletLabelsOf, recordJobSign, type MergeHere, type MixedKidAt, type PalletLabel } from "@/lib/mes/pallet-api";

export type QueueRow = {
  id: string;
  woNo: string;
  qty: number;
  customer: string;
  orderNo: string;
  itemCode: string;
  description: string;
  details: string;
  /** "פרטים" מהמערכת הישנה (LOT) */
  lot: string;
  /** פק״ע דו־צדדית: לתג צד א׳ / צד ב׳ */
  jobType: string;
  dueDate: string;
  /** שטאנץ: לפקע אין DOT, ואי אפשר להתחיל בה */
  noDot?: boolean;
  /** "ממתין ללא תאריך": לא מאחרת, ובתור אחרי העבודות עם תאריך */
  dueWaiting: boolean;
  centerId: string;
  /** נקבע לה מקום ידני בתור (גרירה במסך זמן אמת). בלי זה הסדר לפי תאריך אספקה. */
  manual?: boolean;
  /** התחנה אחרי זו ("" = אחרונה) */
  nextCenter?: string;
  /** שלב X מתוך Y בניתוב */
  stepNo?: number;
  steps?: number;
  /** כבר בעבודה בתחנה: סטאפ / ריצה, ובאיזו מכונה */
  phase?: "" | "setup" | "run";
  machine?: string;
  /** מספר המבלט (DOT) */
  dot?: string;
  /** פקע מאוחדת: כמה יחידות על הגיליון (0 = רגילה); הכמות אז בגיליונות */
  sheetUps?: number;
  /** היחידה של הכמות בתחנה הזו: stepUnit (rules/qty-unit.ts), גם בקומבינציה של כמה פקעות (הבעלים 2.12, COMB/0066) */
  unit?: "sheets" | "units";
};

/** תור העבודות של תחנה אחת, אחרי שנבחרה המכונה. */
/** התור, ובמרכז ship גם qa: יש הגדרת QA במפעל (truck_settings.logix_qa). בשאר המרכזים אין qa */
export type QueueResult = Result<QueueRow[]> & { qa?: boolean };

export const listQueue = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 40))
  .middleware([authMiddleware])
  .handler(async ({ data: centerId, context }): Promise<QueueResult> => {
    let memberPlant = "";
    const res = await settle(async () => {
      // ספק: התור של השלב שיש לו בו מכונה (נבדק מיד אחרי זה)
      const member = await requireMember(context.userId, { partner: true });
      memberPlant = member.plantId;
      if (!isCenterId(centerId)) throw new MesError("תחנה לא מוכרת");
      if (member.role === "operator" && !member.machines.some((m) => m.centerId === centerId)) {
        throw new MesError("אין לך מכונה בתחנה הזו");
      }
      await sweepBreaks(member.plantId);
      const sql = await getSql();
      // ספק בשלב משותף עם ספק אחר / המפעל (דליפה 23.11): רק עבודה שלו — עבדו עליה במכונה שלו, או שמשטח שלה יצא ממנה
      // ספק חיצוני: בשלב outsource עבודה שעוד לא נותבה לא נכנסת לתור של אף אחד; ספק רואה רק מה שנותב אליו (מהניתוב, גם לפני הסריקה במחסן — בעלים 30.11); עובד של המפעל — רק יעדים של המפעל
      const outsourceAll = await outsourceCenters(sql, member.plantId);
      const outsource = outsourceAll.includes(centerId);
      if (outsource) await ensureExtRoutes(sql, member.plantId);
      const supplierExt = Boolean(member.partnerId) && outsource;
      const supplierOnly = Boolean(member.partnerId) && !outsource && (await sharedCenters(sql, member.plantId)).has(centerId);
      const homeOnly = outsource && !member.partnerId && member.role === "operator";
      // בלי טבלאות ext_* ב־SQL הראשי: לפני שהסכמה עלתה הן לא קיימות, ושאילתה שמזכירה אותן נכשלת. הרשימות נקראות כאן, רק כש־outsource פעיל
      const hiddenSteps = outsource
        ? (await sql<{ step_id: string }>`select step_id from ext_routes where plant_id = ${member.plantId} and center_id = ${centerId} and status = 'pending_routing'`).map((r) => r.step_id)
        : [];
      const atSupplierWos = homeOnly
        ? (await sql<{ wo: string }>`select pallet_wo_id as wo from ext_allocations where plant_id = ${member.plantId} and partner_id <> '' and status in ('routed', 'shipped_to_supplier', 'at_supplier', 'returned') and pallet_wo_id is not null`).map((r) => r.wo)
        : [];
      // משטחי פלט של ספק שעוד בדרך חזרה (לא התקבלו בסריקת קבלה): אפורים, לא בתור של השלב הבא (בכל שלב, לעובד המפעל)
      if (outsourceAll.length && !member.partnerId && member.role === "operator") atSupplierWos.push(...(await extAwaiting(sql, member.plantId)));
      const visibleWos = supplierExt
        ? (await sql<{ wo: string }>`select pallet_wo_id as wo from ext_allocations where plant_id = ${member.plantId} and partner_id = ${member.partnerId} and status in (select jsonb_array_elements_text(${JSON.stringify(SUPPLIER_VISIBLE)}::jsonb)) and pallet_wo_id is not null`).map((r) => r.wo)
        : [];
      const partnerId = member.partnerId || "-";
      const dieIds = await dieCenters(sql, member.plantId);
      const rows = await sql<{
        id: string;
        wo_no: string;
        qty: number;
        customer: string;
        order_no: string;
        item_code: string;
        description: string;
        details: string;
        lot: string | null;
        due_date: string;
        due_waiting: boolean;
        job_type: string;
        center_traits: string | null;
        spec: string | null;
        sheet_ups: number;
        after_route: string | null;
        step_no: number;
        steps: number;
        next_center: string | null;
        run: string | null;
        qty_in_sheets: boolean;
        per_sheet: number | null;
        seq: number;
        die_route: boolean;
        has_parts: boolean;
      }>`
        select w.id, w.wo_no, (w.qty + w.boxed_here) as qty, w.job_type, o.customer, o.order_no,
               coalesce(nullif(w.comb_code, ''), o.item_code) as item_code, o.description,
               o.details, o.lot, coalesce(w.due_date, o.due_date) as due_date, (w.due_date is null and o.due_waiting) as due_waiting,
               o.center_traits, o.spec, w.sheet_ups, w.after_route, w.qty_in_sheets, o.per_sheet, s.seq,
               exists (select 1 from wo_parts p where p.parent_wo_id = w.id) as has_parts,
               -- DOT רק לפקע עם שטאנץ (בעלים 17.11, 1003445: "פקעות ללא שטאנץ - לא להציג DOT"). משטח או בן של גיליון: השטאנץ אולי היה בפקע שממנה יצא
               (exists (select 1 from route_steps x where x.work_order_id = w.id and x.center_id = any(${dieIds}))
                 or exists (select 1 from pallets p where p.dest_wo_id = w.id)
                 or exists (select 1 from wo_parts p where p.child_wo_id = w.id)) as die_route,
               (select count(*) from route_steps x where x.work_order_id = w.id and x.seq <= s.seq and x.center_id <> 'ship')::int as step_no,
               -- "ממתין למשלוח" לא נספר כשלב ייצור
               (select count(*) from route_steps x where x.work_order_id = w.id and x.center_id <> 'ship')::int as steps,
               (select n.center_id from route_steps n where n.work_order_id = w.id and n.seq > s.seq order by n.seq limit 1) as next_center,
               -- קדם־דפוס: אין SETUP / ריצה — לא מציגים מצב מכונה בתור
               (select r.phase || '|' || coalesce(m.name, '') from runs r left join machines m on m.id = r.machine_id
                 where r.step_id = s.id and r.phase in ('setup', 'run') and s.center_id <> 'prepress' limit 1) as run
        from work_orders w
        join orders o on o.id = w.order_id
        join route_steps s on s.work_order_id = w.id
        where w.plant_id = ${member.plantId}
          and w.status = 'released'
          and s.center_id = ${centerId}
          and s.status = 'active'
          and s.id not in (select jsonb_array_elements_text(${JSON.stringify(hiddenSteps)}::jsonb))
          and w.id not in (select jsonb_array_elements_text(${JSON.stringify(atSupplierWos)}::jsonb))
          and (not ${supplierExt} or w.id in (select jsonb_array_elements_text(${JSON.stringify(visibleWos)}::jsonb)))
          and (not ${supplierOnly}
            or exists (select 1 from runs r join machines m on m.id = r.machine_id where r.work_order_id = w.id and m.partner_id = ${partnerId} and m.center_id = s.center_id)
            or exists (select 1 from pallets p join machines m on m.plant_id = p.plant_id and m.partner_id = ${partnerId} and m.name = p.machine_name and m.center_id = p.from_center where p.dest_wo_id = w.id and p.from_center = s.center_id))
        order by coalesce(s.queue_pos, 1000000), (w.due_date is null and o.due_waiting), coalesce(w.due_date, o.due_date), w.wo_no
      `;
      // פקע מהישנה שעומדת בכמה תחנות: כל תחנה מציגה את שלה (בעלים 3.11, 192378: 800 בהדפסה, 7,200 בשטאנץ)
      const shares = await sharesFor(sql, member.plantId, rows.map((r) => r.id));
      const shareOf = (id: string) => shares.get(id)?.find((s) => s.centerId === centerId)?.qty;
      // יחידה בשורה: stepUnit — גיליונות עד שלב הפיצול. בלי לקרוא את כל הניתוב של כל שורה: רק מי שיכולה להיות בגיליונות
      // (פקע שמומרת ליחידות בשטאנץ, או קומבינציה / משטח שלה). השאר: יחידות
      const unitJob = (r: (typeof rows)[number], steps: { centerId: string; seq: number; split?: boolean }[]) => ({
        steps,
        perSheet: Number(r.per_sheet) || 1,
        partCount: r.has_parts ? 1 : 0,
        sheetUps: Number(r.sheet_ups) || 0,
        qtyInSheets: Boolean(r.qty_in_sheets),
      });
      const convert = rows.filter((r) => isSheetCombo(unitJob(r, [])) || convertsToUnits(Number(r.per_sheet) || 1, 0, Boolean(r.qty_in_sheets)));
      const convertIds = JSON.stringify(convert.map((r) => r.id));
      const routes = convert.length
        ? await sql<{ work_order_id: string; seq: number; center_id: string; split: boolean }>`
            select work_order_id, seq, center_id, split from route_steps
            where work_order_id in (select jsonb_array_elements_text(${convertIds}::jsonb))
          `
        : [];
      const inSheets = new Set(
        convert
          .filter((r) => {
            const steps = routes.filter((x) => x.work_order_id === r.id).map((x) => ({ centerId: x.center_id, seq: Number(x.seq), split: Boolean(x.split) }));
            return stepUnit(unitJob(r, steps), Number(r.seq)) === "sheets";
          })
          .map((r) => r.id),
      );
      // "אין DOT" בתור — רק במפעל שמנהל מחסן מבלטים (אותו כלל כמו dieProblem)
      const atDie = dieIds.includes(centerId);
      const dieStore = atDie && (await usesDieStore(sql, member.plantId));
      // תחנה שרשום שעומד בה 0: אין בה עבודה, ואין שורה
      return rows.filter((r) => shareOf(r.id) !== 0).map((r) => ({
        ...(atDie && dieStore && !dotKey(jobDot(r.center_traits, r.spec)) ? { noDot: true } : {}),
        id: r.id,
        woNo: r.wo_no,
        qty: shareOf(r.id) ?? Number(r.qty),
        customer: r.customer,
        orderNo: r.order_no,
        itemCode: r.item_code,
        description: r.description,
        details: r.details,
        lot: r.lot ?? "",
        jobType: r.job_type ?? "",
        dueDate: String(r.due_date).slice(0, 10),
        dueWaiting: Boolean(r.due_waiting),
        centerId,
        nextCenter: r.next_center ?? parseAfter(r.after_route ?? "")[0] ?? "",
        stepNo: Number(r.step_no),
        steps: Number(r.steps),
        phase: (r.run?.split("|")[0] ?? "") as "" | "setup" | "run",
        machine: r.run?.split("|").slice(1).join("|") ?? "",
        dot: r.die_route ? jobDot(r.center_traits, r.spec) : "",
        sheetUps: Number(r.sheet_ups) || 0,
        unit: inSheets.has(r.id) ? ("sheets" as const) : ("units" as const),
      }));
    });
    // LOGIX-4: "יש QA במפעל" נושא בקריאה הזו (רק ב"ממתין למשלוח"), כדי שהמסך לא יקרא ל־palletQaView סתם. בלי QA: qa=false
    if (!res.ok || centerId !== "ship" || !memberPlant) return res;
    const { qaScopeOf } = await import("@/lib/mes/logix-qa.server");
    return { ...res, qa: (await qaScopeOf(await getSql(), memberPlant)) !== null };
  });

export type StationView = {
  /** הפקע עמדה בכמה תחנות ופוצלה, או שהחלק של התחנה הזו הוא משטח: המסך עובר אליה */
  goTo?: string;
  wo: WoDetail;
  machines: MachineRef[];
  next: { id: string; woNo: string; customer: string; itemCode: string } | null;
  /** מדפסת השילוט של התחנה (שלט משטח), ומדפסת המדבקות (תווית מיכל) — רק בתחנה עם מדבקות */
  printer: { id: string; name: string; queueName: string; location: string; remote?: boolean; online?: boolean; partnerName?: string; kind?: PrintKindId; layout?: PrintLayout; next?: number } | null;
  labelPrinter: { id: string; name: string; queueName: string; location: string; remote?: boolean; online?: boolean; partnerName?: string } | null;
  /** מדפסת שנבחרה למכונה מסוימת בשלב. למכונה שאין לה כאן: המדפסות של השלב שמעל */
  machinePrinters: Record<string, { sign?: { id: string; name: string; queueName: string; location: string }; label?: { id: string; name: string; queueName: string; location: string } }>;
  /** הכמות שהגיעה לתחנה: מה שנשאר + מה שכבר יצא ממנה במשטחים + הפחת שדווח בה */
  arrivedQty: number;
  /** קדם־דפוס: מבלט חדש (ממחסן המבלטים) וגלופות חדשות לפויל. null בתחנות אחרות */
  prepress: PrepressView | null;
  /** הדבקה / אריזה: אריזת המאסטר מול ה־DOT והנייר. null בתחנות אחרות */
  pack: PackCheck | null;
  /** דווח פחת בפקע או בפקע שממנה הגיעה: כמה דיווחים. הכפתור "הוראות לפקע" מסומן לקריאה (בעלים 6.11) */
  scrapReports: number;
  /** מה כבר יצא מהתחנה: משטחים, כמותם, ומדבקות מיכל — מכאן "משטח 2 מתוך 4" ומספור המדבקות (rules/pallet-run.ts) */
  outHere: { pallets: number; qty: number; labels: number };
  /** שחזור שלט, סך המיכלים עם תווית ואיחוד משטח: באותה קריאה. קודם עוד 3 קריאות אחרי כל פעולה בתחנה (ביצועים, בעלים 7.11) */
  pallets: PalletLabel[];
  boxed: number;
  mergeHere: MergeHere[];
  /** שטאנץ: למה אי אפשר להתחיל. ריק: אפשר */
  dieBlock: string;
  /** הפסקת צהריים / סוף יום: מה שהמסך צריך כדי לשאול "לשחרר את המכונה?" בזמן (rules/machine-break.ts). null: אין ריצה פתוחה */
  breakPlan: BreakPlan | null;
  /** מכונה בתחנה שוחררה היום להפסקה: "ממתי בעבודה" מתחיל מסוף ההפסקה (ms). null: לא */
  lunchBack: number | null;
  /** יש שטאנץ במסלול, או בפקע שממנה יצאה (משטח, בן של גיליון): רק אז שואלים איפה המבלט ביציאה למשלוח (בעלים 18.11, 1003445) */
  dieRoute: boolean;
};

/** מסך העובד: הפקע, המכונות המותרות, והמדפסת של התחנה. center: התחנה שנכנסים ממנה (מהתור) */
export const getStation = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    if (typeof input === "string") return { woId: str(input, 80), center: "" };
    const o = obj(input);
    return { woId: str(o.woId, 80), center: str(o.center, 40) };
  })
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<StationView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { trial: true, partner: true });
      await assertPartnerWo(member, data.woId);
      // ריצות שעבר זמן התשובה שלהן (הפסקה / סוף יום) משתחררות לפני שקוראים את הפקע
      await sweepBreaks(member.plantId);
      const goTo = await openAtStation(member, data.woId, data.center);
      const woId = goTo || data.woId;
      // מה שידוע ל־DOT (מידה סכין, סוג קרטון, יח׳ בקרטון) ממלא פקע שחסר לה
      await fillJobDefaults(await getSql(), member.plantId, woId);
      const wo = await readWo(member.plantId, woId);
      const active = wo.steps.find((s) => s.status === "active");
      if (!active) throw new MesError("אין שלב פעיל בפקע");
      const machines = member.machines.filter((m) => m.centerId === active.centerId);
      if (member.role === "operator" && machines.length === 0) {
        throw new MesError("אין לך הרשאה למכונות בשלב הזה");
      }
      const sql = await getSql();
      // מה שמסך התחנה צריך מעבר לפקע: אין תלות בין החלקים, אז במקביל — סבב אחד במקום כעשרה (ביצועים, בעלים 7.11).
      // השלבים כבר נקראו עם המשתמש (member.stages): לא קוראים שוב
      const hasLabels = member.stages.some((st) => st.id === active.centerId && st.boxLabels);
      const atPackHost = async () =>
        (MASTER_PACK_CENTERS as readonly string[]).includes(active.centerId) ||
        (wo.steps.filter((s) => s.centerId !== "ship").at(-1)?.id === active.id && (await jobPackHost(sql, member.plantId, wo.id)).seq === active.seq);
      const [nextRows, printer, labelPrinter, doneRows, scraps, prepress, pack, machinePrinters, pallets, boxedRows, mergeHere, dieBlock, plan, back, dieRoute] = await Promise.all([
        sql<{ id: string; wo_no: string; customer: string; item_code: string }>`
        select w.id, w.wo_no, o.customer, o.item_code
        from work_orders w
        join orders o on o.id = w.order_id
        join route_steps s on s.work_order_id = w.id
        where w.plant_id = ${member.plantId}
          and w.status = 'released'
          and w.id <> ${wo.id}
          and s.center_id = ${active.centerId}
          and s.status = 'active'
        order by coalesce(s.queue_pos, 1000000), (w.due_date is null and o.due_waiting), coalesce(w.due_date, o.due_date), w.wo_no
        limit 1
      `,
        printerForCenter(member.plantId, active.centerId, "sign"),
        hasLabels ? printerForCenter(member.plantId, active.centerId, "label") : Promise.resolve(null),
        sql<{ out: number; scrap: number; pallets: number; labels: number }>`
        select
          (select coalesce(sum(coalesce(own_qty, qty)), 0) from pallets
            where source_wo_id = ${wo.id} and plant_id = ${member.plantId} and from_center = ${active.centerId} and kind = 'split')::int as out,
          (select count(*) from pallets
            where source_wo_id = ${wo.id} and plant_id = ${member.plantId} and from_center = ${active.centerId} and kind = 'split')::int as pallets,
          (select count(*) from box_labels where work_order_id = ${wo.id} and plant_id = ${member.plantId} and center_id = ${active.centerId} and not extra)::int as labels,
          (select coalesce(sum(scrap_qty), 0) from runs where work_order_id = ${wo.id} and step_id = ${active.id})::int as scrap
      `,
        scrapLog(sql, member.plantId, wo.id),
        kindOfStage(member.plantId, active.centerId, sql).then((k) => (k === "prepress" ? prepressView(sql, member.plantId, wo.id) : null)),
        // אריזה והדבקה, ובפקע בלי תחנת אריזה גם התחנה האחרונה. השער (packGate) נשאר רק באריזה ובהדבקה: בתחנה אחרת זו תצוגה, לא עצירה
        atPackHost().then((yes) => (yes ? packCheck(sql, member.plantId, wo.id, true) : null)),
        machinePrintersOf(member.plantId, active.centerId),
        palletLabelsOf(sql, member.plantId, wo.id),
        sql<{ n: number }>`select coalesce(sum(qty), 0)::int as n from box_labels where work_order_id = ${wo.id} and plant_id = ${member.plantId}`,
        mergeHereOf(sql, member.plantId, wo.id),
        dieProblem(sql, member.plantId, wo.id, active.centerId),
        breakPlan(sql, member.plantId, wo.activeRun ? { id: wo.activeRun.id, machineId: wo.activeRun.machineId, startedAt: wo.activeRun.startedAt } : null),
        wo.activeRun ? Promise.resolve(null) : lunchBack(sql, member.plantId, machines.map((m) => m.id)),
        routeHasDie(sql, member.plantId, wo.id),
      ]);
      const next = nextRows[0];
      const done = doneRows[0];
      return {
        ...(goTo ? { goTo } : {}),
        breakPlan: plan,
        lunchBack: back,
        dieRoute,
        // ספק: בלי מחיר, הנחה, תנאי תשלום, איש מכירות והערה פנימית
        wo: { ...wo, spec: specForPartner(member, wo.spec) },
        machines,
        scrapReports: scraps.length,
        outHere: { pallets: Number(done?.pallets) || 0, qty: Number(done?.out) || 0, labels: Number(done?.labels) || 0 },
        arrivedQty: wo.qty + wo.boxedHere + (Number(done?.out) || 0) + (Number(done?.scrap) || 0),
        prepress,
        pack,
        printer: printer
          ? { id: printer.id, name: printer.name, queueName: printer.queueName, location: printer.location, ...(printer.remote ? { remote: true, online: Boolean(printer.online), partnerName: printer.partnerName || "" } : {}), ...(printer.kind ? { kind: printer.kind, layout: printer.layout, next: printer.next } : {}) }
          : null,
        machinePrinters,
        pallets,
        boxed: Number(boxedRows[0]?.n) || 0,
        mergeHere,
        dieBlock,
        labelPrinter: labelPrinter
          ? { id: labelPrinter.id, name: labelPrinter.name, queueName: labelPrinter.queueName, location: labelPrinter.location, ...(labelPrinter.remote ? { remote: true, online: Boolean(labelPrinter.online), partnerName: labelPrinter.partnerName || "" } : {}), ...(labelPrinter.kind ? { kind: labelPrinter.kind, layout: labelPrinter.layout, next: labelPrinter.next } : {}) }
          : null,
        next: next
          ? { id: next.id, woNo: next.wo_no, customer: next.customer, itemCode: next.item_code }
          : null,
      };
    });
  });

async function assertMachine(member: Member, machineId: string, centerId: string) {
  const machine = member.machines.find((m) => m.id === machineId);
  if (!machine) throw new MesError("המכונה לא מורשית עבורך");
  if (machine.centerId !== centerId) throw new MesError("המכונה לא שייכת לשלב הזה");
}

export const startSetup = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    // since: "ממתי בעבודה" (הדפסה בלי SETUP) — נרשם כשעת ה־SETUP. operatorId: מנהל בוחר מי עבד בפועל ("none" = ללא)
    // report: אריזה — אין SETUP, הדיווח הראשון פותח את העבודה ישר בריצה (rules/station-print reportOnly)
    return { woId: str(o.woId, 80), machineId: str(o.machineId, 80), since: str(o.since, 40), operatorId: str(o.operatorId, 80), report: o.report === true };
  })
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ runId: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { trial: true, partner: true });
      await assertPartnerWo(member, data.woId);
      await assertTrialOpen(member.plantId);
      const wo = await readWo(member.plantId, data.woId);
      if (wo.status !== "released") throw new MesError("הפקע לא משוחררת לרצפה");
      const step = wo.steps.find((s) => s.status === "active");
      if (!step) throw new MesError("אין שלב פעיל");
      if (wo.activeRun) throw new MesError("כבר יש דיווח פעיל על הפקע");
      // ספק חיצוני (P1): עבודה שעוד לא נותבה לא מתחילים — מנהל הייצור מנתב אותה קודם (ב־/ship, "לספק חיצוני")
      if ((await outsourceCenters(await getSql(), member.plantId)).includes(step.centerId) && (await (await getSql())<{ x: number }>`select 1 as x from ext_routes where step_id = ${step.id} and plant_id = ${member.plantId} and status = 'pending_routing'`).length) throw new MesError(EXT_UNROUTED);
      // משטח שיצא מספק וחוזר אלינו: מתחילים בו רק אחרי סריקת הקבלה במחסן
      if (!member.partnerId && (await extAwaiting(await getSql(), member.plantId)).includes(wo.id)) throw new MesError(EXT_AWAITING);
      // קדם־דפוס: אין SETUP ואין ריצה — מעבירים את כל הפקע בבת אחת (passPrepress), בלי מכונה, פחת או משטחים
      // הכללים לפי סוג התחנה של המפעל (kind), לא לפי המזהה: קדם־דפוס / ממתין למשלוח / אריזה / אינפורמטיבית
      const kind = await kindOfStage(member.plantId, step.centerId);
      if (kind === "prepress") throw new MesError("בקדם־דפוס אין SETUP — מעבירים את כל הפקע בבת אחת");
      if (shipWait(step.centerId, kind)) throw new MesError(SHIP_WAIT_REFUSAL);
      if (data.report && !reportOnly(step.centerId, kind)) throw new MesError(`ב${centerName(step.centerId)} מתחילים ב־SETUP`);
      // "ממתי בעבודה" רק בתחנה שדורשת SETUP (קדם־דפוס, נייר, ממתין למשלוח — לא)
      if (data.since && !needsSetup(step.centerId, kind)) throw new MesError(`ב${centerName(step.centerId)} אין SETUP`);
      await assertMachine(member, data.machineId, step.centerId);
      // שטאנץ בלי מבלט במלאי — "ממתין למבלט"
      await dieGate(await getSql(), member.plantId, wo.id, step.centerId, member.userId);
      // הדבקה / אריזה: סטייה מאריזת המאסטר של ה־DOT — נעצר עד החלטה
      await packGate(await getSql(), member.plantId, wo.id, step.centerId);
      const runId = crypto.randomUUID();
      const machine = member.machines.find((m) => m.id === data.machineId);
      // "ממתי בעבודה": SETUP שדווח בהדפסה, בשעה שהעובד אמר
      let since: Date | null = null;
      if (data.since) {
        if (!needsSetup(step.centerId, kind)) throw new MesError(`ב${centerName(step.centerId)} אין SETUP`);
        since = new Date(data.since);
        const problem = sinceProblem(since);
        if (problem) throw new MesError(`ממתי בעבודה: ${problem}`);
      }
      // מנהל שמדווח: מי עבד בפועל, או "ללא"
      let operatorId = member.userId;
      let who = "";
      if (data.operatorId) {
        if (member.role !== "manager") throw new MesError("רק מנהל בוחר מי עבד");
        if (data.operatorId === "none") who = ` · ללא עובד (דווח ע״י ${member.displayName})`;
        else {
          const worker = (await (await getSql())<{ display_name: string }>`
            select display_name from members where user_id = ${data.operatorId} and plant_id = ${member.plantId}
          `)[0];
          if (!worker) throw new MesError("העובד לא נמצא");
          operatorId = data.operatorId;
          who = ` · העובד: ${worker.display_name} (דווח ע״י ${member.displayName})`;
        }
      }
      await withTransaction(async (sql) => {
      const snap = await captureSnap(member.plantId, wo.id, sql);
      if (await isDieCenter(sql, member.plantId, step.centerId)) await dieOnMachine(sql, member.plantId, wo.id, true);
      try {
        await sql`
          insert into runs (
            id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, started_at
          ) values (
            ${runId}, ${member.plantId}, ${wo.id}, ${step.id}, ${data.machineId},
            ${operatorId}, ${data.report ? "run" : "setup"}, ${since ? since.toISOString() : new Date().toISOString()}
          )
        `;
        if (data.report) await sql`update runs set setup_done_at = started_at where id = ${runId}`;
      } catch {
        throw new MesError("המכונה או השלב כבר תפוסים");
      }
      await writeMovement(
        member.plantId,
        wo.id,
        member.userId,
        data.report ? "start" : "setup",
        data.report
          ? `תחילת דיווח · ${centerName(step.centerId)}${who}`
          : `סטאפ · ${machine?.name ?? "מכונה"} · ${centerName(step.centerId)}${since ? ` · דווח בהדפסה: בעבודה מ־${fmtDateTime(since.toISOString())}` : ""}${who}`,
        snap,
        sql,
      );
      // ספק חיצוני: הספק התחיל לעבוד על משטח שנותב / נשלח אליו — "אצל הספק" (מכאן אין ניתוב מחדש)
      if (member.partnerId) await extArrived(sql, member.plantId, wo.id, member);
      });
      return { runId };
    });
  });

export const startRun = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([trialAuthMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { trial: true, partner: true });
      await assertPartnerWo(member, woId);
      await assertTrialOpen(member.plantId);
      const wo = await readWo(member.plantId, woId);
      if (!wo.activeRun || wo.activeRun.phase !== "setup") {
        throw new MesError("אין סטאפ פעיל");
      }
      const step = wo.steps.find((s) => s.status === "active");
      if (!step) throw new MesError("אין שלב פעיל");
      await assertMachine(member, wo.activeRun.machineId, step.centerId);
      const runId = wo.activeRun.id;
      await withTransaction(async (sql) => {
        const snap = await captureSnap(member.plantId, wo.id, sql);
        await sql`
          update runs
          set phase = 'run', setup_done_at = now()
          where id = ${runId} and plant_id = ${member.plantId}
        `;
        await writeMovement(member.plantId, wo.id, member.userId, "start", "תחילת ייצור", snap, sql);
      });
      return true;
    });
  });

export const setQty = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { woId: str(o.woId, 80), good: num(o.good), scrap: num(o.scrap) };
  })
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { trial: true, partner: true });
      await assertPartnerWo(member, data.woId);
      await assertTrialOpen(member.plantId);
      const wo = await readWo(member.plantId, data.woId);
      if (!wo.activeRun) throw new MesError("אין דיווח פעיל");
      const step = wo.steps.find((s) => s.status === "active");
      if (!step) throw new MesError("אין שלב פעיל");
      await assertMachine(member, wo.activeRun.machineId, step.centerId);
      const runId = wo.activeRun.id;
      await withTransaction(async (sql) => {
        const snap = await captureSnap(member.plantId, wo.id, sql);
        await sql`
          update runs set good_qty = ${data.good}, scrap_qty = ${data.scrap}
          where id = ${runId} and plant_id = ${member.plantId}
        `;
        await writeMovement(member.plantId, wo.id, member.userId, "qty", `דיווח כמות: טוב ${data.good}, פסול ${data.scrap}`, snap, sql);
      });
      return true;
    });
  });

/**
 * דיווח פחת בתחנה: הכמות שנפסלה יורדת מיתרת הפקע (מה שממשיך בניתוב), נוספת לפחת של הדיווח הפעיל,
 * ונרשמת בתנועות עם השלב שממנו נבע הפחת. הצילום שומר את הכמות, כך שביטול התנועה מחזיר אותה.
 */
export const reportScrap = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { woId: str(o.woId, 80), qty: num(o.qty), reason: str(o.reason, 40).trim(), closeRest: o.closeRest === true };
  })
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ qty: number; scrap: number; closed: boolean }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { trial: true, partner: true });
      await assertPartnerWo(member, data.woId);
      await assertTrialOpen(member.plantId);
      const qty = Math.round(data.qty);
      if (!(qty > 0)) throw new MesError("רשמו כמות פחת");
      const wo = await readWo(member.plantId, data.woId);
      const step = wo.steps.find((s) => s.status === "active");
      // גם מה שכבר קיבל תווית מיכל עדיין בתחנה, ואפשר לפסול אותו: קודם מהיתרה, ואחר כך ממנו
      const here = wo.qty + wo.boxedHere;
      // "הכמות הסתיימה" בלי דיווח פתוח (בעלים 9.11, 190944/1/1: העובד חזר לפקע אחרי עצירה, ו"כן, פחת" לא עשה כלום): הפחת נרשם על הדיווח האחרון של התחנה
      const lastRun = !wo.activeRun && step && data.closeRest && qty === here
        ? (await (await getSql())<{ id: string; machine_id: string }>`
            select id, machine_id from runs where work_order_id = ${wo.id} and step_id = ${step.id} and plant_id = ${member.plantId}
            order by coalesce(finished_at, started_at) desc nulls last limit 1
          `)[0]
        : undefined;
      if (!wo.activeRun && !lastRun) throw new MesError(data.closeRest ? "כדי לדווח פחת צריך קודם להתחיל עבודה בתחנה" : "אין דיווח פעיל");
      if (!step) throw new MesError("אין שלב פעיל");
      await assertMachine(member, wo.activeRun?.machineId ?? lastRun!.machine_id, step.centerId);
      if (qty > here) throw new MesError(`הפחת (${qty.toLocaleString("he-IL")}) גדול מיתרת הפקע (${here.toLocaleString("he-IL")})`);
      const runId = wo.activeRun?.id ?? lastRun!.id;
      const unit = stepUnit(unitJobOf(wo), step.seq) === "sheets" ? "גיליונות" : "יח׳";
      return withTransaction(async (sql) => {
        const snap = await captureSnap(member.plantId, wo.id, sql);
        snap.qty = wo.qty;
        snap.grossQty = wo.grossQty || wo.qty;
        const left = Math.max(0, wo.qty - qty);
        const boxedLeft = wo.boxedHere - (qty - (wo.qty - left));
        await sql`update work_orders set qty = ${left}, boxed_here = ${boxedLeft} where id = ${wo.id} and plant_id = ${member.plantId}`;
        const run = await sql<{ scrap_qty: number }>`
          update runs set scrap_qty = scrap_qty + ${qty}
          where id = ${runId} and plant_id = ${member.plantId}
          returning scrap_qty
        `;
        // לא נשאר כלום בתחנה (בעלים 6.11, 191836: 4,440 יצאו במשטח, 60 פחת, והפקע נשארה בהדבקה עם 0): הפקע נסגרת כאן,
        // כמו משטח שלוקח את כל היתרה. גם קומבינציה בשלב הפיצול (בעלים 14.12, "לבדוק הכל התחנות האם יש כמויות ב 0": 9 קומבינציות עמדו בשטאנץ עם 0
        // אחרי פחת, כי חיכו ל"סיום"): לא יוצא ממנה כלום, אז אין בן לשחרר. השאריות בתת־פק״עות של הבנים נסגרות (closeLeftoverShares),
        // הבן הראשי (בלי "/") נשאר כמו שהוא, ושלבים שעוד מחכים אחרי השטאנץ בקומבינציה עצמה נשארים בלי לרוץ (הפקע סגורה)
        const emptied = here - qty === 0;
        if (emptied) {
          await sql`update route_steps set status = 'done' where id = ${step.id} and work_order_id = ${wo.id} and status = 'active'`;
          if (wo.activeRun) await sql`update runs set phase = 'done', finished_at = now() where id = ${runId} and plant_id = ${member.plantId}`;
          await sql`update work_orders set status = 'done' where id = ${wo.id} and plant_id = ${member.plantId}`;
          if (await isDieCenter(sql, member.plantId, step.centerId)) await dieOnMachine(sql, member.plantId, wo.id, false);
          if (wo.parts.length) snap.comboParts = await closeLeftoverShares(sql, member.plantId, wo.id);
        }
        const leftNote = snap.comboParts?.length ? ` · נסגרו ${snap.comboParts.length} שאריות של בנים` : "";
        await writeMovement(
          member.plantId,
          wo.id,
          member.userId,
          "scrap",
          `דיווח פחת: ${qty.toLocaleString("he-IL")} ${unit} ב${centerName(step.centerId)}${data.reason ? ` · נובע משלב ${data.reason}` : ""} · יתרה ${here.toLocaleString("he-IL")} → ${(here - qty).toLocaleString("he-IL")}${emptied ? ` · הפקע נסגרה ב${centerName(step.centerId)}: לא נשארה כמות` : ""}${leftNote}`,
          snap,
          sql,
        );
        return { qty: left, scrap: Number(run[0]?.scrap_qty ?? qty), closed: emptied };
      });
    });
  });

export const clearRun = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([trialAuthMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { trial: true, partner: true });
      await assertPartnerWo(member, woId);
      await assertTrialOpen(member.plantId);
      const wo = await readWo(member.plantId, woId);
      if (!wo.activeRun) throw new MesError("אין דיווח פעיל לשחרור");
      const step = wo.steps.find((s) => s.status === "active");
      if (member.role !== "manager") {
        if (!step) throw new MesError("אין שלב פעיל");
        await assertMachine(member, wo.activeRun.machineId, step.centerId);
      }
      const runId = wo.activeRun.id;
      await withTransaction(async (sql) => {
        const snap = await captureSnap(member.plantId, wo.id, sql);
        await sql`
          update runs
          set phase = 'cleared', finished_at = now()
          where id = ${runId} and plant_id = ${member.plantId}
        `;
        await writeMovement(member.plantId, wo.id, member.userId, "clear", "עצירה / שחרור מכונה", snap, sql);
        if (step && (await isDieCenter(sql, member.plantId, step.centerId))) await dieOnMachine(sql, member.plantId, wo.id, false);
      });
      return true;
    });
  });

/**
 * סיום שלב ("קידום יתרה" / "למחסן"). מסך העובד לא שולח כמויות: הכמויות מגיעות ממשטח חדש ומדיווח פחת,
 * והיתרה שבפקע היא מה שעובר הלאה. good/scrap נשארים לקריאות שמדווחות במפורש.
 */
export const finishStep = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { woId: str(o.woId, 80), good: o.good == null ? null : num(o.good), scrap: o.scrap == null ? null : num(o.scrap) };
  })
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ done: boolean; centerId: string | null; sign: PalletLabel | null; printerId: string; signNote: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { trial: true, partner: true });
      await assertPartnerWo(member, data.woId);
      await assertTrialOpen(member.plantId);
      const wo = await readWo(member.plantId, data.woId);
      // ממתין למשלוח נסגר רק בתעודה (בעלים 17.11, 190397C/3): גם ריצה שנפתחה שם לפני החסימה לא סוגרת אותו
      {
        const kinds = await stageKinds(member.plantId);
        if (wo.steps.some((s) => s.status === "active" && shipWait(s.centerId, kinds.get(s.centerId) ?? builtinKind(s.centerId)))) throw new MesError(SHIP_WAIT_REFUSAL);
      }
      if (!wo.activeRun || wo.activeRun.phase !== "run") {
        throw new MesError("צריך להיות בריצה כדי לסיים שלב");
      }
      const step = wo.steps.find((s) => s.status === "active");
      if (!step) throw new MesError("אין שלב פעיל");
      await assertMachine(member, wo.activeRun.machineId, step.centerId);
      const runId = wo.activeRun.id;
      // מה שקיבל תווית מיכל בתחנה ממשיך הלאה עם השאר (בעלים 3.11, 190443: "רשומה כמות בתחנה 0 - אמור להיות 1920")
      const leaving = wo.qty + wo.boxedHere;
      const good = data.good ?? leaving;
      const scrap = data.scrap ?? wo.activeRun.scrapQty;
      // אין סגירת שטאנץ בלי מבלט
      await dieGate(await getSql(), member.plantId, wo.id, step.centerId, member.userId);
      await packGate(await getSql(), member.plantId, wo.id, step.centerId);
      await diePlaceGate(await getSql(), member.plantId, wo.id, step.centerId, wo.steps.find((s) => s.seq === step.seq + 1)?.centerId);
      // מדפסת השילוט של המכונה: נקראת לפני הטרנזקציה
      const signPrinter = member.trial ? null : await printerForCenter(member.plantId, step.centerId, "sign", wo.activeRun.machineId);
      // הכול בטרנזקציה אחת: אם רישום התנועה נכשל, הפקע נשארת בשלב שלה ואין קידום בלי תנועה לביטול
      const finished = await withTransaction(async (sql) => {
      const snap = await captureSnap(member.plantId, wo.id, sql);
      // שני טאבלטים או לחיצה כפולה: רק הראשון מסיים את השלב
      const closed = await sql<{ id: string }>`
        update route_steps set status = 'done'
        where id = ${step.id} and work_order_id in (select id from work_orders where id = ${wo.id} and plant_id = ${member.plantId}) and status = 'active'
        returning id
      `;
      if (!closed[0]) throw new MesError("השלב כבר הסתיים");
      await sql`
        update runs
        set phase = 'done', good_qty = ${good}, scrap_qty = ${scrap}, finished_at = now()
        where id = ${runId} and plant_id = ${member.plantId}
      `;
      // פקע מאוחדת בשטאנץ: התפקיד שלה נגמר. היא נסגרת, והבנים ממשיכים כל אחד בניתוב שלו.
      // שלבים שנשמרו אחרי השטאנץ בפקע עצמה (ניתוב ישן) עוברים לבנים במקום לרוץ על המאוחדת.
      // שלב הפיצול: השטאנץ המסומן (או הראשון). רק שם קומבינציה נסגרת והבנים יוצאים לרצפה
      const atSplit = splitStepOf(wo.steps)?.id === step.id;
      const comboAtDie = atSplit && wo.parts.length > 0;
      const later = wo.steps.filter((s) => s.seq > step.seq).sort((a, b) => a.seq - b.seq);
      const next = comboAtDie ? undefined : wo.steps.find((s) => s.seq === step.seq + 1);
      // פיצול ליחידות: בשלב הפיצול של פקע רגילה עם יותר מיחידה בגיליון, הכמות עוברת מגיליונות ליחידות.
      // הצילום שומר את הכמות בגיליונות, כך שביטול סיום השלב מחזיר אותה.
      let unitsNote = "";
      // חיתוך: הגיליון נחתך ל־sheet_cut חלקים — מה שיוצא מהתחנה הוא הכמות × החיתוך (רק פעם אחת, ורק כשהכמות עוד בגיליונות)
      const inSheets = wo.parts.length > 0 || stepUnit(unitJobOf(wo), step.seq) === "sheets";
      let qtyNow = leaving;
      let grossNow = Math.max(wo.grossQty || wo.qty, leaving);
      let perSheetNow = wo.perSheet;
      if (wo.boxedHere > 0) {
        snap.qty = wo.qty;
        snap.grossQty = wo.grossQty || wo.qty;
        const moved = await sql<{ id: string }>`
          update work_orders set qty = ${leaving}, gross_qty = ${grossNow}, boxed_here = 0
          where id = ${wo.id} and plant_id = ${member.plantId} and qty = ${wo.qty} and boxed_here = ${wo.boxedHere}
          returning id
        `;
        if (!moved[0]) throw new MesError("הכמות בפקע השתנתה בינתיים. רעננו את המסך ונסו שוב");
      }
      if (cutMultipliesAt(wo.steps, step.id, wo.sheetCut, wo.cutStepId, inSheets)) {
        snap.qty = wo.qty;
        snap.grossQty = wo.grossQty || wo.qty;
        snap.cutStepId = null;
        qtyNow = leaving * wo.sheetCut;
        grossNow = grossNow * wo.sheetCut;
        perSheetNow = wo.perSheet / wo.sheetCut;
        await sql`update work_orders set qty = ${qtyNow}, gross_qty = ${grossNow}, cut_step_id = ${step.id} where id = ${wo.id} and plant_id = ${member.plantId}`;
        unitsNote = ` · חיתוך ×${wo.sheetCut}: ${leaving.toLocaleString("he-IL")} → ${qtyNow.toLocaleString("he-IL")} גיליונות (דווחו ${good.toLocaleString("he-IL")} → ${(good * wo.sheetCut).toLocaleString("he-IL")})`;
      }
      if (atSplit && convertsToUnits(wo.perSheet, wo.parts.length, wo.qtyInSheets)) {
        const units = Math.round(qtyNow * perSheetNow);
        const gross = Math.round(grossNow * perSheetNow);
        snap.qty ??= wo.qty;
        snap.grossQty ??= wo.grossQty || wo.qty;
        await sql`update work_orders set qty = ${units}, gross_qty = ${gross} where id = ${wo.id} and plant_id = ${member.plantId}`;
        unitsNote += ` · פיצול ליחידות: ${qtyNow.toLocaleString("he-IL")} גיליונות × ${perSheetNow} = ${units.toLocaleString("he-IL")} יח׳`;
      }
      // לא נשארה כמות (הכל נפסל): אין מה לקדם. הפקע נסגרת כאן, כמו משטח שלוקח את כל היתרה. פקע שנפתחה בישנה עם 0 ממשיכה כמו תמיד
      const moving = qtyNow > 0 || !(wo.grossQty > 0) ? next : undefined;
      let kidsNote = "";
      if (comboAtDie) {
        if (later.length) await sql`delete from route_steps where work_order_id = ${wo.id} and seq > ${step.seq} and status = 'pending'`;
        await sql`update work_orders set status = 'done' where id = ${wo.id} and plant_id = ${member.plantId}`;
        // מה שיוצא לכל בן הוא מה שיש פיזית: גיליונות × מקומות (בעלים 4.11). ביטול הסיום מחזיר את הכמויות. לא יצא כלום: לא נוגעים
        if (leaving > 0) {
          const kids = await sql<{ part_id: string; item_code: string; ups: number; part_qty: number; id: string; wo_no: string; qty: number; gross_qty: number; linked: string; status: string }>`
            select p.id as part_id, p.item_code, p.ups, p.qty as part_qty, w.id, w.wo_no, w.qty, w.gross_qty, w.linked, w.status
            from wo_parts p join work_orders w on w.id = p.child_wo_id
            where p.parent_wo_id = ${wo.id} and w.plant_id = ${member.plantId} order by p.item_code
          `;
          const out = unitsOut({ sheetUps: wo.sheetUps, sheetCut: wo.sheetCut, cutDone: Boolean(wo.cutStepId) || cutStepOf(wo.steps)?.status === "done", parts: kids.map((k) => ({ childQty: Number(k.qty), ups: Number(k.ups) || 0, item: k.item_code })) }, leaving, leaving);
          snap.comboParts = [];
          const notes: string[] = [];
          for (const [i, k] of kids.entries()) {
            if (k.status !== "held") continue;
            snap.comboParts.push({ partId: k.part_id, childId: k.id, subId: null, share: out[i]!, childQty: Number(k.qty), childGross: Number(k.gross_qty), linked: k.linked, released: true, partQty: Number(k.part_qty) });
            await sql`update work_orders set qty = ${out[i]!}, gross_qty = ${out[i]!} where id = ${k.id} and plant_id = ${member.plantId}`;
            await sql`update wo_parts set qty = ${out[i]!} where id = ${k.part_id} and plant_id = ${member.plantId}`;
            notes.push(`${k.wo_no} ${out[i]!.toLocaleString("he-IL")}`);
          }
          if (notes.length) kidsNote = ` · יצאו: ${notes.join(", ")}`;
        }
      } else if (moving) {
        await sql`update route_steps set status = 'active' where id = ${moving.id} and work_order_id = ${wo.id}`;
        await skipInfoSteps(sql, wo.id);
      } else {
        await sql`update work_orders set status = 'done' where id = ${wo.id} and plant_id = ${member.plantId}`;
        if (wo.parts.length && qtyNow === 0) snap.comboParts = await closeLeftoverShares(sql, member.plantId, wo.id);
      }
      // קידום יתרה מוציא שלט פקע (בעלים 8.11): כל מה שעובר לתחנה הבאה, בלי מספר משטח. נרשם תמיד, ומודפס כשיש מדפסת שילוט
      const printer = moving && !wo.parts.length ? signPrinter : null;
      const jobSign = moving && !wo.parts.length && !member.trial ? await recordJobSign(sql, member.plantId, wo.id, step.centerId, moving.centerId, member.displayName, printer?.name ?? "") : null;
      if (jobSign) snap.jobSignId = jobSign.id;
      const fallback = wo.afterRoute.length ? wo.afterRoute : later.map((s) => s.centerId);
      const split = atSplit
        ? await releaseSplit(member.plantId, member.userId, { id: wo.id, woNo: wo.woNo, combCode: wo.combCode ?? "" }, fallback, sql)
        : [];
      const finishMove = await writeMovement(
        member.plantId,
        wo.id,
        member.userId,
        "finish",
        comboAtDie
          ? `שטאנץ הסתיים · הפקע המאוחדת נסגרה${split.length ? `. ${split.length} פקעות בנים ממשיכות: ${split.map((c) => `${c.woNo} (${c.route.map((id) => centerName(id)).join(" ← ")})`).join(" · ")}` : ""}${kidsNote}`
          : (moving ? `קידום מ${centerName(step.centerId)} אל ${centerName(moving.centerId)}` : next ? `נסגרה ב${centerName(step.centerId)}: לא נשארה כמות לקדם` : "שליחה למחסן תוצ״ג") +
              (wo.boxedHere > 0 ? ` · כולל ${wo.boxedHere.toLocaleString("he-IL")} במיכלים` : "") +
              (split.length ? ` · פוצל ל-${split.length} חלקים` : "") +
              unitsNote,
        snap,
        sql,
      );
      // מונה הגיליונות של המבלט, והמבלט יורד מהמכונה
      if (await isDieCenter(sql, member.plantId, step.centerId)) {
        await recordDieCut(sql, member.plantId, wo.id, sheetsAtDie(good, inSheets, wo.perSheet), finishMove);
        await dieOnMachine(sql, member.plantId, wo.id, false);
      }
      return {
        done: !moving,
        centerId: moving?.centerId ?? null,
        sign: printer ? jobSign : null,
        printerId: printer?.id ?? "",
        signNote: jobSign && !printer ? "השלט לא הודפס: אין מדפסת שילוט לתחנה (ניהול → מדפסות). אפשר להדפיס מ\"שחזור שלט\"" : "",
      };
      });
      // שקע מודול הרכש (חלק 7): עברה לשלב של קבלן משנה → טיוטת הזמנה. אחרי שהמעבר נשמר, לא זורק
      if (finished.centerId && !member.trial) await afterStepMove(member.plantId, wo.id);
      return finished;
    });
  });

/**
 * סריקת שילוט בתחנה: הפקע לפי המספר (חדש, מהמערכת הישנה, או קוד קומבינציה) ואיפה היא עכשיו.
 * מחזיר רק מה שצריך למעבר למסך העובד — לא פרטי הזמנה.
 */
/**
 * סריקה בתור של תחנה. ברקוד של שלט משטח = מספר המשטח ("245353/2"); משטח בכתיב הישן ("245353/מ2") נמצא גם כך.
 * centerId — התחנה שסורקת: בשלטים שהודפסו לפני 13.10.2026 הברקוד הוא מספר פקע האם, והמשטח ממתין כאן כתת־פק״ע.
 * אז: פקע האם לא כאן — המשטחים שלה שכאן. אחד — הוא; כמה — pallets (המסך מסנן אליהם ושואל איזה).
 */
export const findScannedJob = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : { code: input };
    return { code: str(o.code, 80).trim().toUpperCase(), centerId: str(o.centerId, 40) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ woId: string; woNo: string; centerId: string; status: string; pallets?: string[]; mixed?: MixedKidAt[] } | null>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { partner: true });
      if (!data.code) return null;
      // פקע מאוחדת: מספר בכל סדר, או חבר שממתין לפיצול → האיחוד (combo-code.ts)
      const canonical = (await canonicalJobCode(await getSql(), member.plantId, data.code)).toUpperCase();
      // שלט ישן של משטח שאוחד לתוך אחר (1003459/19/26, 14.12): המשטח שאליו אוחד
      const code = (await mergedPalletOf(await getSql(), member.plantId, canonical))?.woNo ?? canonical;
      // ספק: רק בתור של שלב שיש לו בו מכונה, ורק פקע שעוברת אצלו
      if (member.partnerId && !partnerCenters(member).includes(data.centerId)) return null;
      const sql = await getSql();
      // שלט משטח מעורב (הבעלים 13.12, סקיצה 5): הסוגים שעל המשטח וממתינים כאן — אחד נפתח, כמה — העובד בוחר
      const kids = (await mixedKidsOf(sql, member.plantId, code)).filter((k) => k.status === "released");
      if (member.partnerId) {
        for (let i = kids.length - 1; i >= 0; i--) await assertPartnerWo(member, kids[i]!.woId, sql).catch(() => void kids.splice(i, 1));
      }
      if (kids.length) {
        const here = data.centerId ? kids.filter((k) => k.centerId === data.centerId) : [];
        if (here.length === 1) return { woId: here[0]!.woId, woNo: here[0]!.woNo, centerId: data.centerId, status: "released" };
        if (here.length > 1) return { woId: "", woNo: code, centerId: data.centerId, status: "released", mixed: here };
        // אף סוג לא כאן: איפה הם (הראשון), כמו פקע שבתחנה אחרת
        return { woId: kids[0]!.woId, woNo: kids[0]!.woNo, centerId: kids[0]!.centerId, status: "released" };
      }
      if (data.centerId) {
        const here = await sql<{ id: string; wo_no: string }>`
          select w.id, w.wo_no from work_orders w
          where w.plant_id = ${member.plantId} and w.status = 'released'
            and (replace(upper(w.wo_no), '/מ', '/') = ${samePalletNo(code)} or replace(upper(w.wo_no), '/מ', '/') like ${samePalletNo(code) + "/%"})
            and exists (select 1 from route_steps s where s.work_order_id = w.id and s.status = 'active' and s.center_id = ${data.centerId})
          order by w.wo_no
        `;
        // ספק בשלב משותף: רק עבודה שלו (assertPartnerWo); האחרות לא קיימות בשבילו
        if (member.partnerId) {
          for (let i = here.length - 1; i >= 0; i--) await assertPartnerWo(member, here[i]!.id, sql).catch(() => void here.splice(i, 1));
        }
        const exact = here.find((h) => samePalletNo(h.wo_no) === samePalletNo(code));
        const pick = exact ?? (here.length === 1 ? here[0] : undefined);
        if (pick) return { woId: pick.id, woNo: pick.wo_no, centerId: data.centerId, status: "released" };
        if (here.length > 1) return { woId: "", woNo: code, centerId: data.centerId, status: "released", pallets: here.map((h) => h.wo_no) };
      }
      const row = (await sql<{ id: string; wo_no: string; status: string; center_id: string | null }>`
        select w.id, w.wo_no, w.status,
               (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) as center_id
        from work_orders w
        where w.plant_id = ${member.plantId}
          and (replace(upper(w.wo_no), '/מ', '/') = ${samePalletNo(code)} or upper(coalesce(w.legacy_no, '')) = ${code} or upper(coalesce(w.comb_code, '')) = ${code})
        order by (w.status = 'released') desc, w.created_at desc
        limit 1
      `)[0];
      if (row && member.partnerId) await assertPartnerWo(member, row.id).catch(() => { throw new MesError("לא נמצא"); });
      return row ? { woId: row.id, woNo: row.wo_no, centerId: row.center_id ?? "", status: row.status } : null;
    });
  });

/** העובדים שיכולים לעבוד בתחנה (יש להם מכונה בה) — מנהל בוחר מי עבד בפועל ב"ממתי בעבודה" */
export const stationWorkers = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 40))
  .middleware([authMiddleware])
  .handler(async ({ data: centerId, context }): Promise<Result<{ userId: string; name: string }[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      if (member.role !== "manager") return [];
      const sql = await getSql();
      const rows = await sql<{ user_id: string; display_name: string }>`
        select distinct mb.user_id, mb.display_name
        from members mb
        join machine_grants g on g.user_id = mb.user_id
        join machines m on m.id = g.machine_id
        where mb.plant_id = ${member.plantId} and m.plant_id = ${member.plantId} and m.center_id = ${centerId} and m.active = true
        order by mb.display_name
      `;
      return rows.map((r) => ({ userId: r.user_id, name: r.display_name }));
    });
  });
