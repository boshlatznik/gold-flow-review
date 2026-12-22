/**
 * בקשת חומר עזר ← המק"ט בחשבשבת והרכש האחרון, בתוך מייל הבקשה עצמו (בעלים 3.11.2026: "תשלח את המייל יחד עם מק"ט - ויחד עם רכש אחרון",
 * "תנעל אינדקס שיצליח לפענח ולהביא תשובה מהירה").
 * הסדר בתוך locateMaterialItem. התוצאה נשמרת על הבקשה, וכל איתור נרשם ב־material_lookup_log. מה שלא הספיק להגיע למייל יוצא במייל נפרד.
 * התאמה בטוחה מהתווית ננעלת לבד. בחירה של AI נשארת לבדיקה ולא ננעלת עד שאדם מאשר (lockMaterialItem).
 */
import { getSql } from "@/lib/db";
import { fmtDate, israelYmd } from "@/lib/mes/rules/dates";
import { hashAgentOnline, shapeHashAnswer, type HashAnswers } from "@/lib/mes/rules/hash-query";
import { codeKeys, itemRows, itemSubject, learnKeys, materialKey, matchCodes, matchMaterial, nameKey, type CodeTypo, type MaterialItemResult, type MaterialLabel, type PurchasedItem } from "@/lib/mes/rules/material-match";
import { matchText, readSpec, specKey, type LookupStats, type TextMatch } from "@/lib/mes/rules/material-spec";
import { closestCases, hintLine, recall, type MemoryCase, type RecallHow } from "@/lib/mes/rules/material-memory";
import { readStored } from "@/lib/mes/files/blob.server";
import { sendPlantMail } from "@/lib/mes/mail/send.server";
import { escapeHtml as esc } from "@/lib/html-escape";

const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);
const parsed = <T>(v: T | string | null): T | null => (typeof v === "string" ? (JSON.parse(v) as T) : v);

/** כמה מייל הבקשה מחכה לאיתור. אחרי נעילה זה שניות; רק חומר חדש (קריאת תווית ורשימה) עלול לעבור את זה, ואז הפרטים במייל נפרד */
const BUDGET_MS = 20_000;
let budgetMs = BUDGET_MS;
export const locateBudget = () => budgetMs;
/** לבדיקות */
export function useLocateBudget(ms: number | null) {
  budgetMs = ms ?? BUDGET_MS;
}

/** בלי key: מה שהוזמן בחצי השנה האחרונה. עם key: הרכש האחרון של הפריט הזה, בלי הגבלת זמן */
async function askPurchased(plantId: string, userId: string, key: string): Promise<PurchasedItem[]> {
  const hq = await import("@/lib/mes/hash-query.server");
  const params = { kind: "purchased", key } as const;
  const id = await hq.enqueueHashQuery(plantId, userId, params, { all: true });
  const { answer } = await hq.awaitHashAnswer(id, userId, await hq.answerWaitMs(plantId));
  if (!answer) throw new Error("חשבשבת לא ענתה בזמן");
  if (!answer.ok) throw new Error(`חשבשבת: ${answer.error}`);
  return (shapeHashAnswer(params, answer.data, israelYmd()) as HashAnswers["purchased"]).items;
}

type RequestRow = { center_id: string; material_id: string; name: string; photo: string; label: MaterialLabel | string | null };

async function requestRow(plantId: string, requestId: string): Promise<RequestRow | null> {
  const sql = await getSql();
  return (
    (
      await sql<RequestRow>`
        select r.center_id, m.id as material_id, m.name, m.photo, m.label
        from material_requests r join station_materials m on m.id = r.material_id
        where r.id = ${requestId} and r.plant_id = ${plantId}
      `
    )[0] ?? null
  );
}

