/**
 * LOGIX שלב 3 בשרת (server-only): מסירה חלקית בתחנה, קליטת תעודה שנחתמה ביד מצילום, ושער חשבשבת (החלטת בעלים 3).
 * תוכנית: audit/LOGIX-plan-for-GPT.md, צעד ז ("קודם במשאית אחת לשבוע") והערת ההחזרה אחורה ("מסירה חלקית וקליטת נייר משאירות
 * רשומות אמיתיות: עוצרים כתיבה חדשה, מיישבים, ורק אז מחזירים קוד").
 *
 * - הכל מאחורי truck_settings.logix_partial (off כברירת מחדל = כמו היום) ו־driver_devices.logix_trial_until (trial).
 * - מסירה חלקית: הנהג רושם לפני החתימה (delivery_lines.delivered_qty/reason). בחתימה היתרה חוזרת למלאי כתיקון מלאי (stock_fixes,
 *   עם delivery_id) ותנועת 'stock' בפקע — אותה תנועה שאפשר לבטל מהיסטוריית הפקע. ביטול קבלה מבטל גם אותה.
 * - נייר: צילום (המשרד או הנהג) → delivery_paper_proofs → מנהל מאשר → POD עם pod_method 'paper', בלי pod_signer ובלי PNG.
 *   הבוט לא מאשר ולא מסמן נמסר: האישור דוחה בוט, ואין לו נקודה ב־/api/bot.
 * - שער חשבשבת: gateSql הוא אותו כלל של hashGateBlock (rules/logix-partial.ts). כבוי = התנאי תמיד אמת, בלי שינוי.
 */
import type { Sql } from "@/lib/db";
import { MesError } from "@/lib/mes/api/core";
import { captureSnap } from "@/lib/mes/api/movements";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { israelYmd } from "@/lib/mes/rules/dates";
import { hashGateBlock, isLogixMode, PAPER_HOURS_DEFAULT, partialOn, readPartial, type LogixMode } from "@/lib/mes/rules/logix-partial";
import { isBot, type DeliveryActor } from "@/lib/mes/delivery-actions.server";

export type LogixSettings = { mode: LogixMode; paperHours: number; hashGate: boolean };

export async function logixSettingsOf(sql: Sql, plantId: string): Promise<LogixSettings> {
  const r = (await sql<{ logix_partial: string | null; logix_paper_hours: number | null; logix_hash_gate: boolean | null }>`
    select logix_partial, logix_paper_hours, logix_hash_gate from truck_settings where plant_id = ${plantId}
  `)[0];
  const hours = Number(r?.logix_paper_hours);
  return {
    mode: isLogixMode(r?.logix_partial) ? r.logix_partial : "off",
    paperHours: Number.isFinite(hours) && hours > 0 ? hours : PAPER_HOURS_DEFAULT,
    hashGate: r?.logix_hash_gate === true,
  };
}

/** המתג דולק למשאית (הרכב) הזו היום */
export async function partialOnFor(sql: Sql, plantId: string, deviceId: string): Promise<boolean> {
  const s = await logixSettingsOf(sql, plantId);
  if (s.mode === "off") return false;
  if (s.mode === "on") return true;
  const d = (await sql<{ until: string | null }>`select logix_trial_until::text as until from driver_devices where id = ${deviceId} and plant_id = ${plantId}`)[0];
  return partialOn(s.mode, d?.until ?? null, israelYmd());
}

/** קליטת נייר לתעודה: on — כל תעודה; trial — רק תעודה ששובצה למשאית שבניסיון, או שנחתמה/צולמה בה */
export async function paperOnFor(sql: Sql, plantId: string, deliveryId: string): Promise<boolean> {
  const s = await logixSettingsOf(sql, plantId);
  if (s.mode === "off") return false;
  if (s.mode === "on") return true;
  const today = israelYmd();
  const r = await sql`
    select 1 from driver_devices v
    where v.plant_id = ${plantId} and v.logix_trial_until >= ${today}::date
      and (exists (select 1 from truck_assignments a where a.delivery_id = ${deliveryId} and a.device_id = v.id)
           or exists (select 1 from deliveries d where d.id = ${deliveryId} and d.pod_device_id = v.id))
    limit 1
  `;
  return r.length > 0;
}

