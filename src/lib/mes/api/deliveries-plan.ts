/**
 * מודול המשלוחים, שלב 2 (בעלים 17.11: "תבנה את שלב 2"). כל פעולה כאן — אותה פעולה מהמסך ומהבוט (/api/bot), ונרשמת ביומן:
 * נגרר ושם נהג ליום, הערה לתחנה, "הועמס" לכל משטח, קיבולת משאית, שדות אספקה בכרטיס (הבוט: רק שדה ריק, שינוי = הצעה),
 * החלטה על הצעה (אדם בלבד), תלונת לקוח, טלפון לסוכן, ובדיקת היתכנות לסידור.
 */
import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import type { DeliveryActor } from "@/lib/mes/delivery-actions.server";
import { israelYmd } from "@/lib/mes/rules/dates";
import type { PlanStop } from "@/lib/mes/rules/route-plan";
import { MesError, obj, requireManager, requireMember, settle, str, type Result } from "./core";
// .server modules load inside the handlers, never at the top (TanStack Start import protection, CTO review on #84)
const deliveryActionsServer = () => import("@/lib/mes/delivery-actions.server");

const ymd = (v: unknown) => {
  const s = str(v, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : israelYmd();
};
const list = (v: unknown, max = 200, len = 80) => (Array.isArray(v) ? [...new Set(v.map((x) => str(x, len)).filter(Boolean))].slice(0, max) : []);

async function truckOf(plantId: string, deviceId: string) {
  const sql = await getSql();
  const t = (await sql<{ id: string; name: string; capacity_pallets: number; trailer_pallets: number }>`
    select id, name, capacity_pallets, trailer_pallets from driver_devices where id = ${deviceId} and plant_id = ${plantId} and revoked_at is null
  `)[0];
  if (!t) throw new MesError("המשאית לא נמצאה");
  return t;
}

/** שורת הסידור של המשאית ביום, נוצרת אם עוד אין (בלי תחנות) */
async function ensurePlanRow(plantId: string, deviceId: string, day: string, tx?: Sql) {
  const sql = tx ?? (await getSql());
  await sql`insert into truck_day_plans (plant_id, device_id, day) values (${plantId}, ${deviceId}, ${day}::date) on conflict (device_id, day) do nothing`;
}

async function logix() {
  return import("@/lib/mes/logix.server");
}

// ───────────── נגרר ─────────────

export const setTrailerInput = (raw: unknown) => {
  const o = obj(raw);
  return { day: ymd(o.day), deviceId: str(o.deviceId, 80), on: o.on === true, reason: str(o.reason, 200) };
};
export const setTrailerCore = createServerOnlyFn(async (m: DeliveryActor, d: ReturnType<typeof setTrailerInput>): Promise<boolean> => {
  const t = await truckOf(m.plantId, d.deviceId);
  if (d.on && !Number(t.trailer_pallets)) throw new MesError(`ל${t.name} אין נגרר`);
  const [lx, da] = await Promise.all([logix(), deliveryActionsServer()]);
  // LOGIX שלב 4: סידור שהנהג קיבל — סיבה ביומן, או חסימה (מתג logix_blocks; הבוט נחסם). LOGIX-1: הבדיקה והכתיבה בטרנזקציה אחת
  return withTransaction(async (sql) => {
    await lx.guardLockedChange(sql, m, "setTrailer", [{ day: d.day, deviceId: d.deviceId }], d.reason);
    await ensurePlanRow(m.plantId, d.deviceId, d.day, sql);
    await sql`
      update truck_day_plans set trailer = ${d.on},
        stale = stale or jsonb_array_length(stops) > 0, status = case when jsonb_array_length(stops) > 0 then 'draft' else status end,
        approved_at = case when jsonb_array_length(stops) > 0 then null else approved_at end
      where device_id = ${d.deviceId} and day = ${d.day}::date and plant_id = ${m.plantId}
    `;
    await da.logUserAction(sql, m, "setTrailer", d);
    return true;
  });
});
export const setTrailer = createServerFn({ method: "POST" })
  .validator(setTrailerInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return setTrailerCore(member, data);
    });
  });

// ───────────── נהג ליום ─────────────

