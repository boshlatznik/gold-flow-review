/**
 * משטח: פיצול כמות מדווחת לפקע בת, ושילוט שנשלח למדפסת ברירת המחדל של התחנה.
 *
 * לא עושה: לא מחשב מלאי למשלוח (api/stock.ts).
 */
import { createServerFn } from "@tanstack/react-start";
import { saveKeySign } from "@/lib/mes/api/special-sign";
import { specialKeyOf } from "@/lib/mes/rules/special-key";
import { jobPerCarton } from "@/lib/mes/rules/carton-count";
// trialAuthMiddleware: פעולות שנפתחו גם למפעלי ניסיון (בעלים 24.10, רצפת הניסיון) — הבידוד לפי plant_id, הנעילה ב־assertTrialOpen
import { authMiddleware, trialAuthMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { centerName, isCenterId, parseSpec } from "@/lib/mes/catalog";
import { orderLang, type DocLang } from "@/lib/mes/rules/doc-lang";
import { printerById, printerForCenter, spoolLabel } from "@/lib/mes/printer-api";
import { assertPartnerWo, assertTrialOpen, MesError, outsourceCentersOf, PARTNER_CLOSED, parseAfter, requireMember, settle as settleWith, type Result } from "@/lib/mes/api/core";
import { supplierPackRest } from "@/lib/mes/rules/ext-route";
import { partnerOwnsPrinter } from "@/lib/mes/partner-printer";
import { releaseSplit } from "@/lib/mes/api/combo-split";
import { applySnap, captureSnap, type WoSnap } from "@/lib/mes/api/movements";
import { comboMergeBlock, comboShare, isMainKid, motherNo, pairComboParts, palletNo, planMerge, samePalletNo, type ComboMergeSide, type MergeDonor, type MergeTake } from "@/lib/mes/rules/pallet-merge";
import { unitsLeft, unitsOut, type SheetOut } from "@/lib/mes/rules/combo-out";
import { qtyUnitAt } from "@/lib/mes/rules/move-row";
import { stepUnit, type QtyUnit } from "@/lib/mes/rules/qty-unit";
import { CUT_CENTER, convertsToUnits, cutStepOf, splitStepOf } from "@/lib/mes/rules/rework";
import { firstProducingStep, NOT_PRODUCING, overrunCheck } from "@/lib/mes/rules/first-station";
import { diePlaceGate } from "@/lib/mes/api/die-asks";
import { dieCenters, dieGate, dieOnMachine, isDieCenter, recordDieCut } from "@/lib/mes/api/dies";
import { canPrintFromQuery, rolesOf } from "@/lib/mes/rules/roles";
import { stockByOrder } from "@/lib/mes/api/stock";
import { overMax, overMaxText, overOpenedText } from "@/lib/mes/rules/over-report";
import { sheetsAtDie } from "@/lib/mes/rules/dies";
import { parseSignHide, signHideText, type SignField } from "@/lib/mes/rules/pallet-sign";
import { isNoLogoTraits, withNoLogoHide } from "@/lib/mes/rules/no-logo";
import { mixedGroup, mixedHide } from "@/lib/mes/rules/mixed-pallet";
import { parsePalletCode } from "@/lib/mes/rules/ship-scan";

class PalletError extends MesError {}

function str(v: unknown, max = 80): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
}

const settle = <T>(fn: () => Promise<T>) => settleWith(fn, "לא הצלחתי ליצור משטח");

/**
 * המספר הבא של משטח/תת־פק״ע ("…/N"; לפני 13.10.2026 "…/מN" — נספרים גם הם): אחרי המשטחים שכבר יצאו מהפקע ואחרי תת־פק״עות שכבר קיימות בשם הזה
 * (למשל בן של קומבינציה שקיבל תת־פק״ע ממשטח של הקומבינציה). כך אין שתי פקעות באותו מספר.
 */
/** מספר המשלוח הבא של הפקע: 184626/1/1 ו־184626/2/1 הם משטח 1 ומשטח 2 בשלט. משטח שבוטל משחרר את המספר */
/**
 * הספק אורז בעצמו: השלב הפעיל מסומן "ספק חיצוני" (plant_stages.outsource), המשטח דווח על מכונה של ספק (machines.partner_id: מכונת
 * הריצה הפתוחה, ובלי ריצה — משתמש הספק שמדווח), והיעד של הספק בפקע הזו הוא "ישר ללקוח" (ext_allocations.after = 'direct', ההגדרה
 * הקיימת בדיאלוג הניתוב). יעד "חוזר אלינו" — הסחורה חוזרת לאריזה במפעל, כמו קודם. דיווח על מכונה של המפעל באותו שלב לא נחשב.
 */
async function supplierPacks(sql: Sql, plantId: string, woId: string, centerId: string, machineId: string, memberPartner: string): Promise<boolean> {
  const centers = await outsourceCentersOf(sql, plantId);
  if (!centers.includes(centerId)) return false;
  const partner = machineId
    ? ((await sql<{ partner_id: string }>`select coalesce(partner_id, '') as partner_id from machines where id = ${machineId} and plant_id = ${plantId}`)[0]?.partner_id ?? "")
    : memberPartner;
  if (!partner) return false;
  const direct = await sql<{ x: number }>`
    select 1 as x from ext_allocations
    where plant_id = ${plantId} and pallet_wo_id = ${woId} and partner_id = ${partner} and after = 'direct' and status not in ('cancelled', 'done')
    limit 1
  `;
  return direct.length > 0;
}

async function nextShipNo(sql: Sql, plantId: string, woNo: string): Promise<number> {
  const root = motherNo(woNo);
  const row = await sql<{ n: number }>`
    select coalesce(max(p.ship_no), 0)::int as n from pallets p join work_orders w on w.id = p.source_wo_id
    where p.plant_id = ${plantId} and (w.wo_no = ${root} or w.wo_no like ${`${root}/%`})
  `;
  return (Number(row[0]?.n) || 0) + 1;
}

