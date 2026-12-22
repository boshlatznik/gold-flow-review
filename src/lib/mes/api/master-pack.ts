/**
 * אריזת מאסטר לפי DOT ונייר: אותו מבלט ואותו נייר נותנים אותה צורה, ולכן אותה אריזת מאסטר —
 * יחידות בקרטון, קרטונים במשטח וסימון — אלא אם הלקוח ביקש אחרת.
 *
 * • הבדיקה רצה בהדבקה ובאריזה (בשתיהן נארזים קרטוני מאסטר), מול הפק״ע האחרונה עם אותו DOT ואותו נייר
 *   שאריזתה לא הייתה בקשת לקוח.
 * • אריזה ריקה לא נפתחת: הפק״ע מקבלת את האריזה של ה־DOT.
 * • סטייה בלי בקשה נעצרת ושואלת: טעות → חוזרת לאריזת ה־DOT; בקשה חדשה → נרשמת רק על הפק״ע הזו.
 *   בקשת לקוח לא משנה את ברירת המחדל של ה־DOT.
 *
 * לא עושה: לא מדפיס תוויות.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { assertPartnerWo, MesError, obj, requireMember, settle, str } from "./core";
import { jobPackHost } from "./pack-host";
import type { Result } from "./core";
import { captureSnap, writeMovement } from "./movements";
import { dotKey } from "@/lib/mes/rules/dies";
import { jobDot } from "./dies";
import { applyPack, DIE_PACK_KEYS, packAsk, packCopyAsk, type PackAsk, type PackCopyAsk, type PackScope } from "./dot-defaults";
import { applyTraits, CENTER_TRAITS } from "@/lib/mes/traits";
import { centerName, parseSpec } from "@/lib/mes/catalog";
import { dotText } from "@/lib/mes/rules/dies";

/** בשתי התחנות נארזים קרטוני מאסטר */
export const MASTER_PACK_CENTERS = ["glue", "pack"] as const;

export type MasterPack = { perCarton: string; cartonsPerPallet: string; marking: string };
export type PackState = "none" | "first" | "match" | "request" | "deviation";
export type PackCheck = {
  dot: string;
  paper: string;
  current: MasterPack;
  standard: MasterPack | null;
  /** הפק״ע שממנה נלקחה אריזת ה־DOT */
  fromWoNo: string;
  request: string;
  state: PackState;
  /** האריזה הוצעה עכשיו לפק״ע ריקה */
  proposed: boolean;
  /** כל נתוני האריזה של הפק״ע (סוג קרטון, יח׳ בקרטון, משטח…) — מוצגים ונערכים בתחנה */
  fields: Record<string, string>;
  /** סוג קרטון / יח׳ בקרטון שונים מאריזת ה־DOT (או של המק״ט) — נעצר עד שמחליטים: לכל ה־DOT / רק לפקע / טעות */
  dotAsk: PackAsk | null;
  /** אין לפקע סוג קרטון ויח׳ בקרטון, ובהיסטוריה של ה־DOT אריזות שונות: ממי להעתיק (מהאחרונה / מהרוב / אחרת) */
  copyAsk: PackCopyAsk | null;
};

/** שדות האריזה שהתחנה מזינה (בקשת לקוח — דרך ההחלטה על סטייה, לא כאן) */
export const PACK_FIELDS = (CENTER_TRAITS.pack ?? []).filter((field) => field.key !== "customerRequest");
const packFields = (t: Traits): Record<string, string> => Object.fromEntries(PACK_FIELDS.map((field) => [field.key, clean(t.pack?.[field.key])]));

type Traits = Record<string, Record<string, unknown>>;
const parse = (raw: string | null): Traits => {
  try {
    return JSON.parse(raw || "{}") as Traits;
  } catch {
    return {};
  }
};
const clean = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ");
export const packOf = (t: Traits): MasterPack => ({
  perCarton: clean(t.pack?.perCarton),
  cartonsPerPallet: clean(t.pack?.cartonsPerPallet),
  marking: clean(t.pack?.marking),
});
const emptyPack = (p: MasterPack) => !p.cartonsPerPallet && !p.marking;
// יח׳ בקרטון (וסוג הקרטון) לפי DOT בלבד — dot-defaults.ts; כאן נבדקים קרטונים במשטח וסימון לפי DOT ונייר
const samePack = (a: MasterPack, b: MasterPack) =>
  a.cartonsPerPallet.replace(/[^\d.]/g, "") === b.cartonsPerPallet.replace(/[^\d.]/g, "") &&
  a.marking.toLowerCase() === b.marking.toLowerCase();
