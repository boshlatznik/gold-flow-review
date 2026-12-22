/**
 * בוט הוואטסאפ של הארוחות (בעלים 11.11.2026; ההוראות לבוט: docs/meals-bot.md).
 * הבוט פונה ל־/api/meals-bot/<פעולה> עם "Authorization: Bearer gfm_…" (המפתח נוצר בניהול → ארוחות; נשמר רק ה־sha256):
 *   GET  status → היום, האם יום הזמנה, שעת הסגירה, מתי ההזמנה מוכנה, האם התפריט כבר עודכן היום
 *   POST menu   → התפריט שתומלל מהתמונה ({ day, categories: [{ name, pick, items }] }) מחליף את התפריט
 *   GET  order  → ההזמנה המרוכזת של היום (או ?day=): ready אחרי שעת הסגירה, טקסט לקבוצה ו־CSV
 *   GET  month  → הדוח החודשי (?month=, ברירת מחדל החודש הנוכחי): isLastWorkday, טבלה עם ספירה לפי תאריכים, נושא וגוף למייל
 *   GET  menu   → התפריט הנוכחי עם מזהים ותרגומים, ומה עוד לא תורגם (untranslated)
 *   POST names  → תרגומים לשמות שבתפריט הקיים, לפי מזהה ({ names: [{ id, en, th, hi }] }) — גם אחרי שעת הסגירה
 *   POST notes  → תרגום לעברית של הערות עובדים בשפה אחרת ({ day?, notes: [{ id, he }] }), לפני שההזמנה יוצאת למסעדה
 *   GET  order.pdf → אותה הזמנה כקובץ PDF למסעדה: תאריך למעלה וטבלה לפי עובד (?day=)
 *   POST fax    → הזמנת היום גם בפקס למסעדה, דרך סוכן ההדפסה ו"משרד ב" ({ date?, resend?, corrected?, dryRun? }). פעם ביום, אלא אם resend
 *   GET  fax    → מצב הפקס (?date=): enabled, agentOnline (gold-server מחובר), status, attempts, error, log
 *   POST sent   → הבוט מדווח ששלח ({ kind: "order", ref: יום } / { kind: "month", ref: חודש }) — כדי לא לשלוח פעמיים
 * כל תשובה JSON עם ok. שגיאה: { ok: false, error } באנגלית, כדי שהבוט יבין ויתקן.
 *
 * לא עושה: לא שולח לוואטסאפ ולא שולח מייל — את זה עושה הבוט.
 */
import { plantHasModule } from "@/lib/mes/api/core";
import { getSql } from "@/lib/db";
import { hashToken } from "@/lib/mes/print-agent";
import { israelInstant, israelYmd } from "@/lib/mes/rules/dates";
import { cleanNames, namesMissing, cutoffText, isMealDay, lastMealDay, mealsOpen, monthRange, parseBotMenu } from "@/modules/meals/rules/meals";
import { loadCutoff, loadMenu, loadStamp, writeMenu } from "@/modules/meals/api";
import { monthView, orderFileName, orderPdf, orderView, sentAt } from "@/modules/meals/server/views.server";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}
const bad = (error: string, status = 400) => json({ ok: false, error }, status);

async function plantOf(request: Request): Promise<{ plantId: string; plantName: string } | null> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!/^gfm_[0-9a-f]{48}$/.test(token)) return null;
  const sql = await getSql();
  const row = (
    await sql<{ plant_id: string; name: string }>`
      select s.plant_id, p.name from meal_settings s join plants p on p.id = s.plant_id where s.bot_key_hash = ${await hashToken(token)}
    `
  )[0];
  if (!row) return null;
  await sql`update meal_settings set bot_seen_at = now() where plant_id = ${row.plant_id}`;
  return { plantId: row.plant_id, plantName: row.name };
}

