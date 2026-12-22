/**
 * ניתוב ושחרור לרצפה.
 *
 * • saveRoute: קביעת סדר התחנות. תחנה שיש לה הערה בהזמנה נכנסת למסלול גם אם לא סומנה, והמשלוח תמיד אחרון.
 *   אסור לשנות ניתוב לפקע סגורה, לפקע שכבר דווחה, או לחלק קומבינציה שממתין לפיצול. בקומבינציה חייב שטאנץ ולכל חלק מסלול משלו אחריו.
 * • applySharedProcess: אותו תהליך לכמה פקעות טיוטה, בלי לאחד אותן.
 * • listRelease / saveReleaseLine: תור השחרור. שמירת כמות שומרת את יחס הפחת (ברוטו/נטו) שנקבע בפתיחה.
 * • releaseWork: שחרור לרצפה. צד B משתחרר יחד עם הפקע הראשית. כל שחרור נרשם כתנועה שאפשר לבטל.
 * • gilionMates: מי עוד על אותו גיליון (קומבינציה) או מקושר לפקע.
 *
 * לא עושה: לא מחשב כמות לייצור בעצמו (rules/release-qty.ts) ולא מתכנן גיליון מאוחד (sheet.ts).
 */
import { ownPartRoute, shipLast } from "@/lib/mes/rules/route-order";
import { createServerFn } from "@tanstack/react-start";
import { openFirstStep, skipInfoSteps } from "@/lib/mes/api/info-steps";
import { afterStepMove } from "@/lib/mes/subcontract-hook";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { builtinKind, centerName, endAtShip, isCenterId } from "@/lib/mes/catalog";
import { kindResolver, stageKinds } from "@/lib/mes/plant-stages";
import { mergeNotedCenters } from "@/lib/mes/note-ai";
import { CUT_CENTER, cutIndex, cutMarkProblem, MAX_CUT, passes, SPLIT_CENTER, splitIndex } from "@/lib/mes/rules/rework";
import { keepsFixed, routeLock } from "@/lib/mes/rules/route-lock";
import { MesError, num, obj, requireMember, requireModule, settle, str, requireRole, type Member } from "./core";
import { familyOf, planFloor, writeFamily, writeFloor, type FloorPlan } from "./route-floor";
import type { Result } from "./core";
import { alignDraftSheets, copyExistingJob, copyFromQuote, sideBRoute, syncSideB } from "./open";
import { sideBShipRoute, sideBShips, sideOf } from "@/lib/mes/rules/two-sided";
import { captureSnap, writeMovement } from "./movements";
import { readWo } from "./workorder";
import { alignOneItemDrafts, applyComboUnits } from "./combo-units";
import { copyIntoCombo, copyQuoteIntoCombo } from "./combo";
import { refuseSideB } from "./copy";
import { sideBFromSource } from "./side-b-copy";
import { noteLineDetails } from "@/lib/mes/rules/delivery-pack";
import { placesForCut, plannedUnits, type ComboPart } from "@/lib/mes/rules/release-qty";

