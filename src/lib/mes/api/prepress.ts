/**
 * קדם־דפוס: תחנה שלא מייצרת כמות ולא בונה משטחים. בלי מכונה, פחת או משטח — כפתור אחד שמקדם את כל הפקע.
 * התחנה צריכה לדעת מראש על מבלט חדש (ממחסן המבלטים) ועל גלופות חדשות לפויל.
 *
 * לא עושה: לא נוגע בכמויות.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { withTransaction, type Sql } from "@/lib/db";
import { centerName } from "@/lib/mes/catalog";
import { centersOfKind, kindOfStage } from "@/lib/mes/plant-stages";
import { skipInfoSteps } from "@/lib/mes/api/info-steps";
import { afterStepMove } from "@/lib/mes/subcontract-hook";
import { MesError, parseCenterTraits, requireMember, settle, str } from "./core";
import type { Result } from "./core";
import { captureSnap, writeMovement } from "./movements";
import { readWo } from "./workorder";
import { recordJobSign, type PalletLabel } from "@/lib/mes/pallet-api";
import { printerForCenter } from "@/lib/mes/printer-api";
import { dieOfJob, jobDieInfo, logDie, setJobDot, type JobDieInfo } from "./dies";
import { syncDieTraits } from "./die-locations";
import { israelYmd } from "@/lib/mes/rules/dates";
import { dotKey } from "@/lib/mes/rules/dies";
import { dotText } from "@/lib/mes/rules/dies";

/** מזהה קדם־דפוס המובנה. הכללים לפי סוג התחנה (kind = prepress, migration 0353): prepressHand */
export const PREPRESS = "prepress";

/** מי שעובד בתחנה מסוג קדם־דפוס (בכל שם שהמפעל נתן לה), או מנהל */
async function prepressHand(member: { role: string; plantId: string; machines: { centerId: string }[] }): Promise<boolean> {
  if (member.role === "manager") return true;
  const ids = await centersOfKind(member.plantId, "prepress");
  return member.machines.some((m) => ids.includes(m.centerId));
}
export const FOIL = "foil";

/** מצב של כלי חדש (גלופות / ראש הקמה) שקדם־דפוס רשם: "" (לא טופל), הוזמנו, במלאי */
export type ToolState = "" | "הוזמנו" | "במלאי";
export type FoilInfo = { isNew: boolean; reason: string; block: string; state: ToolState; stateAt: string };
const toolState = (v: unknown): ToolState => (v === "הוזמנו" || v === "במלאי" ? v : "");

/**
 * גלופות חדשות לפויל: לפקע יש שלב פויל, ו"עבודה חוזרת" בפויל = לא, או שבגלופה כתוב "חדש",
 * או שהמק״ט עוד לא עבר פויל באף פקע קודמת.
 */
export async function jobFoilInfo(sql: Sql, plantId: string, woId: string): Promise<FoilInfo | null> {
  const row = (await sql<{ center_traits: string | null; item_code: string; has_foil: boolean }>`
    select o.center_traits, coalesce(nullif(w.comb_code, ''), o.item_code) as item_code,
           exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = ${FOIL}) as has_foil
    from work_orders w join orders o on o.id = w.order_id where w.id = ${woId} and w.plant_id = ${plantId}
  `)[0];
  if (!row?.has_foil) return null;
  const foil = parseCenterTraits(row.center_traits).foil ?? {};
  const state = toolState(foil.blockState);
  const stateAt = String(foil.blockStateAt ?? "");
  const block = String(foil.block ?? "").trim();
  const repeat = String(foil.repeat ?? "").trim();
  if (repeat === "לא") return { isNew: true, reason: "גלופות חדשות לפויל (לא עבודה חוזרת)", block, state, stateAt };
  if (/חדש/.test(block)) return { isNew: true, reason: `גלופות חדשות לפויל${block ? ` · ${block}` : ""}`, block, state, stateAt };
  if (repeat === "כן") return { isNew: false, reason: "", block, state, stateAt };
  const before = await sql<{ n: number }>`
    select count(*)::int as n from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and w.id <> ${woId} and coalesce(nullif(w.comb_code, ''), o.item_code) = ${row.item_code}
      and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = ${FOIL} and s.status = 'done')
  `;
  const isNew = !Number(before[0]?.n);
  return { isNew, reason: isNew ? "גלופות חדשות לפויל — המק״ט עוד לא עבר פויל" : "", block, state, stateAt };
}

