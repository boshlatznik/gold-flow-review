// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Photo -> suggested style and approximate inside dimensions (Claude vision).
// This only PRE-FILLS the generator form; the user confirms every number. No production geometry
// is taken from pixels (a hand-held photo is good for roughly ±1-2 mm at best).
//
// HOOK: needs ANTHROPIC_API_KEY (or ANTHROPIC_AUTH_TOKEN) in the server's environment. Without it
// suggestFromPhoto() returns { configured: false } and the UI shows the manual form only.
// Model override: GOLD_NEST_VISION_MODEL.
import { STYLES as ALL_STYLES } from './styles.mjs';
import { BLANK_SCHEMA, normalizeBlank, buildBlank } from './blank.mjs';
import { applySkill, skillPrompt, correctSize } from './skill.mjs';
import { matchFolds, TUBES, diagLen, DIAG_MIN } from './structure.mjs';
import { generateUnit } from './index.mjs';
import { photoSilhouette } from './silhouette.mjs';
import { shapeEvidence, SHAPE, ALONE } from './outline-match.mjs';
import { holesInWords } from './holes.mjs';

// the styles the model may name (a hidden style, such as the die described from a photo, is not one of them; a style
// hidden from the list but still told apart in a photo, such as the 4 corners' gusset die lidTray, is)
const STYLES = Object.fromEntries(Object.entries(ALL_STYLES).filter(([, s]) => !s.hidden || s.photo));

export const photoConfigured = () => false; // GOLD FLOW: always called with a call (photo.server.ts)

export const MEDIA = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

// A photo of a box that matches one of the generator's styles (a known die line: a tuck box, a tray, BIO, 4 or 6
// corners, ...) is recognised as that style, and only its sizes are read; the die is then built by the style.
// Every style in STYLES is offered to the model, with the hand-written cues below where they exist and, for any
// other style (added later), its own Hebrew name, description and size labels. A blank that matches none of
// them is reported as NONE: the screen says so and fills nothing, rather than forcing the nearest style.
export const NONE = 'none';

const CUES = {
  ste: 'straight tuck end (top and bottom tuck lids hinged on the same body panel)',
  rte: 'reverse tuck end (top and bottom tuck lids on opposite body panels)',
  crash: 'tuck top + crash-lock / auto bottom (four bottom flaps, two with 45-degree glue creases)',
  mailer: 'one-piece mailer (base in the middle, rolled double end walls, lid with front tuck, FEFCO 0427-like)',
  sleeve: 'open tube, no end flaps (may have a thumb notch at one end)',
  pillow: 'two panels and a glue flap, each end closed by two curved flaps (one with a notch, one with a round tab), curved creases bowing into the body',
  trayEars: 'open tray, base in the middle, four single sloped walls, the two long walls carry a small ear at each end (glued onto the short walls when erected); no fold-in flaps',
  tray: 'square/rectangular base in the middle, a sloped wall on each of the four sides, each wall with a second panel beyond a fold crease (folds inside to make a double wall), and four corner ears on the left/right outer panels',
  bio: 'BIO take-away tray or box: base in the middle, four walls whose corners are folded gussets (diagonal creases between neighbouring walls), two lid flaps on opposite walls, one with finger notches on its edge and one with lock slots; flat (walls about 40), deep with walls leaning out (about 75), or deep and square (about 150x150x90 outside), or the burger box with angular lid halves (one with a round tab, one with a lock slot), often drawn at 45 degrees - all are this one style',
  bioShnitzel: 'BIO take-away tray: base in the middle, four shallow walls (about 40) whose corners are folded gussets (diagonal creases between neighbouring walls), two lid flaps on opposite long walls, one with finger notches on its edge and one with lock slots; rectangular',
  bio3: 'BIO take-away tray like bioShnitzel but deep (walls about 75) with walls leaning out',
  bioPack: 'BIO take-away box: deep square box (about 150x150x90 outside), walls leaning out, gusseted corners, lid flaps',
  corners4: 'glued corner tray ("4 corners"): base in the middle; glue ears only at the ends of the front and back walls (none on the side walls); each side wall has a 45-degree fold from each base corner starting at a small V notch, the two folds of one wall usually meeting near the middle of its outer edge; often a rim strip along the side walls\' outer edge; usually a lid on the back wall with a rounded tuck, a lock slit in the tuck, and two small V notches in the front wall\'s top edge',
  gussetTray: 'tray with gusset corners and double walls: base in the middle, four walls, each wall with a second (fold-in) panel beyond a crease, the corners between neighbouring walls are folded gussets (a diagonal crease in each corner square, no ears), 15 mm lock tabs at the ends of the long sides (sometimes all four); often a lid of the same construction, 5 mm larger',
  rolledTray: 'tray with rolled double long walls: base in the middle; the two long walls each continue over a narrow flat rim into a second panel that folds down inside and locks with tabs into slots in the base; the two ends are single walls with ears wrapping the corners; often deep, often with a separate lid with rounded flaps',
  hollowTray: 'tray with hollow (buffer) walls: base in the middle; on every side a wall, then a narrow flat rim strip between two creases, then a second panel folding down inside with a lock tab at its end; small ears at the corners; a LOCK tray is the same with a wide rim frame that a plastic lid snaps onto',
  snapLock: 'tuck top with a 1-2-3 snap-lock bottom: a glued tube of 4 panels; on top a tuck lid with dust flaps; at the bottom four flaps with curved cut-outs that interlock (no glue, no diagonal glue creases - that would be crash)',
  sealEnd: 'seal-end / glue-end carton (cereal, falafel, ice cream boxes): a glued tube of 4 panels; at BOTH ends two big flaps on the wide panels and two smaller dust flaps on the narrow ones, all glued shut; no tuck lid, no thumb notch, no interlocking cut-outs',
  earBox: 'ear box (מארז אוזניים): the rolled-wall tray (long walls rolling over a rim into a second panel that locks into the base; single end walls with corner ears) with a lid hinged on its back wall; the lid has a big rounded ear on each side and a front flap with two thumb notches; NOT the mailer (the mailer has no rolled long walls locking into slots)',
  lidTray: 'tray with a hinged lid and tuck: base in the middle, a front and a back wall, the lid hinged on the back wall (as deep as the base) with a tuck on its front edge, and side walls with gusset triangles (45-degree folds from each base corner) so the corners close without glue; food trays and bakery boxes (vent slots or handle holes are options of this style)',
  tort: 'tort / cake box with the lid on the back wall, one piece in a row: tuck with two thumb-notch bulges on its crease, lid front panel, lid (its side panels deep, each with a long diagonal partial-cut line from the back corner and a small tip flap, and a flap with a lock slot at the front end), high back wall with trapezoid side flaps, base with low side walls (a rounded corner at the back end, a diagonal at the front end), low front wall with trapezoid side flaps',
  corners6: 'glued corner box ("6 corners"): the same bottom as corners4, but the lid has skirts: a front skirt with ears, and side skirts with a 45-degree fold near the front, cut back at about 30 degrees near the hinge',
};

