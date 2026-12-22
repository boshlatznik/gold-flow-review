/**
 * Grounding of the vision model's menu reading (bug 9.12.2026: one written line "טורטיה …" came back as two dishes, both tortillas,
 * because the handwriting index has both). Pure rules, no database, no network, no imports but types.
 *
 * The model returns, per dish, what is actually written (`written`) and the line's box. Nothing reaches the menu on the strength of the
 * index or the known-dishes list alone:
 *   (a) one written line gives at most ONE dish (same written text, or overlapping boxes, with different dishes = a conflict: the best
 *       match is kept, a tie goes to "unclear");
 *   (b) an item whose `written` does not match its dish (exact, a known variant from the index, or a close edit distance on the letters)
 *       goes to "unclear" (or is dropped when it only repeats a line that already has a dish, or has no box to ask about);
 *   (c) a dish is never added only because it is in the index.
 */
import type { CATEGORIES, Transcribed } from "./automation";

type Key = keyof typeof CATEGORIES;
type Box = { x: number; y: number; w: number; h: number };
type Item = Transcribed["categories"][number]["items"][number];
type Index = { dish: string; variants: string[] }[];

export type Dropped = { he: string; written: string; why: "conflict" | "repeats-line" | "no-line" };
export type Grounded = {
  /** what may reach the menu: only dishes whose written text matches them. `unclear` holds every line to ask the restaurant about */
  read: Transcribed;
  /** items that were not added, and why (for the owner) */
  dropped: Dropped[];
  /** distinct lines the model reported (kept dishes + lines to ask about + dishes with no line of their own) and how many became dishes */
  lines: number;
  kept: number;
};

/** below this share of grounded lines the reading is not trusted at all: nothing is written, the owner gets the photo */
export const MIN_GROUNDED = 0.7;
export const readingTrusted = (g: Pick<Grounded, "lines" | "kept">) => g.lines > 0 && g.kept / g.lines >= MIN_GROUNDED;

/**
 * Several photos in one morning: the photo that has a category defines that category; a later photo never wipes a category it does not
 * contain (and never invents one). `present` = names of the categories the photo actually had dishes in; the others keep what is there.
 */
export function mergeByCategory<T extends { name: string }>(existing: T[], fresh: T[], present: Set<string>, order: string[]): T[] {
  const by = (list: T[], name: string) => list.find((c) => c.name === name);
  const names = [...new Set([...order, ...existing.map((c) => c.name), ...fresh.map((c) => c.name)])];
  return names.flatMap((n) => {
    const pick = present.has(n) || !by(existing, n) ? (by(fresh, n) ?? by(existing, n)) : by(existing, n);
    return pick ? [pick] : [];
  });
}

/** letters only: no quotes, geresh, punctuation or spacing differences */
export const letters = (s: string) => s.normalize("NFC").replace(/[֑-ׇ]/g, "").replace(/["'׳״`´’‘“”.,;:!?()\-–־_/\\]/g, "").replace(/\s+/g, " ").trim();

export function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length]!;
}

/** how many wrong letters a reading may have and still be "the same dish written a little differently" */
const allowed = (len: number) => (len >= 8 ? 2 : len >= 4 ? 1 : 0);

/** 0 = written exactly (the dish name or a known variant of it); 1, 2 = that many letters off; null = not this dish */
export function matchRank(written: string, dish: string, variants: string[]): number | null {
  const w = letters(written);
  if (!w) return null;
  const forms = [dish, ...variants].map(letters).filter(Boolean);
  if (forms.some((f) => f === w)) return 0;
  const best = Math.min(...forms.map((f) => editDistance(w, f)));
  return best <= allowed(Math.max(w.length, ...forms.map((f) => f.length))) ? best : null;
}

const area = (b: Box) => b.w * b.h;
/** two boxes on the same line: the overlap is over half of the smaller one */
export function sameLine(a: Box, b: Box): boolean {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return false;
  return (w * h) / Math.min(area(a), area(b)) > 0.5;
}

type Cand = { key: Key; item: Item; w: string; rank: number | null; raw: Item };
const sameSpot = (a: Cand, b: Cand) => (a.w !== "" && a.w === b.w) || (a.item.box !== undefined && b.item.box !== undefined && sameLine(a.item.box, b.item.box));

export function groundTranscription(t: Transcribed, index: Index): Grounded {
  const variantsOf = (dish: string) => index.filter((e) => e.dish === dish).flatMap((e) => e.variants);
  // a line written exactly like a dish of the index (its name or a known variant) is that dish, whatever name the model gave it
  const canon = (item: Item): Item => {
    const hit = index.find((e) => matchRank(item.written ?? "", e.dish, e.variants) === 0);
    return hit && hit.dish !== item.he ? { ...item, he: hit.dish } : item;
  };
  const cands: Cand[] = t.categories.flatMap((c) =>
    c.items.map((raw) => {
      const item = canon(raw);
      return { key: c.key, item, w: letters(item.written ?? ""), rank: matchRank(item.written ?? "", item.he, variantsOf(item.he)), raw };
    }),
  );
  const dropped: Dropped[] = [];
  const drop = (c: Cand, why: Dropped["why"]) => dropped.push({ he: c.item.he, written: c.item.written ?? "", why });

  // (a) among the items that match what they say: one line, one dish. The closest reading wins; a tie is not decided by us
  const matched = cands.filter((c) => c.rank !== null);
  const kept = new Set<Cand>();
  const ungrounded = cands.filter((c) => c.rank === null);
  const seen = new Set<Cand>();
  for (const c of matched) {
    if (seen.has(c)) continue;
    const group = [c];
    seen.add(c);
    for (let i = 0; i < group.length; i++) for (const o of matched) if (!seen.has(o) && sameSpot(group[i]!, o)) {
        seen.add(o);
        group.push(o);
      }
    const dishes = new Set(group.map((g) => g.item.he));
    if (dishes.size === 1) {
      group.forEach((g) => kept.add(g));
      continue;
    }
    const best = Math.min(...group.map((g) => g.rank!));
    const winners = new Set(group.filter((g) => g.rank === best).map((g) => g.item.he));
    if (winners.size === 1) {
      for (const g of group) {
        if (g.rank === best) kept.add(g);
        else drop(g, "conflict");
      }
    } else ungrounded.push(...group);
  }

  // (b) what does not match its writing: a question to the restaurant, unless that line already has its dish
  const unclear: Transcribed["unclear"] = [...t.unclear];
  const asked: { w: string; box?: Box }[] = [];
  for (const c of ungrounded) {
    if ([...kept].some((k) => sameSpot(c, k))) {
      drop(c, "repeats-line");
      continue;
    }
    const box = c.item.box;
    if (!box) {
      drop(c, "no-line");
      continue;
    }
    if (asked.some((a) => (a.w !== "" && a.w === c.w) || (a.box && sameLine(a.box, box)))) continue;
    asked.push({ w: c.w, box });
    unclear.push({ category: c.key, before: "", after: "", written: (c.item.written ?? "").slice(0, 80), box });
  }

  const keptRaw = new Map([...kept].map((k) => [k.raw, k.item]));
  const categories = t.categories.map((c) => ({ ...c, items: c.items.flatMap((i) => (keptRaw.has(i) ? [keptRaw.get(i)!] : [])) }));
  return { read: { categories, unclear }, dropped, kept: keptRaw.size, lines: keptRaw.size + (unclear.length) + dropped.filter((d) => d.why === "no-line").length };
}
