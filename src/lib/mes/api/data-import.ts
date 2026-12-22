/**
 * ייבוא נתוני התקנה (/setup/import, the owner 8.12): לקוחות, פריטים (מק״טים) ומבלטים לפי חבילות של עד 500 שורות.
 * הדפדפן קורא את הקובץ ושולח שורות ממופות; כאן כל שורה עוברת דרך אותן פונקציות שהמסכים משתמשים בהן
 * (createCustomerCore / updateCustomerCore, createItemCore / updateItemCore, addDieCore / saveDieCore) — אותן בדיקות, אותם שדות, אותה היסטוריה.
 *
 * • importBatch: חבילה אחת בעסקה אחת. כל שורה בנקודת שמירה משלה: שורה שנדחתה לא מבטלת את השאר, ובסוף יש תוצאה לכל שורה
 *   (נוסף / עודכן / דולג עם הסיבה). dryRun — אותה ריצה בדיוק, ובסוף הכול מתבטל: זו הבדיקה המקדימה, ולכן היא אף פעם לא חולקת עם הייבוא.
 * • קיים — לפי מספר לקוח / ח.פ. / שם (לקוחות), מק״ט (פריטים), מספר מבלט (מבלטים). "עדכון קיימים" כבוי — קיים מדולג.
 *   מופעל — רק שדות שיש בהם ערך בקובץ מחליפים; תא ריק לא מוחק מה שבכרטיס.
 * • בעלים ואדמיניסטרציה בלבד, והכול במפעל של המשתמש.
 *
 * לא עושה: לא מוחק ולא ממזג, ולא קורא את הקובץ (import-parse.ts). לא מבצע כתיבה לחשבשבת.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { withTransaction, type Sql } from "@/lib/db";
import { cleanTerms } from "@/lib/mes/rules/payment-terms";
import { CURRENCIES, INCOTERMS } from "@/lib/mes/rules/delivery-pack";
import type { IntakeCard } from "@/lib/mes/rules/customer-intake";
import { dotKey } from "@/lib/mes/rules/dies";
import { BATCH, cleanRecord, FIELDS, HASHAVSHEVET_MAPPING, isImportKind, isImportSource, MAX_ROWS, NAME_KEY_SQL, nameKey, rowProblem, splitSites, type ImportKind, type ImportRecord, type ImportSource, type RowOutcome } from "@/lib/mes/rules/data-import";
import { MesError, obj, requireMember, requireRole, settle, str, type Member, type Result } from "./core";
import { createCustomerCore, loadCustomerCard, updateCustomerCore } from "./customer-intake";
import { createItemCore, itemByCode, updateItemCore } from "./items";
import { addDieCore, saveDieCore } from "./dies";
import { assertSalesAgent } from "./sales-agents";
import { loadWipCustomers, wipRow, type WipCustomers } from "./data-import-wip";

/** מקסימום מקומות אספקה ללקוח (כרטיס "מקומות אספקה", api/customer-sites) */
const MAX_SITES = 9;

export type ImportBatchInput = {
  kind: ImportKind;
  /** "עדכון קיימים" */
  update: boolean;
  /** בדיקה בלבד: הכול רץ והכול מתבטל */
  dryRun: boolean;
  /** תנאי תשלום ללקוח חדש שבקובץ אין לו (המסך דורש תנאי תשלום) */
  paymentTerms: string;
  rows: { n: number; rec: ImportRecord }[];
};

export type ImportBatchResult = { outcomes: RowOutcome[] };

const EXISTS = "כבר קיים";

function readBatch(input: unknown): ImportBatchInput {
  const o = obj(input);
  if (!isImportKind(o.kind)) throw new MesError("סוג הייבוא לא מוכר");
  const kind = o.kind;
  const rows = Array.isArray(o.rows) ? o.rows : [];
  if (rows.length > BATCH) throw new MesError(`עד ${BATCH} שורות בכל חבילה`);
  return {
    kind,
    update: o.update === true,
    dryRun: o.dryRun === true,
    paymentTerms: cleanTerms(o.paymentTerms),
    rows: rows.map((r) => {
      const row = obj(r);
      const rec = obj(row.rec);
      const clean: ImportRecord = {};
      for (const f of FIELDS[kind]) clean[f.key] = str(rec[f.key], 500);
      return { n: Math.trunc(Number(row.n)) || 0, rec: clean };
    }),
  };
}

