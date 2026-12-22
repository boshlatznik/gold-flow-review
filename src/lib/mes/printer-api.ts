/** מדפסות המפעל. השילוט יוצא מהשרת למדפסת שנבחרה, או לברירת המחדל של התחנה. */
import { orderPrinter } from "@/lib/mes/rules/order-form";
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { CENTERS, centerName, SHIP_STAGE } from "@/lib/mes/catalog";
import { plantStages } from "@/lib/mes/plant-stages";
import { printViaAgent, queuePrintJob } from "@/lib/mes/print-agent";
import { MesError, requireMember, requireRole, settle as settleWith, type Result } from "@/lib/mes/api/core";
import { rolesOf, type ManagerRole } from "@/lib/mes/rules/roles";
import { agentOnlineInterval } from "@/lib/mes/rules/agent-wait";
import { SERVER_PRINT_FRESH_MIN, a4Reason, serverA4Agent, type A4Agent } from "@/lib/mes/rules/a4-why";
import { printerOptionLabel } from "@/lib/mes/rules/remote-printer";
import { partnerOfUser, partnerOwnsPrinter } from "@/lib/mes/partner-printer";
import { BROWSER_QUEUE, isBrowserKind, nextStart, paperOfKind, printKindOf, readLayout, readSheet, sheetProblem, startCell, type PrintKindId, type PrintLayout } from "@/lib/mes/rules/browser-print";

export { printerOptionLabel };

class PrinterError extends MesError {}

function str(v: unknown, max = 80): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

const settle = <T>(fn: () => Promise<T>) => settleWith(fn, "לא הצלחתי לעדכן מדפסות");

/** עבודה לסוכן במדפסת שמדפיסה מהדפדפן */
export const BROWSER_REFUSAL = "המדפסת מדפיסה מחלון ההדפסה של הדפדפן, לא דרך סוכן ההדפסה";

/**
 * המדפסות של המפעל, כמו ברשימת המדפסות במערכת הקיימת (Pisga PLMS). מפעל ההדגמה (bootstrap) מקבל אותן; מפעל חדש של לקוח — לא (ensurePrinters).
 * name = "שם תצוגה" שם, model = "שם מלא". queue: IP = מדבקות Brother (שליחה גולמית לפורט 9100),
 * win:<שם> = מדפסת Windows במחשב של סוכן ההדפסה (שילוט A4). מפעל קיים עודכן במיגרציה 0025.
 */
const SEED: { key: string; name: string; queue: string; location: string; model: string }[] = [
  { key: "brother-office", name: "מדפסת מדבקות משרד", queue: "10.20.30.252", location: "מדבקות · משרד", model: "Brother-Office" },
  { key: "brother-levana", name: "מדפסת מדבקות לבנה", queue: "10.20.30.251", location: "מדבקות · לבנה", model: "Brother - Levana" },
  { key: "hp-glue", name: "מדפסת הדבקה", queue: "win:NPIAE2915 (HP LaserJet M402n)", location: "שילוט · הדבקה", model: "M402n_glue" },
  { key: "hp-tamir", name: "מדפסת עובד", queue: "win:NPI0FA5AC (HP LaserJet M402n)", location: "שילוט · עובד", model: "M402n" },
  { key: "lexmark-gil", name: "מדפסת משרד ב", queue: "win:ET0021B719BD7E-2", location: "שילוט · משרד ב", model: "ET0021B719BD7E" },
  { key: "canon-hakama", name: "מדפסת הקמה", queue: "10.20.30.92", location: "שילוט · הקמה", model: "LBP211/212" },
  { key: "oki-zoran", name: "מדפסת עובד ב", queue: "OKI_TAMIR", location: "שילוט · כבויה, בלי כתובת", model: "OKI_TAMIR" },
];

/** ברירת מחדל לתחנה. שאר התחנות בוחרות בחלון ההדפסה. */
const DEFAULT_KEY: Record<string, string> = {
  glue: "hp-glue",
};

/** הגדרת המדפסות וברירות המחדל לתחנות — שמורה לבעלים (משתמש, 16.10.2026) */
/** also — תפקיד שמותר לו גם הפעולה הזו (מדפסת לשלב, מלשונית השלבים: גם קדם דפוס, בעלים 2.11.2026) */
async function managerPlant(userId: string, ...also: ManagerRole[]) {
  const sql = await getSql();
  const rows = await sql<{ plant_id: string; role: string; roles: string | null }>`
    select plant_id, role, roles from members where user_id = ${userId}
  `;
  const row = rows[0];
  if (!row) throw new PrinterError("אין מפעל לחשבון");
  const mine = rolesOf(row.roles);
  if (!(row.role === "manager" && (mine.includes("owner") || also.some((r) => mine.includes(r))))) throw new PrinterError("ההגדרה הזו שמורה לבעלים");
  return row.plant_id;
}

const seededPlants = new Set<string>();

/**
 * זריעת מדפסות ברירת מחדל, פעם אחת לכל מפעל.
 * קודם זה רץ בכל קריאה, ולכן תחנה שהמנהל ניקה לה מדפסת קיבלה אותה בחזרה.
 */
export async function ensurePrinters(plantId: string) {
  if (seededPlants.has(plantId)) return;
  const sql = await getSql();
  const existing = await sql<{ n: number }>`select count(*)::int as n from printers where plant_id = ${plantId}`;
  if (Number(existing[0]?.n) > 0) {
    seededPlants.add(plantId);
    return;
  }
  // אלה המדפסות של אות הזהב (שמות, כתובות IP, תורי Windows במחשב הסוכן). רק מפעל ההדגמה של bootstrap (seedFloor, המכונות `<מפעל>-kba`…)
  // מקבל אותן. מפעל חדש של לקוח (אשף /start, ליבה בלבד — הבעלים 9.12.2026) מתחיל בלי מדפסות: אחרת השלט "יוצא" למדפסת שאין לו ולסוכן שאין לו
  const demo = await sql<{ demo: boolean }>`select exists (select 1 from machines where id = ${`${plantId}-kba`} and plant_id = ${plantId}) as demo`;
  if (!demo[0]?.demo) {
    seededPlants.add(plantId);
    return;
  }
  for (const printer of SEED) {
    await sql`
      insert into printers (id, plant_id, name, queue_name, location, model)
      values (${`${plantId}-pr-${printer.key}`}, ${plantId}, ${printer.name}, ${printer.queue}, ${printer.location}, ${printer.model})
      on conflict do nothing
    `;
  }
  for (const center of CENTERS) {
    const key = DEFAULT_KEY[center.id];
    if (!key) continue;
    await sql`
      insert into station_printers (plant_id, center_id, printer_id, kind)
      values (${plantId}, ${center.id}, ${`${plantId}-pr-${key}`}, ${"sign"})
      on conflict (plant_id, center_id, kind) do nothing
    `;
  }
  seededPlants.add(plantId);
}