export async function handleMealsBot(request: Request, action: string): Promise<Response> {
  const plant = await plantOf(request);
  if (!plant) return bad("unauthorized: missing or revoked key", 401);
  const { plantId, plantName } = plant;
  // המודול כבוי במפעל (src/modules/registry.ts): הבוט לא עובד, גם עם מפתח תקף
  if (!(await plantHasModule(plantId, "meals"))) return bad("module off: lunch orders are not enabled for this plant", 403);
  const sql = await getSql();
  const url = new URL(request.url);
  const today = israelYmd();
  const method = request.method.toUpperCase();

  if (action === "status" && method === "GET") {
    const [cutoff, stamp] = await Promise.all([loadCutoff(sql, plantId), loadStamp(sql, plantId)]);
    const mealDay = isMealDay(today);
    return json({
      ok: true,
      plant: plantName,
      today,
      mealDay,
      cutoff: cutoffText(cutoff),
      open: mealsOpen(cutoff),
      /** מתי ההזמנה של היום מוכנה לשליחה למסעדה (ISO) */
      orderReadyAt: mealDay ? israelInstant(today, cutoff).toISOString() : "",
      menuUpdatedToday: stamp.menuDay === today,
      /** כמה שמות בתפריט עוד בלי תרגום מלא (העובד רואה אותם בעברית) */
      menuUntranslated: (await loadMenu(sql, plantId, today)).flatMap((c) => [c, ...c.items]).filter((x) => namesMissing(x.names)).length,
      menuSource: stamp.menuSource,
      monthLastWorkday: lastMealDay(today.slice(0, 7)),
    });
  }

  if (action === "menu" && method === "POST") {
    const body = await request.json().catch(() => null);
    const parsed = parseBotMenu(body);
    if (!parsed.ok) return bad(parsed.error);
    const day = parsed.day || today;
    if (day < today) return bad(`day ${day} is in the past`);
    const cutoff = await loadCutoff(sql, plantId);
    // תפריט למחר נכנס רק אחרי שההזמנות של היום נסגרו, כדי שעובד שמזמין עכשיו לא יראה תפריט של יום אחר
    if (day > today && mealsOpen(cutoff)) return bad(`today's orders are still open until ${cutoffText(cutoff)}; send the menu for ${day} after that`, 409);
    if (day === today && isMealDay(today) && !mealsOpen(cutoff)) return bad(`today's orders closed at ${cutoffText(cutoff)}; the menu was not changed`, 409);
    await writeMenu(plantId, parsed.menu, "bot", day);
    const items = parsed.menu.reduce((n, c) => n + c.items.length, 0);
    const saved = await loadMenu(sql, plantId, day);
    const untranslated = saved.flatMap((c) => [c, ...c.items]).filter((x) => namesMissing(x.names)).map((x) => x.name);
    return json({
      ok: true,
      day,
      categories: saved.length,
      items,
      menu: saved.map((c) => ({ he: c.name, ...c.names, pick: c.maxPicks, items: c.items.map((i) => ({ he: i.name, ...i.names })) })),
      /** שמות שאין להם עדיין תרגום לכל השפות (העובד רואה אותם בעברית) */
      untranslated,
    });
  }

  if (action === "menu" && method === "GET") {
    const menu = await loadMenu(sql, plantId, today);
    return json({
      ok: true,
      menu: menu.map((c) => ({ id: c.id, he: c.name, ...c.names, pick: c.maxPicks, items: c.items.map((i) => ({ id: i.id, he: i.name, ...i.names, offToday: i.offToday })) })),
      untranslated: menu.flatMap((c) => [c, ...c.items]).filter((x) => namesMissing(x.names)).map((x) => ({ id: x.id, he: x.name })),
    });
  }

  if (action === "names" && method === "POST") {
    const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const list = Array.isArray(body.names) ? body.names.slice(0, 300) : [];
    if (!list.length) return bad('send { "names": [{ "id": "...", "en": "...", "th": "...", "hi": "..." }] }');
    let updated = 0;
    const unknown: string[] = [];
    for (const raw of list) {
      const o = (typeof raw === "object" && raw ? raw : {}) as Record<string, unknown>;
      const id = String(o.id ?? "");
      const names = cleanNames(o);
      if (!id || !Object.keys(names).length) continue;
      const patch = JSON.stringify(names);
      const hit =
        (await sql<{ id: string }>`update meal_menu_items set names = names || ${patch}::jsonb where id = ${id} and plant_id = ${plantId} returning id`)[0] ??
        (await sql<{ id: string }>`update meal_categories set names = names || ${patch}::jsonb where id = ${id} and plant_id = ${plantId} returning id`)[0];
      if (hit) updated++;
      else unknown.push(id);
    }
    const menu = await loadMenu(sql, plantId, today);
    return json({ ok: true, updated, unknown, untranslated: menu.flatMap((c) => [c, ...c.items]).filter((x) => namesMissing(x.names)).map((x) => ({ id: x.id, he: x.name })) });
  }

  if (action === "notes" && method === "POST") {
    const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const day = typeof body.day === "string" && body.day ? body.day : today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return bad("day must be YYYY-MM-DD");
    const list = Array.isArray(body.notes) ? body.notes.slice(0, 300) : [];
    if (!list.length) return bad('send { "notes": [{ "id": "<id from notesToTranslate>", "he": "..." }] }');
    let updated = 0;
    const refused: string[] = [];
    for (const raw of list) {
      const o = (typeof raw === "object" && raw ? raw : {}) as Record<string, unknown>;
      const id = String(o.id ?? "");
      const he = String(o.he ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
      // התרגום חייב להיות בעברית — זה מה שמגיע למסעדה
      if (!id || !/[\u0590-\u05FF]/.test(he)) {
        refused.push(id);
        continue;
      }
      const hit = await sql<{ user_id: string }>`update meal_orders set note_he = ${he} where plant_id = ${plantId} and user_id = ${id} and day = ${day}::date and note <> '' returning user_id`;
      if (hit[0]) updated++;
      else refused.push(id);
    }
    return json({ ok: true, day, updated, refused });
  }

  if (action === "order.pdf" && method === "GET") {
    const day = url.searchParams.get("day") || today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return bad("day must be YYYY-MM-DD");
    const pdf = await orderPdf(sql, plantId, plantName, day);
    return new Response(Buffer.from(pdf), {
      headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(orderFileName(day, "pdf"))}`, "cache-control": "no-store" },
    });
  }

  if (action === "order" && method === "GET") {
    const day = url.searchParams.get("day") || today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return bad("day must be YYYY-MM-DD");
    const view = await orderView(sql, plantId, plantName, day, today);
    /** אותה הזמנה כ־PDF למסעדה: GET לכתובת הזו עם אותו מפתח */
    return json({ ok: true, ...view, pdf: `/api/meals-bot/order.pdf?day=${day}` });
  }

  if (action === "month" && method === "GET") {
    const month = url.searchParams.get("month") || today.slice(0, 7);
    if (!monthRange(month)) return bad("month must be YYYY-MM");
    return json({ ok: true, ...(await monthView(sql, plantId, plantName, month, today)) });
  }

  if (action === "fax" && method === "POST") {
    const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const day = typeof body.date === "string" && body.date ? body.date : today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return bad("date must be YYYY-MM-DD");
    const fax = await import("@/modules/meals/server/fax.server");
    try {
      const { log, duplicate } = await fax.queueFax(plantId, plantName, { day, kind: "order", dryRun: body.dryRun === true, resend: body.resend === true || body.corrected === true, requestedBy: "בוט" });
      return json({ ok: true, duplicate, ...(await fax.faxStatus(plantId, day)), queued: log });
    } catch (e) {
      const { MesError } = await import("@/lib/mes/api/core");
      if (e instanceof MesError) return bad(e.message, 409);
      throw e;
    }
  }

  if (action === "fax" && method === "GET") {
    const day = url.searchParams.get("date") || today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return bad("date must be YYYY-MM-DD");
    const fax = await import("@/modules/meals/server/fax.server");
    return json({ ok: true, day, ...(await fax.faxStatus(plantId, day)) });
  }

  if (action === "sent" && method === "POST") {
    const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const kind = String(body.kind ?? "");
    const ref = String(body.ref ?? "");
    if (kind === "order" ? !/^\d{4}-\d{2}-\d{2}$/.test(ref) : kind === "month" ? !monthRange(ref) : true) return bad('send { "kind": "order", "ref": "YYYY-MM-DD" } or { "kind": "month", "ref": "YYYY-MM" }');
    await sql`insert into meal_bot_sent (plant_id, kind, ref) values (${plantId}, ${kind}, ${ref}) on conflict do nothing`;
    return json({ ok: true, sentAt: await sentAt(sql, plantId, kind, ref) });
  }

  return bad(`unknown action: ${method} ${action}`, 404);
}