export type PartialLineView = { lineId: string; item: string; description: string; qty: number; delivered: number | null; reason: string };

async function noteLines(sql: Sql, deliveryId: string): Promise<PartialLineView[]> {
  const rows = await sql<{ id: string; item_code: string; description: string; qty: number; delivered_qty: number | null; delivered_reason: string | null }>`
    select id, item_code, description, qty, delivered_qty, delivered_reason from delivery_lines where delivery_id = ${deliveryId} order by item_code, id
  `;
  return rows.map((l) => ({ lineId: l.id, item: l.item_code, description: l.description, qty: Number(l.qty), delivered: l.delivered_qty === null ? null : Number(l.delivered_qty), reason: l.delivered_reason ?? "" }));
}

/**
 * הנהג רושם מסירה חלקית לפני החתימה. lines חסר = רק קריאה (השורות ומה שכבר נרשם). lines ריק = ביטול הרישום (הכל נמסר).
 * רק תעודה שהונפקה ועוד לא נחתמה, במפעל של הטלפון, וכשהמתג דולק למשאית.
 */
export async function driverPartial(
  sql: Sql,
  device: { id: string; plant_id: string; name: string },
  deliveryId: string,
  input: unknown,
): Promise<{ docNo: string; lines: PartialLineView[] }> {
  if (!(await partialOnFor(sql, device.plant_id, device.id))) throw new MesError("מסירה חלקית לא פעילה במשאית הזו");
  const doc = (await sql<{ doc_no: string; status: string; pod_name: string }>`
    select doc_no, status, pod_name from deliveries where id = ${deliveryId} and plant_id = ${device.plant_id} for update
  `)[0];
  if (!doc) throw new MesError("התעודה לא נמצאה");
  const label = docLabel(doc.doc_no);
  if (input === undefined) return { docNo: label, lines: await noteLines(sql, deliveryId) };
  if (doc.status !== "issued" || doc.pod_name !== "") throw new MesError(`אפשר לרשום מסירה חלקית רק לפני החתימה (${label})`);
  const lines = await noteLines(sql, deliveryId);
  const read = readPartial(input, lines.map((l) => ({ id: l.lineId, qty: l.qty })));
  if (!read.ok) throw new MesError(read.error);
  await sql`update delivery_lines set delivered_qty = null, delivered_reason = null, delivered_by = null where delivery_id = ${deliveryId} and delivered_at is null`;
  for (const p of read.lines) {
    await sql`update delivery_lines set delivered_qty = ${p.delivered}, delivered_reason = ${p.reason}, delivered_by = ${device.name} where id = ${p.lineId} and delivery_id = ${deliveryId}`;
  }
  const byId = new Map(lines.map((l) => [l.lineId, l]));
  const text = read.lines.length
    ? `מסירה חלקית נרשמה בטלפון: ${read.lines.map((p) => `${byId.get(p.lineId)?.item ?? ""}: ${p.delivered} מתוך ${byId.get(p.lineId)?.qty ?? ""} (${p.reason})`).join(" · ")}`
    : "המסירה החלקית בוטלה בטלפון: הכל נמסר";
  await sql`
    insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
    values (${crypto.randomUUID()}, ${device.plant_id}, ${deliveryId}, 'note', ${text.slice(0, 500)}, ${device.name})
  `;
  return { docNo: label, lines: await noteLines(sql, deliveryId) };
}

/**
 * בחתימה (כל דרך): שורות שנרשמה בהן מסירה חלקית ועוד לא הוחלו — היתרה חוזרת למלאי. פעם אחת לשורה (delivered_at).
 * בלי שורות כאלה (המתג כבוי, או נמסר הכל) — לא עושה כלום.
 */