/** paper: "label" = מדבקות 62 מ״מ (Brother, ל־IP); "a4" = דף רגיל דרך Windows במחשב סוכן ההדפסה */
export type PrinterPaper = "label" | "a4";
/** שני סוגי הדפסה בתחנה: מדבקות (תווית מיכל) ושילוט (שלט משטח / A4) — לכל אחד ברירת מחדל משלו */
/** label — תווית מיכל; sign — שלט משטח; note — תעודות משלוח (מדפסת המשרד, לשלב "ממתין למשלוח"; בעלים 1.11) */
export type PrintKind = "label" | "sign" | "note";
const kindOf = (v: unknown): PrintKind => (v === "label" ? "label" : v === "note" ? "note" : "sign");
export type StationPrinter = {
  id: string;
  name: string;
  queueName: string;
  location: string;
  paper: PrinterPaper;
  /** מדפסת אצל ספק או לקוח. בלי השדה — מדפסת המפעל, כמו קודם */
  remote?: boolean;
  online?: boolean;
  partnerName?: string;
  /** סוג דפדפן (rules/browser-print.ts): מדפיסים מחלון ההדפסה, לא דרך הסוכן. בלי השדה — סוכן / שרת, כמו קודם */
  kind?: PrintKindId;
  layout?: PrintLayout;
  /** גיליון מדבקות: התווית שממנה מתחילים בפעם הבאה */
  next?: number;
};

type DbPrinter = {
  id: string;
  name: string;
  queue_name: string;
  location: string;
  paper: string;
  model: string;
  partner_id?: string | null;
  partner_name?: string | null;
  online?: boolean | null;
  print_kind?: string | null;
  print_layout?: unknown;
  sheet_next?: number | null;
};

function jsonOf(v: unknown): unknown {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return {};
  }
}

function toStation(row: DbPrinter): StationPrinter {
  const kind = printKindOf(row.print_kind);
  const base: StationPrinter = { id: row.id, name: row.name, queueName: row.queue_name, location: row.location, paper: paperOf(row) };
  if (kind) {
    base.kind = kind;
    base.layout = readLayout(kind, jsonOf(row.print_layout));
    if (kind === "a4-label-sheet") base.next = startCell(base.layout.sheet!, row.sheet_next ?? 1);
  }
  if (!row.partner_id) return base;
  return { ...base, remote: true, online: Boolean(row.online), partnerName: row.partner_name || "" };
}

/**
 * הגדרות המדפסות השתנו (מפרט 03b): עבודה שכבר בתור יכולה להפוך לזמינה לסוכן בלי כתיבה (מדפסת חדשה / מוחזרת, מדפסת למכונה או לשלב),
 * ולכן המונה עולה והסוכנים בודקים במסד. .server — import דינמי, כמו בשאר הקובץ (npm run build)
 */
async function printersChanged(plantId: string) {
  await (await import("@/lib/mes/print-wake.server")).notePrintWork(plantId);
}

async function wakeRemote(plantId: string, printerId: string) {
  const sql = await getSql();
  await sql`
    update print_agents set wake_until = now() + interval '2 minutes'
    where plant_id = ${plantId} and partner_id <> ''
      and id = (select agent_id from printers where id = ${printerId} and plant_id = ${plantId} and partner_id <> '')
  `;
  // dynamic: .server modules must not be imported at the top of a file the client bundle reaches
  const { noteAwake } = await import("@/lib/mes/print-wake.server");
  await noteAwake(plantId);
}

/** סוג הנייר: מה שנקבע בניהול; בלי — לפי השם והדגם (Brother / "מדבקות" = מדבקות, כל השאר A4) */
export function paperOf(row: { paper?: string | null; name: string; queue_name?: string; model?: string | null; print_kind?: string | null }): PrinterPaper {
  const byKind = paperOfKind(printKindOf(row.print_kind));
  if (byKind) return byKind;
  if (row.paper === "label" || row.paper === "a4") return row.paper;
  return /מדבקות/.test(row.name) || /brother|ql-/i.test(`${row.model ?? ""} ${row.queue_name ?? ""}`) ? "label" : "a4";
}

/** בהדפסת שלט — רק מדפסות A4; בהדפסת תווית מיכל — רק מדפסות מדבקות (בעלים 1.11: "בהדפסת שלט הצגת המדפסות A4 בלבד ללא מדבקות") */
export function printersFor(list: StationPrinter[], kind: PrintKind): StationPrinter[] {
  return list.filter((p) => (kind === "label" ? p.paper === "label" : p.paper !== "label"));
}

/** המדפסת שנבחרת מהרשימה: הנוכחית או ברירת המחדל של התחנה — אם היא ברשימה; אחרת הראשונה */
export function printerIn(list: StationPrinter[], ...ids: (string | undefined | null)[]): string {
  return ids.find((id) => id && list.some((p) => p.id === id)) ?? list[0]?.id ?? "";
}

/** מדפסת ברירת המחדל של התחנה לסוג ההדפסה (מדבקות / שילוט). אין — null, וההדפסה נעצרת עם קישור לניהול */
export async function printerForCenter(plantId: string, centerId: string, kind: PrintKind = "sign", machineId = ""): Promise<StationPrinter | null> {
  await ensurePrinters(plantId);
  const sql = await getSql();
  // מדפסת של המכונה קודמת למדפסת של השלב. מדפסת שהושבתה: חוזרים למדפסת של השלב
  if (machineId) {
    const own = (await sql<DbPrinter>`
      select p.id, p.name, p.queue_name, p.location, p.paper, p.model, p.partner_id,
           coalesce(to_jsonb(p)->>'print_kind', '') as print_kind, coalesce(to_jsonb(p)->'print_layout', '{}'::jsonb) as print_layout, coalesce((to_jsonb(p)->>'sheet_next')::int, 1) as sheet_next,
             coalesce(part.name, '') as partner_name,
             coalesce(a.last_seen > now() - ${agentOnlineInterval(new Date())}::interval, false) as online
      from machine_printers m
      join printers p on p.id = m.printer_id
      left join partners part on part.id = p.partner_id
      left join print_agents a on a.id = p.agent_id and p.partner_id <> ''
      where m.plant_id = ${plantId} and m.machine_id = ${machineId} and m.kind = ${kind} and p.active = true
    `)[0];
    if (own) return toStation(own);
  }
  const rows = await sql<DbPrinter>`
    select p.id, p.name, p.queue_name, p.location, p.paper, p.model, p.partner_id,
           coalesce(to_jsonb(p)->>'print_kind', '') as print_kind, coalesce(to_jsonb(p)->'print_layout', '{}'::jsonb) as print_layout, coalesce((to_jsonb(p)->>'sheet_next')::int, 1) as sheet_next,
           coalesce(part.name, '') as partner_name,
           coalesce(a.last_seen > now() - ${agentOnlineInterval(new Date())}::interval, false) as online
    from station_printers s
    join printers p on p.id = s.printer_id
    left join partners part on part.id = p.partner_id
    left join print_agents a on a.id = p.agent_id and p.partner_id <> ''
    where s.plant_id = ${plantId} and s.center_id = ${centerId} and s.kind = ${kind} and p.active = true
  `;
  const row = rows[0];
  if (!row) return null;
  return toStation(row);
}

/** המדפסות שנבחרו למכונות של שלב: למסך התחנה, שיודע על איזו מכונה העובד */
export async function machinePrintersOf(plantId: string, centerId: string): Promise<Record<string, { sign?: StationPrinter; label?: StationPrinter }>> {
  const sql = await getSql();
  const rows = await sql<DbPrinter & { machine_id: string; kind: string }>`
    select m.machine_id, m.kind, p.id, p.name, p.queue_name, p.location, p.paper, p.model, p.partner_id,
           coalesce(to_jsonb(p)->>'print_kind', '') as print_kind, coalesce(to_jsonb(p)->'print_layout', '{}'::jsonb) as print_layout, coalesce((to_jsonb(p)->>'sheet_next')::int, 1) as sheet_next,
           coalesce(part.name, '') as partner_name,
           coalesce(a.last_seen > now() - ${agentOnlineInterval(new Date())}::interval, false) as online
    from machine_printers m
    join printers p on p.id = m.printer_id
    join machines mc on mc.id = m.machine_id
    left join partners part on part.id = p.partner_id
    left join print_agents a on a.id = p.agent_id and p.partner_id <> ''
    where m.plant_id = ${plantId} and mc.center_id = ${centerId} and p.active = true
  `;
  const out: Record<string, { sign?: StationPrinter; label?: StationPrinter }> = {};
  for (const r of rows) {
    const printer = toStation(r);
    out[r.machine_id] = { ...out[r.machine_id], [r.kind === "label" ? "label" : "sign"]: printer };
  }
  return out;
}

