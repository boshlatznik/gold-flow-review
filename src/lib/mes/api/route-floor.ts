/**
 * שינוי ניתוב לפקע ברצפה, במסך הניתוב (route.$woId) דרך saveRoute.
 * בעלים 20.11 (1003381): "העובד טעה כל הפקע בשטאנץ. אם אוסיף שלב 4 פויל, המערכת תשאל האם להעביר את כל הפקעות בשלב 4 מהשטאנץ לפויל".
 * בעלים 23.11: "שינוי ניתוב החדש לא נותן להוסיף או להסיר תחנות - צריך לקחת את שינוי הניתוב הישן ולבצע פונקציונליות מעורבת".
 *
 * מה קורה: החלק שאחרי הנעולים (rules/route-lock: מה שעבר, והתחנה הנוכחית אם כבר עבדו בה) מתחלף בסדר החדש — מוסיפים, מסירים ומשנים סדר.
 * • שלב שנשאר שומר את השורה שלו (ריצות, סטאפ, סימוני פיצול/הכפלה, מקום בתור) — rules/route-diff. רק שלב שיצא נמחק.
 * • הפקע עצמה: כשנוסף שלב לפני התחנה שהיא בה (ועוד לא עבדו בה), או שהתחנה שלה יצאה, היא עוברת לשלב הראשון בסדר החדש.
 * • המשפחה (התת־פקעות של המשטחים, והאב כשמתחילים מתת־פקע): מי שעוד לא עברה את החלק שמשתנה, ובאותו ניתוב, מקבלת את אותו שינוי.
 *   מי שנמצאת עכשיו בשלב שמשתנה לפניו: שואלים אם להעביר גם אותה. "לא" — היא נשארת כמו שהיא.
 * • כל פקע שהשתנתה מקבלת תנועת "ניתוב" עם צילום מצב; ביטול שלה מחזיר את הניתוב והתחנה.
 *
 * לא עושה: פקע טיוטה וקומבינציה לפני הפיצול (release.ts, כמו קודם); צד B (פקע משלה); לא משנה משטחים ושלטים שכבר יצאו.
 */
import type { Sql } from "@/lib/db";
import { centerName } from "@/lib/mes/catalog";
import { passes } from "@/lib/mes/rules/rework";
import { diffRoute, staysAt, type RouteDiff } from "@/lib/mes/rules/route-diff";
import { MesError, type Member } from "./core";
import { captureSnap, writeMovement } from "./movements";

export type FloorJob = { woId: string; woNo: string; /** עוברת מתחנה לתחנה (מזהי תחנה) */ from?: string; to?: string; /** למה אי אפשר להעביר אותה */ block?: string };
export type FloorPlan = {
  /** הפקע שבמסך */
  main: FloorJob;
  /** פקעות מהמשפחה שמקבלות את השינוי בלי לזוז */
  ahead: FloorJob[];
  /** פקעות מהמשפחה שנמצאות עכשיו בשלב שמשתנה לפניו: השאלה אם להעביר */
  atStep: FloorJob[];
  /** לא משתנות, ולמה */
  skipped: { woNo: string; why: string }[];
};

type Step = { id: string; seq: number; center_id: string; status: string };
type Job = { id: string; wo_no: string; status: string; qty: number; boxed_here: number; sheet_ups: number };
/** start = מאיפה בניתוב של הפקע מתחיל החלק שמשתנה; tail = הסדר החדש שלו בפקע הזו */
type Prepared = { job: Job; steps: Step[]; start: number; tail: string[]; diff: RouteDiff; move: boolean };

/** טבלאות הספק החיצוני (ext_*) קיימות במסד? (הן מגיעות במיגרציה נפרדת; בלעדיהן אין ניתוב לספק לבדוק) */
async function hasExtTables(sql: Sql): Promise<boolean> {
  const r = await sql<{ n: number }>`select count(*)::int as n from information_schema.tables where table_schema = current_schema() and table_name in ('ext_routes', 'ext_allocations')`;
  return Number(r[0]?.n ?? 0) === 2;
}

/**
 * משטחים־בנים שנחתכו בניתוב לספק חיצוני (ext_allocations.pallet_wo_id שאינו הפקע עצמה): לא חלק מהמשפחה.
 * הם נשארים בשלב של הספק עם ניתוב משלהם, ושינוי ניתוב של האב לא נוגע בהם.
 */
