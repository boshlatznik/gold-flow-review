/**
 * חיפוש אוטומטי במחסן המבלטים להוראות השטאנץ של פקע — בלי להקליד DOT:
 * מבלט שחתך את אותו מק״ט (90), או עבודה שבמק״ט / בתיאור שלה מופיע מספר מהתיאור, הפרטים או המק״ט של הפקע (70,
 * למשל "861498" בתיאור "דגניה 861498" ↔ "דגניה 8614981" של 8Z03011002 — אותו מוצר במק״ט אחר), ומבלט שכתוב בתיאור (100).
 * אותו לקוח — מעט יותר. מהחדשה (DOT בהוראות) ומהישנה (רשימת הפקעות שנחתכו בכל DOT).
 * לכל מבלט: המצב והמיקום במחסן (גם מכתיב אחר של אותו מספר), פירוק, מידה סכין, שימוש אחרון, פקעות, לקוח ועבודה אחרונה, ולמה הוצע.
 * dot — ה־DOT שכבר בשדה (גם לפני שמירה): הפרטים שלו מהמחסן.
 *
 * לא עושה: לא כותב לפקע (הבחירה ממלאת את הטופס, והשמירה באישור) ולא מציע מבלט שנזרק.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { DIE_STATUS, bareDot, dieInText, dotKey, isDieStatus, laterDate } from "@/lib/mes/rules/dies";
import { MesError, obj, requireMember, settle, str, type Result } from "./core";
import { strongTokens } from "./copy";
import { dieRecordFor } from "./die-fill";
import { jobDot } from "./dies";

export type DieMatch = {
  dot: string;
  status: string;
  statusLabel: string;
  /** "" — אין מיקום רשום במחסן */
  location: string;
  strip: string;
  stripLocation: string;
  knife: string;
  lastUsed: string;
  jobs: number;
  lastCustomer: string;
  lastJob: string;
  why: string;
  score: number;
};

type Hit = { key: string; dot: string; score: number; why: string[] };

function likeTok(tok: string): string {
  return `%${tok.replace(/[%_\\]/g, "")}%`;
}

/** מה ידוע על השימוש במבלט: פקעות (ישנה + חדשה), שימוש אחרון, לקוח ועבודה אחרונה */
async function usage(sql: Sql, plantId: string, key: string, dot: string) {
  const old = (await sql<{ n: number; last: string | null; item_code: string | null; customer: string | null }>`
    select count(*)::int as n, max(u.used_on)::text as last,
           (select x.item_code from die_legacy_uses x where x.plant_id = ${plantId} and x.dot_key = ${key} order by x.used_on desc nulls last limit 1) as item_code,
           (select x.customer from die_legacy_uses x where x.plant_id = ${plantId} and x.dot_key = ${key} order by x.used_on desc nulls last limit 1) as customer
    from die_legacy_uses u where u.plant_id = ${plantId} and u.dot_key = ${key}
  `)[0];
  const digits = bareDot(dot).replace(/\D/g, "");
  const jobs = digits
    ? (
        await sql<{ wo_no: string; legacy_no: string | null; customer: string; item_code: string; description: string; center_traits: string | null; spec: string | null; at: string }>`
          select w.wo_no, w.legacy_no, o.customer, o.item_code, o.description, o.center_traits, o.spec, w.created_at::text as at
          from work_orders w join orders o on o.id = w.order_id
          where w.plant_id = ${plantId} and w.status <> 'cancelled' and (o.center_traits ilike ${likeTok(digits)} or o.spec ilike ${likeTok(digits)})
          order by w.created_at desc limit 200
        `
      ).filter((j) => dotKey(jobDot(j.center_traits, j.spec)) === key)
    : [];
  // פקע מהישנה כבר נספרת ברשימת הישנה
  const fresh = old && Number(old.n) ? jobs.filter((j) => !j.legacy_no) : jobs;
  const latest = jobs[0];
  const newAt = (latest?.at ?? "").slice(0, 10);
  const oldAt = (old?.last ?? "").slice(0, 10);
  const fromOld = Boolean(old?.item_code) && oldAt > newAt;
  let lastJob = latest ? `${latest.item_code} ${latest.description}`.trim() : "";
  if (fromOld) {
    const name = (await sql<{ description: string }>`select description from items where plant_id = ${plantId} and item_code = ${old!.item_code!} limit 1`)[0];
    lastJob = `${old!.item_code} ${name?.description ?? ""}`.trim();
  }
  return {
    jobs: Number(old?.n ?? 0) + new Set(fresh.map((j) => j.wo_no.replace(/\/.*$/, ""))).size,
    lastUsed: laterDate(oldAt, newAt),
    lastCustomer: fromOld ? old?.customer ?? "" : latest?.customer || old?.customer || "",
    lastJob,
  };
}

async function describe(sql: Sql, plantId: string, hit: Hit): Promise<DieMatch | null> {
  const rec = await dieRecordFor(sql, plantId, hit.key);
  if (!rec) return null;
  const use = await usage(sql, plantId, rec.key, rec.dot);
  return {
    dot: bareDot(rec.dot),
    status: rec.status,
    statusLabel: isDieStatus(rec.status) ? DIE_STATUS[rec.status] : rec.status,
    location: rec.location,
    strip: rec.strip,
    stripLocation: rec.stripLocation,
    knife: rec.knife,
    ...use,
    why: hit.why.join(" · "),
    score: hit.score,
  };
}