export async function nextSubNo(sql: Sql, plantId: string, woId: string, woNo: string): Promise<number> {
  const counted = await sql<{ n: number }>`
    select coalesce(max(pallet_no::int), 0)::int as n from pallets
    where plant_id = ${plantId} and source_wo_id = ${woId} and pallet_no ~ '^[0-9]{1,9}$'
  `;
  let max = Number(counted[0]?.n) || 0;
  const subs = await sql<{ wo_no: string }>`
    select wo_no from work_orders where plant_id = ${plantId} and left(wo_no, ${woNo.length + 1}) = ${`${woNo}/`}
  `;
  for (const s of subs) {
    const m = /^\/מ?(\d{1,9})$/.exec(s.wo_no.slice(woNo.length));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

/**
 * האם השלב הפעיל הוא התחנה הראשונה של הפק״ע (המייצרת — לא נייר/קדם־דפוס), ומה הכמות שנפתחה והועברה אליה.
 * תת־פק״ע של משטח או בן של קומבינציה מתחילים בתחנה מאוחרת יותר — אצלם זו לא התחנה הראשונה (שם חל איחוד משטחים).
 * opened = מה שנשאר + מה שכבר יצא במשטחים מהתחנה + הפחת שדווח בה. null = לא התחנה הראשונה.
 */
async function firstStation(
  sql: Sql,
  plantId: string,
  woId: string,
  qty: number,
  steps: { id: string; seq: number; center_id: string }[],
  active: { id: string; center_id: string },
): Promise<{ opened: number; before: number } | null> {
  const firstStep = firstProducingStep(steps.map((s) => ({ id: s.id, centerId: s.center_id, seq: Number(s.seq) })));
  if (!firstStep || firstStep.id !== active.id) return null;
  const child = await sql<{ n: number }>`
    select ((select count(*) from pallets p where p.dest_wo_id = ${woId} and p.plant_id = ${plantId}) + (select count(*) from wo_parts wp where wp.child_wo_id = ${woId} and wp.plant_id = ${plantId}))::int as n
  `;
  if (Number(child[0]?.n) > 0) return null;
  const done = await sql<{ out: number; scrap: number; gross: number; elsewhere: number }>`
    select
      (select coalesce(sum(coalesce(p.own_qty, p.qty)), 0) from pallets p
        where p.source_wo_id = ${woId} and p.plant_id = ${plantId} and p.from_center = ${active.center_id} and p.kind = 'split')::int as out,
      (select coalesce(sum(r.scrap_qty), 0) from runs r where r.work_order_id = ${woId} and r.plant_id = ${plantId} and r.step_id = ${active.id})::int as scrap,
      (select coalesce(w.gross_qty, 0) from work_orders w where w.id = ${woId} and w.plant_id = ${plantId})::int as gross,
      (select coalesce(sum(coalesce(e.own_qty, e.qty)), 0) from pallets e
        where e.source_wo_id = ${woId} and e.plant_id = ${plantId} and e.from_center <> ${active.center_id} and e.kind = 'split')::int as elsewhere
  `;
  const before = Number(done[0]?.out) || 0;
  const scrap = Number(done[0]?.scrap) || 0;
  // בעלים 1.12 (1003576 בלמינציה, 2,500 לייצור ו־600 בתחנה: "50 אחוז מעל הנותר (600) במקום מעל המוזמן (2500)"):
  // הכמות שנפתחה היא "כמות לייצור" של הפקע (gross_qty, לא יורדת כשמשטח יוצא), פחות מה שיצא ממנה בתחנות אחרות (פיצול
  // ממערכת ישנה). היתרה + המשטחים + הפחת היא רק החסם התחתון: כמות שירדה מהתחנה בדרך אחרת לא מקטינה את התקרה
  const opened = Math.max(qty + before + scrap, (Number(done[0]?.gross) || 0) - (Number(done[0]?.elsewhere) || 0));
  // דחייה בלי אישור: עד הכמות שנפתחה (הפחת כבר בתוכה)
  return { opened, before };
}

/**
 * Over-report at a LATER station (the owner 6.12, 1003460/19 at pack: 32,168 held, 37,690 counted): the physical count at the station is the
 * truth, so a later station may report more than it holds, with the same rule as the first station (FREE_OVERRUN without a question,
 * above it the worker confirms, the 55% overMax ceiling). The base is what the station received: its own qty (with container labels)
 * plus what it already reported in pallets from this job, plus the merge donors the worker took (`extra`). Container labels made above
 * the balance (#420, overOk) do not raise the base: it is capped by the job's gross_qty (what arrived; it does not drop when a pallet
 * leaves). A combination does not over-report here (its shares go to the children). ONE place, used by palletMergeOptions and createPallet.
 */
async function receivedHere(
  sql: Sql,
  plantId: string,
  wo: { id: string; qty: number; gross_qty: number },
  own: number,
  centerId: string,
  extra = 0,
): Promise<{ opened: number; before: number } | null> {
  const row = (
    await sql<{ out: number; combo: boolean }>`
      select
        (select coalesce(sum(coalesce(p.own_qty, p.qty)), 0) from pallets p
          where p.source_wo_id = ${wo.id} and p.plant_id = ${plantId} and p.from_center = ${centerId} and p.kind = 'split' and p.from_stock = 0)::int as out,
        exists (select 1 from wo_parts wp where wp.parent_wo_id = ${wo.id} and wp.plant_id = ${plantId}) as combo
    `
  )[0];
  if (row?.combo) return null;
  const before = Number(row?.out) || 0;
  const got = own + before;
  const gross = Number(wo.gross_qty) || 0;
  const received = Math.max(Number(wo.qty) + before, gross > 0 ? Math.min(got, gross) : got);
  return { opened: received + Math.max(0, extra), before };
}

/** the movement / refusal words for the over-report base: the first station counts from what was opened, a later one from what arrived */
const overBaseText = (first: boolean, n: number) => (first ? `הכמות שנפתחה (${n.toLocaleString("he-IL")})` : `מה שהגיע לתחנה (${n.toLocaleString("he-IL")})`);

/** בן של קומבינציה שהמשטח לקח חלק ממנו (subId) או את כולו (subId null — הבן עבר למשטח). released: המשטח יצא מהשטאנץ והבן כבר בתחנה הבאה, עם שלט משלו */
export type ComboPartMove = { partId: string; childId: string; subId: string | null; share: number; childQty: number; childGross: number; linked: string; released?: boolean; signId?: string; partQty?: number; heldAgain?: boolean };

/** ביטול משטח של קומבינציה: הבנים חוזרים לקומבינציה, תת־הפק״עות שנפתחו להם נמחקות והכמות חוזרת */
export async function restoreComboParts(sql: Sql, plantId: string, comboId: string, list: ComboPartMove[]) {
  for (const c of list) {
    if (c.signId) await sql`delete from pallets where id = ${c.signId} and plant_id = ${plantId}`;
    if (c.subId) {
      await sql`delete from wo_parts where child_wo_id = ${c.subId} and plant_id = ${plantId}`;
      await sql`delete from work_orders where id = ${c.subId} and plant_id = ${plantId}`;
      if (c.partQty === undefined) await sql`update wo_parts set qty = qty + ${c.share} where id = ${c.partId} and plant_id = ${plantId}`;
    } else {
      await sql`update wo_parts set parent_wo_id = ${comboId} where id = ${c.partId} and plant_id = ${plantId}`;
    }
    if (c.partQty !== undefined) await sql`update wo_parts set qty = ${c.partQty} where id = ${c.partId} and plant_id = ${plantId}`;
    await sql`update work_orders set qty = ${c.childQty}, gross_qty = ${c.childGross}, linked = ${c.linked} where id = ${c.childId} and plant_id = ${plantId}`;
    if (c.heldAgain) await sql`update work_orders set status = 'held' where id = ${c.childId} and plant_id = ${plantId}`;
  }
}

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
  if (!row) throw new PalletError("אין מפעל לחשבון");
  if (row.partner_id) {
    if (!woId) throw new PalletError(PARTNER_CLOSED);
    const member = await requireMember(userId, { partner: true });
    await assertPartnerWo(member, woId).catch((e: unknown) => {
      throw new PalletError(e instanceof Error ? e.message : PARTNER_CLOSED);
    });
    if (printerId && !(await partnerOwnsPrinter(row.plant_id, row.partner_id, printerId))) throw new PalletError("מדפיסים רק במדפסות שלכם");
    // ספק תמיד עובד, גם אם בשורה כתוב אחרת
    return { ...row, role: "operator" as const, roles: "" };
  }
  return row;
}

export type PalletLabel = {
  id: string;
  palletNo: string;
  /** מספר משלוח: רץ לכל הפקע, על משטח שיוצא לממתין למשלוח. מוצג במקום palletNo */
  shipNo?: string;
  qty: number;
  copies: number;
  withLogo: boolean;
  woNo: string;
  destWoNo: string;
  customer: string;
  orderNo: string;
  itemCode: string;
  description: string;
  fromCenter: string;
  toCenter: string;
  machineName: string;
  operatorName: string;
  printerName: string;
  /** כמה מהמשטח כבר נספר במחסן דרך ההעברות מהישנה (pallets.from_stock) */
  fromStock?: number;
  /** כמה ירד מהכמות בפקע. 0: משטח שנרשם ממה שעומד במחסן */
  ownQty?: number | null;
  /**
   * כמה מהמשטח יצא במיכלים שכבר קיבלו תוויות (boxed_here בתנועת המשטח). 0: למשטח לא הודפסו תוויות.
   * null: לא ידוע (משטח לפני 3.11 או בלי תנועה) — נחשב כולו עם תוויות, כמו קודם. בשביל שחזור התוויות של משטח (בעלים 17.11, 190397C)
   */
  boxedQty?: number | null;
  createdAt: string;
  remain: number;
  kind: string;
  /** אם ההדפסה נכשלה אחרי שהמשטח כבר נרשם: הטקסט לתצוגה. ריק = יצא לתור. */
  printError: string;
  /** "פרטים" (LOT) של ההזמנה — על השלט */
  lot: string;
  /** מזהה התחנה שממנה יצא (לא השם) — תחנה שמדפיסה תוויות מיכל מקבלת קרטונים בשלט */
  fromCenterId: string;
  /** יח׳ בקרטון: מתוויות המיכל האחרונות של הפקע, אחרת מהאריזה (pack.perCarton). 0 = לא ידוע — שואלים */
  perCarton: number;
  /** המכונה בתחנת היעד — כשיש בה מכונה פעילה אחת בלבד (משתמש, 20.10.2026: "איזה מכונה — אם יש") */
  destMachine: string;
  /** שפת המסמכים של ההזמנה: השלט באנגלית או בעברית */
  lang: DocLang;
  /** קומבינציה שיצאה מהשטאנץ: השלטים שיוצאים, אחד לכל בן */
  signs?: PalletLabel[];
  /** שדות שלא מודפסים בשלטים של ההזמנה (orders.sign_hide) */
  hide: SignField[];
  /** פקע מאוחדת: הקוד הקצר של האיחוד (COMB/0071) — מה שה־QR והברקוד נושאים במקום מחרוזת החברים. ריק: פקע רגילה */
  combCode?: string;
  /** שלט של בן שיושב על משטח מעורב: המשטח הפיזי (pallets.group_id). ריק: שלט רגיל */
  groupId?: string;
  /**
   * "שלט נוסף על אותו משטח" בדיווח בתחנה (הבעלים 13.12): שאר המשטחים (תת־הפקעות) שיושבים על אותו משטח פיזי עם המשטח הזה. ריק / חסר: משטח לבד
   */
  sameAs?: string[];
  /** שלט משטח מעורב (kind "mixed"): הסוגים שעל המשטח, שורה לכל בן. ריק: שלט רגיל */
  mixed?: MixedRow[];
  /** משטח מהשטאנץ של קומבינציה שהבנים שלו ממשיכים יחד: השלט המעורב (מודפס במקום השלטים שלהם, ה־signs נשארים לשחזור) */
  mixedSign?: PalletLabel;
};

/** שורה בשלט המעורב: בן אחד שעל המשטח (סקיצה 1 של הבעלים: מק״ט · תיאור, פרטים, הזמנה, תת־פקע, כמות; בלי לקוח) */
export type MixedRow = {
  woNo: string;
  itemCode: string;
  description: string;
  lot: string;
  orderNo: string;
  qty: number;
  /** מה שההזמנה של השורה לא מדפיסה (orders.sign_hide) */
  hide: SignField[];
};

/** הקוד הקצר של האיחוד לשלטים של פקע מאוחדת (comb_code של הפקע / המשטח שלה); שאר השלטים — כמו שהיו */
export async function withCombCodes<T extends PalletLabel>(sql: Sql, plantId: string, labels: T[]): Promise<T[]> {
  const jobNo = (l: PalletLabel) => l.destWoNo || l.woNo;
  const strip = (n: string) => n.replace(/\/מ?\d{1,4}$/, "");
  const names = [...new Set(labels.map(jobNo).filter((n) => n.includes("+")).flatMap((n) => [n, strip(n)]))];
  if (!names.length) return labels;
  const rows = await sql<{ wo_no: string; comb_code: string }>`
    select wo_no, comb_code from work_orders where plant_id = ${plantId} and comb_code <> '' and wo_no = any(${names}::text[])
  `;
  const byNo = new Map(rows.map((r) => [r.wo_no, r.comb_code]));
  return labels.map((l) => {
    const no = jobNo(l);
    const combCode = byNo.get(no) || byNo.get(strip(no)) || "";
    return combCode ? { ...l, combCode } : l;
  });
}

function mapLabel(row: {
  id: string;
  pallet_no: string;
  ship_no?: number | null;
  qty: number;
  copies: number;
  with_logo: boolean;
  wo_no: string;
  dest_wo_no: string;
  customer: string;
  order_no: string;
  item_code: string;
  description: string;
  from_center: string;
  to_center: string;
  machine_name: string;
  operator_name: string;
  printer_name?: string;
  from_stock?: number;
  own_qty?: number | null;
  boxed_qty?: number | string | null;
  created_at: string;
  kind: string;
  lot?: string | null;
  box_per?: number | string | null;
  center_traits?: string | null;
  dest_machine?: string | null;
  spec?: string | null;
  sign_hide?: string | null;
  group_id?: string | null;
}, remain = 0): PalletLabel {
  return {
    id: row.id,
    palletNo: row.pallet_no,
    shipNo: row.ship_no ? String(row.ship_no) : "",
    qty: Number(row.qty),
    copies: Number(row.copies),
    withLogo: Boolean(row.with_logo),
    woNo: row.wo_no,
    destWoNo: row.dest_wo_no,
    customer: row.customer,
    orderNo: row.order_no,
    itemCode: row.item_code,
    description: row.description,
    fromCenter: isCenterId(row.from_center) ? centerName(row.from_center) : row.from_center,
    toCenter: isCenterId(row.to_center) ? centerName(row.to_center) : row.to_center,
    machineName: row.machine_name,
    operatorName: row.operator_name,
    printerName: row.printer_name ?? "",
    fromStock: Number(row.from_stock) || 0,
    ownQty: row.own_qty === null || row.own_qty === undefined ? null : Number(row.own_qty),
    boxedQty: row.boxed_qty === null || row.boxed_qty === undefined ? null : Math.min(Number(row.qty), Math.max(0, Number(row.boxed_qty))),
    createdAt: row.created_at,
    remain,
    kind: row.kind,
    printError: "",
    lot: row.lot ?? "",
    fromCenterId: row.from_center,
    perCarton: jobPerCarton(row.box_per, row.center_traits),
    destMachine: row.dest_machine ?? "",
    lang: orderLang(parseSpec(row.spec ?? "")),
    hide: withNoLogoHide(parseSignHide(row.sign_hide), isNoLogoTraits(row.center_traits)),
    ...(row.group_id ? { groupId: row.group_id } : {}),
  };
}

/**
 * השלט המעורב של משטח פיזי (headId = pallets.id של המשטח שיצא מהגיליון בשטאנץ), מהשלטים של הבנים שמסומנים בו (group_id).
 * null — אין בנים במשטח (משטח רגיל). הלוגו לפי שורת המשטח (with_logo), ויורד אם אחת ההזמנות מורידה אותו (mixedHide).
 */
export async function mixedLabelOf(sql: Sql, plantId: string, headId: string): Promise<PalletLabel | null> {
  const head = (await sql<{ id: string; pallet_no: string; copies: number; with_logo: boolean; wo_no: string; dest_wo_no: string; from_center: string; machine_name: string; operator_name: string; printer_name: string; created_at: string }>`
    select id, pallet_no, copies, with_logo, wo_no, dest_wo_no, from_center, machine_name, operator_name, printer_name, created_at::text as created_at
    from pallets where id = ${headId} and plant_id = ${plantId}
  `)[0];
  if (!head) return null;
  const kids = await sql<{ wo_no: string; qty: number; to_center: string; item_code: string; description: string; order_no: string; lot: string | null; sign_hide: string | null; center_traits: string | null; spec: string | null }>`
    select p.wo_no, p.qty, p.to_center, p.item_code, p.description, p.order_no, o.lot, o.sign_hide, o.center_traits, o.spec
    from pallets p
    left join work_orders w on w.id = p.source_wo_id
    left join orders o on o.id = w.order_id
    where p.plant_id = ${plantId} and p.group_id = ${headId} and p.kind = 'job'
    order by p.wo_no
  `;
  if (!kids.length) return null;
  const hides = kids.map((k) => withNoLogoHide(parseSignHide(k.sign_hide), isNoLogoTraits(k.center_traits)));
  const toCenter = kids[0]!.to_center;
  const dest = (await sql<{ name: string | null }>`
    select case when count(*) = 1 then min(m.name) end as name from machines m where m.plant_id = ${plantId} and m.center_id = ${toCenter} and m.active
  `)[0]?.name;
  const label = mapLabel({
    id: head.id,
    pallet_no: head.pallet_no,
    qty: kids.reduce((sum, k) => sum + Number(k.qty), 0),
    copies: Number(head.copies),
    with_logo: Boolean(head.with_logo),
    wo_no: head.wo_no,
    dest_wo_no: head.dest_wo_no,
    customer: "",
    order_no: "",
    item_code: "",
    description: "",
    from_center: head.from_center,
    to_center: toCenter,
    machine_name: head.machine_name,
    operator_name: head.operator_name,
    printer_name: head.printer_name,
    created_at: head.created_at,
    kind: "mixed",
    dest_machine: dest ?? null,
    spec: kids[0]!.spec,
  });
  const [coded] = await withCombCodes(sql, plantId, [
    {
      ...label,
      hide: mixedHide(hides),
      mixed: kids.map((k, i) => ({ woNo: k.wo_no, itemCode: k.item_code, description: k.description, lot: k.lot ?? "", orderNo: k.order_no, qty: Number(k.qty), hide: hides[i]! })),
    },
  ]);
  return coded!;
}

/** בן שיושב על משטח מעורב, ואיפה הוא עכשיו (לסריקת השלט המעורב בתחנה — סקיצה 5 של הבעלים) */
export type MixedKidAt = { woId: string; woNo: string; itemCode: string; description: string; qty: number; centerId: string; status: string };

/**
 * הבנים של משטח מעורב לפי הקוד שנסרק (מספר המשטח של הגיליון, "…+2/3"; COMB/0071/3 כבר תורגם אליו ב־canonicalJobCode).
 * [] — הקוד הוא לא משטח מעורב. הכמות והמקום — של התת־פקע עכשיו (לא מה שהיה בשלט).
 */
export async function mixedKidsOf(sql: Sql, plantId: string, code: string): Promise<MixedKidAt[]> {
  const no = samePalletNo(code);
  const rows = await sql<{ id: string; wo_no: string; qty: number; status: string; item_code: string; description: string; center_id: string | null }>`
    select w.id, w.wo_no, w.qty, w.status, g.item_code, g.description,
           (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) as center_id
    from pallets h
    join pallets g on g.plant_id = h.plant_id and g.group_id = h.id and g.kind = 'job'
    join work_orders w on w.id = g.source_wo_id and w.plant_id = h.plant_id
    where h.plant_id = ${plantId} and replace(upper(h.dest_wo_no), '/מ', '/') = ${no}
    order by w.wo_no
  `;
  return rows.map((r) => ({ woId: r.id, woNo: r.wo_no, itemCode: r.item_code, description: r.description, qty: Number(r.qty), centerId: r.center_id ?? "", status: r.status }));
}

/** השלטים של הרשימה שהם משטח מעורב (יש בנים שמסומנים בהם) — מוחלפים בשלט המעורב המלא */
async function withMixed(sql: Sql, plantId: string, labels: PalletLabel[]): Promise<PalletLabel[]> {
  if (!labels.length) return labels;
  const heads = new Set(
    (await sql<{ group_id: string }>`
      select distinct group_id from pallets where plant_id = ${plantId} and kind = 'job' and group_id = any(${labels.map((l) => l.id)}::text[])
    `).map((r) => r.group_id),
  );
  if (!heads.size) return labels;
  const out: PalletLabel[] = [];
  for (const l of labels) out.push(heads.has(l.id) ? ((await mixedLabelOf(sql, plantId, l.id)) ?? l) : l);
  return out;
}

/**
 * "שלט נוסף על אותו משטח" בדיווחי העובדים (הבעלים 13.12: "תיקונים נוספים זה אפשרות שלט נוסף על אותו משטח בדיווחי העובדים").
 * שני משטחים (שורות split, כל אחד עם תת־פקע) שהעובד שם על משטח פיזי אחד: לכולם אותו pallets.group_id (מיגרציה 0368) — המזהה של
 * השורה הראשונה בקבוצה, גם עליה עצמה. השלט המעורב של השטאנץ (mixedLabelOf / mixedKidsOf) קורא רק שלטי בנים (kind 'job'), כך שקבוצה
 * כזו לא הופכת לשלט מעורב: כל שלט נשאר שלו, והסריקה לתעודה מסמנת אותם משטח משותף בעצמה (ship-scan.ts samePalletCore).
 */
export type PalletMate = { woId: string; woNo: string };

/** לכל תת־פקע (dest_wo_id) ברשימה: התת־פקעות האחרות על אותו משטח פיזי. קריאה אחת */
export async function palletMatesOf(sql: Sql, plantId: string, woIds: string[]): Promise<Map<string, PalletMate[]>> {
  const out = new Map<string, PalletMate[]>();
  if (!woIds.length) return out;
  const rows = await sql<{ wo_id: string; mate_id: string; mate_no: string }>`
    select p.dest_wo_id as wo_id, m.dest_wo_id as mate_id, m.dest_wo_no as mate_no
    from pallets p
    join pallets m on m.plant_id = p.plant_id and m.group_id = p.group_id and m.kind = 'split' and m.id <> p.id and m.dest_wo_id is not null
    where p.plant_id = ${plantId} and p.kind = 'split' and p.group_id is not null and p.dest_wo_id = any(${woIds}::text[])
    order by m.dest_wo_no
  `;
  for (const r of rows) {
    const list = out.get(r.wo_id) ?? [];
    if (!list.some((x) => x.woId === r.mate_id)) list.push({ woId: r.mate_id, woNo: r.mate_no });
    out.set(r.wo_id, list);
  }
  return out;
}

/** השלטים של הרשימה שיושבים על משטח משותף: sameAs = מספרי המשטחים האחרים */
async function withSameAs(sql: Sql, plantId: string, labels: PalletLabel[]): Promise<PalletLabel[]> {
  const grouped = labels.filter((l) => l.groupId && l.kind === "split");
  if (!grouped.length) return labels;
  const ids = await sql<{ id: string; dest_wo_id: string | null }>`select id, dest_wo_id from pallets where plant_id = ${plantId} and id = any(${grouped.map((l) => l.id)}::text[])`;
  const dest = new Map(ids.map((r) => [r.id, r.dest_wo_id ?? ""]));
  const mates = await palletMatesOf(sql, plantId, [...dest.values()].filter(Boolean));
  return labels.map((l) => {
    const list = mates.get(dest.get(l.id) ?? "");
    return list?.length ? { ...l, sameAs: list.map((m) => m.woNo) } : l;
  });
}

/** המשטח (שורת split) של תת־פקע לפי מספר שנסרק או הוקלד: האחרון שנרשם */
async function splitRowOf(sql: Sql, plantId: string, code: string) {
  // the sign's QR (a flow link or text) or a typed number, read as the ship scan reads it
  const parsed = parsePalletCode(String(code ?? ""));
  const no = (parsed && "woNo" in parsed ? parsed.woNo : samePalletNo(String(code ?? "").trim())).replace(/\s+/g, "").toUpperCase();
  if (!no) return null;
  return (await sql<{ id: string; dest_wo_id: string; dest_wo_no: string; to_center: string; group_id: string | null; status: string }>`
    select p.id, p.dest_wo_id, p.dest_wo_no, p.to_center, p.group_id, w.status
    from pallets p join work_orders w on w.id = p.dest_wo_id and w.plant_id = p.plant_id
    where p.plant_id = ${plantId} and p.kind = 'split' and replace(upper(p.dest_wo_no), '/מ', '/') = ${no}
    order by p.created_at desc limit 1
  `)[0] ?? null;
}

export const samePalletAtStation = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { woId: str(o.woId, 80), palletId: str(o.palletId, 80), withCode: str(o.withCode, 400), undo: o.undo === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PalletLabel[]>> => {
    return settleWith(async () => {
      const member = await memberOf(context.userId, data.woId);
      await withTransaction(async (sql) => {
        // המשטח שלי: שורת split של הפקע הזו (יצא ממנה, או שהיא התת־פקע שלו)
        const mine = (await sql<{ id: string; dest_wo_id: string | null; dest_wo_no: string; to_center: string; group_id: string | null }>`
          select id, dest_wo_id, dest_wo_no, to_center, group_id from pallets
          where id = ${data.palletId} and plant_id = ${member.plant_id} and kind = 'split' and (source_wo_id = ${data.woId} or dest_wo_id = ${data.woId})
          for update
        `)[0];
        if (!mine?.dest_wo_id) throw new PalletError("המשטח הזה לא נמצא בפקע");
        if (data.undo) {
          if (!mine.group_id) throw new PalletError("המשטח הזה לא על משטח משותף");
          await sql`update pallets set group_id = null where id = ${mine.id} and plant_id = ${member.plant_id}`;
          // משטח אחד שנשאר בקבוצה — כבר לא משותף
          const left = await sql<{ id: string }>`select id from pallets where plant_id = ${member.plant_id} and group_id = ${mine.group_id} and kind = 'split'`;
          if (left.length === 1) await sql`update pallets set group_id = null where id = ${left[0]!.id} and plant_id = ${member.plant_id} and kind = 'split'`;
          return;
        }
        const other = await splitRowOf(sql, member.plant_id, data.withCode);
        if (!other) throw new PalletError("לא מצאתי משטח במספר הזה. סורקים את השלט של המשטח השני (למשל 245353/2)");
        if (other.id === mine.id || other.dest_wo_id === mine.dest_wo_id) throw new PalletError("זה אותו משטח. סורקים את השלט השני");
        if (other.status !== "released") throw new PalletError(`${other.dest_wo_no} כבר לא פעיל ברצפה`);
        if (other.to_center !== mine.to_center) throw new PalletError(`${other.dest_wo_no} הולך לתחנה אחרת: משטח משותף רק כשהם ממשיכים יחד`);
        const onNoteNow = await sql<{ wo_id: string }>`
          select dp.wo_id from delivery_pallets dp join deliveries d on d.id = dp.delivery_id and d.status <> 'cancelled'
          where dp.plant_id = ${member.plant_id} and dp.wo_id = any(${[mine.dest_wo_id, other.dest_wo_id]}::text[])
        `;
        if (onNoteNow.length) throw new PalletError(NOTE_BLOCK);
        // קבוצה קיימת נשמרת (משטח שלישי מצטרף אליה); שתי קבוצות — מתאחדות לאחת
        const group = other.group_id ?? mine.group_id ?? other.id;
        const old = [mine.group_id, other.group_id].filter((g): g is string => Boolean(g) && g !== group);
        if (old.length) await sql`update pallets set group_id = ${group} where plant_id = ${member.plant_id} and kind = 'split' and group_id = any(${old}::text[])`;
        await sql`update pallets set group_id = ${group} where plant_id = ${member.plant_id} and id = any(${[mine.id, other.id, group]}::text[]) and kind = 'split'`;
      });
      return palletLabelsOf(await getSql(), member.plant_id, data.woId);
    }, "לא הצלחתי לסמן משטח משותף");
  });

/**
 * שלט פקע ביציאה מתחנה שהפקע עוברת ממנה בבת אחת (קדם־דפוס — משתמש, 15.10.2026: "פקע שמועברת שלב בקדם הדפוס צריכה
 * להוציא שלט אוטומטי"). נרשם כשלט מסוג job: כל הפקע, מהתחנה אל התחנה הבאה, בלי מספר משטח (לא תופס את 245353/1),
 * בלי תת־פקע ובלי להזיז כמויות. אפשר להדפיס אותו שוב מ"שחזור שלט". ההדפסה עצמה — במסך (SignPrintDialog).
 */
export async function recordJobSign(sql: Sql, plantId: string, woId: string, fromCenter: string, toCenter: string, operatorName: string, printerName: string, opts: { copies?: number; withLogo?: boolean; machineName?: string } = {}): Promise<PalletLabel> {
  const copies = opts.copies ?? 1;
  const withLogo = opts.withLogo ?? true;
  const machineName = opts.machineName ?? "";
  const w = (await sql<{ wo_no: string; qty: number; customer: string; order_no: string; item_code: string; description: string; lot: string | null; center_traits: string | null; spec: string | null; dest_machine: string | null; sign_hide: string }>`
    select w.wo_no, w.qty, o.customer, o.order_no, o.item_code, o.description, o.lot, o.center_traits, o.spec, o.sign_hide,
           (select case when count(*) = 1 then min(m.name) end from machines m where m.plant_id = w.plant_id and m.center_id = ${toCenter} and m.active) as dest_machine
    from work_orders w join orders o on o.id = w.order_id where w.id = ${woId} and w.plant_id = ${plantId}
  `)[0];
  if (!w) throw new MesError("הפקע לא נמצאה");
  const id = crypto.randomUUID();
  await sql`
    insert into pallets (
      id, plant_id, source_wo_id, dest_wo_id, pallet_no, qty, from_center, to_center, kind,
      copies, with_logo, operator_name, machine_name, printer_name, customer, order_no, item_code, description, wo_no, dest_wo_no, own_qty
    ) values (
      ${id}, ${plantId}, ${woId}, null, '', ${Number(w.qty)}, ${fromCenter}, ${toCenter}, 'job',
      ${copies}, ${withLogo}, ${operatorName}, ${machineName}, ${printerName}, ${w.customer}, ${w.order_no}, ${w.item_code}, ${w.description}, ${w.wo_no}, '', null
    )
  `;
  const [coded] = await withCombCodes(sql, plantId, [
    mapLabel(
    {
      id,
      pallet_no: "",
      qty: Number(w.qty),
      copies,
      with_logo: withLogo,
      wo_no: w.wo_no,
      dest_wo_no: "",
      customer: w.customer,
      order_no: w.order_no,
      item_code: w.item_code,
      description: w.description,
      from_center: fromCenter,
      to_center: toCenter,
      machine_name: machineName,
      operator_name: operatorName,
      printer_name: printerName,
      created_at: new Date().toISOString(),
      kind: "job",
      lot: w.lot,
      box_per: null,
      center_traits: w.center_traits,
      dest_machine: w.dest_machine,
      spec: w.spec,
      sign_hide: w.sign_hide,
    },
    Number(w.qty),
    ),
  ]);
  return coded!;
}


export const listPallets = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([trialAuthMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<PalletLabel[]>> => {
    return settle(async () => {
      const member = await memberOf(context.userId, woId);
      return palletLabelsOf(await getSql(), member.plant_id, woId);
    });
  });

/** השלטים של הפקע (שחזור שלט). גם מסך התחנה מקבל אותם בתוך getStation, בלי קריאה נפרדת (ביצועים, בעלים 7.11) */
export async function palletLabelsOf(sql: Sql, plantId: string, woId: string): Promise<PalletLabel[]> {
  const dieIds = await dieCenters(sql, plantId);
  const rows = await sql<{
    id: string;
    pallet_no: string;
    qty: number;
    copies: number;
    with_logo: boolean;
    wo_no: string;
    dest_wo_no: string;
    customer: string;
    order_no: string;
    item_code: string;
    description: string;
    from_center: string;
    to_center: string;
    machine_name: string;
    operator_name: string;
    printer_name: string;
    created_at: string;
    kind: string;
    lot: string | null;
    box_per: number | null;
    center_traits: string | null;
    dest_machine: string | null;
    spec: string | null;
    sign_hide: string | null;
    group_id: string | null;
  }>`
    select p.id, p.pallet_no, p.ship_no, p.qty, p.copies, p.with_logo, p.wo_no, p.dest_wo_no, p.customer, p.order_no,
           p.item_code, p.description, p.from_center, p.to_center, p.machine_name, p.operator_name,
           p.printer_name, p.from_stock, p.own_qty, p.created_at::text as created_at, p.kind, p.group_id, o.lot, o.center_traits, o.spec, o.sign_hide,
           (select case when count(*) = 1 then min(m.name) end from machines m where m.plant_id = p.plant_id and m.center_id = p.to_center and m.active) as dest_machine,
           (select b.units_per_box from box_labels b where b.work_order_id = p.source_wo_id and not b.extra order by b.created_at desc limit 1) as box_per,
           -- כמה מהמשטח יצא במיכלים עם תוויות: מה שעמד בתחנה עם תוויות לפני המשטח (snapshot.boxedHere של תנועת המשטח)
           (select (m.snapshot::jsonb ->> 'boxedHere')::numeric
              from movements m
              where m.plant_id = p.plant_id and m.work_order_id = p.source_wo_id and m.kind = 'pallet' and m.undone_at is null
                and p.dest_wo_id is not null and m.snapshot like '%"palletChildId":"' || p.dest_wo_id || '"%'
              order by m.created_at desc limit 1) as boxed_qty
    from pallets p
    left join work_orders w on w.id = p.source_wo_id
    left join orders o on o.id = w.order_id
    where p.plant_id = ${plantId} and (
      -- משטח שהפקע הזאת היא היעד שלו: הכרטיס של המשטח עצמו מוצא את השלט שלו (ענף query-prints, 3.11)
      p.dest_wo_id = ${woId} or
      (p.source_wo_id = ${woId} and not (p.kind = 'split' and p.from_center = any(${dieIds}) and not exists (select 1 from route_steps s where s.work_order_id = p.dest_wo_id) and exists (select 1 from wo_parts wp where wp.parent_wo_id in (p.dest_wo_id, p.source_wo_id))
        -- משטח מעורב (הבעלים 13.12): המשטח של הגיליון שבנים מסומנים בו הוא השלט המעורב — כן ברשימה
        and not exists (select 1 from pallets g where g.plant_id = p.plant_id and g.group_id = p.id and g.kind = 'job')))
      or (p.kind = 'job' and p.source_wo_id in (
        select wp.child_wo_id from wo_parts wp
        where wp.parent_wo_id = ${woId} or wp.parent_wo_id in (select pl.dest_wo_id from pallets pl where pl.source_wo_id = ${woId} and pl.dest_wo_id is not null)
      ))
      -- בכרטיס של בן: גם השלט המעורב של המשטח שהוא יושב עליו
      or p.id in (select g.group_id from pallets g where g.plant_id = ${plantId} and g.source_wo_id = ${woId} and g.group_id is not null and g.kind = 'job')
    )
    order by p.created_at desc
  `;
  return withSameAs(sql, plantId, await withMixed(sql, plantId, await withCombCodes(sql, plantId, rows.map((row) => mapLabel(row)))));
}

/**
 * תת־פק״עות שאפשר לאחד מהן לתוך משטח: אותה פק״ע אם ואותה הזמנה (אותו מק״ט), באותה תחנה,
 * משוחררות ולא רצות עכשיו על מכונה. לפי סדר המשטחים (מ1, מ2…).
 */
async function mergeDonors(
  sql: Sql,
  plantId: string,
  wo: { id: string; wo_no: string; order_id: string; comb_code: string | null; qty_in_sheets: boolean; cut_step_id: string | null },
  centerId: string,
  combos = false,
): Promise<(MergeDonor & { gross: number })[]> {
  // בתוך משטח גדול מהיתרה קומבינציה לא לוקחת ממשטח אחר. איחוד מהכפתור: mergeComboPallets
  const combo = await sql<{ n: number }>`select count(*)::int as n from wo_parts where parent_wo_id = ${wo.id} and plant_id = ${plantId}`;
  if ((Number(combo[0]?.n) > 0) !== combos) return [];
  const rows = await sql<{ id: string; wo_no: string; qty: number; gross_qty: number }>`
    select w.id, w.wo_no, w.qty, w.gross_qty
    from work_orders w
    where w.plant_id = ${plantId} and w.id <> ${wo.id} and w.status = 'released' and w.qty > 0
      and w.order_id = ${wo.order_id}
      and coalesce(w.comb_code, '') = ${wo.comb_code ?? ""}
      and regexp_replace(w.wo_no, '/מ?[0-9].*$', '') = ${motherNo(wo.wo_no)}
      -- אותה יחידת מידה: לפני/אחרי ההכפלה בחיתוך כאן; גיליונות/יחידות בשלב הפעיל — למטה (unitsAtActive)
      and (w.cut_step_id is null) = ${wo.cut_step_id == null}
      and w.boxed_here = 0
      and (exists (select 1 from wo_parts p where p.parent_wo_id = w.id)) = ${combos}
      and exists (select 1 from route_steps s where s.work_order_id = w.id and s.status = 'active' and s.center_id = ${centerId})
      and not exists (select 1 from runs r where r.work_order_id = w.id and r.phase in ('setup', 'run'))
      -- משטח על תעודת משלוח (גם טיוטה) או בטיוטת סריקה לא מתאחד (הבעלים 3.12, 1003392/1/1: אוחד חזרה ל־1003392/1 אחרי ש־M00305 הונפקה איתו,
      -- וה־1,120 שיצאו נספרו שוב במלאי)
      and not exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled')
      and not exists (select 1 from ship_scan_pallets sp where sp.wo_id = w.id)
      and not exists (select 1 from ship_scan_boxes sb where sb.wo_id = w.id)
    order by w.created_at, w.wo_no
  `;
  if (!rows.length) return [];
  const units = await unitsAtActive(sql, plantId, [wo.id, ...rows.map((r) => r.id)]);
  return rows
    .filter((r) => units.get(r.id) === units.get(wo.id))
    .map((r) => ({ id: r.id, woNo: r.wo_no, qty: Number(r.qty), gross: Number(r.gross_qty) || Number(r.qty) }));
}

/**
 * היחידה של הכמות (גיליונות / יחידות) של כל פקע בשלב הפעיל שלה, לפי stepUnit (הבעלים 13.12, 1003530/1/1 ו־1003532/1/1 באריזה:
 * "לא ניתן לאחד"). qty_in_sheets אומר רק שהפקע נשמרה בגיליונות: אחרי הפיצול בשטאנץ הכמות שלה כבר ביחידות, והמשטח שיצא ממנה
 * נשמר ביחידות (qty_in_sheets false) — השוואה של הדגל חסמה איחוד של שתי כמויות ביחידות.
 */
async function unitsAtActive(sql: Sql, plantId: string, ids: string[]): Promise<Map<string, QtyUnit>> {
  const list = JSON.stringify(ids);
  const [wos, steps] = await Promise.all([
    sql<{ id: string; qty_in_sheets: boolean; sheet_ups: number; per_sheet: number | null; parts: number }>`
      select w.id, w.qty_in_sheets, w.sheet_ups, o.per_sheet, (select count(*)::int from wo_parts p where p.parent_wo_id = w.id) as parts
      from work_orders w left join orders o on o.id = w.order_id
      where w.plant_id = ${plantId} and w.id in (select jsonb_array_elements_text(${list}::jsonb))
    `,
    sql<{ work_order_id: string; seq: number; center_id: string; status: string; split: boolean }>`
      select work_order_id, seq, center_id, status, split from route_steps where work_order_id in (select jsonb_array_elements_text(${list}::jsonb)) order by seq
    `,
  ]);
  const out = new Map<string, QtyUnit>();
  for (const w of wos) {
    const mine = steps.filter((s) => s.work_order_id === w.id).map((s) => ({ centerId: s.center_id, seq: Number(s.seq), split: Boolean(s.split), status: s.status }));
    const active = mine.find((s) => s.status === "active");
    const job = { steps: mine, perSheet: Number(w.per_sheet) || 1, partCount: Number(w.parts) || 0, sheetUps: Number(w.sheet_ups) || 0, qtyInSheets: Boolean(w.qty_in_sheets) };
    out.set(w.id, active ? stepUnit(job, active.seq) : w.qty_in_sheets ? "sheets" : "units");
  }
  return out;
}

/**
 * משטח גדול מהיתרה של התת־פק״ע: ממי לוקחים את ההפרש, לפי הסדר. המסך שואל את העובד על כל אחת.
 * own: היתרה של הפקע עצמה. short: כמה חסר גם אחרי כל מי שזמין בתחנה.
 */
export const palletMergeOptions = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { woId: str(o.woId, 80), qty: num(o.qty) };
  })
  .middleware([authMiddleware])
  .handler(
    async ({
      data,
      context,
    }): Promise<
      Result<{
        own: number;
        takes: MergeTake[];
        short: number;
        /** בתחנה הראשונה: לא איחוד אלא תקרה — הכמות שנפתחה, עד 10% בלי שאלה */
        /** first: the first station (base = opened); false: a later station (base = what arrived, receivedHere) */
        overrun: null | { opened: number; before: number; ask: boolean; over: number; pct: number; capped: number; first: boolean };
        /** דיווח מעל מה שיש בתחנה: עד 18.11 מנהל, בכל התחנות. נקרא בכל דיווח: מסך שנשאר פתוח מהלילה לא מחזיק את הכלל של אתמול */
      }>
    > => {
      return settle(async () => {
        const member = await memberOf(context.userId, data.woId);
        const sql = await getSql();
        const wo = (await sql<{ id: string; wo_no: string; order_id: string; comb_code: string | null; qty: number; gross_qty: number; boxed_here: number; qty_in_sheets: boolean; cut_step_id: string | null }>`
          select id, wo_no, order_id, comb_code, qty, gross_qty, boxed_here, qty_in_sheets, cut_step_id from work_orders where id = ${data.woId} and plant_id = ${member.plant_id}
        `)[0];
        if (!wo) throw new PalletError("הפקע לא נמצאה");
        const own = Number(wo.qty) + (Number(wo.boxed_here) || 0);
        const steps = await sql<{ id: string; seq: number; center_id: string; status: string }>`
          select id, seq, center_id, status from route_steps where work_order_id = ${wo.id} order by seq
        `;
        const active = steps.find((s) => s.status === "active");
        if (!active || data.qty <= own) return { own, takes: [], short: 0, overrun: null };
        const first = await firstStation(sql, member.plant_id, wo.id, own, steps, active);
        if (first) {
          const check = overrunCheck(first.opened, first.before, data.qty);
          return { own, takes: [], short: 0, overrun: { opened: first.opened, before: first.before, ask: check.ask, over: check.over, pct: check.pct, capped: check.capped, first: true } };
        }
        // a later station: merge donors first, as before; what they do not cover is an over-report against what arrived (receivedHere)
        const plan = planMerge(data.qty - own, await mergeDonors(sql, member.plant_id, wo, active.center_id));
        const takes = plan.takes.map(({ id, woNo, qty, take }) => ({ id, woNo, qty, take }));
        if (plan.short === 0) return { own, takes, short: 0, overrun: null };
        const base = await receivedHere(sql, member.plant_id, wo, own, active.center_id, takes.reduce((n, x) => n + x.take, 0));
        const check = base ? overrunCheck(base.opened, base.before, data.qty) : null;
        return { own, takes, short: plan.short, overrun: base && check ? { opened: base.opened, before: base.before, ask: check.ask, over: check.over, pct: check.pct, capped: check.capped, first: false } : null };
      });
    },
  );

