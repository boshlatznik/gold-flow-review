// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Parametric box styles. Every style returns a one-up die in mm (y down):
//   { ring: [[x, y, r?], ...] outer cut with fillets (or outer: ArcPath), creases: [[x1, y1, x2, y2]],
//     creasePaths: [cmds] curved creases, cuts: [cmds] inner cuts,
//     dims: [{ key, label, nominal, value }] crease-to-crease sizes, warnings: [] }
//
// Allowances: every panel between two creases is (inside size + allow), allow defaulting to the
// board caliper. That is the usual folding-carton rule of thumb; die makers differ, so `allow` is a
// parameter. Exceptions are noted per style (mailer lid = W + 2 x allow, it wraps the walls).
// Panel sequence of the tube styles: glue flap | L | W | L | W, glue flap on the left.

import { ArcPath, circleX } from './contour.mjs';
import { stretchTemplate } from './template.mjs';
import bioShnitzelTpl from './template-bio-shnitzel.mjs';
import bio3Tpl from './template-bio-3.mjs';
import bioPackTpl from './template-bio-pack.mjs';
import bioBurgerTpl from './template-bio-burger.mjs';
import tortTpl from './template-tort.mjs';
import gussetTpl from './template-gusset-tray.mjs';
import gusset4Tpl from './template-gusset-tray-4.mjs';
import rolledTpl from './template-rolled-tray.mjs';
import hollowTpl from './template-hollow-tray.mjs';
import snapTpl from './template-snaplock.mjs';
import earTpl from './template-ear-box.mjs';
import lidTrayTpl from './template-lid-tray.mjs';
import { buildBlank } from './blank.mjs';
import { MATERIALS, materialOf, P_MATERIAL } from './materials.mjs';
import { CORNER_STYLES } from './style-corners.mjs';

const TAN15 = Math.tan((15 * Math.PI) / 180);
const r1 = (v) => Math.round(v * 10) / 10;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// ---- shared parameters ----
const P_MAIN = [
  { key: 'L', label: 'אורך L (פנימי)', unit: 'מ״מ', def: 80, min: 10, step: 0.5, main: true },
  { key: 'W', label: 'רוחב W (פנימי)', unit: 'מ״מ', def: 40, min: 10, step: 0.5, main: true },
  { key: 'D', label: 'גובה D (פנימי)', unit: 'מ״מ', def: 120, min: 10, step: 0.5, main: true },
  { key: 'caliper', label: 'עובי קרטון', unit: 'מ״מ', def: 0.45, min: 0.1, max: 8, step: 0.05, main: true },
  { key: 'allow', label: 'תוספת לכל פאנל', unit: 'מ״מ', auto: 'עובי', min: 0, max: 10, step: 0.05, hint: 'נוסף לכל מידה בין ביג לביג. ברירת מחדל: עובי הקרטון' },
];
const P_GLUE = { key: 'glue', label: 'לשונית הדבקה', unit: 'מ״מ', auto: true, min: 5, max: 40, step: 0.5 };
const P_TUCK = { key: 'tuck', label: 'לשונית סגירה (טאק)', unit: 'מ״מ', auto: true, min: 5, max: 60, step: 0.5 };
const P_DUST = { key: 'dust', label: 'כנפי אבק', unit: 'מ״מ', auto: true, min: 3, max: 200, step: 0.5 };
const P_RAD = { key: 'radius', label: 'רדיוס פינות הטאק', unit: 'מ״מ', auto: true, min: 0, max: 60, step: 0.5 };

function base(p) {
  const t = +p.caliper;
  const a = Number.isFinite(+p.allow) && p.allow !== '' && p.allow != null ? +p.allow : t;
  return { L: +p.L, W: +p.W, D: +p.D, t, a };
}
const pick = (v, def) => (v === '' || v == null || !Number.isFinite(+v) ? def : +v);

// a glue flap as wide as the material needs: about 0.3 x the narrower panel, within the material's range
const glueFor = (p, b) => { const g = MATERIALS[materialOf(p)].glueFlap; return clamp(Math.round(Math.min(b.L, b.W) * 0.3), g.min, g.max); };

function tubeDefaults(p, b) {
  const glue = pick(p.glue, glueFor(p, b));
  let tuck = pick(p.tuck, clamp(Math.round(b.W * 0.3 + 5), 12, 25));
  if (p.tuck == null || p.tuck === '') tuck = Math.min(tuck, Math.max(6, Math.floor(b.D * 0.8)));
  const dust = pick(p.dust, Math.max(6, Math.min(Math.round(b.W * 0.75), Math.floor((b.L + b.a) / 2 - 2))));
  const radius = pick(p.radius, Math.round(tuck * 0.6));
  return { glue, tuck, dust, radius };
}

// ---- closure pieces in panel-local coordinates: s along the panel (0..w), h away from the body ----
// Each piece: { pts: [[s, h, r]] walked from s=0 to s=w, creases: [[s1, h1, s2, h2]] }

const plain = (w) => ({ pts: [[0, 0], [w, 0]], creases: [] });

function thumbNotch(w, dia) {
  if (!(dia > 0)) return plain(w);
  const r = Math.min(dia / 2, w / 2 - 2), c = w / 2;
  return { pts: [[0, 0], [c - r, 0], [c - r, -r, r], [c + r, -r, r], [c + r, 0], [w, 0]], creases: [] };
}

function tuckLid(w, depth, tuck, radius, inset, slit = 0) {
  const R = Math.min(radius, tuck, (w - 2 * inset) / 2);
  const pts = [[0, 0], [0, depth], [inset, depth], [inset, depth + tuck, R], [w - inset, depth + tuck, R], [w - inset, depth], [w, depth], [w, 0]];
  if (!(slit > 0)) return { pts, creases: [[0, 0, w, 0], [inset, depth, w - inset, depth]] };
  // the lock slit for the tongue on the opposite panel: 1 mm into the tuck, its ends crossing the crease by 0.5 (X0856)
  const a = w / 2 - slit / 2, b = w / 2 + slit / 2;
  return {
    pts,
    creases: [[0, 0, w, 0], [inset, depth, a, depth], [b, depth, w - inset, depth]],
    cuts: [[a, depth + 1, b, depth + 1], [a, depth - 0.5, a, depth + 1], [b, depth - 0.5, b, depth + 1]],
  };
}

// lock tongue (ECMA tab-locking tuck, JobData X0856): a rounded tab on the panel opposite the lid, folded in under the
// lid, that catches the slit in the tuck
function lockTongue(w, tw, th) {
  const a = w / 2 - tw / 2, b = w / 2 + tw / 2, r = Math.min(4, th / 2, tw / 4);
  return { pts: [[0, 0], [a, 0], [a + 1, th, r], [b - 1, th, r], [b, 0], [w, 0]], creases: [[a, 0, b, 0]] };
}

// dust flap with its tapered (relieved) edge on the side facing the lid panel
function dustFlap(w, depth, taper, rel) {
  const k = Math.min(depth * 0.25, 3), tx = Math.min(depth * 0.6, (w - rel) * 0.35);
  const rf = Math.min(depth * 0.3, 5, w / 4);
  const right = {
    pts: [[0, 0], [0, depth, rf], [w - rel - tx, depth, 1], [w - rel, k], [w - rel, 0], [w, 0]],
    creases: [[0, 0, w - rel, 0]],
  };
  return taper === 'R' ? right : mirror(right, w);
}

// ---- crash-lock (auto) bottom, the standard (owner, 24.10.2026: "ככה ניראית תחתית אוטומטית סטנדרטית"), measured on
// JobData family 1: DOT158571, DOT148922, DOT148924, DOT153850, DOT163634, DOT165890, PK102801G (L 63..210, W 35..70).
// Seen from the outside with the glue flap on the left, panel by panel along the bottom:
//  - main flap on each L panel: a 45° glue fold from the panel's right corner down to (L - W/2, W/2); left of it the
//    lock edge at W/2 back to the panel's middle, a 4 mm step (3 under W 40), then 45° out to the full depth W/2 +
//    lock (lock = max(12, W/4)); the left side leans in 0.085 of the depth. Right of the fold the glue triangle: 45°
//    down from the fold's foot to the full depth, out to 2.5 mm short of the panel's right fold, up to a small 45°
//    notch where the fold ends, and to the corner.
//  - side flap on each W panel: W/2 deep, the left side leaning in 0.3 of the depth, the right side 45° up to the
//    corner, so the next main flap's glue triangle lies on it.
// Erected, the two main flaps lock in the middle and their glue triangles are glued to the side flaps: the bottom
// collapses flat with the tube and springs square when it is opened.
function crashMain(w, hS, deep, step, edge, notch) {
  const tp = r1(0.085 * deep), m = w / 2, foot = m - (deep - hS - step);
  const mid = Math.max(tp + 1, foot);
  return {
    pts: [[0, 0], [tp, deep], [mid, deep], [m, hS + step], [m, hS], [w - hS, hS], [w - hS + (deep - hS), deep],
      [w - edge, deep], [w - edge, 2 * notch - edge], [w - notch, notch], [w, 0]],
    creases: [[0, 0, w, 0], [w - hS, hS, w - notch, notch]],
  };
}

// crash-lock side flap (on the W panels): W/2 deep, left side leaning in 0.3 of the depth, right side 45° to the corner
function crashSide(w, hS) {
  return { pts: [[0, 0], [r1(0.3 * hS), hS], [w - hS, hS], [w, 0]], creases: [[0, 0, w, 0]] };
}

function mirror(piece, w) {
  return {
    pts: piece.pts.slice().reverse().map(([s, h, r]) => [w - s, h, r]),
    creases: piece.creases.map(([s1, h1, s2, h2]) => [w - s1, h1, w - s2, h2]),
  };
}

// Assembles glue | L | W | L | W with closures on top (h up, y < 0) and bottom (h down, y > H).
function tube(b, glue, top, bottom) {
  const widths = [b.L + b.a, b.W + b.a, b.L + b.a, b.W + b.a];
  const X = [0];
  for (const w of widths) X.push(X.at(-1) + w);
  const H = b.D + b.a;
  const ring = [], creases = [];
  const cuts = [];
  top.forEach((pc, i) => {
    for (const [s, h, r] of pc.pts) ring.push([X[i] + s, -h, r]);
    for (const [s1, h1, s2, h2] of pc.creases) creases.push([X[i] + s1, -h1, X[i] + s2, -h2]);
    for (const [s1, h1, s2, h2] of pc.cuts || []) cuts.push([['M', X[i] + s1, -h1], ['L', X[i] + s2, -h2]]);
  });
  for (let i = 3; i >= 0; i--) {
    const pc = bottom[i];
    for (const [s, h, r] of pc.pts.slice().reverse()) ring.push([X[i] + s, H + h, r]);
    for (const [s1, h1, s2, h2] of pc.creases) creases.push([X[i] + s1, H + h1, X[i] + s2, H + h2]);
    for (const [s1, h1, s2, h2] of pc.cuts || []) cuts.push([['M', X[i] + s1, H + h1], ['L', X[i] + s2, H + h2]]);
  }
  // glue flap, ends tapered 15° and kept 1 mm clear of the top / bottom creases
  const gc = 1, gt = glue * TAN15;
  ring.push([0, H - gc], [-glue, H - gc - gt, 1], [-glue, gc + gt, 1], [0, gc]);
  creases.push([0, gc, 0, H - gc]);
  for (let i = 1; i <= 3; i++) creases.push([X[i], 0, X[i], H]);
  return { ring, creases, cuts, X, H };
}

function bodyDims(b) {
  return [
    { key: 'P1', label: 'פאנל L (חזית)', nominal: b.L, value: b.L + b.a },
    { key: 'P2', label: 'פאנל W (צד)', nominal: b.W, value: b.W + b.a },
    { key: 'P3', label: 'פאנל L (גב)', nominal: b.L, value: b.L + b.a },
    { key: 'P4', label: 'פאנל W (צד)', nominal: b.W, value: b.W + b.a },
    { key: 'H', label: 'גובה גוף D', nominal: b.D, value: b.D + b.a },
  ];
}

function tuckBox(p, reverse) {
  const b = base(p), d = tubeDefaults(p, b), warnings = [];
  const wL = b.L + b.a, wW = b.W + b.a, lid = b.W + b.a, inset = b.t + 1, rel = r1(1 + b.t);
  if (d.dust > (b.L + b.a) / 2) warnings.push('כנפי האבק ארוכות מחצי האורך L, הן יתנגשו בסגירה');
  if (d.tuck > b.D * 0.8) warnings.push('לשונית הטאק ארוכה ביחס לגובה הקופסה');
  // lock tongue (X0856: 30 wide, 13 high on a 140 panel with a 21.5 lid): about 0.21 L wide, 0.6 of the lid high, the slit 0.6 wider
  const lock = +p.lockTab ? { tw: pick(p.lockWidth, r1(clamp(0.21 * wL, 10, 40))), th: r1(clamp(Math.min(0.6 * lid, d.tuck - 3), 6, 20)) } : null;
  if (lock && lock.th > d.tuck - 2) warnings.push('הטאק קצר מדי ללשונית נעילה (פחות מ-8 מ״מ): הגדילו את הטאק');
  const lidPc = () => tuckLid(wL, lid, d.tuck, d.radius, inset, lock ? lock.tw + 0.6 : 0);
  const front = () => (lock ? lockTongue(wL, lock.tw, lock.th) : plain(wL));
  const top = [front(), dustFlap(wW, d.dust, 'R', rel), lidPc(), dustFlap(wW, d.dust, 'L', rel)];
  const bottom = reverse
    ? [lidPc(), dustFlap(wW, d.dust, 'L', rel), front(), dustFlap(wW, d.dust, 'R', rel)]
    : [front(), dustFlap(wW, d.dust, 'R', rel), lidPc(), dustFlap(wW, d.dust, 'L', rel)];
  const tb = tube(b, d.glue, top, bottom);
  return {
    ...tb, warnings,
    dims: [...bodyDims(b), { key: 'lid', label: 'מכסה (בין הביגים)', nominal: b.W, value: lid }, { key: 'tuck', label: 'לשונית טאק', value: d.tuck }, { key: 'dust', label: 'כנף אבק', value: d.dust }, { key: 'glue', label: 'לשונית הדבקה', value: d.glue }, ...(lock ? [{ key: 'lockTab', label: 'לשונית נעילה (רוחב × גובה)', value: `${lock.tw} × ${lock.th}` }] : [])],
    resolved: { ...b, ...d, lockTab: lock ? 1 : 0, ...(lock ? { lockWidth: lock.tw } : {}) },
  };
}

