/**
 * הצד של השרת שאפליקציית הנהג מדברת איתו (server-only). כתובות תחת /api/driver/:
 *   POST pair    { code }  חיבור טלפון בקוד שמנהל יצר בניהול → משאיות. בלי מפתח. מחזיר מפתח, פעם אחת.
 *   POST request { name, model }  בקשת חיבור מהטלפון עצמו, בלי קוד. מחזיר סוד לבקשה, פעם אחת. מנהל מאשר בניהול → משאיות.
 *   POST claim   { secret }  האם הבקשה אושרה. אחרי אישור מחזיר מפתח, פעם אחת; אחרת waiting, rejected או expired.
 *   POST hello   בדיקה שהטלפון עדיין מחובר.
 *   POST note    { query }  תעודה לפי מה שנסרק או הוקלד: לקוח, כתובת ושורות, בלי מחירים.
 *   POST sign    { query או queries, signer, png, at, lat, lng, accuracy, method }  חתימה שסוגרת את התעודה, או כמה תעודות שנסרקו לרשימה בחתימה אחת. שליחה חוזרת של אותה חתימה לא משנה כלום.
 *   POST missed  { query, reason, at, lat, lng }  לא נמסר: התעודה נשארת פתוחה, ובמשרד נפתחת משימה.
 *   POST plan    הסידור המאושר של היום: תחנות, שעת הגעה, ומה כבר נחתם.
 *   POST replan  { lat, lng }  "חשב מחדש" מהמיקום הנוכחי, רק בלחיצה. פעם ב־3 דקות לכל היותר.
 *   POST photo   { query, kind, at, jpeg }  צילום לתעודה. נשמר ב־Blob, ואותו צילום לא נכתב פעמיים.
 *   POST waiting  משטחים בממתין למשלוח שעוד לא בתעודה או בטיוטה (בעלים 16.11: "לבחור מתוך ממתין למשלוח").
 *   POST find-places { text }  (חיפוש מקום כמו בווייז: { state: "ok" | "disabled" | "limit", places: [{ name, address, lat, lng }] })
 *   POST pick-stop { ids, pick }  (נדרשת בחירת כתובת: בחירת כתובת לתחנה לפני חתימה; sign / partial בלי בחירה מחזירים 409 address_pick_required)
 *   POST load    { codes, picks? }  (תשובה: added, refused, needPick — לקוח שנדרשת בו בחירת כתובת, drafts)  משטחים לטיוטות של המשאית, לפי מספר או שלט שנסרק. POST unload { woNo }, POST loads: הטיוטות.
 *   POST send    שליחת הטיוטות למשרד לאישור: התעודה לא יוצאת מהטלפון.
 *   POST count   { counted }  הנהג מאשר כמה משטחים ספר על המשאית, מול התעודות של הסידור.
 *   POST points  { points: [{ at, lat, lng, accuracy, speed, battery }] }  נקודות מיקום. נקודה קיימת לא נכתבת שוב.
 *   POST partial { query, lines? }  מסירה חלקית לפני החתימה (LOGIX שלב 3): בלי lines — השורות; lines [{ lineId, delivered, reason }] — נשמר.
 *                רק כשהמתג דולק למשאית (truck_settings.logix_partial + driver_devices.logix_trial_until). אחרת 409.
 * כל בקשה מלבד pair, request ו־claim עם Authorization: Bearer <מפתח>. טלפון שנותק: 401, והוא מפסיק לעבוד מיד.
 */
import { randomBytes } from "node:crypto";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { afterSigned } from "@/lib/mes/api/delivery";
import { hashToken } from "@/lib/mes/print-agent";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { findNoteId } from "@/lib/mes/api/sign-many";
import { MAX_SIGN_NOTES, sharedSignNote } from "@/lib/mes/rules/sign-many";
import { computePlan } from "@/lib/mes/truck-plan.server";
import { saveDataUrl } from "@/lib/mes/files/blob.server";
import { discardPod, storePod } from "@/lib/mes/files/pod-store.server";
import { MesError, plantHasModule } from "@/lib/mes/api/core";
import type { PlanStop } from "@/lib/mes/rules/route-plan";
import { confirmCount, expectedPallets, loadPallets, myLoads, sendLoads, unloadPallet, waitingPallets } from "@/lib/mes/driver-load.server";
import { createRouteRequest, decideRouteRequest, lastRequest, noticeOutOfOrder, openRequest, orderByKeys } from "@/lib/mes/dispatch.server";
import { addPaperProof, applyPartial, driverPartial, paperOnFor, partialOnFor } from "@/lib/mes/logix-partial.server";
import { extShipmentsFor, setShipmentStatusCore } from "@/lib/mes/api/ext-shipments";
import { addressOneLine } from "@/lib/mes/rules/delivery-pack";
import { assertNoPickNeeded, pickNeeds, pickStopCore, stopPick } from "@/lib/mes/driver-address-pick.server";

type Device = { id: string; plant_id: string; name: string; created_by: string };

const MAX_PNG = 400_000;
/** דיוק GPS שמספיק כדי לתקן מקום אספקה */
const PLACE_FIX_M = 50;
const KEEP_POINTS_DAYS = 30;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

async function deviceFrom(request: Request): Promise<Device | null> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!/^ndr_[0-9a-f]{48}$/.test(token)) return null;
  const sql = await getSql();
  const rows = await sql<Device>`
    select id, plant_id, name, created_by from driver_devices where token_hash = ${await hashToken(token)} and revoked_at is null
  `;
  return rows[0] ?? null;
}

