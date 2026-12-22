/**
 * שאלות המבלט בתחנת השטאנץ (ובמאפייני השטאנץ), עד שהן נפתרות ל־DOT:
 *
 * • מידה סכין — למבלט אין מידה, ובפקעות עם ה־DOT יש ערכים שונים: שואלים בתחנה. התשובה נשמרת על המבלט וחלה
 *   על כל הפקעות עם ה־DOT (כמו במחסן המבלטים), והשאלה נסגרת.
 * • מיקום — בסיום השטאנץ: למבלט אין מיקום, או שהוא רשום ביותר ממקום אחד (גם מערכת הפירוק): שואלים איפה הוא.
 *   "אחר כך" מסיים בלי לענות — והשאלה חוזרת בסיום הבא עם ה־DOT, עד שנקבע מקום.
 *
 * • מיקום חובה (בעלים 10.11): בלי מיקום אין סיום שטאנץ, משטח מהשטאנץ, ואין מעבר מהתחנה האחרונה לממתין למשלוח (diePlaceGate). "אחר כך" נשאר רק לשאלה על כמה מקומות.
 *
 * עונים: עובד עם מכונה בשטאנץ, או מנהל ייצור (בעלים — תמיד). על המיקום גם עובד עם מכונה בתחנה שהפקע נמצאת בה.
 * לא עושה: אריזה (שאלת "ממי להעתיק" — dot-defaults.ts / master-pack.ts).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { MesError, obj, requireMember, requireRole, settle, str, type Member } from "./core";
import type { Result } from "./core";
import { captureSnap, writeMovement } from "./movements";
import { dotKey } from "@/lib/mes/rules/dies";
import type { LocPlace } from "@/lib/mes/rules/die-locations";
import { dieCenters, isDieCenter, jobDot, logDie, parseQuestion } from "./dies";
import { builtinKind } from "@/lib/mes/catalog";
import { stageKinds } from "@/lib/mes/plant-stages";
import { syncDieTraits } from "./die-locations";
import { dieRecordFor } from "./die-fill";
import { dotKnifeAsk, setDotKnife, type KnifeQuestion } from "./dot-defaults";
import { dotText } from "@/lib/mes/rules/dies";

export type KnifeAsk = { dot: string; options: KnifeQuestion };
/** missing — אין מיקום בכלל; die / strip — המקומות שבהם המבלט / מערכת הפירוק רשומים (יותר ממקום אחד) */
export type LocationAsk = { dot: string; location: string; stripLocation: string; missing: boolean; die: LocPlace[]; strip: LocPlace[]; places: string[] };
export type DieAsks = { knife: KnifeAsk | null; location: LocationAsk | null };

const clean = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ");

async function jobOf(sql: Sql, plantId: string, woId: string) {
  const row = (await sql<{ order_id: string; center_traits: string | null; spec: string | null }>`
    select w.order_id, o.center_traits, o.spec from work_orders w join orders o on o.id = w.order_id where w.id = ${woId} and w.plant_id = ${plantId}
  `)[0];
  if (!row) throw new MesError("הפקע לא נמצאה");
  return { ...row, dot: jobDot(row.center_traits, row.spec) };
}

export async function locationAsk(sql: Sql, plantId: string, dot: string): Promise<LocationAsk | null> {
  const key = dotKey(dot);
  if (!key) return null;
  const rec = (await sql<{ status: string; location: string; strip_location: string; location_question: string | null }>`
    select status, location, strip_location, location_question from dies where plant_id = ${plantId} and dot_key = ${key}
  `)[0];
  if (rec?.status === "scrapped") return null;
  const q = parseQuestion(rec?.location_question ?? null) ?? { die: [], strip: [] };
  // אותו מבלט בכתיב אחר (MY171593 ↔ 171593): המיקום שלו תקף גם כאן
  const location = clean(rec?.location) || clean((await dieRecordFor(sql, plantId, key))?.location);
  if (location && !q.die.length && !q.strip.length) return null;
  // מקומות קיימים במחסן — להשלמה בהקלדה (מדף / ארון)
  const places = (await sql<{ location: string }>`
    select location from dies where plant_id = ${plantId} and location <> '' group by location order by count(*) desc, location limit 300
  `).map((r) => r.location);
  return { dot, location, stripLocation: clean(rec?.strip_location), missing: !location, die: q.die, strip: q.strip, places };
}