export const setDriverNameInput = (raw: unknown) => {
  const o = obj(raw);
  return { day: ymd(o.day), deviceId: str(o.deviceId, 80), name: str(o.name, 60) };
};
export const setDriverNameCore = createServerOnlyFn(async (m: DeliveryActor, d: ReturnType<typeof setDriverNameInput>): Promise<boolean> => {
  await truckOf(m.plantId, d.deviceId);
  await ensurePlanRow(m.plantId, d.deviceId, d.day);
  const sql = await getSql();
  await sql`update truck_day_plans set driver_name = ${d.name} where device_id = ${d.deviceId} and plant_id = ${m.plantId} and day = ${d.day}::date`;
  await (await deliveryActionsServer()).logUserAction(sql, m, "setDriverName", d);
  return true;
});
export const setDriverName = createServerFn({ method: "POST" })
  .validator(setDriverNameInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return setDriverNameCore(member, data);
    });
  });

// ───────────── הערה לתחנה ─────────────

export const setStopNoteInput = (raw: unknown) => {
  const o = obj(raw);
  return { day: ymd(o.day), deviceId: str(o.deviceId, 80), key: str(o.key, 500), text: str(o.text, 300) };
};
/** הערה לנהג בתחנה מסוימת. הנהג רואה אותה בתחנה, עם הערות התעודה */
export const setStopNoteCore = createServerOnlyFn(async (m: DeliveryActor, d: ReturnType<typeof setStopNoteInput>): Promise<boolean> => {
  const sql = await getSql();
  const plan = (await sql<{ stops: PlanStop[] }>`select stops from truck_day_plans where plant_id = ${m.plantId} and device_id = ${d.deviceId} and day = ${d.day}::date`)[0];
  if (!plan || !plan.stops.some((s) => s.key === d.key)) throw new MesError("התחנה לא בסידור של המשאית ביום הזה");
  if (d.text) await sql`update truck_day_plans set stop_notes = stop_notes || jsonb_build_object(${d.key}::text, ${d.text}::text) where plant_id = ${m.plantId} and device_id = ${d.deviceId} and day = ${d.day}::date`;
  else await sql`update truck_day_plans set stop_notes = stop_notes - ${d.key}::text where plant_id = ${m.plantId} and device_id = ${d.deviceId} and day = ${d.day}::date`;
  await (await deliveryActionsServer()).logUserAction(sql, m, "setStopNote", d);
  return true;
});
export const setStopNote = createServerFn({ method: "POST" })
  .validator(setStopNoteInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return setStopNoteCore(member, data);
    });
  });

// ───────────── הועמס ─────────────

export const setLoadedInput = (raw: unknown) => {
  const o = obj(raw);
  return { day: ymd(o.day), deviceId: str(o.deviceId, 80), pallets: list(o.pallets, 200, 40), stopKey: str(o.stopKey, 500), loaded: o.loaded !== false };
};
/** "הועמס" למשטחים (לפי מספר משטח), או לכל המשטחים של תחנה. loaded:false מבטל */
export const setLoadedCore = createServerOnlyFn(async (m: DeliveryActor, d: ReturnType<typeof setLoadedInput>): Promise<{ changed: number }> => {
  await truckOf(m.plantId, d.deviceId);
  const sql = await getSql();
  let woIds: string[] = [];
  if (d.pallets.length) {
    woIds = (await sql<{ id: string }>`select id from work_orders where plant_id = ${m.plantId} and wo_no = any(${d.pallets}::text[])`).map((r) => r.id);
    if (woIds.length !== d.pallets.length) throw new MesError("חלק ממספרי המשטחים לא נמצאו");
  } else if (d.stopKey) {
    const plan = (await sql<{ stops: PlanStop[] }>`select stops from truck_day_plans where plant_id = ${m.plantId} and device_id = ${d.deviceId} and day = ${d.day}::date`)[0];
    const stop = plan?.stops.find((s) => s.key === d.stopKey);
    if (!stop) throw new MesError("התחנה לא בסידור");
    const notes = stop.noteIds.filter((id) => !/^(order|ext|task):/.test(id));
    if (notes.length) woIds = (await sql<{ wo_id: string }>`select wo_id from delivery_pallets where delivery_id = any(${notes}::text[])`).map((r) => r.wo_id);
    if (!woIds.length) throw new MesError("לתחנה אין משטחים רשומים בתעודה");
  } else throw new MesError("שולחים מספרי משטחים או תחנה");
  if (d.loaded) {
    for (const w of woIds) {
      await sql`
        insert into pallet_loads (plant_id, day, wo_id, device_id, loaded_by) values (${m.plantId}, ${d.day}::date, ${w}, ${d.deviceId}, ${m.displayName})
        on conflict (day, wo_id) do update set device_id = excluded.device_id, loaded_by = excluded.loaded_by, loaded_at = now()
      `;
    }
  } else {
    await sql`delete from pallet_loads where plant_id = ${m.plantId} and day = ${d.day}::date and wo_id = any(${woIds}::text[])`;
  }
  await (await deliveryActionsServer()).logUserAction(sql, m, "setLoaded", d, woIds);
  return { changed: woIds.length };
});
export const setLoaded = createServerFn({ method: "POST" })
  .validator(setLoadedInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ changed: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return setLoadedCore(member, data);
    });
  });