// ---- seal end (glue-end carton, the cereal box: ECMA A60 family; JobData family 17: DOT144104, DOT157134, F~b PF8041) ----
// The tube of the tuck boxes; at each end two major flaps on the L panels and two dust flaps on the W panels, all glued
// shut (no tuck). Majors: hinged one caliper further out than the dust flaps (DOT144104: 29 against 29.5, the crease
// ending on the 45° relief cuts), a 45° relief at the hinge, square sides, about W - 1 deep (they overlap across the end);
// DOT157134 has an inner major of half the width and an outer one over the whole end. Dust flaps: square sides, the
// top corners cut off.
function sealMajor(w, h, relief, off) {
  const r = Math.min(relief, h / 3, w / 6);
  return { pts: [[0, 0], [r, r], [r, h + off, 1], [w - r, h + off, 1], [w - r, r], [w, 0]], creases: [[off, off, w - off, off]] };
}
function sealDust(w, h) {
  const cx = Math.min(clamp(0.17 * w, 3, 7), w / 3), cy = Math.min(clamp(0.4 * h, 5, 13), h * 0.6);
  return { pts: [[0, 0], [0, h - cy], [cx, h], [w - cx, h], [w, h - cy], [w, 0]], creases: [[0, 0, w, 0]] };
}

function sealEnd(p) {
  const b = base(p), warnings = [];
  const wL = b.L + b.a, wW = b.W + b.a;
  const glue = pick(p.glue, glueFor(p, b));
  const major = pick(p.major, r1(wW - 1)), major2 = pick(p.major2, major);
  const dust = pick(p.dust, r1(Math.min(0.85 * wW, 30, wL / 2 - 2)));
  const relief = r1(Math.max(2, 3 + b.t)), off = r1(Math.max(0.3, b.t));
  if (major > wW + 0.01 || major2 > wW + 0.01) warnings.push('כנף ראשית ארוכה מרוחב הקופסה W: היא תבלוט מהקצה');
  if (major + major2 < wW - 1) warnings.push('שתי הכנפיים הראשיות לא נפגשות: יש פער באמצע הקצה, אין על מה להדביק');
  if (dust > wL / 2) warnings.push('כנפי האבק ארוכות מחצי האורך L, הן יתנגשו');
  const end = () => [sealMajor(wL, major, relief, off), sealDust(wW, dust), sealMajor(wL, major2, relief, off), sealDust(wW, dust)];
  const tb = tube(b, glue, end(), end());
  return {
    ...tb, warnings,
    dims: [...bodyDims(b), { key: 'major', label: 'כנף ראשית (פאנל 1)', value: major }, { key: 'major2', label: 'כנף ראשית (פאנל 3)', value: major2 }, { key: 'dust', label: 'כנף אבק', value: dust }, { key: 'glue', label: 'לשונית הדבקה', value: glue }],
    resolved: { ...b, glue, major, major2, dust },
  };
}

function crashLock(p) {
  const b = base(p), d = tubeDefaults(p, b), warnings = [];
  const wL = b.L + b.a, wW = b.W + b.a, lid = b.W + b.a, inset = b.t + 1, rel = r1(1 + b.t);
  const hS = r1(wW / 2), lock = pick(p.lock, r1(Math.max(12, wW / 4)));
  const deep = hS + lock, step = wW < 40 ? 3 : 4, edge = 2.5, notch = wW < 60 ? 4 : 5.8;
  // the lock edge runs from the panel's middle to the glue fold's foot: W must stay under L
  if (wL / 2 > wL - hS - 1) warnings.push('בתחתית קריסה W צריך להיות קטן מ-L: הפאנל הרחב (L) נושא את כנף הנעילה');
  if (lock > hS) warnings.push('לשונית הנעילה עמוקה מחצי הרוחב: הכנפיים יתנגשו בבסיס');
  // the tuck lid on the third panel, or on the first, beside the glue flap (DOT158571, DOT148922, DOT153850, DOT165890)
  const top = +p.lidFront
    ? [tuckLid(wL, lid, d.tuck, d.radius, inset), dustFlap(wW, d.dust, 'L', rel), plain(wL), dustFlap(wW, d.dust, 'R', rel)]
    : [plain(wL), dustFlap(wW, d.dust, 'R', rel), tuckLid(wL, lid, d.tuck, d.radius, inset), dustFlap(wW, d.dust, 'L', rel)];
  const bottom = [crashMain(wL, hS, deep, step, edge, notch), crashSide(wW, hS), crashMain(wL, hS, deep, step, edge, notch), crashSide(wW, hS)];
  const tb = tube(b, d.glue, top, bottom);
  return {
    ...tb, cuts: [], warnings,
    dims: [...bodyDims(b), { key: 'lid', label: 'מכסה (בין הביגים)', nominal: b.W, value: lid }, { key: 'crash', label: 'כנף נעילה (קו נעילה / עומק)', value: `${hS} / ${r1(deep)}` }, { key: 'side', label: 'כנף תחתית צד', value: hS }, { key: 'glue', label: 'לשונית הדבקה', value: d.glue }],
    resolved: { ...b, ...d, lock, side: hS, deep: r1(deep), lidFront: +p.lidFront ? 1 : 0 },
  };
}

function sleeve(p) {
  const b = base(p);
  const glue = pick(p.glue, glueFor(p, b));
  const notch = pick(p.notch, 0);
  const wL = b.L + b.a, wW = b.W + b.a;
  const ends = [thumbNotch(wL, notch), plain(wW), thumbNotch(wL, notch), plain(wW)];
  const tb = tube(b, glue, ends, ends);
  return { ...tb, cuts: [], warnings: [], dims: [...bodyDims(b).map((x) => (x.key === 'H' ? { ...x, label: 'אורך השרוול D' } : x)), { key: 'glue', label: 'לשונית הדבקה', value: glue }], resolved: { ...b, glue, notch } };
}

// FEFCO 0427-like mailer: base, double (rolled) end walls locked into slots in the base, front and
// rear walls with ears, lid with dust flaps and a front tuck.
function mailer(p) {
  const b = base(p), warnings = [];
  const { t, a } = b;
  const A = b.L + a, B = b.W + a, Hw = b.D + a, Ld = b.W + 2 * a;
  const roll = pick(p.roll, r1(MATERIALS[materialOf(p)].fold180(t)));
  const tuck = pick(p.tuck, clamp(Math.round(b.D * 0.6), 8, Math.max(8, b.D - 2 * a)));
  const radius = pick(p.radius, Math.round(tuck * 0.5));
  const ear = pick(p.ear, Math.max(8, Math.min(Math.round(b.W * 0.4), Math.floor(B / 2 - 2))));
  const lidFlap = pick(p.lidFlap, clamp(Math.round(b.D * 0.6), 6, Math.max(6, b.D - 2)));
  const rel = r1(1 + t), inset = t + 1;
  const Hi = b.D - t, tab = t + 2, si = 2 * t + 1;
  const tw = clamp(Math.round(B * 0.22), 8, 30);
  const yL = -Hw - Ld, yF = B + Hw;
  const Xr = A + Hw + roll, Xi = Xr + Hi;
  if (ear > B / 2 - 1) warnings.push('האוזניים רחבות מחצי הרוחב W');
  if (tuck > b.D - a) warnings.push('לשונית המכסה ארוכה מגובה הדופן הקדמית');

  const cE = Math.min(ear, Hw) * 0.25, cL = Math.min(lidFlap, Ld) * 0.3;
  const tabYs = [B * 0.3, B * 0.7];
  // right-hand side, walked downwards from the lid front edge to the front wall bottom
  const right = [
    [A, yL], [A, yL + rel], [A + lidFlap - cL, yL + rel], [A + lidFlap, yL + rel + cL], [A + lidFlap, -Hw - rel - cL], [A + lidFlap - cL, -Hw - rel], [A, -Hw - rel],
    [A, -Hw + rel], [A + ear - cE, -Hw + rel], [A + ear, -Hw + rel + cE], [A + ear, -rel], [A, -rel],
    [A, 0], [Xr, 0], [Xr, si], [Xi, si + 2],
    ...tabYs.flatMap((yc) => [[Xi, yc - tw / 2], [Xi + tab, yc - tw / 2 + tab * 0.4], [Xi + tab, yc + tw / 2 - tab * 0.4], [Xi, yc + tw / 2]]),
    [Xi, B - si - 2], [Xr, B - si], [Xr, B], [A, B],
    [A, B + rel], [A + ear, B + rel], [A + ear, yF - rel - cE], [A + ear - cE, yF - rel], [A, yF - rel], [A, yF],
  ];
  const left = right.slice().reverse().map(([x, y, r]) => [A - x, y, r]);
  const R = Math.min(radius, tuck, (A - 2 * inset) / 2);
  const ring = [[inset, yL], [inset, yL - tuck, R], [A - inset, yL - tuck, R], [A - inset, yL], ...right, ...left.slice(0, -1), [0, yL]];

  const creases = [
    [inset, yL, A - inset, yL], [0, -Hw, A, -Hw], [0, 0, A, 0], [0, B, A, B],
  ];
  const cuts = [];
  for (const side of [1, -1]) {
    const X = (x) => (side > 0 ? x : A - x);
    creases.push(
      [X(A), yL + rel, X(A), -Hw - rel], [X(A), -Hw + rel, X(A), -rel], [X(A), 0, X(A), B], [X(A), B + rel, X(A), yF - rel],
      [X(A + Hw), 0, X(A + Hw), B], [X(Xr), si, X(Xr), B - si],
    );
    // slots for the locking tabs, where the rolled wall's free edge meets the base
    for (const yc of tabYs) {
      const x0 = X(A - 2 * t - 0.3), x1 = X(A - t + 0.3), y0 = yc - tw / 2 - 0.5, y1 = yc + tw / 2 + 0.5;
      cuts.push([['M', x0, y0], ['L', x1, y0], ['L', x1, y1], ['L', x0, y1], ['Z']]);
    }
  }
  return {
    ring, creases, cuts, warnings,
    dims: [
      { key: 'A', label: 'בסיס L', nominal: b.L, value: A },
      { key: 'B', label: 'בסיס W', nominal: b.W, value: B },
      { key: 'Hw', label: 'דפנות D', nominal: b.D, value: Hw },
      { key: 'lid', label: 'מכסה (W + 2× תוספת)', nominal: b.W, value: Ld },
      { key: 'roll', label: 'גלגול דופן כפולה', value: roll },
      { key: 'inner', label: 'דופן פנימית', value: r1(Hi) },
      { key: 'tuck', label: 'לשונית מכסה', value: tuck },
      { key: 'ear', label: 'אוזניים', value: ear },
    ],
    resolved: { ...b, roll, tuck, radius, ear, lidFlap },
  };
}

// Tray with single sloped walls and glued corner ears ("brunch tray"): base L x W, walls D on all
// four sides leaning out by `flareDeg`; the long walls (along L) carry an ear at each end, hinged on
// the wall's slanted side crease, that wraps the corner and is glued to the short wall. The short
// walls' sides are cut. A small 45° relief notch at each base corner.
// Defaults reproduce a die maker's file (T8299 "Magash Brunch", 190x140x40): crease-to-crease = the
// named size (allow 0), flare 10°, ear outer edge 0.69 D from the base corner, spanning 0.347 D ..
// 0.717 D from the wall's outer edge, top edge at 34°, corners R 0.075 D, relief 0.075 D.
// earWindow 1: the same tray locked instead of glued (JobData families 21 / 23: Ogen HZOHAR MY182120, CUSTB MY166919 /
// MY177680 / MY176651, food trays): a triangular window in each ear, one side along the ear's hinge (0.22 .. 0.79 of
// it from the rim, 0.13 / 0.10 D in from it), the far end a blunt tip 0.05 D in from the ear's outer edge.
function trayEars(p) {
  const b = base({ ...p, allow: p.allow === '' || p.allow == null ? 0 : p.allow }), warnings = [];
  const L = b.L + b.a, W = b.W + b.a, D = b.D + b.a;
  const f = D * Math.tan((pick(p.flareDeg, 10) * Math.PI) / 180);
  const ed = pick(p.earDepth, r1(0.69 * D)), r = pick(p.earRound, r1(0.075 * D)), rel = pick(p.relief, r1(0.075 * D));
  const yt = pick(p.earTop, r1(0.347 * D * 100) / 100), yb = pick(p.earBottom, r1(0.717 * D * 100) / 100);
  const xo = D - ed;
  if (xo < 0) warnings.push('האוזן עמוקה מגובה הדופן ותבלוט מעבר לדופן הקצרה');
  // top-left corner, walked clockwise: short wall's top edge, relief, ear (bottom edge, outer edge, top edge)
  const TL = [[0, D - f], [D, D], [D - rel, D - rel], [xo, yb, r], [xo, yt, r], [D - f, 0]];
  const X = 2 * D + L, Y = 2 * D + W;
  const mx = ([x, y, rr]) => [X - x, y, rr], my = ([x, y, rr]) => [x, Y - y, rr];
  const ring = [...TL, ...TL.map(mx).reverse(), ...TL.map((q) => my(mx(q))), ...TL.map(my).reverse()];
  const creases = [
    [D, D, D + L, D], [D + L, D, D + L, D + W], [D + L, D + W, D, D + W], [D, D + W, D, D],
    [D, D, D - f, 0], [D + L, D, D + L + f, 0], [D, D + W, D - f, Y], [D + L, D + W, D + L + f, Y],
  ];
  const cuts = [];
  if (+p.earWindow) {
    const on = (t, inset) => [D - f + f * t - inset, D * t]; // along the hinge from the rim (t 0) to the base corner (t 1)
    // the far corner is a blunt tip (MY182120): three points round it
    const tri = [on(0.22, 0.13 * D), on(0.79, 0.1 * D), [xo + 0.11 * D, yb - 0.03 * D], [xo + 0.05 * D, (yt + yb) / 2], [xo + 0.15 * D, yt - 0.015 * D]];
    if (tri[3][0] >= tri[0][0] - 2) warnings.push('האוזן צרה מדי לחלון נעילה');
    for (const t of [(q) => q, mx, (q) => my(mx(q)), my]) {
      const pts = tri.map(t);
      cuts.push([['M', pts[0][0], pts[0][1]], ...pts.slice(1).map((q) => ['L', q[0], q[1]]), ['L', pts[0][0], pts[0][1]]]);
    }
  }
  return {
    ring, creases, cuts, warnings,
    dims: [
      { key: 'L', label: 'בסיס L', nominal: b.L, value: L },
      { key: 'W', label: 'בסיס W', nominal: b.W, value: W },
      { key: 'D', label: 'דופן D', nominal: b.D, value: D },
      { key: 'flare', label: 'התרחבות דופן', value: r1(f * 100) / 100 },
      { key: 'ear', label: 'עומק אוזן מפינת הבסיס', value: ed },
    ],
    resolved: { ...b, flare: r1(f * 100) / 100, earDepth: ed, earTop: yt, earBottom: yb, earRound: r, relief: rel, earWindow: +p.earWindow ? 1 : 0 },
  };
}

