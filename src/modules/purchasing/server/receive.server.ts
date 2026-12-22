/**
 * מודול הרכש, חלק 5: קבלת סחורה (המחסנאי בטלפון). הזמנות פתוחות מהקריאה האחרונה מחשבשבת, פחות קבלות שלנו שעוד לא נקלטו שם
 * (כדי שלא יתקבל פעמיים); אישור קבלה עם צילום התעודה; עדכון מיידי של בקשות התחנה ששויכו לשורות; התראה לאדמיניסטרציה על חסר
 * או עודף; וקובץ ת.מ. רכש (קוד 23, שורות 61/55 = השורה בהזמנה) — המבנה שחשבשבת קלטה ב־16.11 (26900023/24).
 * המחסנאי לא רואה מחירים. הקובץ לחשבשבת — בעלים ואדמיניסטרציה.
 */
import type { Sql } from "@/lib/db";
import type { Member } from "@/lib/mes/api/core";
import { MesError } from "@/lib/mes/api/core";
import { blobReady, saveDataUrl, viewUrl } from "@/lib/mes/files/blob.server";
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import { israelYmd } from "@/lib/mes/rules/dates";
import { addWorkdays } from "@/lib/mes/rules/tasks";
import {
  checkReceipt,
  noteAgainstPo,
  openPos,
  receiptNumber,
  receiptNumberText,
  type OpenPo,
  type ReceiptCheck,
  type ReceiptLineInput,
  type ReceiptNote,
} from "@/modules/purchasing/rules/receipt";
import type { PurchaseLine } from "@/modules/purchasing/rules/status";
import { learnFrom, noteKey, qtyByLine, type NoteLine } from "@/modules/purchasing/rules/note-memory";
import { applyLine, closedLines, logEvent, pendingByLine, withClosures, withPending } from "@/modules/purchasing/server/apply.server";

const MAX_PHOTO = 4_000_000;

export async function snapshotLines(sql: Sql, plantId: string): Promise<{ lines: PurchaseLine[]; at: string | null }> {
  const row = (await sql<{ at: string; lines: PurchaseLine[] | string }>`select at::text as at, lines from purchase_snapshot where plant_id = ${plantId}`)[0];
  if (!row) return { lines: [], at: null };
  return { lines: typeof row.lines === "string" ? (JSON.parse(row.lines) as PurchaseLine[]) : row.lines, at: row.at };
}

/** ההזמנות הפתוחות למחסנאי: היתרה פחות מה שכבר התקבל אצלנו ועוד לא נקלט בחשבשבת */
export async function openOrders(sql: Sql, plantId: string): Promise<{ pos: OpenPo[]; at: string | null }> {
  const snap = await snapshotLines(sql, plantId);
  // יתרה שנסגרה באישור (חלק 6) — כבר לא מחכים לה
  return { pos: openPos(withClosures(withPending(snap.lines, await pendingByLine(sql, plantId)), await closedLines(sql, plantId))), at: snap.at };
}

export type ReceiveInput = {
  poNumber: number;
  supplierKey: string;
  lines: ReceiptLineInput[];
  noteNumber: string;
  photo: string;
  note: string;
  noteRead?: ReceiptNote | null;
  /** השיוך הסופי של כל שורה בתעודה (noteRead.lines) לשורה בהזמנה, כמו שהמחסנאי / המשרד אישר: null = לא בהזמנה */
  pairs?: (number | null)[];
};

/** הזיכרון של הספק: השורה בתעודה שלו → המק"ט שלנו */
export async function noteMemory(sql: Sql, plantId: string, supplierKey: string): Promise<Map<string, string>> {
  const rows = await sql<{ doc_key: string; item_key: string }>`
    select doc_key, item_key from purchase_note_memory where plant_id = ${plantId} and upper(supplier_key) = upper(${supplierKey.trim()})
  `;
  return new Map(rows.map((r) => [r.doc_key, r.item_key]));
}

