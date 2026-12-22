/**
 * עלות חודשית משוערת לכל מפעל (הבעלים 9.12.2026: "שכל העלויות יהיו מדידות לכל לקוח (VERCEL / NEON / GIT)"). כללים טהורים:
 * המדדים שנמדדו × מחיר ליחידה (platform_unit_prices, מיגרציה 0361), פירוט לפי ספק, חלוקת חשבון אמיתי לפי החלק במדידה, ו־CSV.
 */

export const METRICS = ["requests", "fn_ms", "db_queries", "db_ms", "db_bytes", "blob_put_bytes", "ai_calls", "ai_in_tokens", "ai_out_tokens", "mails", "wa_messages", "ci_minutes"] as const;
export type Metric = (typeof METRICS)[number];

/** מדד שהערך שלו הוא תמונה (נפח), לא צבירה: בחודש לוקחים את האחרון */
export const SNAPSHOT_METRICS: readonly string[] = ["db_bytes"];

export type UnitPrice = { metric: string; provider: string; price: number; per: number; currency: string; note: string };
export type CostLine = { metric: string; provider: string; qty: number; cost: number; currency: string };
export type PlantCost = { plantId: string; name: string; usage: Record<string, number>; lines: CostLine[]; total: number; byProvider: Record<string, number> };

const round = (n: number, d = 6) => Math.round(n * 10 ** d) / 10 ** d;

/** שורות העלות של מפעל אחד. מדד בלי מחיר — שורה בכמות, עלות 0 */
export function costLines(usage: Record<string, number>, prices: UnitPrice[]): CostLine[] {
  const byMetric = new Map(prices.map((p) => [p.metric, p]));
  const lines: CostLine[] = [];
  for (const metric of Object.keys(usage)) {
    const qty = Number(usage[metric]) || 0;
    if (!qty) continue;
    const p = byMetric.get(metric);
    const cost = p && p.per > 0 ? (qty / p.per) * p.price : 0;
    lines.push({ metric, provider: p?.provider ?? "", qty: round(qty, 3), cost: round(cost), currency: p?.currency ?? "USD" });
  }
  return lines.sort((a, b) => METRICS.indexOf(a.metric as Metric) - METRICS.indexOf(b.metric as Metric));
}

export function plantCost(plantId: string, name: string, usage: Record<string, number>, prices: UnitPrice[]): PlantCost {
  const lines = costLines(usage, prices);
  const byProvider: Record<string, number> = {};
  for (const l of lines) byProvider[l.provider || "other"] = round((byProvider[l.provider || "other"] ?? 0) + l.cost);
  return { plantId, name, usage, lines, total: round(lines.reduce((s, l) => s + l.cost, 0)), byProvider };
}

/**
 * חשבון אמיתי של ספק (Vercel / Neon) לחודש, מחולק בין המפעלים לפי החלק של כל אחד בעלות המשוערת של אותו ספק.
 * אין מדידה בכלל — הכל על הפלטפורמה ("").
 */
export function distribute(actual: number, estimates: Record<string, number>): Record<string, number> {
  const total = Object.values(estimates).reduce((s, v) => s + Math.max(0, v), 0);
  if (!(actual > 0)) return {};
  if (total <= 0) return { "": round(actual) };
  const out: Record<string, number> = {};
  for (const [plant, v] of Object.entries(estimates)) out[plant] = round((actual * Math.max(0, v)) / total);
  return out;
}

/** "YYYY-MM" תקין, או החודש הנוכחי (שעון ישראל) */
export function monthOf(value: unknown, now: Date = new Date()): string {
  if (typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return value;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit" }).format(now);
  return parts.slice(0, 7);
}

export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  return { from: `${month}-01`, to: `${next}-01` };
}

const csvCell = (v: string | number) => {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** CSV: שורה לכל מפעל ומדד, ושורת סיכום לכל מפעל */
export function costCsv(month: string, plants: PlantCost[]): string {
  const rows: (string | number)[][] = [["month", "plant_id", "plant", "metric", "provider", "qty", "cost", "currency"]];
  for (const p of plants) {
    for (const l of p.lines) rows.push([month, p.plantId, p.name, l.metric, l.provider, l.qty, l.cost, l.currency]);
    rows.push([month, p.plantId, p.name, "total", "", "", p.total, "USD"]);
  }
  return `\uFEFF${rows.map((r) => r.map(csvCell).join(",")).join("\n")}\n`;
}

/** היום בשעון ישראל, YYYY-MM-DD */
export function israelDay(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