async function extCutChildren(sql: Sql, plantId: string): Promise<string[]> {
  if (!(await hasExtTables(sql))) return [];
  return (
    await sql<{ id: string }>`
      select a.pallet_wo_id as id from ext_allocations a join ext_routes r on r.id = a.route_id
      where a.plant_id = ${plantId} and a.pallet_wo_id is not null and a.pallet_wo_id <> r.wo_id
    `
  ).map((x) => x.id);
}

/** השלבים (מתוך הרשימה) שיש להם ניתוב חי לספק חיצוני: ממתין לניתוב, או יעד שלא הסתיים / בוטל */
async function stepsWithLiveExt(sql: Sql, plantId: string, stepIds: string[]): Promise<string[]> {
  if (!stepIds.length || !(await hasExtTables(sql))) return [];
  return (
    await sql<{ step_id: string }>`
      select r.step_id from ext_routes r
      where r.plant_id = ${plantId} and r.step_id in (select jsonb_array_elements_text(${JSON.stringify(stepIds)}::jsonb))
        and (r.status = 'pending_routing' or (r.status = 'routed' and exists (select 1 from ext_allocations a where a.route_id = r.id and a.plant_id = ${plantId} and a.status not in ('done', 'cancelled'))))
    `
  ).map((x) => x.step_id);
}

/** השלבים (מתוך הרשימה) שיש בהם ריצות — גם סטאפ שנוקה. runs.step_id הוא ON DELETE CASCADE, אז מחיקת שלב מוחקת אותן */
async function stepsWithRuns(sql: Sql, plantId: string, stepIds: string[]): Promise<string[]> {
  if (!stepIds.length) return [];
  return (await sql<{ step_id: string }>`select distinct step_id from runs where plant_id = ${plantId} and step_id in (select jsonb_array_elements_text(${JSON.stringify(stepIds)}::jsonb))`).map((x) => x.step_id);
}

/** הפקע הראשית של המשפחה: עולים במשטחים עד פקע שלא יצאה ממשטח */
async function rootOf(sql: Sql, plantId: string, woId: string): Promise<string> {
  const cut = JSON.stringify(await extCutChildren(sql, plantId));
  let id = woId;
  for (let i = 0; i < 10; i++) {
    const up = (await sql<{ src: string }>`select source_wo_id as src from pallets where dest_wo_id = ${id} and plant_id = ${plantId} and kind = 'split' and ${id} not in (select jsonb_array_elements_text(${cut}::jsonb)) limit 1`)[0];
    if (!up?.src) break;
    id = up.src;
  }
  return id;
}

export async function familyOf(sql: Sql, plantId: string, woId: string): Promise<Job[]> {
  const rootId = await rootOf(sql, plantId, woId);
  const cut = JSON.stringify(await extCutChildren(sql, plantId));
  return sql<Job>`
    with recursive fam(id) as (
      select ${rootId}::text
      union
      select p.dest_wo_id from pallets p join fam on p.source_wo_id = fam.id
      where p.dest_wo_id is not null and p.plant_id = ${plantId} and p.kind = 'split' and p.dest_wo_id not in (select jsonb_array_elements_text(${cut}::jsonb))
    )
    select w.id, w.wo_no, w.status, w.qty, w.boxed_here, w.sheet_ups from work_orders w join fam on fam.id = w.id
    where w.plant_id = ${plantId}
    order by w.created_at, w.wo_no
  `;
}

async function stepsOf(sql: Sql, plantId: string, woId: string): Promise<Step[]> {
  return (await sql<Step>`select id, seq, center_id, status from route_steps where work_order_id in (select w.id from work_orders w where w.id = ${woId} and w.plant_id = ${plantId}) order by seq`).map((s) => ({ ...s, seq: Number(s.seq) }));
}