export async function printerById(plantId: string, printerId: string): Promise<StationPrinter | null> {
  await ensurePrinters(plantId);
  const sql = await getSql();
  const rows = await sql<DbPrinter>`
    select p.id, p.name, p.queue_name, p.location, p.paper, p.model, p.partner_id,
           coalesce(to_jsonb(p)->>'print_kind', '') as print_kind, coalesce(to_jsonb(p)->'print_layout', '{}'::jsonb) as print_layout, coalesce((to_jsonb(p)->>'sheet_next')::int, 1) as sheet_next,
           coalesce(part.name, '') as partner_name,
           coalesce(a.last_seen > now() - ${agentOnlineInterval(new Date())}::interval, false) as online
    from printers p
    left join partners part on part.id = p.partner_id
    left join print_agents a on a.id = p.agent_id and p.partner_id <> ''
    where p.id = ${printerId} and p.plant_id = ${plantId} and p.active = true
  `;
  const row = rows[0];
  if (!row) return null;
  return toStation(row);
}

/** מדפסת לדף A4 והאם אפשר להדפיס בה עכשיו: מותקנת ב־Windows (win:) ומחשב הדפסה מחובר רואה אותה */
export type A4Printer = StationPrinter & { ready: boolean; why: string };

/**
 * בעלים 17.12.2026 08:04: "למה לא הדפיס כשהיוזר לא היה מחובר ב gold server?" — סוכן ההדפסה הישן שתק מ־20:49, ותוכנת השרת
 * (שירות, בלי משתמש מחובר) חיכתה כגיבוי, אבל האתר סירב ליצור את העבודה כי בדק רק את הסוכנים הישנים. שרת מפעל חי שמודול ההדפסה
 * שלו רץ, והשירות שלו רואה את התור, יכול להדפיס בו (כגיבוי או כבעלים): נחשב כמחשב הדפסה מחובר.
 */
async function serverPrintAgents(plantId: string): Promise<A4Agent[]> {
  const sql = await getSql();
  const rows = await sql<{ name: string; computer: string; status: unknown; fresh: boolean; seen: string }>`
    select name, coalesce(computer, '') as computer, status,
           coalesce(last_hello_at > now() - make_interval(mins => ${SERVER_PRINT_FRESH_MIN}), false) as fresh,
           coalesce(to_char(last_hello_at at time zone 'Asia/Jerusalem', 'DD.MM HH24:MI'), '') as seen
    from servers
    where plant_id = ${plantId} and kind = 'plant' and revoked_at is null
  `;
  return rows.map((r) => serverA4Agent(r));
}

/** למה אי אפשר להדפיס דף A4 במדפסת עכשיו ("" = אפשר): לפי הכתובת ומה שמחשבי ההדפסה המחוברים רואים */
async function a4Why(plantId: string): Promise<(queueName: string, location?: string) => string> {
  const sql = await getSql();
  const rows = await sql<{ id: string; name: string; computer: string; discovered: string; online: boolean; seen: string }>`
    select id, name, coalesce(computer, '') as computer, discovered,
           coalesce(last_seen > now() - ${agentOnlineInterval(new Date())}::interval, false) as online,
           coalesce(to_char(last_seen at time zone 'Asia/Jerusalem', 'DD.MM HH24:MI'), '') as seen
    from print_agents
    where plant_id = ${plantId} and partner_id = ''
  `;
  // הפעימה בזיכרון (hello מהיר בלילה) נחשבת כמו last_seen
  const { withHeartbeat } = await import("@/lib/mes/print-wake.server");
  const agents: A4Agent[] = (await withHeartbeat(rows)).map((a) => {
    let targets: string[] = [];
    try {
      targets = (JSON.parse(a.discovered || "[]") as { target?: string }[]).map((d) => d.target ?? "").filter(Boolean);
    } catch {
      // רשימה פגומה — מתעלמים
    }
    return { name: a.name, computer: a.computer, online: a.online, seen: a.seen, targets };
  });
  agents.push(...(await serverPrintAgents(plantId)));
  // Windows מקבל עבודה גם למדפסת כבויה, ושום דבר לא יוצא: מדפסת שסומנה בניהול "כבויה" לא מוצעת
  return (queueName, location = "") => a4Reason(queueName, location, agents);
}

export const listA4Printers = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<A4Printer[]>> => {
    return settle(async () => {
      const sql = await getSql();
      const who = await partnerOfUser(context.userId);
      const plantId = who?.plantId;
      if (!plantId) throw new PrinterError("אין מפעל לחשבון");
      // ספק: רק המדפסות שלו
      const partner = who.partnerId;
      await ensurePrinters(plantId);
      const rows = await sql<DbPrinter>`
        select p.id, p.name, p.queue_name, p.location, p.paper, p.model, p.partner_id,
           coalesce(to_jsonb(p)->>'print_kind', '') as print_kind, coalesce(to_jsonb(p)->'print_layout', '{}'::jsonb) as print_layout, coalesce((to_jsonb(p)->>'sheet_next')::int, 1) as sheet_next,
               coalesce(part.name, '') as partner_name,
               coalesce(a.last_seen > now() - ${agentOnlineInterval(new Date())}::interval, false) as online
        from printers p
        left join partners part on part.id = p.partner_id
        left join print_agents a on a.id = p.agent_id and p.partner_id <> ''
        where p.plant_id = ${plantId} and p.active = true and (${partner} = '' or p.partner_id = ${partner})
        order by (p.partner_id = '') desc, p.name
      `;
      const why = await a4Why(plantId);
      return rows
        .map((row) => toStation(row))
        .filter((p) => p.paper === "a4")
        .map((p): A4Printer => {
          const reason = isBrowserKind(p.kind) ? BROWSER_REFUSAL : p.remote ? (p.online ? "" : "המחשב של הספק לא מחובר") : why(p.queueName, p.location);
          return { ...p, ready: !reason, why: reason };
        });
    });
  });

/**
 * מדפסת תעודות המשלוח (בעלים 1.11: "בהפקת תעודה צריכה לצאת הדפסה אוטומטית - למשרד"): ברירת המחדל של המפעל (ניהול ←
 * מדפסות ← תעודות משלוח). null — לא נקבעה, והתעודה מודפסת מהדפדפן
 */
export const officePrinter = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<StationPrinter | null>> => {
    return settle(async () => {
      const who = await partnerOfUser(context.userId);
      const plantId = who?.plantId;
      if (!plantId) throw new PrinterError("אין מפעל לחשבון");
      // ספק: אין לו מדפסת תעודות של המפעל
      if (who.partnerId) return null;
      return printerForCenter(plantId, SHIP_STAGE, "note");
    });
  });