/**
 * תעודה כפולה: אותו ספק ואותו מספר תעודה כבר נקלטו (קבלה שלא בוטלה, או קליטת נייר). מחזיר את הקבלה הקודמת, או "".
 * skipPaper: קליטת נייר שרושמת עכשיו גם את הקבלה לחשבשבת — היא עצמה לא כפילות.
 */
export async function duplicateNote(sql: Sql, plantId: string, supplier: { key: string; name: string }, noteNumber: string, skipPaper?: string): Promise<string> {
  const want = noteKey(noteNumber.trim());
  if (!want) return "";
  const norm = (col: string) => `coalesce(nullif(ltrim(regexp_replace(${col}, '[^0-9]', '', 'g'), '0'), ''), upper(regexp_replace(${col}, '[^A-Za-z0-9א-ת]', '', 'g')))`;
  const hit = await sql.query<{ what: string; at: string }>(
    `select 'r' || number::text as what, received_at::text as at from purchase_receipts
       where plant_id = $1 and status = 'approved' and note_number <> ''
         and ((upper(supplier_key) = upper($2) and $2 <> '') or ($2 = '' and $4 <> '' and lower(supplier_name) = lower($4)))
         and ${norm("note_number")} = $3
     union all
     select 'p' as what, received_at::text as at from paper_receipts
       where plant_id = $1 and note_number <> '' and id <> $5
         and ((upper(supplier_key) = upper($2) and $2 <> '') or (supplier_key = '' and $4 <> '' and lower(supplier_name) = lower($4)))
         and ${norm("note_number")} = $3
     limit 1`,
    [plantId, supplier.key.trim(), want, supplier.name.trim(), skipPaper ?? ""],
  );
  const h = hit[0];
  if (!h) return "";
  return h.what.startsWith("r") ? `קבלה ${receiptNumberText(Number(h.what.slice(1)))}` : `קליטת נייר מ־${h.at.slice(0, 10)}`;
}

/** הזיכרון לומד מהשיוך שאושר (MemoryChange): פגיעה / תיקון / שכחה */
async function learnNote(sql: Sql, member: Member, supplierKey: string, auto: NoteLine[], final: (number | null)[], items: { lineId: number; itemKey: string; itemName: string }[]) {
  try {
    for (const c of learnFrom(auto, final, items)) {
      if (c.kind === "forget") {
        await sql`delete from purchase_note_memory where plant_id = ${member.plantId} and upper(supplier_key) = upper(${supplierKey}) and doc_key = ${c.docKey}`;
        continue;
      }
      await sql`
        insert into purchase_note_memory (plant_id, supplier_key, doc_key, doc_text, item_key, item_name, hits, corrections, updated_by_name)
        values (${member.plantId}, ${supplierKey.toUpperCase()}, ${c.docKey}, ${c.docText}, ${c.itemKey}, ${c.itemName}, ${c.kind === "hit" ? 1 : 0}, ${c.kind === "set" ? 1 : 0}, ${member.displayName})
        on conflict (plant_id, supplier_key, doc_key) do update set
          hits = case when purchase_note_memory.item_key = excluded.item_key then purchase_note_memory.hits + 1 else 0 end,
          corrections = purchase_note_memory.corrections + case when purchase_note_memory.item_key = excluded.item_key then 0 else 1 end,
          item_key = excluded.item_key, item_name = excluded.item_name, doc_text = excluded.doc_text, updated_at = now(), updated_by_name = excluded.updated_by_name
      `;
    }
  } catch (e) {
    console.error("[note-memory]", e instanceof Error ? e.message : e);
  }
}

/**
 * אישור קבלה. נבדק שוב מול ההזמנה (לא סומכים על המסך). מספר מהמונה השנתי, הצילום נשמר, הבקשות ששויכו לשורות מתעדכנות מיד
 * (הגיע / הגיע חלקית — ומשם המשימות של חסר באספקה, כמו בחלק 1). חסר או עודף — משימה לאדמיניסטרציה (הבעלים רואה).
 */