export async function applyPartial(sql: Sql, plantId: string, userId: string, byName: string, deliveryId: string): Promise<{ returned: number }> {
  // התעודה במפעל של הקורא קודם: השורות נקראות רק ממנה
  const doc = (await sql<{ doc_no: string; hash_sent_at: string | null }>`select doc_no, hash_sent_at::text as hash_sent_at from deliveries where id = ${deliveryId} and plant_id = ${plantId}`)[0];
  if (!doc) return { returned: 0 };
  const rows = await sql<{ id: string; order_id: string; job_no: string; item_code: string; qty: number; delivered_qty: number; delivered_reason: string | null }>`
    select id, order_id, job_no, item_code, qty, delivered_qty, delivered_reason from delivery_lines
    where delivery_id = ${deliveryId} and delivered_qty is not null and delivered_at is null
  `;
  if (!rows.length) return { returned: 0 };
  const label = docLabel(doc.doc_no);
  let returned = 0;
  const parts: string[] = [];
  for (const l of rows) {
    const rest = Number(l.qty) - Number(l.delivered_qty);
    await sql`update delivery_lines set delivered_at = now() where id = ${l.id} and delivery_id = ${deliveryId}`;
    parts.push(`${l.item_code}: נמסרו ${Number(l.delivered_qty)} מתוך ${Number(l.qty)} (${l.delivered_reason ?? ""})`);
    if (rest <= 0) continue;
    returned += rest;
    const wo = (await sql<{ id: string }>`
      select id from work_orders where order_id = ${l.order_id} and plant_id = ${plantId}
      order by (status = 'released') desc, created_at limit 1
    `)[0];
    const fixId = `pd-${crypto.randomUUID()}`;
    const reason = `החזרה למלאי ממסירה חלקית ${label}: ${rest} יח׳ (${l.delivered_reason ?? ""})`;
    await sql`
      insert into stock_fixes (id, plant_id, order_id, work_order_id, qty, reason, by_name, delivery_id)
      values (${fixId}, ${plantId}, ${l.order_id}, ${wo?.id ?? null}, ${rest}, ${reason}, ${byName}, ${deliveryId})
    `;
    if (wo) {
      // אותה תנועה כמו תיקון מלאי (0259): ביטול שלה מהיסטוריית הפקע מבטל את ההחזרה
      const snap = { ...(await captureSnap(plantId, wo.id, sql)), stockFixId: fixId };
      await sql`
        insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
        values (${fixId}, ${plantId}, ${wo.id}, 'stock', ${`${reason} · חזר למה שבמחסן להזמנה`.slice(0, 900)}, ${userId}, ${JSON.stringify(snap)})
      `;
    }
  }
  await sql`
    insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
    values (${crypto.randomUUID()}, ${plantId}, ${deliveryId}, 'note', ${`מסירה חלקית: ${parts.join(" · ")}${returned ? ` · ${returned.toLocaleString("he-IL")} יח׳ חזרו למלאי` : ""}`.slice(0, 500)}, ${byName})
  `;
  if (doc.hash_sent_at) {
    // כבר בחשבשבת בכמות המלאה (השער היה כבוי): שם מתקנים ביד
    await sql`
      insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date)
      values (${crypto.randomUUID()}, ${plantId}, ${`מסירה חלקית אחרי חשבשבת: ${label}`}, ${`התעודה נשלחה לחשבשבת בכמות המלאה, ונמסר פחות: ${parts.join(" · ")}. לתקן בחשבשבת.`.slice(0, 900)}, 'todo', 'high', 'admin', ${israelYmd()}::date, ${israelYmd()}::date)
    `;
  }
  return { returned };
}

/** ביטול קבלה: ההחזרות למלאי של התעודה מתבטלות, והרישום של הנהג נמחק (התעודה חוזרת להונפקה) */
export async function undoPartial(sql: Sql, plantId: string, userId: string, deliveryId: string): Promise<number> {
  const fixes = await sql<{ id: string }>`
    update stock_fixes set undone_at = now() where delivery_id = ${deliveryId} and plant_id = ${plantId} and undone_at is null returning id
  `;
  for (const f of fixes) await sql`update movements set undone_at = now(), undone_by = ${userId} where id = ${f.id} and plant_id = ${plantId} and undone_at is null`;
  const applied = await sql`select 1 from delivery_lines where delivery_id = ${deliveryId} and delivered_qty is not null and delivered_at is not null limit 1`;
  await sql`update delivery_lines set delivered_qty = null, delivered_reason = null, delivered_at = null, delivered_by = null where delivery_id = ${deliveryId} and delivered_qty is not null`;
  const doc = (await sql<{ hash_sent_at: string | null; doc_no: string }>`select hash_sent_at::text as hash_sent_at, doc_no from deliveries where id = ${deliveryId} and plant_id = ${plantId}`)[0];
  if (applied.length && doc?.hash_sent_at) {
    // חשבשבת כבר קיבלה את הכמות החלקית, ועכשיו התעודה חוזרת לכמות המלאה: שם מתקנים ביד
    const label = docLabel(doc.doc_no ?? "");
    await sql`
      insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date)
      values (${crypto.randomUUID()}, ${plantId}, ${`ביטול מסירה חלקית אחרי חשבשבת: ${label}`}, ${`הקבלה בוטלה והתעודה חזרה לכמות המלאה, אבל בחשבשבת נשארה הכמות החלקית. לתקן בחשבשבת.`}, 'todo', 'high', 'admin', ${israelYmd()}::date, ${israelYmd()}::date)
    `;
  }
  return fixes.length;
}