export const saveRoute = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const centers = Array.isArray(o.centers) ? o.centers.map((c) => str(c, 40)).filter(Boolean) : [];
    const parts = Array.isArray(o.parts)
      ? o.parts.map((item) => {
          const row = obj(item);
          const after = Array.isArray(row.after) ? row.after.map((center) => str(center, 40)).filter(isCenterId) : [];
          return { id: str(row.id, 80), after };
        })
      : [];
    // מעבר השטאנץ שבו מתבצע הפיצול (1 = הראשון)
    const splitPass = Math.max(1, Math.min(9, Math.round(num(o.splitPass, 1)) || 1));
    // מעבר החיתוך שבו הכמות מוכפלת בחיתוך (1 = הראשון)
    const cutPass = Math.max(1, Math.min(9, Math.round(num(o.cutPass, 1)) || 1));
    return {
      woId: str(o.woId, 80),
      centers,
      parts: parts.filter((part) => part.id),
      splitPass,
      cutPass,
      /** פקע ברצפה: רק מה ישתנה (מי עוברת, מי מהמשפחה), בלי לשמור */
      preview: o.preview === true,
      /** התשובה לשאלה: להעביר גם פקעות מהמשפחה שנמצאות עכשיו בשלב שמשתנה לפניו */
      moveOthers: o.moveOthers === true ? true : o.moveOthers === false ? false : null,
      /** צד B: נשלח ללקוח בעצמו, לא מוצמד לצד A (the owner 7.12). בחירה מפורשת — בלי זה צד B נגמר בהצמדה כמו תמיד */
      sideBShips: o.sideBShips === true,
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ draft: boolean; plan: FloorPlan | null }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "production", "admin", "prepress");
      if (data.centers.length === 0) throw new MesError("יש לבחור לפחות תחנה אחת");
      // תחנה יכולה להופיע שוב (מעבר שני / Rework), גם מיד אחרי עצמה; "ממתין למשלוח" רק פעם אחת
      if (data.centers.filter((c) => c === "ship").length > 1) throw new MesError("ממתין למשלוח מופיע פעם אחת, בסוף");
      const kinds = await stageKinds(member.plantId);
      if (data.centers.some((c, i) => (kinds.get(c) ?? builtinKind(c)) === "info" && data.centers.indexOf(c) !== i)) throw new MesError("לנייר אין מעבר נוסף — הנייר מוכן פעם אחת");
      if (data.centers.some((c) => !isCenterId(c))) throw new MesError("תחנה לא מוכרת");
      const off = data.centers.filter((c) => c !== "ship" && !member.stages.some((s) => s.id === c));
      if (off.length) throw new MesError(`השלב ${off.map((c) => centerName(c)).join(", ")} הוסר מרשימת השלבים. החזירו אותו בניהול → שלבים או בחרו שלב אחר`);
      const wo = await readWo(member.plantId, data.woId);
      const combo = wo.sheetUps > 0;
      const noted = mergeNotedCenters(data.centers, wo.stationNotes);
      const sideB = !combo && sideOf(wo) === "b";
      // צד B: נשלח ללקוח רק בבחירה מפורשת (ממתין למשלוח בסוף); אחרת נגמר בהצמדה
      const centers = combo
        ? shipLast(noted.filter((id) => id !== "ship" || data.centers.includes("ship")))
        : sideB
          ? data.sideBShips
            ? sideBShipRoute(noted)
            : sideBRoute(endAtShip(noted), await kindResolver(member.plantId))
          : endAtShip(noted);
      // ביומן התנועות: הבחירה לשלוח את צד B, או החזרה להצמדה
      const wasShipping = sideBShips(wo.steps.map((s) => s.centerId));
      const shipNote = !sideB || wasShipping === data.sideBShips ? "" : data.sideBShips ? " · צד B נשלח ללקוח (לא מוצמד לצד A)" : " · צד B חוזר להצטרף לצד A בהצמדה";
      if (wo.status === "done" || wo.status === "cancelled") {
        throw new MesError("אי אפשר לשנות ניתוב של פקע סגורה");
      }
      if (wo.status === "held") {
        throw new MesError("הפקע ממתינה לפיצול. הניתוב שלה נקבע בפקע האיחוד, לכל חלק אחרי השטאנץ");
      }
      // ברצפה: רק קדימה. מה שעבר והתחנה הנוכחית נעולים; ממתינה למשלוח — נעול כולו
      const lock = routeLock(wo.status, wo.steps, wo.activeStarted);
      if (lock.frozen) throw new MesError(lock.why);
      if (wo.sheetUps > 0 && !centers.includes("die")) {
        throw new MesError("פקע מאוחדת חייבת לעבור בשטאנץ, ואחריו החלקים נפרדים");
      }
      // פקע מאוחדת נגמרת בשטאנץ. מה שנבחר אחריו (tail) עובר לכל פקעות הבנים, אלא אם לחלק נבחר ניתוב משלו.
      if (data.splitPass > 1 && splitIndex(centers, data.splitPass) < 0) throw new MesError(`אין מעבר ${data.splitPass} בשטאנץ לסמן בו את הפיצול`);
      const dieAt = combo ? splitIndex(centers, data.splitPass) : -1;
      if (data.cutPass > 1 && cutIndex(combo ? centers.slice(0, dieAt + 1) : centers, data.cutPass) < 0) {
        throw new MesError(`אין מעבר ${data.cutPass} בחיתוך${combo ? " לפני הפיצול" : ""} לסמן בו את ההכפלה`);
      }
      const tail = combo ? centers.slice(dieAt + 1) : [];
      const steps = combo ? centers.slice(0, dieAt + 1).filter((id) => id !== "ship") : centers;
      if (!keepsFixed(steps, lock.fixed)) {
        throw new MesError(`התחנות שהפקע כבר עברה נשארות כמו שהן: ${lock.fixed.map((id) => centerName(id)).join(" ← ")}. אפשר לשנות רק מה שאחריהן`);
      }
      const cutProblem = cutMarkProblem(wo.steps, lock.fixed.length, wo.cutStepId, data.cutPass, steps);
      if (cutProblem) throw new MesError(cutProblem);
      // ברצפה (לא קומבינציה): השלבים שנשארים שומרים את השורה שלהם, והשינוי עובר גם לתת־פקעות (api/route-floor)
      if (wo.status === "released" && !combo) {
        const plan = await saveFloorRoute(member, wo, steps, lock.fixed.length, { ...data, note: shipNote });
        // עבודה אצל ספקים: שלב "אצל ספק" נוסף / הוסר — ההזמנות של הפקע לספקים מתעדכנות (המודול כבוי — כלום)
        if (!data.preview && !member.trial) await (await import("@/lib/mes/ext-job-hook")).extJobSync(member.plantId, wo.id);
        return { draft: false, plan };
      }
      if (data.preview) return { draft: wo.status === "draft", plan: null };
      const partRoutes = wo.parts.map((part) => {
        // ניתוב משלה: נגמר בממתין למשלוח (rules/route-order). בלי — התהליך המשותף, כמו היום
        const own = ownPartRoute(data.parts.find((row) => row.id === part.id)?.after ?? []);
        return { id: part.id, after: own.length ? own : tail, own: own.length > 0 };
      });
      if (combo && partRoutes.some((part) => part.after.length === 0)) {
        throw new MesError("בחרו מה קורה אחרי השטאנץ: סמנו שלבים אחרי השטאנץ בפקע המאוחדת (יעברו לכל החלקים), או ניתוב לכל חלק");
      }
      // מחיקת הניתוב הישן וכתיבת החדש (כולל צד B) בטרנזקציה אחת: כישלון באמצע משאיר את הניתוב הקודם
      await withTransaction(async (sql) => {
      const snap = await captureSnap(member.plantId, wo.id, sql);
      // השלבים הנעולים נשארים (עם הסטטוס והדיווחים שלהם); רק מה שאחריהם נכתב מחדש
      const kept = [...wo.steps].sort((a, b) => a.seq - b.seq).slice(0, lock.fixed.length);
      const lastSeq = kept.length ? kept[kept.length - 1]!.seq : 0;
      await sql`delete from route_steps where work_order_id in (select w.id from work_orders w where w.id = ${wo.id} and w.plant_id = ${member.plantId}) and seq > ${lastSeq}`;
      const marked = passes(steps);
      // הפיצול מסומן רק כשבחרו מעבר שאינו הראשון; בלי סימון — השטאנץ הראשון, כמו קודם
      const splitAt = data.splitPass > 1 ? splitIndex(steps, data.splitPass) : -1;
      // ההכפלה בחיתוך מסומנת רק כשבחרו מעבר שאינו הראשון; בלי סימון — החיתוך הראשון
      const cutAt = data.cutPass > 1 ? cutIndex(steps, data.cutPass) : -1;
      for (let i = 0; i < kept.length; i++) {
        await sql`update route_steps set rework = ${marked[i]!.rework}, split = ${i === splitAt}, cut_mult = ${i === cutAt} where id = ${kept[i]!.id} and work_order_id in (select w.id from work_orders w where w.id = ${wo.id} and w.plant_id = ${member.plantId})`;
      }
      for (let i = kept.length; i < steps.length; i++) {
        await sql`
          insert into route_steps (id, work_order_id, seq, center_id, status, rework, split, cut_mult)
          values (
            ${crypto.randomUUID()}, ${wo.id}, ${lastSeq + i - kept.length + 1}, ${steps[i]},
            ${i === kept.length && wo.status !== "draft" ? "active" : i === 0 ? "active" : "pending"}, ${marked[i]!.rework}, ${i === splitAt}, ${i === cutAt}
          )
        `;
      }
      for (const part of partRoutes) {
        await sql`
          update wo_parts set after_route = ${JSON.stringify(part.after)}
          where id = ${part.id} and parent_wo_id = ${wo.id} and plant_id = ${member.plantId}
        `;
      }
      await skipInfoSteps(sql, wo.id);
      if (combo) {
        await sql`update work_orders set after_route = ${JSON.stringify(tail)} where id = ${wo.id} and plant_id = ${member.plantId}`;
      }
      const own = partRoutes.filter((part) => part.own).length;
      await writeMovement(
        member.plantId,
        wo.id,
        member.userId,
        "route",
        `ניתוב: ${passes(steps).map((p) => (p.rework ? `${centerName(p.centerId)} (מעבר ${p.pass})` : centerName(p.centerId))).join(" ← ")}` +
          (combo && tail.length ? ` · אחרי השטאנץ כל החלקים: ${tail.map((id) => centerName(id)).join(" ← ")}` : "") +
          (combo && own ? ` · ${own} חלקים בניתוב משלהם` : "") +
          (data.splitPass > 1 ? ` · הפיצול במעבר ${data.splitPass} בשטאנץ` : "") +
          (data.cutPass > 1 ? ` · ההכפלה במעבר ${data.cutPass} בחיתוך` : "") +
          shipNote,
        snap,
        sql,
      );
      await syncSideB(sql, member.plantId, member.userId, wo.id);
      });
      return { draft: wo.status === "draft", plan: null };
    });
  });