export async function receive(sql: Sql, member: Member, input: ReceiveInput, opts: { fromPaper?: string } = {}): Promise<{ id: string; number: number; check: ReceiptCheck }> {
  const { pos } = await openOrders(sql, member.plantId);
  const po = pos.find((p) => p.number === input.poNumber && p.supplierKey.toUpperCase() === input.supplierKey.trim().toUpperCase());
  if (!po) throw new MesError("ההזמנה לא נמצאה ברשימת ההזמנות הפתוחות — רעננו ונסו שוב");
  // השיוך שאושר על המסך: הכמות שבתעודה לכל שורה לפיו (האזהרות "בתעודה N")
  const auto = (input.noteRead?.lines ?? []).filter((l) => l.lineId === null || po.lines.some((x) => x.lineId === l.lineId));
  const final = auto.map((l, i) => {
    const f = input.pairs?.[i];
    return f === undefined ? l.lineId : f !== null && po.lines.some((x) => x.lineId === f) ? f : null;
  });
  if (input.noteRead && auto.length) {
    const paired = auto.map((l, i) => ({ ...l, lineId: final[i]! }));
    const fmtQty = (n: number) => n.toLocaleString("he-IL", { maximumFractionDigits: 3 });
    const extra = paired.filter((l) => l.lineId === null).map((d) => [d.code, d.name].filter(Boolean).join(" ") + (d.qty ? ` × ${fmtQty(d.qty)}` : ""));
    input = { ...input, noteRead: { ...input.noteRead, qty: qtyByLine(paired), extra: extra.slice(0, 10) } };
  }
  if (input.photo.length > MAX_PHOTO) throw new MesError("הצילום גדול מדי");
  if (input.photo && !/^data:(image\/(jpeg|png|webp)|application\/pdf);base64,/.test(input.photo)) throw new MesError("הצילום לא תקין");
  // מה שנקרא מהתעודה (חלק 6) — רק לשורות של ההזמנה הזו
  const noteRead = input.noteRead
    ? { ...input.noteRead, qty: Object.fromEntries(Object.entries(input.noteRead.qty).filter(([k]) => po.lines.some((l) => l.lineId === Number(k)))) }
    : null;
  const check = checkReceipt(po, input.lines, Boolean(input.photo), noteRead);
  if (check.stop.length) throw new MesError(check.stop.join(" · "));
  const dup = await duplicateNote(sql, member.plantId, { key: po.supplierKey, name: po.supplierName }, input.noteNumber, opts.fromPaper);
  if (dup) throw new MesError(`תעודה ${input.noteNumber.trim()} של הספק כבר נקלטה (${dup})`);
  const snap = await snapshotLines(sql, member.plantId);
  const priceOf = new Map(snap.lines.map((l) => [l.lineId, l]));
  const year = Number(israelYmd().slice(0, 4));
  const seq = (
    await sql<{ last: number | string }>`
      insert into purchase_receipt_counters (plant_id, year, last) values (${member.plantId}, ${year}, 1)
      on conflict (plant_id, year) do update set last = purchase_receipt_counters.last + 1 returning last
    `
  )[0]!;
  const number = receiptNumber(year, Number(seq.last));
  const photo = input.photo && blobReady() ? await saveDataUrl(member.plantId, "purchase-receipts", input.photo) : input.photo;
  const id = crypto.randomUUID();
  await sql`
    insert into purchase_receipts (id, plant_id, number, supplier_key, supplier_name, po_number, po_doc_id, note_number, photo, note, received_by, received_by_name, note_read, note_warn)
    values (${id}, ${member.plantId}, ${number}, ${po.supplierKey}, ${po.supplierName}, ${po.number}, ${po.docId}, ${input.noteNumber.trim()}, ${photo}, ${input.note.trim()}, ${member.userId},
      ${member.displayName}, ${noteRead ? JSON.stringify(noteRead) : null}::jsonb, ${check.warn.filter((w) => w.includes("בתעודה")).join("\n").slice(0, 1000)})
  `;
  let no = 0;
  for (const x of input.lines.filter((y) => y.qty > 0)) {
    const l = po.lines.find((y) => y.lineId === x.lineId)!;
    const p = priceOf.get(l.lineId);
    no++;
    await sql`
      insert into purchase_receipt_lines (id, receipt_id, plant_id, line_no, base_line_id, base_line_no, item_key, item_name, ordered, open_before, qty, price, currency, note_qty)
      values (${crypto.randomUUID()}, ${id}, ${member.plantId}, ${no}, ${l.lineId}, ${l.line}, ${l.itemKey}, ${l.itemName}, ${l.qty}, ${l.open}, ${x.qty}, ${p?.price ?? 0}, ${p?.currency ?? ""},
        ${noteRead?.qty[l.lineId] ?? null})
    `;
    // בקשות התחנה ששויכו לשורה: מתעדכנות עכשיו, לפני שחשבשבת קוראת את ה־ת.מ.
    const reqs = await sql<{ id: string; center_id: string; name: string; status: string; created_at: string; requested_by_name: string }>`
      select r.id, r.center_id, m.name, r.status, r.created_at::text as created_at, r.requested_by_name
      from material_requests r join station_materials m on m.id = r.material_id
      where r.plant_id = ${member.plantId} and r.po_line_id = ${l.lineId} and r.status not in ('arrived', 'short', 'not_needed')
    `;
    if (reqs.length && p) {
      const after: PurchaseLine = { ...p, received: l.received + x.qty, open: Math.max(0, l.open - x.qty) };
      for (const r of reqs) {
        await logEvent(sql, member.plantId, r.id, { id: member.userId, name: member.displayName }, "receipt", { receipt: number, qty: x.qty });
        await applyLine(sql, member.plantId, r, after, { id: member.userId, name: member.displayName });
      }
    }
  }
  if (auto.length) await learnNote(sql, member, po.supplierKey, auto, final, po.lines);
  if (check.warn.length) await receiptTask(sql, member, id, number, po, check);
  return { id, number, check };
}