// ───────────── נייר

export async function addPaperProof(
  sql: Sql,
  a: { plantId: string; deliveryId: string; ref: string; mime: string; by: string; kind: "office" | "driver" },
): Promise<string> {
  const id = crypto.randomUUID();
  await sql`
    insert into delivery_paper_proofs (id, plant_id, delivery_id, ref, mime, uploaded_by, uploaded_kind)
    values (${id}, ${a.plantId}, ${a.deliveryId}, ${a.ref}, ${a.mime}, ${a.by}, ${a.kind})
  `;
  const doc = (await sql<{ doc_no: string; customer: string }>`select doc_no, customer from deliveries where id = ${a.deliveryId}`)[0]!;
  await sql`
    insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
    values (${crypto.randomUUID()}, ${a.plantId}, ${a.deliveryId}, 'note', ${`צילום של תעודה חתומה ביד ${a.kind === "driver" ? "מהטלפון" : "מהמשרד"} · ממתין לאישור מנהל`}, ${a.by})
  `;
  await sql`
    insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date)
    values (${crypto.randomUUID()}, ${a.plantId}, ${`לאשר תעודה חתומה ביד: ${docLabel(doc.doc_no)} · ${doc.customer}`}, ${`${a.by} העלה צילום. אישור בסידור משלוחים ← מסירה ונייר.`}, 'todo', 'normal', 'admin', ${israelYmd()}::date, ${israelYmd()}::date)
  `;
  return id;
}

/**
 * מנהל מאשר או דוחה צילום. אישור = POD בנייר (pod_method 'paper'): "נשלחה", תנועות בפקעות וסגירה (afterSigned), יוצאת מהסידורים,
 * ואפשר לבטל כמו חתימה. לא נכתבת חתימה דיגיטלית: pod_signer ו־pod_data ריקים, pod_signed_at לא נקבע.
 * בוט — נדחה תמיד (גם אם יקראו לפונקציה ישירות).
 */
