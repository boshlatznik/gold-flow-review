/**
 * איחוד מסמכי H של אותה תעודה בחשבשבת (בעלים 3.11.2026, הכללים ב־rules/hash-note-merge.ts). בעלים בלבד. בלי apply — תצוגה
 * מקדימה שלא כותבת כלום.
 *
 * הקובץ נבנה מקריאה בחשבשבת: השורות של כל תעודה, והפרטים שלהן. האיחוד מעביר את השורות למסמך אחד בשם H<מספר בחשבשבת>, יחד עם
 * תנועות המלאי והיומן. השורות עצמן והכמויות לא משתנות, אז המלאי, הנותר והיתרה לאספקה נשארים בדיוק כמו שהיו. המסמך נשאר מסומן
 * "כבר בחשבשבת" ולא נשלח לשם. כל מה שנדרש להחזרה נשמר ב־hash_note_merges.
 *
 * לא עושה: לא פונה לחשבשבת, ולא נוגע במסמך שלא עבר את planNoteMerge.
 */
import { deliveryMethodOf } from "@/lib/mes/rules/delivery-method";
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { MesError, num, obj, requireMember, requireRole, settle, str } from "./core";
import type { Result } from "./core";
import { logDeliveryEvent } from "./delivery-desk";
import { notesInText, planNoteMerge, type HashNote, type HashNoteLine, type MergeDoc } from "@/lib/mes/rules/hash-note-merge";

export type NoteMergeLine = {
  note: string;
  customer: string;
  docs: string[];
  /** merge: מתאחד · done: כבר אוחד · alone: אין מה לאחד · blocked: נשאר לבעלים */
  action: "merge" | "done" | "alone" | "blocked";
  reason: string;
  docNo: string;
  lines: { jobNo: string; qty: number; details: string }[];
  /** שורות בתעודה בחשבשבת שאין להן כאן מסמך */
  extra: { key: string; qty: number; details: string }[];
};
export type NoteDetailsInput = { job: string; details: string };
export type NoteMergeResult = { applied: boolean; lines: NoteMergeLine[]; detailsFilled: number };
export type NoteMergeEntry = { id: string; note: string; docNo: string; jobs: string; at: string; by: string; undoneAt: string; undoneBy: string };

const MAX_NOTES = 400;

type DocRow = { id: string; doc_no: string; customer: string; internal_note: string; pod_name: string; hash_note_no: string };
type LineRow = { id: string; delivery_id: string; item_code: string; job_no: string; qty: number; details: string };

/** כל מסמכי H שנרשמו מחשבשבת, עם השורות שלהם */
async function loadDocs(sql: Sql, plantId: string): Promise<{ docs: DocRow[]; lines: LineRow[] }> {
  const docs = await sql<DocRow>`
    select id, doc_no, customer, internal_note, pod_name, hash_note_no from deliveries
    where plant_id = ${plantId} and doc_no like 'H%' and kind = 'note' and status = 'shipped' and hash_status = 'imported'
  `;
  const lines = await sql<LineRow>`
    select l.id, l.delivery_id, l.item_code, l.job_no, l.qty, l.details from delivery_lines l
    where l.delivery_id in (select jsonb_array_elements_text(${JSON.stringify(docs.map((d) => d.id))}::jsonb))
      and l.delivery_id in (select id from deliveries where plant_id = ${plantId})
    order by l.job_no
  `;
  return { docs, lines };
}

/** משהו שתלוי במסמך ולא עובר עם השורות: מסירה, תעודת התאמה, משטחים, חיוב חומר עזר. מסמך כזה לא נוגעים בו בלי לבדוק */
async function attachedTo(sql: Sql, plantId: string, ids: string[], pod: Map<string, string>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const [id, name] of pod) if (name) out.set(id, "יש לו אישור מסירה");
  const list = JSON.stringify(ids);
  for (const r of await sql<{ id: string; what: string }>`
    select c.delivery_id as id, 'יש לו תעודת התאמה' as what from coc_issued c where c.plant_id = ${plantId} and c.delivery_id in (select jsonb_array_elements_text(${list}::jsonb))
    union all select dp.delivery_id, 'יש עליו משטחים' from delivery_pallets dp where dp.plant_id = ${plantId} and dp.delivery_id in (select jsonb_array_elements_text(${list}::jsonb))
    union all select o.aux_delivery_id, 'יש עליו חומר עזר' from orders o where o.plant_id = ${plantId} and o.aux_delivery_id in (select jsonb_array_elements_text(${list}::jsonb))
  `) out.set(r.id, r.what);
  return out;
}

