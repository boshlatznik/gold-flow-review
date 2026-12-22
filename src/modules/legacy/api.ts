/**
 * סנכרון המערכת הישנה — פעולות המנהל (מסך ניהול → מערכת ישנה).
 *
 * • getLegacySync: מצב הסנכרון, הדוח של ההרצה האחרונה, חלקי מיפוי שעוד לא אושרו, וקשרים שנעצרו לשאלה.
 * • createLegacyToken: מפתח חדש לסוכן ב־Gold-server (מוצג פעם אחת). מתחיל תמיד בהרצה יבשה.
 * • decideLegacyIssue: החלטה על ערך שנעצר — משתמש (עובד נוכחי / משתמש עבר / חיבור לעובד קיים), מק״ט חסר
 *   (ליצור / לא לייבא את הפקע), סטטוס לא מוכר (לאיזה סטטוס).
 * • setLegacyMode: יבש / כתיבה / עצור. כתיבה רק כשכל המיפוי אושר ואין קשרים פתוחים.
 *
 * לא עושה: לא מסנכרן בעצמו (sync.server.ts) ולא קורא את המערכת הישנה.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { SIDE_MARK } from "@/lib/mes/api/side-b";
import { removeDraftCore, reopenedText } from "@/lib/mes/api/remove-draft";
import { captureSnap, writeMovement } from "@/lib/mes/api/movements";
import { hashToken } from "@/lib/mes/print-agent";
import { LEGACY_STANDALONE, MAPPING_PENDING, type SyncReport } from "@/lib/mes/legacy/mapping";
import { legacyAgentOverdue, legacyBellTrouble } from "@/lib/mes/rules/legacy-next";
import { MesError, obj, requireManager, requireMember, requireModule, settle, str } from "@/lib/mes/api/core";
import type { Result } from "@/lib/mes/api/core";

export type LegacyIssue = { kind: string; oldValue: string; detail: string; example: string; waiting: number };
export type LegacySyncView = {
  configured: boolean;
  mode: string;
  computer: string;
  lastSeen: string;
  /** עצמאית: הסוכן לא פנה בזמן שאמרו לו (rules/legacy-next.ts). בין פנייה לפנייה: false */
  agentOverdue: boolean;
  /** עצמאית: שורות למנהל כשהפעמון לא עובד (בלי הנושא). ריק: הכל בסדר */
  bellTrouble: string[];
  lastBatchAt: string;
  lastError: string;
  report: SyncReport | null;
  pendingMapping: string[];
  issues: LegacyIssue[];
  members: { userId: string; name: string }[];
  stages: { id: string; name: string }[];
  machines: { id: string; name: string; centerId: string }[];
  liveApprovedBy: string;
};

/**
 * "להחזיר כמו בישנה" ממסך ההשוואה (אחרי אישור במסך):
 * • reopen — טיוטה שנפתחה / אוחדה כאן מקבצים ישנים חוזרת למסך הפתיחה (איחוד מתפרק; צד ב׳ שנוצר כאן נמחק);
 * • resync — פקע מהישנה שנערכה כאן חוזרת להתעדכן משם (בריצה הבאה שבה היא נשלחת, לכל המאוחר בלילה).
 */
