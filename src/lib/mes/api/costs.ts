/**
 * עלות חודשית משוערת לכל מפעל — מסך בעל הפלטפורמה (/platform/plants; הבעלים 9.12.2026: "שכל העלויות יהיו מדידות לכל לקוח
 * (VERCEL / NEON / GIT)"). מיגרציה 0361, מדידה ב־lib/metering.server.ts, כללים ב־rules/cost.ts. בעל הפלטפורמה בלבד (requirePlatformOwner).
 *
 * • costReport: החודש — שימוש לכל מפעל (מהמדידה; הודעות וואטסאפ — מתור השליחה meal_wa_jobs), × המחירים ליחידה, פירוט לפי ספק,
 *   וחשבון אמיתי שיובא (אם יש) מחולק לפי החלק של כל מפעל. ה־CSV נבנה בדפדפן מאותם נתונים (costCsv).
 * • saveUnitPrice: מחיר ליחידה של מדד.
 * • snapshotStorage: נפח המסד של כל מפעל עכשיו (שורות × רוחב ממוצע לטבלה, לכל טבלה עם plant_id) — נשמר כ־db_bytes של היום.
 * • importUsage: החשבון האמיתי מספק, כשיש מפתח בהגדרות (metering-import.server.ts; לא נבדק מול הספק — מסומן במסך).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { distribute, METRICS, monthOf, monthRange, plantCost, SNAPSHOT_METRICS, israelDay, type PlantCost, type UnitPrice } from "@/lib/mes/rules/cost";
import { MesError, obj, requireMember, settle, str, type Result } from "./core";
import { requirePlatformOwner } from "./plan-limits";

async function platformOwner(userId: string) {
  const member = await requireMember(userId);
  await requirePlatformOwner(member);
  return member;
}

export type ProviderImport = { provider: string; configured: boolean; total: number | null; importedAt: string; detail: Record<string, number> };
export type CostReport = {
  month: string;
  prices: UnitPrice[];
  plants: (PlantCost & { actual: Record<string, number> })[];
  imports: ProviderImport[];
  /** תמונת הנפח האחרונה (תאריך) */
  storageAt: string;
};

async function loadPrices(sql: Sql): Promise<UnitPrice[]> {
  const rows = await sql<{ metric: string; provider: string; price: string | number; per: string | number; currency: string; note: string }>`
    select metric, provider, price, per, currency, note from platform_unit_prices order by sort, metric
  `;
  return rows.map((r) => ({ metric: r.metric, provider: r.provider, price: Number(r.price), per: Number(r.per), currency: r.currency, note: r.note }));
}

/** השימוש של החודש לכל מפעל: צבירה (סכום), ונפח (האחרון בחודש) */
export async function monthUsage(sql: Sql, month: string): Promise<Map<string, Record<string, number>>> {
  const { from, to } = monthRange(month);
  const rows = await sql<{ plant_id: string; metric: string; qty: string | number }>`
    select plant_id, metric, sum(qty) as qty from plant_usage_daily
    where day >= ${from}::date and day < ${to}::date and metric <> all(${SNAPSHOT_METRICS as string[]}::text[])
    group by plant_id, metric
    union all
    select distinct on (plant_id, metric) plant_id, metric, qty from plant_usage_daily
    where day >= ${from}::date and day < ${to}::date and metric = any(${SNAPSHOT_METRICS as string[]}::text[])
    order by plant_id, metric
  `;
  const out = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const u = out.get(r.plant_id) ?? {};
    u[r.metric] = Number(r.qty);
    out.set(r.plant_id, u);
  }
  // וואטסאפ: הודעות שיצאו באמת (לא ניסיון) מתור השליחה של המפעל
  const wa = await sql<{ plant_id: string; n: number }>`
    select plant_id, count(*)::int as n from meal_wa_jobs
    where kind in ('send_text', 'send_file') and status = 'done' and not dry_run
      and created_at >= ${from}::date and created_at < ${to}::date
    group by plant_id
  `.catch(() => []);
  for (const r of wa) {
    const u = out.get(r.plant_id) ?? {};
    u.wa_messages = (u.wa_messages ?? 0) + Number(r.n);
    out.set(r.plant_id, u);
  }
  return out;
}