const MEASURE = {
  'ste,rte,crash,sleeve': 'body panels are L, W, L, W and D is the body height between the top and bottom creases. Report INSIDE sizes: crease-to-crease minus one board thickness. L is the wider body panel.',
  mailer: 'base L x W and wall height D, inside sizes (crease-to-crease minus one board thickness).',
  pillow: 'W = width of the panel next to the glue flap (crease to crease), L = body length between the corners where the vertical creases end; no subtraction.',
  trayEars: 'like tray - L x W = the base between its creases, D = wall height (base crease to the outer edge).',
  bio: 'L x W = the base between its creases (L along the lid flaps\' hinge), D = the wall between the base crease and the wall\'s outer crease; no subtraction.',
  tray: 'report the crease-to-crease sizes as they are (no subtraction): L x W = the base between its four creases, D = one wall panel (base crease to the fold crease).',
  gussetTray: 'L x W = the base between its creases, D = the wall between the base crease and the fold-in crease; no subtraction.',
  rolledTray: 'L = the base between the hinges of the long walls, W = the base between the hinges of the end walls, D = the long wall (base crease to the rim); no subtraction.',
  hollowTray: 'L x W = the base between the walls’ hinges, D = the wall (base crease to the rim); also give the rim width in notes; no subtraction.',
  snapLock: 'L and W = the two body panels between their creases (L the wider), D = the body between the top and bottom creases; no subtraction.',
  sealEnd: 'L and W = the two body panels between their creases (L the wider: the one carrying the big flaps), D = the body between the top and bottom creases; no subtraction.',
  earBox: 'L = the base between the hinges of the long walls, W = the base between the hinges of the end walls, D = the long wall (base crease to the rim); no subtraction.',
  lidTray: 'L = the base along the front wall, W = the base from front to back (the lid is as deep), D = the front / back wall; all crease to crease, no subtraction.',
  tort: 'L = the lid between its creases (lid front crease to back wall crease), W = the lid / base across, D = the back wall height; all crease to crease, no subtraction. The base is about L + 1, the front wall lower than D (45 for D 70).',
  'corners4,corners6': 'L = the base along the front wall, W = the base along the side walls, D = the wall height; all crease to crease, no subtraction.',
};

const plain = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const described = new Set(Object.keys(MEASURE).flatMap((k) => k.split(',')));
const styleLines = Object.entries(STYLES).map(([id, s]) => `- ${id}: ${CUES[id] || `${plain(s.name)}. ${plain(s.desc)}`}`).join('\n');
const measureLines = [
  ...Object.entries(MEASURE).map(([ids, text]) => `- ${ids.split(',').join(', ')}: ${text}`),
  // styles without a hand-written rule: their own size labels say where each size is taken
  ...Object.entries(STYLES).filter(([id]) => !described.has(id)).map(([id, s]) => `- ${id}: ${s.params.filter((p) => p.main && /^[LWD]$/.test(p.key)).map((p) => `${p.key} = ${plain(p.label)}`).join('; ')}; as the style's description says (crease to crease unless it says otherwise).`),
].join('\n');

// Recognising a style (owner, 20.10.2026: an unknown blank came back as a known style). The model first lists the
// blank's parts, then names the closest style and says how it fits; only an exact fit with nothing unexplained is
// "known" (readSuggestion). A part the style's own description names (BIO / tort notches and lock slots, the
// 4-corner V notches) is part of the style; anything else - handle or cup holes, extra slots, partitions, extra
// panels or flaps - is unexplained, and the blank is not that style.
export const FITS = ['exact', 'partial', 'none'];

// The blank's grid comes first, before any style is named (owner's W8133 photo, 25.10.2026: a fast model that named
// the style first then "described" that style's blank - a lid, a tuck, vent slots the photo does not have - instead of
// the tray in the photo; a model writes the JSON in this order, so what it sees is fixed before what it decides).
export const SCHEMA = {
  type: 'object',
  properties: {
    overall: {
      type: 'object',
      description: 'the whole blank, edge to edge, in mm: from a handwritten size whose arrows run from one edge of the blank to the other, or from the ruler; 0 when the photo shows neither',
      properties: { w: { type: 'number', description: 'left edge to right edge' }, h: { type: 'number', description: 'top edge to bottom edge' } },
      required: ['w', 'h'],
      additionalProperties: false,
    },
    blank: BLANK_SCHEMA,
    features: { type: 'array', items: { type: 'string' }, description: 'Hebrew, short: every distinct part of the blank - body panels, walls, base, lid, tucks, flaps, ears, gussets / diagonal folds, glue flaps, and every hole, slot, notch, handle, window or partition' },
    style: { type: 'string', enum: [...Object.keys(STYLES), NONE] },
    fit: { type: 'string', enum: FITS, description: 'exact = every part of the blank is a part of that style (by its description) and none of the style is missing; partial = it resembles the style but has parts the style lacks or lacks parts the style has; none = no style is close' },
    unexplained: { type: 'array', items: { type: 'string' }, description: 'Hebrew: the parts of the blank that the chosen style does not have (by its description); empty only when fit is exact' },
    L: { type: 'number', description: 'inside length, mm (the wider body panel)' },
    W: { type: 'number', description: 'inside width, mm (the narrower body panel)' },
    D: { type: 'number', description: 'inside depth / height, mm (body panel height between top and bottom creases)' },
    caliper: { type: 'number', description: 'board thickness estimate, mm' },
    rulerFound: { type: 'boolean' },
    confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
    notes: { type: 'string', description: 'short note in Hebrew: what was measured, what is uncertain' },
  },
  required: ['overall', 'blank', 'features', 'style', 'fit', 'unexplained', 'L', 'W', 'D', 'caliper', 'rulerFound', 'confidence', 'notes'],
  additionalProperties: false,
};