// ───────────── קיבולת משאית (מסך בלבד) ─────────────

export const setTruckCapacityInput = (raw: unknown) => {
  const o = obj(raw);
  const n = (v: unknown, max: number) => Math.max(0, Math.min(max, Math.trunc(Number(v)) || 0));
  return { deviceId: str(o.deviceId, 80), capacity: n(o.capacity, 60), trailer: n(o.trailer, 40) };
};
export const setTruckCapacityCore = createServerOnlyFn(async (m: DeliveryActor, d: ReturnType<typeof setTruckCapacityInput>): Promise<boolean> => {
  if ((await deliveryActionsServer()).isBot(m)) throw new MesError("קיבולת המשאיות נקבעת במסך");
  await truckOf(m.plantId, d.deviceId);
  if (!d.capacity) throw new MesError("רושמים כמה משטחים נכנסים למשאית");
  const sql = await getSql();
  await sql`update driver_devices set capacity_pallets = ${d.capacity}, trailer_pallets = ${d.trailer} where id = ${d.deviceId} and plant_id = ${m.plantId}`;
  await (await deliveryActionsServer()).logUserAction(sql, m, "setTruckCapacity", d);
  return true;
});
export const setTruckCapacity = createServerFn({ method: "POST" })
  .validator(setTruckCapacityInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return setTruckCapacityCore(member, data);
    });
  });

// ───────────── שדות אספקה בכרטיס הלקוח ─────────────

export const CARD_FIELDS = {
  unloadEquipment: { column: "unload_equipment", label: "איך פורקים", values: ["forklift", "ramp", "pallet_jack", "unknown"] as string[], empty: "unknown" },
  ramp: { column: "has_ramp", label: "רמפה", values: ["yes", "no", "unknown"] as string[], empty: "unknown" },
  maxVehicle: { column: "max_vehicle", label: "מגבלת רכב", values: null, empty: "" },
  accessNotes: { column: "access_notes", label: "הערות גישה", values: null, empty: "" },
  unloadMinutes: { column: "unload_minutes", label: "זמן פריקה (דק׳)", values: null, empty: "" },
  address: { column: "address", label: "כתובת", values: null, empty: "" },
  label: { column: "label", label: "שם המקום", values: null, empty: "" },
  hours: { column: "hours", label: "שעות קבלה", values: null, empty: "" },
  contactName: { column: "contact_name", label: "איש קשר", values: null, empty: "" },
  contactPhone: { column: "contact_phone", label: "טלפון איש קשר", values: null, empty: "" },
  coordPhone: { column: "coord_phone", label: "טלפון לתיאום", values: null, empty: "" },
} as const;
type CardField = keyof typeof CARD_FIELDS;
export const EQUIPMENT_LABEL: Record<string, string> = { forklift: "מלגזה", ramp: "רמפה", pallet_jack: "עגלה בלבד", unknown: "לא ידוע" };

export const setCardFieldsInput = (raw: unknown) => {
  const o = obj(raw);
  const f = obj(o.fields);
  const fields: Partial<Record<CardField, string>> = {};
  for (const k of Object.keys(CARD_FIELDS) as CardField[]) {
    if (f[k] === undefined || f[k] === null) continue;
    const v = str(f[k], 300).trim();
    const allowed = CARD_FIELDS[k].values;
    if (allowed && !allowed.includes(v)) throw new MesError(`${CARD_FIELDS[k].label}: ערך לא מוכר`);
    if (k === "unloadMinutes" && v && !(Number(v) > 0 && Number(v) <= 240)) throw new MesError("זמן פריקה: בין 1 ל־240 דקות");
    fields[k] = v;
  }
  return { locationId: str(o.locationId, 80), fields, reason: str(o.reason, 200) };
};
/**
 * שדות האספקה במקום של לקוח. אדם: נשמר. הבוט (בעלים 17.11): שדה ריק נשמר; ערך קיים שונה — הצעה שאדם מאשר ב"סידור משלוחים" → חוסרים.
 */