export const GLUE = "glue";
export type HeadInfo = { isNew: boolean; reason: string; state: ToolState; stateAt: string };

/**
 * ראש הקמה: פקע שהולכת להדבקה עם "סוג הדבקה" = הקמה. הראש לפי הצורה — אותו DOT (ואם אין DOT, אותו מק״ט).
 * חדש = אף פקע קודמת באותה צורה לא עברה הדבקה עם הקמה.
 */
export async function jobHeadInfo(sql: Sql, plantId: string, woId: string): Promise<HeadInfo | null> {
  const row = (await sql<{ center_traits: string | null; item_code: string; has_glue: boolean }>`
    select o.center_traits, coalesce(nullif(w.comb_code, ''), o.item_code) as item_code,
           exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = ${GLUE}) as has_glue
    from work_orders w join orders o on o.id = w.order_id where w.id = ${woId} and w.plant_id = ${plantId}
  `)[0];
  if (!row?.has_glue) return null;
  const traits = parseCenterTraits(row.center_traits);
  if (String(traits.glue?.type ?? "").trim() !== "הקמה") return null;
  const state = toolState(traits.glue?.headState);
  const stateAt = String(traits.glue?.headStateAt ?? "");
  const dot = String(traits.die?.dot ?? "").trim();
  const others = await sql<{ center_traits: string | null; item_code: string }>`
    select o.center_traits, coalesce(nullif(w.comb_code, ''), o.item_code) as item_code
    from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and w.id <> ${woId}
      and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = ${GLUE} and s.status = 'done')
      and o.center_traits ilike '%הקמה%'
  `;
  const key = dotKey(dot);
  const before = others.some((o) => {
    const t = parseCenterTraits(o.center_traits);
    if (String(t.glue?.type ?? "").trim() !== "הקמה") return false;
    return key ? dotKey(String(t.die?.dot ?? "")) === key : o.item_code === row.item_code;
  });
  return before
    ? { isNew: false, reason: "נדרש ראש הקמה (קיים מעבודה קודמת)", state, stateAt }
    : { isNew: true, reason: `ראש הקמה חדש — ${key ? `${dotText(dot)}` : "המק״ט"} עוד לא עבר הדבקה עם הקמה`, state, stateAt };
}


export type PrepressView = { die: JobDieInfo | null; foil: FoilInfo | null; head: HeadInfo | null };

export async function prepressView(sql: Sql, plantId: string, woId: string): Promise<PrepressView> {
  return { die: await jobDieInfo(sql, plantId, woId), foil: await jobFoilInfo(sql, plantId, woId), head: await jobHeadInfo(sql, plantId, woId) };
}

/**
 * קדם־דפוס: כפתור אחד — השלב נסגר והפקע כולה עוברת לשלב הבא, בלי מכונה ובלי כמויות.
 * ויוצא שלט פקע אוטומטי (משתמש, 15.10.2026): נרשם כאן (recordJobSign), והמסך מדפיס אותו מיד במדפסת השילוט של
 * קדם־דפוס. אין מדפסת שילוט לתחנה — הפקע עוברת, והתשובה אומרת למה לא הודפס.
 */