async function mergeOne(sql: Sql, plantId: string, name: string, note: HashNote, docs: MergeDoc[], plan: Extract<ReturnType<typeof planNoteMerge>, { action: "merge" }>) {
  const ids = docs.map((d) => d.id);
  const list = JSON.stringify(ids);
  const keep = docs[0]!;
  const others = ids.slice(1);
  const originals = await sql<{ row: unknown }>`select to_jsonb(d) as row from deliveries d where d.plant_id = ${plantId} and d.id in (select jsonb_array_elements_text(${list}::jsonb))`;
  const lines = await sql<{ id: string; delivery_id: string; details: string }>`select id, delivery_id, details from delivery_lines where delivery_id in (select jsonb_array_elements_text(${list}::jsonb)) and delivery_id in (select id from deliveries where plant_id = ${plantId})`;
  const moves = await sql<{ id: string; delivery_id: string }>`select id, delivery_id from delivery_stock_moves where plant_id = ${plantId} and delivery_id in (select jsonb_array_elements_text(${list}::jsonb))`;
  const events = await sql<{ id: string; delivery_id: string }>`select id, delivery_id from delivery_events where plant_id = ${plantId} and delivery_id in (select jsonb_array_elements_text(${list}::jsonb))`;
  const jobs = docs.flatMap((d) => d.lines.map((l) => l.jobNo)).join(", ");
  await sql`
    insert into hash_note_merges (id, plant_id, note_no, doc_no, jobs, snapshot, created_by_name)
    values (${crypto.randomUUID()}, ${plantId}, ${note.n}, ${plan.docNo}, ${jobs}, ${JSON.stringify({ keepId: keep.id, originals: originals.map((o) => o.row), lines, moves, events })}::jsonb, ${name})
  `;
  const others_ = JSON.stringify(others);
  for (const line of plan.lines) await sql`update delivery_lines set delivery_id = ${keep.id}, details = ${line.details} where id = ${line.id} and delivery_id in (select id from deliveries where plant_id = ${plantId})`;
  await sql`update delivery_stock_moves set delivery_id = ${keep.id} where plant_id = ${plantId} and delivery_id in (select jsonb_array_elements_text(${others_}::jsonb))`;
  await sql`update delivery_events set delivery_id = ${keep.id} where plant_id = ${plantId} and delivery_id in (select jsonb_array_elements_text(${others_}::jsonb))`;
  await sql`delete from deliveries where plant_id = ${plantId} and id in (select jsonb_array_elements_text(${others_}::jsonb))`;
  await sql`update deliveries set doc_no = ${plan.docNo}, hash_note_no = ${note.n}, internal_note = ${plan.note} where id = ${keep.id} and plant_id = ${plantId}`;
  await logDeliveryEvent(plantId, keep.id, "merge", `אוחדו למסמך אחד לפי תעודה ${note.n} בחשבשבת: ${docs.map((d) => d.docNo).join(", ")}`, name, sql);
}