export const PROMPT = `The photo shows an unfolded (flat) folding carton or corrugated box blank, photographed next to a ruler.
Identify which of the known die-line styles below it is, and estimate its dimensions from the blank, using the ruler
for scale. The die is then built from the style with your sizes, so a wrong style gives a wrong die: pick the style
by its structure (panels, walls, flaps, ears, gussets, lid, closures), not by its print or proportions.

Work in this order:
0. "overall": the whole blank's width and height, edge to edge: a handwritten size whose arrows run from one edge of
   the blank to the other is the overall size (not a panel's), or read it from the ruler; 0 when neither shows it.
1. "blank" next, before you think of any style: describe the blank exactly as the photo shows it (below) - its
   grid of panels and folds, with every fold line where you see it, the columns and rows read from the ruler and
   the handwritten sizes and adding up to the blank's overall width and height. Describe only what is in the photo:
   no part because a style would have it. The system checks the style by this grid's folds, so it must be right.
2. "features": list every part of the blank (in Hebrew, short): body panels, walls, base, lid, tucks, flaps, ears,
   gussets or diagonal folds, glue flaps, and every hole, slot, notch, handle, window or partition.
3. Compare those parts with each style's construction as described below. A style fits only if the blank has that
   style's construction AND every part of the blank is a part of that style. Notches, slots and holes that the
   style's description names belong to it; any other hole, handle, slot, partition, extra panel or extra flap does
   not, and neither does a missing part the style must have.
4. "style": the closest style, or "${NONE}" when no style is close. "fit": "exact" only when every part of the
   blank is explained by that style and nothing of the style is missing; "partial" when it resembles the style but
   is not it; "none" with style "${NONE}". "unexplained": the blank's parts that the chosen style does not have
   (empty only for "exact"). When unsure, it is not "exact". If the blank is not exactly one of the styles, still
   estimate L / W / D as well as you can and say in "notes" what kind of box it is: its die line is then drawn
   from your description, so every cut must be there too.

Describing the blank ("blank"). Always the grid of panels and folds; when the blank is not exactly one of the styles,
also every cut, since each is a knife: the outline, every hole, vent, handle, window and slot, every slit and lock
cut, every notch. Cut details (a window, a scalloped or wavy edge, half-moon or thumb cuts, holes) never change which
style the blank is: the style is decided by its panels and folds.
- Lay the blank on a grid: "cols" are the widths of the columns left to right, "rows" the heights top to bottom, in
  mm. Put a column or row edge wherever two panels meet (a fold) and wherever a panel's edge lines up with others.
  The columns add up to the blank's overall width, the rows to its overall height: check against the ruler and
  any handwritten size (a handwritten "233" across the blank is the sum of the columns it spans).
- "cells": one per panel or flap (base, walls, lid, tuck, ears, glue flaps, rim strips), at its column and row (a
  panel over several grid cells uses colSpan / rowSpan). Two cells that share an edge are folded there, unless they
  are listed in "cutBetween" (an ear next to a side wall, a flap that is cut free from its neighbour).
- A flap narrower than its column: "inset" (mm short of the cell edge on that side). A rounded flap or ear: "round"
  corners (quarter ellipse, dx along the top / bottom edge, dy along the side); a cut corner: "chamfer"; a tapered
  tuck or dust flap: chamfer the two outer corners.
- "holes": centre (cx, cy) in mm from the top-left corner of its cell, length w, width h, angle (degrees,
  clockwise from horizontal; a slot running down to the right is positive). Shapes: slot (rounded ends), oval,
  circle, rect, roundrect. Count them: every vent slot and every handle hole is listed.
- "lines": lock slits and tab cuts inside a panel (role cut), extra folds such as a rim fold or a diagonal gusset
  (crease: every diagonal fold of a gusset corner goes here), partial cuts, perforations; points in mm from the
  top-left corner of the cell.
- "notches": cut-outs on a free edge (thumb notch, V notch, recess), centre "at" in mm from the start of that edge.
- Mirror what is mirrored: matching ears, walls, holes and notches on both sides get the same sizes.

Common blanks that are not exactly one of the styles (from die makers' catalogues, ECMA / FEFCO):
- Tray with a hinged lid and a tuck front (ECMA B20.01): base in the middle; front and back walls; the lid on the
  back wall with a tuck on its front edge (often a lock slit in the tuck); side walls on the base's sides, often with
  a rim fold; ears on the ends of the front and back walls that fold inside the side walls (rounded "lock ears" in
  bakery and food boxes, cut free from the side walls). Food boxes add vent slots in the lid and handle or vent
  holes in the walls.
- Lock-corner bakery box: the same, ears locking into the side walls without glue; sometimes a window in the lid.
- Mailer (FEFCO 0427), sleeve with a tray, crash-lock or tuck boxes with windows, hanger holes or perforations.
Describe what you see; these only help you recognise the parts.

Styles (descriptions in Hebrew are the style's own):
${styleLines}

Handwritten dimensions on the blank or next to it (arrows with numbers) are the user's own measurements,
usually rounded to the millimetre: use them, but where the ruler clearly disagrees, trust the ruler and say so. Use them, and derive the rest from them
(for example a tray with an overall size of 269 and walls of 35 + 35 per side has a base of 269 - 4 x 35 = 129).

Dimensions to report:
${measureLines}
Estimate the board thickness from the visible edge (folding carton 0.3-0.7 mm, E-flute ~1.5 mm, B-flute ~3 mm).
If no ruler is visible, still estimate but set rulerFound false and confidence low.
Write "notes" in Hebrew, one or two short sentences: what you measured and what is uncertain.`;

