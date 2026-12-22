/**
 * ההזמנה של היום והדוח החודשי, כמו שהבוט מקבל אותם (GET /api/meals-bot/order, /month) ואוטומציית הארוחות (server/automation.server.ts).
 * מקום אחד לחישוב, כדי ששני הצרכנים יראו בדיוק אותו דבר.
 */
import type { Sql } from "@/lib/db";
import { fileDate, israelInstant } from "@/lib/mes/rules/dates";
import { countItems, kitchenNote, lastMealDay, mealDaysOf, mealsOpen, monthCsv, needsHebrew, orderCsv, orderLabel, restaurantText } from "@/modules/meals/rules/meals";
import { lateLines, loadCutoff, loadMenu, monthData, toOrder, type OrderDb } from "@/modules/meals/api";

export async function sentAt(sql: Sql, plantId: string, kind: string, ref: string): Promise<string> {
  const r = (await sql<{ sent_at: string | Date }>`select sent_at from meal_bot_sent where plant_id = ${plantId} and kind = ${kind} and ref = ${ref}`)[0];
  return r ? new Date(r.sent_at).toISOString() : "";
}

export const orderFileName = (day: string, ext: "csv" | "pdf") => `הזמנת-צהריים-${fileDate(day).replace(/\./g, "-")}.${ext}`;

export async function orderRows(sql: Sql, plantId: string, day: string) {
  return sql<OrderDb>`
    select o.user_id, coalesce(m.display_name, o.user_name) as user_name, o.items, o.note, o.note_he, o.approved_by, o.updated_at
    from meal_orders o left join members m on m.user_id = o.user_id and m.plant_id = o.plant_id
    where o.plant_id = ${plantId} and o.day = ${day}::date and not o.late order by 2
  `;
}

export async function orderView(sql: Sql, plantId: string, plantName: string, day: string, today: string) {
  const [cutoff, menu, rows, late] = await Promise.all([loadCutoff(sql, plantId), loadMenu(sql, plantId, day), orderRows(sql, plantId, day), lateLines(sql, plantId, day)]);
  const orders = rows.map(toOrder);
  const ready = day < today || (day === today && !mealsOpen(cutoff));
  return {
    day,
    ready,
    readyAt: israelInstant(day, cutoff).toISOString(),
    /** סך הארוחות של היום, כולל מה שנוסף אחרי סגירה */
    total: orders.length + late.length,
    /** מה שיוצא למסעדה (בלי הנוספות אחרי סגירה): ההזמנה, תמונת המצב, דמי המשלוח והפקס נקבעים לפי זה */
    sendTotal: orders.length,
    /** ארוחות שנוספו אחרי סגירה: רשומה בלבד, לא בטקסט / CSV / PDF למסעדה */
    late: late.map((l) => ({ name: l.name, note: l.note, addedBy: l.addedBy, addedAt: l.addedAt })),
    counts: countItems(orders, menu),
    byWorker: orders.map((o) => ({ name: orderLabel(o), items: o.items.map((i) => i.name), note: kitchenNote(o) })),
    /** הערות שנכתבו בשפה אחרת ועוד לא תורגמו לעברית */
    notesToTranslate: orders.filter((o) => needsHebrew(o.note) && !o.noteHe).map((o) => ({ id: o.userId, name: o.name, note: o.note })),
    text: restaurantText(plantName, day, orders, menu),
    csv: orderCsv(orders, menu),
    fileName: orderFileName(day, "csv"),
    pdfFileName: orderFileName(day, "pdf"),
    sentAt: await sentAt(sql, plantId, "order", day),
  };
}

/** ה־PDF למסעדה של יום, כמו ב־GET /api/meals-bot/order.pdf */
export async function orderPdf(sql: Sql, plantId: string, plantName: string, day: string): Promise<Uint8Array> {
  const [menu, rows] = await Promise.all([loadMenu(sql, plantId, day), orderRows(sql, plantId, day)]);
  const { restaurantPdf } = await import("@/modules/meals/server/pdf.server");
  return restaurantPdf({ plantName, day, orders: rows.map(toOrder), menu });
}

/**
 * הדוח החודשי. דמי המשלוח (מפרט האוטומציה 7.10): כמה ימים נגבו 10 ₪ והסכום — שורה בסוף הקובץ ובגוף המייל.
 * בלי ימי משלוח בחודש (לפני האוטומציה) — אין שורה, והדוח כמו קודם.
 */
