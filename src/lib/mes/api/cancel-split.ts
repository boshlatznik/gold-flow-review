/**
 * ביטול פיצול מהפקע האב (בעלים 5.11: "ביטול פעולת האב מיד מוחק את כל הבנים (עם אזהרה) ומחזיר את האב לרשימת הפקעות הפתוחות בתחנה").
 *
 * • previewCancelSplit: מה יימחק, לאן האב חוזר, ומה חוסם. אותן בדיקות גם בביצוע, בתוך הטרנזקציה.
 * • cancelSplit: כל המשטחים מהחדש לישן, באותו מנגנון של ביטול משטח אחד. הכל או כלום.
 *
 * חוסם: בן שדווחה בו כמות, שיצא ממנו משטח או שעבר תחנה; בן שנסרק או יצא בתעודה; תעודה על ההזמנה אחרי הפיצול; דיווח באב אחרי המשטח הראשון; משטח של קומבינציה או משטח מאוחד.
 * לא חוסם: מכונה שעובדת, סטאפ ועצירה. עבודה פתוחה על הבן נעצרת, והחלון אומר את זה.
 *
 * לא עושה: לא מחזיר בן שנמחק. פותחים משטח מחדש. פיצול אוטומטי מהישנה לא חוזר מעצמו (old-stations: יש משטח מבוטל).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { centerName } from "@/lib/mes/catalog";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { UNDO_TRANSPARENT } from "@/lib/mes/rules/undo";
import { MesError, obj, requireManager, requireMember, settle, str } from "./core";
import type { Result } from "./core";
import { checkPalletChild, MOVE_LABEL, undoFromSnap, undoStuck } from "./inquiry";
import { captureSnap, type WoSnap } from "./movements";

export type SplitPreview = {
  woNo: string;
  children: { woNo: string; qty: number; station: string }[];
  toStation: string;
  effects: string[];
  warnings: string[];
  block: string;
};

type PalletMove = { id: string; summary: string; created_at: string; snapshot: string; snap: WoSnap };

async function analyzeSplit(sql: Sql, plantId: string, woId: string): Promise<{ preview: SplitPreview; moves: PalletMove[] }> {
  const head = (await sql<{ wo_no: string; order_id: string }>`select wo_no, order_id from work_orders where id = ${woId} and plant_id = ${plantId}`)[0];
  const preview: SplitPreview = { woNo: head?.wo_no ?? "", children: [], toStation: "", effects: [], warnings: [], block: "" };
  if (!head) return { preview: { ...preview, block: "הפקע לא נמצאה" }, moves: [] };
  const rows = await sql<{ id: string; summary: string; created_at: string; snapshot: string }>`
    select id, summary, created_at::text as created_at, snapshot from movements
    where work_order_id = ${woId} and plant_id = ${plantId} and kind = 'pallet' and undone_at is null
    order by created_at desc, id desc
  `;
  const moves = rows.map((m) => ({ ...m, snap: JSON.parse(m.snapshot) as WoSnap }));
  if (!moves.length) return { preview: { ...preview, block: "אין לפקע הזו תת־פקעות לביטול" }, moves };
  const block = (text: string) => ({ preview: { ...preview, block: text }, moves });
  if (moves.some((m) => !m.snap.palletChildId || m.snap.comboParts?.length || m.snap.merged?.length)) {
    return block("יש כאן משטח של קומבינציה או משטח מאוחד. אותם מבטלים אחד אחד, בתנועות הפקע");
  }
  const oldest = moves[moves.length - 1]!;
  // תנועה אחרת אחרי המשטח הראשון (דיווח, פחת, תווית, סגירה): השחזור היה מוחק אותה
  const newer = (await sql<{ kind: string; summary: string }>`
    select kind, summary from movements
    where work_order_id = ${woId} and plant_id = ${plantId} and undone_at is null and kind <> 'pallet'
      and kind not in (select jsonb_array_elements_text(${JSON.stringify(UNDO_TRANSPARENT)}::jsonb))
      and created_at > ${oldest.created_at}::timestamptz
    order by created_at desc limit 1
  `)[0];
  if (newer) {
    const stuck = undoStuck(newer.kind, newer.summary);
    return block(`אחרי הפיצול נרשמה בפקע "${MOVE_LABEL[newer.kind] ?? newer.kind}: ${newer.summary}". ${stuck ? `התנועה הזו לא מתבטלת (${stuck})` : "קודם מבטלים אותה"}`);
  }
  // תעודה אחרי הפיצול: ייתכן שמה שיצא בה הוא מה שעל הבן
  const note = (await sql<{ doc_no: string }>`
    select d.doc_no from deliveries d join delivery_lines l on l.delivery_id = d.id
    where l.order_id = ${head.order_id} and d.plant_id = ${plantId} and d.status <> 'cancelled' and d.created_at > ${oldest.created_at}::timestamptz
    order by d.created_at desc limit 1
  `)[0];
  if (note) return block(`על ההזמנה יצאה תעודה ${docLabel(note.doc_no)} אחרי הפיצול. קודם מבטלים אותה, או מבטלים משטח אחד בכל פעם`);
  for (const m of moves) {
    const child = await checkPalletChild(sql, plantId, null, m.snap, "");
    if (child.block) return block(child.block);
    preview.warnings.push(...child.effects.filter((e) => e.includes("נעצרת")));
    const row = (await sql<{ wo_no: string; qty: number; station: string | null }>`
      select w.wo_no, w.qty, (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' limit 1) as station
      from work_orders w where w.id = ${m.snap.palletChildId!} and w.plant_id = ${plantId}
    `)[0];
    if (row) preview.children.push({ woNo: row.wo_no, qty: Number(row.qty), station: row.station ?? "" });
  }
  preview.toStation = oldest.snap.steps.find((s) => s.status === "active")?.centerId ?? "";
  preview.effects.push(`יימחקו: ${preview.children.map((c) => c.woNo).join(", ")}`);
  preview.effects.push(`${head.wo_no} חוזרת ${preview.toStation ? `ל${centerName(preview.toStation)}` : "למצב שלפני הפיצול"}, עם הכמות שלפני הפיצול`);
  preview.warnings.push("השלטים שהודפסו למשטחים האלה כבר לא תקפים: מורידים אותם מהסחורה");
  preview.warnings.push("אי אפשר להחזיר אותם בלחיצה. כדי לפצל שוב, פותחים משטחים מחדש");
  return { preview, moves };
}

export const previewCancelSplit = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<SplitPreview>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return (await analyzeSplit(await getSql(), member.plantId, woId)).preview;
    });
  });

export const cancelSplit = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { woId: str(o.woId, 80), reason: str(o.reason, 300), children: Array.isArray(o.children) ? o.children.map((c) => str(c, 40)) : [] };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<SplitPreview>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const reason = data.reason.trim();
      if (reason.length < 3) throw new MesError("חובה לכתוב סיבת ביטול");
      return withTransaction(async (tx) => {
        // האב והבנים נעולים: עובד שמדווח או סורק באותו רגע מחכה, ואז נדחה או שהביטול נחסם
        await tx`select id from work_orders where id = ${data.woId} and plant_id = ${member.plantId} for update`;
        await tx`select id from work_orders where plant_id = ${member.plantId} and id in (select dest_wo_id from pallets where source_wo_id = ${data.woId}) for update`;
        const { preview, moves } = await analyzeSplit(tx, member.plantId, data.woId);
        if (preview.block) throw new MesError(preview.block);
        const same = [...preview.children.map((c) => c.woNo)].sort().join("|") === [...data.children].sort().join("|");
        if (!same) throw new MesError("התת־פקעות השתנו מאז שנפתח החלון. פותחים אותו שוב");
        for (const move of moves) {
          const now = (await tx<{ qty: number; boxed_here: number }>`select qty, boxed_here from work_orders where id = ${data.woId}`)[0]!;
          const child = await checkPalletChild(tx, member.plantId, { woNo: preview.woNo, qty: Number(now.qty), boxedHere: Number(now.boxed_here) }, move.snap, "");
          if (child.block) throw new MesError(child.block);
          const counterSnap = await captureSnap(member.plantId, data.woId, tx);
          const mark = await tx<{ id: string }>`update movements set undone_at = now(), undone_by = ${member.userId} where id = ${move.id} and plant_id = ${member.plantId} and undone_at is null returning id`;
          if (!mark[0]) throw new MesError("התנועה כבר בוטלה");
          await undoFromSnap(tx, member, { id: move.id, work_order_id: data.woId, summary: move.summary, snapshot: move.snapshot }, reason);
          await tx`
            insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
            values (${crypto.randomUUID()}, ${member.plantId}, ${data.woId}, 'undo', ${`ביטול פיצול: ${move.summary} · סיבה: ${reason}`.slice(0, 900)}, ${member.userId}, ${JSON.stringify(counterSnap)})
          `;
        }
        return preview;
      });
    });
  });