/** ---- לקוחות ---- */

const docLang = (v: string) => (/^(en|english|אנגלית)$/i.test(v) ? "en" : /^(he|hebrew|עברית)$/i.test(v) ? "he" : "");
const upper = (v: string, allowed: readonly string[]) => (allowed.includes(v.toUpperCase()) ? v.toUpperCase() : "");

type CustHit = { id: string; name: string; customer_no: string };
/** לקוחות המפעל שהחבילה נוגעת בהם — שלוש שאילתות לחבילה כולה במקום שאילתות לכל שורה (למספר לקוח וח.פ. אין אינדקס) */
type CustomerIndex = { byNo: Map<string, CustHit>; byTax: Map<string, CustHit>; byName: Map<string, CustHit>; byKey: Map<string, CustHit> };
const emptyIndex = (): CustomerIndex => ({ byNo: new Map(), byTax: new Map(), byName: new Map(), byKey: new Map() });

async function loadCustomerIndex(sql: Sql, plantId: string, recs: ImportRecord[]): Promise<CustomerIndex> {
  const nos = recs.map((r) => r.customerNo ?? "").filter(Boolean);
  const taxes = recs.map((r) => r.taxId ?? "").filter((t) => /^\d+$/.test(t));
  const names = recs.map((r) => r.name ?? "").filter(Boolean);
  const keys = names.map(nameKey).filter(Boolean);
  const idx = emptyIndex();
  const hits = await sql.query<CustHit & { tax: string }>(
    `select id, name, coalesce(customer_no, '') as customer_no, regexp_replace(coalesce(tax_id, ''), '[^0-9]', '', 'g') as tax
     from customers
     where plant_id = $1
       and (name = any($2) or customer_no = any($3) or regexp_replace(coalesce(tax_id, ''), '[^0-9]', '', 'g') = any($4) or ${NAME_KEY_SQL("name")} = any($5))`,
    [plantId, names, nos, taxes, keys],
  );
  for (const h of hits) remember(idx, h, h.tax);
  return idx;
}

function remember(idx: CustomerIndex, hit: CustHit, tax: string) {
  idx.byName.set(hit.name, hit);
  if (!idx.byKey.has(nameKey(hit.name))) idx.byKey.set(nameKey(hit.name), hit);
  if (hit.customer_no) idx.byNo.set(hit.customer_no, hit);
  if (tax) idx.byTax.set(tax, hit);
}

/** הלקוח הקיים: לפי מספר לקוח, אחר כך ח.פ., אחר כך שם מדויק */
function findCustomer(idx: CustomerIndex, rec: ImportRecord): CustHit | undefined {
  return (rec.customerNo ? idx.byNo.get(rec.customerNo) : undefined) ?? (/^\d+$/.test(rec.taxId) ? idx.byTax.get(rec.taxId) : undefined) ?? idx.byName.get(rec.name);
}

/** כתובות אספקה נוספות של הלקוח: מפתח השוואה בלי רווחים וסימנים, כך שהרצה חוזרת של אותו קובץ לא מוסיפה מקום שכבר יש */
const siteKey = (a: string) => a.toLowerCase().replace(/[\s,.-]/g, "");

/** הכתובות הנוספות מהקובץ שעוד אין בכרטיס, במקומות הבאים בתור (עד 9 בסך הכול) */
async function addSites(sql: Sql, member: Member, customerId: string, sites: string[]): Promise<void> {
  if (!sites.length) return;
  const have = await sql<{ address: string; seq: number }>`select address, seq from customer_ship_locations where plant_id = ${member.plantId} and customer_id = ${customerId} order by seq`;
  const known = new Set(have.map((h) => siteKey(h.address)));
  const fresh = sites.filter((a) => !known.has(siteKey(a)));
  if (!fresh.length) return;
  if (have.length + fresh.length > MAX_SITES) throw new MesError(`עד ${MAX_SITES} מקומות אספקה ללקוח — בכרטיס ${have.length}, ובקובץ עוד ${fresh.length} חדשים`);
  let seq = Math.max(0, ...have.map((h) => Number(h.seq)));
  for (const address of fresh) {
    seq += 1;
    await sql`
      insert into customer_ship_locations (id, plant_id, customer_id, seq, label, address, contact_name, contact_phone, hours, needs_coord, coord_hours, customer_doc)
      values (${crypto.randomUUID()}, ${member.plantId}, ${customerId}, ${seq}, '', ${address}, '', '', '', false, null, false)
    `;
  }
}