export const passPrepress = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<{ centerId: string | null; sign: PalletLabel | null; printerId: string; signNote: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const wo = await readWo(member.plantId, woId);
      if (wo.status !== "released") throw new MesError("הפקע לא משוחררת לרצפה");
      const step = wo.steps.find((s) => s.status === "active");
      if (!step || (await kindOfStage(member.plantId, step.centerId)) !== "prepress") throw new MesError("הפקע לא בקדם־דפוס");
      if (!(await prepressHand(member))) throw new MesError("אין לך הרשאה לקדם־דפוס");
      const next = wo.steps.filter((s) => s.seq > step.seq).sort((a, b) => a.seq - b.seq)[0];
      // מדפסת השילוט של קדם־דפוס; אין — של התחנה הבאה (לשם הפקע הולכת)
      const printer = (await printerForCenter(member.plantId, step.centerId, "sign")) ?? (next ? await printerForCenter(member.plantId, next.centerId, "sign") : null);
      const passed = await withTransaction(async (sql) => {
        const snap = await captureSnap(member.plantId, wo.id, sql);
        const closed = await sql<{ id: string }>`update route_steps set status = 'done' where id = ${step.id} and work_order_id in (select w.id from work_orders w where w.id = ${wo.id} and w.plant_id = ${member.plantId}) and status = 'active' returning id`;
        if (!closed[0]) throw new MesError("השלב כבר הסתיים");
        // ריצה שנשארה פתוחה בקדם־דפוס (מהזרימה הישנה) נסגרת
        await sql`update runs set phase = 'done', finished_at = now() where work_order_id = ${wo.id} and plant_id = ${member.plantId} and step_id = ${step.id} and phase <> 'done'`;
        if (next) {
          await sql`update route_steps set status = 'active' where id = ${next.id} and work_order_id in (select w.id from work_orders w where w.id = ${wo.id} and w.plant_id = ${member.plantId})`;
          await skipInfoSteps(sql, wo.id);
        } else {
          await sql`update work_orders set status = 'done' where id = ${wo.id} and plant_id = ${member.plantId}`;
        }
        await writeMovement(member.plantId, wo.id, member.userId, "finish", next ? `קדם־דפוס הסתיים · קידום אל ${centerName(next.centerId)}` : "קדם־דפוס הסתיים", snap, sql);
        // שלט הפקע (נרשם תמיד — אפשר להדפיס שוב; מודפס כשיש מדפסת שילוט לקדם־דפוס)
        const sign = await recordJobSign(sql, member.plantId, wo.id, step.centerId, next?.centerId ?? "מחסן", member.displayName, printer?.name ?? "");
        return {
          centerId: next?.centerId ?? null,
          sign: printer ? sign : null,
          printerId: printer?.id ?? "",
          signNote: printer ? "" : "השלט לא הודפס — אין מדפסת שילוט לקדם־דפוס ולתחנה הבאה (ניהול → מדפסות). אפשר להדפיס מ\"שחזור שלט\" אחרי שמגדירים",
        };
      });
      // שקע מודול הרכש (חלק 7): עברה לקבלן משנה → טיוטת הזמנה. אחרי השמירה, לא זורק
      if (passed.centerId && !member.trial) await afterStepMove(member.plantId, wo.id);
      return passed;
    });
  });

/**
 * קדם־דפוס מטפל בכלים של העבודה: מבלט (DOT חדש / הגיע למלאי / הוזמן), גלופות לפויל וראש הקמה (הוזמנו / במלאי).
 * מותר לעובד קדם־דפוס ולמנהל. כל פעולה נרשמת: במבלט — בהיסטוריה שלו; בגלופות/ראש הקמה — במאפייני הפקע (ובתנועות).
 */