export async function decidePaperProof(
  sql: Sql,
  member: DeliveryActor,
  data: { id: string; approve: boolean; note: string },
): Promise<{ docNo: string; approved: boolean; closedJobs: string[]; trucks: { deviceId: string; day: string }[] }> {
  if (isBot(member)) throw new MesError("רק אדם מאשר תעודה שנחתמה ביד");
  const proof = (await sql<{ id: string; delivery_id: string; mime: string; reviewed_at: string | null }>`
    select id, delivery_id, mime, reviewed_at::text as reviewed_at from delivery_paper_proofs where id = ${data.id} and plant_id = ${member.plantId} for update
  `)[0];
  if (!proof) throw new MesError("הצילום לא נמצא");
  if (proof.reviewed_at) throw new MesError("כבר הוחלט על הצילום הזה");
  const doc = (await sql<{ id: string; doc_no: string; status: string; pod_name: string }>`
    select id, doc_no, status, pod_name from deliveries where id = ${proof.delivery_id} and plant_id = ${member.plantId} for update
  `)[0]!;
  const label = docLabel(doc.doc_no);
  await sql`
    update delivery_paper_proofs set reviewed_at = now(), reviewed_by = ${member.displayName}, decision = ${data.approve ? "approved" : "rejected"}, review_note = ${data.note}
    where id = ${proof.id}
  `;
  if (!data.approve) {
    await sql`
      insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
      values (${crypto.randomUUID()}, ${member.plantId}, ${doc.id}, 'note', ${`צילום התעודה החתומה ביד נדחה${data.note ? `: ${data.note}` : ""}`.slice(0, 500)}, ${member.displayName})
    `;
    return { docNo: label, approved: false, closedJobs: [], trucks: [] };
  }
  if (doc.status !== "issued" || doc.pod_name !== "") throw new MesError(doc.status === "shipped" ? `${label} כבר נחתמה` : `${label} לא במצב שמקבל חתימה (${doc.status})`);
  await sql`
    update deliveries
    set pod_name = ${`תעודה חתומה ביד · צילום אושר ע״י ${member.displayName}`}, pod_mime = ${proof.mime}, pod_data = '', pod_signer = '', pod_signed_at = null,
        pod_method = 'paper', pod_device_id = null, pod_gaps = '[]'::jsonb, status = 'shipped', shipped_at = now(), shipped_by_name = ${member.displayName}
    where id = ${doc.id}
  `;
  await sql`
    insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
    values (${crypto.randomUUID()}, ${member.plantId}, ${doc.id}, 'ship', ${`נמסרה · תעודה חתומה ביד, הצילום אושר${data.note ? ` (${data.note})` : ""}`.slice(0, 500)}, ${member.displayName})
  `;
  const { afterSigned } = await import("@/lib/mes/api/delivery");
  const closed = await afterSigned(member.plantId, member.userId, doc, "תעודה חתומה ביד, צילום אושר", sql);
  await sql`update deliveries set pod_closed_wos = ${JSON.stringify(closed.ids)}::jsonb where id = ${doc.id}`;
  const trucks = await sql<{ device_id: string; day: string }>`
    delete from truck_assignments where delivery_id = ${doc.id} and day >= ${israelYmd()}::date returning device_id, day::text as day
  `;
  return { docNo: label, approved: true, closedJobs: closed.woNos, trucks: trucks.map((t) => ({ deviceId: t.device_id, day: t.day })) };
}

export type PaperProofRow = { id: string; deliveryId: string; docNo: string; customer: string; ref: string; mime: string; by: string; kind: string; at: string; hours: number };
export type PaperException = { deliveryId: string; docNo: string; customer: string; issuedAt: string; hours: number; truck: string; proof: boolean };

export async function openPaperProofs(sql: Sql, plantId: string): Promise<PaperProofRow[]> {
  const rows = await sql<{ id: string; delivery_id: string; doc_no: string; customer: string; ref: string; mime: string; uploaded_by: string; uploaded_kind: string; uploaded_at: string; hours: number }>`
    select p.id, p.delivery_id, d.doc_no, d.customer, p.ref, p.mime, p.uploaded_by, p.uploaded_kind, p.uploaded_at::text as uploaded_at,
           (extract(epoch from now() - p.uploaded_at) / 3600)::float8 as hours
    from delivery_paper_proofs p join deliveries d on d.id = p.delivery_id
    where p.plant_id = ${plantId} and p.reviewed_at is null
    order by p.uploaded_at limit 100
  `;
  return rows.map((r) => ({ id: r.id, deliveryId: r.delivery_id, docNo: docLabel(r.doc_no), customer: r.customer, ref: r.ref, mime: r.mime, by: r.uploaded_by, kind: r.uploaded_kind, at: r.uploaded_at, hours: Math.floor(Number(r.hours)) }));
}

/**
 * חריגים (החלטת בעלים 8, 22.11: N שעות, ברירת מחדל 72): תעודה שהונפקה ולא נחתמה יותר מ־N שעות. בניסיון — רק של משאית שבניסיון.
 * קריאה בלבד: לא פותח משימות ולא משנה מצב.
 */