/** מה שאין בכרטיס הקליטה של המסך ונקבע אחריו: אופן אספקה, מספר סוכן בחשבשבת, מקומות אספקה נוספים — כולן בשאילתות של המפעל */
async function afterCustomer(sql: Sql, member: Member, id: string, rec: ImportRecord): Promise<void> {
  if (rec.deliveryMethod) await sql`update customers set default_delivery_method = ${rec.deliveryMethod} where id = ${id} and plant_id = ${member.plantId}`;
  if (rec.agentNo) await sql`update customers set hash_agent_no = ${Number(rec.agentNo)} where id = ${id} and plant_id = ${member.plantId}`;
  await addSites(sql, member, id, splitSites(rec.sites ?? ""));
}

/** סוכן ב־GOLD FLOW של מספר סוכן חשבשבת (כרטיס העובד): רק מי שמותר לשייך ללקוח. אין כזה — הלקוח נקלט עם המספר, בלי סוכן */
async function agentFor(sql: Sql, member: Member, ctx: Ctx, agentNo: string): Promise<string> {
  if (!agentNo) return "";
  if (!ctx.agents) {
    ctx.agents = new Map();
    const rows = await sql<{ user_id: string; hash_agent_no: number }>`select user_id, hash_agent_no from members where plant_id = ${member.plantId} and hash_agent_no is not null order by created_at`;
    for (const r of rows) {
      if (ctx.agents.has(Number(r.hash_agent_no))) continue;
      try {
        await assertSalesAgent(sql, member.plantId, r.user_id);
        ctx.agents.set(Number(r.hash_agent_no), r.user_id);
      } catch {
        /* לא סוכן: מדלגים */
      }
    }
  }
  return ctx.agents.get(Number(agentNo)) ?? "";
}