async function body(request: Request): Promise<Record<string, unknown>> {
  try {
    const value = (await request.json()) as unknown;
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const inIsraelArea = (lat: number | null, lng: number | null) => lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

function instant(v: unknown): string | null {
  const t = Date.parse(text(v, 40));
  // שעון טלפון שגוי לא מקבע זמן בעתיד הרחוק
  return Number.isFinite(t) && t <= Date.now() + 10 * 60_000 ? new Date(t).toISOString() : null;
}

async function pair(input: Record<string, unknown>): Promise<Response> {
  const code = text(input.code, 12).toUpperCase().replace(/\s+/g, "");
  // 6 ספרות מ־17.11; קודים ישנים של אותיות וספרות עדיין עובדים עד שפגים
  if (!/^([A-HJ-NP-Z2-9]{6}|\d{6})$/.test(code)) return json({ error: "bad_code" }, 400);
  const token = `ndr_${randomBytes(24).toString("hex")}`;
  const sql = await getSql();
  const rows = await sql<{ name: string }>`
    update driver_devices set token_hash = ${await hashToken(token)}, pair_code = null, pair_expires = null, last_seen = now()
    where pair_code = ${code} and pair_expires > now() and revoked_at is null
    returning name
  `;
  if (!rows[0]) return json({ error: "bad_code" }, 400);
  return json({ token, name: rows[0].name });
}

/** בקשה פתוחה לשעתיים. יותר מזה בשעה האחרונה, מכל הטלפונים יחד, לא נפתחות (מי שמוריד את האפליקציה לא מציף את המשרד) */
const REQUEST_HOURS = 2;
const MAX_OPEN_REQUESTS = 20;

async function requestPair(input: Record<string, unknown>): Promise<Response> {
  const name = text(input.name, 60);
  if (!name) return json({ error: "no_name" }, 400);
  const sql = await getSql();
  const open = Number((await sql<{ n: number }>`select count(*)::int as n from driver_pair_requests where created_at > now() - interval '1 hour'`)[0]?.n ?? 0);
  if (open >= MAX_OPEN_REQUESTS) return json({ error: "too_many" }, 429);
  const secret = `ndq_${randomBytes(24).toString("hex")}`;
  // קוד אימות: מופיע בטלפון וליד הבקשה במשרד, והמאשר משווה ביניהם
  const match = String(1000 + (randomBytes(2).readUInt16BE(0) % 9000));
  await sql`
    insert into driver_pair_requests (id, secret_hash, name, phone_model, expires_at, match_code)
    values (${crypto.randomUUID()}, ${await hashToken(secret)}, ${name}, ${text(input.model, 80)}, now() + make_interval(hours => ${REQUEST_HOURS}), ${match})
  `;
  return json({ secret, name, match });
}

async function claimPair(input: Record<string, unknown>): Promise<Response> {
  const secret = text(input.secret, 80);
  if (!/^ndq_[0-9a-f]{48}$/.test(secret)) return json({ error: "bad_secret" }, 400);
  const sql = await getSql();
  const hash = await hashToken(secret);
  const row = (await sql<{ id: string; device_id: string | null; plant_id: string | null; rejected: boolean; decided: boolean; claimed: boolean; expired: boolean }>`
    select id, device_id, plant_id, rejected, decided_at is not null as decided, claimed_at is not null as claimed, expires_at < now() as expired
    from driver_pair_requests where secret_hash = ${hash}
  `)[0];
  if (!row || row.claimed) return json({ status: "expired" });
  if (row.rejected) return json({ status: "rejected" });
  if (!row.decided) return json({ status: row.expired ? "expired" : "waiting" });
  const token = `ndr_${randomBytes(24).toString("hex")}`;
  const result = await withTransaction(async (tx) => {
    // מפתח פעם אחת: רק הקריאה הראשונה אחרי האישור מסמנת את הבקשה
    const claimed = await tx`update driver_pair_requests set claimed_at = now() where id = ${row.id} and claimed_at is null returning id`;
    if (!claimed[0]) return null;
    return (await tx<{ name: string }>`
      update driver_devices set token_hash = ${await hashToken(token)}, pair_code = null, pair_expires = null, last_seen = now()
      where id = ${row.device_id} and plant_id = ${row.plant_id} and revoked_at is null returning name
    `)[0] ?? null;
  });
  if (!result) return json({ status: "expired" });
  return json({ status: "approved", token, name: result.name });
}

/** מה שנסרק או הוקלד — משותף למסך המחסן (api/sign-many) */
const findNote = findNoteId;

async function note(device: Device, input: Record<string, unknown>): Promise<Response> {
  const sql = await getSql();
  const id = await findNote(sql, device.plant_id, text(input.query, 200));
  if (!id) return json({ error: "not_found" }, 404);
  const doc = (
    await sql<{ doc_no: string; customer: string; ship_address: string; ship_info: string; status: string; pod_signer: string; pod_name: string; shipped_at: string | null }>`
      select doc_no, customer, ship_address, ship_info, status, pod_signer, pod_name, shipped_at::text as shipped_at from deliveries where id = ${id} and plant_id = ${device.plant_id}
    `
  )[0];
  if (!doc) return json({ error: "not_found" }, 404);
  const lines = await sql<{ item_code: string; description: string; qty: number }>`
    select item_code, description, qty from delivery_lines where delivery_id = ${id} order by item_code
  `;
  return json({
    id,
    docNo: docLabel(doc.doc_no),
    customer: doc.customer,
    address: addressOneLine(doc.ship_address),
    info: doc.ship_info,
    status: doc.status,
    signedBy: doc.pod_signer || doc.pod_name,
    signedAt: doc.shipped_at,
    lines: lines.map((l) => ({ item: l.item_code, description: l.description, qty: Number(l.qty) })),
  });
}

const GAP_REASONS = new Set(["חסר בסחורה", "הלקוח החזיר", "פגום"]);

/** פער לפי שורה. שורה לא תקינה לא נכנסת */
function readGaps(value: unknown): { item: string; sent: number; received: number; reason: string }[] {
  if (!Array.isArray(value)) return [];
  return (value as Record<string, unknown>[]).slice(0, 60).flatMap((g) => {
    const item = text(g?.item, 80);
    const sent = num(g?.sent);
    const received = num(g?.received);
    const reason = text(g?.reason, 30);
    if (!item || sent === null || received === null || received < 0 || received > sent || !GAP_REASONS.has(reason)) return [];
    return [{ item, sent, received, reason }];
  });
}

type Signature = { signer: string; png: string; at: string; method: string; gaps: ReturnType<typeof readGaps>; lat: number | null; lng: number | null; accuracy: number | null; hasPlace: boolean };
type SignResult =
  | { ok: true; docNo: string; closedJobs: string[]; gaps?: number; again?: boolean }
  | { ok: false; reason: string; signedBy?: string; docNo?: string };

/**
 * חתימה אחת על תעודה אחת, בתוך הטרנזקציה. together = כל התעודות שנחתמות באותה חתימה (רשימה, בעלים 12.11.2026), לשורה בהיסטוריה.
 * אותה חתימה שנשלחה שוב אחרי ניתוק (אותו טלפון, אותו שם, אותו רגע): כבר נקלטה, ולא משנה כלום.
 */
async function signOne(sql: Sql, device: Device, id: string, s: Signature, together: string[], podData: string): Promise<SignResult> {
  const rows = await sql<{ id: string; doc_no: string }>`
    update deliveries
    set pod_name = ${`חתימה בטלפון · ${s.signer}`}, pod_mime = 'image/png', pod_data = ${podData}, pod_signer = ${s.signer}, pod_signed_at = ${s.at}::timestamptz,
        pod_lat = ${s.hasPlace ? s.lat : null}, pod_lng = ${s.hasPlace ? s.lng : null}, pod_accuracy = ${s.hasPlace ? s.accuracy : null}, pod_method = ${s.method}, pod_device_id = ${device.id},
        pod_gaps = ${JSON.stringify(s.gaps)}::jsonb, status = 'shipped', shipped_at = now(), shipped_by_name = ${device.name}
    where id = ${id} and plant_id = ${device.plant_id} and status = 'issued' and pod_name = ''
    returning id, doc_no
  `;
  const doc = rows[0];
  if (!doc) {
    const cur = (await sql<{ status: string; pod_device_id: string | null; pod_signed_at: string | null; pod_signer: string; pod_name: string; doc_no: string }>`
      select status, pod_device_id, pod_signed_at::text as pod_signed_at, pod_signer, pod_name, doc_no from deliveries where id = ${id}
    `)[0]!;
    if (cur.pod_device_id === device.id && cur.pod_signer === s.signer && cur.pod_signed_at && Date.parse(cur.pod_signed_at) === Date.parse(s.at)) return { ok: true, again: true, docNo: docLabel(cur.doc_no), closedJobs: [] };
    await sql`
      insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
      values (${crypto.randomUUID()}, ${device.plant_id}, ${id}, 'note', ${`חתימה נוספת בטלפון לא נקלטה: ${s.signer}, ${s.at}. מצב התעודה: ${cur.status}`}, ${device.name})
    `;
    return { ok: false, reason: cur.status === "cancelled" ? "cancelled" : cur.status === "draft" ? "draft" : "already", signedBy: cur.pod_signer || cur.pod_name, docNo: docLabel(cur.doc_no) };
  }
  const label = docLabel(doc.doc_no);
  await sql`
    insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
    values (${crypto.randomUUID()}, ${device.plant_id}, ${id}, 'ship', ${`נחתמה בטלפון ע״י ${s.signer}${s.method === "typed" ? " · בהקלדת מספר, בלי סריקה" : s.method === "plan" ? " · מתוך הסידור, בלי סריקה" : ""}${s.hasPlace ? "" : " · בלי מיקום"}${sharedSignNote(together, label)}`.slice(0, 500)}, ${device.name})
  `;
  if (s.hasPlace) {
    // כל חתימה היא גם נקודה במסלול, במקום המדויק
    await sql`insert into truck_points (device_id, plant_id, at, lat, lng, accuracy) values (${device.id}, ${device.plant_id}, ${s.at}::timestamptz, ${s.lat}, ${s.lng}, ${s.accuracy}) on conflict (device_id, at) do nothing`;
    // חתימה עם GPS מדויק מתקנת מקום שגוגל מצא רק בקירוב או לא מצא. מקום מדויק לא זז
    if (s.accuracy !== null && s.accuracy <= PLACE_FIX_M) {
      await sql`
        update customer_ship_locations set lat = ${s.lat}, lng = ${s.lng}, geo_quality = 'signed'
        where id = (select ship_location_id from deliveries where id = ${id}) and plant_id = ${device.plant_id} and (lat is null or geo_quality = 'approx')
      `;
    }
  }
  if (s.gaps.length > 0) {
    // מסירה חלקית שנרשמה לפני החתימה (LOGIX שלב 3): היתרה חוזרת למלאי גם כשיש פער. בלי רישום — לא עושה כלום
    await applyPartial(sql, device.plant_id, device.created_by, device.name, id);
    // פער: התעודה נסגרת עם סימון, הפקע נשארת פתוחה, והמשרד מחליט
    const summary = s.gaps.map((g) => `${g.item}: נשלחו ${g.sent}, התקבלו ${g.received} (${g.reason})`).join(" · ");
    await sql`
      insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
      values (${crypto.randomUUID()}, ${device.plant_id}, ${id}, 'note', ${`פער בקבלה: ${summary}`}, ${device.name})
    `;
    await sql`
      insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date)
      values (${crypto.randomUUID()}, ${device.plant_id}, ${`פער בקבלה: ${label}`}, ${`${device.name}, חתם ${s.signer}. ${summary}. הפקע נשארה פתוחה.`}, 'todo', 'high', 'admin', ${israelYmd()}::date, ${israelYmd()}::date)
    `;
    return { ok: true, docNo: label, closedJobs: [], gaps: s.gaps.length };
  }
  const closed = await afterSigned(device.plant_id, device.created_by, doc, `נחתמה בטלפון ${device.name}`, sql, device.name);
  await sql`update deliveries set pod_closed_wos = ${JSON.stringify(closed.ids)}::jsonb where id = ${id}`;
  return { ok: true, docNo: label, closedJobs: closed.woNos };
}

/**
 * חתימה. query — תעודה אחת, כמו קודם. queries — כמה תעודות שנסרקו לרשימה, וחתימה אחת לכולן (בעלים 12.11.2026).
 * הטלפון שולח גם בלי קליטה, אחרי שהסחורה כבר נמסרה, ולכן כל תעודה נבדקת לבד: מה שאפשר נחתם, ומה שלא — עם סיבה לכל אחת.
 * תעודה של לקוח אחר מהראשונה ברשימה לא נחתמת באותה חתימה (other_customer). פער רושמים רק בתעודה בודדת.
 */
/** נדרשת בחירת כתובת לתעודה: תשובה 409 שהאפליקציה מציגה כבחירה; אחרת null */
async function pickGate(sql: Sql, plantId: string, ids: string[]): Promise<Response | null> {
  try {
    await assertNoPickNeeded(sql, plantId, ids.filter(Boolean));
    return null;
  } catch (e) {
    if (e instanceof MesError) return json({ error: "address_pick_required", message: e.message }, 409);
    throw e;
  }
}

/** חיפוש מקום בטלפון של הנהג (כמו בווייז): { text } -> { state, places }. מגבלה לכל מכשיר, ומטמון 30 יום בשרת */
async function findPlaces(device: Device, input: Record<string, unknown>): Promise<Response> {
  const { placeSearchFor } = await import("@/lib/mes/place-search.server");
  return json({ ok: true, ...(await placeSearchFor(device.plant_id, `device:${device.id}`, text(input.text, 200))) });
}

/** הנהג בחר כתובת לתחנה (נדרשת בחירת כתובת): ids — התעודות של התחנה, pick — { locationId } או { street, city, contact, phone, note } */
async function pickStop(device: Device, input: Record<string, unknown>): Promise<Response> {
  const ids = Array.isArray(input.ids) ? input.ids.map((i) => text(i, 80)).filter(Boolean).slice(0, 20) : [];
  if (!ids.length) return json({ error: "missing" }, 400);
  try {
    return json({ ok: true, ...(await pickStopCore(await getSql(), device, today(), ids, input.pick)) });
  } catch (e) {
    if (e instanceof MesError) return json({ error: "refused", message: e.message }, 409);
    throw e;
  }
}

async function sign(device: Device, input: Record<string, unknown>): Promise<Response> {
  const signer = text(input.signer, 120);
  const png = text(input.png, MAX_PNG + 1);
  const at = instant(input.at);
  // plan: נפתחה מהסידור באפליקציה 2.0, בלי סריקת הנייר (בעלים 16.11)
  const asked = text(input.method, 10);
  const method = asked === "typed" || asked === "plan" ? asked : "qr";
  const gaps = readGaps(input.gaps);
  if (!signer || !png || !at) return json({ error: "missing" }, 400);
  if (png.length > MAX_PNG || !/^[A-Za-z0-9+/=]+$/.test(png)) return json({ error: "bad_signature" }, 400);
  const many = Array.isArray(input.queries);
  const queries = [...new Set((many ? (input.queries as unknown[]) : [input.query]).slice(0, MAX_SIGN_NOTES + 1).map((q) => text(q, 200)).filter(Boolean))];
  if (queries.length === 0) return json({ error: "missing" }, 400);
  if (queries.length > MAX_SIGN_NOTES) return json({ error: "too_many" }, 400);
  if (queries.length > 1 && gaps.length > 0) return json({ error: "gaps_single" }, 400);
  const lat = num(input.lat);
  const lng = num(input.lng);
  const hasPlace = inIsraelArea(lat, lng);
  const s: Signature = { signer, png, at, method, gaps, lat, lng, accuracy: num(input.accuracy), hasPlace };
  const sql0 = await getSql();
  const found: { query: string; id: string }[] = [];
  for (const query of queries) found.push({ query, id: await findNote(sql0, device.plant_id, query) });
  // נדרשת בחירת כתובת (הבעלים 30.11): בלי כתובת שנבחרה לא חותמים
  const gate = await pickGate(sql0, device.plant_id, found.map((f) => f.id));
  if (gate) return gate;
  if (!many) {
    // גרסה ישנה של האפליקציה, ותעודה בודדת: אותה תשובה כמו תמיד
    const id = found[0]!.id;
    if (!id) return json({ ok: false, reason: "not_found" });
    // החתימה ב־Blob לפני העסקה (בעסקה רק ההפניה); לא נשמרה (דחייה, חתימה חוזרת, כשל): האובייקט נמחק. בלי Blob או בכשל העלאה: base64 כמו קודם
    const ref = await storePod(device.plant_id, id, s.png);
    let r: SignResult;
    try {
      r = await withTransaction((sql) => signOne(sql, device, id, s, [], ref));
    } catch (e) {
      await discardPod([ref]);
      throw e;
    }
    if (!r.ok || r.again) await discardPod([ref]);
    if (!r.ok) return json({ ok: false, reason: r.reason, signedBy: r.signedBy });
    if (r.again) return json({ ok: true, again: true });
    await outOfOrder(device, [id]);
    return json({ ok: true, docNo: r.docNo, closedJobs: r.closedJobs, ...(r.gaps ? { gaps: r.gaps } : {}) });
  }
  const signedNow: string[] = [];
  // אובייקט לכל תעודה, לפני העסקה; בעסקה רק ההפניה
  const refs = new Map<string, string>();
  for (const id of new Set(found.map((f) => f.id).filter(Boolean))) refs.set(id, await storePod(device.plant_id, id, s.png));
  let res: Response;
  try {
  res = await withTransaction(async (sql) => {
    const ids = [...new Set(found.map((f) => f.id).filter(Boolean))];
    const rows = await sql<{ id: string; customer: string; status: string; pod_name: string; doc_no: string }>`
      select id, customer, status, pod_name, doc_no from deliveries where plant_id = ${device.plant_id} and id = any(${ids}::text[]) order by id for update
    `;
    const byId = new Map(rows.map((r) => [r.id, r]));
    // הלקוח של הרשימה: של התעודה הראשונה שנסרקה ונמצאה
    const customer = byId.get(found.find((f) => f.id)?.id ?? "")?.customer ?? "";
    const together = found.flatMap((f) => {
      const r = byId.get(f.id);
      return r && r.customer === customer && r.status === "issued" && r.pod_name === "" ? [docLabel(r.doc_no)] : [];
    });
    const notes: { query: string; docNo: string; ok: boolean; reason: string; again: boolean; closedJobs: string[] }[] = [];
    const seen = new Set<string>();
    for (const f of found) {
      const r = byId.get(f.id);
      if (!r) {
        notes.push({ query: f.query, docNo: "", ok: false, reason: "not_found", again: false, closedJobs: [] });
        continue;
      }
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      if (r.customer !== customer) {
        await sql`
          insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
          values (${crypto.randomUUID()}, ${device.plant_id}, ${r.id}, 'note', ${`חתימה בטלפון לא נקלטה: ${signer} חתם על רשימה של ${customer}, והתעודה של ${r.customer}`.slice(0, 500)}, ${device.name})
        `;
        notes.push({ query: f.query, docNo: docLabel(r.doc_no), ok: false, reason: "other_customer", again: false, closedJobs: [] });
        continue;
      }
      const one = await signOne(sql, device, r.id, s, together, refs.get(r.id) ?? s.png);
      if (one.ok && !one.again) signedNow.push(r.id);
      notes.push(
        one.ok
          ? { query: f.query, docNo: one.docNo, ok: true, reason: "", again: Boolean(one.again), closedJobs: one.closedJobs }
          : { query: f.query, docNo: one.docNo ?? docLabel(r.doc_no), ok: false, reason: one.reason, again: false, closedJobs: [] },
      );
    }
    const taken = notes.filter((n) => n.ok);
    const failed = notes.filter((n) => !n.ok);
    return json({
      ok: taken.length > 0,
      again: taken.length > 0 && taken.every((n) => n.again),
      docNo: taken.map((n) => n.docNo).join(", "),
      closedJobs: [...new Set(taken.flatMap((n) => n.closedJobs))],
      reason: taken.length ? "" : (failed[0]?.reason ?? "not_found"),
      notes: notes.map((n) => ({ query: n.query, docNo: n.docNo, ok: n.ok, reason: n.reason })),
      failed: failed.map((n) => ({ query: n.query, docNo: n.docNo, reason: n.reason })),
    });
  });
  } catch (e) {
    await discardPod([...refs.values()]);
    throw e;
  }
  // תעודה שלא נחתמה עכשיו (נדחתה, כבר נחתמה): האובייקט שהועלה בשבילה לא משמש אף שורה
  await discardPod([...refs].filter(([id]) => !signedNow.includes(id)).map(([, ref]) => ref));
  await outOfOrder(device, signedNow);
  return res;
}

/** חתימה אצל לקוח שלא היה הבא בתור: בקשה למשרד נפתחת לבד. תקלה כאן לא מפילה חתימה שכבר נקלטה */
async function outOfOrder(device: Device, ids: string[]) {
  await closeSignedSkip(device, ids);
  try {
    if (ids.length) await noticeOutOfOrder(await getSql(), device, ids);
  } catch (e) {
    console.warn('[driver] out of order check', e instanceof Error ? e.message : e);
  }
}

/** כל התעודות של התחנה כבר נחתמו (נשלחה) */
async function stopSigned(sql: Sql, plantId: string, noteIds: string[]): Promise<boolean> {
  const notes = noteIds.filter((id) => !id.startsWith("task:"));
  if (!notes.length) return false;
  const rows = await sql<{ n: number }>`select count(*)::int as n from deliveries where plant_id = ${plantId} and id = any(${notes}::text[]) and status = 'shipped'`;
  return (rows[0]?.n ?? 0) === notes.length;
}

/**
 * הבעלים 16.12 (לקוח ח, M00480/26): בקשת דילוג על תחנה שכבר נחתמה נשארה פתוחה במשרד. כשהתחנה נחתמת, בקשת דילוג פתוחה עליה נסגרת לבד
 * (דחייה: הטלפון חוזר לסדר של הסידור, והתחנה שנחתמה ממילא מאחוריו). תקלה כאן לא מפילה חתימה שכבר נקלטה
 */
async function closeSignedSkip(device: Device, ids: string[]) {
  if (!ids.length) return;
  try {
    const sql = await getSql();
    const open = await openRequest(sql, device.plant_id, device.id, today());
    if (!open || open.kind !== "skip" || !open.stop_key) return;
    const row = (await sql<{ stops: PlanStop[] }>`select stops from truck_day_plans where plant_id = ${device.plant_id} and device_id = ${device.id} and day = ${today()}::date`)[0];
    const stop = row?.stops.find((s) => s.key === open.stop_key);
    if (!stop || !stop.noteIds.some((id) => ids.includes(id)) || !(await stopSigned(sql, device.plant_id, stop.noteIds))) return;
    await withTransaction((tx) => decideRouteRequest(tx, device.plant_id, open.id, false, "נחתם בתחנה"));
  } catch (e) {
    console.warn("[driver] close skip of a signed stop", e instanceof Error ? e.message : e);
  }
}

// "לא הספקתי" נשאר לגרסאות ישנות. מ־1.0.10: "נדחה – אין זמן היום" ו"נמסר בלי חתימה" (סקירת Grok 16.11). רשימה בלי התאמה לאפליקציה = דיווח שנדחה
export const MISSED_REASONS = new Set(["אין מי שיקבל", "המקום סגור", "הלקוח סירב", "כתובת שגויה", "לא הספקתי", "נדחה – אין זמן היום", "נמסר בלי חתימה (הלקוח לא חתם)", "אחר"]);

/** לא נמסר: התעודה נשארת פתוחה, נרשם למה, ובמשרד נפתחת משימה. שליחה חוזרת של אותו דיווח לא פותחת משימה נוספת */
async function missed(device: Device, input: Record<string, unknown>): Promise<Response> {
  const reason = text(input.reason, 40);
  const at = instant(input.at);
  if (!MISSED_REASONS.has(reason) || !at) return json({ error: "missing" }, 400);
  const lat = num(input.lat);
  const lng = num(input.lng);
  const place = inIsraelArea(lat, lng) ? ` · מיקום ${lat},${lng}` : " · בלי מיקום";
  const sql0 = await getSql();
  const id = await findNote(sql0, device.plant_id, text(input.query, 200));
  if (!id) return json({ ok: false, reason: "not_found" });
  const eventId = `missed-${device.id}-${Date.parse(at)}`;
  return withTransaction(async (sql) => {
    const doc = (await sql<{ doc_no: string; customer: string }>`select doc_no, customer from deliveries where id = ${id} and plant_id = ${device.plant_id}`)[0];
    if (!doc) return json({ ok: false, reason: "not_found" });
    const label = docLabel(doc.doc_no);
    const fresh = await sql`
      insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
      values (${eventId}, ${device.plant_id}, ${id}, 'note', ${`לא נמסר: ${reason}${place}`}, ${device.name})
      on conflict (id) do nothing returning id
    `;
    if (fresh[0]) {
      await sql`
        insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date)
        values (${crypto.randomUUID()}, ${device.plant_id}, ${`לא נמסר: ${label} · ${doc.customer}`}, ${`${device.name}: ${reason}. התעודה נשארת פתוחה.`}, 'todo', 'high', 'admin', ${israelYmd()}::date, ${israelYmd()}::date)
      `;
    }
    return json({ ok: true });
  });
}

/** דילוג על תחנה (Grok, P2): התחנה נשארת פתוחה ועוברת לסוף אצל הנהג. רק נרשם ביומן התעודה למה, בלי משימה */
const SKIP_REASONS = new Set(["הלקוח ביקש מאוחר יותר", "אין גישה או חסום", "עדיף בסדר אחר", "אחר"]);

async function skip(device: Device, input: Record<string, unknown>): Promise<Response> {
  const reason = text(input.reason, 40);
  const codes = Array.isArray(input.codes) ? input.codes.map((c) => text(c, 200)).filter(Boolean).slice(0, 20) : [];
  if (!SKIP_REASONS.has(reason) || !codes.length) return json({ error: "missing" }, 400);
  const sql = await getSql();
  let logged = 0;
  for (const code of codes) {
    const id = await findNote(sql, device.plant_id, code);
    if (!id) continue;
    await sql`
      insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
      values (${crypto.randomUUID()}, ${device.plant_id}, ${id}, 'note', ${`הנהג דילג על התחנה: ${reason}`}, ${device.name})
    `;
    logged++;
  }
  // דילוג הוא גם שינוי מסלול: התחנה לסוף, ובקשה למשרד
  const row = (await sql<{ stops: PlanStop[] }>`select stops from truck_day_plans where plant_id = ${device.plant_id} and device_id = ${device.id} and day = ${today()}::date and status = 'approved'`)[0];
  if (row) {
    const open = await openRequest(sql, device.plant_id, device.id, today());
    const route = orderByKeys(row.stops.filter((s) => !s.blocked && !s.skipped), open?.keys ?? []);
    const ids = new Set<string>();
    for (const code of codes) {
      const id = await findNote(sql, device.plant_id, code);
      if (id) ids.add(id);
    }
    const stop = route.find((s) => s.noteIds.some((id) => ids.has(id)));
    // תחנה שכבר נחתמה: אין מה לדחות לסוף, ולמשרד לא נפתחת בקשה (הבעלים 16.12, לקוח ח)
    if (stop && (await stopSigned(sql, device.plant_id, stop.noteIds))) return json({ ok: true, logged, signed: true });
    if (stop) {
      const keys = [...route.filter((s) => s.key !== stop.key).map((s) => s.key), stop.key];
      await createRouteRequest(sql, device, { kind: "skip", reason, stopKey: stop.key, keys, beforeKeys: route.map((s) => s.key), customer: stop.customer });
    }
  }
  return json({ ok: true, logged });
}

const today = () => israelYmd();

type NoteInfo = { id: string; status: string; sign_code: string | null; doc_no: string; ship_note: string; pallets: number };

/** ההערות לנהג והתעודות של התחנה, עם המשטחים של כל אחת */
function stopNotes(noteIds: string[], byId: Map<string, NoteInfo>) {
  const notes = noteIds.map((id) => byId.get(id)).filter((n): n is NoteInfo => Boolean(n));
  return {
    notes: [...new Set(notes.map((n) => n.ship_note.trim()).filter(Boolean))],
    docs: notes.map((n) => ({ no: docLabel(n.doc_no), pallets: Number(n.pallets), signed: n.status === "shipped", code: n.sign_code ?? "" })),
  };
}

/** הערה לתחנה מהמשרד (או מהבוט) — ראשונה בהערות שהנהג רואה */
function withStopNote<T extends { notes: string[] }>(x: T, note: string): T {
  return note.trim() ? { ...x, notes: [note.trim(), ...x.notes.filter((n) => n !== note.trim())] } : x;
}

/** הנהג אישר שמסר לספק: היעדים "אצל הספק". רק משלוח של המכשיר הזה, ורק כשכל המשטחים נסרקו במחסן */
async function extStop(device: Device, input: Record<string, unknown>): Promise<Response> {
  const sql = await getSql();
  const id = text(input.id, 80);
  const own = (await sql<{ id: string }>`select id from ext_shipments where id = ${id} and plant_id = ${device.plant_id} and device_id = ${device.id}`)[0];
  if (!own) return json({ error: "not_found" }, 404);
  try {
    const status = await setShipmentStatusCore({ plantId: device.plant_id, userId: `driver:${device.id}`, displayName: `נהג ${device.name}` }, { id, status: "delivered" });
    return json({ ok: true, status });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "failed" }, 409);
  }
}

