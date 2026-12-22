/**
 * GOLD FLOW Server, שלב 10: GET /api/server/files (docs/specs/gold-flow-server.md §5, gold-server-host.md §7). כתובת אחת, קריאה בלבד, שלוש צורות
 * (rules/gold-server-files.ts). הטוקן כבר עבר את serverMayCall (מחשב של המפעל, מודול files דולק): כאן רק התחום של המפעל שלו.
 *   • רשימה: קבצי Blob של plants/<מפעל>/, עמוד של 500 לכל היותר, עם cursor של החנות
 *   • קובץ: הבתים של נתיב אחד בתחום המפעל
 *   • ייצוא: שורות של טבלה מהרשימה הסגורה, רק של המפעל, בלי עמודות סוד, לפי id
 * אין כאן כתיבה, ואין מחיקה: המראה והייצוא שומרים בצד של השרת בלבד.
 */
import { listPlantBlobs, readPlantBlob } from "@/lib/mes/files/blob.server";
import type { Sql } from "@/lib/db";
import { FILES_SCAN_MAX, exportRow, parseFilesQuery, type ExportTable } from "@/lib/mes/rules/gold-server-files";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

export async function handleServerFiles(sql: Sql, claims: { pid: string; kind: string }, url: URL): Promise<Response> {
  // ספק לא מגיע לכאן (serverMayCall), וגם לא כאן: אותו כלל פעמיים
  if (claims.kind !== "plant" || !claims.pid) return json({ ok: false, error: "forbidden" }, 403);
  const q = parseFilesQuery(claims.pid, url.searchParams);
  if ("error" in q) return json({ ok: false, error: q.error }, 400);
  if (q.mode === "list") {
    // בלי since: עמוד אחד של החנות. עם since: מדלגים על עמודים בלי חדשים, עד FILES_SCAN_MAX קבצים, ומחזירים את העמוד הראשון שיש בו חדשים
    let cursor = q.cursor;
    let scanned = 0;
    for (;;) {
      const page = await listPlantBlobs(claims.pid, cursor, q.limit);
      if (!page) return json({ ok: false, error: "no file store" }, 503);
      scanned += page.items.length;
      const items = q.since ? page.items.filter((i) => i.uploadedAt >= q.since) : page.items;
      if (items.length || !page.cursor || scanned >= FILES_SCAN_MAX) return json({ ok: true, items, cursor: page.cursor });
      cursor = page.cursor;
    }
  }
  if (q.mode === "get") {
    const file = await readPlantBlob(q.path);
    if (!file) return json({ ok: false, error: "not found" }, 404);
    const headers: Record<string, string> = { "content-type": file.contentType, "cache-control": "no-store", "x-content-type-options": "nosniff" };
    if (file.size !== null) headers["content-length"] = String(file.size);
    return new Response(file.body as BodyInit, { status: 200, headers });
  }
  return json(await exportPage(sql, claims.pid, q.table, q.after, q.limit));
}

/** עמוד של שורות: id גדול מ־after, מסודר לפי id. שם הטבלה מהרשימה הסגורה בלבד (parseFilesQuery), לכן אפשר לשלב אותו בשאילתה */
export async function exportPage(sql: Sql, plantId: string, table: ExportTable, after: string, limit: number) {
  const rows = await sql.query<{ id: string; r: Record<string, unknown> }>(
    `select t.id as id, to_jsonb(t) as r from ${table} t where t.plant_id = $1 and t.id > $2 order by t.id limit $3`,
    [plantId, after, limit],
  );
  const skipped = new Set<string>();
  const items = rows.map((x) => {
    const e = exportRow(x.r);
    for (const k of e.skipped) skipped.add(k);
    return e.row;
  });
  return { ok: true, table, items, cursor: rows.length === limit ? rows[rows.length - 1]!.id : null, skipped: [...skipped].sort() };
}