export const setCardFieldsCore = createServerOnlyFn(async (m: DeliveryActor, d: ReturnType<typeof setCardFieldsInput>): Promise<{ updated: string[]; proposed: string[] }> => {
  const sql = await getSql();
  const loc = (await sql<Record<string, unknown> & { id: string }>`
    select l.* from customer_ship_locations l join customers c on c.id = l.customer_id where l.id = ${d.locationId} and c.plant_id = ${m.plantId}
  `)[0];
  if (!loc) throw new MesError("מקום האספקה לא נמצא");
  const updated: string[] = [];
  const proposed: string[] = [];
  for (const [k, value] of Object.entries(d.fields) as [CardField, string][]) {
    const def = CARD_FIELDS[k];
    const cur = loc[def.column] === null || loc[def.column] === undefined ? "" : String(loc[def.column]);
    if (cur === value) continue;
    const empty = cur === "" || cur === def.empty;
    if ((await deliveryActionsServer()).isBot(m) && !empty) {
      await sql`update card_proposals set status = 'replaced' where location_id = ${d.locationId} and field = ${k} and status = 'pending'`;
      await sql`
        insert into card_proposals (id, plant_id, location_id, field, old_value, new_value, reason, by_name)
        values (${crypto.randomUUID()}, ${m.plantId}, ${d.locationId}, ${k}, ${cur}, ${value}, ${d.reason}, ${m.displayName})
      `;
      proposed.push(k);
      continue;
    }
    await writeCardField(m.plantId, d.locationId, k, value);
    updated.push(k);
  }
  await (await deliveryActionsServer()).logUserAction(sql, m, "setCardFields", d, [d.locationId]);
  return { updated, proposed };
});
export const setCardFields = createServerFn({ method: "POST" })
  .validator(setCardFieldsInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ updated: string[]; proposed: string[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return setCardFieldsCore(member, data);
    });
  });

async function writeCardField(plantId: string, locationId: string, k: CardField, value: string) {
  const sql = await getSql();
  if (k === "unloadMinutes") await sql`update customer_ship_locations set unload_minutes = ${value ? Number(value) : null} where id = ${locationId} and plant_id = ${plantId}`;
  else if (k === "unloadEquipment") await sql`update customer_ship_locations set unload_equipment = ${value} where id = ${locationId} and plant_id = ${plantId}`;
  else if (k === "ramp") await sql`update customer_ship_locations set has_ramp = ${value} where id = ${locationId} and plant_id = ${plantId}`;
  else if (k === "maxVehicle") await sql`update customer_ship_locations set max_vehicle = ${value} where id = ${locationId} and plant_id = ${plantId}`;
  else if (k === "accessNotes") await sql`update customer_ship_locations set access_notes = ${value} where id = ${locationId} and plant_id = ${plantId}`;
  else if (k === "hours") await sql`update customer_ship_locations set hours = ${value} where id = ${locationId} and plant_id = ${plantId}`;
  // כתובת חדשה: המקום על המפה מחושב מחדש בחישוב הבא
  else if (k === "address") await sql`update customer_ship_locations set address = ${value}, lat = null, lng = null, geo_quality = '' where id = ${locationId} and plant_id = ${plantId}`;
  else if (k === "label") await sql`update customer_ship_locations set label = ${value} where id = ${locationId} and plant_id = ${plantId}`;
  else if (k === "contactName") await sql`update customer_ship_locations set contact_name = ${value} where id = ${locationId} and plant_id = ${plantId}`;
  else if (k === "contactPhone") await sql`update customer_ship_locations set contact_phone = ${value} where id = ${locationId} and plant_id = ${plantId}`;
  else if (k === "coordPhone") await sql`update customer_ship_locations set coord_phone = ${value} where id = ${locationId} and plant_id = ${plantId}`;
}

export type CardProposal = { id: string; customer: string; place: string; field: string; label: string; oldValue: string; newValue: string; reason: string; by: string; createdAt: string };

