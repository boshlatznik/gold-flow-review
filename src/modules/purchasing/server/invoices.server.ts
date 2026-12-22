/**
 * מודול הרכש, חלק 6: חשבוניות ספק (בעלים ואדמיניסטרציה). העלאה (צילום / סריקה / PDF) → קריאה ב־AI → התאמה אוטומטית:
 * הספק, התעודות שהחשבונית מזכירה (ת.מ. רכש בחשבשבת — של המחסנאי 26/K או שהמשרד הקליד), ואם אין תעודות — שורות פתוחות בהזמנה.
 * המשרד מתקן ומאשר; קובץ חשבונית רכש (קוד 7) לחשבשבת; הקריאה החוזרת מוצאת אותה לפי מספר החשבונית והספק.
 * ההתאמה נבנית תמיד בשרת מהקריאה האחרונה מחשבשבת — לא ממה שהדפדפן שלח.
 */
import type { Sql } from "@/lib/db";
import type { Member } from "@/lib/mes/api/core";
import { MesError } from "@/lib/mes/api/core";
import { blobReady, saveDataUrl, viewUrl } from "@/lib/mes/files/blob.server";
import { israelYmd } from "@/lib/mes/rules/dates";
import { docNo, matchLines, sameSupplier, type InvoiceRead } from "@/modules/purchasing/rules/doc-read";
import { checkInvoice, invoiceFileOrder, invoiceNumber, invoiceNumberText, type BaseKind, type InvoiceCheck, type InvoiceHead, type InvoiceKind, type InvoiceLine } from "@/modules/purchasing/rules/invoice";
import { currencyOf } from "@/modules/purchasing/rules/order";
import { receiptNumberText } from "@/modules/purchasing/rules/receipt";
import { sameKey, type InvoiceLineRead, type PurchaseLine, type ReceiptLineRead } from "@/modules/purchasing/rules/status";
import { fileOfDataUrl, readInvoice } from "@/modules/purchasing/server/doc-read.server";
import { plantLocale } from "@/lib/mes/plant-locale-read";

const MAX_FILE = 6_000_000;

type Snap = { lines: PurchaseLine[]; receipts: ReceiptLineRead[]; invoices: InvoiceLineRead[]; at: string | null };
const parse = <T>(v: T[] | string | null | undefined): T[] => (typeof v === "string" ? (JSON.parse(v) as T[]) : (v ?? []));

async function snapshot(sql: Sql, plantId: string): Promise<Snap> {
  const row = (
    await sql<{ at: string; lines: PurchaseLine[] | string; receipts: ReceiptLineRead[] | string; invoices: InvoiceLineRead[] | string }>`
      select at::text as at, lines, receipts, invoices from purchase_snapshot where plant_id = ${plantId}
    `
  )[0];
  if (!row) return { lines: [], receipts: [], invoices: [], at: null };
  return { lines: parse(row.lines), receipts: parse(row.receipts), invoices: parse(row.invoices), at: row.at };
}

/** שורה שאפשר לקשר אליה: שורת ת.מ. בחשבשבת או שורת הזמנה פתוחה */
export type InvoiceCandidate = {
  ref: string;
  kind: "receipt" | "order";
  lineId: number;
  lineNo: number;
  docNumber: number;
  docText: string;
  itemKey: string;
  itemName: string;
  qty: number;
  price: number | null;
  currency: string;
  /** מספר התעודה של הספק (קבלה שלנו) */
  noteNumber: string;
};