// Tray with sloped double walls (wall + fold-in flap on all four sides) and corner ears on the
// side flaps that lock inside the front / back double walls. Base L x W, walls D.
// Defaults reproduce a die maker's reference (W8133, 129/129/35): crease-to-crease = the named
// size (allow 0), wall flare 0.215 x D per side at the fold (~12.1°), ears D - 10 high hinged
// 2.05 mm off the flap edge, sides leaning 24° (outer) / 14° (inner).
function tray(p) {
  const b = base({ ...p, allow: p.allow === '' || p.allow == null ? 0 : p.allow }), warnings = [];
  const A = b.L + b.a, B = b.W + b.a, h1 = b.D + b.a;
  const h2 = pick(p.inner, h1);
  const f = pick(p.flare, r1(b.D * 0.215 * 100) / 100);
  const f2 = (f * h2) / h1;
  const g = pick(p.earGap, 2.05);
  const H = pick(p.ear, Math.max(8, b.D - 10));
  const lo = (pick(p.earOuter, 24) * Math.PI) / 180, li = (pick(p.earInner, 14) * Math.PI) / 180;
  const unit = (x, y) => { const l = Math.hypot(x, y); return [x / l, y / l]; };

  // top-left ear, on the left fold-in flap (local frame: u along the hinge towards the wall, n outward)
  const K = [-h1, -f], Q = [-h1 - h2, -f + f2];
  const u = unit(h2, -f2), n = [u[1], -u[0]];
  const w = unit(-h1, -f);
  const at = (o, s, t) => [o[0] + u[0] * s + n[0] * t, o[1] + u[1] * s + n[1] * t];
  const Ae = at(Q, 2.03 * g, g);
  const De = [K[0] + w[0] * 2.4, K[1] + w[1] * 2.4];
  const fr = (pt) => { const dx = pt[0] - Ae[0], dy = pt[1] - Ae[1]; return [dx * u[0] + dy * u[1], dx * n[0] + dy * n[1]]; };
  const [dS, dT] = fr(De);
  const Be = at(Ae, H * Math.tan(lo), H);
  const Ce = at(Ae, dS - (H - dT) * Math.tan(li), H);
  const eS = dS - (0 - dT) * Math.tan(li); // the inner side crosses the hinge here
  const Ee = at(Ae, eS, 0);
  if (Ce[0] - Be[0] < 3) warnings.push('קצה האוזן צר מאוד: הקטן את גובה האוזן או את הזוויות');

  const top = [[0, 0], [-f, -h1], [-f + f2, -h1 - h2], [A + f - f2, -h1 - h2], [A + f, -h1], [A, 0]];
  const my = ([x, y]) => [x, B - y], mx = ([x, y]) => [A - x, y];
  const earUp = [Q, Ae, Be, Ce, De, [0, 0]];
  const left = [[0, B], ...earUp.slice(0, -1).map(my).reverse(), ...earUp];
  const ring = [...top, ...left.map(mx).reverse(), ...top.map(my).reverse(), ...left];

  const creases = [
    [0, 0, A, 0], [A, 0, A, B], [A, B, 0, B], [0, B, 0, 0],
    [-f, -h1, A + f, -h1], [-f, B + h1, A + f, B + h1], [-h1, -f, -h1, B + f], [A + h1, -f, A + h1, B + f],
  ];
  for (const [p1, p2] of [[Ae, Ee], [my(Ae), my(Ee)], [mx(Ae), mx(Ee)], [mx(my(Ae)), mx(my(Ee))]]) creases.push([...p1, ...p2]);
  return {
    ring, creases, cuts: [], warnings,
    dims: [
      { key: 'L', label: 'בסיס L', nominal: b.L, value: A },
      { key: 'W', label: 'בסיס W', nominal: b.W, value: B },
      { key: 'D', label: 'דופן D', nominal: b.D, value: h1 },
      { key: 'inner', label: 'כנף פנימית (קיפול)', value: h2 },
      { key: 'flare', label: 'התרחבות דופן בקו הקיפול', value: f },
      { key: 'ear', label: 'גובה אוזן', value: H },
    ],
    resolved: { ...b, inner: h2, flare: f, earGap: g, ear: H },
  };
}

// Pillow box: two panels W wide (glue-side panel and free panel) and a glue flap; body L long between
// the corners where the vertical creases end. Each end has two curved flaps that interlock:
//   notch flap - convex arc (sag `sag` over the panel chord) with a semicircle notch just inside its apex;
//   tab flap   - the same convex arc near the corners, minus a concave scoop (the arc mirrored, its apex
//                `scoopIn` past the corner line), meeting it in cusps, with a semicircle tab at the centre.
// The curved creases bow into the body by `creaseSag` (= sag: the flap folds onto its own outline).
// The free panel gets the same flaps and creases but its edge is cut `trim` short (it laps over the glue
// flap). Optional quarter-disk windows (4) near the bottom. Free panel: tab flap on top, notch flap at the
// bottom; glue-side panel the other way round. Defaults learned from a die maker's file (X2924 "apple
// pie", W 81.96): sag = crease sag = 0.183 W, tab / notch R 0.116 W, notch centre 1.5 mm inside the apex,
// tab centre 0.45 mm outside the corner line, scoop 1.0 mm past it, free edge trimmed 0.93 mm.
function pillow(p) {
  const W = +p.W, L = +p.L, warnings = [];
  const trim = pick(p.trim, 0.95);
  const sag = pick(p.sag, r1(W * 0.183));
  const creaseSag = pick(p.creaseSag, sag);
  const glue = pick(p.glue, r1(Math.max(10, W * 0.171)));
  const rise = pick(p.glueRise, Math.min(r1(glue * 0.79), L / 4));
  const rt = pick(p.tab, r1(W * 0.116)), rn = pick(p.notch, r1(W * 0.116)), nIn = pick(p.notchInset, 1.5);
  const tOut = pick(p.tabOut, 0.45), sIn = pick(p.scoopIn, 1.0), rf = pick(p.fillet, 1.0);
  // fillet between two circles meeting near point P: side -1 = the fillet centre is inside that circle, +1 = outside
  const fillet = (Ca, Ra, sa, Cb, Rb, sb, P) => {
    const F = circleX(Ca, Ra + sa * rf, Cb, Rb + sb * rf).sort((x, y) => Math.hypot(x[0] - P[0], x[1] - P[1]) - Math.hypot(y[0] - P[0], y[1] - P[1]))[0];
    if (!F || rf <= 0) return null;
    const on = (C, R, k) => [C[0] + ((F[0] - C[0]) * R) / k, C[1] + ((F[1] - C[1]) * R) / k];
    return { F, Ta: on(Ca, Ra, Ra + sa * rf), Tb: on(Cb, Rb, Rb + sb * rf) };
  };
  const X1 = W - trim, X2 = X1 + W; // free edge at 0 (virtual corner at -trim), centre crease, glue crease

  // a flap on the chord A -> B (top: left to right, bulging up; bottom: right to left, bulging down)
  const flap = (A, B, kind) => {
    const w = Math.hypot(B[0] - A[0], B[1] - A[1]), m = w / 2;
    const u = [(B[0] - A[0]) / w, (B[1] - A[1]) / w], n = [u[1], -u[0]];
    const tf = ([s, h]) => [A[0] + u[0] * s + n[0] * h, A[1] + u[1] * s + n[1] * h];
    const Rc = (m * m + sag * sag) / (2 * sag), C1 = [m, sag - Rc];
    let segs;
    if (kind === 'notch') {
      const Cn = [m, sag - nIn];
      const [a, b] = circleX(C1, Rc, Cn, rn).sort((x, y) => x[0] - y[0]);
      const fa = fillet(C1, Rc, -1, Cn, rn, 1, a), fb = fillet(C1, Rc, -1, Cn, rn, 1, b);
      segs = fa && fb
        ? [{ to: fa.Ta, c: C1 }, { to: fa.Tb, c: fa.F }, { to: fb.Tb, c: Cn, via: [m, sag - nIn - rn] }, { to: fb.Ta, c: fb.F }, { to: [w, 0], c: C1 }]
        : [{ to: a, c: C1 }, { to: b, c: Cn, via: [m, sag - nIn - rn] }, { to: [w, 0], c: C1 }];
    } else {
      const C2 = [m, Rc - sIn], Ct = [m, tOut];
      const [cl, cr] = circleX(C1, Rc, C2, Rc).sort((x, y) => x[0] - y[0]);
      const [tl, tr] = circleX(C2, Rc, Ct, rt).sort((x, y) => x[0] - y[0]);
      if (!tl) { warnings.push('הלשונית גדולה מדי ביחס לקשת'); return { segs: [{ to: tf([w, 0]) }], circ: [] }; }
      const fl = fillet(C2, Rc, -1, Ct, rt, 1, tl), fr = fillet(C2, Rc, -1, Ct, rt, 1, tr); // concave corner: fillet in the void
      segs = fl && fr
        ? [{ to: cl, c: C1 }, { to: fl.Ta, c: C2 }, { to: fl.Tb, c: fl.F }, { to: fr.Tb, c: Ct, via: [m, tOut + rt] }, { to: fr.Ta, c: fr.F }, { to: cr, c: C2 }, { to: [w, 0], c: C1 }]
        : [{ to: cl, c: C1 }, { to: tl, c: C2 }, { to: tr, c: Ct, via: [m, tOut + rt] }, { to: cr, c: C2 }, { to: [w, 0], c: C1 }];
    }
    return { segs: segs.map((g) => ({ to: tf(g.to), c: g.c && tf(g.c), via: g.via && tf(g.via) })), C1: tf(C1), Rc };
  };
  // where a circle (centre c, radius r) crosses the free edge x = 0, nearest to y0
  const onEdge = (c, r, y0) => {
    const dy = Math.sqrt(Math.max(0, r * r - c[0] * c[0]));
    return [0, Math.abs(c[1] - dy - y0) < Math.abs(c[1] + dy - y0) ? c[1] - dy : c[1] + dy];
  };
  const fTop = flap([-trim, 0], [X1, 0], 'tab'), fBot = flap([X1, L], [-trim, L], 'notch');
  const start = trim > 0 ? onEdge(fTop.C1, fTop.Rc, 0) : [0, 0];
  const path = new ArcPath(start);
  const draw = (segs) => segs.forEach((g) => (g.c ? path.arc(g.to, g.c, g.via) : path.line(g.to)));
  draw(fTop.segs);
  draw(flap([X1, 0], [X2, 0], 'notch').segs);
  path.line([X2 + glue, rise]).line([X2 + glue, L - rise]).line([X2, L]);
  draw(flap([X2, L], [X1, L], 'tab').segs);
  const bs = fBot.segs.slice();
  if (trim > 0) bs[bs.length - 1] = { ...bs[bs.length - 1], to: onEdge(fBot.C1, fBot.Rc, L) };
  draw(bs);
  path.close();

  // curved creases bowing inwards by creaseSag; the free panel's are cut at the free edge as well
  const creasePaths = [];
  const creaseArc = (A, B, clipStart, clipEnd) => {
    const w = Math.hypot(B[0] - A[0], B[1] - A[1]), m = w / 2, u = [(B[0] - A[0]) / w, (B[1] - A[1]) / w], n = [u[1], -u[0]];
    const Rk = (m * m + creaseSag * creaseSag) / (2 * creaseSag);
    const tf = ([s, h]) => [A[0] + u[0] * s + n[0] * h, A[1] + u[1] * s + n[1] * h];
    const c = tf([m, Rk - creaseSag]);
    const a = clipStart ? onEdge(c, Rk, A[1]) : A, b = clipEnd ? onEdge(c, Rk, B[1]) : B;
    creasePaths.push(new ArcPath(a).arc(b, c).cmds);
  };
  creaseArc([-trim, 0], [X1, 0], trim > 0, false); creaseArc([X1, 0], [X2, 0]);
  creaseArc([X2, L], [X1, L]); creaseArc([X1, L], [-trim, L], false, trim > 0);
  const edgeTop = creasePaths[0][0].slice(1), edgeBot = creasePaths[3].at(-1).slice(-2);

  const cuts = [];
  if (pick(p.windows, 0) > 0) {
    const R = pick(p.winR, r1(W * 0.195)), off = pick(p.winOffset, r1(W * 0.131)), yb = L - pick(p.winBottom, r1(L * 0.218));
    const Ra = Math.max(R / Math.SQRT2 + 0.01, pick(p.winArcR, r1(R * 0.875))), rr = Math.min(pick(p.winRound, 0.5), R / 4);
    const c = (R - Math.sqrt(Math.max(0, 2 * Ra * Ra - R * R))) / 2; // arc centre sits c in from the corner on both axes
    for (const mx of [X1 / 2, X1 + W / 2]) for (const dir of [1, -1]) { // centred on the actual panels
      // window: corner at (cx, yb), straight edges R long going up and outward, closed by an arc of radius Ra
      // centred (c, c) in from the corner; all corners rounded rr
      const cx = mx + dir * off, A = [cx + dir * c, yb - c], k = Math.sqrt((Ra - rr) ** 2 - (c - rr) ** 2);
      const Fv = [cx + dir * rr, A[1] - k], Fh = [A[0] + dir * k, yb - rr], Fc = [cx + dir * rr, yb - rr];
      const onArc = (F) => { const d = Math.hypot(F[0] - A[0], F[1] - A[1]); return [A[0] + ((F[0] - A[0]) * Ra) / d, A[1] + ((F[1] - A[1]) * Ra) / d]; };
      const q = new ArcPath([cx, yb - rr]).line([cx, Fv[1]]).arc(onArc(Fv), Fv)
        .arc(onArc(Fh), A, [A[0] + (dir * Ra) / Math.SQRT2, A[1] - Ra / Math.SQRT2])
        .arc([Fh[0], yb], Fh).line([cx + dir * rr, yb]).arc([cx, yb - rr], Fc).close();
      cuts.push(q.cmds);
    }
  }
  return {
    outer: path, creases: [[X1, 0, X1, L], [X2, 0, X2, L]], creasePaths, cuts, warnings,
    dims: [
      { key: 'W', label: 'פאנל W (צד ההדבקה)', nominal: W, value: W },
      { key: 'W1', label: 'פאנל חופשי (W − קיצור)', value: r1(X1 * 100) / 100 },
      { key: 'L', label: 'אורך גוף L (בין הפינות)', nominal: L, value: L },
      { key: 'edge', label: 'קצה חופשי (מביג לביג)', value: r1((edgeBot[1] - edgeTop[1]) * 100) / 100 },
      { key: 'sag', label: 'קשת חיתוך / ביג (חץ)', value: `${sag} / ${creaseSag}` },
      { key: 'glue', label: 'לשונית הדבקה', value: glue },
    ],
    resolved: { W, trim, L, sag, creaseSag, glue, glueRise: rise, tab: rt, notch: rn, notchInset: nIn, tabOut: tOut, scoopIn: sIn, fillet: rf, windows: pick(p.windows, 0) },
  };
}