async function plan(device: Device): Promise<Response> {
  const sql = await getSql();
  const row = (await sql<{ stops: PlanStop[]; approved_at: string | null; polyline: string; start_at: string | null; end_at: string | null; load_expected: number | null; load_counted: number | null; load_counted_at: string | null; stop_notes: Record<string, string> | null; received: boolean; revision: number; revised_at: string | null }>`
    select stops, approved_at::text as approved_at, polyline, start_at::text as start_at, end_at::text as end_at, load_expected, load_counted, load_counted_at::text as load_counted_at, stop_notes, received_at is not null as received, revision, revised_at::text as revised_at from truck_day_plans where plant_id = ${device.plant_id} and device_id = ${device.id} and day = ${today()}::date and status = 'approved'
  `)[0];
  const phone = await phoneInfo(sql, device.id);
  // name: the device's CURRENT name, same value as hello's name (the app showed the name cached at pairing: the owner 2.12, "אוטו עובד")
  if (!row) return json({ name: device.name, day: today(), stops: [], phone, request: null });
  // LOGIX שלב 4: "אצל הנהג" — הפעם הראשונה שהטלפון קיבל את הסידור המאושר (כתיבה אחת, לא בכל משיכה)
  if (!row.received) await sql`update truck_day_plans set received_at = now() where plant_id = ${device.plant_id} and device_id = ${device.id} and day = ${today()}::date and status = 'approved' and received_at is null`;
  const ids = row.stops.flatMap((s) => s.noteIds);
  const notes = await sql<NoteInfo>`
    select id, status, sign_code, doc_no, ship_note, (case when d.pallets > 0 then d.pallets else (select coalesce(sum(l.pallets), 0) from delivery_lines l where l.delivery_id = d.id) end)::int as pallets from deliveries d where d.plant_id = ${device.plant_id} and id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
  `;
  await (await import("@/lib/mes/note-pallets.server")).withNotePallets(sql, device.plant_id, notes);
  const byId = new Map(notes.map((n) => [n.id, n]));
  // לקוח עם "נדרשת בחירת כתובת" (הבעלים 30.11): תחנה בלי כתובת שנבחרה מקבלת pick, והנהג בוחר לפני החתימה
  const needs = await pickNeeds(sql, device.plant_id, ids);
  const picks = new Map<string, Awaited<ReturnType<typeof stopPick>>>();
  for (const sp of row.stops) picks.set(sp.key, await stopPick(sql, device.plant_id, needs, sp.noteIds));
  // ספק חיצוני (P4): עצירה של משלוח לספק ("ext:<id>") — בלי תעודה ובלי חתימה; הנהג מאשר "נמסר לספק" (פעולה ext-stop)
  const extById = new Map((ids.some((id) => id.startsWith("ext:")) ? await extShipmentsFor(sql, device.plant_id, today(), device.id) : []).map((x) => [x.id, x]));
  const extOf = (noteIds: string[]) => {
    const id = noteIds.find((n) => n.startsWith("ext:"))?.slice(4);
    return id ? extById.get(id) : undefined;
  };
  // DISPATCH-V2: משימות לנהג ("task:<id>") — ההוראות, איש הקשר והמצב; הנהג מדווח בוצע / לא בוצע (פעולה task)
  // the new phone app (module new_app, the owner 2.12): off = the driver app answers exactly as before — no tasks, no "המסלול עודכן",
  // no newApp flag (and so the app's own signing screen, not the shared 3/4 pad of public/driver-app/sign-pad.js)
  const newApp = await plantHasModule(device.plant_id, "new_app", sql);
  const taskIds = newApp ? ids.filter((id) => id.startsWith("task:")).map((id) => id.slice(5)) : [];
  const taskById = new Map(
    (taskIds.length
      ? await sql<{ id: string; title: string; instructions: string; contact: string; phone: string; status: string; result_note: string }>`
          select id, title, instructions, contact, phone, status, result_note from truck_tasks where plant_id = ${device.plant_id} and id = any(${taskIds}::text[])
        `
      : []
    ).map((t) => [`task:${t.id}`, t]),
  );
  const tasksOf = (noteIds: string[]) => noteIds.filter((id) => taskById.has(id)).map((id) => { const t = taskById.get(id)!; return { id: t.id, title: t.title, instructions: t.instructions, contact: t.contact, phone: t.phone, status: t.status, note: t.result_note }; });
  const isDone = (noteIds: string[]) => {
    const notes = noteIds.filter((id) => !id.startsWith("task:"));
    return notes.every((id) => byId.get(id)?.status === "shipped") && tasksOf(noteIds).every((t) => t.status !== "open");
  };
  const stops = row.stops
    .filter((s) => !s.blocked && !s.skipped)
    .map((s) => ({
      key: s.key,
      customer: s.customer,
      address: s.address,
      lat: s.lat,
      lng: s.lng,
      eta: s.eta,
      estimated: s.estimated,
      hours: s.hours,
      warnings: s.warnings,
      docNos: s.docNos,
      minutes: s.minutes,
      contact: s.contact ?? "",
      phone: s.phone ?? "",
      pallets: s.pallets ?? 0,
      codes: s.noteIds.map((id) => byId.get(id)?.sign_code ?? ""),
      done: extOf(s.noteIds) ? extOf(s.noteIds)!.status === "delivered" : isDone(s.noteIds),
      ...(tasksOf(s.noteIds).length ? { tasks: tasksOf(s.noteIds) } : {}),
      ...(extOf(s.noteIds) ? { ext: { id: extOf(s.noteIds)!.id, status: extOf(s.noteIds)!.status, qty: extOf(s.noteIds)!.qty, pallets: extOf(s.noteIds)!.pallets, allScanned: extOf(s.noteIds)!.allScanned } } : {}),
      ...(picks.get(s.key) ? { pick: picks.get(s.key) } : {}),
      ...withStopNote(stopNotes(s.noteIds, byId), row.stop_notes?.[s.key] ?? ""),
    }));
  // תעודה שהמשרד שייך למשאית אחרי הסידור (גם טעינה מהטלפון שאושרה): תחנה בסוף, בלי שעה, עד שהמשרד מחשב מחדש
  const extra = await sql<NoteInfo & { customer: string; ship_address: string; ship_lat: number | null; ship_lng: number | null; ship_contact: string; ship_phone: string }>`
    select d.id, d.status, d.sign_code, d.doc_no, d.ship_note, (case when d.pallets > 0 then d.pallets else (select coalesce(sum(l.pallets), 0) from delivery_lines l where l.delivery_id = d.id) end)::int as pallets, d.customer, d.ship_address, d.ship_lat, d.ship_lng, d.ship_contact, d.ship_phone
    from truck_assignments a join deliveries d on d.id = a.delivery_id
    where a.plant_id = ${device.plant_id} and d.plant_id = ${device.plant_id} and a.device_id = ${device.id} and a.day = ${today()}::date and d.status = 'issued'
      and d.id not in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
    order by d.doc_no
  `;
  await (await import("@/lib/mes/note-pallets.server")).withNotePallets(sql, device.plant_id, extra);
  const extraNeeds = await pickNeeds(sql, device.plant_id, extra.map((n) => n.id));
  for (const n of extra) {
    const extraPick = await stopPick(sql, device.plant_id, extraNeeds, [n.id]);
    stops.push({
      key: n.id, customer: n.customer, address: addressOneLine(n.ship_address), lat: n.ship_lat, lng: n.ship_lng, eta: "", estimated: true, hours: "",
      warnings: ["נוספה אחרי הסידור: בלי שעה עד שהמשרד מחשב מחדש"], docNos: [n.doc_no], minutes: 0, contact: n.ship_contact, phone: n.ship_phone,
      pallets: Number(n.pallets), codes: [n.sign_code ?? ""], done: false, ...(extraPick ? { pick: extraPick } : {}), ...stopNotes([n.id], new Map([[n.id, n]])),
    });
  }
  // בקשה פתוחה לשינוי סדר: אצל הנהג הסדר שלו חל מיד, עד שהמשרד מחליט (בעלים 17.11)
  const req = await lastRequest(sql, device.plant_id, device.id, today());
  const ordered = req?.status === "pending" ? orderByKeys(stops, req.keys) : stops;
  stops.splice(0, stops.length, ...ordered);
  const request = req && req.status !== "replaced" ? { id: req.id, kind: req.kind, status: req.status, reason: req.reason, decidedBy: req.decided_by_name, decidedAt: req.decided_at ?? "" } : null;
  const last = stops.filter((s) => s.eta).at(-1);
  // סוף משוער: מה שגוגל החזיר, ואחרי שינוי ביד הגעה לתחנה האחרונה ועוד הפריקה שלה
  const endAt = row.end_at ?? (last?.eta ? new Date(Date.parse(last.eta) + (last.minutes ?? 0) * 60_000).toISOString() : "");
  // ספירת המשטחים (בעלים 16.11): נדרשת כל עוד לא נספר, או שהסידור השתנה מאז
  const expected = await expectedPallets(sql, device.plant_id, device.id, today());
  const load = { expected: expected ?? 0, counted: row.load_counted, countedAt: row.load_counted_at ?? "", needed: row.load_counted === null || row.load_expected !== expected };
  // מסירה חלקית (LOGIX שלב 3): השדה נשלח רק כשהמתג דולק למשאית, כך שכבוי = אותה תשובה כמו קודם
  const logix = (await partialOnFor(sql, device.plant_id, device.id)) ? { logix: { partial: true } } : {};
  return json({ name: device.name, day: today(), approvedAt: row.approved_at, polyline: row.polyline ?? "", startAt: row.start_at ?? "", endAt, stops, load, phone, request, ...(newApp && Number(row.revision ?? 0) > 0 ? { revision: Number(row.revision), revisedAt: row.revised_at ?? "" } : {}), ...(newApp ? { newApp: true } : {}), ...logix });
}

