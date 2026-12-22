/**
 * חומרי עזר לתחנה — בקשה מהתחנה שיוצאת במייל.
 * • listMaterials: הרשימה של התחנה (שם, צילום, הבקשה האחרונה) וההיסטוריה (חומר, כמות, מתי נשלח, מי ביקש).
 * • requestMaterial: חומר מהרשימה (רק כמות), או חדש (שם + צילום) שנכנס לרשימה. נשלח מייל מתיבת ה־Gmail המחוברת
 *   של המפעל אל office@ ו־tom@ — תחנה, חומר, כמות, מי ביקש, והצילום מצורף. נרשם "נשלח" רק אם המייל יצא;
 *   אחרת נשמרת השגיאה, ו־resendMaterial שולח שוב.
 * כל עובד שמורשה לתחנה (מכונה בה) יכול לבקש, וגם מנהל. בלי סטטוס הזמנה, קבלה או מלאי.
 * • לפני מייל הבקשה מאתרים את המק"ט בחשבשבת ואת הרכש האחרון (material-item.server.ts), והם יוצאים באותו מייל. מה שלא הספיק יוצא במייל נפרד.
 *   ההיסטוריה משותפת לכל מכונות התחנה (בעלים 3.11.2026: "בכל המכונות בשלב הזה"), עם הפריט והרכש האחרון. ספק ומחיר, ואיתור ונעילה: רק בעלים ואדמיניסטרציה.
 * • כל בקשה היא גם משימה אחת לאדמיניסטרציה ולמנהל הייצור, עם הרכש האחרון (requestTask). היא מתעדכנת כשהאיתור מתחדש, והסטטוס שלה נשאר.
 *   המחיר לא בפירוט שכל מנהל קורא, אלא ב־tasks.admin_note, לאדמיניסטרציה ולבעלים בלבד (בעלים 3.11.2026: "לא מנהלים לא רואים מחיר - רק אדמיניסטרציה").
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { centerName } from "@/lib/mes/catalog";
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import { fmtDate, fmtDateTime, israelYmd } from "@/lib/mes/rules/dates";
import { itemRows, priceNote, requestSubject, stationItem, type MaterialItemResult, type StationItem } from "@/lib/mes/rules/material-match";
import { stationPurchase, type StationPurchase } from "@/modules/purchasing/rules/status";
import { hasModule } from "@/modules/registry";
import type { LookupStats } from "@/lib/mes/rules/material-spec";
import { hasRole } from "@/lib/mes/rules/roles";
import { ADMIN_PRODUCTION, addWorkdays } from "@/lib/mes/rules/tasks";
import {
  MesError,
  num,
  obj,
  requireMember,
  settle,
  str,
  type Member,
  type Result,
} from "./core";
import { escapeHtml as esc } from "@/lib/html-escape";
// .server modules load inside the handlers, never at the top (TanStack Start import protection, CTO review on #84)
const sendServer = () => import("@/lib/mes/mail/send.server");
const blobServer = () => import("@/lib/mes/files/blob.server");

/**
 * לאן הבקשות נשלחות: הנמענים של המפעל למטרה "materials" (plant_profile.recipients, מיגרציה 0351; מסך "פרטי המפעל במסמכים").
 * אין נמענים — כמו מפעל בלי תיבת מייל: הבקשה נשמרת ונפתחת עליה משימה למשרד, ושום מייל לא יוצא לאף אחד אחר
 */
export async function materialRecipients(sql: Sql, plantId: string): Promise<string[]> {
  const { plantRecipients } = await import("@/lib/mes/plant-profile.server");
  return plantRecipients(sql, plantId, "materials");
}

/** יש לאן לשלוח: תיבת המפעל מחוברת, ויש לו נמענים לבקשות */
async function materialMailOn(sql: Sql, plantId: string): Promise<boolean> {
  const [box, to] = await Promise.all([(await sendServer()).canSendPlantMail(plantId), materialRecipients(sql, plantId)]);
  return box && to.length > 0;
}
/** צילום עד ~1.5MB (מוקטן בדפדפן לפני השליחה) */
const MAX_PHOTO = 2_000_000;