export async function paperExceptions(sql: Sql, plantId: string): Promise<PaperException[]> {
  const s = await logixSettingsOf(sql, plantId);
  if (s.mode === "off") return [];
  const today = israelYmd();
  const rows = await sql<{ id: string; doc_no: string; customer: string; issued_at: string; hours: number; truck: string | null; proof: boolean }>`
    select d.id, d.doc_no, d.customer, d.issued_at::text as issued_at, (extract(epoch from now() - d.issued_at) / 3600)::float8 as hours,
           (select v.name from truck_assignments a join driver_devices v on v.id = a.device_id where a.delivery_id = d.id order by a.day desc limit 1) as truck,
           exists (select 1 from delivery_paper_proofs p where p.delivery_id = d.id and p.reviewed_at is null) as proof
    from deliveries d
    where d.plant_id = ${plantId} and d.kind = 'note' and d.status = 'issued' and d.pod_name = ''
      and d.issued_at < now() - make_interval(hours => ${s.paperHours})
      and (${s.mode} = 'on' or exists (
        select 1 from truck_assignments a join driver_devices v on v.id = a.device_id
        where a.delivery_id = d.id and v.logix_trial_until >= ${today}::date
      ))
    order by d.issued_at limit 200
  `;
  return rows.map((r) => ({ deliveryId: r.id, docNo: docLabel(r.doc_no), customer: r.customer, issuedAt: r.issued_at, hours: Math.floor(Number(r.hours)), truck: r.truck ?? "", proof: r.proof }));
}

// ───────────── שער חשבשבת (החלטת בעלים 3)

export async function hashGateOn(sql: Sql, plantId: string): Promise<boolean> {
  return (await logixSettingsOf(sql, plantId)).hashGate;
}

export type GateRow = { id: string; docNo: string; customer: string; status: string; podMethod: string; issuedAt: string; why: string };

/**
 * דוח, קריאה בלבד: תעודות שממתינות לחשבשבת ושהשער היה עוצר (גם כשהשער כבוי — כדי לראות מה ייעצר לפני שמדליקים).
 * אותו כלל של hashGateBlock. לא כותב כלום, לא לחשבשבת ולא למסד.
 */
export async function hashGateReport(sql: Sql, plantId: string): Promise<GateRow[]> {
  const rows = await sql<{ id: string; doc_no: string; customer: string; status: string; kind: string; pod_name: string; pod_method: string; hash_release_at: string | null; issued_at: string | null }>`
    select id, doc_no, customer, status, kind, pod_name, coalesce(pod_method, '') as pod_method, hash_release_at::text as hash_release_at, issued_at::text as issued_at
    from deliveries
    where plant_id = ${plantId} and status in ('issued', 'shipped') and hash_sent_at is null and kind = 'note'
    order by doc_date, doc_no limit 500
  `;
  return rows.flatMap((r) => {
    const why = hashGateBlock({ kind: r.kind, status: r.status, podName: r.pod_name, podMethod: r.pod_method, hashReleaseAt: r.hash_release_at });
    return why ? [{ id: r.id, docNo: docLabel(r.doc_no), customer: r.customer, status: r.status, podMethod: r.pod_method, issuedAt: r.issued_at ?? "", why }] : [];
  });
}

/** מנהל מאשר לשלוח לחשבשבת בלי חתימה. לא POD ולא חתימה: רק היתר לשער. בוט — נדחה */
export async function releaseHash(sql: Sql, member: DeliveryActor, data: { id: string; reason: string }): Promise<{ docNo: string }> {
  if (isBot(member)) throw new MesError("רק אדם מאשר מעבר לחשבשבת בלי חתימה");
  if (data.reason.trim().length < 3) throw new MesError("כותבים למה התעודה עוברת לחשבשבת בלי חתימה");
  const rows = await sql<{ doc_no: string }>`
    update deliveries set hash_release_at = now(), hash_release_by = ${member.displayName}, hash_release_reason = ${data.reason.trim()}
    where id = ${data.id} and plant_id = ${member.plantId} and kind = 'note' and status in ('issued', 'shipped') and hash_sent_at is null and hash_release_at is null
    returning doc_no
  `;
  if (!rows[0]) throw new MesError("התעודה לא ממתינה לחשבשבת, או שכבר אושרה");
  await sql`
    insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
    values (${crypto.randomUUID()}, ${member.plantId}, ${data.id}, 'note', ${`אושר מעבר לחשבשבת בלי חתימה: ${data.reason.trim()}`.slice(0, 500)}, ${member.displayName})
  `;
  return { docNo: docLabel(rows[0].doc_no) };
}