export const listFloorPrinters = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<StationPrinter[]>> => {
    return settle(async () => {
      const sql = await getSql();
      const who = await partnerOfUser(context.userId);
      const plantId = who?.plantId;
      if (!plantId) throw new PrinterError("אין מפעל לחשבון");
      // ספק: רק המדפסות שלו
      const partner = who.partnerId;
      await ensurePrinters(plantId);
      const rows = await sql<DbPrinter>`
        select p.id, p.name, p.queue_name, p.location, p.paper, p.model, p.partner_id,
           coalesce(to_jsonb(p)->>'print_kind', '') as print_kind, coalesce(to_jsonb(p)->'print_layout', '{}'::jsonb) as print_layout, coalesce((to_jsonb(p)->>'sheet_next')::int, 1) as sheet_next,
               coalesce(part.name, '') as partner_name,
               coalesce(a.last_seen > now() - ${agentOnlineInterval(new Date())}::interval, false) as online
        from printers p
        left join partners part on part.id = p.partner_id
        left join print_agents a on a.id = p.agent_id and p.partner_id <> ''
        where p.plant_id = ${plantId} and p.active = true and (${partner} = '' or p.partner_id = ${partner})
        order by (p.partner_id = '') desc, p.name
      `;
      return rows.map((row) => toStation(row));
    });
  });

export async function spoolLabel(input: {
  plantId: string;
  printer: StationPrinter;
  centerId: string;
  palletId: string;
  copies: number;
  body: string;
  raster?: Uint8Array;
}) {
  // באתר בענן אין תיקיית תור: השלט והתוויות מצוירים במסך ונשלחים לסוכן ההדפסה (printLabelPages / printDocumentPages)
  if (printViaAgent()) return { id: "", detail: "" };
  const sql = await getSql();
  const id = crypto.randomUUID();
  const { mkdir, writeFile } = await import("node:fs/promises");
  const dir = "/workspace/spool";
  await mkdir(dir, { recursive: true });
  const file = `${dir}/${id}.${input.raster ? "bin" : "txt"}`;
  if (input.raster) await writeFile(file, input.raster);
  else {
    const text = [
      `QUEUE ${input.printer.queueName}`,
      `PRINTER ${input.printer.name}`,
      `STATION ${centerName(input.centerId)}`,
      `COPIES ${input.copies}`,
      input.body,
    ].join("\n");
    await writeFile(file, text, "utf8");
  }
  const detail = input.raster
    ? `Brother QL-800 · 62×100 · ${input.printer.queueName}`
    : `נשלח מהשרת לתור ${input.printer.queueName}`;
  await sql`
    insert into print_jobs (id, plant_id, printer_id, pallet_id, center_id, copies, status, detail)
    values (
      ${id}, ${input.plantId}, ${input.printer.id}, ${input.palletId}, ${input.centerId}, ${input.copies},
      ${"sent"}, ${detail}
    )
  `;
  return { id, detail };
}

/**
 * מדפסת רשת: "שם התור" הוא כתובת IPv4 או שם מחשב, עם פורט אופציונלי (ברירת מחדל 9100, RAW).
 * דוגמאות: 10.20.30.252 · 10.20.30.252:9100 · tcp://ql820.local
 */