/**
 * הבדיקות שמחליטות אם אפשר לשנות ניתוב של פקע ברצפה: סגורה / נעולה, השלבים הנעולים נשארים, סימוני ההכפלה. מחזיר כמה שלבים בראש הניתוב נעולים.
 * נקראת פעמיים: לפני הטרנזקציה (תשובה מהירה, גם ל"בדיקה"), ושוב בתוכה אחרי נעילת המשפחה — המצב יכול היה להשתנות בינתיים
 */
function floorGate(wo: Awaited<ReturnType<typeof readWo>>, steps: string[], cutPass: number): number {
  if (wo.status !== "released") throw new MesError("הפקע כבר לא ברצפה. אי אפשר לשנות לה ניתוב");
  const lock = routeLock(wo.status, wo.steps, wo.activeStarted);
  if (lock.frozen) throw new MesError(lock.why);
  if (!keepsFixed(steps, lock.fixed)) {
    throw new MesError(`התחנות שהפקע כבר עברה נשארות כמו שהן: ${lock.fixed.map((id) => centerName(id)).join(" ← ")}. אפשר לשנות רק מה שאחריהן`);
  }
  const cutProblem = cutMarkProblem(wo.steps, lock.fixed.length, wo.cutStepId, cutPass, steps);
  if (cutProblem) throw new MesError(cutProblem);
  return lock.fixed.length;
}

/** saveRoute לפקע ברצפה: הסדר החדש אחרי הנעולים, בפקע ובמשפחה שלה. preview — רק מה ישתנה */
export async function saveFloorRoute(
  member: Member,
  wo: Awaited<ReturnType<typeof readWo>>,
  steps: string[],
  fixedN: number,
  data: { splitPass: number; cutPass: number; preview: boolean; moveOthers: boolean | null; note?: string },
): Promise<FloorPlan> {
  const run = async (sql: Sql, fixed: number) => {
    const { plan, prepared, atStep } = await planFloor(sql, member, wo.id, fixed, steps.slice(fixed));
    if (data.preview) return plan;
    const open = plan.atStep.filter((j) => !j.block);
    if (open.length && data.moveOthers === null) {
      throw new MesError(`יש פקעות מהמשפחה ב${centerName(open[0]!.from ?? "")} עכשיו (${open.map((j) => j.woNo).join(", ")}): ענו אם להעביר גם אותן ל${centerName(open[0]!.to ?? "")}`);
    }
    const [main, ...others] = prepared;
    const { snap } = await writeFloor(sql, member.plantId, main!);
    // סימוני מעבר נוסף, פיצול והכפלה על כל הניתוב, כמו בשמירה הרגילה
    const rows = await sql<{ id: string }>`select id from route_steps where work_order_id in (select w.id from work_orders w where w.id = ${wo.id} and w.plant_id = ${member.plantId}) order by seq`;
    const marked = passes(steps);
    const splitAt = data.splitPass > 1 ? splitIndex(steps, data.splitPass) : -1;
    const cutAt = data.cutPass > 1 ? cutIndex(steps, data.cutPass) : -1;
    for (let i = 0; i < rows.length; i++) {
      await sql`update route_steps set rework = ${marked[i]?.rework ?? false}, split = ${i === splitAt}, cut_mult = ${i === cutAt} where id = ${rows[i]!.id} and work_order_id in (select w.id from work_orders w where w.id = ${wo.id} and w.plant_id = ${member.plantId})`;
    }
    await skipInfoSteps(sql, wo.id);
    await writeMovement(
      member.plantId,
      wo.id,
      member.userId,
      "route",
      (
        `ניתוב: ${passes(steps).map((p) => (p.rework ? `${centerName(p.centerId)} (מעבר ${p.pass})` : centerName(p.centerId))).join(" ← ")}` +
        (plan.main.from ? ` · הפקע עברה מ${centerName(plan.main.from)} ל${centerName(plan.main.to ?? "")}` : "") +
        (others.length || (data.moveOthers && atStep.length) ? ` · גם ב־${others.length + (data.moveOthers ? atStep.length : 0)} פקעות מהמשפחה` : "") +
        (data.splitPass > 1 ? ` · הפיצול במעבר ${data.splitPass} בשטאנץ` : "") +
        (data.cutPass > 1 ? ` · ההכפלה במעבר ${data.cutPass} בחיתוך` : "") +
        (data.note ?? "")
      ).slice(0, 400),
      snap,
      sql,
    );
    const family = [...others, ...(data.moveOthers ? atStep : [])];
    await writeFamily(sql, member, wo.woNo, family);
    for (const p of family) await skipInfoSteps(sql, p.job.id);
    await syncSideB(sql, member.plantId, member.userId, wo.id);
    return plan;
  };
  if (data.preview) return run(await getSql(), fixedN);
  return withTransaction(async (sql) => {
    // נעילה של כל המשפחה לפני הקריאה: שני מנהלים, או משטח שיוצא באותו רגע, לא משנים יחד
    const fam = (await familyOf(sql, member.plantId, wo.id)).map((j) => j.id);
    await sql`select id from work_orders where plant_id = ${member.plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(fam)}::jsonb)) order by id for update`;
    await sql`select id from route_steps where work_order_id in (select w.id from work_orders w where w.plant_id = ${member.plantId} and w.id in (select jsonb_array_elements_text(${JSON.stringify(fam)}::jsonb))) order by id for update`;
    // הנעילה והבדיקות שנעשו לפני הטרנזקציה יכלו להתיישן (שלב התקדם, התחילו עבודה, פיצלו משטח): קוראים שוב ובודקים שוב לפני שמתכננים
    const fresh = await readWo(member.plantId, wo.id, sql);
    if (fresh.sheetUps > 0) throw new MesError("הפקע השתנתה בינתיים. נסו שוב");
    return run(sql, floorGate(fresh, steps, data.cutPass));
  });
}