/** הפריטים שכבר ראינו (material_items). fresh: הרשימה המלאה הגיעה ביום האחרון. listed: היא הגיעה אי פעם. שאלה על פריט אחד או נעילה לא נחשבות: פריט אחד הוא לא רשימה */
async function knownItems(plantId: string): Promise<{ items: PurchasedItem[]; fresh: boolean; listed: boolean }> {
  const sql = await getSql();
  const rows = await sql<{ last_order: PurchasedItem | string; fresh: boolean | null; listed: boolean }>`
    select last_order, listed_at > now() - interval '1 day' as fresh, listed_at is not null as listed from material_items where plant_id = ${plantId}
  `;
  return { items: rows.map((r) => parsed(r.last_order)!).filter(Boolean), fresh: rows.some((r) => r.fresh), listed: rows.some((r) => r.listed) };
}

/** מה שהסוכן ענה נכנס לאינדקס. wholeList: זו הרשימה המלאה. תקלה כאן לא עוצרת את האיתור */
async function rememberItems(plantId: string, items: PurchasedItem[], wholeList = false): Promise<void> {
  if (!items.length) return;
  const sql = await getSql();
  const rows = items.map((i) => ({ item_key: i.itemKey, item_name: i.itemName, last_order: i }));
  const listed = wholeList ? new Date().toISOString() : null;
  await sql`
    insert into material_items (plant_id, item_key, item_name, last_order, seen_at, listed_at)
    select ${plantId}, x.item_key, x.item_name, x.last_order, now(), ${listed}::timestamptz
    from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as x(item_key text, item_name text, last_order jsonb)
    on conflict (plant_id, item_key) do update set item_name = excluded.item_name, last_order = excluded.last_order, seen_at = now(), listed_at = coalesce(excluded.listed_at, material_items.listed_at)
  `.catch((e: unknown) => console.error("[material-item] index", why(e)));
}

/** הדגל חי בשורה אחת לפריט באינדקס הקיים (label_key = typo:<מק"ט>, בלי מיגרציה): item.handled = מנהל סימן שטופל */
async function typoFlag(plantId: string, itemKey: string): Promise<{ labelCode: string; handled: boolean } | null> {
  const sql = await getSql();
  const r = (await sql<{ item: unknown }>`select item from material_item_index where plant_id = ${plantId} and label_key = ${`typo:${itemKey}`}`)[0];
  const raw = r?.item;
  const v = (typeof raw === "string" ? JSON.parse(raw) : raw) as { labelCode?: string; handled?: boolean } | null | undefined;
  return v ? { labelCode: v.labelCode ?? "", handled: Boolean(v.handled) } : null;
}

/** קוד התווית נשמר כשם נוסף של הפריט (code:<קוד>), והאזהרה נרשמת פעם אחת לפריט עד שמנהל מסמן שטופל. מחזיר את האזהרה כשהיא פתוחה */
async function flagTypo(plantId: string, labelCode: string, item: PurchasedItem): Promise<CodeTypo | null> {
  const sql = await getSql();
  await sql`
    insert into material_item_index (plant_id, label_key, item_key, item, source, locked_by_name) values (${plantId}, ${`code:${labelCode}`}, ${item.itemKey}, ${JSON.stringify(item)}::jsonb, 'manual', 'label')
    on conflict (plant_id, label_key) do nothing
  `;
  const flag = { labelCode, itemKey: item.itemKey, handled: false };
  await sql`
    insert into material_item_index (plant_id, label_key, item_key, item, source, locked_by_name) values (${plantId}, ${`typo:${item.itemKey}`}, ${item.itemKey}, ${JSON.stringify(flag)}::jsonb, 'typo', 'label')
    on conflict (plant_id, label_key) do nothing
  `;
  const f = await typoFlag(plantId, item.itemKey);
  return f && !f.handled ? { labelCode: f.labelCode, itemKey: item.itemKey } : null;
}

/** מנהל סימן שתיקן בחשבשבת: האזהרה יורדת מהפריט ומהבקשות שלו */
export async function markTypoHandled(input: { plantId: string; itemKey: string }): Promise<void> {
  const { plantId, itemKey } = input;
  const sql = await getSql();
  await sql`update material_item_index set item = jsonb_set(item, '{handled}', 'true') where plant_id = ${plantId} and label_key = ${`typo:${itemKey}`}`;
  await sql`update material_requests set hash_item = hash_item - 'typo' where plant_id = ${plantId} and hash_item -> 'typo' ->> 'itemKey' = ${itemKey}`;
}