/** ספקים שאנחנו מכירים (מההזמנות, מהקבלות, מההזמנות שלנו) */
async function knownSuppliers(sql: Sql, plantId: string, snap: Snap): Promise<{ key: string; name: string }[]> {
  const by = new Map<string, string>();
  for (const l of snap.lines) if (l.accountKey) by.set(l.accountKey.toUpperCase(), l.accountName);
  const ours = await sql<{ key: string; name: string }>`
    select r.supplier_key as key, max(r.supplier_name) as name from purchase_receipts r where r.plant_id = ${plantId} and r.supplier_key <> '' group by r.supplier_key
    union all
    select o.supplier_key as key, max(o.supplier_name) as name from purchase_orders o where o.plant_id = ${plantId} and o.supplier_key <> '' group by o.supplier_key
  `;
  for (const o of ours) if (!by.has(o.key.toUpperCase()) || !by.get(o.key.toUpperCase())) by.set(o.key.toUpperCase(), o.name);
  return [...by.entries()].map(([key, name]) => ({ key: snap.lines.find((l) => l.accountKey.toUpperCase() === key)?.accountKey ?? key, name }));
}

/** כל השורות שחשבונית של הספק יכולה להתקשר אליהן. ת.מ. ששויכה כבר לחשבונית (בחשבשבת או אצלנו) — לא */
export async function candidatesFor(sql: Sql, plantId: string, supplierKey: string, exceptInvoice = ""): Promise<InvoiceCandidate[]> {
  if (!supplierKey) return [];
  const snap = await snapshot(sql, plantId);
  const taken = new Set<number>(snap.invoices.map((i) => i.baseId).filter((x) => x > 0));
  const ourTaken = await sql<{ base_line_id: number | string }>`
    select l.base_line_id from purchase_invoice_lines l join purchase_invoices i on i.id = l.invoice_id
    where l.plant_id = ${plantId} and i.status <> 'cancelled' and i.id <> ${exceptInvoice} and l.base_line_id is not null
  `;
  for (const t of ourTaken) taken.add(Number(t.base_line_id));
  const notes = await sql<{ number: number | string; note_number: string }>`
    select number, note_number from purchase_receipts where plant_id = ${plantId} and status = 'approved' and upper(supplier_key) = upper(${supplierKey})
  `;
  const noteOf = new Map(notes.map((n) => [Number(n.number), n.note_number]));
  const poLine = new Map(snap.lines.map((l) => [l.lineId, l]));
  const out: InvoiceCandidate[] = [];
  for (const r of snap.receipts) {
    if (!sameKey(r.accountKey, supplierKey) || taken.has(r.lineId)) continue;
    const po = poLine.get(r.baseId);
    out.push({
      ref: `receipt:${r.lineId}`,
      kind: "receipt",
      lineId: r.lineId,
      lineNo: r.line ?? 0,
      docNumber: r.number,
      docText: noteOf.has(r.number) ? `קבלה ${receiptNumberText(r.number)} · תעודה ${noteOf.get(r.number) || "—"}` : `ת.מ. ${r.number}`,
      itemKey: r.itemKey,
      itemName: r.itemName || po?.itemName || "",
      qty: r.qty,
      price: po ? po.price : (r.price ?? null),
      currency: po ? currencyOf(po.currency) : r.currency ? currencyOf(r.currency) : "",
      noteNumber: noteOf.get(r.number) ?? "",
    });
  }
  for (const l of snap.lines) {
    if (!sameKey(l.accountKey, supplierKey) || !(l.open > 0)) continue;
    out.push({
      ref: `order:${l.lineId}`,
      kind: "order",
      lineId: l.lineId,
      lineNo: l.line,
      docNumber: l.number,
      docText: `הזמנה ${l.number}`,
      itemKey: l.itemKey,
      itemName: l.itemName,
      qty: l.open,
      price: l.price,
      currency: currencyOf(l.currency),
      noteNumber: "",
    });
  }
  return out;
}

const baseOf = (c: InvoiceCandidate | undefined): Pick<InvoiceLine, "baseKind" | "baseLineId" | "baseLineNo" | "baseDocNumber" | "baseQty" | "basePrice" | "baseCurrency"> =>
  c
    ? { baseKind: c.kind, baseLineId: c.lineId, baseLineNo: c.lineNo, baseDocNumber: c.docNumber, baseQty: c.qty, basePrice: c.price, baseCurrency: c.currency }
    : { baseKind: "", baseLineId: null, baseLineNo: null, baseDocNumber: null, baseQty: null, basePrice: null, baseCurrency: "" };