/** המבלטים שמתאימים לפקע, הטובים קודם (עד 5) */
export async function findJobDies(sql: Sql, plantId: string, woId: string): Promise<DieMatch[]> {
  const cur = (await sql<{ order_id: string; item_code: string; description: string; details: string | null; lot: string | null; customer: string; center_traits: string | null; spec: string | null }>`
    select o.id as order_id, o.item_code, o.description, o.details, o.lot, o.customer, o.center_traits, o.spec
    from work_orders w join orders o on o.id = w.order_id where w.id = ${woId} and w.plant_id = ${plantId}
  `)[0];
  if (!cur) throw new MesError("הפקע לא נמצאה");
  const hits = new Map<string, Hit>();
  const give = (dot: string, score: number, why: string) => {
    const key = dotKey(dot);
    if (!key) return;
    const h = hits.get(key) ?? { key, dot, score: 0, why: [] };
    if (score > h.score) h.score = score + h.score / 10;
    else h.score += score / 10;
    if (!h.why.includes(why)) h.why.push(why);
    hits.set(key, h);
  };
  const text = [cur.description, cur.details ?? "", cur.lot ?? ""].join(" ");
  const named = dieInText(text);
  if (named) give(named, 100, `כתוב בתיאור · ${bareDot(named)}`);
  const item = (cur.item_code ?? "").trim();
  const tokens = strongTokens(cur.description, cur.details ?? "", cur.lot ?? "", item).filter((t) => t !== item.toUpperCase());

  // מהחדשה: עבודות אחרות עם DOT בהוראות
  type Job = { item_code: string; description: string; details: string | null; customer: string; center_traits: string | null; spec: string | null };
  const scoreJob = (j: Job) => {
    const dot = jobDot(j.center_traits, j.spec);
    if (!dot) return;
    const bonus = j.customer && j.customer === cur.customer ? 5 : 0;
    if (item && j.item_code.toUpperCase() === item.toUpperCase()) give(dot, 90 + bonus, `אותו מק״ט · ${item}`);
    const hay = `${j.item_code} ${j.description} ${j.details ?? ""}`.toUpperCase();
    for (const tok of tokens) if (hay.includes(tok)) give(dot, 70 + bonus, `${tok} מהתיאור · ${j.item_code} ${j.description}`.trim());
  };
  const sameItem = item
    ? await sql<Job>`select item_code, description, details, customer, center_traits, spec from orders where plant_id = ${plantId} and id <> ${cur.order_id} and upper(item_code) = upper(${item}) and coalesce(center_traits, '') <> '' limit 100`
    : [];
  sameItem.forEach(scoreJob);
  for (const tok of tokens) {
    const found = await sql<Job>`
      select item_code, description, details, customer, center_traits, spec from orders
      where plant_id = ${plantId} and id <> ${cur.order_id} and coalesce(center_traits, '') <> ''
        and (item_code ilike ${likeTok(tok)} or description ilike ${likeTok(tok)} or details ilike ${likeTok(tok)})
      limit 31
    `;
    // מספר שמופיע בהרבה עבודות — לא מזהה
    if (found.length <= 30) found.forEach(scoreJob);
  }

  // מהישנה: הפקעות שנחתכו בכל DOT (מק״ט), והתיאור של המק״ט מהפריטים
  const old = await sql<{ dot_key: string; item_code: string; description: string | null; customer: string }>`
    select u.dot_key, u.item_code, i.description, u.customer from die_legacy_uses u
    left join items i on i.plant_id = u.plant_id and i.item_code = u.item_code
    where u.plant_id = ${plantId} and u.item_code <> ''
      and (upper(u.item_code) = upper(${item}) or u.item_code ilike any(${tokens.map(likeTok)}) or i.description ilike any(${tokens.map(likeTok)}))
    limit 200
  `;
  for (const u of old) {
    const bonus = u.customer && u.customer === cur.customer ? 5 : 0;
    if (item && u.item_code.toUpperCase() === item.toUpperCase()) give(u.dot_key, 90 + bonus, `אותו מק״ט בישנה · ${item}`);
    const hay = `${u.item_code} ${u.description ?? ""}`.toUpperCase();
    for (const tok of tokens) if (hay.includes(tok)) give(u.dot_key, 70 + bonus, `${tok} מהתיאור · ${u.item_code} ${u.description ?? ""}`.trim());
  }

  const ranked = [...hits.values()].sort((a, b) => b.score - a.score).slice(0, 8);
  const out: DieMatch[] = [];
  for (const h of ranked) {
    const m = await describe(sql, plantId, h);
    if (m && !out.some((x) => dotKey(x.dot) === dotKey(m.dot))) out.push(m);
    if (out.length >= 5) break;
  }
  return out;
}

/** הפרטים של DOT אחד מהמחסן (מה שכבר בשדה). null — לא במחסן */
export async function dieInStore(sql: Sql, plantId: string, dot: string): Promise<DieMatch | null> {
  const key = dotKey(dot);
  if (!key) return null;
  return describe(sql, plantId, { key, dot, score: 0, why: [] });
}

export const suggestJobDies = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { woId: str(o.woId, 80), dot: str(o.dot, 40) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ current: DieMatch | null; matches: DieMatch[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const sql = await getSql();
      return {
        current: data.dot ? await dieInStore(sql, member.plantId, data.dot) : null,
        matches: await findJobDies(sql, member.plantId, data.woId),
      };
    });
  });
