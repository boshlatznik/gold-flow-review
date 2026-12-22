/**
 * Which model reads a format (design §5, docs/specs/intake-learning-build.md §5; CTO 26.11.2026): the cheapest and then the fastest
 * model whose truth score is at or above the target over at least three saved orders of that format, checked again on every saved order until ten. Until there is such a model, the choice
 * stays as it was (the highest score once three models answered: compare.server.ts).
 *
 * Pure: no database and no prices here. The numbers come from order_model_reads (model-choice.server.ts): `orders` — saved orders of
 * the format this model's read was scored against; `avgTruth` — the average of those scores, 0..100; `avgCostUsd` — the average of
 * the reads that have a known cost (null — none has: unknown is never zero); `avgMs`; `timeouts` — how many of the model's last
 * attempts on this format did not answer in time.
 */
export type ModelStat = { model: string; orders: number; avgTruth: number; avgCostUsd: number | null; avgMs: number; timeouts: number };

/** the truth score a model must reach, of 100 (the plant's setting starts here) */
export const CHOICE_TARGET = 95;
/** saved orders of the format a model must have been scored against (owner 26.11 via the CTO: 3, not 10 — "מנגנון משתפר מהפעם הראשונה") */
export const CHOICE_MIN_ORDERS = 3;
/**
 * Until a model has this many saved orders of a format, every read it makes of that format is kept and scored against the saved order,
 * and the choice is made again on that save: a model that falls under the target loses the format at once
 */
export const CHOICE_WATCH_ORDERS = 10;
/** a model's last attempts on a format that are looked at for a timeout */
export const CHOICE_TIMEOUT_WINDOW = 10;

export type ChoiceMode = "off" | "shadow" | "on";
export const asChoiceMode = (v: unknown): ChoiceMode => (v === "shadow" || v === "on" ? v : "off");
export const asTarget = (v: unknown): number => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 50 && n <= 100 ? n : CHOICE_TARGET;
};

/** May this model be chosen at all: it did not time out lately, it has enough saved orders, and it reaches the target */
export function goodEnough(s: ModelStat, target = CHOICE_TARGET, minOrders = CHOICE_MIN_ORDERS): boolean {
  return s.timeouts === 0 && s.orders >= minOrders && s.avgTruth >= target;
}

/**
 * The cheapest good model, then the fastest; a model with no known cost comes after every model that has one (it may be the
 * dearest). null — no model is good enough yet: the caller keeps today's choice.
 */
export function cheapestGood(stats: ModelStat[], opts: { target?: number; minOrders?: number } = {}): ModelStat | null {
  const ok = stats.filter((s) => s.model && s.model !== "quick" && goodEnough(s, opts.target ?? CHOICE_TARGET, opts.minOrders ?? CHOICE_MIN_ORDERS));
  if (!ok.length) return null;
  return [...ok].sort((a, b) => {
    if (a.avgCostUsd !== b.avgCostUsd) {
      if (a.avgCostUsd === null) return 1;
      if (b.avgCostUsd === null) return -1;
      return a.avgCostUsd - b.avgCostUsd;
    }
    return a.avgMs - b.avgMs || a.model.localeCompare(b.model);
  })[0]!;
}