/**
 * שלט למשטח שכבר עומד במחסן, בפקע מהמערכת הישנה (בעלים 3.11: "ניתן גם לשחזר שלט משאילתא"; 163491, 190453). בישנה אין משטחים, ולכן אין ממה להדפיס.
 * נרשם משטח כאילו יצא מהתחנה האחרונה, עם פקע משטח בממתין למשלוח שאפשר לסרוק לתעודה. הכמות בפקע לא זזה (own_qty 0).
 * from_stock: מה שמהמשטח כבר נספר במחסן דרך ההעברות יורד מהפקע הישנה (jobOutput), ולכן לא נספר פעמיים. במחסן נשאר מה שהיה, ואם המשטחים יותר ממה שרשום, במחסן המשטחים.
 */
export const stockPallet = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { woId: str(o.woId, 80), qty: num(o.qty), palletNo: Math.max(0, Math.floor(num(o.palletNo))) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ palletId: string; destWoNo: string }>> => {
    return settle(async () => {
      if (data.qty < 1) throw new PalletError("חסרה כמות למשטח");
      const member = await memberOf(context.userId);
      if (!canPrintFromQuery({ role: member.role, roles: rolesOf(member.roles) })) throw new PalletError("שלט למשטח במחסן: למנהל ייצור ולאדמיניסטרציה");
      return withTransaction(async (tx) => {
        const wo = (
          await tx<{ id: string; wo_no: string; order_id: string; qty: number; gross_qty: number; job_type: string; status: string; legacy_no: string | null; created_by: string; sheet_ups: number; comb_code: string; sheet_cut: number | null; cut_step_id: string | null; after_route: string; customer: string; order_no: string; item_code: string; description: string }>`
            select w.id, w.wo_no, w.order_id, w.qty, w.gross_qty, w.job_type, w.status, w.legacy_no, w.created_by, w.sheet_ups, w.comb_code, w.sheet_cut, w.cut_step_id, w.after_route,
                   o.customer, o.order_no, coalesce(nullif(w.comb_code, ''), o.item_code) as item_code, o.description
            from work_orders w join orders o on o.id = w.order_id
            where w.id = ${data.woId} and w.plant_id = ${member.plant_id}
            for update of w
          `
        )[0];
        if (!wo) throw new PalletError("הפקע לא נמצאה");
        if (!(wo.legacy_no ?? "").trim()) throw new PalletError("רק בפקע מהמערכת הישנה. בפקע של GOLD FLOW משטח יוצא מהתחנה");
        if (wo.status !== "released" || Number(wo.sheet_ups) > 0) throw new PalletError("הפקע לא ברצפה");
        const steps = await tx<{ center_id: string; status: string }>`select center_id, status from route_steps where work_order_id = ${wo.id} order by seq`;
        if (!steps.some((s) => s.center_id === "ship" && s.status === "active")) throw new PalletError("הפקע לא בממתין למשלוח");
        const from = steps.filter((s) => s.center_id !== "ship").at(-1)?.center_id ?? "ship";
        const n = data.palletNo || (await nextSubNo(tx, member.plant_id, wo.id, wo.wo_no));
        if (n > 9999) throw new PalletError("מספר משטח: עד 4 ספרות. הסורק לא קורא יותר");
        const destNo = palletNo(wo.wo_no, n);
        const taken = await tx<{ id: string }>`
          select id from work_orders where plant_id = ${member.plant_id} and wo_no = ${destNo}
          union all select id from pallets where source_wo_id = ${wo.id} and pallet_no = ${String(n)}
        `;
        if (taken.length) throw new PalletError(`משטח ${n} כבר קיים בפקע`);
        // הנעילה שהמלאי דורש: תעודה שיוצאת באותו רגע לא תשנה את החשבון באמצע
        await tx`select id from orders where id = ${wo.order_id} for update`;
        const stock = (await stockByOrder(member.plant_id, [wo.order_id], tx)).get(wo.order_id);
        // המחסן בלי החיתוך באפס: יצא יותר ממה שדווח (הדיווח בישנה מאחר) זה מספר שלילי, והמשטח ממלא אותו
        const balance = Number(stock?.ready ?? 0) - Number(stock?.taken ?? 0);
        // מה שכבר על משטח בממתין למשלוח לא נלקח פעמיים. משטח בתחנה אחרת עוד לא במחסן
        const onPallets = Number(
          (
            await tx<{ q: number }>`
              select coalesce(sum(w.qty), 0)::int as q from pallets p join work_orders w on w.id = p.dest_wo_id
              where p.source_wo_id = ${wo.id} and w.status = 'released'
                and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'ship' and s.status = 'active')
                and not exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled')
            `
          )[0]?.q ?? 0,
        );
        // משטחים יותר ממה שרשום אחרי תעודה מהמשרד: מה שנשאר במחסן הוא על המשטח הזה, ולא נוסף עליו
        const room = balance < 0 || onPallets > balance ? balance : balance - onPallets;
        const fromStock = Math.min(data.qty, room);
        // התאריך על השלט: מתי הסחורה הגיעה למחסן, ולא היום שבו נרשם השלט
        const lastIn = (
          await tx<{ at: string | null }>`
            select max(m.created_at)::text as at from movements m
            where m.work_order_id = ${wo.id} and m.kind = 'legacy' and m.undone_at is null
              and m.summary like 'העברה: % → ממתין למשלוח%' and m.summary not like 'העברה: ממתין למשלוח →%'
          `
        )[0]?.at;
        const snap = await captureSnap(member.plant_id, wo.id, tx);
        const destId = crypto.randomUUID();
        const palletId = crypto.randomUUID();
        snap.qty = Number(wo.qty);
        snap.grossQty = Number(wo.gross_qty);
        snap.palletChildId = destId;
        await tx`
          insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by, sheet_ups, comb_code, qty_in_sheets, sheet_cut, cut_step_id, after_route)
          values (${destId}, ${member.plant_id}, ${destNo}, ${wo.order_id}, ${data.qty}, ${data.qty}, ${wo.job_type}, ${wo.wo_no}, 'released', ${context.userId}, 0, ${wo.comb_code}, false, ${wo.sheet_cut}, ${wo.cut_step_id}, ${wo.after_route ?? ""})
        `;
        await tx`
          insert into route_steps (id, work_order_id, seq, center_id, status, split, rework, cut_mult)
          values (${crypto.randomUUID()}, ${destId}, 1, 'ship', 'active', false, false, false)
        `;
        await tx`
          insert into pallets (id, plant_id, source_wo_id, dest_wo_id, pallet_no, ship_no, qty, from_center, to_center, kind, copies, with_logo, operator_name, machine_name, printer_name, customer, order_no, item_code, description, wo_no, dest_wo_no, own_qty, from_stock, created_at)
          values (${palletId}, ${member.plant_id}, ${wo.id}, ${destId}, ${String(n)}, ${await nextShipNo(tx, member.plant_id, wo.wo_no)}, ${data.qty}, ${from}, 'ship', 'split', 1, true, ${member.display_name}, '', '', ${wo.customer}, ${wo.order_no}, ${wo.item_code}, ${wo.description}, ${wo.wo_no}, ${destNo}, 0, ${fromStock}, coalesce(${lastIn ?? null}::timestamptz, now()))
        `;
        await tx`
          insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
          values (${crypto.randomUUID()}, ${member.plant_id}, ${wo.id}, 'pallet', ${`משטח ${n} · ${data.qty} יחידות אל ממתין למשלוח · ${destNo} · מהמלאי במחסן`}, ${context.userId}, ${JSON.stringify(snap)})
        `;
        return { palletId, destWoNo: destNo };
      });
    });
  });