/**
 * הסידור של מחר, לקריאה בלבד (בעלים 18.11: "הנהג צריך לראות גם את המסך של מה יהיה מחר").
 * הסידור כפי שהוא עכשיו, גם לפני אישור; בלי סידור — מה שכבר שובץ למשאית (תעודות ופקעות בלי תעודה).
 */
async function tomorrow(device: Device): Promise<Response> {
  const sql = await getSql();
  const day = addDaysYmd(today(), 1);
  const row = (await sql<{ stops: PlanStop[]; status: string; stale: boolean; start_at: string | null; end_at: string | null }>`
    select stops, status, coalesce(stale, false) as stale, start_at::text as start_at, end_at::text as end_at from truck_day_plans where plant_id = ${device.plant_id} and device_id = ${device.id} and day = ${day}::date
  `)[0];
  const planned = row ? row.stops.filter((s) => !s.blocked && !s.skipped) : [];
  const inPlan = new Set(planned.flatMap((s) => s.noteIds));
  const stops = planned.map((s) => ({ customer: s.customer, address: s.address, eta: row && !row.stale ? s.eta : "", hours: s.hours, pallets: s.pallets ?? 0, docNos: s.docNos }));
  const notes = await sql<{ id: string; customer: string; ship_address: string; doc_no: string; pallets: number }>`
    select d.id, d.customer, d.ship_address, d.doc_no, (case when d.pallets > 0 then d.pallets else (select coalesce(sum(l.pallets), 0) from delivery_lines l where l.delivery_id = d.id) end)::int as pallets
    from truck_assignments a join deliveries d on d.id = a.delivery_id
    where a.plant_id = ${device.plant_id} and d.plant_id = ${device.plant_id} and a.device_id = ${device.id} and a.day = ${day}::date and d.status = 'issued' order by d.customer, d.doc_no
  `;
  await (await import("@/lib/mes/note-pallets.server")).withNotePallets(sql, device.plant_id, notes);
  for (const n of notes) if (!inPlan.has(n.id)) stops.push({ customer: n.customer, address: addressOneLine(n.ship_address), eta: "", hours: "", pallets: Number(n.pallets), docNos: [n.doc_no] });
  const jobs = await sql<{ customer: string; address: string; job_no: string; pallets: number }>`
    select o.customer, coalesce(nullif(p.ship_address, ''), '') as address, o.job_no, coalesce(p.plan_pallets, jsonb_array_length(p.wo_ids))::int as pallets
    from truck_planned_jobs p join orders o on o.id = p.order_id
    where p.plant_id = ${device.plant_id} and o.plant_id = ${device.plant_id} and p.device_id = ${device.id} and p.day = ${day}::date order by o.customer, o.job_no
  `;
  const extra = jobs.map((j) => ({ customer: j.customer, address: j.address, jobNo: j.job_no, pallets: Number(j.pallets) }));
  return json({ day, approved: row?.status === "approved" && !row.stale, startAt: row && !row.stale ? row.start_at ?? "" : "", stops, jobs: extra });
}