export const revertToLegacy = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { kind: o.kind === "resync" ? ("resync" as const) : ("reopen" as const), woId: str(o.woId, 80) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ text: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireManager(member);
      const sql = await getSql();
      const wo = (await sql<{ id: string; wo_no: string; legacy_no: string; status: string; comb_code: string | null }>`
        select id, wo_no, coalesce(legacy_no, '') as legacy_no, status, comb_code from work_orders where id = ${data.woId} and plant_id = ${member.plantId}
      `)[0];
      if (!wo) throw new MesError("הפקע לא נמצאה");
      if (data.kind === "resync") {
        if (!wo.legacy_no) throw new MesError("הפקע לא הגיעה מהמערכת הישנה");
        // עותק שבוטל כאן (193252 ו־1003314, מיגרציה 0146): חזרה מהישנה הייתה מעלה אותו לרצפה ליד הפקע האמיתית
        if (wo.status === "cancelled") throw new MesError(`${wo.wo_no} בוטלה כאן, ולא חוזרת להתעדכן מהישנה`);
        // העדכון מהישנה יחזיר לפקע את כל הכמות, והמשטחים יישארו: אותה סחורה פעמיים
        const out = await sql<{ dest_wo_no: string }>`
          select p.dest_wo_no from pallets p join work_orders d on d.id = p.dest_wo_id
          where p.source_wo_id = ${wo.id} and p.plant_id = ${member.plantId} and p.kind = 'split' and d.status <> 'cancelled'
          order by p.created_at
        `;
        if (out.length) throw new MesError(`מ־${wo.wo_no} יצאו כאן משטחים (${out.map((p) => p.dest_wo_no).join(", ")}). קודם מבטלים אותם בתנועות, ורק אז היא חוזרת להתעדכן מהישנה`);
        const { refuseWorkHere } = await import("@/lib/mes/legacy/reconcile.server");
        await refuseWorkHere(member.plantId, wo);
        await withTransaction(async (tx) => {
          // העדכון עצמו לא נחשב "עריכה בחדשה"
          await tx`select set_config('nativ.legacy_sync', 'on', true)`;
          await tx`update work_orders set legacy_sync = true, boxed_here = 0 where id = ${wo.id}`;
          await writeMovement(member.plantId, wo.id, member.userId, "legacy", `הוחזרה להתעדכן מהמערכת הישנה (פקע ${wo.legacy_no}) ממסך ההשוואה`, await captureSnap(member.plantId, wo.id, tx), tx);
        });
        const { requestRefresh } = await import("@/lib/mes/legacy/reconcile.server");
        await requestRefresh(member.plantId, [wo.legacy_no], "הוחזרה להתעדכן מהישנה", member.displayName);
        return { text: `${wo.wo_no}: תתעדכן מהישנה (${wo.legacy_no}) בריצת הסנכרון הבאה` };
      }
      if (wo.legacy_no) throw new MesError("פקע מהמערכת הישנה — מחזירים אותה להתעדכן משם, לא למסך הפתיחה");
      // צד ב׳ שנוצר כאן (מספר עם D) — יורד יחד
      const sideB = (await sql<{ id: string; order_id: string }>`
        select w.id, w.order_id from work_orders w join orders o on o.id = w.order_id
        where w.plant_id = ${member.plantId} and w.wo_no = ${`${wo.wo_no}D`} and w.status = 'draft' and o.item_code like ${"%" + SIDE_MARK}
      `)[0];
      if (sideB) {
        await sql`delete from work_orders where id = ${sideB.id}`;
        await sql`delete from orders o where o.id = ${sideB.order_id} and not exists (select 1 from work_orders w where w.order_id = o.id)`;
      }
      const done = await removeDraftCore(member, { woId: wo.id, mode: "reopen" });
      return { text: `${done.code}: ${reopenedText(done)}${sideB ? " (וצד ב׳ ירד)" : ""}` };
    });
  });

/** מסך מול מסך, שורה מול שורה: פתיחת פקע ושחרור — בישנה מול החדשה (קורא בלבד) */
export const legacyScreenCompare = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<import("@/modules/legacy/server/screens.server").ScreenCompare & { stations: import("@/modules/legacy/server/screens.server").StationCompare[]; stationsSince: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireManager(member);
      const { screenCompare, stationCompare } = await import("@/modules/legacy/server/screens.server");
      const st = await stationCompare(member.plantId);
      const view = { ...(await screenCompare(member.plantId)), stations: st.stations, stationsSince: st.since };
      // פער שהמנהל החליט להשאיר כמו בחדשה — לא פער יותר
      const kept = new Set((await (await getSql())<{ ref: string }>`select ref from legacy_keep where plant_id = ${member.plantId}`).map((r) => r.ref));
      const settled = <T extends { match: boolean; why: string; ref?: { poids: string[]; woId?: string; orderId?: string } }>(r: T): T =>
        !r.match && r.ref && [...r.ref.poids, r.ref.woId ?? "", r.ref.orderId ?? ""].some((x) => x && kept.has(x)) ? { ...r, match: true, why: "הושאר כמו בחדשה", fix: undefined, kept: true } : r;
      view.open = view.open.map(settled);
      view.release = view.release.map(settled);
      for (const s of view.stations) {
        s.rows = s.rows.map(settled);
        s.match = s.rows.filter((r) => r.match).length;
      }
      return view;
    });
  });

