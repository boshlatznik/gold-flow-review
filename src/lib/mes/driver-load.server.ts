/**
 * אפליקציית הנהג 2.0 (בעלים 16.11): טעינה למשאית מהטלפון, וספירת המשטחים.
 *
 * • הנהג בוחר משטחים מ"ממתין למשלוח" או סורק אותם. זו אותה סריקה כמו במחסן (scanPalletCore), בשם "נהג <משאית>",
 *   טיוטה לכל הזמנה. "שליחה למשרד" נועלת את הטיוטה ופותחת משימה: התעודה לא יוצאת מהטלפון (בעלים: "טיוטה למשרד").
 *   כשהמשרד מנפיק, התעודה עולה על המשאית הזו להיום (confirmScanCore, ship_scans.device_id).
 * • "הנהג צריך לאשר שספר את מספר המשטחים": סכום המשטחים בתעודות של הסידור מול מה שהנהג ספר.
 *   פער פותח משימה למשרד. סידור שהשתנה אחרי הספירה דורש ספירה חדשה.
 */
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { israelYmd } from "@/lib/mes/rules/dates";
import { MesError, type Member } from "@/lib/mes/api/core";
import { readAddressPick } from "@/lib/mes/api/address-pick";
import { loadDrafts, palletsWhere, scanPalletCore, shippedNotes, syncDraftDoc } from "@/lib/mes/api/ship-scan";

export type Device = { id: string; plant_id: string; name: string; created_by: string };

/** המשאית כ"מחסנאי" בתחנת ממתין למשלוח: רואה ומוסיף רק מה שבממתין, לא מנפיק */
export function driverMember(device: Device): Member {
  return {
    userId: `driver:${device.id}`,
    plantId: device.plant_id,
    plantName: "",
    displayName: `נהג ${device.name}`,
    role: "operator",
    roles: [],
    lang: "he",
    email: "",
    machines: [{ id: `driver:${device.id}`, name: device.name, centerId: "ship" }],
    stages: [],
    stageNames: [],
  } as Member;
}

export type WaitingPallet = { woNo: string; customer: string; item: string; description: string; qty: number; orderNo: string };

/** משטחים שגמרו ייצור ומחכים בממתין למשלוח, שעוד לא בתעודה ולא בטיוטה של מישהו */
export async function waitingPallets(device: Device): Promise<WaitingPallet[]> {
  const sql = await getSql();
  await (await import("@/lib/mes/api/ship-scan-heal")).healClosedScans(sql, device.plant_id);
  const rows = await sql<{ wo_no: string; customer: string; item_code: string; description: string; qty: number; order_no: string }>`
    select w.wo_no, o.customer, o.item_code, o.description, w.qty, o.order_no
    from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${device.plant_id} and w.qty > 0 and coalesce(w.sheet_ups, 0) = 0
      and o.delivery_method <> 'pickup'
      and (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) = 'ship'
      and not exists (select 1 from ship_scan_pallets sp where sp.wo_id = w.id)
      and not exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled')
      -- מחסן סופרמרקט (rules/supply-mode.ts): לא ברשימת ההעמסה, חוץ ממשטח שלוקט למשיכה פתוחה
      and (o.supply_mode = 'mto' or exists (select 1 from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id where cl.order_id = o.id and c.status in ('open', 'noted') and w.id = any(array(select jsonb_array_elements_text(cl.wo_ids)))))
    order by o.customer, w.wo_no
    limit 300
  `;
  return rows.map((r) => ({ woNo: r.wo_no, customer: r.customer, item: r.item_code, description: r.description, qty: Number(r.qty), orderNo: r.order_no }));
}

export type DriverDraft = { id: string; docNo: string; customer: string; pallets: number; qty: number; sent: boolean; items: { woNo: string; qty: number }[] };

async function draftsOf(sql: Sql, member: Member): Promise<DriverDraft[]> {
  return (await loadDrafts(sql, member)).map((d) => ({ id: d.id, docNo: docLabel(d.docNo), customer: d.customer, pallets: d.totals.pallets, qty: d.totals.qty, sent: Boolean(d.sentAt), items: d.pallets.map((p) => ({ woNo: p.woNo, qty: Number(p.qty) })) }));
}