export async function listCardProposals(plantId: string): Promise<CardProposal[]> {
  const sql = await getSql();
  const rows = await sql<{ id: string; customer: string; place: string; field: string; old_value: string; new_value: string; reason: string; by_name: string; created_at: string }>`
    select p.id, c.name as customer, coalesce(nullif(l.label, ''), l.address) as place, p.field, p.old_value, p.new_value, p.reason, p.by_name, p.created_at::text as created_at
    from card_proposals p join customer_ship_locations l on l.id = p.location_id join customers c on c.id = l.customer_id
    where p.plant_id = ${plantId} and p.status = 'pending' order by p.created_at desc limit 100
  `;
  const show = (field: string, v: string) => (field === "unloadEquipment" || field === "ramp" ? (EQUIPMENT_LABEL[v] ?? ({ yes: "יש", no: "אין" } as Record<string, string>)[v] ?? v) : v);
  return rows.map((r) => ({ id: r.id, customer: r.customer, place: r.place, field: r.field, label: CARD_FIELDS[r.field as CardField]?.label ?? r.field, oldValue: show(r.field, r.old_value), newValue: show(r.field, r.new_value), reason: r.reason, by: r.by_name, createdAt: r.created_at }));
}

export const cardProposalsView = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<CardProposal[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return listCardProposals(member.plantId);
    });
  });

export const decideCardProposalInput = (raw: unknown) => {
  const o = obj(raw);
  return { id: str(o.id, 80), approve: o.approve === true };
};
/** אישור או דחייה של הצעה לשינוי בכרטיס — אדם בלבד */
export const decideCardProposalCore = createServerOnlyFn(async (m: DeliveryActor, d: ReturnType<typeof decideCardProposalInput>): Promise<boolean> => {
  if ((await deliveryActionsServer()).isBot(m)) throw new MesError("רק אדם מאשר שינוי של ערך קיים בכרטיס");
  const sql = await getSql();
  const p = (await sql<{ location_id: string; field: string; new_value: string }>`
    update card_proposals set status = ${d.approve ? "approved" : "declined"}, decided_at = now(), decided_by_name = ${m.displayName}
    where id = ${d.id} and plant_id = ${m.plantId} and status = 'pending' returning location_id, field, new_value
  `)[0];
  if (!p) throw new MesError("כבר הוחלט על ההצעה");
  if (d.approve && p.field in CARD_FIELDS) await writeCardField(m.plantId, p.location_id, p.field as CardField, p.new_value);
  await (await deliveryActionsServer()).logUserAction(sql, m, "decideCardProposal", d);
  return true;
});
export const decideCardProposal = createServerFn({ method: "POST" })
  .validator(decideCardProposalInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return decideCardProposalCore(member, data);
    });
  });

// ───────────── תלונת לקוח ─────────────

export const addComplaintInput = (raw: unknown) => {
  const o = obj(raw);
  return { customer: str(o.customer, 200), deliveryId: str(o.deliveryId, 80), text: str(o.text, 2000), day: ymd(o.day) };
};
/** תלונת לקוח (בעלים 17.11): משימה מסוג complaint לאדמיניסטרציה; נספרת בדוח היומי */
export const addComplaintCore = createServerOnlyFn(async (m: DeliveryActor, d: ReturnType<typeof addComplaintInput>): Promise<{ id: string }> => {
  if (!d.customer.trim() || !d.text.trim()) throw new MesError("כותבים את הלקוח ואת התלונה");
  const sql = await getSql();
  const id = crypto.randomUUID();
  await sql`
    insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, kind, customer, delivery_id)
    values (${id}, ${m.plantId}, ${`תלונת לקוח: ${d.customer}`.slice(0, 200)}, ${`${d.text}\n— נרשם ע״י ${m.displayName}`}, 'todo', 'high', 'admin', ${d.day}::date, ${d.day}::date, 'complaint', ${d.customer}, ${d.deliveryId || null})
  `;
  await (await deliveryActionsServer()).logUserAction(sql, m, "addComplaint", { customer: d.customer, deliveryId: d.deliveryId, day: d.day }, [id]);
  return { id };
});
export const addComplaint = createServerFn({ method: "POST" })
  .validator(addComplaintInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return addComplaintCore(member, data);
    });
  });

// ───────────── טלפון לסוכן ─────────────