/** כל הפקעות המיובאות: מה מוצע כמקור להעתקה (קורא בלבד) */
export const legacyCopyAudit = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<string[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireManager(member);
      const { copyAuditFromDb } = await import("@/modules/legacy/server/verify.server");
      return copyAuditFromDb(member.plantId);
    });
  });

/** יח׳ במבלט וחיתוך מול הישנה, מתוך מה שהסנכרון כבר הביא (קורא בלבד) */
export const legacySheetCheck = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<string[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireManager(member);
      const { sheetCheckFromDb } = await import("@/modules/legacy/server/verify.server");
      return sheetCheckFromDb(member.plantId);
    });
  });

export const getLegacySync = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<LegacySyncView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireManager(member);
      const sql = await getSql();
      const row = (await sql<{ mode: string; computer: string; last_seen: string | null; seen_at: Date | null; last_batch_at: string | null; last_error: string; last_report: string; live_approved_by: string; bell_poll_fails: number; bell_ring_error: string; bell_ring_error_at: Date | null }>`
        select mode, computer, last_seen::text as last_seen, last_seen as seen_at, last_batch_at::text as last_batch_at, last_error, last_report, live_approved_by, bell_poll_fails, bell_ring_error, bell_ring_error_at
        from legacy_sync where plant_id = ${member.plantId}
      `)[0];
      const issues = await sql<{ kind: string; old_value: string; detail: string; example: string; waiting: number }>`
        select kind, old_value, detail, example, waiting from legacy_issues
        where plant_id = ${member.plantId} and status = 'open' order by kind, waiting desc, old_value
      `;
      const members = await sql<{ user_id: string; display_name: string }>`select user_id, display_name from members where plant_id = ${member.plantId} order by display_name`;
      const stages = await sql<{ id: string; name: string }>`select id, name from plant_stages where plant_id = ${member.plantId} and active order by col, position`;
      const machines = await sql<{ id: string; name: string; center_id: string }>`select id, name, center_id from machines where plant_id = ${member.plantId} and active order by center_id, name`;
      let report: SyncReport | null = null;
      try {
        const parsed = JSON.parse(row?.last_report || "{}") as SyncReport;
        report = parsed.runId ? parsed : null;
      } catch {
        report = null;
      }
      return {
        configured: Boolean(row),
        mode: row?.mode ?? "off",
        computer: row?.computer ?? "",
        lastSeen: row?.last_seen ?? "",
        agentOverdue: row?.mode === LEGACY_STANDALONE && legacyAgentOverdue(row.seen_at, new Date()),
        bellTrouble: row?.mode === LEGACY_STANDALONE ? legacyBellTrouble(Number(row.bell_poll_fails), row.bell_ring_error, row.bell_ring_error_at) : [],
        lastBatchAt: row?.last_batch_at ?? "",
        lastError: row?.last_error ?? "",
        report,
        pendingMapping: MAPPING_PENDING,
        issues: issues.map((i) => ({ kind: i.kind, oldValue: i.old_value, detail: i.detail, example: i.example, waiting: Number(i.waiting) })),
        members: members.map((m) => ({ userId: m.user_id, name: m.display_name })),
        stages: stages.map((st) => ({ id: st.id, name: st.name })),
        machines: machines.map((m) => ({ id: m.id, name: m.name, centerId: m.center_id })),
        liveApprovedBy: row?.live_approved_by ?? "",
      };
    });
  });

/** מפתח חדש לסוכן. הקודם מפסיק לעבוד. תמיד מתחיל בהרצה יבשה */
export const createLegacyToken = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ token: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireManager(member);
      const { randomBytes } = await import("node:crypto");
      const token = `nls_${randomBytes(24).toString("hex")}`;
      const sql = await getSql();
      await sql`
        insert into legacy_sync (plant_id, token_hash, mode) values (${member.plantId}, ${await hashToken(token)}, 'dry')
        on conflict (plant_id) do update set token_hash = excluded.token_hash, mode = case when legacy_sync.mode = ${LEGACY_STANDALONE} then legacy_sync.mode else 'dry' end, live_approved_by = '', live_approved_at = null
      `;
      return { token };
    });
  });