/** מה אומרת שורת "לפי" כשהזיכרון ענה */
const MEMORY_HIT: Record<RecallHow, string> = { item: "המק\"ט כתוב על התווית", text: "אותה תווית", code: "אותו קוד בתווית", near: "תווית דומה" };

/**
 * הזיכרון (בעלים 30.11: "לולאת למידה"): כל בקשה שאדם קבע לה מק"ט, עם מה שנקרא מהצילום שלה ומה שהמערכת ניחשה בפעם הראשונה.
 * מפעל אחד בלבד. בקשה שכתובה בה מידה או קוד לא נכנסת: שם הנעילה היא על מה שכתוב, והצילום יכול להיות של כל דבר (review 3.11).
 */
export async function memoryCases(plantId: string): Promise<MemoryCase[]> {
  const sql = await getSql();
  const rows = await sql<{ request_id: string; center_id: string; name: string; label: MaterialLabel | string | null; guess: string; decided: string; at: string }>`
    select * from (
      select distinct on (l.request_id) l.request_id, r.center_id, m.name, m.label, l.item_key as guess, l.corrected_key as decided, l.created_at::text as at
      from material_lookup_log l
      join material_requests r on r.id = l.request_id and r.plant_id = l.plant_id
      join station_materials m on m.id = r.material_id and m.plant_id = r.plant_id
      where l.plant_id = ${plantId} and l.corrected_key <> '' and m.label is not null
      order by l.request_id, l.created_at
    ) x order by at desc limit 500
  `;
  return rows
    .map((r) => ({ requestId: r.request_id, centerId: r.center_id, name: r.name, label: parsed(r.label)!, guess: r.guess, decided: r.decided, at: r.at }))
    .filter((c) => c.label && !specKey(readSpec(c.name, true)));
}

/**
 * מאתר ושומר על הבקשה, בלי מייל. null: אין במפעל חיבור לחשבשבת (לא היה סוכן ואין אינדקס). לא זורק: תקלה נשמרת בתוצאה, וכפתור במסך מנסה שוב.
 * הסדר, מהזול ליקר (בעלים 3.11: "להשתמש פחות ופחות ב AI"): מה שאדם נעל · האינדקס המקומי לפי מה שכתוב · התאמה מהתווית שכבר ננעלה · הרשימה מהסוכן לפי מה שכתוב ·
 * רק אחר כך התווית מהצילום (AI, פעם אחת לחומר) · ובחירה של AI מהרשימה. כשכתוב משהו של ממש (מידה, קוד) ונשארו כמה פריטים, AI לא יכריע: ארוך או קצר רק העובד יודע.
 * מילים בלבד הן הצעה לבדיקה, בלי AI, ואדם שמאשר נועל אותה.
 */