export const createPallet = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return {
      woId: str(o.woId, 80),
      qty: num(o.qty),
      copies: Math.min(20, Math.max(1, num(o.copies) || 1)),
      withLogo: o.withLogo !== false,
      print: o.print !== false,
      kind: o.kind === "label" ? "label" : "split",
      printerId: str(o.printerId, 80),
      /** תת־פק״עות שהעובד אישר לאחד מהן את ההפרש, לפי הסדר */
      merge: Array.isArray(o.merge) ? o.merge.slice(0, 20).map((v) => str(v, 80)).filter(Boolean) : [],
      /** בתחנה הראשונה: העובד אישר דיווח של יותר מ־10% מעל הכמות שנפתחה */
      overOk: o.overOk === true,
      /** בתחנה הראשונה: העובד דחה את החריגה — נוצר משטח בגובה הכמות שנפתחה, ומה שמעליה נזרק */
      overReject: o.overReject === true,
      /** משטח לפי נתוני המשטח (תוויות + משטח בלחיצה אחת): כל המשטח במיכלים עם תוויות. לא מכוסה — לא נרשם (the owner 8.12, 191728/1) */
      labelled: o.labelled === true,
    };
  })
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<PalletLabel>> => {
    return settle(async () => {
      if (data.qty < 1) throw new PalletError("חסרה כמות למשטח");
      const member = await memberOf(context.userId, data.woId, data.printerId);
      await assertTrialOpen(member.plant_id);
      const sql = await getSql();
      const rows = await sql<{
        id: string;
        wo_no: string;
        order_id: string;
        qty: number;
        gross_qty: number;
        job_type: string;
        linked: string;
        sheet_ups: number;
        comb_code: string;
        status: string;
        customer: string;
        order_no: string;
        item_code: string;
        description: string;
        lot: string | null;
        qty_in_sheets: boolean;
        boxed_here: number;
        sheet_cut: number | null;
        cut_step_id: string | null;
        after_route: string;
        sheet_plan: string;
        per_sheet: number | null;
      }>`
        select w.id, w.wo_no, w.order_id, w.qty, w.gross_qty, w.job_type, w.linked, w.sheet_ups, w.comb_code, w.status,
               w.qty_in_sheets, w.boxed_here, w.sheet_cut, w.cut_step_id, w.after_route, w.sheet_plan, o.per_sheet,
               o.customer, o.order_no, coalesce(nullif(w.comb_code, ''), o.item_code) as item_code, o.description, o.lot
        from work_orders w
        join orders o on o.id = w.order_id
        where w.id = ${data.woId} and w.plant_id = ${member.plant_id}
      `;
      const wo = rows[0];
      if (!wo) throw new PalletError("הפקע לא נמצאה");
      if (wo.status !== "released") throw new PalletError("הפקע לא משוחררת לרצפה");
      if (data.qty > Number(wo.qty) && data.kind !== "split") throw new PalletError("הכמות גדולה מהיתרה בתחנה");
      // מה שיכול לצאת במשטח: היתרה, ועוד מה שכבר קיבל תווית מיכל בתחנה (בעלים 3.11: "לאחר הפקת תווית המיכל צריך להשאיר את האפשרות לדווח שילוט משטח")
      const boxed = data.kind === "split" ? Number(wo.boxed_here) || 0 : 0;
      const avail = Number(wo.qty) + boxed;
      // מעל היתרה: רק בתחנה הראשונה, והעובד מאשר (rules/over-report)

      const steps = await sql<{ id: string; seq: number; center_id: string; status: string; split: boolean; rework: boolean; cut_mult: boolean; queue_pos: number | null }>`
        select id, seq, center_id, status, split, rework, cut_mult, queue_pos from route_steps where work_order_id = ${wo.id} order by seq
      `;
      const active = steps.find((step) => step.status === "active");
      if (!active) throw new PalletError("אין שלב פעיל");
      // משטח מהשטאנץ רק עם מבלט במלאי / במכונה
      if (data.kind === "split") await dieGate(sql, member.plant_id, wo.id, active.center_id, context.userId);
      if (NOT_PRODUCING.includes(active.center_id)) {
        throw new PalletError(`${centerName(active.center_id)} לא יוצרת משטח. המשטח נוצר בתחנה הראשונה שמייצרת את הכמות`);
      }
      // התחנה הראשונה: הכמות שנפתחה היא התקרה, עד 10% מעליה בלי שאלה, מעל — באישור העובד
      const first = data.kind === "split" ? await firstStation(sql, member.plant_id, wo.id, avail, steps, active) : null;
      // תחנה מאוחרת: קודם האיחוד שהעובד אישר (התת־פק״עות לפי הסדר), ומה שלא מתכסה — דיווח מעל מה שהגיע לתחנה (receivedHere)
      let takes: (MergeTake & { gross: number })[] = [];
      let mergeShort = 0;
      if (data.kind === "split" && data.qty > avail && !first && data.merge.length) {
        const donors = await mergeDonors(sql, member.plant_id, wo, active.center_id);
        const chosen = data.merge.map((id) => donors.find((d) => d.id === id));
        if (chosen.some((d) => !d)) throw new PalletError("אחד המשטחים לאיחוד כבר לא זמין בתחנה. רעננו את המסך ונסו שוב");
        const plan = planMerge(data.qty - avail, chosen as (MergeDonor & { gross: number })[]);
        takes = plan.takes as (MergeTake & { gross: number })[];
        mergeShort = plan.short;
      }
      const takenQty = takes.reduce((n, x) => n + x.take, 0);
      // תחנה מאוחרת: גם אחרי תוויות מיכל מעל היתרה (#420) הדיווח נבדק מול מה שהגיע, ונרשם בתנועה
      const base = first
        ? { opened: first.opened, before: first.before }
        : data.kind === "split" && (data.qty > avail + takenQty || data.overOk)
          ? await receivedHere(sql, member.plant_id, wo, avail, active.center_id, takenQty)
          : null;
      const overFor = (q: number) =>
        !base ? null : first ? (q > avail ? overrunCheck(base.opened, base.before, q) : null) : q > avail + takenQty || q > base.opened - base.before ? overrunCheck(base.opened, base.before, q) : null;
      let overrun = overFor(data.qty);
      if (overrun && overrun.over <= 0) overrun = null;
      // דחיית החריגה לא מבטלת את הדיווח: המשטח יוצא בגובה הבסיס (מה שנפתח / מה שהגיע), ורק מה שמעליו נזרק
      let rejected = 0;
      if (overrun?.ask && data.overReject && !data.overOk) {
        if (overrun.capped < 1) throw new PalletError(first ? "לא נשארה כמות עד הכמות שנפתחה" : "לא נשארה כמות עד מה שהגיע לתחנה");
        rejected = overrun.over;
        data.qty = overrun.capped;
        overrun = overFor(data.qty);
        if (overrun && overrun.over <= 0) overrun = null;
      }
      // עד 55% מעל הבסיס, גם באישור (בעלים 16.11, 1.12)
      if (overrun && base && base.before + data.qty > overMax(base.opened)) {
        throw new PalletError(`הדיווח ${first ? overOpenedText(base.opened, base.before) : overMaxText(base.opened)}`);
      }
      if (overrun?.ask && !data.overOk) {
        throw new PalletError(
          `הדיווח מעל ${overBaseText(Boolean(first), base!.opened)} ב־${overrun.over.toLocaleString("he-IL")} (${overrun.pct}%) — יותר מ־10%. צריך אישור העובד בתחנה`,
        );
      }
      // התוויות והשלט של משטח בלחיצה אחת הם אותה כמות: שלט על 6,130 ותוויות על 5,100 (21 "מתוך 21", האחרונה 100) לא נרשם
      if (data.labelled && data.kind === "split" && boxed < data.qty) {
        throw new PalletError(
          `התוויות בתחנה מכסות ${boxed.toLocaleString("he-IL")} יח׳ והמשטח ${data.qty.toLocaleString("he-IL")}. המשטח לא נרשם: לוחצים שוב, והתוויות החסרות יודפסו לפני המשטח`,
        );
      }
      if (data.kind === "split" && data.qty > avail && !first && !overrun) {
        if (mergeShort > 0) throw new PalletError(`הכמות גדולה מהיתרה בתחנה: חסרים ${mergeShort.toLocaleString("he-IL")} גם אחרי האיחוד`);
        if (!data.merge.length) throw new PalletError("הכמות גדולה מהיתרה בתחנה");
      }
      // מה עובר לתת־הפק״ע של המשטח: יחידת המידה, החיתוך והחלוקה לבנים — כמו שהיו ממשיכים בפקע עצמה
      const parts = await sql<{ id: string; order_id: string; child_wo_id: string | null; item_code: string; description: string; qty: number; ups: number; after_route: string }>`
        select id, order_id, child_wo_id, item_code, description, qty, ups, after_route from wo_parts where parent_wo_id = ${wo.id} order by item_code
      `;
      const isCombo = parts.length > 0;
      const split = splitStepOf(steps.map((s) => ({ id: s.id, centerId: s.center_id, seq: Number(s.seq), split: Boolean(s.split) })));
      const atSplit = split?.id === active.id;
      const beforeSplit = !split || Number(active.seq) < split.seq;
      // קומבינציה בשלב הפיצול: המשטח יוצא מהשטאנץ עכשיו ומתחלק לבנים, וכל בן ממשיך לתחנה שלו (בעלים 4.11: "העברה חלקית קורת בפועל בשוטף")
      const comboOut = data.kind === "split" && isCombo && atSplit;
      const headAfter = parseAfter(wo.after_route ?? "");
      const afterDie = !comboOut ? [] : headAfter.length ? headAfter : steps.filter((s) => Number(s.seq) > Number(active.seq)).sort((a, b) => Number(a.seq) - Number(b.seq)).map((s) => s.center_id);
      const afterOf = (p: { after_route: string }) => parseAfter(p.after_route)[0] ?? afterDie[0] ?? "";
      if (comboOut && parts.some((p) => p.child_wo_id && !afterOf(p))) throw new PalletError("אין ניתוב אחרי השטאנץ לאחד הבנים: קובעים ניתוב במסך השחרור, ואז מעבירים");
      if (data.kind === "split" && isCombo && data.qty > avail && !first) throw new PalletError("הכמות גדולה מהיתרה בתחנה (קומבינציה לא מתאחדת)");
      const sheetCut = Math.max(1, Number(wo.sheet_cut) || 1);
      const perSheet = Number(wo.per_sheet) || 1;
      // כמו בסיום שלב (finishStep): גיליונות עד שלב הפיצול (כולל), יחידות אחריו
      const perSheetBefore = wo.cut_step_id ? perSheet / sheetCut : perSheet;
      const sheetJob = convertsToUnits(perSheetBefore, 0, Boolean(wo.qty_in_sheets));
      const inSheets = isCombo || (sheetJob && Boolean(split) && Number(active.seq) <= split!.seq);
      // יציאה מהחיתוך: כל משטח מוכפל בחיתוך (פעם אחת — רק כשהכמות עוד לא הוכפלה)
      const cutStep = cutStepOf(steps.map((s) => ({ id: s.id, centerId: s.center_id, seq: Number(s.seq), cutMult: Boolean(s.cut_mult) })));
      const cutNow = active.center_id === CUT_CENTER && active.id === cutStep?.id && sheetCut > 1 && !wo.cut_step_id && inSheets;
      const perSheetNow = cutNow ? perSheet / sheetCut : perSheetBefore;
      // יציאה משלב הפיצול בפקע רגילה: הגיליונות הופכים ליחידות
      const unitsNow = atSplit && !isCombo && convertsToUnits(perSheetNow, 0, Boolean(wo.qty_in_sheets));
      const next = steps
        .filter((step) => Number(step.seq) > Number(active.seq))
        .sort((a, b) => Number(a.seq) - Number(b.seq))[0];
      const runs = await sql<{
        id: string;
        step_id: string;
        machine_id: string;
        operator_id: string;
        phase: string;
        good_qty: number;
        scrap_qty: number;
        started_at: string;
        setup_done_at: string | null;
        finished_at: string | null;
        machine_name: string;
      }>`
        select r.id, r.step_id, r.machine_id, r.operator_id, r.phase, r.good_qty, r.scrap_qty,
               r.started_at::text as started_at, r.setup_done_at::text as setup_done_at,
               r.finished_at::text as finished_at, m.name as machine_name
        from runs r
        join machines m on m.id = r.machine_id
        where r.work_order_id = ${wo.id} and r.plant_id = ${member.plant_id}
      `;
      const openRun = runs.find((run) => run.phase === "setup" || run.phase === "run");
      const printer = data.print
        ? data.printerId
          ? await printerById(member.plant_id, data.printerId)
          : await printerForCenter(member.plant_id, active.center_id, "sign", openRun?.machine_id ?? "")
        : null;
      if (data.print && !printer) throw new PalletError("אין מדפסת שילוט ברירת מחדל לתחנה (ניהול → מדפסות)");
      const n = await nextSubNo(sql, member.plant_id, wo.id, wo.wo_no);
      const palletId = crypto.randomUUID();
      const movementId = crypto.randomUUID();
      // משטח בתחנה האחרונה במסלול — גם בממתין למשלוח עצמו, וגם במסלול שנגמר בלי שלב משלוח (פקעות מהישנה) — עובר לממתין
      // למשלוח, ולא נסגר "אל מחסן" (בעלים 15.11, 191625/1/1/1 ו־192482/1/1: "המשטחים אמורים להיות ממתינים למשלוח"). סגור אין
      // מה לסרוק: הסריקה והתעודה עובדות רק על משטח שעומד בממתין למשלוח
      const toShip = data.kind === "split" && !comboOut && !next;
      // ספק חיצוני שאורז בעצמו ("ישר ללקוח"): משטח שדווח על מכונה של הספק בשלב outsource, והשלב הבא אריזה — הולך ישר לממתין
      // למשלוח, האריזה נסגרת במשטח (בעלים 6.12, 192380: "תתקן"). המשטח שומר את מספר הפקע שלו, אז השלט שהספק הדפיס נסרק לתעודה
      const restAfter = steps.filter((step) => Number(step.seq) > Number(active.seq)).sort((a, b) => Number(a.seq) - Number(b.seq));
      const packedAtSupplier =
        data.kind === "split" && !comboOut && next?.center_id === "pack" && (await supplierPacks(sql, member.plant_id, wo.id, active.center_id, openRun?.machine_id ?? "", member.partner_id))
          ? supplierPackRest(restAfter.map((s) => s.center_id))
          : null;
      const toCenter = comboOut ? (parts.map(afterOf).find(Boolean) ?? "מחסן") : packedAtSupplier ? "ship" : next ? next.center_id : toShip ? "ship" : "מחסן";
      // איחוד: המשטח גדול מהיתרה. כל היתרה של הפקע נכנסת, וההפרש נלקח מהתת־פק״עות שהעובד אישר, לפי הסדר (takes, למעלה)
      // על המשטח קודם מה שכבר קיבל תווית מיכל, ואחריו היתרה
      const fromBoxes = Math.min(data.qty, boxed);
      const ownQty = Math.min(data.qty - fromBoxes, Number(wo.qty));
      const remain = Number(wo.qty) - ownQty;
      const boxedLeft = boxed - fromBoxes;
      const emptied = remain === 0 && boxedLeft === 0;
      let shipNo: number | null = null;
      if (data.kind === "split") await diePlaceGate(sql, member.plant_id, wo.id, active.center_id, next?.center_id);
      // מה שיוצא על המשטח: אחרי חיתוך — כפול החיתוך; אחרי פיצול ליחידות — כפול היחידות במבלט
      const outQty = Math.round(data.qty * (cutNow ? sheetCut : 1) * (unitsNow ? perSheetNow : 1));
      const outNote = cutNow
        ? ` · חיתוך ×${sheetCut}: ${data.qty.toLocaleString("he-IL")} → ${outQty.toLocaleString("he-IL")} גיליונות`
        : unitsNow
          ? ` · פיצול ליחידות: ${data.qty.toLocaleString("he-IL")} גיליונות × ${perSheetNow} = ${outQty.toLocaleString("he-IL")} יח׳`
          : "";
      let destId = "";
      let destNo = "";
      const merged: { woId: string; woNo: string; take: number; moveId: string; snap: WoSnap }[] = [];
      const comboParts: ComboPartMove[] = [];
      const signs: PalletLabel[] = [];
      let mixedIds: string[] = [];

      // הכתיבה כולה (התפיסה של היתרה, התת־פק״ע, השלבים, הבנים, האיחוד, המשטח והתנועה) בטרנזקציה אחת, כמו stockPallet ו־reopen
      // (audit 10.12 #10): כשל באמצע לא משאיר פקע בת חצי־קיימת. עד 13.12 revert() החזיר ביד ובלע את השגיאות שלו, וכשהחיבור
      // עצמו נפל גם ההחזרה נכשלה בשקט — הפקע נשארה עם יתרה מוקטנת ובלי משטח. שתי לחיצות יחד: השנייה מחכה לנעילת השורה
      // של הפקע, ואז ה־update של התפיסה לא מוצא את הכמות הישנה ונכשל כמו קודם
      await withTransaction(async (sql) => {
        if (data.kind === "split") {
          // תופסים את היתרה לפני שיוצרים בת: שתי לחיצות במקביל לא יפצלו את אותה כמות פעמיים
          // "כמות לייצור" של הפק״ע לא יורדת כשמשטח יוצא — רק היתרה (qty)
          const nextGross = Math.max(remain, Number(wo.gross_qty));
          const claimed = await sql<{ id: string }>`
            update work_orders
            set qty = ${remain}, gross_qty = ${nextGross}, boxed_here = ${boxedLeft}, status = ${emptied ? "done" : "released"}
            where id = ${wo.id} and plant_id = ${member.plant_id} and qty = ${Number(wo.qty)} and boxed_here = ${boxed} and status = 'released'
            returning id
          `;
          if (!claimed[0]) throw new PalletError("הכמות בפקע השתנתה בינתיים. רעננו את המסך ונסו שוב");

          destId = crypto.randomUUID();
          destNo = palletNo(wo.wo_no, n);
          const childStatus = (next || toShip) && !comboOut ? "released" : "done";
          // התת־פק״ע ממשיכה כמו הפקע: גיליונות עד הפיצול, החיתוך (ואם כבר הוכפל), הניתוב אחרי השטאנץ של קומבינציה
          await sql`
            insert into work_orders (
              id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by, sheet_ups, comb_code,
              qty_in_sheets, sheet_cut, cut_step_id, after_route, sheet_plan
            ) values (
              ${destId}, ${member.plant_id}, ${destNo}, ${wo.order_id}, ${outQty}, ${outQty},
              ${wo.job_type}, ${wo.wo_no}, ${childStatus}, ${context.userId}, ${wo.sheet_ups}, ${wo.comb_code},
              ${Boolean(wo.qty_in_sheets) && beforeSplit}, ${sheetCut}, ${wo.cut_step_id ?? (cutNow ? active.id : null)}, ${wo.after_route ?? ""}, ${wo.sheet_plan ?? ""}
            )
          `;
          if (packedAtSupplier) {
            // כמו בנתיב הרגיל, רק שהאריזה כבר בוצעה אצל הספק והמשטח ממתין למשלוח. סימוני הפיצול / החיתוך לא רלוונטיים אחרי שלב הספק
            for (const [i, st] of packedAtSupplier.entries()) {
              const src = restAfter[i];
              await sql`
                insert into route_steps (id, work_order_id, seq, center_id, status, split, rework, cut_mult)
                values (${crypto.randomUUID()}, ${destId}, ${i + 1}, ${st.centerId}, ${st.status}, ${Boolean(src?.split)}, ${Boolean(src?.rework)}, false)
              `;
            }
          } else if (next && !comboOut) {
            const rest = steps
              .filter((step) => Number(step.seq) > Number(active.seq))
              .sort((a, b) => Number(a.seq) - Number(b.seq));
            for (let i = 0; i < rest.length; i++) {
              await sql`
                insert into route_steps (id, work_order_id, seq, center_id, status, split, rework, cut_mult)
                values (${crypto.randomUUID()}, ${destId}, ${i + 1}, ${rest[i]!.center_id}, ${i === 0 ? "active" : "pending"}, ${Boolean(rest[i]!.split)}, ${Boolean(rest[i]!.rework)}, ${Boolean(rest[i]!.cut_mult) || (rest[i]!.id === cutStep?.id && !wo.cut_step_id)})
              `;
            }
          } else if (toShip) {
            await sql`
              insert into route_steps (id, work_order_id, seq, center_id, status)
              values (${crypto.randomUUID()}, ${destId}, 1, 'ship', 'active')
            `;
          }
          // קומבינציה: לכל בן נפתחת תת־פק״ע משלו בחלק של המשטח (מוחזקת עד שהמשטח יוצא מהשטאנץ, וביציאה ממנו יוצאת מיד).
          // המשטח האחרון (כל היתרה) לוקח את הבנים עצמם עם מה שנשאר בהם
          const partKids: { p: (typeof parts)[number]; child: { id: string; wo_no: string; order_id: string; qty: number; gross_qty: number; linked: string; lot: string } }[] = [];
          for (const p of parts) {
            const child = p.child_wo_id
              ? (await sql<{ id: string; wo_no: string; order_id: string; qty: number; gross_qty: number; linked: string; lot: string }>`
                  select w.id, w.wo_no, w.order_id, w.qty, w.gross_qty, w.linked, coalesce(o.lot, '') as lot
                  from work_orders w left join orders o on o.id = w.order_id where w.id = ${p.child_wo_id} and w.plant_id = ${member.plant_id}
                `)[0]
              : undefined;
            if (child) partKids.push({ p, child });
          }
          // יוצא מהשטאנץ: לכל בן מה שיש על המשטח, גיליונות × מקומות. לפני השטאנץ: החלק היחסי, והכמות נקבעת כשהמשטח יוצא ממנו
          const sheetOut: SheetOut = { sheetUps: Number(wo.sheet_ups) || 0, sheetCut, cutDone: Boolean(wo.cut_step_id) || steps.find((s) => s.id === cutStep?.id)?.status === "done", parts: partKids.map(({ p, child }) => ({ childQty: Number(child.qty), ups: Number(p.ups) || 0, item: p.item_code, role: child.lot })) };
          const outUnits = comboOut ? unitsOut(sheetOut, data.qty, avail) : [];
          const leftUnits = comboOut ? unitsLeft(sheetOut, data.qty, avail, remain + boxedLeft) : [];
          for (const [i, { p, child }] of partKids.entries()) {
            if (emptied) {
              // יוצא מהשטאנץ: הגיליון נסגר ונשאר עם הבנים שלו (ממנו מעתיקים), כמו בסיום שלב. לפני השטאנץ הם עוברים עם המשטח
              if (!comboOut) {
                await sql`update wo_parts set parent_wo_id = ${destId} where id = ${p.id}`;
                await sql`update work_orders set linked = ${destNo} where id = ${child.id}`;
              }
              const all = comboOut ? outUnits[i]! : Number(child.qty);
              comboParts.push({ partId: p.id, childId: child.id, subId: null, share: all, childQty: Number(child.qty), childGross: Number(child.gross_qty), linked: child.linked, ...(comboOut ? { partQty: Number(p.qty) } : {}) });
              if (comboOut) {
                await sql`update work_orders set qty = ${all}, gross_qty = ${all} where id = ${child.id}`;
                await sql`update wo_parts set qty = ${all} where id = ${p.id}`;
              }
              continue;
            }
            const share = comboOut ? outUnits[i]! : comboShare(Number(child.qty), ownQty + fromBoxes, avail);
            if (share <= 0) continue;
            const subId = crypto.randomUUID();
            const subNo = palletNo(child.wo_no, await nextSubNo(sql, member.plant_id, child.id, child.wo_no));
            await sql`
              insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by)
              values (${subId}, ${member.plant_id}, ${subNo}, ${child.order_id}, ${share}, ${share}, ${"רגיל"}, ${destNo}, ${"held"}, ${context.userId})
            `;
            comboParts.push({ partId: p.id, childId: child.id, subId, share, childQty: Number(child.qty), childGross: Number(child.gross_qty), linked: child.linked, ...(comboOut ? { partQty: Number(p.qty) } : {}) });
            const childLeft = comboOut ? leftUnits[i]! : Number(child.qty) - share;
            await sql`
              update work_orders set qty = ${childLeft}, gross_qty = ${comboOut ? childLeft : Math.max(Number(child.qty) - share, Number(child.gross_qty) - share)}
              where id = ${child.id}
            `;
            await sql`
              insert into wo_parts (id, plant_id, parent_wo_id, order_id, child_wo_id, item_code, description, qty, ups, after_route)
              values (${crypto.randomUUID()}, ${member.plant_id}, ${destId}, ${p.order_id}, ${subId}, ${p.item_code}, ${p.description}, ${share}, ${p.ups}, ${p.after_route ?? "[]"})
            `;
            await sql`update wo_parts set qty = ${comboOut ? leftUnits[i]! : Math.max(0, Number(p.qty) - share)} where id = ${p.id}`;
          }
          // יוצא מהשטאנץ: הבנים בתחנה הבאה מיד, ולכל אחד שלט משלו. בביטול השלט נמחק איתם
          if (comboOut) {
            await releaseSplit(member.plant_id, context.userId, emptied ? { id: wo.id, woNo: wo.wo_no, combCode: wo.comb_code ?? "" } : { id: destId, woNo: destNo, combCode: wo.comb_code ?? "" }, afterDie, sql);
            for (const c of comboParts) {
              c.released = true;
              // בן שלא נשאר בו כלום: אין מה לשלוט
              if (c.share <= 0) continue;
              const part = parts.find((p) => p.id === c.partId);
              const sign = await recordJobSign(sql, member.plant_id, c.subId ?? c.childId, active.center_id, part ? afterOf(part) : toCenter, member.display_name, printer?.name ?? "", { copies: data.copies, withLogo: data.withLogo, machineName: openRun?.machine_name ?? "" });
              c.signId = sign.id;
              signs.push(sign);
            }
          }
          // התת־פק״עות שנתנו את ההפרש: הכמות יורדת (תופסים אותה כמו את היתרה), מי שהתרוקנה נסגרת. המספור שלהן נשאר
          for (const d of takes) {
            const snap = await captureSnap(member.plant_id, d.id, sql);
            snap.qty = d.qty;
            snap.grossQty = d.gross;
            const left = d.qty - d.take;
            const took = await sql<{ id: string }>`
              update work_orders
              set qty = ${left}, gross_qty = ${Math.max(left, d.gross - d.take)}, status = ${left === 0 ? "done" : "released"}
              where id = ${d.id} and plant_id = ${member.plant_id} and qty = ${d.qty} and status = 'released'
              returning id
            `;
            if (!took[0]) throw new PalletError(`הכמות ב־${d.woNo} השתנתה בינתיים. רעננו את המסך ונסו שוב`);
            const moveId = crypto.randomUUID();
            merged.push({ woId: d.id, woNo: d.woNo, take: d.take, moveId, snap });
            if (left === 0) await sql`update route_steps set status = 'done' where work_order_id = ${d.id} and status = 'active'`;
            await sql`
              insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
              values (
                ${moveId}, ${member.plant_id}, ${d.id}, ${"merge"},
                ${`אוחד למשטח ${n} של ${wo.wo_no} (${destNo}): נלקחו ${d.take.toLocaleString("he-IL")} · יתרה ${d.qty.toLocaleString("he-IL")} → ${left.toLocaleString("he-IL")}${left === 0 ? " · נסגרה" : ""}`},
                ${context.userId}, ${JSON.stringify(snap)}
              )
            `;
          }
          if (emptied) {
            await sql`update route_steps set status = 'done' where id = ${active.id}`;
            if (openRun) {
              await sql`
                update runs set phase = 'done', good_qty = ${data.qty}, finished_at = now()
                where id = ${openRun.id}
              `;
            }
            if (comboOut && (await isDieCenter(sql, member.plant_id, active.center_id))) await dieOnMachine(sql, member.plant_id, wo.id, false);
          } else if (openRun) {
            await sql`
              update runs set good_qty = ${Math.max(0, Number(openRun.good_qty) - ownQty)}
              where id = ${openRun.id}
            `;
          }
        }

        // שלט למשלוח: מספר רץ לכל הפקע. מספר המשטח ומספר התת־פקע לא משתנים
        shipNo = data.kind === "split" && !comboOut && (toCenter === "ship" || toCenter === "מחסן") ? await nextShipNo(sql, member.plant_id, wo.wo_no) : null;
        await sql`
          insert into pallets (
            id, plant_id, source_wo_id, dest_wo_id, pallet_no, ship_no, qty, from_center, to_center, kind,
            copies, with_logo, operator_name, machine_name, printer_name, customer, order_no, item_code, description, wo_no, dest_wo_no, own_qty
          ) values (
            ${palletId}, ${member.plant_id}, ${wo.id}, ${destId || null}, ${String(n)}, ${shipNo}, ${outQty},
            ${active.center_id}, ${toCenter}, ${data.kind}, ${data.copies}, ${data.withLogo},
            ${member.display_name}, ${openRun?.machine_name ?? ""}, ${printer?.name ?? ""}, ${wo.customer}, ${wo.order_no},
            ${wo.item_code}, ${wo.description}, ${wo.wo_no}, ${destNo}, ${data.kind === "split" ? (first || overrun ? data.qty - takenQty : ownQty + fromBoxes) : null}
          )
        `;
        // משטח מעורב (הבעלים 13.12, סקיצה 1): הבנים שממשיכים יחד לאותה תחנה יושבים על המשטח הפיזי הזה — שלט אחד לכולם.
        // השלטים שלהם נשארים (שחזור שלט לסוג בודד), ומסומנים במשטח. בביטול המשטח הכל נמחק יחד (restoreComboParts + המשטח)
        if (comboOut) {
          mixedIds = mixedGroup(signs.map((s) => ({ id: s.id, toCenter: s.toCenter, qty: s.qty })));
          if (mixedIds.length) {
            await sql`update pallets set group_id = ${palletId} where plant_id = ${member.plant_id} and id = any(${mixedIds}::text[])`;
            for (const s of signs) if (mixedIds.includes(s.id)) s.groupId = palletId;
          }
        }

        if (data.kind === "split") {
          const snap = {
            status: wo.status,
            qty: Number(wo.qty),
            grossQty: Number(wo.gross_qty),
            boxedHere: boxed,
            palletChildId: destId,
            merged: merged.map(({ woId, woNo, take, moveId }) => ({ woId, woNo, take, moveId })),
            comboParts,
            steps: steps.map((step) => ({
              id: step.id,
              seq: Number(step.seq),
              centerId: step.center_id,
              status: step.status,
              // ביטול המשטח מחזיר גם את הסימונים: איפה הפיצול, איפה החיתוך מכפיל, מעבר חוזר, מקום בתור
              queuePos: step.queue_pos == null ? null : Number(step.queue_pos),
              rework: Boolean(step.rework),
              split: Boolean(step.split),
              cutMult: Boolean(step.cut_mult),
            })),
            runs: runs.map((run) => ({
              id: run.id,
              stepId: run.step_id,
              machineId: run.machine_id,
              operatorId: run.operator_id,
              phase: run.phase,
              goodQty: Number(run.good_qty),
              scrapQty: Number(run.scrap_qty),
              startedAt: run.started_at,
              setupDoneAt: run.setup_done_at,
              finishedAt: run.finished_at,
            })),
          };
          await sql`
            insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
            values (
              ${movementId}, ${member.plant_id}, ${wo.id}, ${"pallet"},
              ${`משטח ${n} · דווח ${data.qty} ${qtyUnitAt(active.center_id, steps.map((s) => ({ centerId: s.center_id, seq: Number(s.seq), split: Boolean(s.split) }))) === "sheets" ? "גל׳" : "יח׳"} אל ${isCenterId(toCenter) ? centerName(toCenter) : "מחסן"} · ${destNo}${fromBoxes ? ` · מהם ${fromBoxes.toLocaleString("he-IL")} במיכלים` : ""}${
                merged.length ? ` · איחוד: ${merged.map((m) => `${m.take.toLocaleString("he-IL")} מ־${m.woNo}`).join(", ")}` : ""
              }${outNote}${
                overrun && overrun.over > 0 && base ? ` · מעל ${overBaseText(Boolean(first), base.opened)}: +${overrun.over.toLocaleString("he-IL")} (${overrun.pct}%)${overrun.ask ? " · אושר בתחנה" : ""}` : ""
              }${rejected && base ? ` · חריגה נדחתה בתחנה: ${rejected.toLocaleString("he-IL")} מעל ${overBaseText(Boolean(first), base.opened)} נזרקו` : ""}${signs.length ? ` · בנים: ${signs.map((s) => `${s.woNo} ${s.qty.toLocaleString("he-IL")}`).join(", ")}` : comboParts.length ? ` · בנים: ${comboParts.map((c) => `${c.share.toLocaleString("he-IL")}${c.subId ? "" : " (כל היתרה)"}`).join(", ")}` : ""}${printer ? ` · ${printer.name}` : ""}`},
              ${context.userId}, ${JSON.stringify(snap)}
            )
          `;
          // מונה הגיליונות של המבלט: מה שיצא מהשטאנץ במשטח (ביטול המשטח מבטל גם את הספירה)
          if (await isDieCenter(sql, member.plant_id, active.center_id)) await recordDieCut(sql, member.plant_id, wo.id, sheetsAtDie(data.qty, inSheets, perSheetNow), movementId);
        }
      });

      // המשטח כבר נרשם. כשל בהדפסה לא מבטל אותו ולא נזרק, אחרת העובד ילחץ שוב ויפצל פעם שנייה.
      let printError = "";
      if (printer) {
        try {
          await spoolLabel({
            plantId: member.plant_id,
            printer,
            centerId: active.center_id,
            palletId,
            copies: data.copies,
            body: [
              wo.customer,
              wo.order_no,
              wo.item_code,
              wo.description,
              `פקע ${wo.wo_no}`,
              destNo ? `יעד ${destNo}` : "",
              `כמות ${data.qty}`,
            ]
              .filter(Boolean)
              .join("\n"),
          });
        } catch (error) {
          console.error(error);
          printError = "המשטח נרשם, אבל השילוט לא נשלח למדפסת. אפשר להדפיס שוב משחזור שלט";
        }
      }

      // יח׳ בקרטון לשלט (תחנה סופית): מתוויות המיכל האחרונות, אחרת מהאריזה
      const packInfo = (await sql<{ box_per: number | null; center_traits: string | null; spec: string | null; dest_machine: string | null; sign_hide: string }>`
        select (select b.units_per_box from box_labels b where b.work_order_id = w.id and not b.extra order by b.created_at desc limit 1) as box_per, o.center_traits, o.spec, o.sign_hide,
               (select case when count(*) = 1 then min(m.name) end from machines m where m.plant_id = w.plant_id and m.center_id = ${toCenter} and m.active) as dest_machine
        from work_orders w join orders o on o.id = w.order_id where w.id = ${wo.id}
      `)[0];
      const label = mapLabel(
        {
          id: palletId,
          pallet_no: String(n),
          ship_no: shipNo,
          qty: outQty,
          copies: data.copies,
          with_logo: data.withLogo,
          wo_no: wo.wo_no,
          dest_wo_no: destNo,
          customer: wo.customer,
          order_no: wo.order_no,
          item_code: wo.item_code,
          description: wo.description,
          from_center: active.center_id,
          to_center: toCenter,
          machine_name: openRun?.machine_name ?? "",
          operator_name: member.display_name,
          printer_name: printer ? `${printer.name} · ${printer.queueName}` : "",
          created_at: new Date().toISOString(),
          kind: data.kind,
          lot: wo.lot,
          box_per: packInfo?.box_per ?? null,
          center_traits: packInfo?.center_traits ?? null,
          dest_machine: packInfo?.dest_machine ?? null,
          spec: packInfo?.spec ?? null,
          sign_hide: packInfo?.sign_hide ?? "",
        },
        data.kind === "split" ? remain + boxedLeft : Number(wo.qty),
      );
      const [coded] = await withCombCodes(sql, member.plant_id, [label]);
      const mixedSign = mixedIds.length ? await mixedLabelOf(sql, member.plant_id, palletId) : null;
      return { ...coded!, printError, ...(signs.length ? { signs: await withCombCodes(sql, member.plant_id, signs) } : {}), ...(mixedSign ? { mixedSign } : {}) };
    });
  });