/** אותו נייר: סוג הנייר ומשקלו */
export const paperKey = (t: Traits) => `${clean(t.paper?.material).toLowerCase()}|${clean(t.paper?.gsm).replace(/[^\d.]/g, "")}`;
const paperLabel = (t: Traits) => [clean(t.paper?.material), clean(t.paper?.gsm) ? `${clean(t.paper?.gsm)} גר׳` : ""].filter(Boolean).join(" ");

async function jobRow(sql: Sql, plantId: string, woId: string) {
  return (await sql<{ wo_no: string; order_id: string; item_code: string; center_traits: string | null; spec: string | null }>`
    select w.wo_no, w.order_id, o.item_code, o.center_traits, o.spec from work_orders w join orders o on o.id = w.order_id where w.id = ${woId} and w.plant_id = ${plantId}
  `)[0];
}

/** האריזה של ה־DOT והנייר: מהפק״ע האחרונה (לא זו, לא מאותה הזמנה) שארוזה ושאינה בקשת לקוח */
async function standardFor(sql: Sql, plantId: string, orderId: string, dot: string, paper: string): Promise<{ pack: MasterPack; woNo: string } | null> {
  const key = dotKey(dot);
  const rows = await sql<{ wo_no: string; center_traits: string | null; spec: string | null }>`
    select w.wo_no, o.center_traits, o.spec
    from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and o.id <> ${orderId} and o.center_traits ilike ${`%${dot.replace(/[%_\\]/g, "")}%`}
    order by w.created_at desc
    limit 200
  `;
  for (const r of rows) {
    const t = parse(r.center_traits);
    if (dotKey(jobDot(r.center_traits, r.spec)) !== key || paperKey(t) !== paper) continue;
    if (clean(t.pack?.customerRequest)) continue;
    const pack = packOf(t);
    if (emptyPack(pack)) continue;
    return { pack, woNo: r.wo_no };
  }
  return null;
}

async function writePack(sql: Sql, plantId: string, orderId: string, traits: Traits, pack: MasterPack, request: string | null) {
  const next: Traits = { ...traits, pack: { ...(traits.pack ?? {}), ...pack } };
  if (request !== null) next.pack = { ...next.pack, customerRequest: request };
  await sql`update orders set center_traits = ${JSON.stringify(next)} where id = ${orderId} and plant_id = ${plantId}`;
}

/**
 * בדיקת אריזת המאסטר של פק״ע. propose = למלא אריזה ריקה מאריזת ה־DOT (במסך התחנה, בהדבקה ובאריזה).
 */
export async function packCheck(sql: Sql, plantId: string, woId: string, propose = false): Promise<PackCheck | null> {
  const row = await jobRow(sql, plantId, woId);
  if (!row) return null;
  const t = parse(row.center_traits);
  const dot = jobDot(row.center_traits, row.spec);
  const paper = paperKey(t);
  const current = packOf(t);
  const request = clean(t.pack?.customerRequest);
  const dotAsk = await packAsk(sql, plantId, { dot, itemCode: row.item_code, orderId: row.order_id }, { carton: clean(t.pack?.carton), perCarton: clean(t.pack?.perCarton) });
  const job = { dot, itemCode: row.item_code, orderId: row.order_id };
  const copyAsk = await packCopyAsk(sql, plantId, job, { carton: clean(t.pack?.carton), perCarton: clean(t.pack?.perCarton) });
  const base = { dot, paper: paperLabel(t), current, request, proposed: false, fields: packFields(t), dotAsk, copyAsk };
  if (!dotKey(dot)) return { ...base, standard: null, fromWoNo: "", state: "none" };
  const std = await standardFor(sql, plantId, row.order_id, dot, paper);
  if (!std) return { ...base, standard: null, fromWoNo: "", state: "first" };
  if (emptyPack(current) && propose) {
    // קרטונים במשטח וסימון מאריזת ה־DOT והנייר; יח׳ בקרטון — רק אם עוד חסר (בדרך כלל כבר מאריזת ה־DOT)
    const proposed = { ...std.pack, perCarton: current.perCarton || std.pack.perCarton };
    await writePack(sql, plantId, row.order_id, t, proposed, null);
    return { ...base, current: proposed, standard: std.pack, fromWoNo: std.woNo, state: "match", proposed: true, fields: { ...base.fields, ...proposed } };
  }
  const state: PackState = request ? "request" : samePack(current, std.pack) ? "match" : emptyPack(current) ? "match" : "deviation";
  return { ...base, standard: std.pack, fromWoNo: std.woNo, state };
}