export async function locateMaterialItem(input: { plantId: string; userId: string; requestId: string }): Promise<MaterialItemResult | null> {
  const { plantId, userId, requestId } = input;
  const started = Date.now();
  const row = await requestRow(plantId, requestId);
  if (!row) return null;
  const hq = await import("@/lib/mes/hash-query.server");
  const seen = await hq.hashAgentSeen(plantId);
  const sql = await getSql();
  // סוכן ששתק יותר משעה נשכח, אבל מה שנעול ונשמר עדיין תקף
  const known = await knownItems(plantId);
  if (!seen && !known.items.length && !(await sql`select 1 from material_item_index where plant_id = ${plantId} limit 1`)[0]) return null;

  const { materialAi } = await import("@/lib/mes/ai/material-label.server");
  const result: MaterialItemResult = { status: "none", at: new Date().toISOString(), label: null, item: null, via: "", hits: [], candidates: [], note: "", searched: 0 };
  const notes: string[] = [];
  const ai = { reads: 0, picks: 0 };
  let path = "none";
  const online = seen ? hashAgentOnline(new Date(), seen.at) : false;
  const offlineNote = "השרת של חשבשבת לא מחובר כרגע";

  /** הרכש האחרון של פריט שכבר ידוע: שאלה לסוכן רק עליו. השרת לא עונה: מה שכבר ראינו, ואומרים את זה */
  const lastOrder = async (key: string, stored: PurchasedItem | null): Promise<{ item: PurchasedItem | null; fresh: boolean }> => {
    try {
      if (!online) throw new Error(offlineNote);
      const item = (await askPurchased(plantId, userId, key)).find((i) => i.itemKey === key) ?? null;
      // אין לו יותר הזמנת רכש: הוא יוצא מהאינדקס, ולא נשאל עליו שוב
      if (!item) {
        known.items = known.items.filter((i) => i.itemKey !== key);
        await sql`delete from material_items where plant_id = ${plantId} and item_key = ${key}`.catch((e: unknown) => console.error("[material-item] index", why(e)));
      }
      return { item, fresh: true };
    } catch (e) {
      notes.push(`${why(e)}. הרכש האחרון מהבדיקה הקודמת`);
      // הנעילה זוכרת את הרכש מהרגע שנעלו. ברשימה אולי יש חדש ממנו
      const saved = known.items.find((i) => i.itemKey === key) ?? null;
      return { item: saved && (!stored || (saved.date ?? "") > (stored.date ?? "")) ? saved : stored, fresh: false };
    }
  };
  /** מק"ט נעול שכבר בדקנו בסיבוב הזה ואין לו הזמנת רכש: לא שואלים עליו שוב */
  const dead = new Set<string>();
  /** האינדקס הנעול: בלי AI ובלי רשימה. onlyPerson: רק מה שאדם נעל. התאמה מהתווית מחכה עד אחרי מה שכתוב */
  const fromLock = async (key: string, onlyPerson: boolean): Promise<boolean> => {
    if (!key) return false;
    const locked = (await sql<{ item_key: string; item: PurchasedItem | string | null; source: string }>`select item_key, item, source from material_item_index where plant_id = ${plantId} and label_key = ${key}`)[0];
    if (!locked || dead.has(locked.item_key) || (onlyPerson && locked.source !== "manual")) return false;
    result.via = "index";
    const { item, fresh } = await lastOrder(locked.item_key, parsed(locked.item));
    result.item = item;
    if (item && fresh) await sql`update material_item_index set item = ${JSON.stringify(item)}::jsonb, hits = hits + 1 where plant_id = ${plantId} and label_key = ${key}`;
    if (item) {
      result.status = "found";
      path = locked.source === "manual" ? "lock" : "match";
      await attachTypo(locked.item_key);
      return true;
    }
    dead.add(locked.item_key);
    notes.push(`המק"ט הנעול ${locked.item_key} לא נמצא בהזמנות רכש`);
    result.via = "";
    return false;
  };
  /** הפריט סומן כטעות הקלדה בחשבשבת ועוד לא טופל: האזהרה עוברת גם לבקשה הבאה */
  const attachTypo = async (itemKey: string) => {
    const f = await typoFlag(plantId, itemKey);
    if (f && !f.handled) result.typo = { labelCode: f.labelCode, itemKey };
  };
  const anyLock = async (keys: string[]) => {
    for (const k of keys) if (await fromLock(k, true)) return true;
    return false;
  };
  /** תשובה ממה שכתוב: בטוחה, או הצעה לבדיקה. אותו מוצר במק"טים אחרים נשאר ברשימת האפשרויות */
  const fromText = (m: TextMatch, item: PurchasedItem, where: string) => {
    result.status = m.sure ? "found" : "maybe";
    result.item = item;
    result.via = "text";
    result.hits = m.best!.hits;
    result.candidates = m.sure ? m.siblings : m.candidates.map((c) => c.item);
    path = where;
  };

  try {
    const said = readSpec(row.name, true);
    let label = parsed(row.label);
    result.label = label;
    const ownKey = materialKey(label, row.center_id, row.name);
    // כתוב משהו של ממש: מידה, קוד, רוחב
    const written = said.sizes.length > 0 || said.sides.length > 0 || said.codes.length > 0 || said.widths.length > 0;
    // מה שאדם נעל, לפי מה שכתוב (בכל כתיב) או לפי החומר עצמו. בלי AI
    let byPerson = (await fromLock(specKey(said), true)) || (await fromLock(ownKey, true));
    // מה שאדם בחר בהזמנה (learnItemChoice): לפי השם בתחנה ולפי כל קוד שנקרא מהתווית, בלי AI
    if (!byPerson && !written) byPerson = (await fromLock(nameKey(row.center_id, row.name), true)) || (await anyLock(codeKeys(label)));
    if (!byPerson) {
      // האינדקס המקומי: בלי לחכות לרשימה. רשימה ישנה מדי: קוראים שוב. השרת לא מחובר ואין ברירה: מה שיש, אבל פריט אחד שנשאר מנעילה הוא לא רשימה
      const local = known.fresh || (!online && known.listed) ? matchText(row.name, known.items) : null;
      if (local?.sure && local.best && !dead.has(local.best.item.itemKey)) {
        const { item, fresh } = await lastOrder(local.best.item.itemKey, local.best.item);
        if (fresh && item) await rememberItems(plantId, [item]);
        if (item) fromText(local, item, "index");
      }

      // התאמה מהתווית שננעלה מעצמה. כשכתוב משהו של ממש היא מחכה עד אחרי הרשימה: תווית של צילום אחר לא גוברת על מידה שנכתבה
      if (!result.item && !(!written && (await fromLock(ownKey, false)))) {
        if (!online && !known.items.length) throw new Error(offlineNote);
        const items = online ? await askPurchased(plantId, userId, "") : known.items;
        if (online) {
          await rememberItems(plantId, items, true);
          result.searched = items.length;
        }
        const text = matchText(row.name, items);
        result.candidates = text.candidates.map((c) => c.item);
        if (!online) {
          // בלי השרת אי אפשר לומר "לא הוזמן": רק מה שנשמר מהבדיקה האחרונה
          if (text.lead && text.best) fromText(text, text.best.item, "lead");
          result.status = result.item || text.candidates.length ? "maybe" : "failed";
          path = result.item ? path : "failed";
          notes.push(`${offlineNote}: לפי מה שנשמר מהבדיקה האחרונה`);
        } else if (text.sure && text.best) {
          fromText(text, text.best.item, "list");
        } else if (text.lead && text.best) {
          // הצעה ממה שכתוב: אדם מאשר ונועל, ו־AI לא נקרא
          fromText(text, text.best.item, "lead");
        } else if (text.strong || said.sides.length || (said.sizes.length && (said.family || said.direction || said.flute))) {
          // כתוב משהו של ממש ואין הכרעה: התווית וה־AI לא יכריעו ביניהם. "30/40" לבד אולי לא מידה של גיליון, ואז ממשיכים
          if (text.best) {
            result.status = "maybe";
            notes.push(text.best.hits.some((h) => h.startsWith("קרוב ל")) ? "המידה הזו לא הוזמנה, אלה הקרובות אליה: לבדוק מה נכתב" : "כמה פריטים מתאימים למה שנכתב: צריך לבחור ולנעול");
          } else if (text.candidates.length) {
            result.status = "maybe";
            notes.push("המידה הזו הוזמנה בצבע, בכיוון או בגל אחר: לבדוק מה נכתב");
          } else notes.push("המידה הזו לא הוזמנה בחצי השנה האחרונה");
        } else {
          // התווית נקראת פעם אחת לחומר: בבקשה חוזרת אין צילום חדש
          if (!label && row.photo) {
            try {
              const file = await readStored(row.photo);
              if (file?.contentType.startsWith("image/")) {
                ai.reads++;
                label = await materialAi().read(file);
              }
              if (label) await sql`update station_materials set label = ${JSON.stringify(label)}::jsonb where id = ${row.material_id} and plant_id = ${plantId}`;
              else notes.push("לא הצלחתי לקרוא את התווית מהצילום");
            } catch (e) {
              notes.push(`קריאת התווית נכשלה: ${why(e)}`);
            }
            result.label = label;
          }
          const key = materialKey(label, row.center_id, row.name);
          // תווית שנקראה עכשיו, או תווית שחיכתה כי היה כתוב משהו: אולי היא כבר נעולה
          // והקוד שבתווית כשם נוסף של פריט (alias): התאמה מדויקת, בלי מרחק עריכה
          const locked = ((key !== ownKey || written) && label && (await fromLock(key, false))) || (label && !written && (await anyLock(codeKeys(label))));
          if (!locked) {
            // הזיכרון לפני כל AI: מקרה שאדם כבר קבע לו מק"ט, לפי מה שנקרא מהצילום (בעלים 30.11)
            const memory = label ? await memoryCases(plantId) : [];
            const remembered = recall(label, memory);
            let byMemory = false;
            if (remembered) {
              const listed = items.find((i) => i.itemKey.toUpperCase() === remembered.key.toUpperCase()) ?? null;
              const item = listed ?? (await lastOrder(remembered.key, null)).item;
              if (item) {
                byMemory = true;
                result.status = remembered.sure ? "found" : "maybe";
                result.item = item;
                result.via = "memory";
                result.hits = [MEMORY_HIT[remembered.how]];
                path = "memory";
                // בטוח: ננעל כמו התאמה בטוחה, כדי שבקשה חוזרת תשאל רק עליו. אף פעם לא דורס נעילה של אדם
                if (remembered.sure)
                  await sql`
                    insert into material_item_index (plant_id, label_key, item_key, item, source) values (${plantId}, ${key}, ${item.itemKey}, ${JSON.stringify(item)}::jsonb, 'match')
                    on conflict (plant_id, label_key) do update set item_key = excluded.item_key, item = excluded.item, source = 'match', locked_at = now()
                    where material_item_index.source <> 'manual'
                  `;
              }
            }
            // הקודים מהתווית מול המק"ט והמק"ט החלופי, גם בעריכה אחת (OCR): פריט אחד בלבד = זוהה, בלי AI
            const byCode = byMemory ? null : matchCodes(label, items);
            if (byCode) {
              result.status = "found";
              result.item = byCode.item;
              result.via = "match";
              result.hits = [byCode.exact ? byCode.code : `${byCode.code} ≈ ${byCode.item.itemKey}`];
              path = "label";
              if (!byCode.exact) {
                // התווית היא האמת (the owner 30.11): הקוד שלה נשמר כשם נוסף של הפריט, והבקשה הבאה מתאימה בדיוק. בחשבשבת לא נכתב דבר
                const typo = await flagTypo(plantId, byCode.code, byCode.item);
                if (typo) result.typo = typo;
              }
              await sql`
                insert into material_item_index (plant_id, label_key, item_key, item, source) values (${plantId}, ${key}, ${byCode.item.itemKey}, ${JSON.stringify(byCode.item)}::jsonb, 'match')
                on conflict (plant_id, label_key) do update set item_key = excluded.item_key, item = excluded.item, source = 'match', locked_at = now()
                where material_item_index.source <> 'manual'
              `;
            }
            const match = byMemory || byCode ? null : matchMaterial(label, row.name, items);
            if (match?.candidates.length) result.candidates = match.candidates.map((c) => c.item);
            if (!match) {
              // ענה הזיכרון, בלי התאמה ובלי AI
            } else if (match.sure && match.best) {
              result.status = "found";
              result.item = match.best.item;
              result.via = "match";
              result.hits = match.best.hits;
              path = "label";
              await sql`
                insert into material_item_index (plant_id, label_key, item_key, item, source) values (${plantId}, ${key}, ${match.best.item.itemKey}, ${JSON.stringify(match.best.item)}::jsonb, 'match')
                on conflict (plant_id, label_key) do update set item_key = excluded.item_key, item = excluded.item, source = 'match', locked_at = now()
                where material_item_index.source <> 'manual'
              `;
            } else {
              // אין התאמה בטוחה: ה־AI בוחר מהרשימה, אולי השם בעברית. זה רק לבדיקה, ולא ננעל
              let picked: string | null = null;
              if (label && items.length) {
                try {
                  ai.picks++;
                  picked = await materialAi().pick(label, row.name, items, closestCases(label, memory).map(hintLine));
                } catch (e) {
                  notes.push(`הבחירה מהרשימה נכשלה: ${why(e)}`);
                }
              }
              const item = picked ? (items.find((i) => i.itemKey === picked) ?? null) : null;
              if (item) {
                result.status = "maybe";
                result.item = item;
                result.via = "ai";
                path = "ai";
              } else if (result.candidates.length) {
                result.status = "maybe";
              }
            }
          }
        }
      }
    }
  } catch (e) {
    result.status = "failed";
    path = "failed";
    notes.push(why(e));
  }
  result.note = notes.join(" · ");
  await sql`update material_requests set hash_item = ${JSON.stringify(result)}::jsonb where id = ${requestId} and plant_id = ${plantId}`;
  await sql`
    insert into material_lookup_log (id, plant_id, request_id, name, path, status, item_key, ai_reads, ai_picks, searched, ms)
    values (${crypto.randomUUID()}, ${plantId}, ${requestId}, ${row.name}, ${path}, ${result.status}, ${result.item?.itemKey ?? ""}, ${ai.reads}, ${ai.picks}, ${result.searched}, ${Date.now() - started})
  `.catch((e: unknown) => console.error("[material-item] log", why(e)));
  return result;
}

