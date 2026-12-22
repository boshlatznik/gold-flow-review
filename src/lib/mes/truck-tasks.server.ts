/**
 * DISPATCH-V2 — משימות לנהג (the owner 1.12, דרך ה־CTO; טבלה truck_tasks, מיגרציה 0326). הכללים ב־rules/truck-tasks.ts.
 * • משימה נכנסת לסידור כתחנה "task:<id>" (taskNotes, ב־plannedNotes של היום והמשאית). באותו לקוח ובאותה כתובת היא מתחברת לתחנה של המשלוח.
 * • השיבוץ עובר דרך assignTrucks כמו כל תחנה (גרירה, ביטול, סידור נעול).
 * • הנהג מדווח בוצע / לא בוצע עם הערה ותמונה (/api/driver/task).
 */
import type { Sql } from "@/lib/db";
import type { PlanNote } from "@/lib/mes/rules/route-plan";
import { MesError } from "@/lib/mes/api/core";
import { TASK_PREFIX, tasksForDay, type PoolTask, type TaskInput, type TaskReason, type TaskStatus } from "@/lib/mes/rules/truck-tasks";
import type { DeliveryActor } from "@/lib/mes/delivery-actions.server";

type Row = {
  id: string;
  title: string;
  instructions: string;
  customer: string;
  address: string;
  contact: string;
  phone: string;
  lat: number | null;
  lng: number | null;
  minutes: number;
  day: string | null;
  when_customer: string;
  when_area: string;
  assigned_day: string | null;
  device_id: string | null;
  status: TaskStatus;
  result_note: string;
  result_photo: string;
  done_at: string | null;
  done_by: string;
  created_by: string;
  created_at: string;
};

export type TaskView = {
  id: string;
  key: string;
  title: string;
  instructions: string;
  customer: string;
  address: string;
  contact: string;
  phone: string;
  minutes: number;
  day: string | null;
  whenCustomer: string;
  whenArea: string;
  assignedDay: string | null;
  deviceId: string | null;
  status: TaskStatus;
  resultNote: string;
  hasPhoto: boolean;
  doneAt: string | null;
  doneBy: string;
  createdBy: string;
  /** במאגר של היום: למה (ריק = משובצת, לא במאגר) */
  reason: TaskReason | "";
};


const view = (r: Row, reason: TaskReason | ""): TaskView => ({
  id: r.id,
  key: `${TASK_PREFIX}${r.id}`,
  title: r.title,
  instructions: r.instructions,
  customer: r.customer,
  address: r.address,
  contact: r.contact,
  phone: r.phone,
  minutes: Number(r.minutes),
  day: r.day,
  whenCustomer: r.when_customer,
  whenArea: r.when_area,
  assignedDay: r.assigned_day,
  deviceId: r.device_id,
  status: r.status,
  resultNote: r.result_note,
  hasPhoto: Boolean(r.result_photo),
  doneAt: r.done_at,
  doneBy: r.done_by,
  createdBy: r.created_by,
  reason,
});

async function rows(sql: Sql, plantId: string, where: "open" | "day", day = ""): Promise<Row[]> {
  return where === "open"
    ? sql<Row>`select id, title, instructions, customer, address, contact, phone, lat, lng, minutes, day::text as day, when_customer, when_area, assigned_day::text as assigned_day, device_id, status, result_note, result_photo, done_at::text as done_at, done_by, created_by, created_at::text as created_at from truck_tasks where plant_id = ${plantId} and status = 'open' order by created_at`
    : sql<Row>`select id, title, instructions, customer, address, contact, phone, lat, lng, minutes, day::text as day, when_customer, when_area, assigned_day::text as assigned_day, device_id, status, result_note, result_photo, done_at::text as done_at, done_by, created_by, created_at::text as created_at from truck_tasks where plant_id = ${plantId} and assigned_day = ${day}::date order by created_at`;
}

/**
 * המשימות ללוח של יום: מה שבמאגר (פתוחות שהגיע זמנן — יום, לקוח שיש לו תחנה, אזור שיש בו תחנה, או בלי מועד),
 * ומה שכבר משובץ ליום (גם שבוצע או לא בוצע, להצגה בנתיב).
 */
export async function tasksOfDay(sql: Sql, plantId: string, day: string): Promise<TaskView[]> {
  const [open, assigned, places] = await Promise.all([
    rows(sql, plantId, "open"),
    rows(sql, plantId, "day", day),
    sql<{ customer: string; address: string }>`
      select d.customer, d.ship_address as address from truck_assignments a join deliveries d on d.id = a.delivery_id
      where a.plant_id = ${plantId} and a.day = ${day}::date and d.status in ('issued', 'shipped')
      union all
      select o.customer, coalesce(nullif(p.ship_address, ''), '') as address from truck_planned_jobs p join orders o on o.id = p.order_id
      where p.plant_id = ${plantId} and p.day = ${day}::date and p.device_id is not null
    `,
  ]);
  const pool = tasksForDay(
    open.map((r): PoolTask => ({ id: r.id, title: r.title, customer: r.customer, address: r.address, day: r.day, whenCustomer: r.when_customer, whenArea: r.when_area, assignedDay: r.assigned_day, deviceId: r.device_id, status: r.status })),
    day,
    { customers: places.map((p) => p.customer), addresses: places.map((p) => p.address) },
  );
  const byId = new Map(open.map((r) => [r.id, r]));
  const inPool = pool.map((p) => view(byId.get(p.task.id)!, p.reason));
  const poolIds = new Set(inPool.map((t) => t.id));
  return [...inPool, ...assigned.filter((r) => !poolIds.has(r.id)).map((r) => view(r, ""))];
}