// ---- several photos of the same box (user, 19.10.2026) ----
// Up to MAX_PHOTOS photos of ONE blank (whole blank, other angle, close-ups of a flap or the ruler) go to the
// model together. It measures each photo on its own and says whether they show the same box; the server then
// checks the per-photo numbers itself (photoMismatch). Any mismatch: the UI warns and does NOT fill the form.
export const MAX_PHOTOS = 6;
/** a dimension may differ between photos by this much (mm, or this share of the size, the larger) */
export const PHOTO_TOL_MM = 3;
export const PHOTO_TOL_PCT = 0.03;

const PER_PHOTO = {
  type: 'object',
  properties: {
    photo: { type: 'integer', description: 'photo number, 1-based, in the order they were given' },
    style: { type: 'string', enum: [...Object.keys(STYLES), NONE] },
    L: { type: 'number', description: 'L measured in THIS photo only, mm; 0 if it cannot be measured in this photo' },
    W: { type: 'number', description: 'W measured in THIS photo only, mm; 0 if it cannot be measured in this photo' },
    D: { type: 'number', description: 'D measured in THIS photo only, mm; 0 if it cannot be measured in this photo' },
    rulerFound: { type: 'boolean' },
    note: { type: 'string', description: 'short Hebrew: what this photo shows' },
  },
  required: ['photo', 'style', 'L', 'W', 'D', 'rulerFound', 'note'],
  additionalProperties: false,
};

export const SCHEMA_MULTI = {
  type: 'object',
  properties: {
    sameBox: { type: 'boolean', description: 'true only if every photo shows the same box blank (same style, same panels and flaps, matching sizes)' },
    mismatch: { type: 'string', description: 'Hebrew: if sameBox is false or sizes disagree - which photos differ and how; empty string otherwise' },
    photos: { type: 'array', items: PER_PHOTO },
    ...SCHEMA.properties,
  },
  required: ['sameBox', 'mismatch', 'photos', ...SCHEMA.required],
  additionalProperties: false,
};

export const promptMulti = (n) => `There are ${n} photos, numbered 1 to ${n} in the order given. They are supposed to show the SAME
unfolded box blank: the whole blank, another angle, or close-ups of a part (a flap, a corner, the ruler).
First decide whether they really show the same box: the same style, the same panels and flaps, and sizes that agree
(within about 3 mm). A different box, a different style, or sizes that clearly disagree means sameBox = false, and
"mismatch" says in Hebrew which photos differ and how.
Then measure EACH photo on its own (in "photos": style and L / W / D as seen in that photo alone, 0 for a size that
cannot be measured in it), and give the combined estimate for the box in the top-level fields, using every photo
(prefer photos with the ruler in focus and the blank flat and square to the camera).

` + PROMPT;

const r1 = (v) => Math.round(+v * 10) / 10;

const strList = (v) => (Array.isArray(v) ? v.map((x) => String(x || '').trim()).filter(Boolean) : []);

// ---- the blank's overall size (owner's W8133 photo, 25.10.2026) ----
// The handwritten size whose arrows span the whole blank (or the ruler) is what a model reads best; a description or an
// answer that does not add up to it is not trusted. The backup model read W8133's overall 269 as the base and drew a
// grid of 409 x 339 for a 269 x 269 blank, then a tray with ears "confirmed" by that grid's own folds.
const OVERALL_TOL = 0.06;
const sorted2 = ([a, b]) => (a <= b ? [a, b] : [b, a]);
const sameSize = (p, q) => { const [a1, a2] = sorted2(p), [b1, b2] = sorted2(q); return Math.abs(a1 - b1) <= OVERALL_TOL * b1 && Math.abs(a2 - b2) <= OVERALL_TOL * b2; };
const mm = ([w, h]) => `${Math.round(w)}×${Math.round(h)}`;
/** the overall size the model read ([w, h], mm), or null */
export const overallOf = (s) => (+s?.overall?.w > 0 && +s?.overall?.h > 0 ? [+s.overall.w, +s.overall.h] : null);
/** the size a grid description adds up to ([w, h], mm), or null */
export const gridSize = (blank) => {
  const sum = (v) => (Array.isArray(v) ? v.reduce((t, x) => t + (+x > 0 ? +x : 0), 0) : 0);
  return sum(blank?.cols) > 0 && sum(blank?.rows) > 0 ? [sum(blank.cols), sum(blank.rows)] : null;
};
/** the description adds up to the overall size (or there is nothing to check) */
export const gridAddsUp = (s) => { const o = overallOf(s), g = gridSize(s?.blank); return !o || !g || sameSize(g, o); };

// The model's style is not the blank's size, at sizes it read right: the one style of the same family that is, at those
// very sizes, and agrees on diagonal folds with the parts the model listed (backup model, W8133 run 3: 129 / 129 / 35
// and the overall 269 x 269 read right, the single-wall tray with ears named - 199 x 199; the double-wall tray at those
// sizes is 269 x 269, and no other style is). More than one such style, or none: no answer.
const DIAG_WORDS = /גוסט|אלכסונ|משולש|diagonal|gusset|45°|45 מעלות/i;
const diagonalLine = (l) => (l?.points || []).some((p, i, a) => i > 0 && Math.abs(p[0] - a[i - 1][0]) > 1 && Math.abs(p[1] - a[i - 1][1]) > 1);
function bySize(failed, dims, overall, s) {
  const wantDiag = strList(s.features).some((f) => !NEGATED.test(f) && DIAG_WORDS.test(f))
    || (s.blank?.lines || []).some((l) => l.role !== 'cut' && diagonalLine(l));
  const found = Object.keys(STYLES).filter((st) => st !== failed && TUBES.has(st) === TUBES.has(failed)).filter((st) => {
    try { const u = generateUnit(st, dims); return sameSize([u.bbox.w, u.bbox.h], overall) && (diagLen(u) >= DIAG_MIN) === wantDiag; } catch { return false; }
  });
  return found.length === 1 ? found[0] : null;
}