/**
 * אדם קבע: המק"ט הזה הוא החומר הזה, וזה גובר על התאמה. מק"ט שאין לו הזמנת רכש לא מתקבל.
 * כתוב משהו של ממש (מידה, קוד): זה המפתח, בכל כתיב ובכל תחנה, והתווית לא ננעלת: הצילום של בקשה על גיליון יכול להיות של כל דבר. רק מילים: לפי התווית או השם בתחנה.
 */
export async function lockMaterialItem(input: { plantId: string; userId: string; requestId: string; itemKey: string; by: string }): Promise<MaterialItemResult> {
  const { plantId, userId, requestId, by } = input;
  const itemKey = input.itemKey.trim();
  const row = await requestRow(plantId, requestId);
  if (!row) throw new Error("הבקשה לא נמצאה");
  const item = (await askPurchased(plantId, userId, itemKey)).find((i) => i.itemKey.toLowerCase() === itemKey.toLowerCase());
  if (!item) throw new Error(`המק"ט ${itemKey} לא נמצא בהזמנות רכש בחשבשבת`);
  const sql = await getSql();
  const label = parsed(row.label);
  for (const key of [specKey(readSpec(row.name, true)) || materialKey(label, row.center_id, row.name)]) {
    await sql`
      insert into material_item_index (plant_id, label_key, item_key, item, source, locked_by_name) values (${plantId}, ${key}, ${item.itemKey}, ${JSON.stringify(item)}::jsonb, 'manual', ${by})
      on conflict (plant_id, label_key) do update set item_key = excluded.item_key, item = excluded.item, source = 'manual', locked_by_name = excluded.locked_by_name, locked_at = now()
    `;
  }
  await rememberItems(plantId, [item]);
  const result: MaterialItemResult = { status: "found", at: new Date().toISOString(), label, item, via: "index", hits: [], candidates: [], note: "", searched: 0 };
  await sql`update material_requests set hash_item = ${JSON.stringify(result)}::jsonb where id = ${requestId} and plant_id = ${plantId}`;
  // מה שאדם קבע: הטעות של האיתור, לפרוטוקול. הוא גם מה שיהפוך לבדיקה ולכלל
  await sql`update material_lookup_log set corrected_key = ${item.itemKey} where plant_id = ${plantId} and request_id = ${requestId}`.catch((e: unknown) => console.error("[material-item] log", why(e)));
  return result;
}