export const hashNoteMerge = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const notes = Array.isArray(o.notes) ? o.notes : [];
    const details = Array.isArray(o.details) ? o.details : [];
    return {
      apply: o.apply === true,
      notes: notes.slice(0, MAX_NOTES + 1).map((n): HashNote => {
        const note = obj(n);
        const lines = Array.isArray(note.lines) ? note.lines : [];
        return {
          n: str(note.n, 30),
          d: str(note.d, 8),
          lines: lines.map((l): HashNoteLine => {
            const line = obj(l);
            return { key: str(line.key, 60), qty: Math.round(num(line.qty)), details: str(line.details, 200), base: str(line.base, 40) };
          }),
        };
      }),
      details: details.slice(0, MAX_NOTES * 2).map((d): NoteDetailsInput => {
        const row = obj(d);
        return { job: str(row.job, 40), details: str(row.details, 200) };
      }),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<NoteMergeResult>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      // בעלים בלבד
      requireRole(member);
      const notes = data.notes.filter((n) => n.n);
      if (!notes.length && !data.details.length) throw new MesError("אין בקובץ תעודות");
      if (notes.length > MAX_NOTES) throw new MesError(`עד ${MAX_NOTES} תעודות בקובץ`);
      const run = async (sql: Sql, apply: boolean): Promise<NoteMergeResult> => {
        const { docs, lines } = await loadDocs(sql, member.plantId);
        const attached = await attachedTo(sql, member.plantId, docs.map((d) => d.id), new Map(docs.map((d) => [d.id, d.pod_name])));
        const asMerge = (d: DocRow): MergeDoc => ({
          id: d.id,
          docNo: d.doc_no,
          customer: d.customer,
          internalNote: d.internal_note,
          attached: attached.get(d.id) ?? "",
          lines: lines.filter((l) => l.delivery_id === d.id).map((l) => ({ id: l.id, itemCode: l.item_code, jobNo: l.job_no, qty: Number(l.qty) })),
        });
        const out: NoteMergeLine[] = [];
        for (const note of notes) {
          const mine = docs.filter((d) => (notesInText(d.internal_note) ?? []).some((x) => x.n === note.n)).sort((a, b) => a.doc_no.localeCompare(b.doc_no));
          const asDocs = mine.map(asMerge);
          const base = { note: note.n, customer: mine[0]?.customer ?? "", docs: mine.map((d) => d.doc_no), docNo: "", extra: [], lines: asDocs.flatMap((d) => d.lines.map((l) => ({ jobNo: l.jobNo, qty: l.qty, details: "" }))) };
          // כבר אוחד: מסמך אחד שמחזיק את המספר הזה
          if (mine.length === 1 && mine[0]!.hash_note_no === note.n && mine[0]!.doc_no === `H${note.n}`) {
            out.push({ ...base, action: "done", reason: "כבר מסמך אחד", docNo: mine[0]!.doc_no });
            continue;
          }
          const docNo = `H${note.n}`;
          const taken = docs.some((d) => d.doc_no === docNo && !mine.includes(d));
          const plan = planNoteMerge(note, asDocs, taken);
          if (plan.action !== "merge") {
            out.push({ ...base, action: plan.action, reason: plan.reason });
            continue;
          }
          const detailOf = new Map(plan.lines.map((l) => [l.id, l.details]));
          out.push({
            ...base,
            action: "merge",
            reason: "",
            docNo: plan.docNo,
            lines: asDocs.flatMap((d) => d.lines.map((l) => ({ jobNo: l.jobNo, qty: l.qty, details: detailOf.get(l.id) ?? "" }))),
            extra: plan.extra.map((h) => ({ key: h.key, qty: h.qty, details: h.details })),
          });
          if (apply) await mergeOne(sql, member.plantId, member.displayName, note, asDocs, plan);
        }
        // פרטים למסמכים שלא אוחדו: רק לשורה שהפרטים שלה ריקים, וגם ההזמנה לא נתנה אותם
        const wanted = new Map(data.details.filter((d) => d.job && d.details).map((d) => [d.job, d.details]));
        const fill = lines.filter((l) => !l.details && wanted.has(l.job_no) && !out.some((o) => o.action === "merge" && o.lines.some((x) => x.jobNo === l.job_no)));
        if (apply && fill.length) {
          await sql`
            insert into hash_note_merges (id, plant_id, jobs, snapshot, created_by_name)
            values (${crypto.randomUUID()}, ${member.plantId}, ${fill.map((l) => l.job_no).join(", ")}, ${JSON.stringify({ lines: fill.map((l) => ({ id: l.id, delivery_id: l.delivery_id, details: l.details })) })}::jsonb, ${member.displayName})
          `;
          for (const l of fill) await sql`update delivery_lines set details = ${wanted.get(l.job_no)!}
            where id = ${l.id} and delivery_id in (select id from deliveries where plant_id = ${member.plantId})`;
        }
        return { applied: apply, lines: out, detailsFilled: fill.length };
      };
      // הכל או כלום
      if (!data.apply) return run(await getSql(), false);
      return withTransaction((sql) => run(sql, true));
    });
  });