async function customerRow(sql: Sql, member: Member, input: ImportBatchInput, rec: ImportRecord, ctx: Ctx): Promise<Pick<RowOutcome, "status" | "reason" | "exists" | "similarTo">> {
  const found = findCustomer(ctx.customers, rec);
  if (found && !input.update) return { status: "skipped", reason: `${EXISTS}: ${found.name}`, exists: true };
  // אותו שם בכתיב אחר ("אקמה בע״מ" / "אקמה"): לא יוצרים כפיל ולא מעדכנים כרטיס של שם אחר — מציעים לאחד
  const similar = found ? undefined : ctx.customers.byKey.get(nameKey(rec.name));
  if (similar) return { status: "skipped", reason: `${EXISTS}: ${similar.name} (שם דומה — מומלץ לאחד כרטיסים)`, exists: true, similarTo: similar.name };
  const foreign = rec.foreign === "כן";
  const terms = cleanTerms(rec.paymentTerms);
  const agentUserId = await agentFor(sql, member, ctx, rec.agentNo);
  if (found) {
    const cur = await loadCustomerCard(sql, member, found.id);
    const lead = cur.contacts[0];
    const card: IntakeCard = {
      ...cur,
      taxId: rec.taxId ? rec.taxId.replace(/[^\dA-Za-z]/g, "") : cur.taxId,
      address: rec.address || cur.address,
      city: rec.city || cur.city,
      phone: rec.phone || cur.phone,
      email: rec.email || cur.email,
      noteEmails: rec.docsEmails || cur.noteEmails,
      paymentTerms: terms || cur.paymentTerms || input.paymentTerms,
      agentUserId: agentUserId || cur.agentUserId,
      docLang: docLang(rec.docLang) || cur.docLang,
      foreign: rec.foreign ? foreign : cur.foreign,
      currency: upper(rec.currency, CURRENCIES) || cur.currency,
      incoterms: upper(rec.incoterms, INCOTERMS) || cur.incoterms,
      hsCode: rec.hsCode || cur.hsCode,
      contacts: rec.contact ? [{ role: lead?.role ?? "", name: rec.contact, phone: rec.phone || lead?.phone || "", email: rec.email || lead?.email || "" }, ...cur.contacts.slice(1)] : cur.contacts,
      ship: { ...cur.ship, address: rec.shipAddress || cur.ship.address },
      // הייבוא נוגע רק במקום הראשון (ship): בלי places, שאר המקומות בכרטיס נשארים
      places: undefined,
    };
    // ח.פ. שהקובץ מחליף ושייך ללקוח אחר — נדחה, כמו בכרטיס הלקוח (הבדיקה מהאינדקס של החבילה, לא סריקה בכל שורה)
    const twin = rec.taxId ? ctx.customers.byTax.get(rec.taxId) : undefined;
    if (twin && twin.id !== found.id) throw new MesError(`כבר יש לקוח עם ח.פ. ${rec.taxId}: „${twin.name}”`);
    await updateCustomerCore(sql, member, found.id, card, { taxChecked: true });
    // מספר הלקוח בחשבשבת: מתמלא רק כשהכרטיס עוד בלי מספר — מספר שכבר בכרטיס לא נדרס מקובץ
    if (rec.customerNo && !found.customer_no) {
      await sql`update customers set customer_no = ${rec.customerNo} where id = ${found.id} and plant_id = ${member.plantId}`;
      remember(ctx.customers, { ...found, customer_no: rec.customerNo }, "");
    }
    if (/^\d+$/.test(rec.taxId)) ctx.customers.byTax.set(rec.taxId, found);
    await afterCustomer(sql, member, found.id, rec);
    return { status: "updated" };
  }
  const card: IntakeCard = {
    name: rec.name,
    taxId: rec.taxId.replace(/[^\dA-Za-z]/g, ""),
    customerNo: rec.customerNo,
    address: rec.address,
    city: rec.city,
    phone: rec.phone,
    email: rec.email,
    noteEmails: rec.docsEmails,
    contacts: rec.contact ? [{ name: rec.contact, role: "", phone: rec.phone, email: rec.email }] : [],
    paymentTerms: terms || input.paymentTerms,
    agentUserId,
    docLang: docLang(rec.docLang),
    foreign,
    currency: foreign ? upper(rec.currency, CURRENCIES) : "",
    incoterms: foreign ? upper(rec.incoterms, INCOTERMS) : "",
    hsCode: rec.hsCode,
    ship: { address: rec.shipAddress, hours: "", needsCoord: false, coordHours: 0 },
  };
  const made = await createCustomerCore(sql, member, card, { customerNo: rec.customerNo, taxChecked: true });
  await afterCustomer(sql, member, made.id, rec);
  // שורה אחרת בחבילה עם אותו מספר / ח.פ. / שם — "כבר קיים"
  remember(ctx.customers, { id: made.id, name: made.name, customer_no: rec.customerNo }, /^\d+$/.test(rec.taxId) ? rec.taxId : "");
  return { status: "added" };
}

/** ---- פריטים ---- */

async function itemRow(sql: Sql, member: Member, input: ImportBatchInput, rec: ImportRecord, _ctx: Ctx): Promise<Pick<RowOutcome, "status" | "reason" | "exists">> {
  if (rec.unit.length > 20) throw new MesError("יחידת מידה: עד 20 תווים");
  const found = rec.code ? await itemByCode(sql, member.plantId, rec.code) : undefined;
  if (found && !input.update) return { status: "skipped", reason: `${EXISTS}: ${found.code}`, exists: true };
  if (found) {
    await updateItemCore(sql, member, {
      id: found.id,
      code: found.code,
      description: rec.description || found.description,
      customerId: rec.customer ? "" : found.customerId,
      customer: rec.customer,
      customerCode: rec.customerCode || found.customerCode,
      barcode: rec.barcode || found.barcode,
      dot: rec.dot || found.dot,
      details: rec.details || found.details,
      notes: rec.notes || found.notes,
    });
    if (rec.unit) await sql`update items set unit = ${rec.unit} where id = ${found.id} and plant_id = ${member.plantId}`;
    return { status: "updated" };
  }
  const made = await createItemCore(sql, member, {
    description: rec.description,
    customer: rec.customer,
    customerCode: rec.customerCode,
    barcode: rec.barcode,
    dot: rec.dot,
    details: rec.details,
    notes: rec.notes,
    code: rec.code,
    origin: "manual",
  });
  if (rec.unit) await sql`update items set unit = ${rec.unit} where id = ${made.id} and plant_id = ${member.plantId}`;
  return { status: "added" };
}

/** ---- מבלטים ---- */