/** שער בהדבקה ובאריזה: סטייה מאריזת ה־DOT בלי בקשת לקוח — נעצר עד שמחליטים */
export async function packGate(sql: Sql, plantId: string, woId: string, centerId: string) {
  if (!(MASTER_PACK_CENTERS as readonly string[]).includes(centerId)) return;
  const check = await packCheck(sql, plantId, woId, true);
  if (check?.dotAsk) {
    const a = check.dotAsk;
    throw new MesError(
      `סוג הקרטון / יח׳ בקרטון (${a.to.carton || "—"} · ${a.to.perCarton || "—"}) שונים מ${a.source === "item" ? `האריזה של המק״ט ${a.itemCode}` : `אריזת ${dotText(a.dot)}`} (${a.from.carton || "—"} · ${a.from.perCarton || "—"}). במסך התחנה בוחרים: לכל ה־DOT, רק לפקע הזו, או טעות`,
    );
  }
  if (check?.state === "deviation") {
    throw new MesError(
      `אריזת המאסטר שונה מהאריזה של ${dotText(check.dot)} (כמו בפק״ע ${check.fromWoNo}). במסך התחנה בוחרים: טעות — חוזרים לאריזת ה־DOT, או בקשת לקוח חדשה לפק״ע הזו`,
    );
  }
}

/** החלטה על סטייה: טעות → אריזת ה־DOT; בקשה חדשה → נרשמת על הפק״ע הזו בלבד */
export const resolvePack = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { woId: str(o.woId, 80), choice: o.choice === "request" ? ("request" as const) : ("mistake" as const), note: str(o.note, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PackCheck>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { partner: true });
      await assertPartnerWo(member, data.woId);
      return withTransaction(async (sql) => {
        const row = await jobRow(sql, member.plantId, data.woId);
        if (!row) throw new MesError("הפקע לא נמצאה");
        const check = await packCheck(sql, member.plantId, data.woId);
        if (!check?.standard) throw new MesError("אין אריזה קודמת ל־DOT והנייר האלה");
        const t = parse(row.center_traits);
        const snap = await captureSnap(member.plantId, data.woId, sql);
        const fmt = (p: MasterPack) => `${p.perCarton || "—"} יח׳ בקרטון · ${p.cartonsPerPallet || "—"} קרטונים במשטח · סימון ${p.marking || "—"}`;
        if (data.choice === "mistake") {
          await writePack(sql, member.plantId, row.order_id, t, check.standard, "");
          await writeMovement(member.plantId, data.woId, member.userId, "trait", `אריזת מאסטר: הסטייה הייתה טעות — חזרה לאריזת ${dotText(check.dot)} (${fmt(check.standard)})`, snap, sql);
        } else {
          const note = data.note || "בקשת לקוח";
          await writePack(sql, member.plantId, row.order_id, t, check.current, note);
          await writeMovement(member.plantId, data.woId, member.userId, "trait", `אריזת מאסטר: בקשת לקוח לפק״ע הזו בלבד — ${fmt(check.current)} · ${note}. ברירת המחדל של ${dotText(check.dot)} לא השתנתה`, snap, sql);
        }
        return (await packCheck(sql, member.plantId, data.woId))!;
      });
    });
  });

export const getPackCheck = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<PackCheck | null>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      return packCheck(await getSql(), member.plantId, woId, true);
    });
  });

/**
 * נתוני אריזה מהתחנה (הדבקה / אריזה): סוג קרטון, יח׳ בקרטון, קרטונים במשטח, סימון, משטח…
 * נשמרים על הפק״ע (כמו במאפייני האריזה) ונרשמים בתנועות. שינוי באריזת המאסטר נבדק מיד מול ה־DOT:
 * סטייה בלי בקשת לקוח עוצרת ושואלת (טעות / בקשה חדשה), כמו תמיד.
 */