/** למה אי אפשר להעביר את הפקע מהשלב שהיא בו: עובדים עליה, כבר דווח, תוויות מיכל, משטח שיצא ממנו */
async function moveBlock(sql: Sql, plantId: string, job: Job, steps: Step[], at: number): Promise<string> {
  const step = steps[at]!;
  const name = centerName(step.center_id);
  const runs = (
    await sql<{ open: number; done: number }>`
      select count(*) filter (where finished_at is null)::int as open, count(*) filter (where good_qty > 0 or scrap_qty > 0)::int as done
      from runs where step_id = ${step.id} and plant_id = ${plantId}
    `
  )[0];
  if (Number(runs?.open) > 0) return `עובדים עליה עכשיו ב${name}. קודם עצירה / שחרור מכונה`;
  if (Number(runs?.done) > 0) return `כבר דווחה בה כמות ב${name}`;
  if (Number(job.boxed_here) > 0) return `יש לה תוויות מיכל ב${name}`;
  // משטח שיצא מהתחנה הזו (כשהיא לא הופיעה קודם בניתוב: אז המשטח הוא ממעבר קודם)
  if (!steps.slice(0, at).some((s) => s.center_id === step.center_id)) {
    const out = (await sql<{ n: number }>`select count(*)::int as n from pallets where source_wo_id = ${job.id} and plant_id = ${plantId} and from_center = ${step.center_id}`)[0];
    if (Number(out?.n) > 0) return `כבר יצאו ממנה משטחים ב${name}`;
  }
  return "";
}

const changed = (d: RouteDiff) => d.removed.length > 0 || d.rows.includes(null);

/**
 * מה ישתנה בכל פקע. fixedN = כמה שלבים בראש הניתוב של הפקע שבמסך נעולים; tail = הסדר החדש של מה שאחריהם.
 * זורק כשאי אפשר בפקע שבמסך עצמה (היא צריכה לזוז ואי אפשר להעביר אותה).
 */