/**
 * מה שנקרא → ספק, סוג וקישור לכל שורה. התעודות שהחשבונית מזכירה: ת.מ. שהמשרד הקליד (מספר המסמך = מספר התעודה של הספק)
 * או קבלה של המחסנאי (המספר שלנו, ומספר התעודה של הספק שמור אצלנו). בלי תעודות — חשבונית לבד על ההזמנה.
 */
export async function autoMatch(sql: Sql, plantId: string, read: InvoiceRead, supplierKey = ""): Promise<{ head: Pick<InvoiceHead, "kind" | "supplierKey" | "supplierName">; lines: InvoiceLine[]; notes: string[] }> {
  const notes: string[] = [];
  const snap = await snapshot(sql, plantId);
  let key = supplierKey;
  let name = "";
  const suppliers = await knownSuppliers(sql, plantId, snap);
  if (key) name = suppliers.find((x) => sameKey(x.key, key))?.name ?? "";
  else {
    const hits = suppliers.filter((x) => sameSupplier(read, { name: x.name }) === true);
    if (hits.length === 1) {
      key = hits[0]!.key;
      name = hits[0]!.name;
    } else notes.push(hits.length ? `כמה ספקים מתאימים ל"${read.supplierName}" — בחרו ספק` : `הספק "${read.supplierName || "—"}" לא זוהה — בחרו ספק`);
  }
  const all = await candidatesFor(sql, plantId, key);
  const refs = new Set(read.noteRefs.map(docNo).filter(Boolean));
  const byNote = all.filter((c) => c.kind === "receipt" && (refs.has(docNo(c.docNumber)) || (c.noteNumber && refs.has(docNo(c.noteNumber)))));
  let kind: InvoiceKind = "order";
  let pool = all.filter((c) => c.kind === "order");
  if (refs.size) {
    kind = "notes";
    pool = byNote;
    const found = new Set(byNote.flatMap((c) => [docNo(c.docNumber), docNo(c.noteNumber)]));
    const missing = [...refs].filter((r) => !found.has(r));
    if (missing.length) notes.push(`תעודות שלא נמצאו בחשבשבת (או שכבר יש עליהן חשבונית): ${missing.join(", ")}`);
  }
  const { pairs } = matchLines(read.lines, pool);
  const matched = new Map(pairs.map((p) => [p.doc, p.item]));
  const lines: InvoiceLine[] = read.lines.map((d) => {
    const c = matched.get(d);
    return {
      itemKey: c?.itemKey ?? d.code,
      itemName: c?.itemName || d.name,
      readText: [d.code, d.name].filter(Boolean).join(" · "),
      qty: d.qty,
      price: d.price || (d.qty ? Math.round((d.total / d.qty) * 1000) / 1000 : 0),
      unit: d.unit,
      ...baseOf(c),
    };
  });
  return { head: { kind, supplierKey: key, supplierName: name || read.supplierName }, lines, notes };
}