export const setAgentPhoneInput = (raw: unknown) => {
  const o = obj(raw);
  return { agent: str(o.agent, 120), userId: str(o.userId, 80), phone: str(o.phone, 30).replace(/[^0-9+\-\s]/g, "").trim() };
};
/**
 * טלפון של סוכן מכירות: לפי העובד (userId — כרטיס העובד, הבעלים 14.12.2026: "יכול להיות בתוך כרטיס העובד אם מסומן שהוא סוכן מכירות"),
 * או לפי השם שלו במפעל (הבוט, והשורה "חסר טלפון לסוכן" במשלוחים). הבוט: רק כשריק
 */
export const setAgentPhoneCore = createServerOnlyFn(async (m: DeliveryActor, d: ReturnType<typeof setAgentPhoneInput>): Promise<boolean> => {
  if (!d.phone) throw new MesError("כותבים מספר טלפון");
  const sql = await getSql();
  const a = (
    d.userId
      ? await sql<{ user_id: string; phone: string }>`select user_id, phone from members where plant_id = ${m.plantId} and user_id = ${d.userId} limit 1`
      : await sql<{ user_id: string; phone: string }>`select user_id, phone from members where plant_id = ${m.plantId} and display_name = ${d.agent} limit 1`
  )[0];
  if (!a) throw new MesError("הסוכן לא נמצא במפעל");
  if ((await deliveryActionsServer()).isBot(m) && a.phone.trim()) throw new MesError("כבר יש טלפון לסוכן; שינוי — רק אדם");
  await sql`update members set phone = ${d.phone} where user_id = ${a.user_id} and plant_id = ${m.plantId}`;
  await (await deliveryActionsServer()).logUserAction(sql, m, "setAgentPhone", d);
  return true;
});
export const setAgentPhone = createServerFn({ method: "POST" })
  .validator(setAgentPhoneInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return setAgentPhoneCore(member, data);
    });
  });

// ───────────── רכבים (בעלים 18.11: "vehicles entity separate from phones") ─────────────

export const saveVehicleInput = (raw: unknown) => {
  const o = obj(raw);
  const n = (v: unknown, max: number, dflt: number) => (v === undefined || v === null || v === "" ? dflt : Math.max(0, Math.min(max, Math.trunc(Number(v)) || 0)));
  return {
    id: str(o.id, 80),
    name: str(o.name, 60).trim(),
    plate: str(o.plate, 20).trim(),
    capacity: n(o.capacity, 60, 15),
    trailer: n(o.trailer, 40, 0),
    defaultPhoneId: o.defaultPhoneId === undefined ? undefined : str(o.defaultPhoneId, 80),
    active: o.active === undefined ? undefined : o.active !== false,
    /** LOGIX שלב 4: מוביל חיצוני — משובץ כמו משאית, בלי טלפון ובלי מעקב (kind = 'carrier') */
    carrier: o.carrier === undefined ? undefined : o.carrier === true,
  };
};
/** רכב חדש (בלי id) או עדכון: שם, מספר רישוי, משטחים, נגרר (0 = בלי), טלפון קבוע, פעיל */
export const saveVehicleCore = createServerOnlyFn(async (m: DeliveryActor, d: ReturnType<typeof saveVehicleInput>): Promise<{ id: string }> => {
  const sql = await getSql();
  if (!d.id && !d.name) throw new MesError("כותבים שם לרכב, למשל משאית 2");
  if (d.defaultPhoneId && d.carrier) throw new MesError("למוביל חיצוני אין טלפון במערכת");
  if (d.defaultPhoneId) {
    const ph = (await sql`select id from driver_devices where id = ${d.defaultPhoneId} and plant_id = ${m.plantId} and revoked_at is null`)[0];
    if (!ph) throw new MesError("הטלפון לא נמצא");
  }
  let id = d.id;
  if (!id) {
    id = crypto.randomUUID();
    await sql`
      insert into driver_devices (id, plant_id, name, created_by, created_by_name, kind, plate, capacity_pallets, trailer_pallets, default_phone_id)
      values (${id}, ${m.plantId}, ${d.name}, ${m.userId}, ${m.displayName}, ${d.carrier ? "carrier" : "vehicle"}, ${d.plate}, ${d.capacity}, ${d.trailer}, ${d.defaultPhoneId || null})
    `;
  } else {
    const cur = (await sql`select id from driver_devices where id = ${id} and plant_id = ${m.plantId} and revoked_at is null`)[0];
    if (!cur) throw new MesError("הרכב לא נמצא");
    await sql`
      update driver_devices set kind = case when ${d.carrier === undefined} and kind = 'carrier' then 'carrier' when ${d.carrier === true} then 'carrier' else 'vehicle' end,
        name = coalesce(nullif(${d.name}, ''), name), plate = ${d.plate}, capacity_pallets = ${d.capacity}, trailer_pallets = ${d.trailer},
        default_phone_id = case when ${d.carrier === true} then null when ${d.defaultPhoneId === undefined} then default_phone_id else nullif(${d.defaultPhoneId ?? ""}, '') end,
        active = case when ${d.active === undefined} then active else ${d.active ?? true} end
      where id = ${id}
    `;
  }
  await (await deliveryActionsServer()).logUserAction(sql, m, "saveVehicle", d, [id]);
  return { id };
});
export const saveVehicle = createServerFn({ method: "POST" })
  .validator(saveVehicleInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return saveVehicleCore(member, data);
    });
  });