export type StationMaterial = {
  id: string;
  name: string;
  photo: string;
  lastQty: number | null;
  lastAt: string;
  lastBy: string;
  /** מתי מי שמסתכל ביקש את החומר בפעם האחרונה ("" = אף פעם): ההזמנה החוזרת שלו קודם (בעלים 30.11) */
  mineAt: string;
  /** המק"ט שנמצא בבקשה האחרונה שיש לה פריט, לחיפוש לפי מק"ט. כמו OrderLine: בלי ספק ומחיר */
  itemKey: string;
};
export type MaterialRequest = {
  id: string;
  materialId: string;
  name: string;
  photo: string;
  qty: number;
  by: string;
  /** מי שמסתכל ביקש את זה: "הבקשות שלי" */
  mine: boolean;
  createdAt: string;
  sentAt: string;
  error: string;
  /** הפריט והרכש האחרון, לכל מכונה בתחנה */
  order: StationItem | null;
  /** מה נמצא בחשבשבת. רק למי שרשאי לראות ספק ומחיר */
  item: MaterialItemResult | null;
  /** מודול הרכש (שקע): סטטוס הבקשה מול ההזמנה — מספר, צפי וכמויות, בלי ספק ובלי מחיר. null — המודול כבוי במפעל */
  purchase: StationPurchase | null;
};
export type MaterialsView = {
  centerId: string;
  center: string;
  materials: StationMaterial[];
  history: MaterialRequest[];
  /** בעלים ואדמיניסטרציה: רואים את האיתור בחשבשבת, עם ספק ומחיר, ויכולים לנסות שוב */
  canLocate: boolean;
  /** כמה בקשות נפתרו בלי AI (הפרוטוקול, docs/gold-app/material-lookup-protocol.md) */
  lookup: LookupStats | null;
  /** מודול הרכש דולק: עמודת הסטטוס בהיסטוריה */
  purchasing: boolean;
  /** למפעל יש תיבת מייל לשליחה. בלי — הבקשות עוברות למשימות של המשרד, ואין "שליחה שוב" */
  mail: boolean;
};

function stationAccess(member: Member, centerId: string) {
  if (!centerId) throw new MesError("לא נבחרה תחנה");
  if (
    member.role !== "manager" &&
    !member.machines.some((m) => m.centerId === centerId)
  )
    throw new MesError("אין לך מכונה בתחנה הזו");
}

const parsedItem = (v: MaterialItemResult | string | null): MaterialItemResult | null => (typeof v === "string" ? (JSON.parse(v) as MaterialItemResult) : v);

/** שם התחנה כפי שהמפעל קרא לה */
function stationName(member: Member, centerId: string): string {
  return (
    member.stageNames.find((s) => s.id === centerId)?.name ||
    centerName(centerId)
  );
}