/** אותו תהליך ואותם מאפיינים לכמה פקעות. הן נשארות פקעות נפרדות. */
export const applySharedProcess = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const woIds = Array.isArray(o.woIds) ? [...new Set(o.woIds.map((id) => str(id, 80)).filter(Boolean))] : [];
    const mode = o.mode === "quote" || o.mode === "job" || o.mode === "new" ? o.mode : "new";
    const centers = Array.isArray(o.centers) ? o.centers.map((id) => str(id, 40)).filter(isCenterId) : [];
    return {
      woIds,
      mode,
      sourceQuoteId: str(o.sourceQuoteId, 80),
      sourceWoId: str(o.sourceWoId, 80),
      centers,
      childChoice: Object.fromEntries(Object.entries(obj(o.childChoice)).slice(0, 60).map(([k, v]) => [str(k, 80), str(v, 80)])),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ count: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      // שחרור: ייצור, אדמיניסטרציה (בעלים 16.11) וקדם דפוס (בעלים 17.11)
      requireRole(member, "production", "admin", "prepress");
      if (data.woIds.length === 0) throw new MesError("סמנו לפחות פקע אחת");
      if (data.mode === "quote" && !data.sourceQuoteId) throw new MesError("בחרו הצעת מחיר");
      if (data.mode === "quote") requireModule(member, "quotes");
      if (data.mode === "job" && !data.sourceWoId) throw new MesError("בחרו פקע קודמת");
      if (data.mode === "new" && data.centers.length === 0) throw new MesError("בחרו לפחות תחנה אחת");
      const route = endAtShip(data.centers);
      const sql = await getSql();
      if (data.mode === "job") await refuseSideB(sql, data.sourceWoId, member.plantId);
      const targets: { id: string; order_id: string; wo_no: string; sheet_ups: number }[] = [];
      for (const id of data.woIds) {
        const rows = await sql<{ id: string; order_id: string; wo_no: string; status: string; sheet_ups: number }>`
          select id, order_id, wo_no, status, sheet_ups
          from work_orders
          where id = ${id} and plant_id = ${member.plantId}
        `;
        const row = rows[0];
        if (!row || row.status !== "draft") throw new MesError("אפשר לתת תהליך זהה רק לפקעות שעדיין לא שוחררו");
        targets.push(row);
      }
      if (data.mode === "new" && targets.some((row) => Number(row.sheet_ups) > 0) && !route.includes("die")) {
        throw new MesError("פקע מאוחדת חייבת לעבור בשטאנץ");
      }
      // המסלול לכל פקע (כמו ב־saveRoute: תחנה שיש לה הערה בפקע נכנסת גם אם לא סימנו אותה). נקרא לפני הכתיבה.
      const routes = new Map<string, string[]>();
      if (data.mode === "new") {
        for (const row of targets) {
          const own = await readWo(member.plantId, row.id);
          const merged = endAtShip(mergeNotedCenters(data.centers, own.stationNotes));
          if (Number(row.sheet_ups) > 0 && !merged.includes("die")) {
            throw new MesError(`פקע ${row.wo_no} מאוחדת וחייבת לעבור בשטאנץ`);
          }
          routes.set(row.id, merged);
        }
      }
      // כל הפקעות מקבלות את התהליך יחד: כשל באמצע לא משאיר חלק עם תהליך חדש וחלק עם ישן
      await withTransaction(async (sql) => {
      for (const row of targets) {
        // קומבינציה: אותם כללים כמו בהעתקה במסך הפתיחה — מהישנה הכל לאב; מהחדשה כל בן מהבן המקביל; צד ב׳ מהמקור
        const combo = Number(row.sheet_ups) > 0;
        let note = `תהליך זהה ל-${targets.length} פקעות, בלי איחוד`;
        if (data.mode === "quote" && combo) {
          const done = await copyQuoteIntoCombo(sql, member.plantId, row.id, data.sourceQuoteId);
          note = done.note;
          await sql`update work_orders set linked = ${done.sourceNo} where id = ${row.id}`;
        } else if (data.mode === "quote") {
          await copyFromQuote(sql, member.plantId, row.order_id, row.id, data.sourceQuoteId);
        } else if (data.mode === "job") {
          if (row.id === data.sourceWoId) throw new MesError("אי אפשר להעתיק פקע מעצמה");
          if (combo) {
            const done = await copyIntoCombo(sql, member.plantId, row.id, data.sourceWoId, data.childChoice);
            note = done.note;
            await sql`update work_orders set linked = ${done.sourceNo} where id = ${row.id}`;
          } else await copyExistingJob(sql, member.plantId, row.order_id, row.id, data.sourceWoId);
        } else {
          const merged = routes.get(row.id) ?? [];
          await sql`delete from route_steps where work_order_id = ${row.id}`;
          for (let i = 0; i < merged.length; i++) {
            await sql`
              insert into route_steps (id, work_order_id, seq, center_id, status)
              values (${crypto.randomUUID()}, ${row.id}, ${i + 1}, ${merged[i]}, ${i === 0 ? "active" : "pending"})
            `;
          }
        }
        await syncSideB(sql, member.plantId, member.userId, row.id);
        if (data.mode !== "new") {
          const side = await sideBFromSource(sql, member.plantId, row.id, data.mode === "job" ? data.sourceWoId : "");
          if (combo) note += side;
        }
        const snap = await captureSnap(member.plantId, row.id, sql);
        await writeMovement(
          member.plantId,
          row.id,
          member.userId,
          "route",
          note,
          snap,
          sql,
        );
      }
      });
      return { count: targets.length };
    });
  });