/** onMachine — המשטח על מכונה עכשיו (SETUP / ריצה): הפתוח מתחבר אליו. blocked — למה אי אפשר לחבר ("" = אפשר) */
export type MergeHere = { id: string; woNo: string; qty: number; onMachine: boolean; blocked: string };

/** הפקע בתחנה הפעילה שלה, עם מה שצריך לאיחוד (או null) */
async function mergeTarget(sql: Sql, plantId: string, woId: string) {
  const wo = (await sql<{ id: string; wo_no: string; order_id: string; comb_code: string | null; qty: number; gross_qty: number; boxed_here: number; qty_in_sheets: boolean; cut_step_id: string | null; status: string }>`
    select id, wo_no, order_id, comb_code, qty, gross_qty, boxed_here, qty_in_sheets, cut_step_id, status from work_orders where id = ${woId} and plant_id = ${plantId}
  `)[0];
  if (!wo || wo.status !== "released") return null;
  const active = (await sql<{ center_id: string }>`select center_id from route_steps where work_order_id = ${wo.id} and status = 'active' order by seq limit 1`)[0];
  return active ? { wo, centerId: active.center_id } : null;
}

/**
 * "איחוד משטח" בתחנה: כל המשטחים האחרים של אותה פק״ע (אותה פק״ע אם ואותו מק״ט) שנמצאים באותה תחנה — גם מי שעל מכונה
 * עכשיו (אליו מתחברים: הוא ממשיך, הפתוח נסגר לתוכו). מי שאי אפשר לחבר (יחידת מידה אחרת) — עם הסיבה.
 */