// Take-away trays from the die maker's dies (Oman Laser for Gold Letter): base, four walls with gusseted corners,
// two lid flaps on opposite walls (one with finger notches, one with lock slots). Each is its die maker's die,
// stretched by zones (template.mjs): the base follows L and W, the walls D, the lid flaps the base they cover; lips,
// holes, slots and notches keep their size. Sizes are crease to crease, as the die maker names them.
const BIO = {
  bioShnitzel: {
    tpl: bioShnitzelTpl, ref: { L: 230, W: 157.1, D: 40 },
    // flaps on the left / right walls (hinge along L)
    zones: { x: { breaks: [0, 17, 103.4, 143.4, 300.5, 340.5, 447.5], kinds: ['fixed', 'W', 'D', 'W', 'D', 'W'] },
      y: { breaks: [0, 17.6, 57.1, 287.1, 326.6, 344.2], kinds: ['fixed', 'D', 'L', 'D', 'fixed'] } },
  },
  bio3: {
    tpl: bio3Tpl, ref: { L: 221.375, W: 115.565, D: 75.042 },
    zones: { x: { breaks: [0, 12.945, 91.927, 166.969, 282.534, 357.764, 429.055], kinds: ['fixed', 'W', 'D', 'W', 'D', 'W'] },
      y: { breaks: [0, 17.26, 91.927, 313.302, 387.969, 405.416], kinds: ['fixed', 'D', 'L', 'D', 'fixed'] } },
  },
  bioPack: {
    tpl: bioPackTpl, ref: { L: 118.928, W: 118.759, D: 90.745 },
    // flaps on the top / bottom walls (hinge along W)
    zones: { x: { breaks: [0, 22.913, 113.658, 232.417, 323.372, 346.142], kinds: ['fixed', 'D', 'W', 'D', 'fixed'] },
      y: { breaks: [0, 19.9, 93.84, 185.213, 304.141, 395.346, 483.595], kinds: ['fixed', 'L', 'D', 'L', 'D', 'L'] } },
  },
};

function bio(id) {
  const { tpl, ref, zones } = BIO[id];
  return (p) => {
    const L = +p.L, W = +p.W, D = +p.D, warnings = [];
    const factor = { L: L / ref.L, W: W / ref.W, D: D / ref.D };
    const g = stretchTemplate(tpl, zones, factor);
    for (const [k, v] of Object.entries(factor)) {
      if (v < 0.6 || v > 1.6) warnings.push(`${k} רחוק מהמידה בסכין של הסכינאי (${+ref[k].toFixed(1)}): בדקו את הסכין לפני ייצור`);
    }
    // lid flaps: the zones that follow the base on the flap axis, outside the walls
    const flapAxis = zones.x.kinds.filter((k) => k === 'W').length === 3 ? 'x' : 'y';
    const { breaks, kinds } = zones[flapAxis], base = flapAxis === 'x' ? 'W' : 'L';
    const flaps = kinds.map((k, i) => (k === base && i !== kinds.indexOf('D') + 1 ? (breaks[i + 1] - breaks[i]) * factor[base] : null)).filter((v) => v != null);
    return {
      outer: g.outer, cuts: g.cuts, creases: g.creases, creasePaths: [], warnings,
      dims: [
        { key: 'L', label: 'בסיס L', nominal: L, value: L },
        { key: 'W', label: 'בסיס W', nominal: W, value: W },
        { key: 'D', label: 'דופן D', nominal: D, value: D },
        { key: 'flaps', label: 'כנפי מכסה', value: flaps.map((v) => r1(v)).join(' / ') },
      ],
      resolved: { L, W, D, caliper: +p.caliper, ref: tpl.ref },
    };
  };
}
// One BIO in the list (owner, 20.10.2026: the three are one product; the size only changes the configuration a
// little). The sizes pick the die maker's die closest to them - flat (Shnitzel), deep (BIO 3) or deep and square
// (pack) - by the log ratios of L, W and D to each die's own sizes, depth counted twice (it decides flat or deep);
// that die is then stretched to the sizes. "variant" 1 / 2 / 3 picks one by hand; the chosen one is saved with the
// job, so a saved job rebuilds on the same die.
const BIO_IDS = ['bioShnitzel', 'bio3', 'bioPack'];
// BIO burger (JobData family 17: CUSTB DOT151893 / DOT150874 "Florentin Burger BIO", Cartonic DOT164268; drawn at 45°):
// the same tray with gusset corners and two lid halves on opposite walls (one with a round tab, one with a lock slot),
// the lid halves angular. From DOT151893 turned upright (base 138.8 x 195.3, walls 48). Chosen by hand (variant 4).
const BURGER = {
  tpl: bioBurgerTpl, ref: { L: 138.8, W: 195.3, D: 48 },
  zones: {
    x: { breaks: [0, 102.2, 150.2, 289, 337, 438.3], kinds: ['Lf', 'D', 'L', 'D', 'Lf'] },
    y: { breaks: [0, 73.2, 78.2, 121.2, 316.5, 359.5, 364.5, 437.7], kinds: ['D', 'fixed', 'D', 'W', 'D', 'fixed', 'D'] },
  },
};
function bioBurger(p) {
  const r = BURGER.ref, L = +p.L, W = +p.W, D = +p.D, warnings = [];
  const factor = { L: L / r.L, W: W / r.W, D: D / r.D, Lf: L / r.L };
  for (const [k, v] of Object.entries(factor)) if (k !== 'Lf' && (v < 0.5 || v > 2)) warnings.push(`${k} רחוק מהמידה בסכין של BIO המבורגר (${r[k]}): בדקו את הסכין לפני ייצור`);
  const g = stretchTemplate(BURGER.tpl, BURGER.zones, factor);
  return {
    outer: g.outer, cuts: g.cuts, creases: g.creases, others: g.others, creasePaths: [], warnings,
    dims: [
      { key: 'L', label: 'בסיס L', nominal: L, value: L },
      { key: 'W', label: 'בסיס W', nominal: W, value: W },
      { key: 'D', label: 'דופן D', nominal: D, value: D },
      { key: 'flaps', label: 'חצאי מכסה', value: r1(102.2 * factor.L) },
    ],
    resolved: { L, W, D, caliper: +p.caliper, ref: bioBurgerTpl.ref },
  };
}
const BIO_LABEL = { bioShnitzel: 'BIO שניצל (DOT164459)', bio3: 'BIO 3 (DOT164301)', bioPack: 'BIO pack (DOT164003)', burger: 'BIO המבורגר (DOT151893)' };
export function bioClosest(L, W, D) {
  const d = (id) => { const r = BIO[id].ref; return Math.log(L / r.L) ** 2 + Math.log(W / r.W) ** 2 + 2 * Math.log(D / r.D) ** 2; };
  return BIO_IDS.reduce((a, b) => (d(b) < d(a) ? b : a));
}
function bioAny(p) {
  const v = Math.round(+p.variant);
  if (v === 4) {
    const g = bioBurger(p);
    g.dims.push({ key: 'variant', label: 'סכין בסיס', value: BIO_LABEL.burger });
    g.resolved = { ...g.resolved, variant: 4 };
    return g;
  }
  const id = v >= 1 && v <= 3 ? BIO_IDS[v - 1] : bioClosest(+p.L, +p.W, +p.D);
  const g = bio(id)(p);
  g.dims.push({ key: 'variant', label: 'סכין בסיס', value: BIO_LABEL[id] });
  g.resolved = { ...g.resolved, variant: BIO_IDS.indexOf(id) + 1 };
  return g;
}

const bioParams = (id) => {
  const r = BIO[id].ref;
  return [
    { key: 'L', label: 'אורך בסיס L (בין הביגים)', unit: 'מ״מ', def: +r.L.toFixed(1), min: 40, step: 0.5, main: true },
    { key: 'W', label: 'רוחב בסיס W (בין הביגים)', unit: 'מ״מ', def: +r.W.toFixed(1), min: 40, step: 0.5, main: true },
    { key: 'D', label: 'גובה דופן D', unit: 'מ״מ', def: +r.D.toFixed(1), min: 15, step: 0.5, main: true },
    { ...P_MAIN[3], def: 0.6 },
  ];
};

// Tort box (מארז טורט, MY155167, from the die maker's CF2): a cake box with the lid on the back wall. Base with low
// side walls and a low front wall; a high back wall; the lid with deep side panels (a partial-cut gusset diagonal at
// the back corner, a small tip flap) and a front panel with a locking tuck (thumb-notch ears). The die names the box
// L × W × D = lid 130 × 130 × back wall 70; the base is L + 1 long, the front wall H = 45 high, the lid front
// D − H + 23.5. Partial cuts (the gusset diagonals) stay partial cuts, as in the CF2.
// Zones (template coordinates, x along the die): tuck | lid front | lid (rest | tip-flap diagonal | back-corner gusset)
// | back wall | base (rest | front-corner diagonal) | front wall. y: tip flap | lid side above the base wall | base
// wall height | W | ... mirrored. The gusset squares scale with the height they fold against, so their diagonals
// stay near 45°.
const TORT = {
  ref: { L: 130, W: 130, D: 70, H: 45, base: 131, front: 48.5, overlap: 23.5 },
  zones: {
    // the 0.5 mm steps between neighbouring creases (lid / lid side, base / back wall / lid on y) stay 0.5 mm
    x: { breaks: [0, 22, 70.5, 71, 115.5, 130.5, 200.5, 271, 357.32, 402, 447], kinds: ['fixed', 'F', 'fixed', 'Lr', 'T', 'D', 'Db', 'Br', 'H', 'H'] },
    y: { breaks: [0, 15, 39.5, 84.5, 85.5, 214.5, 215.5, 260.5, 285, 300], kinds: ['fixed', 'S', 'H', 'fixed', 'Wi', 'fixed', 'H', 'S', 'fixed'] },
  },
};
function tort(p) {
  const r = TORT.ref, L = +p.L, W = +p.W, D = +p.D, H = p.H == null || p.H === '' ? Math.round((D * r.H) / r.D * 2) / 2 : +p.H;
  const warnings = [];
  const z = TORT.zones;
  // the lid's front panel (below its tuck): D - H + 23.5 in MY155167; METUKA's lid front with its tuck is as deep as
  // the wall (90 on D 90: front 68 under the 22 tuck)
  const front = p.front == null || p.front === '' ? D - H + r.overlap : +p.front, base = L + (r.base - r.L);
  if (front < 10) throw new Error(`חזית המכסה (${front}) קצרה מדי`);
  const factor = { W: W / r.W, Wi: (W - 1) / (r.W - 1), D: D / r.D, Db: (D + 0.5) / (r.D + 0.5), H: H / r.H, F: front / r.front };
  // what is left of the lid after its 0.5 step and the back-corner gusset (the D x D square of the long diagonal): the
  // tip flap's 45° fold in the lip (T, 15 at the reference) and the straight rest of the lid's side (Lr, 44.5); of the
  // base after the front-corner diagonal (44.68, follows H); of the lid side above the base wall (45, H) and its step.
  // A lid as long as its wall (owner, 25.10.2026, to build and price METUKA MY175551, a tort whose lid is as deep as
  // its back wall) has neither: below 23.9 mm of lid beyond the square, both shrink together, to nothing at L = D,
  // and the gusset diagonal runs from the lid's front corner to its back corner; the tip fold goes with them.
  const beyond = L - 0.5 - 70 * factor.D;
  if (beyond < -0.5 - 1e-6) throw new Error(`האורך L (${L}) קצר מגובה הדופן D (${D}): בסגנון הזה L לפחות D`);
  const room = 15 + 44.5 * 0.2;
  if (beyond >= room) { factor.T = 1; factor.Lr = (beyond - 15) / 44.5; } else { const k = Math.max(0, beyond) / room; factor.T = k; factor.Lr = 0.2 * k; }
  factor.Br = (base - 44.68 * factor.H) / 86.32;
  factor.S = (D - 0.5 - 45 * factor.H) / 24.5;
  if (H > D - 10) throw new Error(`גובה החזית H (${H}) חייב להיות נמוך לפחות ב-10 מ״מ מהגובה D (${D})`);
  if (factor.T < 1) warnings.push(`מכסה קצר: כנף הקצה ואלכסון הקצה בשפת המכסה מקוצרים${factor.T < 0.3 ? ' ומושמטים' : ''}, האלכסון בצד המכסה מגיע עד הפינה (כמו METUKA)`);
  if (factor.Br < 0.2) throw new Error(`הבסיס קצר מדי ביחס לגובה החזית H (${H})`);
  for (const [k, v] of Object.entries({ L: L / r.L, W: factor.W, D: factor.D, H: factor.H })) {
    if (v < 0.6 || v > 1.6) warnings.push(`${k} רחוק מהמידה בסכין של הסכינאי (${r[k]}): בדקו את הסכין לפני ייצור`);
  }
  // the tip flap's fold in the lip (45°, x 115.5 .. 130.5) folds a flap that is no longer there once the tip shrinks
  const inTip = (q) => Math.min(q[0], q[2]) >= 115.4 && Math.max(q[0], q[2]) <= 130.6 && Math.abs(q[0] - q[2]) > 1;
  const tpl = factor.T < 0.3 ? { ...tortTpl, crease: tortTpl.crease.filter((q) => !inTip(q)) } : tortTpl;
  const g = stretchTemplate(tpl, z, factor);
  return {
    outer: g.outer, cuts: g.cuts, creases: g.creases, others: g.others, creasePaths: [], warnings,
    dims: [
      { key: 'L', label: 'מכסה L', nominal: L, value: L },
      { key: 'W', label: 'רוחב W', nominal: W, value: W },
      { key: 'D', label: 'דופן אחורית / צד המכסה D', nominal: D, value: D },
      { key: 'base', label: 'בסיס', value: base },
      { key: 'H', label: 'חזית ודפנות הבסיס H', value: H },
      { key: 'front', label: 'חזית המכסה', value: r1(front) },
    ],
    resolved: { L, W, D, H, front: r1(front), caliper: +p.caliper, ref: tortTpl.ref },
  };
}

