// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// The style of a photographed blank by its folds (owner, 25.10.2026: recognise a known box "by the crease positions
// and the general shape", whatever its cut details; the same day W8133, our `tray` at 129/129/35, came back as the 4
// corners' gusset die at 269 x 199 x 35).
//
// The model describes the blank as a grid of panels and folds (blank.mjs: cols, rows, cells, cutBetween, and the
// extra folds in `lines`). That grid is drawn as a die and every style the model may name is fitted to it by its
// folds (truth.mjs): the style whose folds lie on the photo's folds, both ways, is the box, with the sizes that put
// them there (crease to crease, as the style defines them - the model's own L / W / D convention no longer matters).
// Cut details never enter: the description's holes, notches and cut lines are left out, so a window, a scalloped
// edge or a half-moon cut does not stop a match.
//
// The folds confirm or correct the model; they do not replace its judgement of what kind of box it is:
// - the model's own style (exact or partial) is fitted first, from its sizes: if its folds match, it is the box;
// - if not, another style replaces it only from the same family, a tray for a tray, a tube for a tube. A glued tube
//   and a tray can share the very same folds: the 20.10 lid tray with lock ears (tuck, lid, back wall, base, front
//   wall, flaps beside the last three) is fold for fold a straight tuck end laid on its side (glue flap, L, W, L, W),
//   and only the glue tells them apart - which the model sees, and the price depends on;
// - a model that said "none" is not given a style by the folds (owner, 20.10.2026: an unknown box is never forced
//   into the nearest style).
// No decision: style null, and the caller keeps the model's answer.
import { STYLES, generateUnit } from './index.mjs';
import { normalizeBlank } from './blank.mjs';
import { prepareRef, fitStyle, fitFolds, structureOf } from './truth.mjs';
import { flatten } from '../geom.mjs';

/** the style the model named is confirmed by the photo's grid: this share of each side's fold length within 2.5 mm of
 *  the other's, and the mean distance between the folds within foldMean mm (a photo grid is read to a mm or two) */
export const PHOTO_FOLDS = { cover: 0.85, foldMean: 2.5 };
/** another style replaces the model's only on folds that agree all but completely (W8133 against the tray: 1.00 / 1.00,
 *  0.1 mm); the 20.10 lid tray with vents comes within 0.88 of the mailer and stays the model's (owner, 20.10.2026: an
 *  unknown box is not forced into a near style) */
export const REPLACE = { cover: 0.95, foldMean: 1.5 };
/** ... and clearly better than the model's own style: its smaller cover this much higher (W8133: 1.00 against 0.18), so
 *  a rough grid cannot flip a good answer; when they are close, the model's answer stays */
export const REPLACE_MARGIN = 0.15;
/** diagonal folds (gusset corners, 45° glue folds): short next to a blank's long folds, so the length-weighted cover
 *  barely sees them, yet they make another box (the 20.10 lid tray with lock ears came within 0.86 of the glued 4
 *  corners, whose 45° folds it has none of). Under DIAG_MIN mm a blank has none to speak of; otherwise both sides need
 *  them, the smaller at least DIAG_SHARE of the larger. Partial cuts count (the tort's gusset diagonals are). */
export const DIAG_MIN = 30;
const DIAG_SHARE = 0.5;

/** glued tubes with end closures; every other style is a one-piece tray or box with its base in the middle */
export const TUBES = new Set(['ste', 'rte', 'crash', 'sealEnd', 'snapLock', 'sleeve', 'pillow']);
const family = (style) => (TUBES.has(style) ? 'tube' : 'tray');

const r1 = (v) => Math.round(v * 10) / 10;
const photoStyles = () => Object.entries(STYLES).filter(([, s]) => !s.hidden || s.photo).map(([id]) => id);
// the folds' cover, the weaker of the two ways, by length and by count with angles (owner, 25.10.2026: "מספר הקפלים
// והזוויות שלהם, לפחות 85% בשני הכיוונים"; truth.mjs structureOf: each fold matched by a fold at the same angle)
const minCover = (m) => Math.min(m.coverDie, m.coverOurs, m.countDie ?? 1, m.countOurs ?? 1);
/** a unit's diagonal folds (crease or partial cut), total mm; DIAG_MIN and up is a blank with diagonal folds. Diagonal:
 *  25°-65° off the axes - a gusset or a 45° glue fold, not a sloped wall's fold (the tray's 12°, the ear tray's 10°) */
export const diagLen = (unit) => unit.geom.filter((g) => g.role === 'crease' || g.role === 'partial').flatMap((g) => flatten(g.cmds, 0.2))
  .filter(([a, b, c, d]) => { const ang = (Math.abs(Math.atan2(d - b, c - a)) * 180) / Math.PI % 90; return ang >= 25 && ang <= 65; })
  .reduce((t, [a, b, c, d]) => t + Math.hypot(c - a, d - b), 0);