export async function planFloor(
  sql: Sql,
  member: Member,
  woId: string,
  fixedN: number,
  tail: string[],
): Promise<{ plan: FloorPlan; prepared: Prepared[]; atStep: Prepared[] }> {
  const all = await familyOf(sql, member.plantId, woId);
  const main = all.find((j) => j.id === woId);
  if (!main) throw new MesError("הפקע לא נמצאה");
  const own = await stepsOf(sql, member.plantId, woId);
  const region = own.slice(fixedN);
  const key = (rows: Step[]) => rows.map((s) => s.center_id).join(">");
  const regionKey = key(region);
  const prepared: Prepared[] = [];
  const atStep: Prepared[] = [];
  const plan: FloorPlan = { main: { woId, woNo: main.wo_no }, ahead: [], atStep: [], skipped: [] };

  // הפקע שבמסך: הנעולים כבר נבדקו (saveRoute). כשהשלב שהיא בו בתוך החלק שמשתנה ולא נשאר ראשון — היא עוברת
  const mainDiff = diffRoute(region.map((s) => ({ id: s.id, centerId: s.center_id })), tail);
  const mainActive = own.findIndex((s) => s.status === "active");
  const mainMoves = mainActive >= fixedN && !staysAt(mainDiff, own[mainActive]!.id);
  // שלב שיוצא עם ריצות (גם סטאפ שנוקה) לא נמחק: המחיקה הייתה מוחקת אותן (cascade). ושלב עם ניתוב חי לספק חיצוני — קודם מבטלים את הניתוב
  const leaving = [...mainDiff.removed, ...(mainMoves ? [own[mainActive]!.id] : [])];
  const nameOf = (id: string) => centerName(own.find((x) => x.id === id)?.center_id ?? "");
  const lostRuns = await stepsWithRuns(sql, member.plantId, mainDiff.removed);
  if (lostRuns.length) throw new MesError(`אי אפשר להסיר את ${lostRuns.map(nameOf).join(", ")} מהפקע ${main.wo_no}: יש בו דיווח או סטאפ שנשמרו (גם סטאפ שנוקה). הם היו נמחקים`);
  const liveExt = await stepsWithLiveExt(sql, member.plantId, leaving);
  if (liveExt.length) throw new MesError(`הפקע ${main.wo_no} נמצאת ב${liveExt.map(nameOf).join(", ")} אצל ספק חיצוני (ממתינה לניתוב או כבר נותבה). קודם מבטלים את הניתוב לספק`);
  if (mainMoves) {
    const block = await moveBlock(sql, member.plantId, main, own, mainActive);
    if (block) throw new MesError(`הפקע ${main.wo_no} צריכה לעבור ל${centerName(tail[0] ?? "")}, ואי אפשר: ${block}`);
    plan.main = { woId, woNo: main.wo_no, from: own[mainActive]!.center_id, to: tail[0] ?? "" };
  }
  prepared.push({ job: main, steps: own, start: fixedN, tail, diff: mainDiff, move: mainMoves });
  // לכל מקום בחלק שמשתנה: איפה הוא בסדר החדש (-1 = יוצא). לתת־פקע שהתחילה באמצע החלק
  const newAt = region.map((r) => mainDiff.rows.indexOf(r.id));
  if (!changed(mainDiff) || !region.length) return { plan, prepared, atStep };

  for (const job of all) {
    if (job.id === woId || job.status === "done" || job.status === "cancelled") continue;
    if (job.status !== "released") {
      plan.skipped.push({ woNo: job.wo_no, why: "לא ברצפה" });
      continue;
    }
    if (Number(job.sheet_ups) > 0) {
      plan.skipped.push({ woNo: job.wo_no, why: "קומבינציה לפני הפיצול" });
      continue;
    }
    const steps = await stepsOf(sql, member.plantId, job.id);
    // תת־פקע העתיקה את המשך הניתוב כשיצאה: מתאימים לפי סוף הניתוב. יצאה באמצע החלק שמשתנה (משטח מתחנה שאחרי הנעולות) —
    // מקבלת את מה שבסדר החדש אחרי השלבים שלפניה: מה שנוסף מיד לפני השלב הראשון שלה נכנס גם אצלה
    let start = steps.length - region.length;
    let mineTail = tail;
    const whole = start >= 0 && key(steps.slice(start)) === regionKey;
    if (!whole && start < 0 && steps.length && key(region.slice(-steps.length)) === key(steps)) {
      const from = region.length - steps.length;
      const before = newAt.slice(0, from).filter((n) => n >= 0);
      mineTail = tail.slice(before.length ? Math.max(...before) + 1 : 0);
      start = 0;
    } else if (!whole) {
      plan.skipped.push({ woNo: job.wo_no, why: "ניתוב אחר: משנים בה בנפרד" });
      continue;
    }
    const mine = steps.slice(start);
    if (mine.some((s) => s.status === "done")) {
      plan.skipped.push({ woNo: job.wo_no, why: "כבר עברה חלק מהשינוי" });
      continue;
    }
    const diff = diffRoute(mine.map((s) => ({ id: s.id, centerId: s.center_id })), mineTail);
    if (!changed(diff)) continue;
    const at = steps.findIndex((s) => s.status === "active");
    if ((await stepsWithRuns(sql, member.plantId, diff.removed)).length) {
      plan.skipped.push({ woNo: job.wo_no, why: "יש דיווח או סטאפ בשלב שיוסר: משנים בה בנפרד" });
      continue;
    }
    const leavingHere = [...diff.removed, ...(at >= start && !staysAt(diff, steps[at]!.id) ? [steps[at]!.id] : [])];
    if ((await stepsWithLiveExt(sql, member.plantId, leavingHere)).length) {
      plan.skipped.push({ woNo: job.wo_no, why: "אצל ספק חיצוני: קודם מבטלים את הניתוב לספק" });
      continue;
    }
    const row: FloorJob = { woId: job.id, woNo: job.wo_no };
    if (at >= start && !staysAt(diff, steps[at]!.id)) {
      // נמצאת עכשיו בשלב שמשתנה לפניו (או שיוצא): השאלה
      const block = await moveBlock(sql, member.plantId, job, steps, at);
      plan.atStep.push({ ...row, from: steps[at]!.center_id, to: mineTail[0] ?? "", ...(block ? { block } : {}) });
      if (!block) atStep.push({ job, steps, start, tail: mineTail, diff, move: true });
      continue;
    }
    // עוד לא הגיעה לחלק שמשתנה, או שהשלב שהיא בו נשאר ראשון (גם כשעובדים עליה): השינוי אחריו
    plan.ahead.push(row);
    prepared.push({ job, steps, start, tail: mineTail, diff, move: false });
  }
  // צד B היא פקע משלה, עם ניתוב משלה
  const sideB = (await sql<{ wo_no: string }>`
    select wo_no from work_orders where plant_id = ${member.plantId} and wo_no = ${`${main.wo_no}D`} and status = 'released'
  `)[0];
  if (sideB) plan.skipped.push({ woNo: sideB.wo_no, why: "צד B: משנים בו בנפרד" });
  return { plan, prepared, atStep };
}