async function readView(
  sql: Sql,
  member: Member,
  centerId: string,
): Promise<MaterialsView> {
  const materials = await sql<{
    id: string;
    name: string;
    photo: string;
    last_qty: number | null;
    last_at: string | null;
    last_by: string | null;
    mine_at: string | null;
    item_key: string | null;
  }>`
    select m.id, m.name, m.photo,
           r.qty as last_qty, r.created_at::text as last_at, r.requested_by_name as last_by,
           (select max(x.created_at)::text from material_requests x where x.material_id = m.id and x.plant_id = m.plant_id and x.requested_by = ${member.userId}) as mine_at,
           (select x.hash_item -> 'item' ->> 'itemKey' from material_requests x where x.material_id = m.id and x.plant_id = m.plant_id and x.hash_item -> 'item' ->> 'itemKey' is not null order by x.created_at desc limit 1) as item_key
    from station_materials m
    left join lateral (select qty, created_at, requested_by_name from material_requests x where x.material_id = m.id and x.plant_id = m.plant_id order by created_at desc limit 1) r on true
    where m.plant_id = ${member.plantId} and m.center_id = ${centerId}
    order by r.created_at desc nulls last, m.name
  `;
  // צילומים ישנים (base64 במסד) עוברים ל־Blob בפעם הראשונה שהרשימה נקראת
  if ((await blobServer()).blobReady())
    for (const m of materials.filter((x) => x.photo.startsWith("data:"))) {
      const moved = await (await blobServer()).saveDataUrl(member.plantId, "materials", m.photo);
      if (moved === m.photo) continue;
      await sql`update station_materials set photo = ${moved} where id = ${m.id} and photo = ${m.photo}`;
      m.photo = moved;
    }
  const history = await sql<{
    id: string;
    material_id: string;
    name: string;
    photo: string;
    qty: number;
    by: string;
    requested_by: string;
    created_at: string;
    sent_at: string | null;
    error: string;
    hash_item: MaterialItemResult | string | null;
    status: string;
    po_number: number | string | null;
    po_due: string | null;
    po_qty: number | string | null;
    po_received: number | string | null;
    supplier_date: string | null;
  }>`
    select r.id, r.material_id, m.name, m.photo, r.qty, r.requested_by_name as by, r.requested_by, r.created_at::text as created_at, r.sent_at::text as sent_at, r.error, r.hash_item,
           r.status, r.po_number, r.po_due::text as po_due, r.po_qty, r.po_received, o.supplier_date::text as supplier_date
    from material_requests r join station_materials m on m.id = r.material_id
    left join purchase_orders o on o.id = r.gf_order_id and o.plant_id = r.plant_id
    where r.plant_id = ${member.plantId} and r.center_id = ${centerId}
    order by r.created_at desc limit 200
  `;
  const canLocate = hasRole(member, "admin");
  const today = israelYmd();
  const purchasing = hasModule(member, "purchasing");
  const lookup = canLocate ? await (await import("@/lib/mes/material-item.server")).lookupStats(member.plantId) : null;
  const { viewUrl } = await blobServer();
  return {
    centerId,
    center: stationName(member, centerId),
    canLocate,
    lookup,
    purchasing,
    mail: await materialMailOn(sql, member.plantId),
    materials: materials.map((m) => ({
      id: m.id,
      name: m.name,
      photo: viewUrl(m.photo),
      lastQty: m.last_qty === null ? null : Number(m.last_qty),
      lastAt: m.last_at ?? "",
      lastBy: m.last_by ?? "",
      mineAt: m.mine_at ?? "",
      itemKey: m.item_key ?? "",
    })),
    history: history.map((h) => ({
      id: h.id,
      materialId: h.material_id,
      name: h.name,
      photo: viewUrl(h.photo),
      qty: Number(h.qty),
      by: h.by,
      mine: h.requested_by === member.userId,
      createdAt: h.created_at,
      sentAt: h.sent_at ?? "",
      error: h.error,
      order: stationItem(parsedItem(h.hash_item)),
      item: canLocate ? parsedItem(h.hash_item) : null,
      purchase: purchasing ? stationPurchase(h, today) : null,
    })),
  };
}

export const listMaterials = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 40))
  .middleware([authMiddleware])
  .handler(
    async ({ data: centerId, context }): Promise<Result<MaterialsView>> => {
      return settle(async () => {
        const member = await requireMember(context.userId, { partner: true });
        stationAccess(member, centerId);
        return readView(await getSql(), member, centerId);
      });
    },
  );

/** הצילום כקובץ מצורף (מ־Blob או מ־data URL) */
async function attachmentOf(
  photo: string,
  name: string,
): Promise<{ filename: string; content: Buffer; contentType: string }[]> {
  const file = photo ? await (await blobServer()).readStored(photo) : null;
  if (!file || !file.contentType.startsWith("image/")) return [];
  const ext =
    file.contentType
      .split("/")[1]!
      .replace("jpeg", "jpg")
      .replace(/[^a-z]/g, "") || "jpg";
  const safe =
    name
      .replace(/[^\p{L}\p{N}\- ]+/gu, "")
      .trim()
      .replace(/\s+/g, "-")
      .slice(0, 40) || "material";
  return [{ filename: `${safe}.${ext}`, content: file.bytes, contentType: file.contentType }];
}