export type ReleaseLine = {
  id: string;
  woNo: string;
  itemCode: string;
  description: string;
  details: string;
  /** "פרטים" מהמערכת הישנה (LOT) */
  lot: string;
  qty: number;
  perSheet: number;
  /** פריט אחד באיחוד בלי העתקה: יח׳ במבלט עוד לא נקבעו (perSheet = 0, השדה ריק, השחרור חסום) */
  unitsOpen: boolean;
  /** פקע מאוחדת: מקומות ריקים בגיליון (המקומות בגיליון = יחידות הפקעות + ריקים) */
  emptySlots: number;
  /** חיתוך הגיליון (1 = בלי). יח׳ על הגיליון המודפס = מקומות ÷ חיתוך */
  cut: number;
  /** פקע מאוחדת שכבר שובצה לפי מקומות (החל שיבוץ) — חלון השיבוץ מקופל */
  slotPlanned: boolean;
  /** לא משבצים לבד: תכנון ממתכנן הגיליון (יתרה, סדר המשבצות), או פקע מהמערכת הישנה (השיבוץ מחליף לה מספר ומעביר אותה להזמנה של בן) */
  noAutoSlot: boolean;
  qtyOrdered: number;
  partCount: number;
  partQtys: number[];
  /** פקע מאוחדת: כל סוג על הגיליון — מה הוזמן ממנו וכמה ממנו על גיליון (ההרכב). ריק בפקע רגילה */
  parts: ComboPart[];
  customer: string;
  orderNo: string;
  dueDate: string;
  /** "ממתין ללא תאריך" (orders.due_waiting): מוצג במקום dueDate */
  dueWaiting: boolean;
  /** תאריך האספקה שנקבע בפתיחה (ננעל). מוצג ליד dueDate כשהתאריך שונה */
  originalDueDate: string;
  jobType: string;
  linked: string;
  sheetUps: number;
  /** גיליון מהמערכת הישנה: לא מוציאים ממנו פקע כאן */
  legacy: boolean;
  hasRoute: boolean;
  /** התחנות בתהליך, לפי הסדר (לסימון: חיתוך בלי תחנת חיתוך, יח׳ במבלט בלי שטאנץ) */
  centers: string[];
};

export type GilionMate = {
  woNo: string;
  itemCode: string;
  description: string;
  details: string;
  /** "פרטים" של השורה (מכסה / תחתית, Black Box): כמו בטבלת השחרור */
  lot: string;
  qty: number;
  customer: string;
  orderNo: string;
  lead: boolean;
};

/** תור השחרור: כמות, יחידות במבלט, ושחרור הפקע לרצפה. */
function parseParts(raw: string | null): ComboPart[] {
  try {
    const list = JSON.parse(raw || "[]") as { label: string; ordered: number; ups: number; item?: string; orderId?: string; cancelled?: boolean; archived?: boolean; lot?: string | null; details?: string | null; description?: string | null }[];
    // פריט אחד (אותו מק״ט): 0 מקומות לשורה — נשאר 0
    return list.map((p) => ({ label: String(p.label), ordered: Number(p.ordered) || 0, ups: Number(p.ups) >= 0 ? Number(p.ups) : 1, item: String(p.item ?? ""), orderId: String(p.orderId ?? ""), cancelled: Boolean(p.cancelled), archived: Boolean(p.archived), details: noteLineDetails(p.lot), description: String(p.description ?? "").trim(), role: String(p.lot ?? "") }));
  } catch {
    return [];
  }
}

function withPlanned(parts: ComboPart[], sheetPlan: string): ComboPart[] {
  const planned = plannedUnits(sheetPlan);
  return planned.size ? parts.map((p) => ({ ...p, qty: planned.get(p.label.toUpperCase()) ?? 0 })) : parts;
}

function eachUp(raw: string | null, count: number, fallback: number): number {
  const ups = (raw ?? "")
    .split(",")
    .map(Number)
    .filter((n) => n > 0);
  if (count > 1 && ups.length > 0) return ups.reduce((sum, n) => sum + n, 0);
  return Math.max(1, fallback || 1);
}