export const setDeviceActiveInput = (raw: unknown) => {
  const o = obj(raw);
  return { id: str(o.id, 80), active: o.active !== false, reason: str(o.reason, 200), kind: o.kind === "phone" || o.kind === "vehicle" ? (o.kind as "phone" | "vehicle") : undefined };
};
/** הסתרה (בלי מחיקה — ההיסטוריה נשארת) או החזרה; ואפשר לסמן כרטיס כ"טלפון" או "רכב" */
export const setDeviceActiveCore = createServerOnlyFn(async (m: DeliveryActor, d: ReturnType<typeof setDeviceActiveInput>): Promise<boolean> => {
  const [lx, da] = await Promise.all([logix(), deliveryActionsServer()]);
  // LOGIX-1: הבדיקה והכתיבה בטרנזקציה אחת
  return withTransaction(async (sql) => {
    if (!d.active) {
      // הסתרת רכב שיש לו סידור שהנהג קיבל (מהיום והלאה): סיבה / חסימה כמו כל שינוי בסידור
      const days = await sql<{ day: string }>`select day::text as day from truck_day_plans where plant_id = ${m.plantId} and device_id = ${d.id} and day >= ${israelYmd()}::date`;
      await lx.guardLockedChange(sql, m, "setDeviceActive", days.map((x) => ({ day: x.day, deviceId: d.id })), d.reason);
    }
    const r = await sql`
      update driver_devices set active = ${d.active}, kind = coalesce(${d.kind ?? null}, kind) where id = ${d.id} and plant_id = ${m.plantId} and revoked_at is null returning id
    `;
    if (!r[0]) throw new MesError("הכרטיס לא נמצא");
    await da.logUserAction(sql, m, "setDeviceActive", d, [d.id]);
    return true;
  });
});
export const setDeviceActive = createServerFn({ method: "POST" })
  .validator(setDeviceActiveInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return setDeviceActiveCore(member, data);
    });
  });

export const setVehiclePhoneInput = (raw: unknown) => {
  const o = obj(raw);
  return { day: ymd(o.day), deviceId: str(o.deviceId, 80), phoneId: str(o.phoneId, 80), reason: str(o.reason, 200) };
};
/** הטלפון שנוהג ברכב ביום הזה (בעלים: "assign a phone/driver to a vehicle per day"). ריק = הטלפון הקבוע של הרכב */
export const setVehiclePhoneCore = createServerOnlyFn(async (m: DeliveryActor, d: ReturnType<typeof setVehiclePhoneInput>): Promise<boolean> => {
  await truckOf(m.plantId, d.deviceId);
  const [lx, da] = await Promise.all([logix(), deliveryActionsServer()]);
  // LOGIX-1: הבדיקה והכתיבה בטרנזקציה אחת
  return withTransaction(async (sql) => {
    // הרכב הזה, וגם רכב אחר שהטלפון יורד ממנו ביום הזה: סידור שהנהג קיבל — סיבה / חסימה
    const prev = d.phoneId
      ? await sql<{ device_id: string }>`select device_id from truck_day_plans where plant_id = ${m.plantId} and day = ${d.day}::date and phone_id = ${d.phoneId} and device_id <> ${d.deviceId}`
      : [];
    await lx.guardLockedChange(sql, m, "setVehiclePhone", [{ day: d.day, deviceId: d.deviceId }, ...prev.map((x) => ({ day: d.day, deviceId: x.device_id }))], d.reason);
    if (d.phoneId) {
      const ph = (await sql`select id from driver_devices where id = ${d.phoneId} and plant_id = ${m.plantId} and revoked_at is null`)[0];
      if (!ph) throw new MesError("הטלפון לא נמצא");
      // טלפון אחד — רכב אחד ביום
      await sql`update truck_day_plans set phone_id = null where plant_id = ${m.plantId} and day = ${d.day}::date and phone_id = ${d.phoneId} and device_id <> ${d.deviceId}`;
    }
    await ensurePlanRow(m.plantId, d.deviceId, d.day, sql);
    await sql`update truck_day_plans set phone_id = ${d.phoneId || null} where plant_id = ${m.plantId} and device_id = ${d.deviceId} and day = ${d.day}::date`;
    await da.logUserAction(sql, m, "setVehiclePhone", d);
    return true;
  });
});
export const setVehiclePhone = createServerFn({ method: "POST" })
  .validator(setVehiclePhoneInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return setVehiclePhoneCore(member, data);
    });
  });