/**
 * מנהל בחר פריט לשורה בהזמנה (אפשרות, חיפוש, או שינוי המק"ט): נשמר בזיכרון של המפעל לפי קוד התווית והשם, וגם כתיקון בפרוטוקול,
 * ולכן הבקשה הבאה עם אותה תווית או אותו שם מזוהה בלי AI. בקשה שכתוב בה מידה או קוד נשמרת לפי מה שכתוב בלבד (כמו lockMaterialItem).
 */
export async function learnItemChoice(input: { plantId: string; requestId: string; item: PurchasedItem; by: string }): Promise<void> {
  const { plantId, requestId, item, by } = input;
  const row = await requestRow(plantId, requestId);
  if (!row) return;
  const sql = await getSql();
  const label = parsed(row.label);
  const spec = specKey(readSpec(row.name, true));
  for (const key of learnKeys(label, row.center_id, row.name, spec)) {
    await sql`
      insert into material_item_index (plant_id, label_key, item_key, item, source, locked_by_name) values (${plantId}, ${key}, ${item.itemKey}, ${JSON.stringify(item)}::jsonb, 'manual', ${by})
      on conflict (plant_id, label_key) do update set item_key = excluded.item_key, item = excluded.item, source = 'manual', locked_by_name = excluded.locked_by_name, locked_at = now()
    `;
  }
  await rememberItems(plantId, [item]);
  await sql`update material_lookup_log set corrected_key = ${item.itemKey} where plant_id = ${plantId} and request_id = ${requestId}`.catch((e: unknown) => console.error("[material-item] log", why(e)));
}