export function networkTarget(queue: string): { host: string; port: number } | null {
  const value = queue.trim().replace(/^tcp:\/\//i, "");
  const match = value.match(/^((?:\d{1,3}\.){3}\d{1,3}|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:local|lan|home|internal))(?::(\d{2,5}))?$/i);
  if (!match || (!/^tcp:\/\//i.test(queue.trim()) && !/^\d/.test(value) && !/\.(local|lan|home|internal)/i.test(value))) return null;
  return { host: match[1]!, port: match[2] ? Number(match[2]) : 9100 };
}

const QL_LINE_BYTES = 90;

/**
 * פקודות Brother QL (רסטר) לגליל רציף 62 מ״מ, כמה תוויות בעבודה אחת עם חיתוך אחרי כל אחת.
 * כל עמוד: שורות של 90 בתים (720 נקודות), שכבר מוכנות בכיוון של המדפסת.
 */
export function brotherRaster(pages: Uint8Array[]): Uint8Array {
  const parts: number[] = [];
  const push = (...bytes: number[]) => {
    for (const b of bytes) parts.push(b);
  };
  for (let i = 0; i < 200; i++) push(0x00); // ניקוי
  push(0x1b, 0x40); // אתחול
  pages.forEach((page, index) => {
    const rows = page.length / QL_LINE_BYTES;
    push(0x1b, 0x69, 0x61, 0x01); // מצב רסטר (גם אם המדפסת מוגדרת ל־P-touch Template)
    push(0x1b, 0x69, 0x7a, 0x86, 0x0a, 62, 0, rows & 0xff, (rows >> 8) & 0xff, (rows >> 16) & 0xff, (rows >> 24) & 0xff, index === 0 ? 0 : 1, 0);
    push(0x1b, 0x69, 0x4d, 0x40); // חיתוך אוטומטי
    push(0x1b, 0x69, 0x41, 0x01); // חיתוך אחרי כל תווית
    push(0x1b, 0x69, 0x4b, 0x08); // חיתוך בסוף, צבע אחד
    push(0x1b, 0x69, 0x64, 35, 0); // שוליים 35 נקודות, הנדרשים בגליל רציף
    for (let r = 0; r < rows; r++) {
      const line = page.subarray(r * QL_LINE_BYTES, (r + 1) * QL_LINE_BYTES);
      push(0x67, 0x00, QL_LINE_BYTES); // שורת רסטר: 'g' 0x00 90 ואחריה 90 בתים
      for (const b of line) push(b);
    }
    push(index === pages.length - 1 ? 0x1a : 0x0c); // הדפסה: בסוף 0x1A, בין תוויות 0x0C
  });
  return Uint8Array.from(parts);
}

/** שליחת עבודה גולמית לפורט RAW של המדפסת. */
async function sendRaw(host: string, port: number, bytes: Uint8Array): Promise<void> {
  const { createConnection } = await import("node:net");
  await new Promise<void>((resolve, reject) => {
    const socket = createConnection({ host, port });
    const fail = (message: string) => {
      socket.destroy();
      reject(new PrinterError(message));
    };
    socket.setTimeout(15_000, () => fail(`המדפסת ${host} לא ענתה. בדקו שהיא דולקת ומחוברת לרשת`));
    socket.on("error", () => fail(`אין חיבור למדפסת ${host}:${port}`));
    socket.on("connect", () => {
      socket.end(Buffer.from(bytes), () => resolve());
    });
  });
}

export const printLabelPages = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    const pages = Array.isArray(o.pages) ? o.pages.slice(0, 200) : [];
    return {
      printerId: str(o.printerId, 80),
      centerId: str(o.centerId, 40),
      refId: str(o.refId, 80),
      pages: pages.map((page) => {
        const row = page && typeof page === "object" ? (page as Record<string, unknown>) : {};
        return { lines: typeof row.lines === "string" ? row.lines.slice(0, 600_000) : "", rows: Number(row.rows) || 0 };
      }),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ printer: string; pages: number; jobId: string }>> => {
    return settle(async () => {
      const sql = await getSql();
      const who = await partnerOfUser(context.userId);
      const plantId = who?.plantId;
      if (!plantId) throw new PrinterError("אין מפעל לחשבון");
      if (who.partnerId && !(await partnerOwnsPrinter(plantId, who.partnerId, data.printerId))) throw new PrinterError("מדפיסים רק במדפסות שלכם");
      if (data.pages.length === 0) throw new PrinterError("אין תוויות להדפסה");
      const printer = await printerById(plantId, data.printerId);
      // מדפסת דפדפן: אין סוכן שייקח את העבודה. מדפיסים מחלון ההדפסה (browser-print.tsx), לא מכאן
      if (printer && isBrowserKind(printer.kind)) throw new PrinterError(BROWSER_REFUSAL);
      if (!printer) throw new PrinterError("בחרו מדפסת מהרשימה");
      const pages = data.pages.map((page) => {
        const bytes = Uint8Array.from(Buffer.from(page.lines, "base64"));
        if (!page.rows || bytes.length !== page.rows * QL_LINE_BYTES) throw new PrinterError("קובץ התווית לא תקין. נסו שוב");
        return bytes;
      });
      if (printer.remote) {
        if (printer.paper !== "label") throw new PrinterError(`"${printer.name}" אינה מדפסת מדבקות`);
        const detail = `Brother QL · ${printer.partnerName || printer.name} · ${pages.length} תוויות`;
        const jobId = await queuePrintJob({
          plantId,
          printerId: printer.id,
          target: printer.queueName,
          format: "ql-raster",
          payload: Buffer.from(brotherRaster(pages)).toString("base64"),
          copies: pages.length,
          centerId: data.centerId,
          refId: data.refId,
          detail,
        });
        await wakeRemote(plantId, printer.id);
        return { printer: printer.name, pages: pages.length, jobId };
      }
      const target = networkTarget(printer.queueName);
      if (!target) throw new PrinterError(`למדפסת "${printer.name}" אין כתובת רשת. בהגדרות המדפסות, בשם התור, רושמים את כתובת ה־IP שלה`);
      const detail = `Brother QL · ${target.host}:${target.port} · ${pages.length} תוויות`;
      // באתר בענן: לתור, והסוכן במפעל שולח למדפסת. במחשב המקומי: ישירות.
      if (printViaAgent()) {
        const jobId = await queuePrintJob({
          plantId,
          printerId: printer.id,
          target: `${target.host}:${target.port}`,
          format: "ql-raster",
          payload: Buffer.from(brotherRaster(pages)).toString("base64"),
          copies: pages.length,
          centerId: data.centerId,
          refId: data.refId,
          detail,
        });
        return { printer: printer.name, pages: pages.length, jobId };
      }
      const id = crypto.randomUUID();
      try {
        await sendRaw(target.host, target.port, brotherRaster(pages));
      } catch (error) {
        await sql`
          insert into print_jobs (id, plant_id, printer_id, pallet_id, center_id, copies, status, detail)
          values (${id}, ${plantId}, ${printer.id}, ${data.refId || null}, ${data.centerId || "pack"}, ${pages.length}, ${"failed"}, ${detail})
        `.catch(() => []);
        throw error;
      }
      await sql`
        insert into print_jobs (id, plant_id, printer_id, pallet_id, center_id, copies, status, detail)
        values (${id}, ${plantId}, ${printer.id}, ${data.refId || null}, ${data.centerId || "pack"}, ${pages.length}, ${"sent"}, ${detail})
      `;
      return { printer: printer.name, pages: pages.length, jobId: id };
    });
  });

/**
 * מסמכים (תעודת משלוח, C.O.C ועוד): עמודי A4 כתמונות PNG, למדפסת שמותקנת ב־Windows במחשב של הסוכן
 * (win:<שם>), או למדפסת רשת אם היא יודעת להדפיס PNG ישירות. תמיד דרך הסוכן.
 */
/** עבודות שמורות שהמדפסת שלהן לא זמינה עוברות למדפסת שזמינה. רץ מ־hello (פעם בדקה), ולא בכל פנייה לעבודה */
export async function routeKeptJobs(plantId: string): Promise<void> {
  const sql = await getSql();
  const jobs = await sql<{ id: string; target: string }>`select id, target from print_jobs where plant_id = ${plantId} and keep and status = 'queued'`;
  if (!jobs.length) return;
  const rows = await sql<{ id: string; name: string; queue_name: string; location: string; paper: string; model: string; partner_id: string }>`
    select id, name, queue_name, location, paper, model, partner_id from printers where plant_id = ${plantId} and active = true
  `;
  const why = await a4Why(plantId);
  let moved = false;
  // מדפסת של ספק לא נבחרת לבד לתעודה, ועבודה שכבר נשלחה אליה לא עוברת למשרד
  const plant = rows.filter((r) => !r.partner_id);
  const remoteTargets = new Set(rows.filter((r) => r.partner_id).map((r) => r.queue_name.toLowerCase()));
  const ready = plant.filter((r) => paperOf(r) === "a4" && !why(r.queue_name, r.location)).map((r) => ({ id: r.id, name: r.name, location: r.location, queueName: r.queue_name, ready: true }));
  const best = ready.find((p) => p.id === orderPrinter(ready));
  if (!best) return;
  const readyTargets = new Set(ready.map((p) => p.queueName.toLowerCase()));
  for (const job of jobs) {
    if (remoteTargets.has(job.target.toLowerCase())) continue;
    if (readyTargets.has(job.target.toLowerCase())) continue;
    await sql`update print_jobs set printer_id = ${best.id}, target = ${best.queueName} where id = ${job.id} and status = 'queued'`;
    moved = true;
  }
  if (moved) await (await import("@/lib/mes/print-wake.server")).notePrintWork(plantId);
}

export type KeptPrint = { id: string; detail: string; printer: string; status: "queued" | "printing" | "done" | "failed"; error: string; createdAt: string; finishedAt: string };

/** מסמכים שנשלחו להדפסה ונשמרו: מה מחכה, מה נכשל, ולאן הודפס */
export const listKeptPrints = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<KeptPrint[]>> => {
    return settle(async () => {
      const sql = await getSql();
      const plantId = (await sql<{ plant_id: string }>`select plant_id from members where user_id = ${context.userId}`)[0]?.plant_id;
      if (!plantId) throw new PrinterError("אין מפעל לחשבון");
      const rows = await sql<{ id: string; detail: string; printer: string | null; status: KeptPrint["status"]; error: string | null; created_at: string; finished_at: string | null }>`
        select j.id, j.detail, p.name as printer, j.status, j.error, j.created_at::text as created_at, j.finished_at::text as finished_at
        from print_jobs j left join printers p on p.id = j.printer_id
        where j.plant_id = ${plantId} and j.keep
        order by case when j.status in ('queued', 'printing', 'failed') then 0 else 1 end, j.created_at desc
        limit 40
      `;
      return rows.map((r) => ({ id: r.id, detail: r.detail, printer: r.printer ?? "", status: r.status, error: r.error ?? "", createdAt: r.created_at, finishedAt: r.finished_at ?? "" }));
    });
  });

export type LabelPrintRow = { id: string; detail: string; printer: string; status: string; error: string; agent: string; createdAt: string; finishedAt: string };

/** עבודות מדבקות אחרונות ומה יצא מהן (בעלים 8.11, 191892/1: 12 מדבקות לא יצאו ולא היה איפה לראות למה) */
export const listLabelPrints = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<LabelPrintRow[]>> => {
    return settle(async () => {
      const sql = await getSql();
      const plantId = (await sql<{ plant_id: string }>`select plant_id from members where user_id = ${context.userId}`)[0]?.plant_id;
      if (!plantId) throw new PrinterError("אין מפעל לחשבון");
      const rows = await sql<{ id: string; detail: string; printer: string | null; status: string; error: string | null; agent: string | null; created_at: string; finished_at: string | null }>`
        select j.id, j.detail, p.name as printer, j.status, j.error, a.name as agent, j.created_at::text as created_at, j.finished_at::text as finished_at
        from print_jobs j
        left join printers p on p.id = j.printer_id
        left join print_agents a on a.id = j.agent_id
        where j.plant_id = ${plantId} and j.format = 'ql-raster' and j.created_at > now() - interval '3 days'
        order by j.created_at desc
        limit 60
      `;
      return rows.map((r) => ({ id: r.id, detail: r.detail, printer: r.printer ?? "", status: r.status, error: r.error ?? "", agent: r.agent ?? "", createdAt: r.created_at, finishedAt: r.finished_at ?? "" }));
    });
  });