// Tray with gusset corners and double walls (JobData family, owner 22.10.2026: Asadi Kandi Kasem AKK156174 /
// 156175 / 157059, CASTRO DOT140284, Michlei ZAHAV MY155589 lid; duplex). Base L x W; walls D; each wall's fold-in
// panel D - 1 on the long sides (with a 15 mm lock tab) and D - 2 on the ends; the corners fold as gussets (45°
// diagonal in the D x D corner square). From the die of AKK156174 (315 x 245 x 50), sizes crease to crease. Its lid
// is the same tray: in both pairs on file (AKK156174, DOT140284) the lid's base is 5 mm larger each way and 35 deep.
const GUSSET = {
  // lock tabs on the long sides only (AKK156174: 315 x 245 x 50, fold-in panels 49 / 48)
  2: { tpl: gussetTpl, ref: { L: 315, W: 245, D: 50, IL: 49, IW: 48 },
    zones: { x: { breaks: [0, 15, 64, 114, 429, 479, 528, 543], kinds: ['fixed', 'IL', 'D', 'L', 'D', 'IL', 'fixed'] },
      y: { breaks: [0, 48, 98, 343, 393, 441], kinds: ['IW', 'D', 'W', 'D', 'IW'] } } },
  // lock tabs on all four sides (DOT140284: 311 x 230 x 84, fold-in panels 83 / 83)
  4: { tpl: gusset4Tpl, ref: { L: 311, W: 230, D: 84, IL: 83, IW: 83 },
    zones: { x: { breaks: [0, 15, 98, 182, 493, 577, 660, 675], kinds: ['fixed', 'IL', 'D', 'L', 'D', 'IL', 'fixed'] },
      y: { breaks: [0, 15, 98, 182, 412, 496, 579, 594], kinds: ['fixed', 'IW', 'D', 'W', 'D', 'IW', 'fixed'] } } },
};
function gussetTray(p) {
  const L = +p.L, W = +p.W, D = +p.D, warnings = [];
  const tabs = +p.tabs === 4 ? 4 : 2, { tpl, ref: r, zones } = GUSSET[tabs];
  if (D < 12) throw new Error('גובה הדופן D קטן מדי לסגנון הזה (לפחות 12 מ״מ)');
  const IL = pick(p.innerL, D - 1), IW = pick(p.innerW, tabs === 4 ? D - 1 : D - 2);
  if (IL > D || IW > D) throw new Error('הדופן הפנימית לא יכולה להיות גבוהה מהדופן D');
  const factor = { L: L / r.L, W: W / r.W, D: D / r.D, IL: IL / r.IL, IW: IW / r.IW };
  for (const [k, v] of Object.entries({ L: factor.L, W: factor.W, D: factor.D })) {
    if (v < 0.4 || v > 2.2) warnings.push(`${k} רחוק מהמידה בסכין שממנה נבנה הסגנון (${r[k]}): בדקו את הסכין לפני ייצור`);
  }
  const g = stretchTemplate(tpl, zones, factor);
  return {
    outer: g.outer, cuts: g.cuts, creases: g.creases, others: g.others, creasePaths: [], warnings,
    dims: [
      { key: 'L', label: 'בסיס L', nominal: L, value: L },
      { key: 'W', label: 'בסיס W', nominal: W, value: W },
      { key: 'D', label: 'דופן D', nominal: D, value: D },
      { key: 'inner', label: 'דופן פנימית (צד ארוך / קצר)', value: `${r1(IL)} / ${r1(IW)}` },
      { key: 'tabs', label: 'לשוניות נעילה', value: tabs === 4 ? 'בארבעת הצדדים' : 'בצדדים הארוכים' },
    ],
    resolved: { L, W, D, tabs, innerL: IL, innerW: IW, caliper: +p.caliper, ref: tpl.ref },
  };
}

// Tray with rolled double long walls (JobData: Asadi Kandi Kasem AKK160468 base, PICABOX DOT140718, Moti
// MTA149478 - duplex; AKK131396 / AKK154741 / tray 2 kg - E-flute). The long walls fold up at the base, over a flat
// rim and down inside as a second panel (D + 2) whose tabs lock into slots in the base; the ends are single walls
// with ears wrapping the corners. From the die of AKK160468 (256 x 162 x 101.5). Board-dependent: the rim (duplex 4,
// E 6) and the step of folds between the side-wall and end-wall hinges (duplex 3, E 6, from AKK131396).
const ROLLED = {
  ref: { L: 256, W: 162, D: 101.5, I: 103.5, De: 101.2, rim: 4, step: 3 },
  zones: {
    x: { breaks: [0, 103.5, 107.5, 209, 212, 462, 465, 566.5, 570.5, 674], kinds: ['I', 'R', 'D', 'O', 'Lb', 'O', 'D', 'R', 'I'] },
    y: { breaks: [0, 101.2, 102.8, 263.2, 264.8, 364], kinds: ['De', 'fixed', 'Wi', 'fixed', 'De'] },
  },
};
const ROLLED_BOARD = { duplex: { rim: 4, step: 3 }, E: { rim: 6, step: 6 }, B: { rim: 9, step: 9 } };
function rolledTray(p) {
  const r = ROLLED.ref, L = +p.L, W = +p.W, D = +p.D, warnings = [];
  const bd = ROLLED_BOARD[materialOf(p)];
  const rim = pick(p.rim, bd.rim), step = bd.step;
  if (D < 15) throw new Error('גובה הדופן D קטן מדי לסגנון הזה (לפחות 15 מ״מ)');
  const factor = { D: D / r.D, I: (D + 2) / r.I, De: (D - 0.3) / r.De, R: rim / r.rim, O: step / r.step, Lb: (L - 2 * step) / (r.L - 2 * r.step), Wi: (W - 1.6) / (r.W - 1.6) };
  for (const [k, v] of Object.entries({ L: L / r.L, W: W / r.W, D: factor.D })) {
    if (v < 0.35 || v > 2.5) warnings.push(`${k} רחוק מהמידה בסכין שממנה נבנה הסגנון (${r[k]}): בדקו את הסכין לפני ייצור`);
  }
  const g = stretchTemplate(rolledTpl, ROLLED.zones, factor);
  return {
    outer: g.outer, cuts: g.cuts, creases: g.creases, others: g.others, creasePaths: [], warnings,
    dims: [
      { key: 'L', label: 'בסיס L (בין הדפנות הארוכות)', nominal: L, value: L },
      { key: 'W', label: 'בסיס W', nominal: W, value: W },
      { key: 'D', label: 'דופן D', nominal: D, value: D },
      { key: 'inner', label: 'דופן פנימית', value: r1(D + 2) },
      { key: 'rim', label: 'שפה / מדרגת קיפולים', value: `${rim} / ${step}` },
    ],
    resolved: { L, W, D, rim, step, caliper: +p.caliper, ref: rolledTpl.ref },
  };
}

// Tray with hollow (buffer) walls and lock tabs (JobData family 4, 36 dies: Michlei ZAHAV DOT146219 / DOT147005,
// Gvanim DOT152606, Mavlet X1185, the LOCK trays; ECMA B14). On every side: the wall D, a flat rim, a fold-in panel
// (D - 0.5) and a lock tab (rim - 1) that locks into the base; the end walls sit one step (tab + 0.5) inside the side
// walls' hinges. LOCK trays are the same with a wider rim frame for a plastic lid (19 mm in MY182776; 25 in the big
// DOT147005). From the die of DOT146219 (363 x 277 x 30, rim 12); X1185's CF2 is the same die.
const HOLLOW = {
  ref: { L: 363, W: 277, D: 30, I: 29.5, R: 12, T: 11, S: 11.5, Le: 340, Dx: 30.5 },
  zones: {
    x: { breaks: [0, 11, 40.5, 52.5, 83, 94.5, 434.5, 446, 476.5, 488.5, 518, 529], kinds: ['T', 'I', 'R', 'Dx', 'S', 'Le', 'S', 'Dx', 'R', 'I', 'T'] },
    y: { breaks: [0, 11, 40.5, 52.5, 82.5, 359.5, 389.5, 401.5, 431, 442], kinds: ['T', 'I', 'R', 'D', 'W', 'D', 'R', 'I', 'T'] },
  },
};
function hollowTray(p) {
  const r = HOLLOW.ref, L = +p.L, W = +p.W, D = +p.D, warnings = [];
  const rim = pick(p.rim, 12), tab = pick(p.tab, Math.max(5, rim - 1)), inner = pick(p.inner, D - 0.5), step = tab + 0.5;
  if (D < 8) throw new Error('גובה הדופן D קטן מדי לסגנון הזה (לפחות 8 מ״מ)');
  if (L - 2 * step < 20) throw new Error('האורך L קצר מדי לעומת השפה');
  const factor = { T: tab / r.T, I: inner / r.I, R: rim / r.R, D: D / r.D, Dx: (D + 0.5) / r.Dx, S: step / r.S, Le: (L - 2 * step) / r.Le, W: W / r.W };
  for (const [k, v] of Object.entries({ L: L / r.L, W: factor.W, D: factor.D })) {
    if (v < 0.3 || v > 3) warnings.push(`${k} רחוק מהמידה בסכין שממנה נבנה הסגנון (${r[k]}): בדקו את הסכין לפני ייצור`);
  }
  const g = stretchTemplate(hollowTpl, HOLLOW.zones, factor);
  return {
    outer: g.outer, cuts: g.cuts, creases: g.creases, others: g.others, creasePaths: [], warnings,
    dims: [
      { key: 'L', label: 'בסיס L (בין הדפנות הארוכות)', nominal: L, value: L },
      { key: 'W', label: 'בסיס W', nominal: W, value: W },
      { key: 'D', label: 'דופן D', nominal: D, value: D },
      { key: 'rim', label: 'שפה / לשונית / דופן פנימית', value: `${rim} / ${tab} / ${r1(inner)}` },
    ],
    resolved: { L, W, D, rim, tab, inner: r1(inner), caliper: +p.caliper, ref: hollowTpl.ref },
  };
}

// Tuck top with a 1-2-3 snap-lock bottom (JobData family 10: MES DOT152460, Jan Moor DOT152399, DEGEM DOT162087;
// ECMA A55.20). A glued tube; on top a tuck lid on an L panel with dust flaps; at the bottom four flaps that lock into
// each other with curved cuts, folded in order, no glue. From the die of DOT152460 (247 x 184.25 x 229, glue 20);
// sizes crease to crease. The top flaps and the bottom flaps follow W.
const SNAP = {
  ref: { L: 247, W: 184.25, D: 229, glue: 20 },
  zones: {
    x: { breaks: [0, 20, 267, 451.25, 699, 883], kinds: ['G', 'L', 'W', 'L', 'W'] },
    // (the tuck's hinge notches, 22.5..26.5, lie whole in one fixed strip)
    y: { breaks: [0, 22.5, 27, 209.5, 438.5, 556], kinds: ['Tk', 'fixed', 'Wt', 'D', 'W'] },
  },
};
// DOT152460's tuck-lock tab on top of the first panel (an option: the other dies have none)
const inTabArea = (pts) => pts.every(([x, y]) => x >= 110 && x <= 180 && y >= 195 && y <= 240);
const snapNoTab = {
  ...snapTpl,
  // without the tab, the panel's top edge runs straight across where it stood
  cut: [...snapTpl.cut.filter((q) => !inTabArea([[q[0], q[1]], [q[2], q[3]]])), [120.498, 209.501, 166.501, 209.501]],
  cutCurves: snapTpl.cutCurves.filter((c) => !inTabArea([[c[0], c[1]], [c[6], c[7]]])),
  crease: snapTpl.crease.filter((q) => !inTabArea([[q[0], q[1]], [q[2], q[3]]])),
};
function snapLock(p) {
  const r = SNAP.ref, L = +p.L, W = +p.W, D = +p.D, warnings = [];
  const glue = pick(p.glue, glueFor(p, { L, W }));
  // the tuck grows with W (22.5 at 184, 16.5 at 97, 15.5 at 70 in the three dies on file)
  const tuck = pick(p.tuck, r1(clamp(0.06 * W + 11.5, 12, 30)));
  const factor = { L: L / r.L, W: W / r.W, D: D / r.D, G: glue / r.glue, Tk: tuck / 22.5, Wt: (W + 0.25 - 2) / 182.5 };
  for (const [k, v] of Object.entries({ L: factor.L, W: factor.W, D: factor.D })) {
    if (v < 0.25 || v > 2.5) warnings.push(`${k} רחוק מהמידה בסכין שממנה נבנה הסגנון (${r[k]}): בדקו את הסכין לפני ייצור`);
  }
  if (W > L * 1.3) warnings.push('תחתית 1-2-3 נבנתה ל-W קטן מ-L או שווה לו: בדקו את הנעילה');
  const g = stretchTemplate(+p.lockTab ? snapTpl : snapNoTab, SNAP.zones, factor);
  return {
    outer: g.outer, cuts: g.cuts, creases: g.creases, others: g.others, creasePaths: [], warnings,
    dims: [
      { key: 'L', label: 'פאנל L', nominal: L, value: L },
      { key: 'W', label: 'פאנל W', nominal: W, value: W },
      { key: 'D', label: 'גובה הגוף D', nominal: D, value: D },
      { key: 'glue', label: 'לשונית הדבקה', value: glue },
      { key: 'tuck', label: 'טאק', value: tuck },
    ],
    resolved: { L, W, D, glue, tuck, lockTab: +p.lockTab ? 1 : 0, caliper: +p.caliper, ref: snapTpl.ref },
  };
}