// ───────────── מקום אספקה חדש בכרטיס הלקוח (בעלים 18.11, 12:17) ─────────────

export const addCardPlaceInput = (raw: unknown) => {
  const o = obj(raw);
  return {
    customer: str(o.customer, 200).trim(),
    address: str(o.address, 200).trim(),
    label: str(o.label, 60).trim(),
    contact: str(o.contact, 80).trim(),
    contactPhone: str(o.contactPhone, 40).trim(),
    receivingHours: str(o.receivingHours, 80).trim(),
    reason: str(o.reason, 200).trim(),
  };
};
/**
 * מוסיף מקום אספקה לכרטיס הלקוח (לפי מזהה, שם או מספר לקוח). אותו דבר כמו "+ מקום" בכרטיס הלקוח במסך; לא משנה מקום קיים.
 * כתובת שכבר קיימת אצל הלקוח לא נוספת שוב — מחזירים את המקום הקיים.
 */
export const addCardPlaceCore = createServerOnlyFn(async (m: DeliveryActor, d: ReturnType<typeof addCardPlaceInput>): Promise<{ placeId: string; existed: boolean }> => {
  if (!d.customer) throw new MesError("שולחים לקוח (מזהה, שם או מספר לקוח)");
  if (!d.address) throw new MesError("שולחים כתובת");
  const sql = await getSql();
  const c = (await sql<{ id: string; name: string }>`
    select id, name from customers where plant_id = ${m.plantId} and (id = ${d.customer} or name = ${d.customer} or (coalesce(customer_no, '') <> '' and customer_no = ${d.customer})) limit 1
  `)[0];
  if (!c) throw new MesError("הלקוח לא נמצא");
  const same = (await sql<{ id: string }>`
    select id from customer_ship_locations where customer_id = ${c.id}
      and lower(regexp_replace(trim(address), '[[:space:]]+', ' ', 'g')) = lower(regexp_replace(trim(${d.address}), '[[:space:]]+', ' ', 'g')) limit 1
  `)[0];
  if (same) return { placeId: same.id, existed: true };
  const n = Number((await sql<{ n: number }>`select count(*)::int as n from customer_ship_locations where customer_id = ${c.id}`)[0]?.n ?? 0);
  if (n >= 9) throw new MesError("ללקוח כבר 9 מקומות אספקה. מסירים אחד בכרטיס הלקוח");
  const id = crypto.randomUUID();
  await sql`
    insert into customer_ship_locations (id, plant_id, customer_id, seq, label, address, contact_name, contact_phone, hours)
    values (${id}, ${m.plantId}, ${c.id}, ${n + 1}, ${d.label}, ${d.address}, ${d.contact}, ${d.contactPhone}, ${d.receivingHours})
  `;
  await (await deliveryActionsServer()).logUserAction(sql, m, "addCardPlace", { ...d, customerName: c.name }, [id]);
  return { placeId: id, existed: false };
});
export const addCardPlace = createServerFn({ method: "POST" })
  .validator(addCardPlaceInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ placeId: string; existed: boolean }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return addCardPlaceCore(member, data);
    });
  });