export const hashNoteMergeLog = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<NoteMergeEntry[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member);
      const sql = await getSql();
      const rows = await sql<{ id: string; note_no: string; doc_no: string; jobs: string; created_at: string; created_by_name: string; undone_at: string | null; undone_by_name: string }>`
        select id, note_no, doc_no, jobs, created_at::text as created_at, created_by_name, undone_at::text as undone_at, undone_by_name
        from hash_note_merges where plant_id = ${member.plantId} order by created_at desc limit 200
      `;
      return rows.map((r) => ({ id: r.id, note: r.note_no, docNo: r.doc_no, jobs: r.jobs, at: r.created_at, by: r.created_by_name, undoneAt: r.undone_at ?? "", undoneBy: r.undone_by_name }));
    });
  });

type MergeSnapshot = {
  keepId?: string;
  originals?: { id: string; doc_no: string; hash_note_no: string; internal_note: string }[];
  lines: { id: string; delivery_id: string; details: string }[];
  moves?: { id: string; delivery_id: string }[];
  events?: { id: string; delivery_id: string }[];
};

/** החזרה: המסמכים המקוריים חוזרים עם השורות, התנועות והיומן שלהם. נשאר ביומן שהיה איחוד והוחזר */
export const hashNoteMergeUndo = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member);
      return withTransaction(async (sql) => {
        const row = (await sql<{ snapshot: MergeSnapshot | string; undone_at: string | null; doc_no: string; note_no: string }>`
          select snapshot, undone_at::text as undone_at, doc_no, note_no from hash_note_merges where id = ${id} and plant_id = ${member.plantId} for update
        `)[0];
        if (!row) throw new MesError("האיחוד לא נמצא");
        if (row.undone_at) throw new MesError("האיחוד כבר הוחזר");
        const snap: MergeSnapshot = typeof row.snapshot === "string" ? JSON.parse(row.snapshot) : row.snapshot;
        if (snap.keepId) {
          const keepId = snap.keepId;
          const now = (await sql<{ doc_no: string; status: string }>`select doc_no, status from deliveries where id = ${keepId} and plant_id = ${member.plantId}`)[0];
          if (!now || now.doc_no !== row.doc_no || now.status !== "shipped") throw new MesError(`המסמך ${row.doc_no} השתנה מאז האיחוד, לא מחזירים אוטומטית`);
          const lineIds = (await sql<{ id: string }>`select id from delivery_lines where delivery_id = ${keepId}`).map((l) => l.id).sort();
          if (lineIds.join() !== snap.lines.map((l) => l.id).sort().join()) throw new MesError(`השורות של ${row.doc_no} השתנו מאז האיחוד, לא מחזירים אוטומטית`);
          for (const original of snap.originals ?? []) {
            if (original.id === keepId) {
              await sql`update deliveries set doc_no = ${original.doc_no}, hash_note_no = ${original.hash_note_no ?? ""}, internal_note = ${original.internal_note} where id = ${keepId} and plant_id = ${member.plantId}`;
            } else {
              // תמונת מצב מלפני migration 0297 אין בה delivery_method: מחזירים 'delivery' (העמודה NOT NULL), לא null
              await sql`insert into deliveries select * from jsonb_populate_record(null::deliveries, ${JSON.stringify({ ...original, delivery_method: deliveryMethodOf((original as Record<string, unknown>).delivery_method) })}::jsonb)`;
            }
          }
          for (const m of snap.moves ?? []) await sql`update delivery_stock_moves set delivery_id = ${m.delivery_id} where id = ${m.id}`;
          for (const e of snap.events ?? []) await sql`update delivery_events set delivery_id = ${e.delivery_id} where id = ${e.id}`;
          await logDeliveryEvent(member.plantId, keepId, "merge", `האיחוד לפי תעודה ${row.note_no} בחשבשבת הוחזר`, member.displayName, sql);
        }
        for (const l of snap.lines) await sql`update delivery_lines set delivery_id = ${l.delivery_id}, details = ${l.details} where id = ${l.id}`;
        await sql`update hash_note_merges set undone_at = now(), undone_by_name = ${member.displayName} where id = ${id}`;
        return true;
      });
    });
  });