/** תחנות של משימות שמשובצות למשאית ביום (פתוחות בלבד), לחישוב הסידור */
export async function taskNotes(sql: Sql, plantId: string, day: string, deviceId: string): Promise<PlanNote[]> {
  const list = await sql<Row>`select id, title, instructions, customer, address, contact, phone, lat, lng, minutes, day::text as day, when_customer, when_area, assigned_day::text as assigned_day, device_id, status, result_note, result_photo, done_at::text as done_at, done_by, created_by, created_at::text as created_at from truck_tasks where plant_id = ${plantId} and assigned_day = ${day}::date and device_id = ${deviceId} and status = 'open' order by created_at`;
  const out: PlanNote[] = [];
  for (const t of list) {
    let lat = t.lat === null ? null : Number(t.lat);
    let lng = t.lng === null ? null : Number(t.lng);
    if ((lat === null || lng === null) && t.address.trim()) {
      const { geocodeAddress } = await import("@/lib/mes/google-route.server");
      const found = await geocodeAddress(t.address).catch(() => null);
      if (found) {
        ({ lat, lng } = found);
        await sql`update truck_tasks set lat = ${lat}, lng = ${lng} where id = ${t.id}`;
      }
    }
    out.push({
      id: `${TASK_PREFIX}${t.id}`,
      docNo: t.title,
      customer: t.customer || t.title,
      address: t.address,
      lat,
      lng,
      quality: "",
      hours: "",
      needsCoord: false,
      coordHours: 0,
      pallets: 0,
      contact: t.contact || undefined,
      phone: t.phone || undefined,
      unloadMinutes: Number(t.minutes),
    });
  }
  return out;
}

export async function createTask(sql: Sql, actor: DeliveryActor, input: TaskInput): Promise<{ id: string }> {
  const id = crypto.randomUUID();
  await sql`
    insert into truck_tasks (id, plant_id, title, instructions, customer, address, contact, phone, minutes, day, when_customer, when_area, created_by)
    values (${id}, ${actor.plantId}, ${input.title}, ${input.instructions}, ${input.customer}, ${input.address}, ${input.contact}, ${input.phone}, ${input.minutes},
            ${input.day}::date, ${input.whenCustomer}, ${input.whenArea}, ${actor.displayName})
  `;
  return { id };
}

/** ביטול משימה פתוחה. משובצת — יוצאת גם מהסידור (התחנה תרד בחישוב הבא) */
export async function cancelTask(sql: Sql, actor: DeliveryActor, id: string): Promise<{ day: string | null; deviceId: string | null }> {
  const row = (await sql<{ status: string; assigned_day: string | null; device_id: string | null }>`
    select status, assigned_day::text as assigned_day, device_id from truck_tasks where id = ${id} and plant_id = ${actor.plantId} for update
  `)[0];
  if (!row) throw new MesError("המשימה לא נמצאה");
  if (row.status !== "open") throw new MesError("המשימה כבר נסגרה");
  await sql`update truck_tasks set status = 'cancelled', done_at = now(), done_by = ${actor.displayName} where id = ${id}`;
  return { day: row.assigned_day, deviceId: row.device_id };
}

/** שיבוץ משימות (מ־assignTrucks): משאית ויום, או "" = חזרה למאגר. מחזיר איפה היו לפני */
export async function placeTasks(sql: Sql, plantId: string, ids: string[], day: string, deviceId: string): Promise<{ day: string; deviceId: string }[]> {
  if (!ids.length) return [];
  const before = await sql<{ id: string; status: string; assigned_day: string | null; device_id: string | null }>`
    select id, status, assigned_day::text as assigned_day, device_id from truck_tasks where plant_id = ${plantId} and id = any(${ids}::text[]) for update
  `;
  if (before.length !== ids.length) throw new MesError("משימה לא נמצאה");
  if (deviceId && before.some((b) => b.status !== "open")) throw new MesError("משימה שכבר נסגרה לא משובצת שוב");
  await sql`
    update truck_tasks set assigned_day = ${deviceId ? day : null}::date, device_id = ${deviceId || null}
    where plant_id = ${plantId} and id = any(${ids}::text[])
  `;
  return before.filter((b) => b.device_id && b.assigned_day && (b.device_id !== deviceId || b.assigned_day !== day)).map((b) => ({ day: b.assigned_day!, deviceId: b.device_id! }));
}

/** תוצאה מהנהג: רק משימה שמשובצת לו, פתוחה. תמונה (אופציונלית) נשמרת כמו צילום מסירה */
export async function taskResult(sql: Sql, device: { id: string; plant_id: string; name: string }, id: string, result: { status: "done" | "failed"; note: string }, photoRef: string): Promise<{ ok: boolean; reason?: string }> {
  const row = (await sql<{ status: string; device_id: string | null }>`select status, device_id from truck_tasks where id = ${id} and plant_id = ${device.plant_id} for update`)[0];
  if (!row || row.device_id !== device.id) return { ok: false, reason: "not_found" };
  if (row.status !== "open") return { ok: true, reason: "already" };
  await sql`
    update truck_tasks set status = ${result.status}, result_note = ${result.note}, result_photo = ${photoRef}, done_at = now(), done_by = ${device.name}
    where id = ${id}
  `;
  return { ok: true };
}
