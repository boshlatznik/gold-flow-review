/**
 * כללי הסינון שבמסד (mail-rules.ts, טבלת mail_rules): טעינה, כלל שתפס מייל, ספירה, סימון אחרי "זו הזמנה, פספסת", ועריכה עם גרסאות.
 *
 * • dataRule — הכלל שתופס את המייל, כ־PreRule (כמו הכללים הקבועים): נקרא מ־hardRule אחרי שאף כלל קבוע לא תפס.
 * • noteRuleHit — מונה ושעה אחרונה. • noteRuleMiss — כלל שתפס מייל שהתברר כהזמנה: נכבה לבד כבר בטעות הראשונה (מנהל הקליטה, 22.11), עם הסיבה בגרסאות וביומן.
 * • listRules / saveRule / ruleHistory — למסך של המנהל. כל שינוי שומר את הגרסה הקודמת (mail_rule_versions).
 *
 * הכללים ההתחלתיים (SEED_RULES) נכנסים פעם אחת לכל מפעל, בפעם הראשונה שהכללים שלו נטענים.
 * לא עושה: לא מחליט על המייל (route.server.ts), ולא נוגע בכללים הקבועים שבקוד.
 */
import { getSql } from "@/lib/db";
import {
  firstRule,
  isRuleCategory,
  isRuleMatch,
  isRuleSignal,
  patternProblem,
  RULE_CATEGORY,
  ruleNoInReason,
  ruleReason,
  SEED_RULES,
  type MailRule,
  type RuleCategory,
  type RuleMail,
  type RuleMatch,
  type RuleSignal,
} from "@/lib/mes/mail/mail-rules";
import type { PreRule } from "@/lib/mes/mail/pre-rules";

export type RuleRow = MailRule & {
  note: string;
  version: number;
  hits: number;
  lastHitAt: string;
  misses: number;
  flagged: boolean;
  flagNote: string;
  seed: boolean;
  /** הכלל נכבה לבד אחרי שתפס הזמנה (flag_note מתחיל ב"נכבה אוטומטית"): הסיבה בטקסט */
  autoDisabled: boolean;
  updatedBy: string;
  updatedAt: string;
};

type Db = {
  id: string;
  no: number;
  category: string;
  signal: string;
  match: string;
  pattern: string;
  note: string;
  enabled: boolean;
  version: number;
  hits: number;
  last_hit_at: string | null;
  misses: number;
  flagged: boolean;
  flag_note: string;
  seed_key: string;
  updated_by_name: string;
  updated_at: string;
};

/** תחילת ההערה של כלל שנכבה לבד (המסך והבדיקות מזהים לפיה) */
export const AUTO_OFF = "נכבה אוטומטית: ";

const seeded = new Set<string>();

/** הכללים ההתחלתיים: פעם אחת לכל מפעל. כלל שנמחק / נערך לא חוזר (seed_key נשאר על השורה) */
async function ensureSeeded(plantId: string): Promise<void> {
  if (seeded.has(plantId)) return;
  const sql = await getSql();
  const have = new Set((await sql<{ seed_key: string }>`select seed_key from mail_rules where plant_id = ${plantId} and seed_key <> ''`).map((r) => r.seed_key));
  for (const s of SEED_RULES.filter((r) => !have.has(r.key))) {
    await sql`
      insert into mail_rules (id, plant_id, no, category, signal, match, pattern, note, seed_key, created_by_name, updated_by_name)
      values (${crypto.randomUUID()}, ${plantId}, (select coalesce(max(no), 0) + 1 from mail_rules where plant_id = ${plantId}),
              ${s.category}, ${s.signal}, ${s.match}, ${s.pattern}, ${s.note}, ${s.key}, 'מערכת', 'מערכת')
      on conflict do nothing
    `;
  }
  seeded.add(plantId);
}

/** לבדיקות: מפעל חדש באותו תהליך */
export function forgetSeeded() {
  seeded.clear();
}

const toRow = (r: Db): RuleRow | null =>
  isRuleCategory(r.category) && isRuleSignal(r.signal) && isRuleMatch(r.match)
    ? {
        id: r.id,
        no: Number(r.no),
        category: r.category,
        signal: r.signal,
        match: r.match,
        pattern: r.pattern,
        enabled: Boolean(r.enabled),
        note: r.note,
        version: Number(r.version),
        hits: Number(r.hits),
        lastHitAt: r.last_hit_at ?? "",
        misses: Number(r.misses),
        flagged: Boolean(r.flagged),
        flagNote: r.flag_note,
        seed: Boolean(r.seed_key),
        autoDisabled: !r.enabled && r.flag_note.startsWith(AUTO_OFF),
        updatedBy: r.updated_by_name,
        updatedAt: r.updated_at,
      }
    : null;