export const listRelease = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<ReleaseLine[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      // שחרור: ייצור, אדמיניסטרציה (בעלים 16.11) וקדם דפוס (בעלים 17.11)
      requireRole(member, "production", "admin", "prepress");
      const sql = await getSql();
      await alignDraftSheets(sql, member.plantId);
      await alignOneItemDrafts(sql, member.plantId);
      const rows = await sql<{
        id: string;
        wo_no: string;
        qty: number;
        job_type: string;
        linked: string;
        sheet_ups: number;
        sheet_cut: number | null;
        slot_planned: boolean;
        no_auto_slot: boolean;
        comb_code: string;
        item_code: string;
        description: string;
        details: string;
        lot: string | null;
        per_sheet: number;
        qty_ordered: number;
        customer: string;
        order_no: string;
        due_date: string;
        due_waiting: boolean;
        original_due_date: string | null;
        steps: number;
        centers: string | null;
        comb_name: string | null;
        part_count: number;
        parts_ordered: number;
        part_qtys: string | null;
        part_ups: string | null;
        parts_json: string | null;
        sheet_plan: string;
        units_open: boolean;
        legacy: boolean;
      }>`
        select w.id, w.wo_no, w.qty, w.job_type, w.linked, w.sheet_ups, w.comb_code, w.sheet_cut, w.units_open, coalesce(w.sheet_plan, '') as sheet_plan, coalesce(w.legacy_no, '') <> '' as legacy, coalesce(w.sheet_plan, '') like '%"applied":true%' as slot_planned, (coalesce(w.sheet_plan, '') <> '' or coalesce(w.legacy_no, '') <> '') as no_auto_slot,
               o.item_code, o.description, o.details, o.lot, o.per_sheet, o.qty_ordered,
               o.customer, o.order_no, coalesce(w.due_date, o.due_date) as due_date, (w.due_date is null and o.due_waiting) as due_waiting, o.original_due_date,
               (select count(*) from route_steps s where s.work_order_id = w.id) as steps,
               (select string_agg(s.center_id, ',' order by s.seq) from route_steps s where s.work_order_id = w.id) as centers,
               (select i.description from items i where i.plant_id = w.plant_id and i.item_code = w.comb_code limit 1) as comb_name,
               (select count(*) from wo_parts p where p.parent_wo_id = w.id) as part_count,
               (select coalesce(sum(po.qty_ordered), 0) from wo_parts p join orders po on po.id = p.order_id where p.parent_wo_id = w.id) as parts_ordered,
               (select string_agg(p.qty::text, ',' order by p.item_code) from wo_parts p where p.parent_wo_id = w.id) as part_qtys,
               (select string_agg(p.ups::text, ',' order by p.item_code) from wo_parts p where p.parent_wo_id = w.id) as part_ups,
               (select coalesce(json_agg(json_build_object('label', coalesce(cw.wo_no, p.item_code), 'ordered', po.qty_ordered, 'ups', p.ups, 'item', p.item_code, 'orderId', p.order_id, 'cancelled', po.cancelled_at is not null, 'archived', po.archived_at is not null, 'lot', po.lot, 'details', po.details, 'description', po.description) order by p.item_code), '[]'::json)::text
                  from wo_parts p join orders po on po.id = p.order_id left join work_orders cw on cw.id = p.child_wo_id
                  where p.parent_wo_id = w.id) as parts_json
        from work_orders w
        join orders o on o.id = w.order_id
        -- ארכיון (הזמנות ישנות שהוסתרו) — לא במסך השחרור
        -- איחוד יושב על ההזמנה של החלק הראשון: חלק אחר שעוד לא בארכיון משאיר אותו כאן, כי במסך הפתיחה הוא כבר לא
        where w.plant_id = ${member.plantId} and w.status = 'draft'
          and (o.archived_at is null or exists (select 1 from wo_parts p join orders po on po.id = p.order_id where p.parent_wo_id = w.id and po.archived_at is null))
        order by w.created_at desc
      `;
      return rows.map((row) => ({
        id: row.id,
        woNo: row.wo_no,
        itemCode: row.comb_code || row.item_code,
        description: row.comb_name || row.description,
        details: row.details,
        lot: row.lot ?? "",
        qty: Number(row.qty),
        // יח׳ במבלט שעוד לא נקבעו (פריט אחד, איחוד בלי העתקה): 0 — השדה ריק
        perSheet: row.units_open ? 0 : eachUp(row.part_ups, Number(row.part_count), Number(row.sheet_ups) > 0 ? Number(row.sheet_ups) : Number(row.per_sheet)),
        unitsOpen: Boolean(row.units_open),
        emptySlots:
          Number(row.part_count) > 1 ? Math.max(0, Number(row.sheet_ups) - eachUp(row.part_ups, Number(row.part_count), Number(row.sheet_ups))) : 0,
        slotPlanned: Boolean(row.slot_planned),
        noAutoSlot: Boolean(row.no_auto_slot),
        qtyOrdered: Number(row.part_count) > 0 ? Number(row.parts_ordered) : Number(row.qty_ordered),
        partCount: Number(row.part_count),
        partQtys: (row.part_qtys ?? "").split(",").map(Number).filter((qty) => qty > 0),
        // פריט זהה: הבסיס הוא מה שתוכנן לכל פקע (sheet_plan), לא הכמות שנשמרה בחלק (עם עודף העיגול)
        parts: withPlanned(parseParts(row.parts_json), row.sheet_plan),
        customer: row.customer,
        orderNo: row.order_no,
        dueDate: String(row.due_date).slice(0, 10),
        dueWaiting: Boolean(row.due_waiting),
        originalDueDate: String(row.original_due_date ?? row.due_date).slice(0, 10),
        jobType: row.job_type,
        linked: row.linked,
        sheetUps: Number(row.sheet_ups ?? 0),
        legacy: Boolean(row.legacy),
        cut: Math.max(1, Number(row.sheet_cut) || 1),
        hasRoute: Number(row.steps) > 0,
        centers: (row.centers ?? "").split(",").filter(Boolean),
      }));
    });
  });

export const saveReleaseLine = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { woId: str(o.woId, 80), qty: num(o.qty), perSheet: num(o.perSheet), cut: o.cut == null ? null : Math.max(1, Math.min(MAX_CUT, Math.floor(num(o.cut)) || 1)) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      // שחרור: ייצור, אדמיניסטרציה (בעלים 16.11) וקדם דפוס (בעלים 17.11)
      requireRole(member, "production", "admin", "prepress");
      if (data.qty <= 0) throw new MesError("כמות צריכה להיות גדולה מאפס");
      if (data.perSheet <= 0) throw new MesError("יחידות במבלט צריכות להיות גדולות מאפס");
      if (!Number.isInteger(data.perSheet)) throw new MesError("יח׳ בגיליון חייבות להיות מספר שלם");
      const wo = await readWo(member.plantId, data.woId);
      // מבלט שלם (CTO + הבעלים 29.11): המקומות = יח׳ במבלט × חיתוך. בלי מקומות ריקים — חייבים להתחלק בחיתוך (3 מקומות בחיתוך 2 = 1.5 במבלט)
      const cutNow = data.cut ?? Math.max(1, wo.sheetCut || 1);
      const noEmpty = wo.parts.length === 0 || wo.parts.every((p) => !(Number(p.ups) > 0));
      if (noEmpty && cutNow > 1 && data.perSheet % cutNow !== 0) {
        const whole = placesForCut(data.perSheet, cutNow);
        throw new MesError(`${data.perSheet} מקומות בחיתוך ${cutNow} = ${Math.round((data.perSheet / cutNow) * 100) / 100} במבלט. יח׳ במבלט חייבות להיות מספר שלם — ${whole} מקומות (${whole / cutNow} במבלט × ${cutNow})`);
      }
      if (wo.status !== "draft") throw new MesError("אפשר לשנות כמות רק לפני השחרור");
      // הכתיבה רק אחרי כל הבדיקות, בטרנזקציה אחת: שמירה שנדחתה לא משנה כלום, גם לא את החיתוך (QA F6)
      await withTransaction(async (tx) => {
        // חיתוך הגיליון — רק כשנשלח (הכמויות עצמן לפי המקומות: יחידות × חיתוך). שמירה בלי חיתוך לא מאפסת אותו
        if (data.cut != null) await tx`update work_orders set sheet_cut = ${data.cut} where id = ${wo.id} and plant_id = ${member.plantId} and status = 'draft'`;
        if (wo.parts.length > 0) {
          // פקע מאוחדת: "יח' בגליון" הוא סך היחידות במבלט לפי ההרכב (כמה מכל סוג). אותו חישוב כמו בהעתקה ובמתכנן
          await applyComboUnits(tx, wo.id, data.perSheet, data.qty);
        } else if (wo.sheetUps > 0) {
          await tx`
            update work_orders set qty = ${data.qty}, gross_qty = ${data.qty}, sheet_ups = ${data.perSheet}
            where id = ${wo.id} and plant_id = ${member.plantId}
          `;
        } else {
          // שומרים את אחוז הפחת שנקבע בפתיחת הפקע. קודם הברוטו התאפס לנטו בכל שמירה.
          const ratio = wo.qty > 0 && wo.grossQty > wo.qty ? wo.grossQty / wo.qty : 1;
          const gross = Math.max(data.qty, Math.round(data.qty * ratio));
          await tx`
            update work_orders set qty = ${data.qty}, gross_qty = ${gross}, qty_in_sheets = ${data.perSheet > 1}
            where id = ${wo.id} and plant_id = ${member.plantId}
          `;
          await tx`update orders set per_sheet = ${data.perSheet}, qty_for_wo = ${data.qty}, gross_qty = ${gross} where id = ${wo.orderId} and plant_id = ${member.plantId}`;
        }
      });
      return true;
    });
  });