const CHOICES: Record<string, string[]> = {
  user: ["member", "past", "link"],
  parent: ["nolink", "skip"],
  item: ["create", "skip"],
  station: ["link"],
  machine: ["create", "link"],
  combo: ["nolink", "skip"],
  status: ["draft", "released", "done", "cancelled"],
};

export const decideLegacyIssue = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { kind: str(o.kind, 20), oldValue: str(o.oldValue, 200), decision: str(o.decision, 20), newValue: str(o.newValue, 80) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireManager(member);
      if (!CHOICES[data.kind]?.includes(data.decision)) throw new MesError("החלטה לא מוכרת");
      const sql = await getSql();
      if (data.kind === "user" && data.decision === "link") {
        const target = (await sql<{ user_id: string }>`select user_id from members where user_id = ${data.newValue} and plant_id = ${member.plantId}`)[0];
        if (!target) throw new MesError("בחרו עובד קיים לחיבור");
      }
      if (data.kind === "station" && !(await sql<{ id: string }>`select id from plant_stages where plant_id = ${member.plantId} and id = ${data.newValue}`)[0]) {
        throw new MesError("בחרו תחנה קיימת");
      }
      if (data.kind === "machine" && data.decision === "link" && !(await sql<{ id: string }>`select id from machines where plant_id = ${member.plantId} and id = ${data.newValue}`)[0]) {
        throw new MesError("בחרו מכונה קיימת");
      }
      // בסטטוס, הערך החדש הוא ההחלטה עצמה
      const newValue = data.kind === "status" ? data.decision : data.newValue;
      await sql`
        insert into legacy_decisions (plant_id, kind, old_value, decision, new_value, decided_by)
        values (${member.plantId}, ${data.kind}, ${data.oldValue}, ${data.decision}, ${newValue}, ${member.displayName})
        on conflict (plant_id, kind, old_value) do update set decision = excluded.decision, new_value = excluded.new_value, decided_by = excluded.decided_by, decided_at = now()
      `;
      await sql`
        update legacy_issues set status = 'resolved', resolved_at = now()
        where plant_id = ${member.plantId} and kind = ${data.kind} and old_value = ${data.oldValue}
      `;
      return true;
    });
  });

export const setLegacyMode = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const mode = str(obj(input).mode, 10);
    return { mode: mode === "live" || mode === "off" ? mode : "dry" };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireManager(member);
      const sql = await getSql();
      const row = (await sql<{ last_report: string; mode: string }>`select last_report, mode from legacy_sync where plant_id = ${member.plantId}`)[0];
      if (!row) throw new MesError("קודם יוצרים מפתח לסוכן");
      if (row.mode === LEGACY_STANDALONE) throw new MesError("המערכת עצמאית מ־3.11.2026: הישנה לא כותבת לכאן. חזרה לסנכרון היא שינוי בקוד");
      if (data.mode === "live") {
        if (MAPPING_PENDING.length) throw new MesError(`אי אפשר לעבור לכתיבה: עוד לא אושר המיפוי של ${MAPPING_PENDING.length} חלקים`);
        const open = await sql<{ n: number }>`select count(*)::int as n from legacy_issues where plant_id = ${member.plantId} and status = 'open'`;
        if (Number(open[0]?.n)) throw new MesError(`אי אפשר לעבור לכתיבה: ${open[0]!.n} קשרים עדיין מחכים להחלטה`);
        let finished = false;
        try {
          // הרצה מלאה שהסתיימה — גם כשהרצה יבשה חדשה כבר באמצע (כל חצי שעה): ההשוואה של הקודמת נשמרת ב־fullScreens (31.10.2026)
          const report = JSON.parse(row.last_report || "{}") as SyncReport;
          finished = Boolean(report.finishedAt || report.fullScreens?.at);
        } catch {
          finished = false;
        }
        if (!finished) throw new MesError("קודם צריך הרצה יבשה מלאה שהסתיימה");
      }
      await sql`
        update legacy_sync set mode = ${data.mode},
          live_approved_by = ${data.mode === "live" ? member.displayName : ""},
          live_approved_at = ${data.mode === "live" ? new Date().toISOString() : null}
        where plant_id = ${member.plantId}
      `;
      return true;
    });
  });