export async function createInvoice(sql: Sql, member: Member, file: { data: string; name: string }): Promise<{ id: string; number: number; readError: string }> {
  if (file.data.length > MAX_FILE) throw new MesError("הקובץ גדול מדי (עד כ־4.5MB)");
  const doc = fileOfDataUrl(file.data, file.name);
  if (!doc || !/^(image\/(jpeg|png|webp)|application\/pdf)$/.test(doc.mime)) throw new MesError("מעלים תמונה (JPG / PNG) או PDF");
  let read: InvoiceRead | null = null;
  let readError = "";
  try {
    read = await readInvoice(member.plantId, doc);
  } catch (e) {
    readError = e instanceof Error ? e.message : "קריאת המסמך נכשלה";
  }
  const year = Number(israelYmd().slice(0, 4));
  const seq = (
    await sql<{ last: number | string }>`
      insert into purchase_invoice_counters (plant_id, year, last) values (${member.plantId}, ${year}, 1)
      on conflict (plant_id, year) do update set last = purchase_invoice_counters.last + 1 returning last
    `
  )[0]!;
  const number = invoiceNumber(year, Number(seq.last));
  const stored = blobReady() ? await saveDataUrl(member.plantId, "purchase-invoices", file.data) : file.data;
  const id = crypto.randomUUID();
  const m = read ? await autoMatch(sql, member.plantId, read) : null;
  const how = readError || [read && (read.lines.length ? `נקראו ${read.lines.length} שורות` : "לא נקראו שורות"), ...(m?.notes ?? [])].filter(Boolean).join(" · ");
  await sql`
    insert into purchase_invoices (id, plant_id, number, kind, supplier_key, supplier_name, supplier_tax_id, invoice_number, invoice_date, allocation, currency,
      subtotal, vat, total, note_refs, order_refs, file, file_name, read, read_how, created_by, created_by_name)
    values (${id}, ${member.plantId}, ${number}, ${m?.head.kind ?? "notes"}, ${m?.head.supplierKey ?? ""}, ${m?.head.supplierName ?? ""}, ${read?.supplierTaxId ?? ""},
      ${read?.invoiceNumber ?? ""}, ${read?.date || null}::date, ${read?.allocation ?? ""}, ${read?.currency ?? 'ש"ח'}, ${read?.subtotal ?? 0}, ${read?.vat ?? 0}, ${read?.total ?? 0},
      ${(read?.noteRefs ?? []).join(", ")}, ${(read?.orderRefs ?? []).join(", ")}, ${stored}, ${file.name.slice(0, 120)}, ${read ? JSON.stringify(read) : null}::jsonb, ${how.slice(0, 500)},
      ${member.userId}, ${member.displayName})
  `;
  await insertLines(sql, member.plantId, id, m?.lines ?? []);
  return { id, number, readError };
}

async function insertLines(sql: Sql, plantId: string, id: string, lines: InvoiceLine[]) {
  await sql`delete from purchase_invoice_lines where invoice_id = ${id} and plant_id = ${plantId}`;
  let no = 0;
  for (const l of lines) {
    no++;
    await sql`
      insert into purchase_invoice_lines (id, invoice_id, plant_id, line_no, item_key, item_name, read_text, qty, price, unit, base_kind, base_line_id, base_line_no,
        base_doc_number, base_qty, base_price, base_currency)
      values (${crypto.randomUUID()}, ${id}, ${plantId}, ${no}, ${l.itemKey.trim().slice(0, 20)}, ${l.itemName.slice(0, 100)}, ${l.readText.slice(0, 200)}, ${l.qty}, ${l.price},
        ${l.unit.slice(0, 5)}, ${l.baseKind}, ${l.baseLineId}, ${l.baseLineNo}, ${l.baseDocNumber}, ${l.baseQty}, ${l.basePrice}, ${l.baseCurrency})
    `;
  }
}

type InvoiceDb = {
  id: string;
  number: number | string;
  status: "draft" | "approved" | "cancelled";
  kind: InvoiceKind;
  supplier_key: string;
  supplier_name: string;
  supplier_tax_id: string;
  invoice_number: string;
  invoice_date: string | null;
  allocation: string;
  currency: string;
  subtotal: number | string;
  vat: number | string;
  total: number | string;
  note_refs: string;
  order_refs: string;
  note: string;
  file: string;
  file_name: string;
  read_how: string;
  created_by_name: string;
  created_at: string;
  approved_by_name: string;
  approved_at: string | null;
  hash_state: "" | "file" | "verified" | "mismatch";
  hash_diff: string;
  file_at: string | null;
};

export type InvoiceView = InvoiceHead & {
  id: string;
  number: number;
  numberText: string;
  status: InvoiceDb["status"];
  supplierTaxId: string;
  noteRefs: string;
  orderRefs: string;
  note: string;
  file: string;
  fileName: string;
  readHow: string;
  by: string;
  at: string;
  approvedBy: string;
  approvedAt: string;
  hashState: InvoiceDb["hash_state"];
  hashDiff: string;
  fileAt: string;
  lines: InvoiceLine[];
  check: InvoiceCheck;
};