/** גוף המייל: טבלה קצרה מימין לשמאל */
function mailHtml(
  center: string,
  rows: [string, string][],
  photo: boolean,
): string {
  const trs = rows
    .map(
      ([k, v]) =>
        `<tr><td style="color:#667085;padding:3px 0 3px 16px">${esc(k)}</td><td style="padding:3px 0">${esc(v)}</td></tr>`,
    )
    .join("");
  return `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px;line-height:1.7;color:#0f1b2d">שלום,<br>בקשה לחומר עזר מתחנת <b>${esc(center)}</b>:<table style="margin-top:8px;border-collapse:collapse">${trs}</table><div style="margin-top:10px;font-size:13px;color:#667085">${photo ? "הצילום מצורף. " : ""}נשלח מ־GOLD FLOW.</div></div>`;
}

/**
 * הבקשה כמשימה (בעלים 3.11.2026: "כמשימה למנהלי אדמיניסטרציה (ולמנהל מפעל)", "תוסיף גם רכש אחרון"). אחת לבקשה, והמזהה נגזר ממנה:
 * איתור שמגיע מאוחר, ניסיון חוזר או נעילה מעדכנים את הפרטים, והסטטוס נשאר. תקלה כאן לא נוגעת בבקשה עצמה.
 */
async function requestTask(sql: Sql, member: Member, requestId: string): Promise<void> {
  try {
    const r = (
      await sql<{ center_id: string; name: string; qty: number; by: string; created_at: Date | string; hash_item: MaterialItemResult | string | null }>`
        select r.center_id, m.name, r.qty, r.requested_by_name as by, r.created_at, r.hash_item
        from material_requests r join station_materials m on m.id = r.material_id where r.id = ${requestId} and r.plant_id = ${member.plantId}
      `
    )[0];
    if (!r) return;
    const center = stationName(member, r.center_id);
    const qty = Number(r.qty).toLocaleString("he-IL");
    const item = parsedItem(r.hash_item);
    const title = requestSubject(center, r.name, qty, item).slice(0, 200);
    const description = [
      `תחנה: ${center}`,
      `חומר: ${r.name}`,
      `כמות: ${qty}`,
      `ביקש: ${r.by || "—"}`,
      `התקבלה: ${fmtDateTime(r.created_at)}`,
      ...(item ? itemRows(item, fmtDate, { price: false }).map(([k, v]) => `${k}: ${v}`) : []),
      "הצילום: במסך התחנה, חומרי עזר ← היסטוריה.",
    ]
      .join("\n")
      .slice(0, 2000);
    const adminNote = item?.item ? priceNote(item.item) : "";
    const id = `material-${requestId}`;
    const known = await sql<{ id: string }>`update tasks set title = ${title}, description = ${description}, admin_note = ${adminNote}, updated_at = now() where id = ${id} and plant_id = ${member.plantId} returning id`;
    if (known[0]) return;
    const due = addWorkdays(israelYmd(), 0, isBusinessDay);
    const added = await sql<{ id: string }>`
      insert into tasks (id, plant_id, title, description, admin_note, status, priority, assignee_role, start_date, due_date, center_id, created_by, created_by_name)
      values (${id}, ${member.plantId}, ${title}, ${description}, ${adminNote}, 'todo', 'normal', ${ADMIN_PRODUCTION}, ${due}::date, ${due}::date, ${r.center_id}, ${member.userId}, ${member.displayName})
      on conflict (id) do nothing returning id
    `;
    // בפעמון כבר ביום הבקשה
    if (added[0]) await sql`insert into task_reminders (id, plant_id, task_id, remind_days_before) values (${crypto.randomUUID()}, ${member.plantId}, ${id}, 0)`;
  } catch (e) {
    console.error("[material-task]", e instanceof Error ? e.message : e);
  }
}