export const costReport = createServerFn({ method: "GET" })
  .validator((input: unknown) => ({ month: monthOf(obj(input).month) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<CostReport>> => {
    return settle(async () => {
      await platformOwner(context.userId);
      const sql = await getSql();
      const [prices, usage, plants, imports, storage] = await Promise.all([
        loadPrices(sql),
        monthUsage(sql, data.month),
        sql<{ id: string; name: string }>`select id, name from plants order by created_at, id`,
        sql<{ provider: string; total: string | number; detail: Record<string, number>; imported_at: string | Date }>`
          select provider, total, detail, imported_at from provider_usage_imports where month = ${data.month}
        `,
        sql<{ day: string | null }>`select max(day)::text as day from plant_usage_daily where metric = 'db_bytes'`,
      ]);
      const names = new Map(plants.map((p) => [p.id, p.name]));
      const ids = [...new Set([...plants.map((p) => p.id), ...usage.keys()])];
      const costs = ids.map((id) => plantCost(id, id === "" ? "" : (names.get(id) ?? id), usage.get(id) ?? {}, prices)).filter((p) => p.plantId === "" || names.has(p.plantId) || p.total > 0);
      const { providerConfigured, PROVIDERS } = await import("@/lib/mes/metering-import.server");
      const actualBy = new Map<string, Record<string, number>>();
      for (const imp of imports) {
        const share = distribute(Number(imp.total), Object.fromEntries(costs.map((c) => [c.plantId, c.byProvider[imp.provider] ?? 0])));
        for (const [plant, v] of Object.entries(share)) actualBy.set(plant, { ...(actualBy.get(plant) ?? {}), [imp.provider]: v });
      }
      return {
        month: data.month,
        prices,
        plants: costs.map((c) => ({ ...c, actual: actualBy.get(c.plantId) ?? {} })).sort((a, b) => b.total - a.total),
        imports: PROVIDERS.map((p) => {
          const imp = imports.find((i) => i.provider === p);
          return { provider: p, configured: providerConfigured(p), total: imp ? Number(imp.total) : null, importedAt: imp ? new Date(imp.imported_at).toISOString() : "", detail: imp?.detail ?? {} };
        }),
        storageAt: storage[0]?.day ?? "",
      };
    });
  });

export const saveUnitPrice = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { metric: str(o.metric, 40), price: Number(o.price), per: Number(o.per), note: str(o.note, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ saved: boolean }>> => {
    return settle(async () => {
      const member = await platformOwner(context.userId);
      if (!(METRICS as readonly string[]).includes(data.metric)) throw new MesError("cost.err.metric");
      if (!Number.isFinite(data.price) || data.price < 0 || !Number.isFinite(data.per) || data.per <= 0) throw new MesError("cost.err.price");
      const sql = await getSql();
      await sql`
        insert into platform_unit_prices (metric, provider, price, per, note, updated_by, updated_at)
        values (${data.metric}, ${"other"}, ${data.price}, ${data.per}, ${data.note}, ${member.userId}, now())
        on conflict (metric) do update set price = excluded.price, per = excluded.per, note = excluded.note, updated_by = excluded.updated_by, updated_at = now()
      `;
      return { saved: true };
    });
  });

/**
 * נפח המסד של כל מפעל: לכל טבלה עם plant_id — שורות לכל מפעל × הרוחב הממוצע של שורה בטבלה (הנפח הכולל ÷ מספר השורות, כולל אינדקסים).
 * אומדן, לא מדידה מדויקת (שורה גדולה של מפעל אחד נספרת כממוצע). שאילתה לכל טבלה — רק בלחיצה, לא ברקע.
 */
export async function storageByPlant(sql: Sql): Promise<Map<string, number>> {
  const tables = await sql<{ table_name: string }>`
    select c.table_name from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = 'public' and c.column_name = 'plant_id' and t.table_type = 'BASE TABLE'
    order by c.table_name
  `;
  const out = new Map<string, number>();
  for (const { table_name } of tables) {
    if (!/^[a-z_][a-z0-9_]*$/.test(table_name)) continue;
    const rows = await sql.query<{ plant_id: string | null; n: number; size: string | number }>(
      `select coalesce(plant_id::text, '') as plant_id, count(*)::int as n, pg_total_relation_size('public.${table_name}'::regclass) as size from public.${table_name} group by 1`,
    );
    const total = rows.reduce((s, r) => s + Number(r.n), 0);
    if (!total) continue;
    const size = Number(rows[0]?.size ?? 0);
    for (const r of rows) out.set(r.plant_id ?? "", (out.get(r.plant_id ?? "") ?? 0) + (size * Number(r.n)) / total);
  }
  return out;
}

export const snapshotStorage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ plants: number }>> => {
    return settle(async () => {
      await platformOwner(context.userId);
      const sql = await getSql();
      const bytes = await storageByPlant(sql);
      const day = israelDay();
      const plants = [...bytes.keys()];
      const qty = plants.map((p) => Math.round(bytes.get(p) ?? 0));
      if (plants.length) {
        await sql`
          insert into plant_usage_daily (plant_id, day, metric, qty)
          select p, ${day}::date, 'db_bytes', q from unnest(${plants}::text[], ${qty}::numeric[]) as x(p, q)
          on conflict (plant_id, day, metric) do update set qty = excluded.qty, updated_at = now()
        `;
      }
      return { plants: plants.length };
    });
  });

export const importUsage = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { provider: str(o.provider, 20), month: monthOf(o.month) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ total: number }>> => {
    return settle(async () => {
      const member = await platformOwner(context.userId);
      const lib = await import("@/lib/mes/metering-import.server");
      const provider = lib.PROVIDERS.find((p) => p === data.provider);
      if (!provider) throw new MesError("cost.err.provider");
      if (!lib.providerConfigured(provider)) throw new MesError("cost.err.notConfigured");
      const sql = await getSql();
      const prices = await loadPrices(sql);
      const per = (m: string) => {
        const p = prices.find((x) => x.metric === m);
        return p ? (p.price * (m === "db_ms" ? 3_600_000 : 1e9)) / p.per : 0;
      };
      const got = await lib.importProvider(provider, data.month, { db_ms: per("db_ms"), db_bytes: per("db_bytes") }).catch((e) => {
        console.error("[costs] import failed:", provider, e instanceof Error ? e.message : e);
        throw new MesError("cost.err.importFailed");
      });
      await sql`
        insert into provider_usage_imports (provider, month, total, currency, detail, imported_by)
        values (${provider}, ${data.month}, ${got.total}, ${got.currency}, ${JSON.stringify(got.detail)}::jsonb, ${member.userId})
        on conflict (provider, month) do update set total = excluded.total, currency = excluded.currency, detail = excluded.detail,
          imported_by = excluded.imported_by, imported_at = now()
      `;
      return { total: got.total };
    });
  });