// Ear box (מארז אוזניים; owner 23.10.2026: its own type, not the mailer; about 51 JobData dies: Asadi Kandi Kasem
// AKK160468 / AKK143987, PICABOX DOT140718, Moti MTA149478, MES, Iconix, DEGEM, LULL ...). The rolled-wall tray
// (rolledTray) with a lid hinged on its back wall: the lid W + 1 deep, rounded ears on its sides (about D), and a
// front flap D deep with two thumb notches that tucks inside the front wall. The lid's hinge sits 4 mm inside the
// side walls' hinges on each side. From the whole die of AKK160468 (256 x 162 x 101.5); board-dependent rim and step
// as rolledTray.
// (owner, 25.10.2026, quote 26/Q00004, 250 x 350 x 60 on E: "הפריסה יצאה מעוותת לחלוטין") The lid's side flaps are
// as wide as the wall, their ends slanting about 15° to the lid's hinges and turning down in a rounded corner; each end
// (slant and corner) now sits in a zone of its own that follows the wall (Dt), so a deep lid on low walls keeps the
// angle instead of stretching it to 45°; the middle of the lid's depth (Wm) takes the rest. A lid too shallow for its
// ends shortens them too (flatter, with a warning). The round ears of the lid's front flap, as big as the wall,
// stretch with it, and so do the flap ends' rounded corners (stretchCorners), instead of keeping the 101.5 die's
// size; the finger notches keep theirs.
const EAR = {
  ref: { L: 256, W: 162, D: 101.5, I: 103.5, De: 101.2, rim: 4, step: 3, lid: 163, lidW: 242, taper: 95.7, lidMid: 67.3 },
  zones: {
    x: { breaks: [0, 103.5, 107.5, 209, 212, 216, 458, 462, 465, 566.5, 570.5, 674], kinds: ['I', 'R', 'D', 'O', 'fixed', 'Ll', 'fixed', 'O', 'D', 'R', 'I'] },
    y: { breaks: [0, 101.5, 148.6, 215.9, 264.5, 365.7, 367.3, 527.7, 529.3, 628.5], kinds: ['Df', 'Dt', 'Wm', 'Dt', 'De', 'fixed', 'Wi', 'fixed', 'De'] },
  },
};
function earBox(p) {
  const r = EAR.ref, L = +p.L, W = +p.W, D = +p.D, warnings = [];
  const bd = ROLLED_BOARD[materialOf(p)];
  const rim = pick(p.rim, bd.rim), step = bd.step;
  if (D < 15) throw new Error('גובה הדופן D קטן מדי לסגנון הזה (לפחות 15 מ״מ)');
  // the lid is W + 1 deep: its two flap ends (95.7 at the reference, following D) and the middle (at least a tenth of
  // the reference's 67.3)
  const ends = Math.min(D / r.D, (W + 1 - 0.1 * r.lidMid) / r.taper);
  if (ends <= 0) throw new Error(`הרוחב W קטן מדי לסגנון הזה: המכסה צריך לפחות ${Math.ceil(0.1 * r.lidMid + 5)} מ״מ עומק`);
  if (ends < (D / r.D) * 0.98) warnings.push('המכסה רדוד ביחס לדופן: קצוות כנפי המכסה מקוצרים ושטוחים יותר מבסכין המקור');
  const factor = {
    D: D / r.D, Df: D / r.D, Dt: ends, I: (D + 2) / r.I, De: (D - 0.3) / r.De, R: rim / r.rim, O: step / r.step,
    Ll: (L - 2 * step - 8) / r.lidW, Wi: (W - 1.6) / (r.W - 1.6),
    Wm: (W + 1 - r.taper * ends) / r.lidMid,
  };
  for (const [k, v] of Object.entries({ L: L / r.L, W: W / r.W, D: factor.D })) {
    if (v < 0.35 || v > 2.5) warnings.push(`${k} רחוק מהמידה בסכין שממנה נבנה הסגנון (${r[k]}): בדקו את הסכין לפני ייצור`);
  }
  const g = stretchTemplate(earTpl, EAR.zones, factor, { stretchCorners: true });
  return {
    outer: g.outer, cuts: g.cuts, creases: g.creases, others: g.others, creasePaths: [], warnings,
    dims: [
      { key: 'L', label: 'בסיס L (בין הדפנות הארוכות)', nominal: L, value: L },
      { key: 'W', label: 'בסיס W', nominal: W, value: W },
      { key: 'D', label: 'דופן D', nominal: D, value: D },
      { key: 'lid', label: 'מכסה (רוחב × עומק)', value: `${r1(L - 2 * step - 8)} × ${r1(W + 1)}` },
      { key: 'rim', label: 'שפה / מדרגת קיפולים', value: `${rim} / ${step}` },
    ],
    resolved: { L, W, D, rim, step, caliper: +p.caliper, ref: earTpl.ref },
  };
}

// Tray with a hinged lid and tuck (JobData family 22: Asadi Kandi Kasem AKK156106, Ogen HZOHAR DOT156792; the box of
// the owner's photo, ECMA B20.01-like). Base L x W; front and back walls D; the lid on the back wall, W deep, with a
// tuck; the side walls carry gusset triangles (45° folds from each base corner through the wall and its tab) so the
// corners close without glue. From the die of AKK156106 (279.3 x 180 x 55, tabs 18, tuck 30.75). The gusset squares
// are D + tab each way, so the folds stay at 45°.
const LIDTRAY = {
  ref: { L: 279.3, W: 180, D: 55, tab: 18, tuck: 30.75 },
  zones: {
    x: { breaks: [0, 18, 73, 73.35, 352.65, 353, 408, 426], kinds: ['T', 'D', 'fixed', 'L', 'fixed', 'D', 'T'] },
    y: { breaks: [0, 30.75, 210, 265, 338, 372, 445, 500], kinds: ['Tk', 'Wl', 'D', 'G', 'Wm', 'G', 'D'] },
  },
};
function lidTray(p) {
  const r = LIDTRAY.ref, L = +p.L, W = +p.W, D = +p.D, warnings = [];
  const tab = pick(p.tab, r.tab), tuck = pick(p.tuck, r1(clamp(0.15 * W + 3.75, 15, 45)));
  const g45 = D + tab; // the gusset square
  if (W - 2 * g45 < 5) throw new Error(`הרוחב W קטן מדי לדופן ולשונית האלה: צריך לפחות ${Math.ceil(2 * g45 + 5)} מ״מ`);
  const factor = { L: (L - 0.7) / (r.L - 0.7), D: D / r.D, T: tab / r.tab, Tk: tuck / r.tuck, Wl: (W - 0.75) / (r.W - 0.75), G: g45 / (r.D + r.tab), Wm: (W - 2 * g45) / (r.W - 2 * (r.D + r.tab)) };
  for (const [k, v] of Object.entries({ L: L / r.L, W: W / r.W, D: factor.D })) {
    if (v < 0.35 || v > 2.5) warnings.push(`${k} רחוק מהמידה בסכין שממנה נבנה הסגנון (${r[k]}): בדקו את הסכין לפני ייצור`);
  }
  const g = stretchTemplate(lidTrayTpl, LIDTRAY.zones, factor);
  return {
    outer: g.outer, cuts: g.cuts, creases: g.creases, others: g.others, creasePaths: [], warnings,
    dims: [
      { key: 'L', label: 'בסיס L', nominal: L, value: L },
      { key: 'W', label: 'בסיס W (וגם עומק המכסה)', nominal: W, value: W },
      { key: 'D', label: 'דופן D', nominal: D, value: D },
      { key: 'tuck', label: 'טאק / לשוניות צד', value: `${tuck} / ${tab}` },
    ],
    resolved: { L, W, D, tab, tuck, caliper: +p.caliper, ref: lidTrayTpl.ref },
  };
}

