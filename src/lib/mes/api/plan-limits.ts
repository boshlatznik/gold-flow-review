import { bypassScope } from "@/lib/db-scope";
/**
 * מנוי ומכסות (הבעלים 8.12.2026): טעינת המצב של מפעל מהמסד, החסימות בשלוש הפעולות שברשימה (rules/subscription.ts), וכלל "בעל הפלטפורמה".
 *
 * • assertPlanAllows(plantId, action): נקרא בתחילת createOrder, createPurchaseOrder (מסך ההזמנה), advanceOrder, הוספת שורות ב־updateOpenedOrder ו־createOperator. מפעל פנימי / ניסיון — לא נחסם.
 * • בעל הפלטפורמה: בעלים (תפקיד owner) של מפעל הבית — אות הזהב, המפעל הרגיל הראשון. לא בעלים של שום מפעל אחר, ולא מנהל אחר במפעל הבית.
 * • plants.edition (מיגרציה 0343, בונה A) נקראת בלי להניח שהיא קיימת: to_jsonb(p)->>'edition'. חסרה = 'internal'.
 */
import { getSql, type Sql } from "@/lib/db";
import { homePlantId, MesError, type Member } from "./core";
import { hasRole } from "@/lib/mes/rules/roles";
import { DEFAULT_PILOT_DAYS, judge, refusal, type PlanAction, type SubRow, type SubState, type SubStatus } from "@/lib/mes/rules/subscription";

/** מפעל הבית (אות הזהב): one definition, in core.ts (release-1209: main and #465 each extracted the same function) */
export { homePlantId } from "./core";

export function isPlatformRole(member: Member): boolean {
  return member.role === "manager" && hasRole(member, "owner") && !member.trial && !member.partnerId;
}

/** בעל הפלטפורמה: owner של מפעל הבית. אחרת — סירוב */
export async function requirePlatformOwner(member: Member): Promise<void> {
  if (!isPlatformRole(member) || member.plantId !== (await homePlantId())) throw new MesError("מסך הפלטפורמה — לבעל הפלטפורמה בלבד · Platform owner only");
  // בעל הפלטפורמה: שאר הבקשה קוראת בין מפעלים (lib/db-scope.ts — בלי RLS)
  bypassScope();
}

export type PlantPlanState = SubState & { plantId: string; edition: string; packageId: string; packageName: string; priceNote: string };

/** כמה משתמשים נספרים: חברים במפעל, בלי משתמשי ספק חיצוני (UNKNOWN-25 — מה נספר — פתוחה אצל הבעלים) */
export async function countUsers(sql: Sql, plantId: string): Promise<number> {
  const r = await sql<{ n: number }>`select count(*)::int as n from members where plant_id = ${plantId} and partner_id = ''`;
  return Number(r[0]?.n ?? 0);
}

export async function loadPlanState(plantId: string, now = new Date(), sqlIn?: Sql): Promise<PlantPlanState> {
  const sql = sqlIn ?? (await getSql());
  const plant = (await sql<{ edition: string | null; created_at: string | Date }>`
    select to_jsonb(p)->>'edition' as edition, p.created_at from plants p where p.id = ${plantId}
  `)[0];
  if (!plant) throw new MesError("המפעל לא נמצא");
  const isTrial = Number((await sql<{ n: number }>`select count(*)::int as n from trial_plants where plant_id = ${plantId}`)[0]?.n ?? 0) > 0;
  const subRow = (await sql<{ package_id: string | null; status: SubStatus; pilot_ends_at: string | Date | null }>`
    select package_id, status, pilot_ends_at from plant_subscriptions where plant_id = ${plantId}
  `)[0];
  const row: SubRow = subRow ? { packageId: subRow.package_id, status: subRow.status, pilotEndsAt: subRow.pilot_ends_at ? new Date(subRow.pilot_ends_at) : null } : null;
  const pilotDays = Number((await sql<{ pilot_days: number }>`select pilot_days from billing_settings where id = 1`)[0]?.pilot_days) || DEFAULT_PILOT_DAYS;
  // בלי חבילה שנבחרה (פיילוט) — החבילה הקטנה והפעילה ביותר
  type Pkg = { id: string; name: string; max_users: number | null; price_note: string };
  const pkg: Pkg | undefined = row?.packageId
    ? (await sql<Pkg>`select id, name, max_users, price_note from plan_packages where id = ${row.packageId}`)[0]
    : (await sql<Pkg>`select id, name, max_users, price_note from plan_packages where active = true order by sort, id limit 1`)[0];
  const used = await countUsers(sql, plantId);
  const state = judge({ edition: plant.edition, isTrial, row, plantCreatedAt: new Date(plant.created_at), pilotDays, maxUsers: pkg ? (pkg.max_users === null ? null : Number(pkg.max_users)) : null, used, now });
  return { ...state, plantId, edition: plant.edition && plant.edition.trim() ? plant.edition.trim() : "internal", packageId: pkg?.id ?? "", packageName: pkg?.name ?? "", priceNote: pkg?.price_note ?? "" };
}

/** חוסם את הפעולה אם המפעל בקריאה בלבד או מלא. פנימי / ניסיון — כלום */
export async function assertPlanAllows(plantId: string, action: PlanAction, sql?: Sql): Promise<void> {
  const state = await loadPlanState(plantId, new Date(), sql);
  const no = refusal(state, action);
  if (no) throw new MesError(no);
}
