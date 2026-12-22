/**
 * ניהול שלבי הייצור (מסך ניהול → שלבים). הכל שמור למנהל.
 *
 * • listStageSetup: כל השלבים עם המכונות שלהם, כמה פקעות בתור, כמה בעבודה עכשיו, מדפסת ברירת מחדל.
 * • createStage / updateStage: שלב חדש, שינוי שם, עמודה במסך הניתוב, תוויות מיכל.
 * • reorderStages: סדר השלבים (ובאיזו עמודה כל אחד).
 * • setStageActive: הסרה מהרשימה והחזרה. נחסם אם יש בשלב פקעות פתוחות או מכונות פעילות, עם הסבר מדויק.
 *   'ממתין למשלוח' לא ניתן להסרה: כל פקע נגמרת בו.
 * • deleteStage: מחיקה לגמרי, רק לשלב שנוסף ומעולם לא היה בשימוש. אחרת מסירים מהרשימה וההיסטוריה נשמרת.
 *
 * לא עושה: לא משנה ניתוב של פקעות קיימות.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { isStageKind, SHIP_STAGE, type StageKind } from "@/lib/mes/catalog";
import { plantStages, type StageRow } from "@/lib/mes/plant-stages";
import { agentOnlineInterval } from "@/lib/mes/rules/agent-wait";
import { MesError, obj, requireManager, requireMember, requireRole, settle, str } from "./core";
import type { Result } from "./core";

/** printerId, labelPrinterId: המדפסת שנבחרה למכונה עצמה. ריק: כמו השלב */
/** partnerId: המכונה היא ספק חיצוני (בעלים 10.11) — משטח שיצא ממנה "אצל הספק", והספק מוציא עליו תעודה. "" = מכונה במפעל */
export type StageMachine = { id: string; name: string; active: boolean; running: boolean; printerId: string; labelPrinterId: string; partnerId: string };

export type StageCard = StageRow & {
  machines: StageMachine[];
  /** פקעות שהשלב הזה פעיל או ממתין בהן */
  queue: number;
  /** דיווחים פתוחים (סטאפ/ריצה) עכשיו */
  running: number;
  /** כמה פקעות עברו אי פעם בשלב (שלב בשימוש לא נמחק, רק מוסר) */
  history: number;
  /** מדפסת השילוט (שלט משטח / A4) ומדפסת המדבקות (תווית מיכל) של התחנה */
  printerId: string;
  labelPrinterId: string;
};

export type StageSetup = { stages: StageCard[]; printers: { id: string; name: string }[]; suppliers: { id: string; name: string }[] };

/**
 * הגדרת השלבים והמכונות — לבעלים (משתמש, 16.10.2026: "ניהול שלבים ומדפסות — רק לבעלים"),
 * וגם למנהל קדם דפוס (בעלים 2.11.2026: "מנהל קדם דפוס יראה גם את שלבים"). המדפסות עצמן נשארות לבעלים
 */
async function managerOf(userId: string) {
  const member = await requireMember(userId);
  requireManager(member);
  requireRole(member, "owner", "prepress");
  return member;
}

function cleanName(v: unknown): string {
  return str(v, 40).replace(/\s+/g, " ").trim();
}

/**
 * סוג התחנה (kind): ממתין למשלוח נעול — הסוג ship שייך רק לשלב המובנה (המזהה שלו נשמר בניתוב של כל פקע ובשאילתות), לא משנים אותו ולא נותנים אותו לשלב אחר.
 * שאר הסוגים חופשיים. ריק — לא משנים.
 */
export function checkKind(stage: { id: string; kind: StageKind } | null, wanted: StageKind | null): StageKind | null {
  if (wanted === null) return null;
  if (stage?.id === SHIP_STAGE) {
    if (wanted !== "ship") throw new MesError("ממתין למשלוח הוא שלב נעול: אי אפשר לשנות לו סוג");
    return null;
  }
  if (wanted === "ship") throw new MesError("הסוג \"ממתין למשלוח\" שייך רק לשלב המובנה, ואי אפשר לתת אותו לשלב אחר");
  return stage && stage.kind === wanted ? null : wanted;
}

function asKind(v: unknown): StageKind | null {
  return isStageKind(v) ? v : null;
}