export const STYLES = {
  ste: {
    name: 'טאק ישר (Straight Tuck End)', ref: 'ECMA A20 family (straight tuck end)',
    desc: 'שני המכסים על אותו פאנל (הגב), כנפי אבק בצדדים.',
    params: [...P_MAIN, P_GLUE, P_TUCK, P_DUST, P_RAD, { key: 'lockTab', label: 'לשונית נעילה לטאק (0/1)', unit: '', def: 0, min: 0, max: 1, step: 1, hint: 'לשונית מעוגלת בפאנל שמול המכסה שננעלת בחריץ בטאק (X0856)' }, { key: 'lockWidth', label: 'רוחב לשונית הנעילה', unit: 'מ״מ', auto: '0.21×L', min: 8, max: 60, step: 0.5 }], build: (p) => tuckBox(p, false),
  },
  rte: {
    name: 'טאק הפוך (Reverse Tuck End)', ref: 'ECMA A20 family (reverse tuck end)',
    desc: 'מכסה עליון על הגב ומכסה תחתון על החזית.',
    params: [...P_MAIN, P_GLUE, P_TUCK, P_DUST, P_RAD, { key: 'lockTab', label: 'לשונית נעילה לטאק (0/1)', unit: '', def: 0, min: 0, max: 1, step: 1, hint: 'לשונית מעוגלת בפאנל שמול המכסה שננעלת בחריץ בטאק (X0856)' }, { key: 'lockWidth', label: 'רוחב לשונית הנעילה', unit: 'מ״מ', auto: '0.21×L', min: 8, max: 60, step: 0.5 }], build: (p) => tuckBox(p, true),
  },
  sealEnd: {
    name: 'קופסה מודבקת בשני הקצוות (Seal End)', ref: 'glue-end carton, ECMA A60 family (JobData DOT144104, DOT157134, F~b PF8041)',
    desc: 'צינור מודבק בצד, ובכל קצה שתי כנפיים ראשיות על פאנלי L ושתי כנפי אבק על פאנלי W, הכול מודבק סגור (בלי טאק). קופסת דגני בוקר / פלאפל / גלידה. נסגרת במכונה.',
    params: [...P_MAIN, P_GLUE,
      { key: 'major', label: 'כנף ראשית (פאנל 1)', unit: 'מ״מ', auto: 'W−1', min: 5, max: 400, step: 0.5 },
      { key: 'major2', label: 'כנף ראשית (פאנל 3)', unit: 'מ״מ', auto: 'כמו פאנל 1', min: 5, max: 400, step: 0.5, hint: 'DOT157134: כנף פנימית של חצי הרוחב וכנף חיצונית שמכסה את כל הקצה' },
      { key: 'dust', label: 'כנפי אבק', unit: 'מ״מ', auto: '0.85×W, עד 30', min: 3, max: 200, step: 0.5 }],
    build: (p) => sealEnd(p),
  },
  snapLock: {
    name: 'תחתית נעילה 1-2-3 עם טאק עליון', ref: 'tuck top, 1-2-3 snap-lock bottom (ECMA A55.20; MES DOT152460)',
    desc: 'צינור מודבק בצד. למעלה מכסה טאק עם כנפי אבק, למטה ארבע כנפיים שננעלות זו בזו בחיתוכים מעוגלים, בלי דבק. זולה מתחתית קריסה. נבנה מהסכין של DOT152460. המידות = מביג לביג.',
    params: [
      { key: 'L', label: 'פאנל L (בין הביגים)', unit: 'מ״מ', def: 247, min: 30, step: 0.5, main: true },
      { key: 'W', label: 'פאנל W (בין הביגים)', unit: 'מ״מ', def: 184, min: 20, step: 0.5, main: true },
      { key: 'D', label: 'גובה הגוף D (בין הביגים)', unit: 'מ״מ', def: 229, min: 30, step: 0.5, main: true },
      { ...P_MAIN[3] },
      { ...P_GLUE, auto: 'לפי החומר' },
      { key: 'tuck', label: 'עומק הטאק', unit: 'מ״מ', auto: '0.06×W + 11.5', min: 8, max: 40, step: 0.5 },
      { key: 'lockTab', label: 'לשונית נעילה לטאק (0/1)', unit: '', def: 0, min: 0, max: 1, step: 1 },
    ],
    build: snapLock, template: true,
  },
  crash: {
    name: 'תחתית קריסה (Crash Lock / Auto Bottom)', ref: 'ECMA A60 family; the standard bottom measured on JobData family 1 (DOT158571, DOT148922, DOT163634, PK102801G ...)',
    desc: 'מכסה טאק למעלה, תחתית אוטומטית: בכל פאנל L כנף נעילה עם קפל 45° ומשולש הדבקה, בכל פאנל W כנף טרפז. התחתית מודבקת במפעל, קורסת שטוחה ונפתחת לבד. L הפאנל הרחב.',
    params: [...P_MAIN, P_GLUE, P_TUCK, P_DUST, P_RAD,
      { key: 'lock', label: 'עומק לשונית הנעילה', unit: 'מ״מ', auto: 'max(12, W/4)', min: 4, max: 80, step: 0.5, hint: 'מעבר לקו הנעילה (W/2): כמה כל כנף נעילה נכנסת מתחת לשנייה' },
      { key: 'lidFront', label: 'מכסה הטאק על הפאנל הראשון (0/1)', unit: '', def: 0, min: 0, max: 1, step: 1, hint: 'ליד לשונית ההדבקה, במקום על הפאנל השלישי' }],
    build: crashLock,
  },
  mailer: {
    name: 'קופסת משלוח (Mailer)', ref: 'FEFCO 0427-like',
    desc: 'בסיס, דפנות צד כפולות עם לשוניות לחריצים, אוזניים, מכסה עם לשונית קדמית.',
    params: [
      { ...P_MAIN[0], def: 200 }, { ...P_MAIN[1], def: 150 }, { ...P_MAIN[2], def: 60 }, { ...P_MAIN[3], def: 1.5 }, P_MAIN[4],
      { ...P_TUCK, label: 'לשונית מכסה קדמית' }, P_RAD,
      { key: 'ear', label: 'אוזניים', unit: 'מ״מ', auto: true, min: 5, max: 200, step: 0.5 },
      { key: 'lidFlap', label: 'כנפי מכסה', unit: 'מ״מ', auto: true, min: 3, max: 200, step: 0.5 },
      { key: 'roll', label: 'גלגול דופן', unit: 'מ״מ', auto: '2× עובי', min: 0, max: 20, step: 0.1 },
    ],
    build: mailer,
  },
  tray: {
    name: 'מגש דפנות כפולות עם אוזניים (Tray)', ref: 'double-wall tray, corner ears',
    desc: 'בסיס L×W, ארבע דפנות משופעות עם כנף מתקפלת פנימה, אוזניים בפינות על כנפי הצד. המידות = מביג לביג (בלי תוספת).',
    params: [
      { ...P_MAIN[0], def: 129 }, { ...P_MAIN[1], def: 129 }, { ...P_MAIN[2], def: 35, label: 'גובה דופן D' }, { ...P_MAIN[3], def: 0.5 },
      { ...P_MAIN[4], auto: '0', hint: 'נוסף לכל מידה בין ביג לביג. במגש ברירת המחדל 0, כמו בשרטוטי הסכינאי' },
      { key: 'inner', label: 'כנף פנימית', unit: 'מ״מ', auto: 'D', min: 5, max: 300, step: 0.5 },
      { key: 'flare', label: 'התרחבות דופן', unit: 'מ״מ', auto: '0.215×D', min: 0, max: 60, step: 0.05 },
      { key: 'ear', label: 'גובה אוזן', unit: 'מ״מ', auto: 'D−10', min: 3, max: 200, step: 0.5 },
      { key: 'earGap', label: 'מרווח ציר האוזן', unit: 'מ״מ', def: 2.05, min: 0, max: 10, step: 0.05 },
      { key: 'earOuter', label: 'זווית צד חיצוני של האוזן', unit: '°', def: 24, min: 0, max: 60, step: 0.5 },
      { key: 'earInner', label: 'זווית צד פנימי של האוזן', unit: '°', def: 14, min: 0, max: 60, step: 0.5 },
    ],
    build: tray,
  },
  trayEars: {
    name: 'מגש עם אוזניים (בראנץ\', הדבקה או נעילה)', ref: 'tray, single sloped walls, corner ears glued or locked (T8299; JobData MY182120 / MY177680)',
    desc: 'בסיס L×W, ארבע דפנות משופעות (10°), אוזן בכל קצה של הדופן הארוכה שנדבקת על הדופן הקצרה, או ננעלת בלי דבק בחלון משולש באוזן (אפשרות). מגשי אוכל. המידות = מביג לביג.',
    params: [
      { ...P_MAIN[0], def: 190 }, { ...P_MAIN[1], def: 140 }, { ...P_MAIN[2], def: 40, label: 'גובה דופן D' }, { ...P_MAIN[3], def: 0.5 },
      { ...P_MAIN[4], auto: '0', hint: 'נוסף לכל מידה בין ביג לביג. במגש ברירת המחדל 0, כמו בשרטוטי הסכינאי' },
      { key: 'flareDeg', label: 'שיפוע הדפנות', unit: '°', def: 10, min: 0, max: 30, step: 0.5 },
      { key: 'earDepth', label: 'עומק אוזן מפינת הבסיס', unit: 'מ״מ', auto: '0.69×D', min: 3, max: 200, step: 0.1 },
      { key: 'earTop', label: 'תחילת קצה האוזן (מהשפה)', unit: 'מ״מ', auto: '0.347×D', min: 0, max: 200, step: 0.1 },
      { key: 'earBottom', label: 'סוף קצה האוזן (מהשפה)', unit: 'מ״מ', auto: '0.717×D', min: 0, max: 200, step: 0.1 },
      { key: 'earRound', label: 'רדיוס פינות האוזן', unit: 'מ״מ', auto: '0.075×D', min: 0, max: 20, step: 0.1 },
      { key: 'relief', label: 'חריץ שחרור בפינת הבסיס', unit: 'מ״מ', auto: '0.075×D', min: 0, max: 20, step: 0.1 },
      { key: 'earWindow', label: 'חלון נעילה באוזניים (0/1)', unit: '', def: 0, min: 0, max: 1, step: 1, hint: 'חלון משולש בכל אוזן: המגש ננעל בלי דבק (MY182120, MY177680)' },
    ],
    build: trayEars,
  },
  pillow: {
    name: 'קופסת כרית (Pillow)', ref: 'pillow pack, curved end flaps',
    desc: 'שני פאנלים ולשונית הדבקה, סגירה בכנפיים מעוגלות: כנף עם חריץ וכנף עם לשונית בכל קצה. הקצה החופשי מקוצר. אופציה: 4 חלונות רבע עיגול.',
    params: [
      { key: 'W', label: 'רוחב פאנל W', unit: 'מ״מ', def: 82, min: 20, step: 0.5, main: true },
      { key: 'L', label: 'אורך גוף L (בין הפינות)', unit: 'מ״מ', def: 156, min: 30, step: 0.5, main: true },
      { key: 'caliper', label: 'עובי קרטון', unit: 'מ״מ', def: 0.45, min: 0.1, max: 8, step: 0.05, main: true },
      { key: 'trim', label: 'קיצור הפאנל החופשי', unit: 'מ״מ', def: 0.95, min: 0, max: 10, step: 0.05 },
      { key: 'sag', label: 'עומק קשת החיתוך', unit: 'מ״מ', auto: '0.183×W', min: 2, max: 100, step: 0.1 },
      { key: 'creaseSag', label: 'עומק קשת הביג', unit: 'מ״מ', auto: '= קשת החיתוך', min: 2, max: 100, step: 0.1 },
      { key: 'glue', label: 'לשונית הדבקה', unit: 'מ״מ', auto: '0.171×W', min: 5, max: 40, step: 0.1 },
      { key: 'glueRise', label: 'שיפוע קצה הלשונית', unit: 'מ״מ', auto: true, min: 0, max: 40, step: 0.1 },
      { key: 'tab', label: 'רדיוס לשונית נעילה', unit: 'מ״מ', auto: '0.116×W', min: 2, max: 40, step: 0.1 },
      { key: 'tabOut', label: 'מרכז הלשונית מחוץ לקו הפינות', unit: 'מ״מ', def: 0.45, min: -10, max: 10, step: 0.05 },
      { key: 'scoopIn', label: 'עומק הקשת הקעורה מעבר לקו הפינות', unit: 'מ״מ', def: 1.0, min: -10, max: 10, step: 0.05 },
      { key: 'notch', label: 'רדיוס חריץ', unit: 'מ״מ', auto: '0.116×W', min: 2, max: 40, step: 0.1 },
      { key: 'notchInset', label: 'מרכז החריץ מתחת לקודקוד', unit: 'מ״מ', def: 1.5, min: -20, max: 20, step: 0.1 },
      { key: 'fillet', label: 'עיגול פינות הלשונית והחריץ', unit: 'מ״מ', def: 1.0, min: 0, max: 5, step: 0.1 },
      { key: 'windows', label: 'חלונות רבע עיגול (0/1)', unit: '', def: 0, min: 0, max: 1, step: 1 },
      { key: 'winR', label: 'גודל חלון (צלע)', unit: 'מ״מ', auto: '0.195×W', min: 3, max: 100, step: 0.1 },
      { key: 'winArcR', label: 'רדיוס קשת החלון', unit: 'מ״מ', auto: '0.875× גודל', min: 1, max: 100, step: 0.1 },
      { key: 'winOffset', label: 'מרחק החלון ממרכז הפאנל', unit: 'מ״מ', auto: true, min: 0, max: 100, step: 0.1 },
      { key: 'winBottom', label: 'גובה החלון מהפינות התחתונות', unit: 'מ״מ', auto: true, min: 0, max: 300, step: 0.1 },
      { key: 'winRound', label: 'עיגול פינות החלון', unit: 'מ״מ', def: 0.5, min: 0, max: 10, step: 0.1 },
    ],
    build: pillow,
  },
  bio: {
    name: 'BIO — מגש / קופסת טייק אווי עם מכסה', ref: 'take-away trays with lid flaps (Oman Laser DOT164459 / DOT164301 / DOT164003)',
    desc: 'מגש או קופסה עם פינות מקופלות ושתי כנפי מכסה: אחת עם חריצי אצבע ואחת עם חריצי נעילה. המידות בוחרות את הסכין של הסכינאי הקרובה אליהן (שניצל שטוח, BIO 3 עמוק, BIO pack מרובע ועמוק), והיא מותאמת למידות. המידות = מביג לביג.',
    params: [...bioParams('bioShnitzel'), { key: 'variant', label: 'סכין בסיס: 1 שניצל · 2 BIO 3 · 3 pack · 4 המבורגר', unit: '', auto: 'הקרובה למידות (1–3)', min: 1, max: 4, step: 1 }],
    build: bioAny, template: true,
  },
  // the three dies on their own: hidden, for jobs saved before they became one BIO
  bioShnitzel: {
    name: 'BIO שניצל — מגש טייק אווי עם מכסה', ref: 'take-away tray with lid flaps (Oman Laser DOT164459)',
    desc: 'מגש עם פינות מקופלות ושתי כנפי מכסה: אחת עם חריצי אצבע ואחת עם חריצי נעילה. הסכין של הסכינאי, מותאמת למידות. המידות = מביג לביג.',
    params: bioParams('bioShnitzel'), build: bio('bioShnitzel'), template: true, hidden: true,
  },
  bio3: {
    name: 'BIO 3 — מגש טייק אווי עמוק עם מכסה', ref: 'deep take-away tray, flared walls, lid flaps (Oman Laser DOT164301)',
    desc: 'מגש עמוק עם דפנות משופעות, פינות מקופלות ושתי כנפי מכסה. הסכין של הסכינאי, מותאמת למידות. המידות = מביג לביג.',
    params: bioParams('bio3'), build: bio('bio3'), template: true, hidden: true,
  },
  bioPack: {
    name: 'BIO pack — קופסת טייק אווי 150×150×90', ref: 'take-away box, flared walls, lid flaps (Oman Laser DOT164003)',
    desc: 'קופסה מרובעת עמוקה עם דפנות משופעות, פינות מקופלות ומכסה משתי כנפיים. הסכין של הסכינאי, מותאמת למידות. המידות = מביג לביג (150×150×90 הם המידות החיצוניות).',
    params: bioParams('bioPack'), build: bio('bioPack'), template: true, hidden: true,
  },
  gussetTray: {
    name: 'מגש פינות גוסט עם דופן כפולה', ref: 'tray with gusset corners and double walls, lock tabs (Asadi Kandi Kasem AKK156174)',
    desc: 'בסיס, ארבע דפנות כפולות (הדופן הפנימית מתקפלת פנימה, עם לשונית נעילה בצד הארוך) ופינות שמתקפלות כגוסט באלכסון. נבנה מהסכין של AKK156174 ונבדק מול עוד חמש מידות. המכסה: אותו מגש, גדול ב-5 מ״מ לכל כיוון. המידות = מביג לביג.',
    params: [
      { key: 'L', label: 'אורך בסיס L (בין הביגים)', unit: 'מ״מ', def: 315, min: 60, step: 0.5, main: true },
      { key: 'W', label: 'רוחב בסיס W (בין הביגים)', unit: 'מ״מ', def: 245, min: 50, step: 0.5, main: true },
      { key: 'D', label: 'גובה דופן D', unit: 'מ״מ', def: 50, min: 12, step: 0.5, main: true },
      { ...P_MAIN[3], def: 0.5 },
      { key: 'tabs', label: 'לשוניות נעילה: 2 (צדדים ארוכים) או 4', unit: '', def: 2, min: 2, max: 4, step: 2 },
      { key: 'innerL', label: 'דופן פנימית בצד הארוך', unit: 'מ״מ', auto: 'D−1', min: 5, step: 0.5 },
      { key: 'innerW', label: 'דופן פנימית בצד הקצר', unit: 'מ״מ', auto: 'D−2 (ב-4 לשוניות D−1)', min: 5, step: 0.5 },
    ],
    build: gussetTray, template: true,
  },
  earBox: {
    name: 'מארז אוזניים — מגש דופן מגולגלת עם מכסה מחובר', ref: 'ear box: rolled-wall tray with a lid hinged on the back wall, lid ears and a front tuck (Asadi Kandi Kasem AKK160468)',
    desc: 'המגש עם הדפנות הארוכות המגולגלות, ועליו מכסה שמחובר לדופן האחורית: אוזניים מעוגלות בצדי המכסה, וכנף קדמית עם שני חריצי אגודל שנכנסת לתוך הדופן הקדמית. מתאים לדופלקס ולגל E. נבנה מהסכין השלמה של AKK160468. המידות = מביג לביג.',
    params: [
      { key: 'L', label: 'אורך בסיס L (בין הדפנות הארוכות)', unit: 'מ״מ', def: 256, min: 60, step: 0.5, main: true },
      { key: 'W', label: 'רוחב בסיס W', unit: 'מ״מ', def: 162, min: 40, step: 0.5, main: true },
      { key: 'D', label: 'גובה דופן D', unit: 'מ״מ', def: 101.5, min: 15, step: 0.5, main: true },
      { ...P_MAIN[3], def: 0.5 },
      { key: 'rim', label: 'רוחב השפה', unit: 'מ״מ', auto: 'דופלקס 4, גל E 6', min: 1, max: 20, step: 0.5 },
    ],
    build: earBox, template: true,
  },
  lidTray: {
    name: 'מגש עם מכסה מחובר וטאק', ref: 'tray with a hinged lid, tuck front and gusset corners (Asadi Kandi Kasem AKK156106; ECMA B20.01-like)',
    desc: 'בסיס, דופן קדמית ואחורית, מכסה על הדופן האחורית עם טאק, ודפנות צד עם משולשי גוסט בפינות שנסגרים בלי דבק. מאפים, עוגיות, מגשי אוכל. נבנה מהסכין של AKK156106. המידות = מביג לביג.',
    params: [
      { key: 'L', label: 'אורך בסיס L (בין הביגים)', unit: 'מ״מ', def: 279.3, min: 60, step: 0.5, main: true },
      { key: 'W', label: 'רוחב בסיס W (וגם עומק המכסה)', unit: 'מ״מ', def: 180, min: 40, step: 0.5, main: true },
      { key: 'D', label: 'גובה דופן D', unit: 'מ״מ', def: 55, min: 10, step: 0.5, main: true },
      { ...P_MAIN[3], def: 0.5 },
      { key: 'tab', label: 'לשונית בדפנות הצד', unit: 'מ״מ', def: 18, min: 5, max: 40, step: 0.5 },
      { key: 'tuck', label: 'טאק המכסה', unit: 'מ״מ', auto: '0.15×W + 3.75', min: 10, max: 60, step: 0.5 },
    ],
    build: lidTray, template: true,
  },
  rolledTray: {
    name: 'מגש דופן מגולגלת עם נעילה', ref: 'tray with rolled double long walls locking into the base (Asadi Kandi Kasem AKK160468)',
    desc: 'בסיס, שתי דפנות ארוכות שמתגלגלות מעל שפה ויורדות פנימה ונועלות בחריצים בבסיס, ודפנות קצה בודדות עם אוזניים בפינות. מתאים לדופלקס ולגל E (השפה ומדרגת הקיפולים לפי החומר). נבנה מהסכין של AKK160468. המידות = מביג לביג.',
    params: [
      { key: 'L', label: 'אורך בסיס L (בין הדפנות הארוכות)', unit: 'מ״מ', def: 256, min: 60, step: 0.5, main: true },
      { key: 'W', label: 'רוחב בסיס W', unit: 'מ״מ', def: 162, min: 40, step: 0.5, main: true },
      { key: 'D', label: 'גובה דופן D', unit: 'מ״מ', def: 101.5, min: 15, step: 0.5, main: true },
      { ...P_MAIN[3], def: 0.5 },
      { key: 'rim', label: 'רוחב השפה', unit: 'מ״מ', auto: 'דופלקס 4, גל E 6', min: 1, max: 20, step: 0.5 },
    ],
    build: rolledTray, template: true,
  },
  hollowTray: {
    name: 'מגש דופן חלולה עם לשוניות נעילה (וגם LOCK)', ref: 'tray with hollow (buffer) walls, rim and lock tabs; LOCK = wide rim frame for a plastic lid (ECMA B14, Michlei ZAHAV DOT146219)',
    desc: 'בכל צד: דופן, שפה שטוחה, דופן פנימית שיורדת פנימה ולשונית שננעלת בבסיס. מגש LOCK הוא אותו מגש עם שפה רחבה (כ-19 מ״מ) שמכסה פלסטיק נסגר עליה. נבנה מהסכין של DOT146219. המידות = מביג לביג.',
    params: [
      { key: 'L', label: 'אורך בסיס L (בין הדפנות הארוכות)', unit: 'מ״מ', def: 363, min: 60, step: 0.5, main: true },
      { key: 'W', label: 'רוחב בסיס W', unit: 'מ״מ', def: 277, min: 40, step: 0.5, main: true },
      { key: 'D', label: 'גובה דופן D', unit: 'מ״מ', def: 30, min: 8, step: 0.5, main: true },
      { ...P_MAIN[3], def: 0.5 },
      { key: 'rim', label: 'רוחב השפה (LOCK: כ-19)', unit: 'מ״מ', def: 12, min: 4, max: 40, step: 0.5, main: true },
      { key: 'tab', label: 'לשונית נעילה', unit: 'מ״מ', auto: 'שפה − 1', min: 3, max: 40, step: 0.5 },
      { key: 'inner', label: 'דופן פנימית', unit: 'מ״מ', auto: 'D − 0.5', min: 5, step: 0.5 },
    ],
    build: hollowTray, template: true,
  },
  tort: {
    name: 'מארז טורט — קופסת עוגה עם מכסה מחובר', ref: 'cake box with hinged lid, tuck front, gusseted lid sides (MY155167)',
    desc: 'בסיס עם דפנות נמוכות וחזית נמוכה, דופן אחורית גבוהה ומכסה עם דפנות צד עמוקות (אלכסון ריץ בפינה) וחזית עם לשונית נעילה. הסכין של הסכינאי, מותאמת למידות. המידות = מביג לביג, כמו בשרטוט: מכסה L × רוחב W × דופן אחורית D.',
    params: [
      { key: 'L', label: 'אורך מכסה L (בין הביגים)', unit: 'מ״מ', def: 130, min: 25, step: 0.5, main: true, hint: 'לפחות D: מכסה באורך הדופן (L = D) כמו METUKA' },
      { key: 'W', label: 'רוחב W (בין הביגים)', unit: 'מ״מ', def: 130, min: 40, step: 0.5, main: true },
      { key: 'D', label: 'גובה דופן אחורית D', unit: 'מ״מ', def: 70, min: 25, step: 0.5, main: true },
      { ...P_MAIN[3], def: 0.5 },
      { key: 'H', label: 'גובה חזית ודפנות הבסיס H', unit: 'מ״מ', auto: '0.643×D', min: 10, max: 300, step: 0.5, hint: 'בסכין של הסכינאי 45 ל-D 70' },
      { key: 'front', label: 'חזית המכסה (מתחת לטאק)', unit: 'מ״מ', auto: 'D − H + 23.5', min: 10, max: 300, step: 0.5, hint: 'METUKA: 68 (חזית המכסה עם הטאק בעומק הדופן)' },
    ],
    build: tort, template: true,
  },
  sleeve: {
    name: 'שרוול (Sleeve)', ref: 'tube, open ends',
    desc: 'שרוול פתוח בשני הקצוות. D = אורך השרוול. אפשר חריץ אגודל.',
    params: [P_MAIN[0], P_MAIN[1], { ...P_MAIN[2], label: 'אורך D (שרוול)', def: 100 }, P_MAIN[3], P_MAIN[4], P_GLUE,
      { key: 'notch', label: 'חריץ אגודל (קוטר, 0 = בלי)', unit: 'מ״מ', def: 0, min: 0, max: 60, step: 1 }],
    build: sleeve,
  },
  // corner-glued trays (4 / 6 corners on the folder-gluer), from the plant's own dies: style-corners.mjs
  ...CORNER_STYLES,
  // a die from a photo of a box that is none of the styles: the model's description of the blank (blank.mjs). Hidden:
  // not in the style list and not offered to the model as a style; rebuilt from { style: 'photoBlank', params: { description } }
  photoBlank: {
    materials: ['duplex', 'E', 'B'],
    name: 'קו סכין מתמונה', ref: 'die line described from a photo', hidden: true,
    desc: 'קו סכין שנבנה מתיאור הפריסה בתמונה: פאנלים, כנפיים, אוזניים, וכל החורים והחריצים. המידות מוערכות מהתמונה.',
    params: [{ key: 'description', label: 'תיאור הפריסה', type: 'json' }],
    build: (p) => buildBlank(p.description),
  },
};