/** סוג הטלפון ושעות העבודה, לאפליקציה: בטלפון של עבודה המעקב מתחיל לבד כשהאפליקציה פתוחה בשעות העבודה */
async function phoneInfo(sql: Sql, deviceId: string) {
  const row = (await sql<{ phone_kind: string; plant_id: string }>`select phone_kind, plant_id from driver_devices where id = ${deviceId}`)[0];
  const { phoneKindOf, phoneTracking } = await import("@/lib/mes/rules/company-device");
  const kind = phoneKindOf(row?.phone_kind);
  // a company device in the vehicle (the owner 2.12) tracks all day, only with the new app on; otherwise exactly as before (a work phone)
  return phoneTracking(kind, kind === "vehicle" && row ? await plantHasModule(row.plant_id, "new_app", sql) : false);
}

/** הנהג שינה את סדר התחנות בטלפון: בקשה למשרד, והסדר שלו חל אצלו מיד */
async function reorder(device: Device, input: Record<string, unknown>): Promise<Response> {
  const keys = Array.isArray(input.keys) ? input.keys.map((k) => text(k, 500)).filter(Boolean).slice(0, 60) : [];
  const reason = text(input.reason, 120);
  if (keys.length < 2) return json({ error: "missing" }, 400);
  const sql = await getSql();
  const row = (await sql<{ stops: PlanStop[] }>`select stops from truck_day_plans where plant_id = ${device.plant_id} and device_id = ${device.id} and day = ${today()}::date and status = 'approved'`)[0];
  if (!row) return json({ error: "no_plan" }, 404);
  const open = await openRequest(sql, device.plant_id, device.id, today());
  const before = orderByKeys(row.stops.filter((s) => !s.blocked && !s.skipped), open?.keys ?? []).map((s) => s.key);
  const known = new Set(row.stops.map((s) => s.key));
  const mine = keys.filter((k) => known.has(k));
  if (JSON.stringify(mine) === JSON.stringify(before.filter((k) => mine.includes(k)))) return json({ ok: true, same: true });
  const moved = mine.find((k, i) => before.filter((b) => mine.includes(b))[i] !== k) ?? "";
  const id = await createRouteRequest(sql, device, { kind: "order", reason, stopKey: moved, keys: mine, beforeKeys: before, customer: row.stops.find((s) => s.key === moved)?.customer ?? "" });
  return json({ ok: true, id });
}