/** הפרוטוקול, במספרים (בעלים 3.11: "להשתמש פחות ופחות ב AI") */
export async function lookupStats(plantId: string): Promise<LookupStats> {
  const sql = await getSql();
  const rows = await sql<{ path: string; ai: number; corrected: boolean; first_status: string }>`
    select distinct on (request_id) path, ai_reads + ai_picks as ai, bool_or(corrected_key not in ('', item_key)) over (partition by request_id) as corrected,
           first_value(status) over (partition by request_id order by created_at) as first_status
    from material_lookup_log
    where plant_id = ${plantId} and created_at > now() - interval '30 days'
    order by request_id, created_at desc
  `;
  const missed = rows.filter((r) => r.path === "none" || r.path === "failed").length;
  const withAi = rows.filter((r) => Number(r.ai) > 0).length;
  // זוהה בלי תיקון (בעלים 30.11): האיתור הראשון של הבקשה אמר "זוהה", ואדם לא קבע מק"ט אחר. ניסיון חוזר אחרי נעילה לא נחשב
  const accurate = rows.filter((r) => r.first_status === "found" && !r.corrected).length;
  return { days: 30, total: rows.length, noAi: rows.length - withAi, withAi, missed, corrected: rows.filter((r) => r.corrected).length, accurate };
}