export const palletsToMerge = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<MergeHere[]>> => {
    return settle(async () => {
      const member = await memberOf(context.userId, woId);
      return mergeHereOf(await getSql(), member.plant_id, woId);
    });
  });

/** מה שקובע אם שני משטחי קומבינציה מתחברים: הבנים, הניתוב שנשאר, ואם כבר יצא משהו מהשטאנץ */
async function comboSides(sql: Sql, plantId: string, ids: string[]): Promise<Map<string, ComboMergeSide>> {
  const list = JSON.stringify(ids);
  const dieIds = await dieCenters(sql, plantId);
  const [wos, parts, steps, out] = await Promise.all([
    sql<{ id: string; boxed_here: number; sheet_ups: number; sheet_cut: number; qty_in_sheets: boolean; cut_step_id: string | null }>`
      select id, boxed_here, sheet_ups, sheet_cut, qty_in_sheets, cut_step_id from work_orders where plant_id = ${plantId} and id in (select jsonb_array_elements_text(${list}::jsonb))
    `,
    sql<{ id: string; parent_wo_id: string; order_id: string; child_wo_id: string | null; qty: number; ups: number; after_route: string | null; kid_no: string | null; kid_linked: string | null; kid_status: string | null; kid_qty: number | null; kid_gross: number | null }>`
      select p.id, p.parent_wo_id, p.order_id, p.child_wo_id, p.qty, p.ups, p.after_route, c.wo_no as kid_no, c.linked as kid_linked, c.status as kid_status, c.qty as kid_qty, c.gross_qty as kid_gross
      from wo_parts p left join work_orders c on c.id = p.child_wo_id
      where p.parent_wo_id in (select jsonb_array_elements_text(${list}::jsonb))
    `,
    sql<{ work_order_id: string; seq: number; center_id: string; status: string; split: boolean; cut_mult: boolean }>`
      select work_order_id, seq, center_id, status, split, cut_mult from route_steps where work_order_id in (select jsonb_array_elements_text(${list}::jsonb)) order by seq
    `,
    sql<{ source_wo_id: string }>`
      select distinct source_wo_id from pallets where plant_id = ${plantId} and kind = 'split' and from_center = any(${dieIds}) and source_wo_id in (select jsonb_array_elements_text(${list}::jsonb))
    `,
  ]);
  const left = new Set(out.map((p) => p.source_wo_id));
  return new Map(
    wos.map((w) => {
      const mine = steps.filter((s) => s.work_order_id === w.id);
      const from = mine.findIndex((s) => s.status === "active");
      return [
        w.id,
        {
          route: mine.slice(Math.max(0, from)).map((s) => `${s.center_id}${s.split ? "*" : ""}${s.cut_mult ? "+" : ""}`).join(">"),
          leftDie: left.has(w.id),
          boxed: Number(w.boxed_here) || 0,
          sheetUps: Number(w.sheet_ups) || 0,
          sheetCut: Math.max(1, Number(w.sheet_cut) || 1),
          inSheets: Boolean(w.qty_in_sheets),
          cutDone: w.cut_step_id != null,
          parts: parts
            .filter((p) => p.parent_wo_id === w.id)
            .map((p) => ({ id: p.id, orderId: p.order_id, ups: Number(p.ups) || 0, after: p.after_route ?? "", qty: Number(p.qty) || 0, kidId: p.child_wo_id, kidNo: p.kid_no ?? "", kidLinked: p.kid_linked ?? "", kidStatus: p.kid_status ?? "", kidQty: Number(p.kid_qty) || 0, kidGross: Number(p.kid_gross) || 0 })),
        } satisfies ComboMergeSide,
      ] as const;
    }),
  );
}

