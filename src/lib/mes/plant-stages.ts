/**
 * טעינת שלבי הייצור של מפעל מהטבלה plant_stages (צד שרת).
 * מפעל בלי שלבים (נפתח עכשיו) מקבל את השלבים המובנים. כל טעינה רושמת את השמות ב־catalog,
 * כך ש־centerName / isCenterId בשרת מכירים גם שלבים שנוספו.
 */
import { getSql, type Sql } from "@/lib/db";
import { builtinKind, BUILTIN_CENTERS, isStageKind, registerStageNames, type Center, type StageKind } from "@/lib/mes/catalog";

export type StageRow = Center & { kind: StageKind; active: boolean; builtin: boolean; position: number };

type Raw = { id: string; name: string; col: number; position: number; active: boolean; builtin: boolean; box_labels: boolean; outsource: boolean; kind: string };

/** עמודת outsource (migration 0300) / kind (0353) עוד לא קיימת במסד — השלבים נטענים בלעדיה (בטוח לפני ההעלאה) */
let noOutsourceColumn = false;
let noKindColumn = false;

const missingColumn = (e: unknown, column: string) => (e as { code?: string })?.code === "42703" || new RegExp(`column .*${column}.* does not exist`, "i").test(String((e as Error)?.message));

/** הסוג שנשמר, או (kind = '' / עמודה חסרה / ערך לא מוכר) הסוג של השלב המובנה עם המזהה הזה */
export function resolveKind(id: string, stored: string | null | undefined): StageKind {
  return isStageKind(stored) ? stored : builtinKind(id);
}

async function readStages(plantId: string): Promise<Raw[]> {
  const sql = await getSql();
  if (!noKindColumn) {
    try {
      return await sql<Raw>`
        select id, name, col, position, active, builtin, box_labels, outsource, kind
        from plant_stages where plant_id = ${plantId}
        order by col, position, created_at
      `;
    } catch (e) {
      if (missingColumn(e, "kind")) noKindColumn = true;
      else if (missingColumn(e, "outsource")) noOutsourceColumn = noKindColumn = true;
      else throw e;
    }
  }
  if (!noOutsourceColumn) {
    try {
      return (
        await sql<Omit<Raw, "kind">>`
          select id, name, col, position, active, builtin, box_labels, outsource
          from plant_stages where plant_id = ${plantId}
          order by col, position, created_at
        `
      ).map((r) => ({ ...r, kind: "" }));
    } catch (e) {
      if (!missingColumn(e, "outsource")) throw e;
      noOutsourceColumn = true;
    }
  }
  return (
    await sql<Omit<Raw, "outsource" | "kind">>`
      select id, name, col, position, active, builtin, box_labels
      from plant_stages where plant_id = ${plantId}
      order by col, position, created_at
    `
  ).map((r) => ({ ...r, outsource: false, kind: "" }));
}

/**
 * הסוג של כל שלב במפעל (id → kind), בשאילתה אחת, בתוך טרנזקציה אם מועבר tx. מפעל בלי שורות (נפתח עכשיו) או לפני migration 0353:
 * הסוג של השלבים המובנים. זה מה ששערי השרת (שטאנץ, בלי SETUP, אריזה, ממתין למשלוח) שואלים — לא את המזהה.
 */
export async function stageKinds(plantId: string, tx?: Sql): Promise<Map<string, StageKind>> {
  const sql = tx ?? (await getSql());
  const out = new Map<string, StageKind>();
  let rows: { id: string; kind: string }[] = [];
  if (!noKindColumn) {
    try {
      rows = await sql<{ id: string; kind: string }>`select id, kind from plant_stages where plant_id = ${plantId}`;
    } catch (e) {
      if (!missingColumn(e, "kind")) throw e;
      noKindColumn = true;
    }
  }
  if (noKindColumn) rows = (await sql<{ id: string }>`select id from plant_stages where plant_id = ${plantId}`).map((r) => ({ id: r.id, kind: "" }));
  if (rows.length === 0) for (const c of BUILTIN_CENTERS) out.set(c.id, c.kind ?? builtinKind(c.id));
  for (const r of rows) out.set(r.id, resolveKind(r.id, r.kind));
  return out;
}

/** הסוג של שלב אחד במפעל. שלב שאינו ברשימה (נמחק / מזהה ישן): לפי המזהה המובנה */
export async function kindOfStage(plantId: string, centerId: string, tx?: Sql): Promise<StageKind> {
  return (await stageKinds(plantId, tx)).get(centerId) ?? builtinKind(centerId);
}

