/**
 * LOGIX שלב 1, דוחות בקריאה בלבד (מתג logix.report, כבוי כברירת מחדל; audit/LOGIX-plan-for-GPT.md צעד ב):
 * דוח ההגירה (ערב 1) והשוואה יומית בין הישן לטבלת השריון (ערב 3). לא כותבים כלום ולא בוחרים צד בכפילות.
 */
import { type Sql } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";
import { CLAIM_CLASS_LABEL, classifyClaims, compareClaims, type Claim, type ClaimClass, type ClaimDiff, type ClaimRow } from "@/lib/mes/rules/pallet-claims";
import { PALLET_STATES, PALLET_STATE_LABEL, palletState, type PalletState } from "@/lib/mes/rules/pallet-state";
import { palletFacts, plannedParts, switchOn } from "@/lib/mes/pallet-reserve.server";
import type { PlanStop } from "@/lib/mes/rules/route-plan";

/** תקרה לנקודות GPS של משאית אחת ליום בקריאה (הראשונות של היום: מספיק כדי למצוא את היציאה מהמפעל). LOGIX-4 */
export const POINTS_PER_TRUCK = 3000;

export type ReserveReportRow = ClaimRow & { jobNo: string; customer: string; truck: string; palletNos: string[] };
export type ReserveReport = {
  today: string;
  counts: { cls: ClaimClass; label: string; n: number }[];
  rows: ReserveReportRow[];
  duplicates: { woId: string; woNo: string; jobNo: string; claims: { orderId: string; part: number }[] }[];
  noteDays: { deliveryId: string; docNo: string; customer: string; assignments: { day: string; truck: string }[] }[];
  states: { state: PalletState; label: string; n: number }[];
  reviews: { id: string; kind: string; subjectId: string; woNo: string; held: string; createdAt: string }[];
  shadowOn: boolean;
  /** יש הגדרת QA במפעל (truck_settings.logix_qa). בלעדיה הלשונית לא קוראת ל־palletQaView (LOGIX-4) */
  qa: boolean;
  /** DISPATCH-V2: שריון לפי כמות — "שמור לסידור" (qty_reservations), עם מה שכבר נסרק */
  holds: import("@/lib/mes/pallet-reserve.server").QtyHoldView[];
};

async function oldClaims(sql: Sql, plantId: string, today: string) {
  const parts = await plannedParts(sql, plantId);
  const orderIds = [...new Set(parts.map((p) => p.orderId))];
  const facts = await palletFacts(sql, plantId, orderIds, parts.flatMap((p) => p.woIds));
  const { rows, duplicates } = classifyClaims(parts, facts, today);
  return { parts, facts, rows, duplicates };
}

/** התביעות שהישן אומר: מה שחלק "מחזיק" היום (כמו syncOrder), בלי כוונות, בלי סותרות ובלי ימים שעברו */
export const heldByParts = (rows: ClaimRow[], today: string) => rows.filter((r) => r.cls !== "intent" && r.cls !== "conflicting" && r.day >= today);

/**
 * דוח ההגירה: כל שיבוץ פקע בלוח ממוין, כפילויות, תעודות ביותר מיום אחד, ומצב לכל משטח.
 * "בדרך" רק עם הוכחה למשטח הזה וגם יציאה של המשאית מהמפעל. הוכחה = סריקת טעינה ביום התעודה (pallet_loads), או שהתעודה
 * בסידור המאושר שהטלפון של הנהג קיבל (truck_day_plans.received_at, נכתב ב־/api/driver/plan); אז היציאה נספרת רק מנקודות
 * שאחרי הקבלה, כמו במצב הנסיעה (logix.server.ts tripStates).
 * "חזר" רק ממה שכבר נרשם: (1) אדם לחץ "הסחורה כאן, לשבץ מחדש" (delivery_actions.replanHere) אחרי היום האחרון שהתעודה שובצה בו,
 * והיא עוד לא שובצה מחדש; (2) התעודה נחתמה והנהג רשם שמההזמנה של המשטח לא נמסר כלום (delivery_lines.delivered_qty = 0 בכל
 * השורות שלה, אחרי שהוחל: delivered_at). מסירה חלקית שנמסר בה משהו נרשמת בכמות לשורה ולא למשטח, ולכן אי אפשר לדעת איזה משטח
 * חזר: המשטחים שלה נשארים "נמסר". ביטול תעודה אחרי טעינה לא נחשב: אין רישום שהמשאית יצאה איתה.
 */