async function dieRow(sql: Sql, member: Member, input: ImportBatchInput, rec: ImportRecord, _ctx: Ctx): Promise<Pick<RowOutcome, "status" | "reason" | "exists">> {
  const key = dotKey(rec.dot);
  const cur = (
    await sql<{ id: string; dot: string; status: string; location: string; strip: string; strip_location: string; arrived_on: string | null; note: string; knife: string; pack_carton: string; pack_per_carton: string }>`
      select id, dot, status, location, strip, strip_location, arrived_on::text as arrived_on, note, knife, pack_carton, pack_per_carton
      from dies where plant_id = ${member.plantId} and dot_key = ${key}
    `
  )[0];
  const fresh = { dot: rec.dot, location: rec.location, strip: rec.strip, stripLocation: rec.stripLocation, arrivedOn: rec.arrivedOn, knife: rec.knife, note: rec.note };
  if (!cur) {
    await addDieCore(sql, member, fresh);
    return { status: "added" };
  }
  if (!input.update) return { status: "skipped", reason: `${EXISTS}: ${cur.dot}`, exists: true };
  if (cur.status === "scrapped") throw new MesError(`${cur.dot} סומן כנזרק — מחזירים אותו מרשימת הזריקה`);
  // הוזמן ומחכה — הקובץ אומר איפה הוא עכשיו: נקלט במחסן, כמו "מבלט חדש"
  if (cur.status === "ordered") {
    await addDieCore(sql, member, fresh);
    return { status: "updated" };
  }
  await saveDieCore(sql, member, {
    id: cur.id,
    status: cur.status,
    location: rec.location || cur.location,
    strip: rec.strip || cur.strip,
    stripLocation: rec.stripLocation || cur.strip_location,
    arrivedOn: rec.arrivedOn || cur.arrived_on || "",
    note: rec.note || cur.note,
    knife: rec.knife || cur.knife,
    packCarton: cur.pack_carton,
    packPerCarton: cur.pack_per_carton,
  });
  return { status: "updated" };
}

/** מה שהחבילה טוענת פעם אחת */
type Ctx = { customers: CustomerIndex; wip: WipCustomers; agents?: Map<number, string> };

const wipDispatch = (sql: Sql, member: Member, input: ImportBatchInput, rec: ImportRecord, ctx: Ctx) => wipRow(sql, member, input.update, rec, ctx.wip);
const ROW: Record<ImportKind, typeof customerRow> = { customers: customerRow, items: itemRow, dies: dieRow, wip: wipDispatch };

function reasonOf(e: unknown): string {
  if (e instanceof MesError && e.message) return e.message;
  return "לא הצלחתי לקלוט את השורה";
}

/** בדיקה מקדימה שהסתיימה: נושאת את התוצאות החוצה מהעסקה, וגורמת לה להתבטל */
class DryRunDone extends Error {
  outcomes: RowOutcome[];
  constructor(outcomes: RowOutcome[]) {
    super("dry run");
    this.outcomes = outcomes;
  }
}

/** חבילה אחת. כל שורה בנקודת שמירה: שורה שנדחתה (גם בשגיאת מסד) מתבטלת לבדה והחבילה ממשיכה */
export async function runImportBatch(member: Member, input: ImportBatchInput): Promise<RowOutcome[]> {
  requireRole(member, "admin");
  try {
    return await withTransaction(async (sql) => {
      const outcomes: RowOutcome[] = [];
      const cleaned = input.rows.map((r) => ({ n: r.n, rec: cleanRecord(input.kind, r.rec) }));
      const recs = cleaned.map((r) => r.rec);
      const ctx: Ctx = {
        customers: input.kind === "customers" ? await loadCustomerIndex(sql, member.plantId, recs) : emptyIndex(),
        wip: input.kind === "wip" ? await loadWipCustomers(sql, member.plantId, recs) : { exact: new Map(), byKey: new Map() },
      };
      for (const { n, rec } of cleaned) {
        const bad = rowProblem(input.kind, rec);
        if (bad) {
          outcomes.push({ n, status: "skipped", reason: bad.code === "missing" ? "חסר שדה חובה" : "ערך שגוי בשורה" });
          continue;
        }
        await sql`savepoint imp_row`;
        try {
          const done = await ROW[input.kind](sql, member, input, rec, ctx);
          await sql`release savepoint imp_row`;
          outcomes.push({ n, ...done });
        } catch (e) {
          await sql`rollback to savepoint imp_row`;
          outcomes.push({ n, status: "skipped", reason: reasonOf(e) });
        }
      }
      if (input.dryRun) throw new DryRunDone(outcomes);
      return outcomes;
    });
  } catch (e) {
    if (e instanceof DryRunDone) return e.outcomes;
    throw e;
  }
}