/**
 * יח׳ במבלט בלי שטאנץ בתהליך → יחידה אחת בגיליון (הבעלים 15.12, 1003689 BOX1326 "גליונות - הדפסת צבע אחד": "לשאול אם להפוך ליחידה אחת").
 * בלי שטאנץ הגיליון לא מתפצל ליחידות, אז הגיליון הוא היחידה: אותה כמות יחידות לייצור (גיליונות × יח׳ במבלט),
 * עכשיו כגיליונות של יחידה אחת. פקע דו צדדית: גם הצד השני (D / בלי D) — הוא מודפס על אותם גיליונות ומוצמד אליהם.
 * רק פקע רגילה בטיוטה, בלי שטאנץ ובלי חיתוך גיליון; פקע מאוחדת / עם שטאנץ / עם חיתוך — לא נוגעים.
 */
export const releaseOneUnit = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ woId: str(obj(input).woId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ woNos: string[]; units: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "production", "admin", "prepress");
      const wo = await readWo(member.plantId, data.woId);
      const refuse = oneUnitRefusal(wo);
      if (refuse) throw new MesError(`פקע ${wo.woNo}: ${refuse}`);
      // הצד השני של פקע דו צדדית — לפי המספר (D), באותו מפעל
      const side = sideOf(wo);
      const twin = side === "a" ? `${wo.woNo}D` : side === "b" ? wo.woNo.replace(/D$/i, "") : "";
      const woNos = twin && twin !== wo.woNo ? [wo.woNo, twin] : [wo.woNo];
      let units = 0;
      const done: string[] = [];
      await withTransaction(async (tx) => {
        const rows = await tx<{ id: string; wo_no: string; order_id: string; qty: number; gross_qty: number; qty_in_sheets: boolean; per_sheet: number; sheet_cut: number | null; sheet_ups: number | null; has_die: boolean; combo: boolean }>`
          select w.id, w.wo_no, w.order_id, w.qty, w.gross_qty, w.qty_in_sheets, o.per_sheet, w.sheet_cut, w.sheet_ups,
                 exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = ${SPLIT_CENTER}) as has_die,
                 exists (select 1 from wo_parts p where p.parent_wo_id = w.id and p.plant_id = w.plant_id) as combo
          from work_orders w
          join orders o on o.id = w.order_id
          where w.plant_id = ${member.plantId} and w.status = 'draft'
            and w.wo_no in (select jsonb_array_elements_text(${JSON.stringify(woNos)}::jsonb))
          for update of w
        `;
        for (const row of rows) {
          const perSheet = Math.round(Number(row.per_sheet) || 0);
          // הצד השני משתנה רק כשגם בו אותו מצב (יותר מיחידה, בלי שטאנץ, בלי חיתוך, לא מאוחדת)
          if (perSheet <= 1 || row.has_die || row.combo || Number(row.sheet_ups) > 0 || Math.max(1, Number(row.sheet_cut) || 1) > 1) continue;
          const sheets = Number(row.qty);
          const made = row.qty_in_sheets ? sheets * perSheet : sheets;
          const ratio = sheets > 0 && Number(row.gross_qty) > sheets ? Number(row.gross_qty) / sheets : 1;
          const gross = Math.max(made, Math.round(made * ratio));
          const snap = await captureSnap(member.plantId, row.id, tx);
          await tx`update work_orders set qty = ${made}, gross_qty = ${gross}, qty_in_sheets = false where id = ${row.id} and plant_id = ${member.plantId}`;
          await tx`update orders set per_sheet = 1, qty_for_wo = ${made}, gross_qty = ${gross} where id = ${row.order_id} and plant_id = ${member.plantId}`;
          await writeMovement(member.plantId, row.id, member.userId, "fix", `יחידה אחת בגיליון (אין שטאנץ): ${sheets.toLocaleString("he-IL")} גיליונות × ${perSheet} → ${made.toLocaleString("he-IL")} גיליונות × 1`, snap, tx);
          if (row.id === wo.id) units = made;
          done.push(row.wo_no);
        }
      });
      if (!done.includes(wo.woNo)) throw new MesError(`פקע ${wo.woNo}: לא שונתה — רעננו את המסך ונסו שוב`);
      return { woNos: done, units };
    });
  });

/** למה אי אפשר להפוך ליחידה אחת (ריק = אפשר). אותו כלל כמו הכפתור במסך (rules/release-issues: oneUnit) */
function oneUnitRefusal(wo: { status: string; parts: unknown[]; sheetUps: number; perSheet: number; sheetCut: number; steps: { centerId: string }[] }): string {
  if (wo.status !== "draft") return "אפשר לשנות רק לפני השחרור";
  if (wo.parts.length > 0 || wo.sheetUps > 0) return "פקע מאוחדת — יח׳ במבלט נקבעות לפי ההרכב, לא יחידה אחת";
  if (wo.steps.some((s) => s.centerId === SPLIT_CENTER)) return "יש שטאנץ בתהליך — הגיליון מתפצל ליחידות, יח׳ במבלט נשארות";
  if (wo.sheetCut > 1) return "יש חיתוך גיליון — מבטלים קודם את החיתוך בשורה";
  if (!(wo.perSheet > 1)) return "כבר יחידה אחת בגיליון";
  return "";
}