export async function reserveReport(sql: Sql, plantId: string): Promise<ReserveReport> {
  const today = israelYmd();
  const { facts, rows, duplicates } = await oldClaims(sql, plantId, today);
  const orderIds = [...new Set(rows.map((r) => r.orderId))];
  const [orders, devices, assigns, notePallets, reviews, shadowOn, active, loadRows, plans, replans, qaOnRow] = await Promise.all([
    sql<{ id: string; job_no: string; customer: string }>`select id, job_no, customer from orders where plant_id = ${plantId} and id = any(${orderIds}::text[])`,
    sql<{ id: string; name: string }>`select id, name from driver_devices where plant_id = ${plantId}`,
    sql<{ delivery_id: string; day: string; device_id: string; doc_no: string; customer: string; approved_at: string | null }>`
      select ta.delivery_id, ta.day::text as day, ta.device_id, d.doc_no, d.customer, p.approved_at::text as approved_at
      from truck_assignments ta join deliveries d on d.id = ta.delivery_id
      left join truck_day_plans p on p.plant_id = ta.plant_id and p.device_id = ta.device_id and p.day = ta.day and p.status = 'approved'
      where d.plant_id = ${plantId} and d.status = 'issued' order by ta.delivery_id, ta.day
    `,
    sql<{ wo_id: string; delivery_id: string; status: "draft" | "issued" | "shipped"; pod_method: string; issued_day: string | null; stage: string | null; none_delivered: boolean }>`
      select dp.wo_id, d.id as delivery_id, d.status, coalesce(d.pod_method, '') as pod_method, (d.issued_at at time zone 'Asia/Jerusalem')::date::text as issued_day,
        (select s.center_id from route_steps s where s.work_order_id = dp.wo_id and s.status = 'active' order by s.seq limit 1) as stage,
        (d.status = 'shipped'
          and exists (select 1 from delivery_lines l where l.delivery_id = d.id and l.order_id = dp.order_id)
          and not exists (select 1 from delivery_lines l where l.delivery_id = d.id and l.order_id = dp.order_id and (l.delivered_at is null or coalesce(l.delivered_qty, 0) > 0))) as none_delivered
      from delivery_pallets dp join deliveries d on d.id = dp.delivery_id
      where d.plant_id = ${plantId} and (d.status in ('draft', 'issued') or (d.status = 'shipped' and d.shipped_at > now() - interval '1 day'))
    `,
    sql<{ id: string; kind: string; subject_id: string; details: Record<string, unknown>; created_at: string }>`
      select id, kind, subject_id, details, created_at::text as created_at from duplicate_review where plant_id = ${plantId} and decided_at is null order by created_at desc limit 200
    `,
    switchOn(sql, plantId, "logix.shadow"),
    sql<{ pallet_id: string; kind: "part" | "note" }>`select pallet_id, kind from pallet_reservations where plant_id = ${plantId} and released_at is null`,
    sql<{ wo_id: string; day: string }>`select wo_id, day::text as day from pallet_loads where plant_id = ${plantId} and day >= ${today}::date - 7`,
    // הסידור המאושר של היום שהטלפון של הנהג כבר קיבל
    sql<{ device_id: string; stops: PlanStop[]; received_at: string }>`
      select device_id, stops, received_at::text as received_at from truck_day_plans
      where plant_id = ${plantId} and day = ${today}::date and status = 'approved' and received_at is not null
    `,
    // "הסחורה כאן, לשבץ מחדש": רק אדם, רק פעולה שהצליחה (אותו תנאי כמו note-day.server.ts unconfirmedNotes)
    sql<{ ids: string[]; at: string }>`
      select ids, at::text as at from delivery_actions
      where plant_id = ${plantId} and action = 'replanHere' and ok and actor_kind = 'user' and at > now() - interval '60 days'
    `,
    sql<{ qa: string | null }>`select logix_qa as qa from truck_settings where plant_id = ${plantId}`,
  ]);
  const qaFlag = Boolean(qaOnRow[0]?.qa);
  const order = new Map(orders.map((o) => [o.id, o]));
  const truck = (id: string | null) => devices.find((d) => d.id === id)?.name ?? "";
  const woNo = new Map(facts.map((f) => [f.woId, f.woNo]));

  // תעודה שמשובצת ביותר מיום אחד: הבעלים מחליט על כל אחת (תשובת הבעלים 19.11), לא מנקים
  const byNote = new Map<string, typeof assigns>();
  for (const a of assigns) byNote.set(a.delivery_id, [...(byNote.get(a.delivery_id) ?? []), a]);
  const noteDays = [...byNote.values()]
    .filter((list) => new Set(list.map((a) => a.day)).size > 1)
    .map((list) => ({ deliveryId: list[0]!.delivery_id, docNo: list[0]!.doc_no, customer: list[0]!.customer, assignments: list.map((a) => ({ day: a.day, truck: truck(a.device_id) })) }));

  // יציאה מהמפעל היום, למשאיות שיש להן תעודה היום (נקודה ראשונה רחוקה מ־500 מ׳). קריאה אחת לכל המשאיות, רק של המפעל
  const noteDay = new Map<string, string>();
  for (const a of assigns) if (!noteDay.has(a.delivery_id) || a.day > noteDay.get(a.delivery_id)!) noteDay.set(a.delivery_id, a.day);
  const todaysDevices = [...new Set(assigns.filter((a) => a.day === today).map((a) => a.device_id))];
  const planOf = new Map(plans.map((p) => [p.device_id, { receivedAt: Date.parse(p.received_at), notes: new Set((p.stops ?? []).filter((x) => !x.blocked && !x.skipped).flatMap((x) => x.noteIds ?? [])) }]));
  /** המשאית יצאה היום */
  const departed = new Set<string>();
  /** המשאית יצאה אחרי שהנהג קיבל את הסידור */
  const departedWithPlan = new Set<string>();
  if (todaysDevices.length) {
    const [{ departedAt }, { truckSettings }] = await Promise.all([import("@/lib/mes/deliveries.server"), import("@/lib/mes/truck-plan.server")]);
    const s = await truckSettings(sql, plantId);
    const depot = s.depotLat !== null && s.depotLng !== null ? { lat: s.depotLat, lng: s.depotLng } : null;
    const points = depot
      ? await sql<{ device_id: string; at: string; lat: number; lng: number }>`
          select device_id, at, lat, lng from (
            select device_id, at::text as at, lat, lng, row_number() over (partition by device_id order by truck_points.at) as rn
            from truck_points
            where plant_id = ${plantId} and device_id = any(${todaysDevices}::text[]) and (at at time zone 'Asia/Jerusalem')::date = ${today}::date
          ) t
          where rn <= ${POINTS_PER_TRUCK}
          order by device_id, rn
        `
      : [];
    for (const d of todaysDevices) {
      const mine = points.filter((p) => p.device_id === d).map((p) => ({ at: p.at, lat: Number(p.lat), lng: Number(p.lng) }));
      if (departedAt(mine, depot)) departed.add(d);
      const plan = planOf.get(d);
      if (plan && departedAt(mine.filter((p) => Date.parse(p.at) >= plan.receivedAt), depot)) departedWithPlan.add(d);
    }
  }
  const approvedAt = new Map(assigns.map((a) => [`${a.delivery_id}|${a.day}`, a.approved_at]));
  /** אדם רשם שהסחורה כאן אחרי היום האחרון (שעבר) שהתעודה שובצה בו */
  const cameBack = (deliveryId: string, day: string) => {
    if (!day || day >= today) return false;
    const approved = approvedAt.get(`${deliveryId}|${day}`);
    const since = approved ? Date.parse(approved) : Date.parse(`${day}T00:00:00Z`);
    return replans.some((r) => Array.isArray(r.ids) && r.ids.includes(deliveryId) && Date.parse(r.at) > since);
  };
  const loads = new Set(loadRows.map((l) => `${l.wo_id}|${l.day}`));
  const claimOf = new Map<string, "part" | "note">();
  if (shadowOn) for (const a of active) claimOf.set(a.pallet_id, a.kind);
  else for (const r of heldByParts(rows, today)) for (const w of r.pallets) claimOf.set(w, "part");

  const { qaStates } = await import("@/lib/mes/logix-qa.server");
  const qa = await qaStates(sql, plantId, [...new Set([...notePallets.map((n) => n.wo_id), ...facts.map((f) => f.woId)])]);
  const count = new Map<PalletState, number>();
  const add = (s: PalletState) => count.set(s, (count.get(s) ?? 0) + 1);
  const seen = new Set<string>();
  for (const n of notePallets) {
    if (seen.has(n.wo_id)) continue;
    seen.add(n.wo_id);
    const day = noteDay.get(n.delivery_id) ?? n.issued_day ?? "";
    const dev = assigns.find((a) => a.delivery_id === n.delivery_id && a.day === day)?.device_id ?? "";
    const loaded = loads.has(`${n.wo_id}|${day}`);
    const driverHasPlan = Boolean(dev) && day === today && Boolean(planOf.get(dev)?.notes.has(n.delivery_id));
    const st = palletState({
      stage: n.stage === "ship" ? "ship" : n.stage ? "production" : "gone",
      qa: qa.get(n.wo_id) ?? "none",
      claim: claimOf.get(n.wo_id) ?? "note",
      note: { status: n.status, podMethod: n.pod_method, day },
      loaded,
      driverHasPlan,
      // סריקת טעינה: כל יציאה היום. רק סידור שהנהג קיבל: יציאה אחרי הקבלה
      departed: Boolean(dev) && day === today && (loaded ? departed.has(dev) : departedWithPlan.has(dev)),
      returned: n.status === "shipped" ? Boolean(n.none_delivered) : n.status === "issued" && cameBack(n.delivery_id, day),
      today,
    });
    add(st.state);
  }
  for (const f of facts) {
    if (seen.has(f.woId) || f.noteId || f.inScan) continue;
    seen.add(f.woId);
    add(palletState({ stage: f.waiting ? "ship" : "production", qa: qa.get(f.woId) ?? "none", claim: claimOf.get(f.woId) ?? null, note: null, loaded: false, driverHasPlan: false, departed: false, returned: false, today }).state);
  }

  const classes = Object.keys(CLAIM_CLASS_LABEL) as ClaimClass[];
  return {
    today,
    counts: classes.map((cls) => ({ cls, label: CLAIM_CLASS_LABEL[cls], n: rows.filter((r) => r.cls === cls).length })),
    rows: rows.map((r) => ({ ...r, jobNo: order.get(r.orderId)?.job_no ?? "", customer: order.get(r.orderId)?.customer ?? "", truck: truck(r.deviceId), palletNos: r.pallets.map((w) => woNo.get(w) ?? w) })),
    duplicates: duplicates.map((d) => ({ ...d, woNo: woNo.get(d.woId) ?? "", jobNo: order.get(d.claims[0]?.orderId ?? "")?.job_no ?? "" })),
    noteDays,
    states: PALLET_STATES.map((s) => ({ state: s, label: PALLET_STATE_LABEL[s], n: count.get(s) ?? 0 })).filter((s) => s.n > 0),
    reviews: reviews.map((r) => ({ id: r.id, kind: r.kind, subjectId: r.subject_id, woNo: String(r.details?.woNo ?? ""), held: String(r.details?.held ?? ""), createdAt: r.created_at })),
    shadowOn,
    qa: qaFlag,
    holds: await (async () => {
      const r = await import("@/lib/mes/pallet-reserve.server");
      await r.sweepQtyHolds(sql, plantId);
      return r.qtyHoldsView(sql, plantId);
    })(),
  };
}