// Our own check of the model's "exact" (a fast model may list a handle hole and still call the blank a tray): a part
// of a kind the style's description never mentions does not belong to that style. Kinds in Hebrew and English;
// "no ..." / "without ..." parts are not parts.
const KINDS = [
  { id: 'hole', re: /חור|נקב|hole/i },
  { id: 'handle', re: /ידית|handle/i },
  { id: 'slot', re: /חריץ|חריצ|מגרעת|slot|slit|notch/i },
  { id: 'window', re: /חלון|window/i },
  { id: 'partition', re: /מחיצ|מפריד|partition|divider/i },
  { id: 'cup', re: /כוס|כוסות|\bcups?\b/i },
];
const NEGATED = /(^|\s)(ללא|בלי|אין)\s|\bno\s|\bwithout\b/i;
/** a part that is a cut detail, never the structure (owner, 25.10.2026: windows, holes, half-moons do not count; partial
 *  cuts and perforations are folds, a perforated tear-off a detail of the panel it is in): the photo's outline confirms a
 *  style the model called partial only when all it left unexplained is such */
// (a Hebrew word with at most a one-letter prefix: "האחורי", the back panel, is not "חור", a hole)
const CUT_DETAIL = /(^|[\s,.;:()"'־-])[והבלמשכ]?(חור|נקב|חלון|פרפור|ניקוב|ירח|חצאי|עיגול|אוורור|ידית|תלי|מסולסל|גלי|אצבע)|\b(holes?|vents?|windows?|perfor|moons?|scallop|wav|thumb|finger|handles?|hang)/i;
export const cutDetailsOnly = (parts) => strList(parts).every((p) => CUT_DETAIL.test(p));
/** a hole of some kind - a vent, a half-moon, a window, a handle, a slot: a part the photo's own holes may be (the
 *  backup model's grid named "חורי אוורור עגולים"; a spot of print the model sees for what it is) */
const HOLE_WORDS = /(^|[\s,.;:()"'־-])[והבלמשכ]?(חור|נקב|חלון|ירח|עיגול|אוורור|ידית|תלי|אצבע|חריץ|חריצ)|\b(holes?|vents?|windows?|moons?|thumb|finger|handles?|hang|slots?)/i;
export function partsTheStyleLacks(styleId, features) {
  const s = STYLES[styleId];
  if (!s) return [];
  const own = `${CUES[styleId] || ''} ${s.name || ''} ${s.desc || ''}`;
  const lacks = KINDS.filter((k) => !k.re.test(own));
  return strList(features).filter((f) => !NEGATED.test(f) && lacks.some((k) => k.re.test(f)));
}

/** a described grid that is no blank at all (owner, 26.10.2026: the backup model's answer on the crash-lock blank, 6
 *  columns of 48.8 and 5 rows of 47 with a panel in every square and a circle in most - drawn as "the die from the photo"):
 *  4 columns or more and 3 rows or more all alike (a blank's panels alternate, its flaps are not its body's height), or a
 *  grid of 4 x 4 squares or more with a panel in every one (a blank with flaps is cut away beside them). '' = it may be one */
export function madeUpGrid(blank) {
  const cols = (Array.isArray(blank?.cols) ? blank.cols : []).map(Number).filter((v) => v > 0);
  const rows = (Array.isArray(blank?.rows) ? blank.rows : []).map(Number).filter((v) => v > 0);
  if (!cols.length || !rows.length || !Array.isArray(blank.cells)) return '';
  const alike = (v) => Math.max(...v) - Math.min(...v) <= 0.03 * Math.max(...v);
  const taken = new Set();
  for (const c of blank.cells) for (let i = 0; i < Math.max(1, +c.colSpan || 1); i++) for (let j = 0; j < Math.max(1, +c.rowSpan || 1); j++) taken.add(`${(+c.col || 0) + i},${(+c.row || 0) + j}`);
  const full = cols.length >= 4 && rows.length >= 4 && taken.size >= cols.length * rows.length;
  const uniform = cols.length >= 4 && rows.length >= 3 && alike(cols) && alike(rows);
  return full || uniform ? `התיאור של המודל אינו פריסה (${uniform ? `רשת אחידה של ${cols.length}×${rows.length}` : 'כל משבצות הרשת פאנלים'}): לא שורטט קו סכין` : '';
}

/**
 * The model answer (the JSON of SCHEMA) -> the suggestion for the form. `known`: the blank is one of the styles, so
 * the screen picks it and fills the sizes (the die is built by the style); otherwise `style` is null and nothing is
 * filled - never the nearest style by default.
 * folds (structure.mjs matchFolds, optional): the style whose folds lie on the blank's grid. When one matches, it
 * decides: that style and its fitted sizes, whatever the model named (owner, 25.10.2026: W8133, our tray, came back
 * as the 4 corners' gusset die at 269 x 199 x 35); the model's unexplained parts are then cut details (a window, a
 * scalloped edge: cutDetails). Without a fold match, the model's verdict: known only for fit "exact" with nothing
 * unexplained (an answer without `fit`, an old schema, is not exact). nearStyle / unexplained: the closest style and
 * what does not fit it, for the message ("looks like X, but ...").
 * shape (outline-match.mjs shapeEvidence, optional; owner, 26.10.2026): what the photo's own outline says. Without a
 * fold match, the style the model named is the box when the outline confirms it (SHAPE.confirm, and about as near as the
 * best style): its cut details aside - holes, a window, a perforation - as with the folds (the crash-lock blank with 13
 * vent holes); its sizes stay the model's when the style at them is the blank's overall size, else the outline's. A
 * style the model called exact that the outline clearly does not fit is a doubt. A box that is none of the styles gets
 * the model's described die only when that die lies on the photo's outline; otherwise the die traced from the photo
 * (its outline and holes, the folds of the nearest style when it lies on the photo). With no outline to check against,
 * a described grid that is no blank at all (madeUpGrid) is not drawn.
 * The photo alone (shape.photo, outline-match.mjs photoDecision): a model that names no style - or one the photo's
 * outline and creases clearly do not have, of the same family - gets the style whose outline the photo clearly prefers
 * and whose folds, and not its near rivals' own folds, the photo shows (the crash lock with the backup model's grid).
 * The style the model named is confirmed only when the photo does not show it lacks that style's folds.
 */
export function readSuggestion(s, model = '', folds = null, shape = null) {
  const near = STYLES[s.style] ? s.style : null;
  const blankOf = (known, desc = s.blank) => {
    if (known || !desc) return { blank: null, blankError: null };
    try {
      const d = normalizeBlank(desc);
      const g = buildBlank(d);
      return { blank: d, blankError: null, blankWarnings: g.warnings, blankSize: g.dims[0].value };
    } catch (e) { return { blank: null, blankError: String(e.message || e) }; }
  };
  const features = strList(s.features);
  const lacks = near ? partsTheStyleLacks(near, features) : [];
  const unexplained = [...new Set([...strList(s.unexplained), ...lacks])];
  const said = FITS.includes(s.fit) ? s.fit : near ? 'partial' : 'none';
  const fit = said === 'exact' && unexplained.length ? 'partial' : said;
  // the folds decide when a style's folds match the blank's grid; then the photo's outline when it confirms the style the
  // model named; otherwise the model's exact fit
  const byFolds = folds?.style && STYLES[folds.style] ? folds : null;
  const seen = shape?.ok ? shape : null, onPhoto = (m) => (m?.cover ? Math.min(m.cover[0], m.cover[1]) : 0);
  const pct = (m) => `${Math.round(onPhoto(m) * 100)}%`;
  // (the model's style's folds, where the photo can tell: not mostly missing)
  const foldsThere = (m) => !(m?.folds?.mm >= ALONE.mm && m.folds.share < SHAPE.saidFolds);
  const byShape = !byFolds && near && (fit === 'exact' || cutDetailsOnly(unexplained)) && seen?.said && onPhoto(seen.said) >= SHAPE.confirm
    && onPhoto(seen.said) >= onPhoto(seen.best) - SHAPE.among && foldsThere(seen.said) ? seen.said : null;
  // the photo alone: for a model that named no style, or one of the same family the photo does not confirm
  const family = (st) => (TUBES.has(st) ? 'tube' : 'tray');
  const alone = seen?.photo?.style && STYLES[seen.photo.style] ? seen.photo : null;
  const byPhoto = !byFolds && !byShape && alone && (!near || family(near) === family(alone.style)) ? alone : null;
  const confirmed = byShape || byPhoto;
  let known = byFolds || confirmed ? true : !!near && fit === 'exact';
  let style = byFolds ? byFolds.style : byPhoto ? byPhoto.style : known ? s.style : null;
  // confirmed by the photo: the model's sizes when the style at them is the blank's overall size, else the outline's
  let fromOutline = false;
  if (confirmed) {
    let u = null;
    try { u = generateUnit(style, { L: r1(s.L), W: r1(s.W), D: r1(s.D) }); } catch { u = null; }
    fromOutline = !u || !overallOf(s) || !sameSize([u.bbox.w, u.bbox.h], overallOf(s));
  }
  const size = (k) => (byFolds && +byFolds.params?.[k] > 0 ? r1(byFolds.params[k]) : fromOutline && +confirmed.params?.[k] > 0 ? r1(confirmed.params[k]) : r1(s[k]));
  // the overall size the model read: the description must add up to it, and the answer's die must be that size
  const overall = overallOf(s), grid = gridSize(s.blank), doubts = [];
  // a style the model called exact that the photo's outline clearly does not fit
  if (!byFolds && !confirmed && known && seen?.said && onPhoto(seen.said) < SHAPE.contradict && onPhoto(seen.best) >= SHAPE.confirm) {
    doubts.push(`קו המתאר בתמונה לא מתאים ל${STYLES[style].name} (${pct(seen.said)}), קרוב יותר ל${STYLES[seen.best.style].name} (${pct(seen.best)})`);
  }
  // (a style the photo itself confirmed stands: its outline is a measurement, the grid only the model's description -
  // the backup model's two grids of W8133 at 409 and 339 against its handwritten 269, the tray plain on the photo)
  const gridBad = !!overall && !!grid && !sameSize(grid, overall);
  if (gridBad && !confirmed) doubts.push(`הפריסה שתוארה (${mm(grid)}) לא מסתכמת לגודל הפריסה (${mm(overall)})`);
  let sizeNote = '';
  if (overall && known) {
    const dims = { L: size('L'), W: size('W'), D: size('D'), ...(+s.caliper > 0 ? { caliper: +s.caliper } : {}) };
    let u = null, err = '';
    try { u = generateUnit(style, { ...(byFolds?.params || {}), ...dims }); } catch (e) { err = String(e.message || e); }
    if (!u || !sameSize([u.bbox.w, u.bbox.h], overall)) {
      // another style of the family is the blank's size at the same sizes - only on a description that adds up
      const other = gridBad ? null : bySize(style, dims, overall, s);
      if (other) { sizeNote = `לפי גודל הפריסה (${mm(overall)}): ${STYLES[other].name} (המודל אמר ${STYLES[style].name})`; style = other; }
      else doubts.push(u ? `${STYLES[style].name} במידות ${dims.L}×${dims.W}×${dims.D} יוצא ${mm([u.bbox.w, u.bbox.h])}, והפריסה ${mm(overall)}` : `${STYLES[style].name} לא נבנה במידות שנקראו: ${err}`);
    }
  }
  // a doubt: nothing known and nothing filled, the closest style for the message
  const doubtStyle = doubts.length && known ? style : null;
  if (doubts.length) { known = false; style = null; }
  // the holes the photo shows, on the die of the style it is, at the answer's sizes (holes.mjs; owner, 26.10.2026: "תוסיף
  // לסכין של סגנון שזוהה מתמונה את החורים וחצי הירח שנקראו מהתמונה, כדי שמחיר המבלט יכלול אותם"): where the model too
  // lists a hole, a half-moon or a window - a spot of print is none
  const saysHoles = [...features, ...unexplained].some((f) => !NEGATED.test(f) && HOLE_WORDS.test(f));
  // (on the style's die as fitted to the outline, where it was: the die is then built at the answer's sizes, and the holes
  // keep their panels - the backup model's 89 / 50 / 130 lies on the crash-lock photo at 69%, the fitted die at 79%)
  const fitted = seen ? [seen.said, seen.photo, ...(seen.ranked || [])].find((x) => x?.style === style && x.params)?.params : null;
  const placed = known && saysHoles && seen?.holesOn ? seen.holesOn(style, fitted || { L: size('L'), W: size('W'), D: size('D') }) : null;
  const photoHoles = placed?.holes.length ? { size: placed.size, holes: placed.holes } : null;
  const notOn = placed && photoHoles ? placed.skipped.shape + placed.skipped.die : 0;
  const holesNote = photoHoles ? `בסכין גם החורים שבתמונה: ${holesInWords(photoHoles.holes)}${notOn ? ` (${notOn} לא נוספו: צורה לא סדירה, או מחוץ לקופסה)` : ''}`
    : !placed ? '' : !seen.holes ? 'המודל ציין חורים, ובתמונה לא נמצאו חורים: לא נוספו לסכין'
      : `החורים שבתמונה לא נוספו לסכין${placed.why ? `: ${placed.why}` : ' (צורה לא סדירה, או מחוץ לקופסה)'}`;
  // (the cut details the style lacks, the holes now in its die aside)
  const left = photoHoles ? unexplained.filter((u) => !HOLE_WORDS.test(u)) : unexplained;
  // a box that is none of the styles: its own die (style 'photoBlank') - the model's description when it lies on the
  // photo's outline, or adds up when there is no outline to check it against and is a blank at all; otherwise the die
  // traced from the photo itself
  const traced = seen?.trace?.outline?.length >= 3 ? { trace: seen.trace } : null;
  const gridOnPhoto = seen?.grid ? onPhoto(seen.grid) >= SHAPE.grid : null;
  const madeUp = !seen && s.blank ? madeUpGrid(s.blank) : '';
  let blank, blankFrom = '';
  if (known) blank = { blank: null, blankError: null };
  else if (traced && gridOnPhoto !== true) { blank = blankOf(false, traced); blankFrom = blank.blank ? 'photo' : ''; }
  else if (gridBad) blank = { blank: null, blankError: doubts[0] };
  else if (madeUp) blank = { blank: null, blankError: madeUp };
  else { blank = blankOf(false); blankFrom = blank.blank ? 'model' : ''; }
  // the folds named another style, or (the check ran) did not confirm the model's own: say so, the answer stays
  const foldNote = doubts.length ? `לא בטוח: ${doubts.join(' · ')}`
    : sizeNote || byFolds?.changed ? sizeNote || `לפי הקפלים: ${STYLES[style].name}${near ? ` (המודל אמר ${STYLES[near].name})` : ''}`
      : known && !confirmed && folds && !folds.style && !folds.error && STYLES[folds.said] ? `הקפלים שבתיאור לא מאשרים את ${STYLES[folds.said].name}: כדאי לבדוק את הסגנון` : '';
  const sized = fromOutline ? `, המידות מקו המתאר (המודל אמר ${r1(s.L)}×${r1(s.W)}×${r1(s.D)})` : '';
  const shapeNote = byShape ? `לפי קו המתאר בתמונה: ${STYLES[style].name} (${pct(byShape)})${sized}${fit !== 'exact' && left.length ? `. פרטי חיתוך שאינם בסגנון לא בסכין: ${left.join(', ')}` : ''}`
    : byPhoto && known ? `לפי קו המתאר והקיפולים בתמונה: ${STYLES[style].name} (קו המתאר ${pct(byPhoto)}, ${Math.round(byPhoto.folds * 100)}% מהקיפולים נראים)${near ? ` - המודל אמר ${STYLES[near].name}` : ' - המודל לא זיהה סגנון'}${sized}`
    : blankFrom === 'photo' ? `קו הסכין שורטט מקו המתאר בתמונה${seen.trace.from ? `, הקיפולים לפי ${seen.trace.from}` : ', בלי קווי קיפול'}${seen.grid ? ` (התיאור של המודל לא תואם את התמונה: ${pct(seen.grid)})` : ''}`
      : blankFrom === 'model' && seen?.grid ? `התיאור של המודל תואם את קו המתאר בתמונה (${pct(seen.grid)})` : '';
  const looks = !known && seen?.best && onPhoto(seen.best) >= SHAPE.folds ? seen.best.style : null;
  const nearest = known ? null : doubtStyle || near || looks;
  return {
    configured: true, model, known, fit, unexplained, features, ...blank,
    blankStyle: blank.blank ? 'photoBlank' : null,
    nearStyle: nearest, nearName: nearest ? STYLES[nearest].name : null,
    doubts, overall,
    style, styleName: style ? STYLES[style].name : null, template: !!style && !!STYLES[style].template,
    ...(byFolds && known ? { styleParams: byFolds.params, cutDetails: byFolds.style === near ? unexplained : [] } : {}),
    ...(confirmed && known ? { cutDetails: byShape ? unexplained : [], ...(fromOutline ? { styleParams: confirmed.params, sizesFrom: 'outline' } : {}) } : {}),
    // the die's parameter photoHoles (index.mjs generateUnit): the photo's holes on the style's die
    ...(photoHoles ? { photoHoles } : {}),
    shape: seen ? {
      ok: true, best: seen.best, said: seen.said, grid: seen.grid, decided: seen.decided, holes: seen.holes, scale: seen.scale, ms: seen.ms,
      photo: seen.photo, by: byShape ? 'outline' : byPhoto ? 'photo' : '', die: blankFrom === 'photo' ? 1 : blankFrom === 'model' && seen.grid ? onPhoto(seen.grid) : null,
    } : shape ? { ok: false, why: shape.why } : null,
    folds: folds ? {
      style: folds.style, said: folds.said, changed: !!folds.changed, mean: folds.folds?.mean ?? null, cover: folds.folds?.cover ?? null,
      nearest: folds.ranked?.[0] ?? null, ms: folds.ms, error: folds.error || '',
    } : null,
    L: size('L'), W: size('W'), D: size('D'), caliper: Math.round(+s.caliper * 100) / 100,
    rulerFound: !!s.rulerFound, confidence: s.confidence, notes: [s.notes, foldNote, shapeNote, holesNote, madeUp].filter(Boolean).join(' · '),
    accuracy: 'הערכה מתמונה: דיוק של כ-±1-2 מ״מ במקרה הטוב. יש למדוד ולאשר כל מידה לפני ייצור.',
  };
}

/**
 * Per-photo measurements of what should be one box -> a Hebrew description of the disagreement, '' when they agree.
 * Different styles, or a size (L / W / D) that differs between photos by more than max(3 mm, 3%). A size a photo
 * could not measure (0) is left out of the comparison.
 */
export function photoMismatch(photos, tolMm = PHOTO_TOL_MM, tolPct = PHOTO_TOL_PCT) {
  const list = (photos || []).filter(Boolean);
  if (list.length < 2) return '';
  const styles = [...new Set(list.map((p) => p.style).filter(Boolean))];
  if (styles.length > 1) {
    return `סגנון שונה בין התמונות: ${list.map((p) => `תמונה ${p.photo}: ${STYLES[p.style]?.name || p.style}`).join(' · ')}`;
  }
  const out = [];
  for (const k of ['L', 'W', 'D']) {
    const vals = list.filter((p) => +p[k] > 0).map((p) => ({ n: p.photo, v: r1(p[k]) }));
    if (vals.length < 2) continue;
    const sorted = vals.map((x) => x.v).sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)];
    const gap = sorted[sorted.length - 1] - sorted[0];
    if (gap > Math.max(tolMm, tolPct * med)) out.push(`${k}: ${vals.map((x) => `תמונה ${x.n} ${x.v}`).join(', ')} (פער ${r1(gap)} מ״מ)`);
  }
  return out.length ? `המידות לא מתאימות בין התמונות — ${out.join(' · ')}` : '';
}

/** The default model call (Anthropic SDK). Returns { json, model } */
async function anthropicCall() {
  // GOLD FLOW: no Anthropic SDK here — src/lib/nest/photo.server.ts passes a call through the site AI connection
  throw new Error("זיהוי מתמונה עובר דרך חיבור ה־AI של האתר");
}

/**
 * images: [{ bytes, mediaType }], 1..MAX_PHOTOS of the same box. call (optional, for tests and for other AI routes):
 * async (content, schema) => { json, model }. One photo: as before. Several: + photos (per photo), count, and
 * mismatch ('' = the photos agree; otherwise the reason, and the caller must not fill the form).
 * skill (optional): the answering model's skill (calibration.mjs learnSkill, checked against die makers' files): its
 * notes go into the prompt, and its constant size miss is corrected (the model's own numbers stay in `raw`).
 */
export async function suggestFromPhotos(images, { call, skill } = {}) {
  const list = (images || []).filter((img) => img && img.bytes && img.bytes.length);
  if (!list.length) throw new Error('לא נבחרה תמונה');
  if (list.length > MAX_PHOTOS) throw new Error(`עד ${MAX_PHOTOS} תמונות של אותה קופסה`);
  for (const img of list) if (!MEDIA.has(img.mediaType)) throw new Error('סוג קובץ תמונה לא נתמך (JPEG / PNG / WebP)');
  if (!call && !photoConfigured()) return { configured: false };
  const many = list.length > 1;
  const content = [];
  list.forEach((img, i) => {
    if (many) content.push({ type: 'text', text: `Photo ${i + 1}:` });
    content.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: Buffer.from(img.bytes).toString('base64') } });
  });
  content.push({ type: 'text', text: (many ? promptMulti(list.length) : PROMPT) + skillPrompt(skill) });
  // the blank's own outline, read off the pixels while the model answers (silhouette.mjs; never throws): photo by photo,
  // up to the first whose outline can be used
  const sils = (async () => { const out = []; for (const img of list) { const r = await photoSilhouette(img.bytes, img.mediaType); out.push(r); if (r.ok) break; } return out; })();
  const { json, model } = await (call || anthropicCall)(content, many ? SCHEMA_MULTI : SCHEMA);
  // the style by the blank's folds (structure.mjs): seconds, not a model call; not on a description that does not add
  // up to the blank's overall size (readSuggestion says so)
  const folds = json?.blank?.cells?.length && gridAddsUp(json) && !madeUpGrid(json.blank) ? matchFolds(json.blank, json) : null;
  // the model's answer against the photo's outline: the first photo whose outline could be read
  const read = await sils, sil = read.find((x) => x.ok) || read[0];
  let shape;
  try { shape = shapeEvidence(sil, json, folds); } catch (e) { shape = { ok: false, why: String(e.message || e) }; }
  const base = applySkill(readSuggestion(json, model, folds, shape), skill);
  if (!many) return base;
  // each photo's sizes get the same correction, so they are compared with the corrected combined sizes
  const fix = (p, k) => (+p[k] > 0 ? (STYLES[p.style] ? correctSize(skill, k, r1(p[k])) : r1(p[k])) : 0);
  const photos = (Array.isArray(json.photos) ? json.photos : []).map((p, i) => ({
    photo: Number.isInteger(p.photo) ? p.photo : i + 1,
    style: STYLES[p.style] ? p.style : '',
    L: fix(p, 'L'), W: fix(p, 'W'), D: fix(p, 'D'),
    rulerFound: !!p.rulerFound, note: String(p.note || ''),
  }));
  // the model's own verdict first; then our check of its per-photo numbers (it may say "same" and still disagree)
  const mismatch = json.sameBox === false ? (String(json.mismatch || '').trim() || 'התמונות לא נראות כמו אותה קופסה') : photoMismatch(photos);
  return { ...base, count: list.length, photos, mismatch };
}

export async function suggestFromPhoto(bytes, mediaType) {
  return suggestFromPhotos([{ bytes, mediaType }]);
}