/** קריאת תעודת הספק (צילום / סריקה) מול ההזמנה הפתוחה — למילוי מוקדם במסך. הצעה בלבד */
export async function readNoteFor(sql: Sql, member: Member, input: { photo: string; poNumber: number; supplierKey: string }): Promise<ReceiptNote> {
  const { pos } = await openOrders(sql, member.plantId);
  const po = pos.find((p) => p.number === input.poNumber && p.supplierKey.toUpperCase() === input.supplierKey.trim().toUpperCase());
  if (!po) throw new MesError("ההזמנה לא נמצאה ברשימת ההזמנות הפתוחות — רעננו ונסו שוב");
  const { fileOfDataUrl, readNote } = await import("@/modules/purchasing/server/doc-read.server");
  const file = fileOfDataUrl(input.photo, "note");
  if (!file) throw new MesError("הצילום לא תקין");
  const read = await readNote(member.plantId, file);
  const note = noteAgainstPo(po, read, await noteMemory(sql, member.plantId, po.supplierKey));
  // כבר נקלטה? אומרים מיד, לפני שממלאים
  const dup = read.noteNumber ? await duplicateNote(sql, member.plantId, { key: po.supplierKey, name: po.supplierName }, read.noteNumber) : "";
  return dup ? { ...note, duplicate: dup } : note;
}