export const prepressTool = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const item = o.item === "foil" || o.item === "head" ? o.item : "die";
    const action = o.action === "stock" || o.action === "ordered" ? o.action : "link";
    return { woId: str(o.woId, 80), item: item as "die" | "foil" | "head", action: action as "link" | "stock" | "ordered", dot: str(o.dot, 40), location: str(o.location, 120) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PrepressView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      if (!(await prepressHand(member))) throw new MesError("אין לך הרשאה לקדם־דפוס");
      const today = israelYmd();
      return withTransaction(async (sql) => {
        const wo = (await sql<{ wo_no: string; order_id: string; center_traits: string | null }>`
          select w.wo_no, w.order_id, o.center_traits from work_orders w join orders o on o.id = w.order_id where w.id = ${data.woId} and w.plant_id = ${member.plantId}
        `)[0];
        if (!wo) throw new MesError("הפקע לא נמצאה");
        const snap = await captureSnap(member.plantId, data.woId, sql);
        if (data.item === "die") {
          const cur = await dieOfJob(sql, member.plantId, data.woId);
          const dot = data.dot || cur.dot;
          const key = dotKey(dot);
          if (!key) throw new MesError("כתבו מספר DOT");
          let die = (await sql<{ id: string; status: string; dot: string }>`select id, status, dot from dies where plant_id = ${member.plantId} and dot_key = ${key}`)[0];
          if (die?.status === "scrapped") throw new MesError(`${dotText(die.dot)} נזרק. החזרה מזריקה — במחסן המבלטים (מנהל)`);
          if (!die) {
            const id = crypto.randomUUID();
            // נפתח כ"הוזמן"; "הגיע" ממשיך למטה כמו כל הגעה (תאריך, מיקום, עדכון הפקעות)
            await sql`insert into dies (id, plant_id, dot, dot_key, status, ordered_for) values (${id}, ${member.plantId}, ${dot}, ${key}, 'ordered', ${wo.wo_no})`;
            await logDie(sql, member.plantId, id, "created", `נפתח מקדם־דפוס לפקע ${wo.wo_no}`, member.userId);
            die = { id, status: "ordered", dot };
          }
          if (dotKey(cur.dot) !== key) {
            await setJobDot(sql, member.plantId, data.woId, die.dot);
            await logDie(sql, member.plantId, die.id, "link", `קושר לפקע ${wo.wo_no} (קדם־דפוס)`, member.userId);
          }
          if (data.action === "stock" && die.status !== "stock" && die.status !== "machine") {
            await sql`update dies set status = 'stock', arrived_on = coalesce(arrived_on, ${today}::date), location = case when ${data.location} <> '' then ${data.location} else location end, ordered_for = null, updated_at = now() where id = ${die.id}`;
            await logDie(sql, member.plantId, die.id, "status", `הגיע — הוכנס למלאי מקדם־דפוס${data.location ? ` · ${data.location}` : ""}`, member.userId);
            if (data.location) await syncDieTraits(sql, member.plantId, [{ key, diePlace: data.location }]);
          } else if (data.action === "ordered" && die.status !== "ordered" && die.status !== "stock" && die.status !== "machine") {
            await sql`update dies set status = 'ordered', ordered_for = ${wo.wo_no}, updated_at = now() where id = ${die.id}`;
            await logDie(sql, member.plantId, die.id, "order", `הוזמן עבור פקע ${wo.wo_no} (קדם־דפוס)`, member.userId);
          }
          await writeMovement(member.plantId, data.woId, member.userId, "trait", `קדם־דפוס · מבלט ${dotText(die.dot)}: ${data.action === "stock" ? "הגיע — במלאי" : data.action === "ordered" ? "הוזמן" : "קושר לפקע"}`, snap, sql);
        } else {
          if (data.action === "link") throw new MesError("בחרו הוזמנו או במלאי");
          const state = data.action === "stock" ? "במלאי" : "הוזמנו";
          let traits: Record<string, Record<string, unknown>> = {};
          try {
            traits = JSON.parse(wo.center_traits || "{}") as typeof traits;
          } catch {
            traits = {};
          }
          const center = data.item === "foil" ? "foil" : "glue";
          const field = data.item === "foil" ? "blockState" : "headState";
          traits[center] = { ...(traits[center] ?? {}), [field]: state, [`${field}At`]: today };
          await sql`update orders set center_traits = ${JSON.stringify(traits)} where id = ${wo.order_id}`;
          await writeMovement(member.plantId, data.woId, member.userId, "trait", `קדם־דפוס · ${data.item === "foil" ? "גלופות לפויל" : "ראש הקמה"}: ${state}`, snap, sql);
        }
        return prepressView(sql, member.plantId, data.woId);
      });
    });
  });