function asColumn(v: unknown): 0 | 1 | 2 | null {
  const n = Number(v);
  return n === 0 || n === 1 || n === 2 ? n : null;
}

async function stageOf(plantId: string, id: string): Promise<StageRow> {
  const stage = (await plantStages(plantId)).find((s) => s.id === id);
  if (!stage) throw new MesError("השלב לא נמצא");
  return stage;
}

async function assertNameFree(plantId: string, name: string, exceptId = "") {
  if (name.length < 2) throw new MesError("שם השלב צריך לפחות 2 תווים");
  const taken = (await plantStages(plantId)).find((s) => s.id !== exceptId && s.name.trim() === name);
  if (taken) throw new MesError(`כבר יש שלב בשם "${name}"${taken.active ? "" : " (הוסר מהרשימה — אפשר להחזיר אותו)"}`);
}

export const listStageSetup = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<StageSetup>> => {
    return settle(async () => {
      const member = await managerOf(context.userId);
      const sql = await getSql();
      const stages = await plantStages(member.plantId);
      const machines = await sql<{ id: string; name: string; center_id: string; active: boolean; running: boolean; partner_id: string }>`
        select m.id, m.name, m.center_id, m.active, m.partner_id,
               exists (select 1 from runs r where r.machine_id = m.id and r.phase in ('setup', 'run')) as running
        from machines m where m.plant_id = ${member.plantId}
        order by m.active desc, m.name
      `;
      const queue = await sql<{ center_id: string; n: number }>`
        select s.center_id, count(distinct w.id)::int as n
        from route_steps s join work_orders w on w.id = s.work_order_id
        where w.plant_id = ${member.plantId} and w.status <> 'done' and s.status in ('active', 'pending')
        group by s.center_id
      `;
      const running = await sql<{ center_id: string; n: number }>`
        select s.center_id, count(*)::int as n
        from runs r join route_steps s on s.id = r.step_id
        where r.plant_id = ${member.plantId} and r.phase in ('setup', 'run')
        group by s.center_id
      `;
      const history = await sql<{ center_id: string; n: number }>`
        select s.center_id, count(distinct s.work_order_id)::int as n
        from route_steps s join work_orders w on w.id = s.work_order_id
        where w.plant_id = ${member.plantId}
        group by s.center_id
      `;
      const defaults = await sql<{ center_id: string; printer_id: string; kind: string }>`
        select center_id, printer_id, kind from station_printers where plant_id = ${member.plantId}
      `;
      const ownPrinters = await sql<{ machine_id: string; printer_id: string; kind: string }>`
        select machine_id, printer_id, kind from machine_printers where plant_id = ${member.plantId}
      `;
      const printers = await sql<{ id: string; name: string }>`
        select p.id,
          case when p.partner_id <> '' then
            coalesce(part.name, '') || ' · ' || p.name ||
            case when coalesce(a.last_seen > now() - ${agentOnlineInterval(new Date())}::interval, false) then ' · מחובר' else ' · לא מחובר' end
          else p.name end as name
        from printers p
        left join partners part on part.id = p.partner_id
        left join print_agents a on a.id = p.agent_id and p.partner_id <> ''
        where p.plant_id = ${member.plantId} and p.active = true
        order by (p.partner_id = '') desc, p.name
      `;
      const count = (rows: { center_id: string; n: number }[], id: string) => Number(rows.find((r) => r.center_id === id)?.n ?? 0);
      return {
        stages: stages.map((stage) => ({
          ...stage,
          machines: machines
            .filter((m) => m.center_id === stage.id)
            .map((m) => ({
              id: m.id,
              name: m.name,
              active: Boolean(m.active),
              running: Boolean(m.running),
              printerId: ownPrinters.find((p) => p.machine_id === m.id && p.kind === "sign")?.printer_id ?? "",
              labelPrinterId: ownPrinters.find((p) => p.machine_id === m.id && p.kind === "label")?.printer_id ?? "",
              partnerId: m.partner_id ?? "",
            })),
          queue: count(queue, stage.id),
          running: count(running, stage.id),
          history: count(history, stage.id),
          printerId: defaults.find((d) => d.center_id === stage.id && d.kind !== "label")?.printer_id ?? "",
          labelPrinterId: defaults.find((d) => d.center_id === stage.id && d.kind === "label")?.printer_id ?? "",
        })),
        printers,
        suppliers: await sql<{ id: string; name: string }>`
          select id, name from partners where plant_id = ${member.plantId} and role in ('supplier', 'both') order by name
        `,
      };
    });
  });