const REPLAN_GAP_MIN = 3;

async function replan(device: Device, input: Record<string, unknown>): Promise<Response> {
  const lat = num(input.lat);
  const lng = num(input.lng);
  if (lat === null || lng === null || !inIsraelArea(lat, lng)) return json({ error: "no_place" }, 400);
  const sql = await getSql();
  const row = (await sql<{ fresh: boolean }>`
    select computed_at > now() - make_interval(mins => ${REPLAN_GAP_MIN}) as fresh from truck_day_plans where plant_id = ${device.plant_id} and device_id = ${device.id} and day = ${today()}::date and status = 'approved'
  `)[0];
  if (!row) return json({ error: "no_plan" }, 404);
  if (row.fresh) return json({ error: "too_soon" }, 429);
  try {
    await computePlan(sql, device.plant_id, device.id, today(), { lat, lng });
  } catch (e) {
    if (e instanceof MesError) return json({ error: "failed", message: e.message }, 409);
    throw e;
  }
  // חישוב מחדש מהכביש לא מחכה שוב לאישור המשרד
  await sql`update truck_day_plans set status = 'approved', approved_at = now(), approved_by_name = ${device.name} where plant_id = ${device.plant_id} and device_id = ${device.id} and day = ${today()}::date`;
  return plan(device);
}