const sameDiagonals = (a, b) => Math.max(a, b) < DIAG_MIN || Math.min(a, b) / Math.max(a, b) >= DIAG_SHARE;
const passes = (r, t = PHOTO_FOLDS) => !!r && minCover(r.m) >= t.cover && r.m.foldMean <= t.foldMean && r.diagOk;
const better = (a, b) => (a.diagOk !== b.diagOk ? (a.diagOk ? -1 : 1)
  : Math.abs(minCover(a.m) - minCover(b.m)) > 0.02 ? minCover(b.m) - minCover(a.m) : a.m.foldMean - b.m.foldMean);

/** the photo's grid as a die: panels and folds only (holes, notches and cut lines left out) */
export function gridUnit(description) {
  const d = normalizeBlank(description);
  return generateUnit('photoBlank', { description: { ...d, holes: [], notches: [], lines: (d.lines || []).filter((l) => l.role === 'crease' || l.role === 'partial') } });
}

// a style fitted to the photo's grid; onFolds: fitted again on the folds alone (truth.mjs fitFolds), since the grid's
// cut lines are only a sketch - the better of the two by its folds
function fit(ref, style, guesses, opts, photoDiag, onFolds = false) {
  const f = fitStyle(ref, style, guesses, opts);
  if (!f?.all) return null;
  const res = (g) => {
    const u = generateUnit(style, g.all), diag = diagLen(u);
    return { style, params: g.params, all: g.all, m: g.structure || structureOf(ref, u, g.k), diag, diagOk: sameDiagonals(photoDiag, diag) };
  };
  let r = res(f);
  if (onFolds) { try { const ff = fitFolds(ref, f); if (ff?.all) { const r2 = res(ff); if (better(r2, r) < 0) r = r2; } } catch { /* keep the full fit */ } }
  return r;
}

/**
 * description: the model's blank description; guess: its answer { style, L, W, D }, the style it named (exact or
 * partial) fitted first. Returns { style (the box by its folds; null = no decision), params (the fitted sizes), folds:
 * { mean, cover: [photo, style] }, said (the model's style or null), changed (another style of the same family
 * replaced it), ranked: the styles looked at, nearest first, ms, error }.
 */
export function matchFolds(description, guess = {}) {
  const t0 = Date.now();
  const said = STYLES[guess?.style] && (!STYLES[guess.style].hidden || STYLES[guess.style].photo) ? guess.style : null;
  const out = (best, ranked = [], error = '') => ({
    style: best ? best.style : null,
    params: best ? Object.fromEntries(Object.entries(best.params).map(([k, v]) => [k, typeof v === 'number' ? r1(v) : v])) : null,
    folds: best ? { mean: best.m.foldMean, cover: [best.m.coverDie, best.m.coverOurs] } : null,
    said, changed: !!best && best.style !== said,
    ranked: ranked.slice(0, 5).map((r) => ({ style: r.style, cover: Math.round(minCover(r.m) * 1000) / 1000, foldMean: r.m.foldMean, diagonals: r.diagOk })),
    ms: Date.now() - t0, error,
  });
  if (!said) return out(null, [], 'המודל לא זיהה סגנון: לקופסה לא מוכרת הקפלים לא קובעים סגנון');
  if (!description?.cells?.length || !description?.cols?.length || !description?.rows?.length) return out(null, [], 'אין תיאור של הקפלים');
  let ref, photoDiag;
  try { const u = gridUnit(description); ref = prepareRef(u); photoDiag = diagLen(u); } catch (e) { return out(null, [], String(e.message || e)); }
  if (!ref.crease.length) return out(null, [], 'אין קפלים בתיאור');
  const tryFit = (style, guesses, opts, onFolds) => { try { return fit(ref, style, guesses, opts, photoDiag, onFolds); } catch { return null; } };
  const refine = (q) => tryFit(q.style, [{ ...q.all }], { fast: true }, true) || q;
  const promising = (q) => q.diagOk && minCover(q.m) >= 0.5;
  // 1. the model's style, from its sizes (a quick look, then in full and on the folds): its folds match - it is the box
  let own = tryFit(said, [{ L: guess.L, W: guess.W, D: guess.D }], { quick: true });
  if (own) { own = refine(own); if (passes(own)) return out(own, [own]); }
  // 2. the other styles of its family at a quick look; the nearest refined in full, one by one, until one matches
  const quick = [own, ...photoStyles().filter((st) => st !== said && family(st) === family(said)).map((st) => tryFit(st, [], { quick: true }))]
    .filter(Boolean).sort(better);
  const done = [];
  const ownCover = own ? minCover(own.m) : 0;
  const replaces = (r) => r.style !== said && passes(r, REPLACE) && minCover(r.m) - ownCover >= REPLACE_MARGIN;
  for (const q of quick.slice(0, 3)) {
    if (!promising(q)) break;
    const f = q === own ? own : refine(q);
    done.push(f);
    if (replaces(f)) break;
  }
  const ranked = [...done, ...quick.filter((q) => !done.some((f) => f.style === q.style))].sort(better);
  return out(ranked.find(replaces) || null, ranked);
}