export const releaseWork = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const ids = Array.isArray(input) ? input.map((id) => str(id, 80)).filter(Boolean) : [];
    return ids;
  })
  .middleware([authMiddleware])
  .handler(async ({ data: ids, context }): Promise<Result<number>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      // שחרור: ייצור, אדמיניסטרציה (בעלים 16.11) וקדם דפוס (בעלים 17.11)
      requireRole(member, "production", "admin", "prepress");
      if (ids.length === 0) throw new MesError("לא נבחרה פקע");
      const ready: string[] = [];
      for (const id of ids) {
        const wo = await readWo(member.plantId, id);
        if (wo.status !== "draft") continue;
        if (wo.steps.length === 0) throw new MesError(`לפקע ${wo.woNo} עדיין אין תהליך`);
        // פריט אחד באיחוד בלי העתקה: יח׳ במבלט עוד לא נקבעו — לא משחררים
        const open = (await (await getSql())<{ units_open: boolean }>`select units_open from work_orders where id = ${wo.id} and plant_id = ${member.plantId}`)[0]?.units_open;
        if (open) throw new MesError(`פקע ${wo.woNo}: יח׳ במבלט עוד לא נקבעו — מעתיקים מפקע או מזינים בשורת השחרור`);
        const unplaced = (await (await getSql())<{ n: number; items: number }>`select count(*)::int as n, count(distinct upper(trim(item_code)))::int as items from wo_parts where parent_wo_id = ${wo.id} and plant_id = ${member.plantId} and not ups > 0`)[0];
        if (unplaced && unplaced.n > 0 && unplaced.items > 1) throw new MesError(`פקע ${wo.woNo}: לחלקים עוד אין מקומות בגיליון — משבצים לסטים (שיבוץ לפי מקומות)`);
        // יח׳ במבלט מתפצלות ליחידות בשטאנץ, וחיתוך הגיליון מוכפל בחיתוך גיליוטינה — בלי התחנה בתהליך לא משחררים
        const centers = wo.steps.map((s) => s.centerId);
        const units = wo.sheetUps > 0 ? wo.sheetUps : wo.perSheet;
        if ((wo.parts.length > 0 || units > 1) && !centers.includes(SPLIT_CENTER)) {
          throw new MesError(`פקע ${wo.woNo}: ${units} יח׳ במבלט בלי שטאנץ בתהליך — מוסיפים שטאנץ לתהליך`);
        }
        if (wo.sheetCut > 1 && !centers.includes(CUT_CENTER)) {
          throw new MesError(`פקע ${wo.woNo}: חיתוך ×${wo.sheetCut} בלי חיתוך גיליוטינה בתהליך — מוסיפים חיתוך לתהליך`);
        }
        ready.push(wo.id);
      }
      // כל הפקעות שסומנו (וצד B שלהן) משתחררות יחד: כשל באמצע לא משאיר חלק ברצפה וחלק בטיוטה
      await withTransaction(async (sql) => {
      for (const id of ready) {
        const snap = await captureSnap(member.plantId, id, sql);
        await sql`update work_orders set status = 'released' where id = ${id} and plant_id = ${member.plantId} and status = 'draft'`;
        await openFirstStep(sql, id);
        // נייר אינפורמטיבית: הפקע לא עוצרת בה
        const skipped = await skipInfoSteps(sql, id);
        await writeMovement(member.plantId, id, member.userId, "release", skipped ? "שחרור לרצפה · נייר דולג" : "שחרור לרצפה", snap, sql);
        const parent = await sql<{ wo_no: string }>`select wo_no from work_orders where id = ${id} and plant_id = ${member.plantId}`;
        const sideNo = `${parent[0]?.wo_no ?? ""}D`;
        const side = await sql<{ id: string }>`
          select w.id from work_orders w
          where w.plant_id = ${member.plantId} and w.wo_no = ${sideNo} and w.status = 'draft'
            and exists (select 1 from route_steps s where s.work_order_id = w.id)
        `;
        if (side[0]) {
          const sideSnap = await captureSnap(member.plantId, side[0].id, sql);
          await sql`update work_orders set status = 'released' where id = ${side[0].id} and plant_id = ${member.plantId} and status = 'draft'`;
          await openFirstStep(sql, side[0].id);
          await skipInfoSteps(sql, side[0].id);
          await writeMovement(member.plantId, side[0].id, member.userId, "release", "שחרור לרצפה (צד B)", sideSnap, sql);
        }
      }
      });
      // שקע מודול הרכש (חלק 7): פקע שהשלב הראשון שלה אצל קבלן משנה → טיוטת הזמנה. אחרי השמירה, לא זורק
      if (!member.trial) await afterStepMove(member.plantId, ready);
      return ready.length;
    });
  });

export const gilionMates = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<GilionMate[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      // שחרור: ייצור, אדמיניסטרציה (בעלים 16.11) וקדם דפוס (בעלים 17.11)
      requireRole(member, "production", "admin", "prepress");
      const wo = await readWo(member.plantId, woId);
      const sql = await getSql();
      const parentRows = await sql<{ parent_wo_id: string }>`
        select parent_wo_id from wo_parts where child_wo_id = ${wo.id} and plant_id = ${member.plantId} limit 1
      `;
      const parentId = parentRows[0]?.parent_wo_id || (wo.parts.length > 0 ? wo.id : "");
      if (parentId) {
        const rows = await sql<{
          wo_no: string;
          item_code: string;
          description: string;
          details: string;
          lot: string | null;
          qty: number;
          customer: string;
          order_no: string;
          lead: boolean;
        }>`
          select w.wo_no, o.item_code, coalesce(i.description, o.description) as description, o.details, o.lot,
                 w.qty, o.customer, o.order_no, true as lead
          from work_orders w
          join orders o on o.id = w.order_id
          left join items i on i.plant_id = w.plant_id and i.item_code = w.comb_code
          where w.id = ${parentId}
          union all
          select c.wo_no, p.item_code, p.description, o.details, o.lot, p.qty, o.customer, o.order_no, false as lead
          from wo_parts p
          join work_orders c on c.id = p.child_wo_id
          join orders o on o.id = c.order_id
          where p.parent_wo_id = ${parentId}
        `;
        return rows.map((row) => ({
          woNo: row.wo_no,
          itemCode: row.item_code,
          description: row.description,
          details: row.details,
          lot: row.lot ?? "",
          qty: Number(row.qty),
          customer: row.customer,
          orderNo: row.order_no,
          lead: Boolean(row.lead),
        }));
      }
      if (!wo.linked) return [];
      const rows = await sql<{
        wo_no: string;
        item_code: string;
        description: string;
        details: string;
          lot: string | null;
        qty: number;
        customer: string;
        order_no: string;
      }>`
        select w.wo_no, o.item_code, o.description, o.details, o.lot, w.qty, o.customer, o.order_no
        from work_orders w
        join orders o on o.id = w.order_id
        where w.plant_id = ${member.plantId}
          and (w.wo_no = ${wo.linked} or w.linked = ${wo.woNo} or (w.linked = ${wo.linked} and w.linked <> ''))
        order by w.wo_no
      `;
      return rows.map((row) => ({
        woNo: row.wo_no,
        itemCode: row.item_code,
        description: row.description,
        details: row.details,
          lot: row.lot ?? "",
        qty: Number(row.qty),
        customer: row.customer,
        orderNo: row.order_no,
        lead: row.wo_no === wo.linked,
      }));
    });
  });