export async function listRules(plantId: string): Promise<RuleRow[]> {
  await ensureSeeded(plantId);
  const sql = await getSql();
  const rows = await sql<Db>`
    select id, no, category, signal, match, pattern, note, enabled, version, hits, last_hit_at::text as last_hit_at, misses, flagged, flag_note, seed_key,
           updated_by_name, updated_at::text as updated_at
    from mail_rules where plant_id = ${plantId} order by no
  `;
  return rows.map(toRow).filter((r): r is RuleRow => r !== null);
}

export type DataRuleHit = PreRule & { ruleId: string; ruleNo: number; category: RuleCategory };

/** הכלל שבמסד שתופס את המייל, או null. כשל בטעינה אינו עוצר מייל: בלי כלל */
export async function dataRule(plantId: string, mail: RuleMail): Promise<DataRuleHit | null> {
  let rules: RuleRow[] = [];
  try {
    rules = (await listRules(plantId)).filter((r) => r.enabled);
  } catch (error) {
    console.error(`mail rules failed: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
  const hit = firstRule(rules, mail);
  if (!hit) return null;
  return { kind: "data_rule", docType: RULE_CATEGORY[hit.category].docType, reason: ruleReason(hit), ruleId: hit.id, ruleNo: hit.no, category: hit.category };
}

export async function noteRuleHit(plantId: string, ruleId: string): Promise<void> {
  const sql = await getSql();
  await sql`update mail_rules set hits = hits + 1, last_hit_at = now() where id = ${ruleId} and plant_id = ${plantId}`;
}

/** כמה פספוסים עד שכלל נכבה לבד: אחד (החלטה סופית של מנהל הקליטה, 22.11 — כלל שגוי מסתיר הזמנה אמיתית בלי שאף אחד רואה) */
export const MISSES_TO_DISABLE = 1;

/**
 * "זו הזמנה, פספסת" על מייל שכלל סינון סגר (המספר בסיבה): הכלל נכבה לבד כבר בטעות הראשונה. הגרסה הקודמת נשמרת (mail_rule_versions,
 * עם הסיבה והמייל), ההערה "נכבה אוטומטית: …" נשארת על הכלל ונראית במסך, והבעלים מדליק אותו שוב בעריכה. מחזיר מה נעשה, ליומן.
 */
export async function noteRuleMiss(plantId: string, reason: string, subject: string, byName: string): Promise<string> {
  const no = ruleNoInReason(reason);
  if (!no) return "";
  const sql = await getSql();
  const cur = (await sql<{ id: string; enabled: boolean; pattern: string }>`select id, enabled, pattern from mail_rules where plant_id = ${plantId} and no = ${no}`)[0];
  if (!cur) return "";
  const mail = `"${subject.slice(0, 120)}"`;
  const why = `תפס הזמנה: ${mail} (${byName})`;
  // כלל שכבר כבוי (בידי אדם או אחרי טעות קודמת): רק המונה עולה, וההערה "נכבה אוטומטית" לא נדרסת
  if (!cur.enabled) {
    await sql`update mail_rules set misses = misses + 1 where id = ${cur.id} and plant_id = ${plantId}`;
    return `כלל סינון #${no} ("${cur.pattern}") כבוי, ותפס עוד הזמנה: ${mail} (${byName})`;
  }
  const off = MISSES_TO_DISABLE <= 1;
  if (off) await keepVersion(plantId, cur.id, "מערכת", why);
  await sql`
    update mail_rules set misses = misses + 1, flagged = true,
           flag_note = ${off ? `${AUTO_OFF}${why}` : why},
           enabled = case when ${off} then false else enabled end,
           version = case when ${off} then version + 1 else version end,
           updated_by_name = case when ${off} then 'מערכת' else updated_by_name end, updated_at = now()
    where id = ${cur.id} and plant_id = ${plantId}
  `;
  return off ? `כלל סינון #${no} ("${cur.pattern}") נכבה אוטומטית: תפס הזמנה ${mail} (${byName})` : `כלל סינון #${no} ("${cur.pattern}") סומן: תפס הזמנה ${mail}`;
}

export type RuleInput = { id?: string; category: string; signal: string; match: string; pattern: string; note?: string; enabled?: boolean };

async function keepVersion(plantId: string, ruleId: string, byName: string, reason = ""): Promise<void> {
  const sql = await getSql();
  await sql`
    insert into mail_rule_versions (id, plant_id, rule_id, version, snapshot, by_name)
    select ${crypto.randomUUID()}, plant_id, id, version,
           jsonb_build_object('category', category, 'signal', signal, 'match', match, 'pattern', pattern, 'note', note, 'enabled', enabled, 'reason', ${reason}::text), ${byName}
    from mail_rules where id = ${ruleId} and plant_id = ${plantId}
  `;
}

/** כלל חדש או עריכה. עריכה שומרת את הגרסה הקודמת, מעלה את מספר הגרסה ומנקה את הסימון (האדם ראה ותיקן) */
export async function saveRule(plantId: string, byName: string, input: RuleInput): Promise<RuleRow> {
  if (!isRuleCategory(input.category)) throw new Error("קטגוריה לא מוכרת");
  if (!isRuleSignal(input.signal)) throw new Error("לא ברור איפה לחפש (נושא / שם קובץ / שולח / גוף)");
  if (!isRuleMatch(input.match)) throw new Error("סוג התאמה לא מוכר");
  const pattern = String(input.pattern ?? "").trim();
  const problem = patternProblem(input.match as RuleMatch, pattern);
  if (problem) throw new Error(problem);
  const note = String(input.note ?? "").trim().slice(0, 300);
  const enabled = input.enabled !== false;
  const sql = await getSql();
  await ensureSeeded(plantId);
  let id = String(input.id ?? "");
  if (id) {
    const cur = (await sql<{ id: string }>`select id from mail_rules where id = ${id} and plant_id = ${plantId}`)[0];
    if (!cur) throw new Error("הכלל לא נמצא");
    await keepVersion(plantId, id, byName);
    await sql`
      update mail_rules set category = ${input.category}, signal = ${input.signal}, match = ${input.match}, pattern = ${pattern}, note = ${note}, enabled = ${enabled},
             version = version + 1, flagged = false, flag_note = '', misses = 0, updated_by_name = ${byName}, updated_at = now()
      where id = ${id} and plant_id = ${plantId}
    `;
  } else {
    const twin = await sql<{ no: number }>`
      select no from mail_rules where plant_id = ${plantId} and category = ${input.category} and signal = ${input.signal} and match = ${input.match} and lower(pattern) = ${pattern.toLowerCase()} limit 1
    `;
    if (twin[0]) throw new Error(`כלל כזה כבר קיים (#${twin[0].no})`);
    id = crypto.randomUUID();
    await sql`
      insert into mail_rules (id, plant_id, no, category, signal, match, pattern, note, enabled, created_by_name, updated_by_name)
      values (${id}, ${plantId}, (select coalesce(max(no), 0) + 1 from mail_rules where plant_id = ${plantId}),
              ${input.category}, ${input.signal as RuleSignal}, ${input.match}, ${pattern}, ${note}, ${enabled}, ${byName}, ${byName})
    `;
  }
  const row = (await listRules(plantId)).find((r) => r.id === id);
  if (!row) throw new Error("הכלל לא נשמר");
  return row;
}

export const REENABLED = "הופעל מחדש";

/**
 * הדלקה מחדש בלחיצה אחת של כלל כבוי (בידי אדם או אוטומטית). שורה חדשה בהיסטוריה: "הופעל מחדש", מי ומתי, ובה הסיבה לכיבוי
 * (ההערה "נכבה אוטומטית: …") — השורה של הכיבוי עצמו נשארת כמו שהייתה. הכלל עצמו חוזר לפעול, בגרסה חדשה, בלי סימון ובלי פספוסים.
 * כלל שכבר דולק — לא משתנה (בלי שורה כפולה בהיסטוריה).
 */
export async function reenableRule(plantId: string, byName: string, id: string): Promise<RuleRow> {
  const sql = await getSql();
  const cur = (await sql<{ enabled: boolean; flag_note: string }>`select enabled, flag_note from mail_rules where id = ${id} and plant_id = ${plantId}`)[0];
  if (!cur) throw new Error("הכלל לא נמצא");
  if (!cur.enabled) {
    await keepVersion(plantId, id, byName, cur.flag_note ? `${REENABLED} · לפני כן: ${cur.flag_note}` : REENABLED);
    await sql`
      update mail_rules set enabled = true, version = version + 1, flagged = false, flag_note = '', misses = 0, updated_by_name = ${byName}, updated_at = now()
      where id = ${id} and plant_id = ${plantId}
    `;
  }
  const row = (await listRules(plantId)).find((r) => r.id === id);
  if (!row) throw new Error("הכלל לא נמצא");
  return row;
}

export type RuleVersion = { version: number; by: string; at: string; category: string; signal: string; match: string; pattern: string; note: string; enabled: boolean; /** למה נשמרה הגרסה: כיבוי אוטומטי אחרי שתפס הזמנה */ reason: string };

export async function ruleHistory(plantId: string, ruleId: string): Promise<RuleVersion[]> {
  const sql = await getSql();
  const rows = await sql<{ version: number; by_name: string; at: string; snapshot: Record<string, unknown> | string }>`
    select version, by_name, at::text as at, snapshot from mail_rule_versions where plant_id = ${plantId} and rule_id = ${ruleId} order by version desc limit 50
  `;
  return rows.map((r) => {
    const s = (typeof r.snapshot === "string" ? JSON.parse(r.snapshot) : r.snapshot) as Record<string, unknown>;
    return { version: Number(r.version), by: r.by_name, at: r.at, category: String(s.category ?? ""), signal: String(s.signal ?? ""), match: String(s.match ?? ""), pattern: String(s.pattern ?? ""), note: String(s.note ?? ""), enabled: s.enabled !== false, reason: String(s.reason ?? "") };
  });
}