function headOf(r: InvoiceDb): InvoiceHead {
  return {
    kind: r.kind,
    supplierKey: r.supplier_key,
    supplierName: r.supplier_name,
    invoiceNumber: r.invoice_number,
    invoiceDate: r.invoice_date ?? "",
    allocation: r.allocation,
    currency: r.currency,
    subtotal: Number(r.subtotal),
    vat: Number(r.vat),
    total: Number(r.total),
  };
}

/** אותו ספק ואותו מספר: אצלנו (לא מבוטלת) או בחשבשבת */
async function duplicateOf(sql: Sql, plantId: string, id: string, head: InvoiceHead, snap?: Snap): Promise<string> {
  const no = docNo(head.invoiceNumber);
  if (!no || !head.supplierKey) return "";
  const ours = await sql<{ number: number | string; invoice_number: string }>`
    select number, invoice_number from purchase_invoices
    where plant_id = ${plantId} and id <> ${id} and status <> 'cancelled' and upper(supplier_key) = upper(${head.supplierKey})
  `;
  const twin = ours.find((o) => docNo(o.invoice_number) === no);
  if (twin) return `החשבונית כבר הוזנה (${invoiceNumberText(Number(twin.number))})`;
  const s = snap ?? (await snapshot(sql, plantId));
  const mine = await sql<{ hash_doc_id: number | string | null }>`select hash_doc_id from purchase_invoices where id = ${id} and plant_id = ${plantId}`;
  const own = Number(mine[0]?.hash_doc_id ?? 0);
  if (s.invoices.some((i) => docNo(i.number) === no && sameKey(i.accountKey, head.supplierKey) && i.docId !== own)) return "חשבונית במספר הזה כבר בחשבשבת אצל הספק";
  return "";
}

export async function loadInvoice(sql: Sql, plantId: string, id: string): Promise<InvoiceView> {
  const r = (
    await sql<InvoiceDb>`
    select id, number, status, kind, supplier_key, supplier_name, supplier_tax_id, invoice_number, invoice_date::text as invoice_date, allocation, currency, subtotal, vat, total,
      note_refs, order_refs, note, file, file_name, read_how, created_by_name, created_at::text as created_at, approved_by_name, approved_at::text as approved_at, hash_state, hash_diff,
      file_at::text as file_at
    from purchase_invoices where id = ${id} and plant_id = ${plantId}
  `
  )[0];
  if (!r) throw new MesError("החשבונית לא נמצאה");
  const rows = await sql<{
    item_key: string;
    item_name: string;
    read_text: string;
    qty: number | string;
    price: number | string;
    unit: string;
    base_kind: BaseKind;
    base_line_id: number | string | null;
    base_line_no: number | null;
    base_doc_number: number | string | null;
    base_qty: number | string | null;
    base_price: number | string | null;
    base_currency: string;
  }>`select item_key, item_name, read_text, qty, price, unit, base_kind, base_line_id, base_line_no, base_doc_number, base_qty, base_price, base_currency
     from purchase_invoice_lines where invoice_id = ${id} and plant_id = ${plantId} order by line_no`;
  const nul = (v: number | string | null) => (v === null ? null : Number(v));
  const lines: InvoiceLine[] = rows.map((l) => ({
    itemKey: l.item_key,
    itemName: l.item_name,
    readText: l.read_text,
    qty: Number(l.qty),
    price: Number(l.price),
    unit: l.unit,
    baseKind: l.base_kind,
    baseLineId: nul(l.base_line_id),
    baseLineNo: l.base_line_no,
    baseDocNumber: nul(l.base_doc_number),
    baseQty: nul(l.base_qty),
    basePrice: nul(l.base_price),
    baseCurrency: l.base_currency,
  }));
  const head = headOf(r);
  const check =
    r.status === "cancelled" ? { stop: [], warn: [] } : checkInvoice(head, lines, { duplicate: r.status === "draft" ? await duplicateOf(sql, plantId, id, head) : "", today: israelYmd(), vatRate: (await plantLocale(plantId)).vatRate });
  return {
    ...head,
    id: r.id,
    number: Number(r.number),
    numberText: invoiceNumberText(Number(r.number)),
    status: r.status,
    supplierTaxId: r.supplier_tax_id,
    noteRefs: r.note_refs,
    orderRefs: r.order_refs,
    note: r.note,
    file: r.file ? viewUrl(r.file) : "",
    fileName: r.file_name,
    readHow: r.read_how,
    by: r.created_by_name,
    at: r.created_at,
    approvedBy: r.approved_by_name,
    approvedAt: r.approved_at ?? "",
    hashState: r.hash_state,
    hashDiff: r.hash_diff,
    fileAt: r.file_at ?? "",
    lines,
    check,
  };
}