/** המכונה היא ספק חיצוני (בעלים 10.11). "" — מכונה במפעל */
export const setMachinePartner = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { machineId: str(o.machineId, 80), partnerId: str(o.partnerId, 80) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await managerOf(context.userId);
      const sql = await getSql();
      if (data.partnerId) {
        const ok = (await sql<{ id: string }>`select id from partners where id = ${data.partnerId} and plant_id = ${member.plantId} and role in ('supplier', 'both')`)[0];
        if (!ok) throw new MesError("הספק לא נמצא (ניהול ← ספקים ולקוחות)");
      }
      const done = await sql<{ id: string }>`update machines set partner_id = ${data.partnerId} where id = ${data.machineId} and plant_id = ${member.plantId} returning id`;
      if (!done[0]) throw new MesError("המכונה לא נמצאה");
      return true;
    });
  });

export const createStage = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { name: cleanName(o.name), column: asColumn(o.column) ?? 0, boxLabels: o.boxLabels === true, kind: asKind(o.kind) ?? ("production" as StageKind) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string }>> => {
    return settle(async () => {
      const member = await managerOf(context.userId);
      await assertNameFree(member.plantId, data.name);
      checkKind(null, data.kind);
      const sql = await getSql();
      const id = `s-${crypto.randomUUID().slice(0, 8)}`;
      await sql`
        insert into plant_stages (plant_id, id, name, col, position, builtin, box_labels, kind)
        values (
          ${member.plantId}, ${id}, ${data.name}, ${data.column},
          (select coalesce(max(position), -1) + 1 from plant_stages where plant_id = ${member.plantId} and col = ${data.column}),
          false, ${data.boxLabels}, ${data.kind}
        )
      `;
      return { id };
    });
  });

export const updateStage = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      id: str(o.id, 40),
      name: o.name === undefined ? null : cleanName(o.name),
      column: o.column === undefined ? null : asColumn(o.column),
      boxLabels: o.boxLabels === true ? true : o.boxLabels === false ? false : null,
      outsource: o.outsource === true ? true : o.outsource === false ? false : null,
      kind: asKind(o.kind),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await managerOf(context.userId);
      const stage = await stageOf(member.plantId, data.id);
      const sql = await getSql();
      if (data.name !== null && data.name !== stage.name) {
        await assertNameFree(member.plantId, data.name, stage.id);
        await sql`update plant_stages set name = ${data.name} where plant_id = ${member.plantId} and id = ${stage.id}`;
      }
      if (data.column !== null && data.column !== stage.column) {
        await sql`
          update plant_stages set col = ${data.column},
            position = (select coalesce(max(position), -1) + 1 from plant_stages where plant_id = ${member.plantId} and col = ${data.column})
          where plant_id = ${member.plantId} and id = ${stage.id}
        `;
      }
      if (data.boxLabels !== null) {
        await sql`update plant_stages set box_labels = ${data.boxLabels} where plant_id = ${member.plantId} and id = ${stage.id}`;
      }
      const kind = checkKind(stage, data.kind);
      if (kind !== null) await sql`update plant_stages set kind = ${kind} where plant_id = ${member.plantId} and id = ${stage.id}`;
      // ספק חיצוני (ext_routes): שלב מסומן מנתב עבודה לספק / למפעל. לא ל"ממתין למשלוח" המובנה
      if (data.outsource !== null) {
        if (data.outsource && stage.id === SHIP_STAGE) throw new MesError("אי אפשר לסמן את ממתין למשלוח כשלב ספק חיצוני");
        await sql`update plant_stages set outsource = ${data.outsource} where plant_id = ${member.plantId} and id = ${stage.id}`;
      }
      return true;
    });
  });