/** החלטה אחת לכל הערכים הפתוחים מאותו סוג (מק״טים חסרים / סטטוסים). משתמשים — רק אחד־אחד */
export const decideLegacyIssuesBulk = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { kind: str(o.kind, 20), decision: str(o.decision, 20) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ count: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireManager(member);
      if (data.kind === "user") throw new MesError("על משתמשים מחליטים אחד־אחד");
      if (!CHOICES[data.kind]?.includes(data.decision)) throw new MesError("החלטה לא מוכרת");
      const sql = await getSql();
      const newValue = data.kind === "status" ? data.decision : "";
      const rows = await sql<{ old_value: string }>`
        update legacy_issues set status = 'resolved', resolved_at = now()
        where plant_id = ${member.plantId} and kind = ${data.kind} and status = 'open'
        returning old_value
      `;
      for (const r of rows) {
        await sql`
          insert into legacy_decisions (plant_id, kind, old_value, decision, new_value, decided_by)
          values (${member.plantId}, ${data.kind}, ${r.old_value}, ${data.decision}, ${newValue}, ${member.displayName})
          on conflict (plant_id, kind, old_value) do update set decision = excluded.decision, new_value = excluded.new_value, decided_by = excluded.decided_by, decided_at = now()
        `;
      }
      return { count: rows.length };
    });
  });

/** פקע אחת, ישנה מול חדשה: המצב בכל מערכת, מה קרה לה בחדשה, ומה אפשר לעשות (קורא בלבד) */
export const legacyDiagnose = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { poids: Array.isArray(o.poids) ? o.poids.map((p) => str(p, 40)).filter(Boolean).slice(0, 12) : [], woId: str(o.woId, 80), orderId: str(o.orderId, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<import("@/lib/mes/legacy/reconcile.server").JobDiagnosis>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireManager(member);
      const { diagnoseJob } = await import("@/lib/mes/legacy/reconcile.server");
      return diagnoseJob(member.plantId, { poids: data.poids, woId: data.woId || undefined, orderId: data.orderId || undefined });
    });
  });

/** פעולה אחת כדי שהחדשה תהיה כמו הישנה (או להשאיר כמו בחדשה) — אחרי אישור במסך */
export const legacyReconcile = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const kind = str(o.kind, 20);
    if (!["follow_old", "fetch", "reopen", "delete_new", "drop_open", "keep", "unkeep", "reimport"].includes(kind)) throw new MesError("פעולה לא מוכרת");
    return {
      kind: kind as import("@/lib/mes/legacy/reconcile.server").ReconcileAction["kind"],
      woId: str(o.woId, 80) || undefined,
      orderId: str(o.orderId, 200) || undefined,
      poids: Array.isArray(o.poids) ? o.poids.map((p) => str(p, 40)).filter(Boolean).slice(0, 12) : [],
      note: str(o.note, 200),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ text: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireManager(member);
      const { applyReconcile } = await import("@/lib/mes/legacy/reconcile.server");
      return { text: await applyReconcile(member, data) };
    });
  });

/** פקעות מהישנה שלא הוכפלו ביציאה מהשטאנץ / מהחיתוך (בעלים 29.10.2026, 245365): מה יתוקן, בלי לכתוב */
export type LegacyUnitFix = Omit<import("@/modules/legacy/server/units-fix.server").UnitFix, "gross" | "newGross" | "cutStepId" | "factor" | "synced" | "oldCutStepId">;

/** תיקון שהכפיל פעמיים (הכמות כבר תוקנה לפניו) — להחזרה */
export type LegacyUnitDouble = { woId: string; woNo: string; qty: number; backTo: number };

/** בן של גיליון C עם כמות שלא יכולה לצאת מהגיליון (בעלים 2.11.2026, 192014C) */
export type LegacyComboFix = Omit<import("@/modules/legacy/server/units-fix.server").ComboFix, "orderId">;

/** פקע שנפתחה כאן משורה של הישנה, והעדכון מהישנה דרס אותה (בעלים 2.11.2026, 193349) */
export type LegacyOpenFix = Pick<import("@/modules/legacy/server/open-fix.server").OpenFix, "woId" | "woNo" | "status" | "station" | "customer" | "itemCode" | "source" | "filled" | "newFilled" | "perSheet" | "newPerSheet" | "edits" | "warning">;