export type InvoiceListRow = Pick<InvoiceView, "id" | "number" | "numberText" | "status" | "supplierKey" | "supplierName" | "invoiceNumber" | "invoiceDate" | "currency" | "total" | "hashState" | "at" | "by">;

export async function listInvoices(sql: Sql, plantId: string, days = 60): Promise<InvoiceListRow[]> {
  const rows = await sql<InvoiceDb>`
    select id, number, status, kind, supplier_key, supplier_name, supplier_tax_id, invoice_number, invoice_date::text as invoice_date, allocation, currency, subtotal, vat, total,
      note_refs, order_refs, note, file, file_name, read_how, created_by_name, created_at::text as created_at, approved_by_name, approved_at::text as approved_at, hash_state, hash_diff,
      file_at::text as file_at
    from purchase_invoices where plant_id = ${plantId} and (status = 'draft' or created_at >= now() - make_interval(days => ${days}))
    order by created_at desc limit 200
  `;
  return rows.map((r) => ({
    id: r.id,
    number: Number(r.number),
    numberText: invoiceNumberText(Number(r.number)),
    status: r.status,
    supplierKey: r.supplier_key,
    supplierName: r.supplier_name,
    invoiceNumber: r.invoice_number,
    invoiceDate: r.invoice_date ?? "",
    currency: r.currency,
    total: Number(r.total),
    hashState: r.hash_state,
    at: r.created_at,
    by: r.created_by_name,
  }));
}

export type InvoiceSave = {
  head: Omit<InvoiceHead, "supplierName"> & { note: string };
  /** base = "receipt:<lineId>" / "order:<lineId>" / "" — הפרטים נבנים מחדש בשרת */
  lines: { itemKey: string; itemName: string; readText: string; qty: number; price: number; unit: string; base: string }[];
};

/** שמירת טיוטה. הקישור לכל שורה נבנה מחדש מהקריאה האחרונה; ספק שהשתנה — הקישורים שלא שלו נמחקים */
export async function saveInvoice(sql: Sql, plantId: string, id: string, input: InvoiceSave): Promise<void> {
  const cur = await loadInvoice(sql, plantId, id);
  if (cur.status !== "draft") throw new MesError("חשבונית מאושרת לא נערכת — מבטלים ומעלים מחדש");
  const cands = await candidatesFor(sql, plantId, input.head.supplierKey, id);
  const byRef = new Map(cands.map((c) => [c.ref, c]));
  const name = (await knownSuppliers(sql, plantId, await snapshot(sql, plantId))).find((x) => sameKey(x.key, input.head.supplierKey))?.name ?? cur.supplierName;
  const h = input.head;
  await sql`
    update purchase_invoices set kind = ${h.kind}, supplier_key = ${h.supplierKey.trim()}, supplier_name = ${name}, invoice_number = ${h.invoiceNumber.trim()},
      invoice_date = ${h.invoiceDate || null}::date, allocation = ${h.allocation.replace(/\s/g, "")}, currency = ${h.currency}, subtotal = ${h.subtotal}, vat = ${h.vat}, total = ${h.total},
      note = ${h.note}
    where id = ${id} and plant_id = ${plantId}
  `;
  await insertLines(
    sql,
    plantId,
    id,
    input.lines.map((l) => ({ itemKey: l.itemKey, itemName: l.itemName, readText: l.readText, qty: l.qty, price: l.price, unit: l.unit, ...baseOf(byRef.get(l.base)) })),
  );
}