/** השאלות הפתוחות של המבלט של הפקע */
export async function jobDieAsks(sql: Sql, plantId: string, woId: string): Promise<DieAsks> {
  const { dot } = await jobOf(sql, plantId, woId);
  if (!dotKey(dot)) return { knife: null, location: null };
  const options = await dotKnifeAsk(sql, plantId, dot);
  return { knife: options ? { dot, options } : null, location: await locationAsk(sql, plantId, dot) };
}

/**
 * יש שטאנץ במסלול הפקע (בוצע או עוד לא), או שהיא משטח / בן של גיליון — השטאנץ אולי היה בפקע שממנה יצאה.
 * אותו כלל כמו ה־DOT בתור (station.ts, die_route; בעלים 17.11, 1003445)
 */
export async function routeHasDie(sql: Sql, plantId: string, woId: string): Promise<boolean> {
  const dieIds = await dieCenters(sql, plantId);
  const row = (await sql<{ yes: boolean }>`
    select (exists (select 1 from route_steps x where x.work_order_id = ${woId} and x.center_id = any(${dieIds}))
         or exists (select 1 from pallets p where p.dest_wo_id = ${woId})
         or exists (select 1 from wo_parts p where p.child_wo_id = ${woId})) as yes
  `)[0];
  return Boolean(row?.yes);
}

/**
 * בלי מיקום למבלט לא ממשיכים (בעלים 10.11: "גם בסיום השטאנץ וגם בהעברה מתחנה אחרונה לממתין למשלוח חייבים להכניס מיקום למבלט").
 * פקע בלי DOT או מבלט שנזרק עוברים. כמה מקומות רשומים זו שאלה אחרת: לא חוסמת.
 */
export async function diePlaceGate(sql: Sql, plantId: string, woId: string, centerId: string, nextCenter: string | undefined) {
  // יוצאים מהשטאנץ, או מהתחנה האחרונה למשלוח (הבאה: ממתין למשלוח) — לפי סוג התחנה, לא המזהה
  const kinds = await stageKinds(plantId, sql);
  const kindOf = (id: string) => kinds.get(id) ?? builtinKind(id);
  const leavesDie = kindOf(centerId) === "die";
  if (!leavesDie && (kindOf(centerId) === "ship" || (nextCenter && kindOf(nextCenter) !== "ship"))) return;
  // פקע בלי שטאנץ במסלול: אין מבלט לשמור (בעלים 18.11, 1003445: "לפקע זו אין שטאנץ! מבלט לא רלוונטי, ובטח לא בתחנת ההדפסה!
  // לאחר ביצוע עבודת השטאנץ זה רלוונטי") — גם כשבפרטים כתוב מספר שנראה כמו DOT
  if (!(await routeHasDie(sql, plantId, woId))) return;
  const { dot } = await jobOf(sql, plantId, woId);
  if (!dotKey(dot)) return;
  const ask = await locationAsk(sql, plantId, dot);
  if (ask?.missing) throw new MesError(`קודם רושמים איפה נשמר המבלט ${dotText(dot)}`);
}

async function assertDieHand(member: Member) {
  if (member.role === "manager") return requireRole(member, "production");
  const dieIds = await dieCenters(await getSql(), member.plantId);
  if (!member.machines.some((m) => dieIds.includes(m.centerId))) throw new MesError("על המבלט עונים בתחנת השטאנץ");
}

export const getDieAsks = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<DieAsks>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      return jobDieAsks(await getSql(), member.plantId, woId);
    });
  });