/** מסירה חלקית לפני החתימה (LOGIX שלב 3). המתג כבוי, או קלט לא תקין: 409 עם ההסבר בעברית */
async function partial(device: Device, input: Record<string, unknown>): Promise<Response> {
  const sql0 = await getSql();
  const id = await findNote(sql0, device.plant_id, text(input.query, 200));
  if (!id) return json({ error: "not_found" }, 404);
  const gate = await pickGate(sql0, device.plant_id, [id]);
  if (gate) return gate;
  try {
    return json(await withTransaction((sql) => driverPartial(sql, device, id, "lines" in input ? input.lines : undefined)));
  } catch (e) {
    if (e instanceof MesError) return json({ error: "refused", message: e.message }, 409);
    throw e;
  }
}

const MAX_JPEG = 2_000_000;
const PHOTO_KINDS = new Set(["missed", "gap", "paper"]);

/** DISPATCH-V2: הנהג סוגר משימה — בוצע / לא בוצע (עם הערה), ותמונה לבחירה. רק משימה פתוחה שמשובצת לטלפון הזה */
async function taskDone(device: Device, input: Record<string, unknown>): Promise<Response> {
  if (!(await plantHasModule(device.plant_id, "new_app"))) return json({ error: "not_found" }, 404);
  const { readTaskResult } = await import("@/lib/mes/rules/truck-tasks");
  const result = readTaskResult(input);
  if ("error" in result) return json({ error: result.error }, 400);
  const jpeg = text(input.jpeg, MAX_JPEG + 1);
  if (jpeg && (jpeg.length > MAX_JPEG || !/^[A-Za-z0-9+/=]+$/.test(jpeg))) return json({ error: "bad_photo" }, 400);
  const sql = await getSql();
  const ref = jpeg ? await saveDataUrl(device.plant_id, "driver", `data:image/jpeg;base64,${jpeg}`) : "";
  const r = await withTransaction(async (tx) => (await import("@/lib/mes/truck-tasks.server")).taskResult(tx, device, text(input.id, 80), result, ref));
  if (r.ok && r.reason !== "already") {
    await (await import("@/lib/mes/delivery-actions.server")).logDeliveryAction(sql, { plantId: device.plant_id, actorKind: "user", actorId: `device:${device.id}`, actorName: device.name, action: "taskResult", input: { id: text(input.id, 80), ...result, photo: Boolean(ref) } });
  }
  return json(r);
}

async function photo(device: Device, input: Record<string, unknown>): Promise<Response> {
  const kind = text(input.kind, 10);
  const at = instant(input.at);
  const jpeg = text(input.jpeg, MAX_JPEG + 1);
  if (!PHOTO_KINDS.has(kind) || !at || !jpeg) return json({ error: "missing" }, 400);
  if (jpeg.length > MAX_JPEG || !/^[A-Za-z0-9+/=]+$/.test(jpeg)) return json({ error: "bad_photo" }, 400);
  const sql = await getSql();
  const id = await findNote(sql, device.plant_id, text(input.query, 200));
  if (!id) return json({ ok: false, reason: "not_found" });
  const added = await addNotePhoto(device.plant_id, id, `data:image/jpeg;base64,${jpeg}`, kind, at, { by: device.name, folder: "driver", proofKind: "driver" });
  return json(added ? { ok: true } : { ok: true, again: true });
}