export const savePackData = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const raw = o.values && typeof o.values === "object" ? (o.values as Record<string, unknown>) : {};
    const values: Record<string, string> = {};
    for (const field of PACK_FIELDS) if (field.key in raw) values[field.key] = str(raw[field.key], 200);
    const scope = o.scope === "dot" || o.scope === "job" ? (o.scope as PackScope) : null;
    // העתקה מהיסטוריית ה־DOT (שאלת "ממי להעתיק"): ממי — נרשם בתנועה
    return { woId: str(o.woId, 80), values, scope, copyFrom: str(o.copyFrom, 160) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ check: PackCheck | null; ask: PackAsk | null }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      // מחוץ לטרנזקציה: שדות המפעל נקראים בחיבור משלהם, ובתוך הטרנזקציה זה ננעל
      const host = await jobPackHost(await getSql(), member.plantId, data.woId);
      return withTransaction(async (sql) => {
        const row = (await sql<{ order_id: string; wo_no: string; item_code: string; center_traits: string | null; spec: string | null; center_id: string | null; center_seq: number | null }>`
          select w.order_id, w.wo_no, o.item_code, o.center_traits, o.spec,
                 (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) as center_id,
                 (select s.seq from route_steps s where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) as center_seq
          from work_orders w join orders o on o.id = w.order_id
          where w.id = ${data.woId} and w.plant_id = ${member.plantId}
        `)[0];
        if (!row) throw new MesError("הפקע לא נמצאה");
        const center = row.center_id ?? "";
        const atPacking = (MASTER_PACK_CENTERS as readonly string[]).includes(center) || (row.center_seq !== null && host.seq === Number(row.center_seq));
        if (member.role !== "manager" && (!atPacking || !member.machines.some((m) => m.centerId === center))) {
          throw new MesError("נתוני אריזה מזינים בתחנת ההדבקה או האריזה, כשהפקע אצלה");
        }
        const t = parse(row.center_traits);
        const before = packFields(t);
        const changes = PACK_FIELDS.filter((field) => field.key in data.values && (data.values[field.key] ?? "").trim() !== before[field.key]);
        if (!changes.length && !data.scope) return { check: await packCheck(sql, member.plantId, data.woId), ask: null };
        // סוג קרטון ויח׳ בקרטון — אחד לכל DOT: שינוי מול ברירת המחדל שואל (לכל ה־DOT / רק לפקע הזו)
        const job = { dot: jobDot(row.center_traits, row.spec), itemCode: row.item_code, orderId: row.order_id, woNo: row.wo_no };
        // נתוני המשטח (קרטונים בקומה, קומות, סוג משטח…) — של המבלט, אלא אם נשמרו למק״ט (בעלים 16.11): רק מה ששונה עכשיו
        const layout = Object.fromEntries(changes.filter((field) => (DIE_PACK_KEYS as readonly string[]).includes(field.key) && clean(data.values[field.key])).map((field) => [field.key, clean(data.values[field.key])]));
        const touched = Boolean(data.scope) || Object.keys(layout).length > 0 || changes.some((field) => field.key === "carton" || field.key === "perCarton");
        const nextPack = { carton: clean(data.values.carton ?? before.carton), perCarton: clean(data.values.perCarton ?? before.perCarton), layout };
        if (touched && !data.scope) {
          const ask = await packAsk(sql, member.plantId, job, nextPack);
          if (ask) return { check: null, ask };
        }
        const snap = await captureSnap(member.plantId, data.woId, sql);
        const scopeNote = touched ? await applyPack(sql, member.plantId, job, nextPack, data.scope) : "";
        const pack: Record<string, unknown> = { ...(t.pack ?? {}) };
        for (const field of changes) pack[field.key] = (data.values[field.key] ?? "").trim();
        const next: Traits = { ...t, pack };
        const spec = applyTraits(parseSpec(row.spec ?? ""), "pack", Object.fromEntries(PACK_FIELDS.map((field) => [field.key, clean(pack[field.key])])));
        await sql`update orders set center_traits = ${JSON.stringify(next)}, spec = ${JSON.stringify(spec)} where id = ${row.order_id}`;
        const where = atPacking ? centerName(center) : "ניהול";
        const summary = (changes.length ? changes : PACK_FIELDS.filter((field) => field.key === "carton" || field.key === "perCarton")).map((field) => `${field.label}: ${before[field.key] || "—"} → ${(data.values[field.key] ?? before[field.key] ?? "").trim() || "—"}`).join(" · ");
        const copied = data.copyFrom ? ` · הועתק ${data.copyFrom} (היסטוריית ${dotText(job.dot)} לא השתנתה)` : "";
        await writeMovement(member.plantId, data.woId, member.userId, "trait", `נתוני אריזה (${where}): ${summary}${copied}${scopeNote}`, snap, sql);
        return { check: await packCheck(sql, member.plantId, data.woId), ask: null };
      });
    });
  });