/** איחוד משטחי קומבינציה: הכמות והבנים עוברים למשטח שנשאר, והכל בטרנזקציה אחת. הפיצול עצמו נשאר ביציאה מהשטאנץ */
async function mergeComboPallets(plantId: string, userId: string, target: { id: string; wo_no: string; order_id: string; comb_code: string | null; qty: number; gross_qty: number; qty_in_sheets: boolean; cut_step_id: string | null }, centerId: string, from: string[]) {
  return withTransaction(async (sql) => {
    const donors = await mergeDonors(sql, plantId, target, centerId, true);
    const chosen = from.map((id) => donors.find((d) => d.id === id));
    if (chosen.some((d) => !d)) throw new PalletError("אחד המשטחים כבר לא זמין לאיחוד בתחנה. רעננו את המסך ונסו שוב");
    const picked = chosen as (MergeDonor & { gross: number })[];
    const sides = await comboSides(sql, plantId, [target.id, ...picked.map((d) => d.id)]);
    const mine = sides.get(target.id)!;
    // משטח שמחזיק פקעות ראשיות קודם: מכאן והלאה המשטח שנשאר מחזיק אותן, והשאר מתווספים אליהן
    const holdsMain = (d: MergeDonor) => sides.get(d.id)!.parts.some(isMainKid);
    const list = [...picked.filter(holdsMain), ...picked.filter((d) => !holdsMain(d))];
    for (const d of list) {
      const block = comboMergeBlock(mine, sides.get(d.id)!);
      if (block) throw new PalletError(`${d.woNo}: ${block}`);
    }
    const add = list.reduce((s, d) => s + d.qty, 0);
    const addGross = list.reduce((s, d) => s + d.gross, 0);
    const mySnap = await captureSnap(plantId, target.id, sql);
    mySnap.qty = Number(target.qty);
    mySnap.grossQty = Number(target.gross_qty);
    const grew = await sql<{ id: string }>`
      update work_orders set qty = qty + ${add}, gross_qty = gross_qty + ${addGross}
      where id = ${target.id} and plant_id = ${plantId} and qty = ${Number(target.qty)} and status = 'released'
      returning id
    `;
    if (!grew[0]) throw new PalletError("הכמות בפקע השתנתה בינתיים. רעננו את המסך ונסו שוב");
    const entries: NonNullable<WoSnap["comboMerge"]> = [];
    for (const d of list) {
      const snap = await captureSnap(plantId, d.id, sql);
      snap.qty = d.qty;
      snap.grossQty = d.gross;
      const took = await sql<{ id: string }>`
        update work_orders set qty = 0, gross_qty = 0, status = 'done'
        where id = ${d.id} and plant_id = ${plantId} and qty = ${d.qty} and status = 'released'
        returning id
      `;
      if (!took[0]) throw new PalletError(`הכמות ב־${d.woNo} השתנתה בינתיים. רעננו את המסך ונסו שוב`);
      await sql`update route_steps set status = 'done' where work_order_id = ${d.id} and status = 'active'`;
      const parts: NonNullable<WoSnap["comboMerge"]>[number]["parts"] = [];
      for (const { t, d: other } of pairComboParts(mine, sides.get(d.id)!)) {
        await sql`update wo_parts set qty = qty + ${other.qty} where id = ${t.id} and plant_id = ${plantId}`;
        // הפקע הראשית נשארת תמיד: אם היא אצל המשטח שנסגר, היא עוברת למשטח שנשאר ותת־הפקע שלו היא זו שנסגרת
        const toMain = isMainKid(other);
        const keep = toMain ? other : t;
        const close = toMain ? t : other;
        await sql`update work_orders set qty = qty + ${close.kidQty}, gross_qty = gross_qty + ${close.kidGross} where id = ${keep.kidId} and plant_id = ${plantId}`;
        await sql`update work_orders set status = 'cancelled' where id = ${close.kidId} and plant_id = ${plantId} and status = 'held'`;
        const swap = toMain ? { dPartId: other.id, tKid: t.kidId!, dKid: other.kidId!, tLinked: t.kidLinked, dLinked: other.kidLinked } : undefined;
        if (swap) {
          await sql`update wo_parts set child_wo_id = case when id = ${t.id} then ${swap.dKid} else ${swap.tKid} end where id in (${t.id}, ${other.id}) and plant_id = ${plantId}`;
          await sql`update work_orders set linked = ${target.wo_no} where id = ${swap.dKid} and plant_id = ${plantId}`;
          await sql`update work_orders set linked = ${d.woNo} where id = ${swap.tKid} and plant_id = ${plantId}`;
        }
        parts.push({ tPartId: t.id, tKidId: keep.kidId!, dKidId: close.kidId!, partQty: other.qty, kidQty: close.kidQty, kidGross: close.kidGross, ...(swap ? { swap } : {}) });
        if (swap) Object.assign(t, { kidId: swap.dKid, kidNo: other.kidNo, kidLinked: target.wo_no });
      }
      const moveId = crypto.randomUUID();
      await sql`
        insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
        values (${moveId}, ${plantId}, ${d.id}, ${"merge"}, ${`אוחד לתוך ${target.wo_no} ב${centerName(centerId)}: ${d.qty.toLocaleString("he-IL")} · נסגרה`}, ${userId}, ${JSON.stringify(snap)})
      `;
      entries.push({ woId: d.id, woNo: d.woNo, qty: d.qty, moveId, snap, parts });
    }
    mySnap.comboMerge = entries;
    const qty = Number(target.qty) + add;
    await sql`
      insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
      values (${crypto.randomUUID()}, ${plantId}, ${target.id}, ${"combo_merge"},
              ${`איחוד משטחי קומבינציה ב${centerName(centerId)}: ${entries.map((m) => `${m.qty.toLocaleString("he-IL")} מ־${m.woNo}`).join(", ")} · ${Number(target.qty).toLocaleString("he-IL")} → ${qty.toLocaleString("he-IL")}`},
              ${userId}, ${JSON.stringify(mySnap)})
    `;
    return { qty, merged: entries.map((m) => ({ woNo: m.woNo, qty: m.qty })), combo: true };
  });
}