/**
 * שולח את הבקשה עם המק"ט והרכש האחרון, באותו מייל. האיתור מקבל זמן מוגבל, ותקלה בו לא נוגעת בבקשה: מה שלא הספיק יוצא אחר כך במייל נפרד.
 */
async function sendWithItem(sql: Sql, member: Member, requestId: string, centerId: string) {
  const { locateBudget, locateMaterialItem, mailMaterialItem } = await import("@/lib/mes/material-item.server");
  let done = false;
  const work = locateMaterialItem({ plantId: member.plantId, userId: member.userId, requestId })
    .catch((e) => {
      console.error("[material-item]", e instanceof Error ? e.message : e);
      return null;
    })
    .finally(() => {
      done = true;
    });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work, new Promise((go) => (timer = setTimeout(go, locateBudget())))]);
  clearTimeout(timer);
  const inTime = done;
  await requestTask(sql, member, requestId);
  const result = await sendRequest(sql, member, requestId);
  if (!inTime) {
    const late = work.then(async (found) => {
      if (!found) return;
      const to = await materialRecipients(sql, member.plantId);
      if (to.length) await mailMaterialItem(member.plantId, to, stationName(member, centerId), requestId, found);
      await requestTask(sql, member, requestId);
    });
    if (process.env.VERCEL === "1") {
      const { waitUntil } = await import("@vercel/functions");
      waitUntil(late);
    } else await late;
  }
  return result;
}

/** שולח את הבקשה במייל ורושם "נשלח" (או את השגיאה) */
async function sendRequest(
  sql: Sql,
  member: Member,
  requestId: string,
): Promise<{ sent: boolean; sentAt: string; error: string; tasked?: boolean }> {
  // מפעל בלי תיבת מייל מחוברת (מפעל חדש בליבה בלבד, הבעלים 9.12.2026): הבקשה נשמרה ונפתחה עליה משימה למשרד (requestTask) — זה המסלול שלה,
  // לא תקלה. לא מנסים לשלוח ולא רושמים שגיאה; המסך אומר שהבקשה במשימות של המשרד
  if (!(await materialMailOn(sql, member.plantId))) return { sent: false, sentAt: "", error: "", tasked: true };
  const to = await materialRecipients(sql, member.plantId);
  const r = (
    await sql<{
      center_id: string;
      name: string;
      photo: string;
      qty: number;
      by: string;
      created_at: Date | string;
      hash_item: MaterialItemResult | string | null;
    }>`
    select r.center_id, m.name, m.photo, r.qty, r.requested_by_name as by, r.created_at, r.hash_item
    from material_requests r join station_materials m on m.id = r.material_id where r.id = ${requestId} and r.plant_id = ${member.plantId}
  `
  )[0];
  if (!r) throw new MesError("הבקשה לא נמצאה");
  const center = stationName(member, r.center_id);
  const qty = Number(r.qty).toLocaleString("he-IL");
  const when = fmtDateTime(r.created_at);
  const item = parsedItem(r.hash_item);
  const details = item ? itemRows(item, fmtDate) : [];
  const lines = [
    `שלום,`,
    `בקשה לחומר עזר מתחנת ${center}:`,
    ``,
    `תחנה: ${center}`,
    `חומר: ${r.name}`,
    `כמות: ${qty}`,
    `ביקש: ${r.by || "—"}`,
    `נשלח: ${when}`,
    ...details.map(([k, v]) => `${k}: ${v}`),
    ``,
    r.photo ? `הצילום מצורף. נשלח מ־GOLD FLOW.` : `נשלח מ־GOLD FLOW.`,
  ];
  try {
    await (await sendServer()).sendPlantMail(member.plantId, {
      to,
      subject: requestSubject(center, r.name, qty, item),
      text: lines.join("\n"),
      html: mailHtml(
        center,
        [
          ["תחנה", center],
          ["חומר", r.name],
          ["כמות", qty],
          ["ביקש", r.by || "—"],
          ["נשלח", when],
          ...details,
        ],
        !!r.photo,
      ),
      attachments: await attachmentOf(r.photo, r.name),
    });
  } catch (e) {
    const error =
      (e instanceof Error ? e.message : String(e)).slice(0, 300) ||
      "המייל לא יצא";
    await sql`update material_requests set error = ${error} where id = ${requestId}`;
    return { sent: false, sentAt: "", error };
  }
  const sent = (
    await sql<{
      sent_at: string;
    }>`update material_requests set sent_at = now(), error = '' where id = ${requestId} returning sent_at::text as sent_at`
  )[0];
  return { sent: true, sentAt: sent?.sent_at ?? "", error: "" };
}