/** פונקציה סינכרונית id → סוג לפי המפעל (לכללים טהורים כמו sideBRoute שמקבלים אותה), אחרי טעינה אחת */
export async function kindResolver(plantId: string, tx?: Sql): Promise<(id: string) => StageKind> {
  const kinds = await stageKinds(plantId, tx);
  return (id) => kinds.get(id) ?? builtinKind(id);
}

/** מזהי השלבים במפעל מסוג מסוים (כולל שהוסרו מהרשימה: היסטוריה ופקעות פתוחות עדיין מצביעות עליהם) */
export async function centersOfKind(plantId: string, kind: StageKind, tx?: Sql): Promise<string[]> {
  return [...(await stageKinds(plantId, tx))].filter(([, k]) => k === kind).map(([id]) => id);
}

/** כל השלבים של המפעל (גם שהוסרו), בסדר העמודות */
export async function plantStages(plantId: string): Promise<StageRow[]> {
  let rows = await readStages(plantId);
  if (rows.length === 0) {
    const sql = await getSql();
    const seed = BUILTIN_CENTERS.map((c, index) => ({
      id: c.id,
      name: c.name,
      col: c.column,
      position: index,
      box_labels: Boolean(c.boxLabels),
      kind: c.kind ?? builtinKind(c.id),
    }));
    const seedRows = async () =>
      noKindColumn
        ? sql`
            insert into plant_stages (plant_id, id, name, col, position, builtin, box_labels)
            select ${plantId}, x.id, x.name, x.col, x.position, true, x.box_labels
            from jsonb_to_recordset(${JSON.stringify(seed)}::jsonb) as x(id text, name text, col int, position int, box_labels boolean, kind text)
            on conflict (plant_id, id) do nothing
          `
        : sql`
            insert into plant_stages (plant_id, id, name, col, position, builtin, box_labels, kind)
            select ${plantId}, x.id, x.name, x.col, x.position, true, x.box_labels, x.kind
            from jsonb_to_recordset(${JSON.stringify(seed)}::jsonb) as x(id text, name text, col int, position int, box_labels boolean, kind text)
            on conflict (plant_id, id) do nothing
          `;
    try {
      await seedRows();
    } catch (e) {
      if (noKindColumn || !missingColumn(e, "kind")) throw e;
      noKindColumn = true;
      await seedRows();
    }
    rows = await readStages(plantId);
  }
  registerStageNames(rows);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    column: (Math.min(2, Math.max(0, Number(r.col))) as 0 | 1 | 2),
    kind: resolveKind(r.id, r.kind),
    boxLabels: Boolean(r.box_labels),
    outsource: Boolean(r.outsource),
    position: Number(r.position),
    active: Boolean(r.active),
    builtin: Boolean(r.builtin),
  }));
}

/** השלבים הפעילים בלבד, בצורת Center (לפרופיל ולמסכים) */
export function activeCenters(rows: StageRow[]): Center[] {
  return rows.filter((r) => r.active).map((r) => ({ id: r.id, name: r.name, column: r.column, kind: r.kind, boxLabels: r.boxLabels }));
}

/**
 * מסלול פקע מהצעת מחיר: רק שלבים פעילים במפעל (תחנה שהוסרה או שלא קיימת לא נכנסת למסלול).
 * נייר, קדם דפוס ומשלוח — כמו תמיד (workRoute / endAtShip).
 */
export async function activeRoute(plantId: string, route: string[], tx?: Awaited<ReturnType<typeof getSql>>): Promise<string[]> {
  // בתוך טרנזקציה — אותו חיבור (חיבור נוסף היה ממתין לה). קריאה בלבד: מפעל בלי שלבים — המובנים
  const sql = tx ?? (await getSql());
  const rows = await sql<{ id: string; active: boolean }>`select id, active from plant_stages where plant_id = ${plantId}`;
  const active = new Set(rows.length ? rows.filter((row) => row.active).map((row) => row.id) : BUILTIN_CENTERS.map((center) => center.id));
  // תחנות אינפורמטיביות, קדם־דפוס וממתין למשלוח (לפי הסוג) נשארות במסלול גם כשאינן ברשימה הפעילה — כמו תמיד
  const kinds = await stageKinds(plantId, tx);
  const keepKinds = new Set<StageKind>(["info", "prepress", "ship"]);
  return route.filter((id) => keepKinds.has(kinds.get(id) ?? builtinKind(id)) || active.has(id));
}