/** המייל הנפרד: איתור שלא הספיק להיכנס למייל הבקשה, או ניסיון חוזר מהמסך */
export async function mailMaterialItem(plantId: string, to: string[], center: string, requestId: string, r: MaterialItemResult): Promise<void> {
  const row = await requestRow(plantId, requestId);
  const name = row?.name ?? "";
  const rows = itemRows(r, fmtDate);
  const trs = rows.map(([k, v]) => `<tr><td style="color:#667085;padding:3px 0 3px 16px;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:3px 0">${esc(v)}</td></tr>`).join("");
  try {
    await sendPlantMail(plantId, {
      to,
      subject: `איתור בחשבשבת · ${name}${itemSubject(r)}`.slice(0, 180),
      text: [`בקשת חומר עזר מתחנת ${center}: ${name}`, "", ...rows.map(([k, v]) => `${k}: ${v}`), "", "נשלח מ־GOLD FLOW."].join("\n"),
      html: `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px;line-height:1.7;color:#0f1b2d">בקשת חומר עזר מתחנת <b>${esc(center)}</b>: <b>${esc(name)}</b><table style="margin-top:8px;border-collapse:collapse">${trs}</table><div style="margin-top:10px;font-size:13px;color:#667085">נשלח מ־GOLD FLOW.</div></div>`,
    });
  } catch (e) {
    console.error("[material-item] mail", why(e));
  }
}