async function receiptTask(sql: Sql, member: Member, id: string, number: number, po: OpenPo, check: ReceiptCheck) {
  try {
    const due = addWorkdays(israelYmd(), 0, isBusinessDay);
    const title = `קבלה ${receiptNumberText(number)} · ${po.supplierName || po.supplierKey} · הזמנה ${po.number}: ${check.short.length ? "חסר" : "מעבר להזמנה"}`.slice(0, 200);
    const description = [`קבלה ${receiptNumberText(number)} מ${po.supplierName || po.supplierKey}, הזמנה ${po.number}`, `קיבל: ${member.displayName}`, ...check.warn, "מסך: רכש היום ← קבלות."].join("\n");
    const taskId = `purchase-receipt-${id}`;
    await sql`
      insert into tasks (id, plant_id, title, description, admin_note, status, priority, assignee_role, start_date, due_date, created_by, created_by_name)
      values (${taskId}, ${member.plantId}, ${title}, ${description}, '', 'todo', 'high', 'admin', ${due}::date, ${due}::date, ${member.userId}, ${member.displayName})
      on conflict (id) do nothing
    `;
    await sql`insert into task_reminders (id, plant_id, task_id, remind_days_before) values (${crypto.randomUUID()}, ${member.plantId}, ${taskId}, 0)`;
  } catch (e) {
    console.error("[purchase-receipt-task]", e instanceof Error ? e.message : e);
  }
}

export type ReceiptView = {
  id: string;
  number: number;
  numberText: string;
  status: string;
  supplierKey: string;
  supplierName: string;
  poNumber: number | null;
  noteNumber: string;
  photo: string;
  note: string;
  by: string;
  at: string;
  hashState: string;
  hashDiff: string;
  fileAt: string;
  /** חלק 6: מה נקרא מתעודת הספק, ומה שונה */
  noteRead: ReceiptNote | null;
  noteWarn: string;
  lines: { lineNo: number; baseLineId: number; baseLineNo: number; itemKey: string; itemName: string; ordered: number; openBefore: number; qty: number; noteQty: number | null }[];
};

type ReceiptDb = {
  id: string;
  number: number | string;
  status: string;
  supplier_key: string;
  supplier_name: string;
  po_number: number | string | null;
  note_number: string;
  photo: string;
  note: string;
  received_by_name: string;
  received_at: string;
  hash_state: string;
  hash_diff: string;
  file_at: string | null;
  note_read?: ReceiptNote | string | null;
  note_warn?: string;
};

export async function loadReceipt(sql: Sql, plantId: string, id: string): Promise<ReceiptView & { priced: { price: number; currency: string }[] }> {
  const r = (
    await sql<ReceiptDb>`
      select id, number, status, supplier_key, supplier_name, po_number, note_number, photo, note, received_by_name, received_at::text as received_at, hash_state, hash_diff,
        file_at::text as file_at, note_read, note_warn
      from purchase_receipts where id = ${id} and plant_id = ${plantId}
    `
  )[0];
  if (!r) throw new MesError("הקבלה לא נמצאה");
  const lines = await sql<{
    line_no: number;
    base_line_id: number | string;
    base_line_no: number;
    item_key: string;
    item_name: string;
    ordered: number | string;
    open_before: number | string;
    qty: number | string;
    price: number | string;
    currency: string;
    note_qty: number | string | null;
  }>`
    select line_no, base_line_id, base_line_no, item_key, item_name, ordered, open_before, qty, price, currency, note_qty
    from purchase_receipt_lines where receipt_id = ${id} and plant_id = ${plantId} order by line_no
  `;
  const noteRead = typeof r.note_read === "string" ? (JSON.parse(r.note_read) as ReceiptNote) : (r.note_read ?? null);
  return {
    id: r.id,
    number: Number(r.number),
    numberText: receiptNumberText(Number(r.number)),
    status: r.status,
    supplierKey: r.supplier_key,
    supplierName: r.supplier_name,
    poNumber: r.po_number === null ? null : Number(r.po_number),
    noteNumber: r.note_number,
    photo: viewUrl(r.photo),
    note: r.note,
    by: r.received_by_name,
    at: r.received_at,
    hashState: r.hash_state,
    hashDiff: r.hash_diff,
    fileAt: r.file_at ?? "",
    noteRead,
    noteWarn: r.note_warn ?? "",
    lines: lines.map((l) => ({
      lineNo: l.line_no,
      baseLineId: Number(l.base_line_id),
      baseLineNo: l.base_line_no,
      itemKey: l.item_key,
      itemName: l.item_name,
      ordered: Number(l.ordered),
      openBefore: Number(l.open_before),
      qty: Number(l.qty),
      noteQty: l.note_qty === null ? null : Number(l.note_qty),
    })),
    priced: lines.map((l) => ({ price: Number(l.price), currency: l.currency })),
  };
}