/** כותב את הסדר החדש בפקע אחת. השורות שנשארות לא נמחקות; רק מספרי הסדר זזים. מחזיר את הצילום שלפני, לתנועה */
export async function writeFloor(sql: Sql, plantId: string, p: Prepared) {
  const tail = p.tail;
  const snap = await captureSnap(plantId, p.job.id, sql);
  const base = p.start > 0 ? p.steps[p.start - 1]!.seq : 0;
  const activeId = p.steps.find((s) => s.status === "active")?.id ?? "";
  // רשת ביטחון מתחת לנעילה: לא מוחקים שלב שיש בו ריצות (runs.step_id הוא cascade)
  if ((await stepsWithRuns(sql, plantId, p.diff.removed)).length) throw new MesError(`אי אפשר להסיר שלב עם דיווח או סטאפ בפקע ${p.job.wo_no}`);
  for (const id of p.diff.removed) await sql`delete from route_steps where id = ${id} and work_order_id in (select w.id from work_orders w where w.id = ${p.job.id} and w.plant_id = ${plantId})`;
  // (work_order_id, seq) ייחודי: מזיזים את מה שנשאר הצידה ואז נותנים מספרים לפי הסדר החדש
  await sql`update route_steps set seq = seq + 100000 where work_order_id in (select w.id from work_orders w where w.id = ${p.job.id} and w.plant_id = ${plantId}) and seq > ${base}`;
  const ids: string[] = [];
  for (let j = 0; j < tail.length; j++) {
    const keep = p.diff.rows[j];
    if (keep) {
      await sql`update route_steps set seq = ${base + 1 + j} where id = ${keep} and work_order_id in (select w.id from work_orders w where w.id = ${p.job.id} and w.plant_id = ${plantId})`;
      ids.push(keep);
    } else {
      const id = crypto.randomUUID();
      await sql`
        insert into route_steps (id, work_order_id, seq, center_id, status, rework, split, cut_mult)
        values (${id}, ${p.job.id}, ${base + 1 + j}, ${tail[j]!}, 'pending', false, false, false)
      `;
      ids.push(id);
    }
  }
  // השלב שהיא בו יצא, או שנוסף לפניו: הראשון בסדר החדש פעיל, והשלב שהייתה בו (אם נשאר) חוזר להמתין
  if (p.move && ids[0]) {
    if (activeId && activeId !== ids[0]) await sql`update route_steps set status = 'pending', queue_pos = null where id = ${activeId} and work_order_id in (select w.id from work_orders w where w.id = ${p.job.id} and w.plant_id = ${plantId})`;
    await sql`update route_steps set status = 'active' where id = ${ids[0]} and work_order_id in (select w.id from work_orders w where w.id = ${p.job.id} and w.plant_id = ${plantId})`;
  }
  // מעבר נוסף באותה תחנה (Rework) לפי הסדר החדש
  const now = await stepsOf(sql, plantId, p.job.id);
  const marks = passes(now.map((s) => s.center_id));
  for (let i = 0; i < now.length; i++) await sql`update route_steps set rework = ${marks[i]!.rework} where id = ${now[i]!.id} and work_order_id in (select w.id from work_orders w where w.id = ${p.job.id} and w.plant_id = ${plantId})`;
  return { snap, route: marks.map((m) => (m.rework ? `${centerName(m.centerId)} (מעבר ${m.pass})` : centerName(m.centerId))).join(" ← ") };
}

/** כתיבה בפקעות מהמשפחה, כל אחת עם תנועה משלה */
export async function writeFamily(sql: Sql, member: Member, mainNo: string, rows: Prepared[]) {
  for (const p of rows) {
    const from = p.move ? p.steps.find((s) => s.status === "active")?.center_id ?? "" : "";
    const { snap, route } = await writeFloor(sql, member.plantId, p);
    await writeMovement(
      member.plantId,
      p.job.id,
      member.userId,
      "route",
      (`שינוי ניתוב מפקע ${mainNo}` + (from ? ` · הפקע עברה מ${centerName(from)} ל${centerName(p.tail[0] ?? "")}` : "") + ` · ${route} · ${member.displayName}`).slice(0, 400),
      snap,
      sql,
    );
  }
}