/** הוספת משטחים לטיוטות של המשאית (לפי מספר פקע או מה שנסרק מהשלט). כל משטח לבד: אחד שנדחה לא עוצר את האחרים */
/**
 * needPick (הבעלים 30.11, "נדרשת בחירת כתובת"): ללקוח כזה המשטח לא נכנס עד שנבחרה כתובת. הטלפון מציג את places (או כתובת חדשה: street, city חובה, contact, phone, note)
 * ושולח שוב את אותו קוד עם picks[customer] = { locationId } או השדות. אותה בחירה חלה על כל משטחי הלקוח באותה שליחה.
 */
export type DriverPickNeed = { code: string; customer: string; places: { id: string; label: string; address: string }[] };
export async function loadPallets(device: Device, codes: string[], picks: Record<string, unknown> = {}): Promise<{ added: string[]; refused: { code: string; why: string }[]; needPick: DriverPickNeed[]; drafts: DriverDraft[] }> {
  const member = driverMember(device);
  const sql = await getSql();
  const added: string[] = [];
  const refused: { code: string; why: string }[] = [];
  const needPick: DriverPickNeed[] = [];
  for (const code of codes.slice(0, 60)) {
    try {
      let reply = await scanPalletCore(member, { code, samePlace: true, forTruck: true });
      // כתובת נבחרה כבר ללקוח הזה בשליחה הזו: הבחירה חלה גם על משטחים נוספים שלו
      if (reply.kind === "addressPick" && picks[reply.customer]) reply = await scanPalletCore(member, { code, samePlace: true, forTruck: true, pick: readAddressPick(picks[reply.customer]) });
      if (reply.kind === "added") added.push(reply.woNo);
      else if (reply.kind === "addressPick") needPick.push({ code, customer: reply.customer, places: reply.places });
      else if (reply.kind === "pick") refused.push({ code, why: `לפקע ${reply.jobNo} כמה משטחים: בוחרים אותם מהרשימה` });
      else refused.push({ code, why: "יעד אחר" });
    } catch (e) {
      refused.push({ code, why: e instanceof MesError ? e.message : "המשטח לא נוסף" });
    }
  }
  await sql`update ship_scans set device_id = ${device.id} where plant_id = ${device.plant_id} and user_id = ${member.userId} and device_id is null`;
  return { added, refused, needPick, drafts: await draftsOf(sql, member) };
}

/** "שליחה למשרד": כל הטיוטות הפתוחות של המשאית ננעלות, ולמשרד נפתחת משימה לכל אחת */
export async function sendLoads(device: Device): Promise<DriverDraft[]> {
  const member = driverMember(device);
  const sql = await getSql();
  const drafts = (await loadDrafts(sql, member)).filter((d) => !d.sentAt && d.pallets.length > 0);
  const day = israelYmd();
  for (const d of drafts) {
    // כל משטח עדיין בממתין ולא יצא: אחרת המשרד יקבל טיוטה שאי אפשר לאשר
    const rows = await palletsWhere(sql, member.plantId, { ids: d.pallets.map((p) => p.woId) });
    const shipped = await shippedNotes(sql, rows.map((r) => r.id));
    for (const r of rows) {
      if (r.active_center !== "ship") throw new MesError(`פקע ${r.wo_no} כבר לא בממתין למשלוח`);
      if (shipped.get(r.id)) throw new MesError(`פקע ${r.wo_no} כבר יצא בתעודה ${docLabel(shipped.get(r.id)!)}`);
    }
    await withTransaction(async (tx) => {
      const open = (await tx<{ sent: boolean }>`select sent_at is not null as sent from ship_scans where id = ${d.id} and plant_id = ${member.plantId} for update`)[0];
      if (!open || open.sent) return;
      const taskId = crypto.randomUUID();
      await tx`
        insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, created_by_name)
        values (${taskId}, ${member.plantId}, ${`תעודה מהנהג לאישור: ${docLabel(d.docNo)} · ${d.customer}`},
                ${`${member.displayName} טען ${d.totals.pallets.toLocaleString("he-IL")} משטחים (${d.totals.qty.toLocaleString("he-IL")} יח׳) ושלח למשרד. מאשרים ומנפיקים במשלוחים, בתעודה ${docLabel(d.docNo)}. אחרי ההנפקה התעודה על ${device.name} להיום.`},
                'todo', 'high', 'admin', ${day}::date, ${day}::date, ${member.displayName})
      `;
      await tx`update ship_scans set sent_at = now(), reminded_at = null, task_id = ${taskId}, device_id = ${device.id} where id = ${d.id} and plant_id = ${member.plantId}`;
      if (d.docId) {
        await tx`
          insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
          values (${crypto.randomUUID()}, ${member.plantId}, ${d.docId}, 'note', ${`נשלחה למשרד לאישור מהטלפון של ${device.name}, ${d.totals.pallets} משטחים`}, ${member.displayName})
        `;
      }
    });
  }
  return draftsOf(sql, member);
}