/**
 * ביטול מדבקות שעוד מחכות (בעלים 8.11, מדבקות שנשלחו בטעות): עבודה אחת (id), כל מה שמחכה בתחנה (centerId), או הכל.
 * רק מה שעוד בתור: מנה שכבר הגיעה למדפסת נעצרת רק בכיבוי המדפסת. מחזיר כמה בוטלו.
 */
export const cancelLabelPrints = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { id: str(o.id, 80), centerId: str(o.centerId, 40) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<number>> => {
    return settle(async () => {
      // אדמיניסטרציה, ייצור, והבעלים תמיד (בעלים 8.11)
      const member = await requireMember(context.userId);
      requireRole(member, "admin", "production");
      const plantId = member.plantId;
      const sql = await getSql();
      const rows = await sql<{ id: string }>`
        update print_jobs set status = 'cancelled', payload = null, finished_at = now(), error = 'בוטל'
        where plant_id = ${plantId} and status = 'queued' and format = 'ql-raster'
          and (${data.id} = '' or id = ${data.id}) and (${data.centerId} = '' or center_id = ${data.centerId})
        returning id
      `;
      return rows.length;
    });
  });

/** מסמך שנשמר ונכשל: שולחים שוב. הקובץ עוד שם */
export const retryKeptPrint = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<{ ok: true }>> => {
    return settle(async () => {
      const sql = await getSql();
      const plantId = (await sql<{ plant_id: string }>`select plant_id from members where user_id = ${context.userId}`)[0]?.plant_id;
      if (!plantId) throw new PrinterError("אין מפעל לחשבון");
      const done = await sql<{ id: string }>`
        update print_jobs set status = 'queued', error = '', claimed_at = null, agent_id = null, finished_at = null
        where id = ${id} and plant_id = ${plantId} and keep and status = 'failed' and payload is not null
        returning id
      `;
      if (!done[0]) throw new PrinterError("המסמך הזה לא מחכה להדפסה");
      await (await import("@/lib/mes/print-wake.server")).notePrintWork(plantId);
      await routeKeptJobs(plantId);
      return { ok: true as const };
    });
  });

export const printDocumentPages = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    const pages = Array.isArray(o.pages) ? o.pages.filter((p): p is string => typeof p === "string").slice(0, 12) : [];
    return {
      printerId: str(o.printerId, 80),
      refId: str(o.refId, 80),
      title: str(o.title, 120),
      copies: Math.min(10, Math.max(1, Number(o.copies) || 1)),
      pages: pages.map((p) => p.replace(/^data:image\/png;base64,/, "").slice(0, 2_500_000)),
      /** תעודה או הזמנה: בלי מדפסת זמינה נשמר בהמתנה, ולא נעלם */
      keep: o.keep === true,
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ printer: string; pages: number; jobId: string; held: boolean }>> => {
    return settle(async () => {
      const sql = await getSql();
      const who = await partnerOfUser(context.userId);
      const plantId = who?.plantId;
      if (!plantId) throw new PrinterError("אין מפעל לחשבון");
      // ספק: רק במדפסות שלו, ובלי מעבר למדפסת של המפעל
      if (who.partnerId && !(await partnerOwnsPrinter(plantId, who.partnerId, data.printerId))) throw new PrinterError("מדפיסים רק במדפסות שלכם");
      if (data.pages.length === 0) throw new PrinterError("אין עמודים להדפסה");
      // תעודה או הזמנה: אם המדפסת שנבחרה לא זמינה — הבאה בתור, ובלי אף מדפסת זמינה נשמר עד שתתחבר
      if (data.keep) {
        const all = await sql<DbPrinter>`
          select p.id, p.name, p.queue_name, p.location, p.paper, p.model, p.partner_id,
           coalesce(to_jsonb(p)->>'print_kind', '') as print_kind, coalesce(to_jsonb(p)->'print_layout', '{}'::jsonb) as print_layout, coalesce((to_jsonb(p)->>'sheet_next')::int, 1) as sheet_next,
                 coalesce(part.name, '') as partner_name,
                 coalesce(a.last_seen > now() - ${agentOnlineInterval(new Date())}::interval, false) as online
          from printers p
          left join partners part on part.id = p.partner_id
          left join print_agents a on a.id = p.agent_id and p.partner_id <> ''
          where p.plant_id = ${plantId} and p.active = true
        `;
        const why = await a4Why(plantId);
        const a4 = all.filter((r) => paperOf(r) === "a4" && !isBrowserKind(printKindOf(r.print_kind))).map((r) => {
          const p = toStation(r);
          const reason = p.remote ? (p.online ? "" : "המחשב של הספק לא מחובר") : why(p.queueName, p.location);
          return { ...p, ready: !reason };
        });
        const chosen = a4.find((p) => p.id === data.printerId);
        // מדפסת של ספק שנבחרה במפורש נשארת שם (גם אם המחשב כבוי). בלי בחירה כזו — רק מדפסות המפעל, כמו קודם
        const plant = a4.filter((p) => !p.remote);
        const ready = chosen?.remote ? (chosen.ready ? chosen : undefined) : chosen?.ready ? chosen : plant.find((p) => p.id === orderPrinter(plant));
        const target = chosen?.remote
          ? chosen
          : ready ?? chosen ?? plant.find((p) => /משרד איש ה־IT לשעבר/.test(`${p.name} ${p.location}`)) ?? plant.find((p) => /משרד/.test(`${p.name} ${p.location}`)) ?? plant[0];
        if (!target) throw new PrinterError("אין מדפסת דפים מוגדרת. בניהול ← מדפסות מוסיפים אחת");
        const jobId = await queuePrintJob({
          plantId,
          printerId: target.id,
          target: target.queueName,
          format: "png-pages",
          payload: JSON.stringify({ title: data.title || "GOLD FLOW", pages: data.pages }),
          copies: data.copies,
          centerId: "ship",
          refId: data.refId,
          detail: `${data.title || "מסמך"} · ${data.pages.length} עמודים`,
          keep: true,
        });
        if (target.remote) await wakeRemote(plantId, target.id);
        return { printer: target.name, pages: data.pages.length, jobId, held: !ready };
      }
      const printer = await printerById(plantId, data.printerId);
      // מדפסת דפדפן: אין סוכן שייקח את העבודה. מדפיסים מחלון ההדפסה (browser-print.tsx), לא מכאן
      if (printer && isBrowserKind(printer.kind)) throw new PrinterError(BROWSER_REFUSAL);
      if (!printer) throw new PrinterError("בחרו מדפסת מהרשימה");
      if (printer.remote) {
        if (printer.paper === "label") throw new PrinterError(`"${printer.name}" היא מדפסת מדבקות. לדף A4 בוחרים מדפסת רגילה`);
        if (!printer.online) throw new PrinterError(`"${printerOptionLabel(printer)}": המחשב של הספק לא מחובר`);
        const jobId = await queuePrintJob({
          plantId,
          printerId: printer.id,
          target: printer.queueName,
          format: "png-pages",
          payload: JSON.stringify({ title: data.title || "GOLD FLOW", pages: data.pages }),
          copies: data.copies,
          centerId: "ship",
          refId: data.refId,
          detail: `${data.title || "מסמך"} · ${data.pages.length} עמודים`,
        });
        await wakeRemote(plantId, printer.id);
        return { printer: printer.name, pages: data.pages.length, jobId, held: false };
      }
      if (!printer.queueName.startsWith("win:")) {
        throw new PrinterError(
          printer.paper === "label"
            ? `"${printer.name}" היא מדפסת מדבקות. לדף A4 בוחרים מדפסת רגילה`
            : `"${printer.name}" מוגדרת לפי כתובת (${printer.queueName}) ולא מותקנת במחשב של סוכן ההדפסה, ולכן אין לה דרייבר לדף A4. בניהול ← מדפסות בוחרים לה את המדפסת ש־Windows במחשב הסוכן מכיר (מתחילה ב־win:)`,
        );
      }
      // עבודה למדפסת שאף מחשב הדפסה מחובר לא רואה הייתה נשארת בתור — אומרים מיד למה
      const why = (await a4Why(plantId))(printer.queueName, printer.location);
      if (why) throw new PrinterError(`"${printer.name}": ${why}`);
      const jobId = await queuePrintJob({
        plantId,
        printerId: printer.id,
        target: printer.queueName,
        format: "png-pages",
        payload: JSON.stringify({ title: data.title || "GOLD FLOW", pages: data.pages }),
        copies: data.copies,
        centerId: "ship",
        refId: data.refId,
        detail: `${data.title || "מסמך"} · ${data.pages.length} עמודים`,
      });
      return { printer: printer.name, pages: data.pages.length, jobId, held: false };
    });
  });