export type ReserveCompare = { today: string; shadowOn: boolean; oldCount: number; newCount: number; same: number; diffs: ClaimDiff[]; more: number };

/**
 * השוואה יומית: הישן (wo_ids של החלקים + משטחי תעודות שהונפקו) מול התביעות הפעילות בטבלה החדשה.
 * כשהן שוות כמה ימים ברצף — אפשר לעבור לצעד ג (המסכים קוראים מהחדש).
 */
export async function reserveCompare(sql: Sql, plantId: string): Promise<ReserveCompare> {
  const today = israelYmd();
  const { rows } = await oldClaims(sql, plantId, today);
  const old: Claim[] = heldByParts(rows, today).flatMap((r) => r.pallets.map((w) => ({ woId: w, orderId: r.orderId, kind: "part" as const, part: r.part, deliveryId: null, day: r.day, deviceId: r.deviceId })));
  const [notes, active, shadowOn] = await Promise.all([
    sql<{ wo_id: string; order_id: string; delivery_id: string }>`
      select dp.wo_id, dp.order_id, dp.delivery_id from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where d.plant_id = ${plantId} and d.status = 'issued'
    `,
    sql<{ pallet_id: string; order_id: string; kind: "part" | "note"; part: number | null; delivery_id: string | null; day: string | null; device_id: string | null }>`
      select r.pallet_id, r.order_id, r.kind, r.part, r.delivery_id, r.day::text as day, r.device_id from pallet_reservations r
      left join deliveries d on d.id = r.delivery_id
      where r.plant_id = ${plantId} and r.released_at is null and (r.kind = 'part' or d.status = 'issued')
    `,
    switchOn(sql, plantId, "logix.shadow"),
  ]);
  for (const n of notes) old.push({ woId: n.wo_id, orderId: n.order_id, kind: "note", part: null, deliveryId: n.delivery_id, day: null, deviceId: null });
  const now = active.map((r): Claim => ({ woId: r.pallet_id, orderId: r.order_id, kind: r.kind, part: r.part === null ? null : Number(r.part), deliveryId: r.delivery_id, day: r.day, deviceId: r.device_id }));
  const { same, diffs } = compareClaims(old, now);
  return { today, shadowOn, oldCount: old.length, newCount: now.length, same, diffs: diffs.slice(0, 300), more: Math.max(0, diffs.length - 300) };
}