export async function recentReceipts(sql: Sql, plantId: string, days = 14): Promise<Omit<ReceiptView, "lines" | "photo" | "note" | "noteRead">[]> {
  const rows = await sql<ReceiptDb>`
    select id, number, status, supplier_key, supplier_name, po_number, note_number, '' as photo, '' as note, received_by_name, received_at::text as received_at, hash_state, hash_diff,
      file_at::text as file_at, note_warn
    from purchase_receipts where plant_id = ${plantId} and received_at >= now() - make_interval(days => ${days}) order by received_at desc limit 100
  `;
  return rows.map((r) => ({
    id: r.id,
    number: Number(r.number),
    numberText: receiptNumberText(Number(r.number)),
    status: r.status,
    supplierKey: r.supplier_key,
    supplierName: r.supplier_name,
    poNumber: r.po_number === null ? null : Number(r.po_number),
    noteNumber: r.note_number,
    by: r.received_by_name,
    at: r.received_at,
    hashState: r.hash_state,
    hashDiff: r.hash_diff,
    fileAt: r.file_at ?? "",
    noteWarn: r.note_warn ?? "",
  }));
}

/** קובץ ת.מ. רכש (קוד 23) לקבלה — בעלים ואדמיניסטרציה. שער לכל מטבע חוץ מבנק ישראל, ליום הקבלה */
export async function receiptFileText(sql: Sql, member: Member, id: string, rates: Record<string, number>): Promise<{ doc: string; prm: string; number: number }> {
  const r = await loadReceipt(sql, member.plantId, id);
  if (r.status !== "approved") throw new MesError("הקבלה בוטלה");
  if (r.hashState === "verified" || r.hashState === "mismatch") throw new MesError("הקבלה כבר נמצאה בחשבשבת — קליטה שנייה תיפסל ככפילות");
  const { buildPoFile, checkPoFile } = await import("@/modules/purchasing/rules/po-file");
  const day = r.at.slice(0, 10);
  const input = {
    code: 23 as const,
    supplierKey: r.supplierKey,
    number: r.number,
    docDate: day,
    details: `קבלה ${r.numberText} · הזמנה ${r.poNumber ?? ""}${r.noteNumber ? ` · תעודת ספק ${r.noteNumber}` : ""} · GOLD FLOW`,
    due: day,
    lines: r.lines.map((l, i) => ({ itemKey: l.itemKey, itemName: l.itemName, qty: l.qty, price: r.priced[i]!.price, currency: r.priced[i]!.currency || 'ש"ח', unit: "", due: day, baseLineId: l.baseLineId, baseLineNo: l.baseLineNo })),
    rates,
  };
  const stop = checkPoFile(input);
  if (stop.length) throw new MesError(`אין קובץ: ${stop.join(" · ")}`);
  const file = buildPoFile(input);
  await sql`update purchase_receipts set file_at = now(), file_by_name = ${member.displayName}, hash_state = case when hash_state = '' then 'file' else hash_state end where id = ${id} and plant_id = ${member.plantId}`;
  return { doc: file.doc, prm: file.prm, number: r.number };
}