export type PrinterCard = StationPrinter & { active: boolean };
export type PrinterSetup = { printers: PrinterCard[]; defaults: { centerId: string; printerId: string; kind: PrintKind }[] };

export const listPrinterSetup = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<PrinterSetup>> => {
    return settle(async () => {
      const plantId = await managerPlant(context.userId);
      await ensurePrinters(plantId);
      const sql = await getSql();
      const printers = await sql<DbPrinter & { active: boolean }>`
        select p.id, p.name, p.queue_name, p.location, p.active, p.paper, p.model,
               coalesce(to_jsonb(p)->>'print_kind', '') as print_kind, coalesce(to_jsonb(p)->'print_layout', '{}'::jsonb) as print_layout,
               coalesce((to_jsonb(p)->>'sheet_next')::int, 1) as sheet_next
        from printers p
        where p.plant_id = ${plantId} and p.partner_id = ''
        order by p.name
      `;
      const defaults = await sql<{ center_id: string; printer_id: string; kind: string }>`
        select center_id, printer_id, kind from station_printers where plant_id = ${plantId}
      `;
      return {
        printers: printers.map((row) => ({ ...toStation(row), active: row.active })),
        defaults: defaults.map((row) => ({ centerId: row.center_id, printerId: row.printer_id, kind: kindOf(row.kind) })),
      };
    });
  });

export const savePrinter = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return {
      id: str(o.id, 80),
      name: str(o.name, 80),
      queueName: str(o.queueName, 80),
      location: str(o.location, 80),
      paper: (o.paper === "label" ? "label" : o.paper === "a4" ? "a4" : "") as PrinterPaper | "",
      /** סוג דפדפן; undefined = לא נשלח (מסך הניהול הישן) — הסוג הקיים נשמר */
      kind: o.kind === undefined ? undefined : printKindOf(o.kind),
      layout: o.layout,
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string }>> => {
    return settle(async () => {
      if (!data.name) throw new PrinterError("חסר שם מדפסת");
      // מדפסת דפדפן: אין תור ואין סוכן
      const browser = isBrowserKind(data.kind);
      // שם התור ייחודי במפעל: לכל מדפסת דפדפן תור משלה ("browser:<id>"), אף סוכן לא מכיר אותו
      if (browser) data.queueName = `${BROWSER_QUEUE}:${data.id || crypto.randomUUID().slice(0, 12)}`;
      if (!data.queueName) throw new PrinterError("חסר שם התור בשרת");
      const layout = data.kind === undefined ? null : readLayout(data.kind, data.layout);
      if (layout?.sheet) {
        const why = sheetProblem(layout.sheet);
        if (why) throw new PrinterError(why);
      }
      const plantId = await managerPlant(context.userId);
      const sql = await getSql();
      const id = data.id || crypto.randomUUID();
      if (data.id) {
        const owned = (await sql<{ partner_id: string }>`select partner_id from printers where id = ${id} and plant_id = ${plantId}`)[0];
        if (owned?.partner_id) throw new PrinterError("מדפסת של ספק מנוהלת מניהול ← ספקים ולקוחות");
        const updated = await sql`
          update printers
          set name = ${data.name}, queue_name = ${data.queueName}, location = ${data.location},
              paper = case when ${data.paper} = '' then paper else ${data.paper} end
          where id = ${id} and plant_id = ${plantId}
          returning id
        `;
        if (!updated[0]) throw new PrinterError("המדפסת לא נמצאה");
      } else {
        await sql`
          insert into printers (id, plant_id, name, queue_name, location, paper)
          values (${id}, ${plantId}, ${data.name}, ${data.queueName}, ${data.location}, ${paperOfKind(data.kind ?? "") || data.paper || paperOf({ name: data.name, queue_name: data.queueName })})
        `;
      }
      if (data.kind !== undefined) {
        // הנייר הולך עם הסוג (A4 רגיל = שלטים, גיליון / גליל = מדבקות), כדי שרשימות השלט והתווית יציגו אותה במקום הנכון
        const paper = paperOfKind(data.kind);
        await sql`
          update printers set print_kind = ${data.kind}, print_layout = ${JSON.stringify(layout ?? {})}::jsonb,
                 paper = case when ${paper ?? ""} = '' then paper else ${paper ?? ""} end
          where id = ${id} and plant_id = ${plantId}
        `;
      }
      await printersChanged(plantId);
      return { id };
    });
  });

export const retirePrinter = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string }>> => {
    return settle(async () => {
      const id = data;
      if (!id) throw new PrinterError("חסרה מדפסת");
      const plantId = await managerPlant(context.userId);
      const sql = await getSql();
      const owned = (await sql<{ partner_id: string }>`select partner_id from printers where id = ${id} and plant_id = ${plantId}`)[0];
      if (owned?.partner_id) throw new PrinterError("מדפסת של ספק מנוהלת מניהול ← ספקים ולקוחות");
      await sql`delete from station_printers where plant_id = ${plantId} and printer_id = ${id}`;
      await sql`delete from machine_printers where plant_id = ${plantId} and printer_id = ${id}`;
      const updated = await sql`
        update printers set active = false where id = ${id} and plant_id = ${plantId} returning id
      `;
      if (!updated[0]) throw new PrinterError("המדפסת לא נמצאה");
      await printersChanged(plantId);
      return { id };
    });
  });