/** הסדר החדש: רשימת שלבים עם עמודה. כל שלב שלא נשלח שומר על מקומו אחרי השלבים שנשלחו. */
export const reorderStages = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const order = Array.isArray(o.order)
      ? o.order.map((item) => {
          const row = obj(item);
          return { id: str(row.id, 40), column: asColumn(row.column) };
        })
      : [];
    return { order: order.filter((row): row is { id: string; column: 0 | 1 | 2 } => Boolean(row.id) && row.column !== null).slice(0, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await managerOf(context.userId);
      const known = new Set((await plantStages(member.plantId)).map((s) => s.id));
      if (data.order.some((row) => !known.has(row.id))) throw new MesError("אחד השלבים לא נמצא. רעננו את המסך");
      if (new Set(data.order.map((r) => r.id)).size !== data.order.length) throw new MesError("שלב מופיע פעמיים בסדר");
      const positions: Record<number, number> = { 0: 0, 1: 0, 2: 0 };
      const rows = data.order.map((row) => ({ id: row.id, col: row.column, position: positions[row.column]++ }));
      const sql = await getSql();
      // פקודה אחת: כל הסדר מתעדכן יחד או בכלל לא
      await sql`
        update plant_stages p set col = x.col, position = x.position
        from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as x(id text, col int, position int)
        where p.plant_id = ${member.plantId} and p.id = x.id
      `;
      return true;
    });
  });

export const setStageActive = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 40), active: o.active === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await managerOf(context.userId);
      const stage = await stageOf(member.plantId, data.id);
      const sql = await getSql();
      if (!data.active) {
        if (stage.id === SHIP_STAGE || stage.kind === "ship") throw new MesError(`"${stage.name}" הוא שלב חובה: כל פקע נגמרת בו. אפשר לשנות לו שם, לא להסיר`);
        const open = await sql<{ wo_no: string }>`
          select distinct w.wo_no from route_steps s join work_orders w on w.id = s.work_order_id
          where w.plant_id = ${member.plantId} and w.status <> 'done' and s.center_id = ${stage.id} and s.status in ('active', 'pending')
          order by w.wo_no limit 6
        `;
        if (open.length) {
          const list = open.slice(0, 5).map((r) => r.wo_no).join(", ");
          throw new MesError(
            `לא ניתן להסיר את "${stage.name}" — יש בו פקעות פתוחות (${list}${open.length > 5 ? "…" : ""}). מסיימים אותן או מנתבים מחדש, ואז מסירים`,
          );
        }
        const machines = await sql<{ name: string }>`
          select name from machines where plant_id = ${member.plantId} and center_id = ${stage.id} and active = true order by name
        `;
        if (machines.length) {
          throw new MesError(
            `לא ניתן להסיר את "${stage.name}" — יש בו ${machines.length === 1 ? "מכונה פעילה" : `${machines.length} מכונות פעילות`} (${machines.map((m) => m.name).join(", ")}). מעבירים אותן לשלב אחר או משביתים, ואז מסירים`,
          );
        }
        await sql`delete from station_printers where plant_id = ${member.plantId} and center_id = ${stage.id}`;
      }
      await sql`update plant_stages set active = ${data.active} where plant_id = ${member.plantId} and id = ${stage.id}`;
      return true;
    });
  });

export const deleteStage = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 40))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await managerOf(context.userId);
      const stage = await stageOf(member.plantId, id);
      if (stage.builtin) throw new MesError(`"${stage.name}" הוא שלב מובנה. אפשר להסיר אותו מהרשימה, לא למחוק`);
      const sql = await getSql();
      const used = await sql<{ steps: number; machines: number }>`
        select
          (select count(*)::int from route_steps s join work_orders w on w.id = s.work_order_id
            where w.plant_id = ${member.plantId} and s.center_id = ${stage.id}) as steps,
          (select count(*)::int from machines m where m.plant_id = ${member.plantId} and m.center_id = ${stage.id}) as machines
      `;
      const steps = Number(used[0]?.steps ?? 0);
      const machines = Number(used[0]?.machines ?? 0);
      if (steps || machines) {
        throw new MesError(
          `לא ניתן למחוק את "${stage.name}" — ${steps ? `${steps} פקעות עברו בו` : `יש בו ${machines} מכונות`}, וההיסטוריה נשמרת. אפשר להסיר אותו מהרשימה`,
        );
      }
      await sql`delete from station_printers where plant_id = ${member.plantId} and center_id = ${stage.id}`;
      await sql`delete from plant_stages where plant_id = ${member.plantId} and id = ${stage.id} and builtin = false`;
      return true;
    });
  });