export type LegacyOpenPallet = import("@/modules/legacy/server/open-fix.server").OpenPalletFix;

export const checkLegacyUnits = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ fixes: LegacyUnitFix[]; doubles: LegacyUnitDouble[]; combos: LegacyComboFix[]; opens: LegacyOpenFix[]; openPallets: LegacyOpenPallet[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireManager(member);
      const { findUnitFixes, findDoubleFixes, findComboFixes } = await import("@/modules/legacy/server/units-fix.server");
      const { findOpenFixes, findOpenPallets } = await import("@/modules/legacy/server/open-fix.server");
      const sql = await getSql();
      const fixes = await findUnitFixes(sql, member.plantId);
      const doubles = await findDoubleFixes(sql, member.plantId);
      return {
        fixes: fixes.map(({ woId, woNo, legacyNo, customer, itemCode, station, qty, newQty, why, pallets }) => ({ woId, woNo, legacyNo, customer, itemCode, station, qty, newQty, why, pallets })),
        doubles: doubles.map(({ woId, woNo, qty, backTo }) => ({ woId, woNo, qty, backTo })),
        combos: (await findComboFixes(sql, member.plantId)).map(({ orderId: _orderId, ...fix }) => fix),
        opens: (await findOpenFixes(sql, member.plantId)).map(({ woId, woNo, status, station, customer, itemCode, source, filled, newFilled, perSheet, newPerSheet, edits, warning }) => ({ woId, woNo, status, station, customer, itemCode, source, filled, newFilled, perSheet, newPerSheet, edits, warning })),
        openPallets: await findOpenPallets(sql, member.plantId),
      };
    });
  });

/** התיקון: הפקעות שנבחרו (או כולן), עם תנועת "כמות" בכל אחת — אפשר לבטל מהשאילתא */
export const fixLegacyUnits = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const list = obj(input).woIds;
    return { woIds: Array.isArray(list) ? list.map((x) => str(x, 80)).filter(Boolean).slice(0, 2000) : null };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ jobs: number; pallets: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireManager(member);
      const { applyUnitFixes } = await import("@/modules/legacy/server/units-fix.server");
      return applyUnitFixes(member.plantId, member.userId, data.woIds);
    });
  });

/** בנים של גיליון C: הכמות לפי הגיליון. הפקעות שנבחרו, או כולן */
export const fixLegacyCombos = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const list = obj(input).woIds;
    return { woIds: Array.isArray(list) ? list.map((x) => str(x, 200)).filter(Boolean).slice(0, 2000) : null };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<number>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireManager(member);
      const { applyComboFixes } = await import("@/modules/legacy/server/units-fix.server");
      return applyComboFixes(member.plantId, member.userId, data.woIds);
    });
  });

/** שחזור פקעות שהעדכון מהישנה דרס: הפקעות שנבחרו, או כולן. נרשם בתנועות כל פקע */
export const fixLegacyOpens = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const list = obj(input).woIds;
    return { woIds: Array.isArray(list) ? list.map((x) => str(x, 200)).filter(Boolean).slice(0, 2000) : null };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<number>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireManager(member);
      const { applyOpenFixes } = await import("@/modules/legacy/server/open-fix.server");
      return applyOpenFixes(member.plantId, member.userId, data.woIds);
    });
  });

/** משטחים של פקע משוחזרת שנפתחו ביחידות (בעלים 2.11.2026, 193307/1): חוזרים להיספר בגיליונות */
export const fixLegacyOpenPallets = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const list = obj(input).woIds;
    return { woIds: Array.isArray(list) ? list.map((x) => str(x, 200)).filter(Boolean).slice(0, 2000) : null };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<number>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireManager(member);
      const { applyOpenPallets } = await import("@/modules/legacy/server/open-fix.server");
      return applyOpenPallets(member.plantId, member.userId, data.woIds);
    });
  });

/** החזרת תיקונים שהכפילו פעמיים — לכמות שלפני התיקון, והתנועה מסומנת "בוטלה" */
export const revertLegacyDoubles = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<number>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireManager(member);
      const { revertDoubleFixes } = await import("@/modules/legacy/server/units-fix.server");
      return revertDoubleFixes(member.plantId, member.userId);
    });
  });