// One "4 corners" (owner, 25.10.2026: "שני אלה הם אותו דבר, שניהם 4 פינות"): the tray with a lid and tuck on its back
// wall and 45° folds in its side walls is one style with two dies: 1, the plant's, the corners glued on the
// folder-gluer (style-corners.mjs); 2, AKK156106's, the corners closing as gusset triangles with tabs, no glue
// (lidTray). The lid tray stays as a hidden style for jobs saved under its name.
{
  const glued = STYLES.corners4.build;
  STYLES.corners4.name = '4 פינות — מגש עם מכסה וטאק';
  STYLES.corners4.ref = 'tray with a hinged lid, tuck and 45° corner folds: plant dies 0.5 / 1.5 kg (glued corners), AKK156106 (gusset corners)';
  STYLES.corners4.desc = 'בסיס, דופן קדמית ואחורית, מכסה על הדופן האחורית עם טאק, וקיפול 45° מכל פינת בסיס בדפנות הצד. שתי סכינים: 1, של המפעל, הפינות מודבקות במכונת ההדבקה (אוזניים ורצועת שפה); 2, של AKK156106, הפינות נסגרות כמשולשי גוסט עם לשוניות, בלי דבק. המידות = מביג לביג.';
  STYLES.corners4.params = [...STYLES.corners4.params,
    { key: 'variant', label: 'סכין: 1 פינות מודבקות (המפעל) · 2 משולשי גוסט עם לשוניות (AKK156106)', unit: '', def: 1, min: 1, max: 2, step: 1 },
    { key: 'tab', label: 'לשונית בדפנות הצד (סכין 2)', unit: 'מ״מ', def: 18, min: 5, max: 40, step: 0.5 }];
  STYLES.corners4.build = (p) => {
    if (+p.variant !== 2) return glued(p);
    const u = lidTray(p);
    return { ...u, resolved: { ...u.resolved, variant: 2 } };
  };
  STYLES.lidTray.hidden = true;
  // the photo model still names it (its answer has no die number): GOLD FLOW shows it as the 4 corners, die 2
  STYLES.lidTray.photo = true;
  STYLES.lidTray.name = '4 פינות — משולשי גוסט עם לשוניות (סכין 2)';
}

// which boards each style is built and checked for (a style built from a folding-board die is that board's die; on
// flute it needs a die maker's flute die first: generateUnit warns)
// the fit (truth.mjs) also tries these shapes of a style
STYLES.tray.fitVariants = [{ flare: 0 }];
// the burger die is chosen by hand, so the fit tries it too, from its own sizes
STYLES.bio.fitVariants = [{ variant: 4, L: 138.8, W: 195.3, D: 48 }];
// a tuck box with a lock tongue (X0856) is tried too
STYLES.ste.fitVariants = [{ lockTab: 1 }];
STYLES.crash.fitVariants = [{ lidFront: 1 }];
// a tort whose lid is as long as its wall (METUKA MY175551: 90 / 170 / 90, front wall 28): the fit starts there too
STYLES.tort.fitVariants = [{ L: 90, W: 170, D: 90 }];
STYLES.rte.fitVariants = [{ lockTab: 1 }];
// the gusset-corner die of the 4 corners, from its own sizes
STYLES.corners4.fitVariants = [{ variant: 2, L: 279.3, W: 180, D: 55 }];

// Lids (owner, 22.10.2026: "הכנסת מידות בסיס יתן אוטומטית מכסה לפי העובי"): a tray's lid is the same tray, its top
// panel as wide as the base's rim on the outside plus the clearance of the board, so it slides over: lid L = base L +
// 2 x (wall flare + wall layers x t + clearance). Wall layers: 2 for a double wall, 1 for a single one. The lid's depth
// is the caller's (default: the base's D + 2, a full telescope). From the E-flute base + lid sample: the lid panel is
// about 5 mm larger than the base on a single-wall side and 12 mm on a double-wall side; these numbers are starting
// values until more pairs are measured (lidFor in index.mjs, pairs from the JobData scan).
const lidOf = (layers) => (p, unit, depth, clearance) => {
  const t = +p.caliper, f = +(unit.resolved.flare || 0);
  const add = 2 * (f + layers * t + clearance);
  return { L: Math.round((+p.L + add) * 10) / 10, W: Math.round((+p.W + add) * 10) / 10, D: depth };
};
STYLES.tray.lid = lidOf(2);
// gusset tray: two pairs on file, both +5 each way and 35 deep (duplex); thicker board adds its own layers
STYLES.gussetTray.lid = (p, unit, depth, clearance, given) => {
  const add = 5 + 4 * Math.max(0, +p.caliper - 0.5);
  return { L: Math.round((+p.L + add) * 10) / 10, W: Math.round((+p.W + add) * 10) / 10, D: given ? depth : 35 };
};
STYLES.trayEars.lid = lidOf(1);

const BOARDS = {
  ste: ['duplex', 'E'], rte: ['duplex', 'E'], crash: ['duplex', 'E'], sleeve: ['duplex', 'E', 'B'], pillow: ['duplex'],
  mailer: ['E', 'B', 'duplex'], tray: ['duplex', 'E'], trayEars: ['duplex', 'E'],
  gussetTray: ['duplex'], rolledTray: ['duplex', 'E'], earBox: ['duplex', 'E'], lidTray: ['duplex', 'E'], hollowTray: ['duplex'], snapLock: ['duplex', 'E'], bio: ['duplex'], bioShnitzel: ['duplex'], bio3: ['duplex'], bioPack: ['duplex'], tort: ['duplex'], corners4: ['duplex', 'E'], corners6: ['duplex'],
};
for (const [id, st] of Object.entries(STYLES)) {
  if (id === 'photoBlank') continue;
  st.materials = st.materials || BOARDS[id] || ['duplex'];
  const def = st.materials[0];
  // a style first built for flute starts at that flute's thickness
  st.params = [{ ...P_MATERIAL, def }, ...st.params.filter((q) => q.key !== 'material').map((q) => (q.key === 'caliper' && def !== 'duplex' ? { ...q, def: MATERIALS[def].caliper.def } : q))];
}