/** קריאה מחדש של הקובץ (אחרי שהקרדיט חזר, או ספק שנבחר ביד) — ההתאמה נבנית מחדש */
export async function rematchInvoice(sql: Sql, plantId: string, id: string, opts: { reread: boolean }): Promise<string> {
  const cur = await loadInvoice(sql, plantId, id);
  if (cur.status !== "draft") throw new MesError("רק טיוטה");
  let read: InvoiceRead | null = null;
  const stored = (await sql<{ read: InvoiceRead | string | null; file: string }>`select read, file from purchase_invoices where id = ${id} and plant_id = ${plantId}`)[0]!;
  if (opts.reread) {
    const { readStored } = await import("@/lib/mes/files/blob.server");
    const got = stored.file.startsWith("data:") ? fileOfDataUrl(stored.file, cur.fileName) : await readStored(stored.file).then((x) => (x ? { bytes: Buffer.from(x.bytes), mime: x.contentType, name: cur.fileName } : null));
    if (!got) throw new MesError("הקובץ לא נמצא");
    read = await readInvoice(plantId, got);
  } else read = typeof stored.read === "string" ? (JSON.parse(stored.read) as InvoiceRead) : stored.read;
  if (!read) throw new MesError("אין קריאה שמורה — קוראים מחדש");
  const m = await autoMatch(sql, plantId, read, cur.supplierKey);
  const how = [read.lines.length ? `נקראו ${read.lines.length} שורות` : "לא נקראו שורות", ...m.notes].join(" · ");
  if (opts.reread)
    await sql`
      update purchase_invoices set read = ${JSON.stringify(read)}::jsonb, supplier_tax_id = ${read.supplierTaxId}, invoice_number = ${read.invoiceNumber || cur.invoiceNumber},
        invoice_date = ${read.date || cur.invoiceDate || null}::date, allocation = ${read.allocation || cur.allocation}, currency = ${read.currency}, subtotal = ${read.subtotal},
        vat = ${read.vat}, total = ${read.total}, note_refs = ${read.noteRefs.join(", ")}, order_refs = ${read.orderRefs.join(", ")}
      where id = ${id} and plant_id = ${plantId}
    `;
  await sql`
    update purchase_invoices set kind = ${m.head.kind}, supplier_key = ${m.head.supplierKey}, supplier_name = ${m.head.supplierName}, read_how = ${how.slice(0, 500)}
    where id = ${id} and plant_id = ${plantId}
  `;
  await insertLines(sql, plantId, id, m.lines);
  return how;
}

export async function approveInvoice(sql: Sql, member: Member, id: string): Promise<InvoiceView> {
  const v = await loadInvoice(sql, member.plantId, id);
  if (v.status !== "draft") throw new MesError("החשבונית כבר אושרה או בוטלה");
  if (v.check.stop.length) throw new MesError(v.check.stop.join(" · "));
  await sql`update purchase_invoices set status = 'approved', approved_by_name = ${member.displayName}, approved_at = now() where id = ${id} and plant_id = ${member.plantId}`;
  return loadInvoice(sql, member.plantId, id);
}

export async function cancelInvoice(sql: Sql, member: Member, id: string): Promise<void> {
  const v = await loadInvoice(sql, member.plantId, id);
  if (v.status === "cancelled") return;
  if (v.hashState === "verified" || v.hashState === "mismatch") throw new MesError("החשבונית כבר בחשבשבת — מבטלים שם (ביטול מסמך / זיכוי רכש)");
  await sql`update purchase_invoices set status = 'cancelled' where id = ${id} and plant_id = ${member.plantId}`;
}