export const requestMaterial = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      centerId: str(o.centerId, 40),
      materialId: str(o.materialId, 80),
      name: str(o.name, 120).replace(/\s+/g, " "),
      photo: typeof o.photo === "string" ? o.photo : "",
      qty: num(o.qty),
    };
  })
  .middleware([authMiddleware])
  .handler(
    async ({
      data,
      context,
    }): Promise<
      Result<{
        sent: boolean;
        sentAt: string;
        error: string;
        /** אין תיבת מייל: הבקשה עברה למשימות של המשרד */
        tasked?: boolean;
        to: string[];
        view: MaterialsView;
      }>
    > => {
      return settle(async () => {
        const member = await requireMember(context.userId, { partner: true });
        stationAccess(member, data.centerId);
        if (!(data.qty > 0) || data.qty > 100000)
          throw new MesError("צריך כמות");
        const sql = await getSql();
        let materialId = data.materialId;
        if (materialId) {
          const found = (
            await sql<{
              id: string;
            }>`select id from station_materials where id = ${materialId} and plant_id = ${member.plantId} and center_id = ${data.centerId}`
          )[0];
          if (!found) throw new MesError("החומר לא ברשימה של התחנה");
        } else {
          if (!data.name) throw new MesError("צריך שם לחומר");
          // אותו שם שכבר ברשימה — אותו חומר (והצילום מהפעם הראשונה נשמר)
          const same = (
            await sql<{
              id: string;
            }>`select id from station_materials where plant_id = ${member.plantId} and center_id = ${data.centerId} and lower(name) = lower(${data.name})`
          )[0];
          if (same) materialId = same.id;
          else {
            if (!/^data:image\//.test(data.photo))
              throw new MesError("צריך צילום לחומר חדש");
            if (data.photo.length > MAX_PHOTO)
              throw new MesError("הצילום גדול מדי");
            materialId = crypto.randomUUID();
            await sql`
            insert into station_materials (id, plant_id, center_id, name, photo, created_by, created_by_name)
            values (${materialId}, ${member.plantId}, ${data.centerId}, ${data.name}, ${await (await blobServer()).saveDataUrl(member.plantId, "materials", data.photo)}, ${member.userId}, ${member.displayName})
          `;
          }
        }
        const requestId = crypto.randomUUID();
        await sql`
        insert into material_requests (id, plant_id, center_id, material_id, qty, requested_by, requested_by_name)
        values (${requestId}, ${member.plantId}, ${data.centerId}, ${materialId}, ${data.qty}, ${member.userId}, ${member.displayName})
      `;
        const result = await sendWithItem(sql, member, requestId, data.centerId);
        return {
          ...result,
          to: await materialRecipients(sql, member.plantId),
          view: await readView(sql, member, data.centerId),
        };
      });
    },
  );

/** בקשה שהמייל שלה לא יצא — שליחה חוזרת */
export const resendMaterial = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(
    async ({
      data: requestId,
      context,
    }): Promise<
      Result<{
        sent: boolean;
        sentAt: string;
        error: string;
        /** אין תיבת מייל: הבקשה עברה למשימות של המשרד */
        tasked?: boolean;
        view: MaterialsView;
      }>
    > => {
      return settle(async () => {
        const member = await requireMember(context.userId, { partner: true });
        const sql = await getSql();
        const r = (
          await sql<{
            center_id: string;
            sent_at: string | null;
          }>`select center_id, sent_at::text as sent_at from material_requests where id = ${requestId} and plant_id = ${member.plantId}`
        )[0];
        if (!r) throw new MesError("הבקשה לא נמצאה");
        stationAccess(member, r.center_id);
        if (r.sent_at) throw new MesError("הבקשה כבר נשלחה");
        const result = await sendRequest(sql, member, requestId);
        return { ...result, view: await readView(sql, member, r.center_id) };
      });
    },
  );

/** איתור הפריט בחשבשבת שוב, למשל אחרי תקלה, או לבקשה מלפני שזה נבנה. בעלים ואדמיניסטרציה */
export const findMaterialItem = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: requestId, context }): Promise<Result<{ view: MaterialsView }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      if (!hasRole(member, "admin")) throw new MesError("איתור בחשבשבת: לבעלים ולאדמיניסטרציה");
      const sql = await getSql();
      const r = (await sql<{ center_id: string }>`select center_id from material_requests where id = ${requestId} and plant_id = ${member.plantId}`)[0];
      if (!r) throw new MesError("הבקשה לא נמצאה");
      const { locateMaterialItem, mailMaterialItem } = await import("@/lib/mes/material-item.server");
      const found = await locateMaterialItem({ plantId: member.plantId, userId: member.userId, requestId });
      if (!found) throw new MesError("אין במפעל חיבור לחשבשבת");
      const to = await materialRecipients(sql, member.plantId);
      if (to.length) await mailMaterialItem(member.plantId, to, stationName(member, r.center_id), requestId, found);
      await requestTask(sql, member, requestId);
      return { view: await readView(sql, member, r.center_id) };
    });
  });