export async function monthView(sql: Sql, plantId: string, plantName: string, month: string, today: string) {
  const rows = await monthData(sql, plantId, month);
  const last = lastMealDay(month);
  const [y, m] = month.split("-");
  const total = rows.reduce((n, r) => n + r.days.length, 0);
  const perDate = [...new Set([...mealDaysOf(month), ...rows.flatMap((r) => r.days)])].sort().map((d) => ({ date: d, count: rows.filter((r) => r.days.includes(d)).length }));
  const fee = (
    await sql<{ days: number; nis: number }>`
      select count(*) filter (where fee_nis > 0)::int as days, coalesce(sum(fee_nis), 0)::int as nis from meal_delivery_fees
      where plant_id = ${plantId} and to_char(day, 'YYYY-MM') = ${month}
    `
  )[0] ?? { days: 0, nis: 0 };
  const feeLine = fee.days ? `דמי משלוח: ${fee.days} ימים × 10 ₪ = ${fee.nis} ₪` : "";
  const csv = monthCsv(rows, month, fee);
  return {
    month,
    lastWorkday: last,
    isLastWorkday: today === last,
    workers: rows.length,
    totalMeals: total,
    rows: rows.map((r) => ({ name: r.name, days: r.days.length, dates: r.days })),
    perDate,
    deliveryFeeDays: fee.days,
    deliveryFeeTotal: fee.nis,
    csv,
    fileName: `ארוחות-${m}-${y}.csv`,
    subject: `דוח ארוחות צהריים ${m}/${y} · ${plantName}`,
    body: [`מצורף דוח ארוחות הצהריים לחודש ${m}/${y}.`, `${rows.length} עובדים הזמינו, סה״כ ${total} ארוחות.`, ...(feeLine ? [feeLine] : []), "", ...rows.map((r) => `${r.name}: ${r.days.length}`), "", "מצורפים שני קובצי PDF: להנהלת חשבונות ולמסעדה (לפי ימים)."].join("\n"),
    sentAt: await sentAt(sql, plantId, "month", month),
  };
}

/**
 * הדוח החודשי כשני קובצי PDF למייל של סוף החודש (הבעלים 30.11.2026: "שני הדוחות האלה זה הפורמט לשליחה בסוף כל חודש"):
 * להנהלת חשבונות ולמסעדה (לפי ימים, הבעלים 1.12.2026). המערכת — הזמנות מ־meal_orders; תחילת החודש הידנית — meal_manual_counts (רק מה שיובא בניהול → ארוחות);
 * דמי משלוח — meal_delivery_fees. החישוב ב־rules/month-report.ts, הציור ב־server/month-pdf.server.ts.
 */
export async function monthReportOf(sql: Sql, plantId: string, plantName: string, month: string) {
  const [system, manual, fees] = await Promise.all([
    monthData(sql, plantId, month),
    sql<{ name: string; meals: number; from_day: string; to_day: string }>`
      select name, meals, from_day::text as from_day, to_day::text as to_day from meal_manual_counts where plant_id = ${plantId} and month = ${month}
    `,
    sql<{ day: string; fee_nis: number }>`select day::text as day, fee_nis from meal_delivery_fees where plant_id = ${plantId} and to_char(day, 'YYYY-MM') = ${month}`,
  ]);
  const { buildMonthReport } = await import("@/modules/meals/rules/month-report");
  return buildMonthReport({
    month,
    plantName,
    system: system.flatMap((r) => r.days.map((day) => ({ name: r.name, day }))),
    manual: manual.map((r) => ({ name: r.name, meals: Number(r.meals), from: r.from_day, to: r.to_day })),
    fees: fees.map((f) => ({ day: f.day, fee: Number(f.fee_nis) })),
  });
}

export async function monthPdfs(sql: Sql, plantId: string, plantName: string, month: string): Promise<{ filename: string; content: Buffer; contentType: string }[]> {
  return monthPdfsOf(await monthReportOf(sql, plantId, plantName, month));
}

/** מה שהבדיקה הקבועה משווה אליו (checkMonthComplete): ספירה ישירה מהמסד, מיום העבודה האחרון עד סוף החודש */
export async function monthTail(sql: Sql, plantId: string, month: string) {
  const from = lastMealDay(month) || `${month}-01`;
  const [orders, fees, sent] = await Promise.all([
    sql<{ day: string; n: number }>`select day::text as day, count(*)::int as n from meal_orders where plant_id = ${plantId} and day >= ${from}::date and to_char(day, 'YYYY-MM') = ${month} group by day`,
    sql<{ day: string; fee_nis: number }>`select day::text as day, fee_nis from meal_delivery_fees where plant_id = ${plantId} and day >= ${from}::date and to_char(day, 'YYYY-MM') = ${month}`,
    sql<{ ref: string }>`select ref from meal_bot_sent where plant_id = ${plantId} and kind = 'order' and ref >= ${from} and ref like ${month + "-%"}`,
  ]);
  return {
    lastWorkday: lastMealDay(month),
    orders: Object.fromEntries(orders.map((r) => [r.day, Number(r.n)])),
    fees: Object.fromEntries(fees.map((r) => [r.day, Number(r.fee_nis)])),
    orderSent: Object.fromEntries(sent.map((r) => [r.ref, true])),
  };
}

export async function monthPdfsOf(report: Awaited<ReturnType<typeof monthReportOf>>): Promise<{ filename: string; content: Buffer; contentType: string }[]> {
  const month = report.month;
  const { accountingSpec, byDaySpec } = await import("@/modules/meals/rules/month-report");
  const { monthReportPdf } = await import("@/modules/meals/server/month-pdf.server");
  const [y, m] = month.split("-");
  return [
    { filename: `ארוחות-${m}-${y}-הנהלת-חשבונות.pdf`, content: Buffer.from(await monthReportPdf(accountingSpec(report))), contentType: "application/pdf" },
    // למסעדה: דוח לפי ימים (הבעלים 1.12.2026), ימי המערכת בלבד; ספירה ידנית — שורת מידע אחת ובסה״כ
    { filename: `ארוחות-${m}-${y}-מסעדה-לפי-ימים.pdf`, content: Buffer.from(await monthReportPdf(byDaySpec(report))), contentType: "application/pdf" },
  ];
}