/** קובץ חשבונית רכש (קוד 7). שער לכל מטבע חוץ מבנק ישראל, ליום החשבונית */
export async function invoiceFileText(sql: Sql, member: Member, id: string, rates: Record<string, number>): Promise<{ doc: string; prm: string; numberText: string }> {
  const v = await loadInvoice(sql, member.plantId, id);
  if (v.status !== "approved") throw new MesError("קובץ רק לחשבונית מאושרת");
  if (v.hashState === "verified" || v.hashState === "mismatch") throw new MesError("החשבונית כבר נמצאה בחשבשבת — קליטה שנייה תיפסל ככפילות");
  const { buildPoFile, checkPoFile } = await import("@/modules/purchasing/rules/po-file");
  const order = invoiceFileOrder(v, v.lines, v.numberText, rates);
  const stop = checkPoFile(order);
  if (stop.length) throw new MesError(stop.join(" · "));
  const file = buildPoFile(order);
  await sql`update purchase_invoices set hash_state = 'file', file_at = now(), file_by_name = ${member.displayName} where id = ${id} and plant_id = ${member.plantId}`;
  return { doc: file.doc, prm: file.prm, numberText: v.numberText };
}

/**
 * הקריאה החוזרת (בתוך applyPurchasing): חשבונית מאושרת שלנו נמצאת בחשבשבת לפי מספר החשבונית של הספק והספק;
 * שורה מול שורה לפי הבסיס (61) והכמות → "נמצאה" או "פער".
 */
export async function verifyInvoices(sql: Sql, plantId: string, invoices: InvoiceLineRead[]): Promise<number> {
  if (!invoices.length) return 0;
  const ours = await sql<{ id: string; supplier_key: string; invoice_number: string; hash_state: string; hash_diff: string }>`
    select id, supplier_key, invoice_number, hash_state, hash_diff from purchase_invoices where plant_id = ${plantId} and status = 'approved'
  `;
  let changed = 0;
  for (const o of ours) {
    const no = docNo(o.invoice_number);
    const hits = invoices.filter((r) => docNo(r.number) === no && sameKey(r.accountKey, o.supplier_key));
    if (!no || !hits.length) continue;
    const lines = await sql<{ base_line_id: number | string | null; item_key: string; qty: number | string; price: number | string }>`
      select base_line_id, item_key, qty, price from purchase_invoice_lines where invoice_id = ${o.id} and plant_id = ${plantId} order by line_no
    `;
    const diffs: string[] = [];
    if (hits.length !== lines.length) diffs.push(`${hits.length} שורות בחשבשבת מול ${lines.length} אצלנו`);
    const used = new Set<number>();
    for (const l of lines) {
      const h = hits.find((x, i) => !used.has(i) && (l.base_line_id ? x.baseId === Number(l.base_line_id) : sameKey(x.itemKey, l.item_key)) && (used.add(i), true));
      if (!h) diffs.push(`${l.item_key}: לא נמצאה השורה`);
      else {
        if (Math.abs(h.qty - Number(l.qty)) >= 0.0005) diffs.push(`${l.item_key}: כמות ${h.qty} בחשבשבת, ${Number(l.qty)} אצלנו`);
        if (h.price !== undefined && Math.abs(h.price - Number(l.price)) >= 0.0005) diffs.push(`${l.item_key}: מחיר ${h.price} בחשבשבת, ${Number(l.price)} אצלנו`);
      }
    }
    const state = diffs.length ? "mismatch" : "verified";
    const diff = diffs.join(" · ").slice(0, 1000);
    if (state === o.hash_state && diff === o.hash_diff) continue;
    await sql`update purchase_invoices set hash_state = ${state}, hash_diff = ${diff}, hash_doc_id = ${hits[0]!.docId}, hash_checked_at = now() where id = ${o.id} and plant_id = ${plantId}`;
    changed++;
  }
  return changed;
}