export const importBatch = createServerFn({ method: "POST" })
  .validator(readBatch)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ImportBatchResult>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      return { outcomes: await runImportBatch(member, data) };
    }, "לא הצלחתי לקלוט את החבילה");
  });

export type ImportRowsInput = {
  kind: ImportKind;
  source: ImportSource;
  /** שורות כמו שהגיעו מהמקור: מפתח = שם העמודה במקור (או שם השדה של היעד, כשאין mapping) */
  rows: Record<string, string>[];
  /** שדה של היעד ← שם העמודה בשורות. חסר: למקור חשבשבת — ההתאמה הקבועה שלו, אחרת השורות כבר בצורת היעד */
  mapping?: Record<string, string>;
  update?: boolean;
  dryRun?: boolean;
  paymentTerms?: string;
};

export type ImportRowsResult = { source: ImportSource; kind: ImportKind; added: number; updated: number; skipped: number; outcomes: RowOutcome[] };

/**
 * הכניסה בצד השרת, בלי תלות במקור: שורות שכבר בידי השרת (משיכה מחשבשבת) עוברות את אותה התאמה, אותן בדיקות ואותה קליטה
 * כמו שורות מקובץ — בחבילות של 500, עסקה לכל חבילה. מי שקורא (המשיכה מחשבשבת) כבר מחזיק member של מנהל במפעל; הרשאה — כמו בקובץ.
 */
export async function runImportRows(member: Member, input: ImportRowsInput): Promise<ImportRowsResult> {
  requireRole(member, "admin");
  if (input.rows.length > MAX_ROWS) throw new MesError(`עד ${MAX_ROWS} שורות בכל ייבוא`);
  const map = input.mapping ?? (input.source === "hashavshevet" ? HASHAVSHEVET_MAPPING[input.kind] : {});
  const fields = FIELDS[input.kind];
  const shaped = input.rows.map((row, i) => {
    const rec: ImportRecord = {};
    for (const f of fields) rec[f.key] = String(row[map[f.key] ?? f.key] ?? "").slice(0, 500);
    return { n: i + 2, rec };
  });
  const outcomes: RowOutcome[] = [];
  for (let from = 0; from < shaped.length; from += BATCH) {
    outcomes.push(...(await runImportBatch(member, { kind: input.kind, update: Boolean(input.update), dryRun: Boolean(input.dryRun), paymentTerms: cleanTerms(input.paymentTerms), rows: shaped.slice(from, from + BATCH) })));
  }
  const count = (s: RowOutcome["status"]) => outcomes.filter((o) => o.status === s).length;
  return { source: input.source, kind: input.kind, added: count("added"), updated: count("updated"), skipped: count("skipped"), outcomes };
}

export const importRows = createServerFn({ method: "POST" })
  .validator((input: unknown): ImportRowsInput => {
    const o = obj(input);
    if (!isImportKind(o.kind)) throw new MesError("סוג הייבוא לא מוכר");
    if (!isImportSource(o.source)) throw new MesError("מקור הייבוא לא מוכר");
    const rows = Array.isArray(o.rows) ? o.rows : [];
    if (rows.length > MAX_ROWS) throw new MesError(`עד ${MAX_ROWS} שורות בכל ייבוא`);
    const mapping = o.mapping && typeof o.mapping === "object" ? Object.fromEntries(Object.entries(obj(o.mapping)).map(([k, v]) => [k, str(v, 120)])) : undefined;
    return {
      kind: o.kind,
      source: o.source,
      rows: rows.map((r) => Object.fromEntries(Object.entries(obj(r)).map(([k, v]) => [k, str(v, 500)]))),
      mapping,
      update: o.update === true,
      dryRun: o.dryRun === true,
      paymentTerms: cleanTerms(o.paymentTerms),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ImportRowsResult>> => {
    return settle(async () => runImportRows(await requireMember(context.userId), data), "לא הצלחתי לקלוט את השורות");
  });