/** משטח על תעודת משלוח (גם טיוטה) או בטיוטת סריקה: לא מתאחד, לא כמקור ולא כיעד (הבעלים 3.12, 1003392/1/1 אחרי M00305) */
const NOTE_BLOCK = "המשטח על תעודת משלוח או בסריקה — אי אפשר לחבר";
async function onNote(sql: Sql, plantId: string, woId: string): Promise<boolean> {
  const r = await sql<{ x: boolean }>`
    select (exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id and d.plant_id = ${plantId} where dp.wo_id = ${woId} and dp.plant_id = ${plantId} and d.status <> 'cancelled')
      or exists (select 1 from ship_scan_pallets sp where sp.wo_id = ${woId} and sp.plant_id = ${plantId}) or exists (select 1 from ship_scan_boxes sb where sb.wo_id = ${woId} and sb.plant_id = ${plantId})) as x
  `;
  return Boolean(r[0]?.x);
}

/** המשטחים שאפשר לאחד לתוך הפקע. גם מסך התחנה מקבל אותם בתוך getStation (ביצועים, בעלים 7.11) */
export async function mergeHereOf(sql: Sql, plantId: string, woId: string): Promise<MergeHere[]> {
  const here = await mergeTarget(sql, plantId, woId);
  if (!here) return [];
  const combo = await sql<{ n: number }>`select count(*)::int as n from wo_parts where parent_wo_id = ${here.wo.id} and plant_id = ${plantId}`;
  const isCombo = Number(combo[0]?.n) > 0;
  const rows = await sql<{ id: string; wo_no: string; qty: number; boxed_here: number; qty_in_sheets: boolean; cut_step_id: string | null; on_machine: boolean; on_note: boolean }>`
    select w.id, w.wo_no, w.qty, w.boxed_here, w.qty_in_sheets, w.cut_step_id,
           exists (select 1 from runs r where r.work_order_id = w.id and r.phase in ('setup', 'run')) as on_machine,
           (exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled')
             or exists (select 1 from ship_scan_pallets sp where sp.wo_id = w.id) or exists (select 1 from ship_scan_boxes sb where sb.wo_id = w.id)) as on_note
    from work_orders w
    where w.plant_id = ${plantId} and w.id <> ${here.wo.id} and w.status = 'released' and (w.qty + w.boxed_here) > 0
      and w.order_id = ${here.wo.order_id}
      and coalesce(w.comb_code, '') = ${here.wo.comb_code ?? ""}
      and regexp_replace(w.wo_no, '/מ?[0-9].*$', '') = ${motherNo(here.wo.wo_no)}
      and (exists (select 1 from wo_parts p where p.parent_wo_id = w.id)) = ${isCombo}
      and exists (select 1 from route_steps s where s.work_order_id = w.id and s.status = 'active' and s.center_id = ${here.centerId})
    order by w.created_at, w.wo_no
  `;
  if (isCombo) {
    const sides = await comboSides(sql, plantId, [here.wo.id, ...rows.map((r) => r.id)]);
    return rows.map((r) => ({ id: r.id, woNo: r.wo_no, qty: Number(r.qty), onMachine: Boolean(r.on_machine), blocked: comboMergeBlock(sides.get(here.wo.id)!, sides.get(r.id)!) }));
  }
  const units = rows.length ? await unitsAtActive(sql, plantId, [here.wo.id, ...rows.map((r) => r.id)]) : new Map<string, QtyUnit>();
  return rows.map((r) => ({
    id: r.id,
    woNo: r.wo_no,
    qty: Number(r.qty),
    onMachine: Boolean(r.on_machine),
    blocked: r.on_note
      ? NOTE_BLOCK
      : units.get(r.id) !== units.get(here.wo.id)
        ? "גיליונות מול יחידות — אי אפשר לחבר"
        : (r.cut_step_id == null) !== (here.wo.cut_step_id == null)
          ? "לפני החיתוך מול אחרי — אי אפשר לחבר"
          : Number(r.boxed_here) > 0 || (Boolean(r.on_machine) && Number(here.wo.boxed_here) > 0)
            ? "יש בה מיכלים עם תווית — אי אפשר לחבר"
            : "",
  }));
}

/**
 * איחוד משטחים לתוך הפקע שבמסך: כל הכמות של המשטחים שנבחרו עוברת אליה (בתחנה הזו), והם נסגרים.
 * לכל אחת תנועה "איחוד" עם מצב קודם — אפשר לבטל צעד אחורה מהשאילתא.
 */
export const mergePallets = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { woId: str(o.woId, 80), from: Array.isArray(o.from) ? o.from.slice(0, 20).map((v) => str(v, 80)).filter(Boolean) : [] };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ qty: number; merged: { woNo: string; qty: number }[]; combo: boolean }>> => {
    return settleWith(async () => {
      if (!data.from.length) throw new PalletError("בחרו משטח לאיחוד");
      const member = await memberOf(context.userId, data.woId);
      const sql = await getSql();
      const here = await mergeTarget(sql, member.plant_id, data.woId);
      if (!here) throw new PalletError("הפקע לא בתחנה פעילה");
      if (await onNote(sql, member.plant_id, here.wo.id)) throw new PalletError(NOTE_BLOCK);
      const parts = await sql<{ n: number }>`select count(*)::int as n from wo_parts where parent_wo_id = ${here.wo.id} and plant_id = ${member.plant_id}`;
      if (Number(parts[0]?.n) > 0) return mergeComboPallets(member.plant_id, context.userId, here.wo, here.centerId, data.from);
      const donors = await mergeDonors(sql, member.plant_id, here.wo, here.centerId);
      const chosen = data.from.map((id) => donors.find((d) => d.id === id));
      if (chosen.some((d) => !d)) throw new PalletError("אחד המשטחים כבר לא זמין לאיחוד בתחנה. רעננו את המסך ונסו שוב");
      const list = chosen as (MergeDonor & { gross: number })[];
      const add = list.reduce((s, d) => s + d.qty, 0);
      const addGross = list.reduce((s, d) => s + d.gross, 0);
      // ביטול האיחוד (בעלים 15.11, 192891): הכמות שלפני, ומה חוזר לכל משטח (merged), כדי שאפשר יהיה לבטל מהפקע שאליה אוחד
      const mySnap = await captureSnap(member.plant_id, here.wo.id, sql);
      mySnap.qty = Number(here.wo.qty);
      mySnap.grossQty = Number(here.wo.gross_qty);
      mySnap.merged = [];
      const grew = await sql<{ id: string }>`
        update work_orders set qty = qty + ${add}, gross_qty = gross_qty + ${addGross}
        where id = ${here.wo.id} and plant_id = ${member.plant_id} and qty = ${Number(here.wo.qty)} and status = 'released'
        returning id
      `;
      if (!grew[0]) throw new PalletError("הכמות בפקע השתנתה בינתיים. רעננו את המסך ונסו שוב");
      const merged: { woNo: string; qty: number }[] = [];
      const closed: { id: string; snap: WoSnap }[] = [];
      for (const d of list) {
        const snap = await captureSnap(member.plant_id, d.id, sql);
        snap.qty = d.qty;
        snap.grossQty = d.gross;
        const took = await sql<{ id: string }>`
          update work_orders set qty = 0, gross_qty = 0, status = 'done'
          where id = ${d.id} and plant_id = ${member.plant_id} and qty = ${d.qty} and status = 'released'
          returning id
        `;
        if (!took[0]) {
          // מה שכבר עבר — חוזר, כדי שלא תישאר כמות כפולה
          await applySnap(member.plant_id, here.wo.id, mySnap, sql).catch(() => undefined);
          for (const c of closed) await applySnap(member.plant_id, c.id, c.snap, sql).catch(() => undefined);
          throw new PalletError(`הכמות ב־${d.woNo} השתנתה בינתיים. רעננו את המסך ונסו שוב`);
        }
        closed.push({ id: d.id, snap });
        await sql`update route_steps set status = 'done' where work_order_id = ${d.id} and status = 'active'`;
        const donorMove = crypto.randomUUID();
        mySnap.merged.push({ woId: d.id, woNo: d.woNo, take: d.qty, moveId: donorMove });
        await sql`
          insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
          values (${donorMove}, ${member.plant_id}, ${d.id}, ${"merge"},
                  ${`אוחד לתוך ${here.wo.wo_no} ב${centerName(here.centerId)}: ${d.qty.toLocaleString("he-IL")} · נסגרה`}, ${context.userId}, ${JSON.stringify(snap)})
        `;
        merged.push({ woNo: d.woNo, qty: d.qty });
      }
      const qty = Number(here.wo.qty) + add;
      await sql`
        insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
        values (${crypto.randomUUID()}, ${member.plant_id}, ${here.wo.id}, ${"merge"},
                ${`איחוד משטחים ב${centerName(here.centerId)}: ${merged.map((m) => `${m.qty.toLocaleString("he-IL")} מ־${m.woNo}`).join(", ")} · ${Number(here.wo.qty).toLocaleString("he-IL")} → ${qty.toLocaleString("he-IL")}`},
                ${context.userId}, ${JSON.stringify(mySnap)})
      `;
      return { qty, merged, combo: false };
    }, "לא הצלחתי לאחד משטחים");
  });

/** שלט למשטח קומבינציה אחרי איחוד, כשהעובד בחר להדפיס (בעלים 10.11: "לא תמיד צריך"). נרשם כשלט פקע, ומודפס מהמסך */
export const signMergedPallet = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<{ sign: PalletLabel; printerId: string }>> => {
    return settleWith(async () => {
      const member = await memberOf(context.userId, woId);
      const sql = await getSql();
      const here = await mergeTarget(sql, member.plant_id, woId);
      if (!here) throw new PalletError("הפקע לא בתחנה פעילה");
      const route = await sql<{ seq: number; center_id: string; status: string }>`select s.seq, s.center_id, s.status from route_steps s join work_orders w on w.id = s.work_order_id where s.work_order_id = ${woId} and w.plant_id = ${member.plant_id} order by s.seq`;
      const at = route.find((s) => s.status === "active");
      const after = await sql<{ after_route: string | null }>`select after_route from wo_parts where parent_wo_id = ${woId} and plant_id = ${member.plant_id} limit 1`;
      const to = route.find((s) => at && Number(s.seq) > Number(at.seq))?.center_id ?? parseAfter(after[0]?.after_route ?? "")[0] ?? "";
      const run = await sql<{ machine_id: string }>`select machine_id from runs where work_order_id = ${woId} and plant_id = ${member.plant_id} and phase in ('setup', 'run') limit 1`;
      const printer = await printerForCenter(member.plant_id, here.centerId, "sign", run[0]?.machine_id ?? "");
      const sign = await recordJobSign(sql, member.plant_id, woId, here.centerId, to, member.display_name, printer?.name ?? "");
      return { sign, printerId: printer?.id ?? "" };
    }, "לא הצלחתי להכין שלט");
  });

/**
 * מה לא מודפס בשלטים של ההזמנה (בעלים 15.11: "כל פרמטר אפשר להסיר ב v"; "השלט המודולרי צריך להיות בתווית לפי בקשת הלקוח"):
 * מהלשונית "שילוט משטח" בחלון "תווית לפי בקשת הלקוח", לפי הפקע (woId), או לפי משטח (palletId). נשמר ללקוח + מק״ט + פרטים של ההזמנה
 * (בעלים 16.11, api/special-sign.ts), וכל השלטים של ההזמנות עם המפתח — חדשים ושחזור — יוצאים כך. כל עובד במפעל שמדפיס שלט.
 */
export const setSignHide = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { palletId: str(o.palletId, 80), woId: str(o.woId, 80), hide: Array.isArray(o.hide) ? o.hide.map((h) => String(h)) : [] };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<SignField[]>> => {
    return settleWith(async () => {
      const sql = await getSql();
      const row = data.woId ? { source_wo_id: data.woId } : (await sql<{ source_wo_id: string }>`select p.source_wo_id from pallets p where p.id = ${data.palletId} and p.plant_id in (select m.plant_id from members m where m.user_id = ${context.userId})`)[0];
      if (!row) throw new PalletError("השלט לא נמצא");
      const member = await memberOf(context.userId, row.source_wo_id);
      const hide = signHideText(data.hide);
      const order = (await sql<{ customer: string; item_code: string; details: string }>`
        select o.customer, o.item_code, o.details from work_orders w join orders o on o.id = w.order_id
        where w.id = ${row.source_wo_id} and w.plant_id = ${member.plant_id}
      `)[0];
      if (!order) throw new PalletError("ההזמנה לא נמצאה");
      await saveKeySign(sql, member.plant_id, specialKeyOf(order), hide);
      return parseSignHide(hide);
    }, "לא הצלחתי לשמור את השדות בשלט");
  });

/**
 * הלשונית "שילוט משטח" בחלון "תווית לפי בקשת הלקוח" (בעלים 15.11): שלט לדוגמה של הפקע — שלט משלוח, עם הלוגו — ומה מוסר
 * ממנו. לא נרשם כלום: רק לתצוגה המקדימה.
 */
export const signPreview = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<PalletLabel>> => {
    return settle(async () => {
      const member = await memberOf(context.userId, woId);
      const sql = await getSql();
      const w = (await sql<{ wo_no: string; qty: number; customer: string; order_no: string; item_code: string; description: string; lot: string | null; center_traits: string | null; spec: string | null; sign_hide: string; at: string | null }>`
        select w.wo_no, w.qty, o.customer, o.order_no, o.item_code, o.description, o.lot, o.center_traits, o.spec, o.sign_hide,
               (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) as at
        from work_orders w join orders o on o.id = w.order_id where w.id = ${woId} and w.plant_id = ${member.plant_id}
      `)[0];
      if (!w) throw new PalletError("הפקע לא נמצאה");
      return mapLabel({
        id: "preview",
        pallet_no: "1",
        ship_no: 1,
        qty: Number(w.qty),
        copies: 1,
        with_logo: true,
        wo_no: w.wo_no,
        dest_wo_no: palletNo(w.wo_no, 1),
        customer: w.customer,
        order_no: w.order_no,
        item_code: w.item_code,
        description: w.description,
        from_center: w.at ?? "pack",
        to_center: "ship",
        machine_name: "",
        operator_name: "",
        created_at: new Date().toISOString(),
        kind: "split",
        lot: w.lot,
        box_per: null,
        center_traits: w.center_traits,
        dest_machine: null,
        spec: w.spec,
        sign_hide: w.sign_hide,
      });
    });
  });