/** מנהל סימן שתיקן בחשבשבת את המק"ט שהתווית שונה ממנו בספרה: האזהרה יורדת. בעלים ואדמיניסטרציה */
export const handleItemTypo = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { requestId: str(o.requestId, 80), itemKey: str(o.itemKey, 40) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ view: MaterialsView }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      if (!hasRole(member, "admin")) throw new MesError("סימון טופל: לבעלים ולאדמיניסטרציה");
      const sql = await getSql();
      const r = (await sql<{ center_id: string }>`select center_id from material_requests where id = ${data.requestId} and plant_id = ${member.plantId}`)[0];
      if (!r) throw new MesError("הבקשה לא נמצאה");
      const { markTypoHandled } = await import("@/lib/mes/material-item.server");
      await markTypoHandled({ plantId: member.plantId, itemKey: data.itemKey });
      return { view: await readView(sql, member, r.center_id) };
    });
  });

/** אדם קבע את המק"ט: ננעל באינדקס, ומעכשיו הבקשות של החומר הזה הולכות ישר אליו. בעלים ואדמיניסטרציה */
export const lockItemForMaterial = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { requestId: str(o.requestId, 80), itemKey: str(o.itemKey, 40) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ view: MaterialsView }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      if (!hasRole(member, "admin")) throw new MesError("נעילת מק\"ט: לבעלים ולאדמיניסטרציה");
      if (!data.itemKey.trim()) throw new MesError("צריך מק\"ט");
      const sql = await getSql();
      const r = (await sql<{ center_id: string }>`select center_id from material_requests where id = ${data.requestId} and plant_id = ${member.plantId}`)[0];
      if (!r) throw new MesError("הבקשה לא נמצאה");
      const { lockMaterialItem } = await import("@/lib/mes/material-item.server");
      try {
        await lockMaterialItem({ plantId: member.plantId, userId: member.userId, requestId: data.requestId, itemKey: data.itemKey, by: member.displayName });
      } catch (e) {
        throw new MesError(e instanceof Error ? e.message : "הנעילה נכשלה");
      }
      await requestTask(sql, member, data.requestId);
      return { view: await readView(sql, member, r.center_id) };
    });
  });