/** מידה סכין מהתחנה: נשמרת על המבלט וחלה על כל הפקעות עם ה־DOT; נרשמת בתנועות הפקע ובהיסטוריית המבלט */
export const answerDieKnife = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { woId: str(o.woId, 80), value: str(o.value, 60) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ jobs: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      await assertDieHand(member);
      const value = clean(data.value);
      if (!value) throw new MesError("בחרו או כתבו מידה סכין");
      return withTransaction(async (sql) => {
        const job = await jobOf(sql, member.plantId, data.woId);
        if (!dotKey(job.dot)) throw new MesError("לפקע אין DOT");
        const before = await dotKnifeAsk(sql, member.plantId, job.dot);
        const snap = await captureSnap(member.plantId, data.woId, sql);
        const jobs = await setDotKnife(sql, member.plantId, job.dot, value);
        const was = before?.length ? ` (בפקעות היו: ${before.map((o) => o.value).join(" / ")})` : "";
        const note = `מידה סכין ל־${dotText(job.dot)} נקבעה בתחנה: ${value}${was}${jobs ? ` · עודכנה ב־${jobs} פקעות עם ה־DOT` : ""}`;
        await writeMovement(member.plantId, data.woId, member.userId, "trait", note, snap, sql);
        const die = (await sql<{ id: string }>`select id from dies where plant_id = ${member.plantId} and dot_key = ${dotKey(job.dot)}`)[0];
        if (die) await logDie(sql, member.plantId, die.id, "edit", note, member.userId);
        return { jobs };
      });
    });
  });

/** מיקום המבלט (ו/או מערכת הפירוק) מהתחנה, בסיום השטאנץ: המקום נקבע, השאלה נסגרת, ונכתב בכל הפקעות עם ה־DOT */
export const answerDieLocationAtStation = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { woId: str(o.woId, 80), place: str(o.place, 120), stripPlace: str(o.stripPlace, 120) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ jobs: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const center = (await (await getSql())<{ center_id: string }>`
        select s.center_id from route_steps s join work_orders w on w.id = s.work_order_id where s.work_order_id = ${data.woId} and w.plant_id = ${member.plantId} and s.status = 'active' order by s.seq limit 1
      `)[0]?.center_id ?? "";
      // על המיקום עונה גם מי שעובד בתחנה שממנה הפקע יוצאת למשלוח
      if (member.role === "manager" || !member.machines.some((m) => m.centerId === center)) await assertDieHand(member);
      const place = clean(data.place);
      const stripPlace = clean(data.stripPlace);
      if (!place && !stripPlace) throw new MesError("בחרו או כתבו מקום");
      return withTransaction(async (sql) => {
        const job = await jobOf(sql, member.plantId, data.woId);
        const key = dotKey(job.dot);
        if (!key) throw new MesError("לפקע אין DOT");
        await sql`insert into dies (id, plant_id, dot, dot_key) values (${crypto.randomUUID()}, ${member.plantId}, ${job.dot}, ${key}) on conflict (plant_id, dot_key) do nothing`;
        const die = (await sql<{ id: string; location_question: string | null }>`
          select id, location_question from dies where plant_id = ${member.plantId} and dot_key = ${key}
        `)[0]!;
        const q = parseQuestion(die.location_question) ?? { die: [], strip: [] };
        const rest = { die: place ? [] : q.die, strip: stripPlace ? [] : q.strip };
        const next = rest.die.length || rest.strip.length ? JSON.stringify(rest) : null;
        if (place) await sql`update dies set location = ${place}, location_question = ${next}, updated_at = now() where id = ${die.id}`;
        if (stripPlace) await sql`update dies set strip_location = ${stripPlace}, strip = 'כן', location_question = ${next}, updated_at = now() where id = ${die.id}`;
        const woNo = (await sql<{ wo_no: string }>`select wo_no from work_orders where id = ${data.woId} and plant_id = ${member.plantId}`)[0]?.wo_no ?? "";
        const what = [place ? `מיקום המבלט: ${place}` : "", stripPlace ? `מיקום מערכת הפירוק: ${stripPlace}` : ""].filter(Boolean).join(" · ");
        await logDie(sql, member.plantId, die.id, "location", `${what} (${center && !(await isDieCenter(sql, member.plantId, center)) ? "לפני משלוח" : "בסיום שטאנץ"}, פקע ${woNo})`, member.userId);
        const jobs = await syncDieTraits(sql, member.plantId, [{ key, diePlace: place || undefined, stripPlace: stripPlace || undefined, strip: Boolean(stripPlace) }]);
        return { jobs };
      });
    });
  });