export const restorePrinter = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string }>> => {
    return settle(async () => {
      if (!data) throw new PrinterError("חסרה מדפסת");
      const plantId = await managerPlant(context.userId);
      const sql = await getSql();
      const owned = (await sql<{ partner_id: string }>`select partner_id from printers where id = ${data} and plant_id = ${plantId}`)[0];
      if (owned?.partner_id) throw new PrinterError("מדפסת של ספק מנוהלת מניהול ← ספקים ולקוחות");
      const updated = await sql`
        update printers set active = true where id = ${data} and plant_id = ${plantId} returning id
      `;
      if (!updated[0]) throw new PrinterError("המדפסת לא נמצאה");
      await printersChanged(plantId);
      return { id: data };
    });
  });

/** מדפסת למכונה מסוימת. ריק: המכונה מדפיסה במדפסת של השלב */
export const setMachinePrinter = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { machineId: str(o.machineId, 80), printerId: str(o.printerId, 80), kind: o.kind === "label" ? ("label" as const) : ("sign" as const) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ machineId: string }>> => {
    return settle(async () => {
      const plantId = await managerPlant(context.userId, "prepress");
      const sql = await getSql();
      const machine = (await sql<{ center_id: string }>`select center_id from machines where id = ${data.machineId} and plant_id = ${plantId}`)[0];
      if (!machine) throw new PrinterError("המכונה לא נמצאה");
      if (data.kind === "label") {
        const stage = (await plantStages(plantId)).find((st) => st.id === machine.center_id);
        if (!stage?.boxLabels) throw new PrinterError("לתחנה הזו אין מדבקות (תווית מיכל). מסמנים את זה בניהול → שלבים");
      }
      await sql`delete from machine_printers where plant_id = ${plantId} and machine_id = ${data.machineId} and kind = ${data.kind}`;
      if (!data.printerId) {
        await printersChanged(plantId);
        return { machineId: data.machineId };
      }
      const found = (await sql<{ id: string }>`select id from printers where id = ${data.printerId} and plant_id = ${plantId} and active = true`)[0];
      if (!found) throw new PrinterError("המדפסת לא פעילה");
      await sql`insert into machine_printers (machine_id, kind, plant_id, printer_id) values (${data.machineId}, ${data.kind}, ${plantId}, ${data.printerId})`;
      await printersChanged(plantId);
      return { machineId: data.machineId };
    });
  });

export const setStationPrinter = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { centerId: str(o.centerId, 40), printerId: str(o.printerId, 80), kind: kindOf(o.kind) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ centerId: string }>> => {
    return settle(async () => {
      // קדם דפוס — רק שילוט ומדבקות של שלב (לשונית השלבים); מדפסת תעודות המשלוח נשארת לבעלים (לשונית המדפסות)
      const plantId = await managerPlant(context.userId, ...(data.kind === "note" ? [] : (["prepress"] as const)));
      const stage = (await plantStages(plantId)).find((st) => st.id === data.centerId);
      if (!stage) throw new PrinterError("תחנה לא מוכרת");
      if (data.kind === "label" && !stage.boxLabels) throw new PrinterError("לתחנה הזו אין מדבקות (תווית מיכל). מסמנים את זה בניהול → שלבים");
      if (data.kind === "note" && data.centerId !== SHIP_STAGE) throw new PrinterError("מדפסת תעודות משלוח נקבעת לשלב ממתין למשלוח");
      await ensurePrinters(plantId);
      const sql = await getSql();
      await sql`delete from station_printers where plant_id = ${plantId} and center_id = ${data.centerId} and kind = ${data.kind}`;
      if (!data.printerId) {
        await printersChanged(plantId);
        return { centerId: data.centerId };
      }
      const found = await sql<{ id: string; name: string; queue_name: string; paper: string; model: string }>`
        select id, name, queue_name, paper, model from printers where id = ${data.printerId} and plant_id = ${plantId} and active = true
      `;
      if (!found[0]) throw new PrinterError("המדפסת לא פעילה");
      if (data.kind === "note" && paperOf(found[0]) === "label") throw new PrinterError("תעודות משלוח — רק מדפסת A4");
      await sql`
        insert into station_printers (plant_id, center_id, printer_id, kind)
        values (${plantId}, ${data.centerId}, ${data.printerId}, ${data.kind})
      `;
      await printersChanged(plantId);
      return { centerId: data.centerId };
    });
  });

/**
 * גיליון מדבקות A4: "להתחיל מתווית n" נזכר לכל מדפסת, כדי שגיליון שחציו נוצל יחזור למדפסת וימשיך ממנו.
 * אחרי הדפסה של count תוויות שהתחילו ב־start: התא שאחרי האחרון. count = 0 — רק קובעים מאיפה להתחיל (העובד שינה במסך).
 * כל מי שמדפיס במפעל (גם עובד בתחנה); ספק — רק במדפסות שלו
 */
export const setSheetNext = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { printerId: str(o.printerId, 80), start: Math.round(Number(o.start) || 1), count: Math.max(0, Math.min(5000, Math.round(Number(o.count) || 0))) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ next: number }>> => {
    return settle(async () => {
      const who = await partnerOfUser(context.userId);
      const plantId = who?.plantId;
      if (!plantId) throw new PrinterError("אין מפעל לחשבון");
      if (who.partnerId && !(await partnerOwnsPrinter(plantId, who.partnerId, data.printerId))) throw new PrinterError("מדפיסים רק במדפסות שלכם");
      const printer = await printerById(plantId, data.printerId);
      if (!printer || printer.kind !== "a4-label-sheet") throw new PrinterError("המדפסת אינה גיליון מדבקות");
      const sheet = readSheet(printer.layout?.sheet);
      const next = data.count ? nextStart(sheet, data.count, data.start) : startCell(sheet, data.start);
      const sql = await getSql();
      await sql`update printers set sheet_next = ${next} where id = ${printer.id} and plant_id = ${plantId}`;
      return { next };
    });
  });

/** מדפסת שהשרת של המפעל מצא (stage 8, servers.status.discovery.printers). ההדפסה הישירה דרכו היא שלב 9 */
export type ServerPrinter = { serverId: string; serverName: string; name: string; ip: string; model: string; driver: string; online: boolean };

/**
 * המדפסות שהשרתים המחוברים של המפעל מצאו, מאוחדות (אותו שם וכתובת פעם אחת; local ו־network יחד). בעלים בלבד, כמו המדפסות עצמן.
 * שרת של ספק ושרת שנותק לא נכנסים. בלי שרת — רשימה ריקה, וסוגי הדפדפן עובדים כרגיל
 */
export const listServerPrinters = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<ServerPrinter[]>> => {
    return settle(async () => {
      const plantId = await managerPlant(context.userId);
      const sql = await getSql();
      const rows = await sql<{ id: string; name: string; computer: string; status: unknown; last_hello_at: string | null }>`
        select id, name, computer, status, last_hello_at::text as last_hello_at from servers
        where plant_id = ${plantId} and kind = 'plant' and revoked_at is null
        order by paired_at
      `;
      const { printerFindings } = await import("@/lib/mes/rules/gold-server");
      const seen = new Set<string>();
      const out: ServerPrinter[] = [];
      for (const r of rows) {
        const status = typeof r.status === "string" ? jsonOf(r.status) : r.status;
        const found = printerFindings(status);
        const online = Boolean(r.last_hello_at && Date.now() - Date.parse(r.last_hello_at) < 15 * 60_000);
        for (const p of [...found.local, ...found.network]) {
          const key = `${p.name.toLowerCase()}|${p.ip}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ serverId: r.id, serverName: r.name || r.computer, name: p.name || p.ip, ip: p.ip, model: p.model, driver: p.driver, online });
        }
      }
      return out;
    });
  });