export async function myLoads(device: Device): Promise<DriverDraft[]> {
  return draftsOf(await getSql(), driverMember(device));
}

/** משטח שנבחר בטעות: חוזר לממתין, רק לפני שליחה למשרד. כמו "הסרה" במחסן (removeScanPallet) */
export async function unloadPallet(device: Device, woNo: string): Promise<DriverDraft[]> {
  const member = driverMember(device);
  const sql = await getSql();
  const gone = await sql<{ scan_id: string; wo_id: string }>`
    delete from ship_scan_pallets where wo_id in (select id from work_orders where plant_id = ${device.plant_id} and wo_no = ${woNo})
      and scan_id in (select id from ship_scans where plant_id = ${device.plant_id} and user_id = ${member.userId} and sent_at is null)
    returning scan_id, wo_id
  `;
  if (!gone[0]) throw new MesError("המשטח לא בטיוטה פתוחה של המשאית");
  await syncDraftDoc(member, gone[0].scan_id);
  await (await import("@/lib/mes/stock-calloff.server")).releaseScanPulls(sql, device.plant_id, gone.map((g) => g.wo_id));
  return draftsOf(sql, member);
}

/** סכום המשטחים בתעודות של הסידור המאושר של היום */
export async function expectedPallets(sql: Sql, plantId: string, deviceId: string, day: string): Promise<number | null> {
  const row = (await sql<{ ids: string[] | null }>`
    select (select jsonb_agg(n) from jsonb_array_elements(stops) s, jsonb_array_elements_text(s->'noteIds') n) as ids
    from truck_day_plans where plant_id = ${plantId} and device_id = ${deviceId} and day = ${day}::date and status = 'approved'
  `)[0];
  if (!row) return null;
  const ids = (row.ids ?? []).filter((id) => !/^(order|ext|task):/.test(id));
  if (!ids.length) return 0;
  const notes = await sql<{ id: string; pallets: number }>`
    select d.id, (case when d.pallets > 0 then d.pallets else (select coalesce(sum(l.pallets), 0) from delivery_lines l where l.delivery_id = d.id) end)::int as pallets
    from deliveries d where d.plant_id = ${plantId} and d.id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)) and d.status in ('issued', 'shipped')
  `;
  // physical pallets (the owner 15.12, M00478; rules/note-pallets.ts): the driver counts what is on the truck
  await (await import("@/lib/mes/note-pallets.server")).withNotePallets(sql, plantId, notes);
  return notes.reduce((s, x) => s + Number(x.pallets), 0);
}

/** הנהג מאשר כמה משטחים ספר על המשאית. פער מול התעודות: משימה למשרד */
export async function confirmCount(device: Device, counted: number): Promise<{ expected: number; counted: number; match: boolean }> {
  if (!Number.isInteger(counted) || counted < 0 || counted > 999) throw new MesError("מספר משטחים לא תקין");
  const sql = await getSql();
  const day = israelYmd();
  const expected = await expectedPallets(sql, device.plant_id, device.id, day);
  if (expected === null) throw new MesError("אין היום סידור מאושר");
  await sql`update truck_day_plans set load_expected = ${expected}, load_counted = ${counted}, load_counted_at = now() where plant_id = ${device.plant_id} and device_id = ${device.id} and day = ${day}::date`;
  if (counted !== expected) {
    await sql`
      insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, created_by_name)
      values (${crypto.randomUUID()}, ${device.plant_id}, ${`ספירת משטחים ב${device.name}: ${counted} במקום ${expected}`},
              ${`הנהג ספר ${counted} משטחים על המשאית, ובתעודות של הסידור ${expected}. בודקים לפני היציאה.`}, 'todo', 'high', 'admin', ${day}::date, ${day}::date, ${`נהג ${device.name}`})
    `;
  }
  return { expected, counted, match: counted === expected };
}