/**
 * a photo on a note (pod_photos): the driver's phone and the one app's queue (pod.photo). The same kind at the same time is a resend (false).
 * A paper photo (LOGIX stage 3) waits for a manager when the switch is on; until then the note isn't signed.
 */
export async function addNotePhoto(plantId: string, id: string, dataUrl: string, kind: string, at: string, who: { by: string; folder: string; proofKind: "driver" | "office" }): Promise<boolean> {
  const sql = await getSql();
  const seen = (await sql<{ pod_photos: { at: string; kind: string }[] }>`select pod_photos from deliveries where id = ${id} and plant_id = ${plantId}`)[0]?.pod_photos ?? [];
  if (seen.some((p) => p.at === at && p.kind === kind)) return false;
  const ref = await saveDataUrl(plantId, who.folder, dataUrl);
  const mime = /^data:([\w/+.-]+);/.exec(dataUrl)?.[1] ?? "image/jpeg";
  await sql`update deliveries set pod_photos = pod_photos || ${JSON.stringify([{ ref, kind, at }])}::jsonb where id = ${id} and plant_id = ${plantId}`;
  if (kind === "paper" && (await paperOnFor(sql, plantId, id))) {
    const open = await sql`select 1 from deliveries where id = ${id} and status = 'issued' and pod_name = ''`;
    if (open.length) await withTransaction((tx) => addPaperProof(tx, { plantId, deliveryId: id, ref, mime, by: who.by, kind: who.proofKind }));
  }
  return true;
}

async function points(device: Device, input: Record<string, unknown>): Promise<Response> {
  const list = Array.isArray(input.points) ? (input.points as Record<string, unknown>[]).slice(0, 500) : [];
  const rows = list.flatMap((p) => {
    const at = instant(p?.at);
    const lat = num(p?.lat);
    const lng = num(p?.lng);
    if (!at || !inIsraelArea(lat, lng)) return [];
    return [{ at, lat, lng, accuracy: num(p.accuracy), speed: num(p.speed), battery: num(p.battery) }];
  });
  const sql = await getSql();
  if (rows.length > 0) {
    await sql`
      insert into truck_points (device_id, plant_id, at, lat, lng, accuracy, speed, battery)
      select ${device.id}, ${device.plant_id}, (r->>'at')::timestamptz, (r->>'lat')::float8, (r->>'lng')::float8, (r->>'accuracy')::real, (r->>'speed')::real, (r->>'battery')::float8::smallint
      from jsonb_array_elements(${JSON.stringify(rows)}::jsonb) r
      on conflict (device_id, at) do nothing
    `;
  }
  await sql`update driver_devices set last_seen = now() where id = ${device.id}`;
  return json({ saved: rows.length });
}

/**
 * GPS points older than KEEP_POINTS_DAYS, every plant at once: from the nightly cron (control-api nightlySnapshot). Until 13.12 this
 * delete ran on every point batch from every phone (code review 13.12). Returns how many went
 */
export async function pruneTruckPoints(sql: Sql): Promise<number> {
  const gone = await sql<{ n: number }>`
    with d as (delete from truck_points where at < now() - make_interval(days => ${KEEP_POINTS_DAYS}) returning 1)
    select count(*)::int as n from d
  `;
  return Number(gone[0]?.n ?? 0);
}

/** הרכב של הטלפון היום: טלפון שנקבע לרכב ליום, אחרת הטלפון הקבוע של רכב פעיל, אחרת הטלפון עצמו */
async function vehicleFor(phone: Device): Promise<Device> {
  const sql = await getSql();
  const v = (await sql<Device>`
    select v.id, v.plant_id, v.name, v.created_by from driver_devices v
    left join truck_day_plans p on p.device_id = v.id and p.day = ${today()}::date
    where v.plant_id = ${phone.plant_id} and v.kind = 'vehicle' and v.active and v.revoked_at is null and v.id <> ${phone.id}
      and (p.phone_id = ${phone.id} or (p.phone_id is null and v.default_phone_id = ${phone.id}))
    order by (p.phone_id = ${phone.id}) desc nulls last limit 1
  `)[0];
  return v ?? phone;
}

export async function handleDriverApp(request: Request, action: string): Promise<Response> {
  if (request.method !== "POST") return json({ error: "post_only" }, 405);
  const input = await body(request);
  if (action === "pair") return pair(input);
  if (action === "request") return requestPair(input);
  if (action === "claim") return claimPair(input);
  // הטלפון של המשרד ל"צריך עזרה?" במסך הפתיחה, לפני החיבור (17.11). רק מפעל אמיתי עם מספר בהגדרות; אין בזה מידע אחר
  if (action === "office") {
    const sql = await getSql();
    // the home plant's (an unpaired phone has no plant yet): never another plant's number, whatever order the plants were opened in
    const { homePlantId } = await import("@/lib/mes/api/core");
    const r = (await sql<{ phone: string }>`select office_phone as phone from truck_settings where plant_id = ${await homePlantId(sql)} and office_phone <> ''`)[0];
    return json({ phone: r?.phone ?? "" });
  }
  const phone = await deviceFrom(request);
  if (!phone) return json({ error: "unauthorized" }, 401);
  // רכבים (בעלים 18.11): הטלפון נוהג ברכב — מה שנקבע ליום, או הרכב שהוא הטלפון הקבוע שלו; בלי רכב — הטלפון עצמו (כמו קודם)
  const device = await vehicleFor(phone);
  if (action === "hello") {
    // גרסה חדשה שולחת beat, גם כשהמשאית עומדת. רק אז נחשב טלפון שהפסיק לדווח
    // מ־1.0.17 הטלפון שולח גם את גרסת האפליקציה (בעלים 22.11), כדי לראות מתי כולם עברו לכתובת העדכון החדשה
    const version = typeof input.version === "string" && /^[0-9][0-9.]{0,19}$/.test(input.version) ? input.version : null;
    if (input.beat === true) await (await getSql())`update driver_devices set heartbeat_at = now(), last_seen = now(), app_version = coalesce(${version}, app_version), app_version_at = case when ${version}::text is null then app_version_at else now() end where id = any(${[phone.id, device.id]}::text[]) and plant_id = ${phone.plant_id}`;
    return json({ name: device.name, phone: phone.name });
  }
  if (action === "plan") return plan(device);
  if (action === "ext-stop") return extStop(device, input);
  if (action === "tomorrow") return tomorrow(device);
  if (action === "waiting" || action === "load" || action === "unload" || action === "loads" || action === "send" || action === "count") {
    try {
      if (action === "waiting") return json({ pallets: await waitingPallets(device) });
      if (action === "load") return json(await loadPallets(device, Array.isArray(input.codes) ? input.codes.map((c) => text(c, 120)).filter(Boolean) : [], input.picks && typeof input.picks === "object" ? (input.picks as Record<string, unknown>) : {}));
      if (action === "unload") return json({ drafts: await unloadPallet(device, text(input.woNo, 40)) });
      if (action === "loads") return json({ drafts: await myLoads(device) });
      if (action === "send") return json({ drafts: await sendLoads(device) });
      return json(await confirmCount(device, typeof input.counted === "number" ? input.counted : -1));
    } catch (e) {
      if (e instanceof MesError) return json({ error: "refused", message: e.message }, 409);
      throw e;
    }
  }
  if (action === "replan") return replan(device, input);
  if (action === "photo") return photo(device, input);
  if (action === "partial") return partial(device, input);
  if (action === "note") return note(device, input);
  if (action === "sign") return sign(device, input);
  if (action === "pick-stop") return pickStop(device, input);
  if (action === "find-places") return findPlaces(device, input);
  if (action === "points") return points(device, input);
  if (action === "missed") return missed(device, input);
  if (action === "task") return taskDone(device, input);
  if (action === "skip") return skip(device, input);
  if (action === "reorder") return reorder(device, input);
  return json({ error: "not_found" }, 404);
}
