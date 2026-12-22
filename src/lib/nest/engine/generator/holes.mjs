// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// The holes read off a photo of a recognised box, on the style's own die (owner, 26.10.2026: "תוסיף לסכין של סגנון
// שזוהה מתמונה את החורים וחצי הירח שנקראו מהתמונה, כדי שמחיר המבלט יכלול אותם"): the crash-lock blank's 12 vents and
// the half-moon of its tuck lock are knives the style does not draw, and a new die is priced by its knives' metres.
//
// Each hole the photo shows (silhouette.mjs: the background seen inside the blank) is laid on the style's die as fitted
// to the photo's outline (outline-match.mjs holesOnStyle) and read as a shape a die maker cuts: a circle, a half-moon
// (a circular segment), an oval, a slot, a rectangle or a rounded one. A hole of no such shape is not a knife (a letter of
// print, a stain). The die's parameter photoHoles = { size: [w, h] (the die they were laid on, mm), holes: [{ shape, cx,
// cy, w, h, angle, r }] }, in the die's frame (its box's corner at 0, 0; angle in degrees: a segment's bulge, another
// shape's w side). generateUnit lays them on the die it builds - their centres scaled to its size, so that a size read a
// little differently (the board's thickness, a rounded size) keeps each hole in its panel - and keeps those inside its
// outline, clear of it and of the style's own cuts.
import { holeCmds } from './blank.mjs';
import { flatten, polygonArea } from '../geom.mjs';

/** area: the least hole (mm²; a speck of dirt is less); thick: twice its area over its perimeter, at least (a pen line or
 *  a crease's shadow is thinner); solid: its share of its hull, at least (a letter of print is not convex); share: of the
 *  die's area, at most (the table seen between two flaps is no hole); edge: clear of the outline, of the style's cuts and
 *  of each other (mm); own: a style's cut this near is the same hole (the photo's lies within a few mm of where the die
 *  puts it); count: at most, on one die */
export const HOLES = { area: 12, thick: 1.5, solid: 0.88, share: 0.2, edge: 1, own: 3, count: 60 };
export const PHOTO_HOLE_SHAPES = ['circle', 'segment', 'oval', 'slot', 'rect', 'roundrect'];

const r2 = (v) => Math.round(v * 100) / 100;
const perimeter = (P) => P.reduce((t, p, i) => t + Math.hypot(P[(i + 1) % P.length][0] - p[0], P[(i + 1) % P.length][1] - p[1]), 0);

function hull(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of p.reverse()) { while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

const ptSeg = (x, y, [a, b, c, d]) => { const vx = c - a, vy = d - b, L2 = vx * vx + vy * vy, t = L2 ? Math.max(0, Math.min(1, ((x - a) * vx + (y - b) * vy) / L2)) : 0; return Math.hypot(a + vx * t - x, b + vy * t - y); };

// the ring's centroid and its principal axes: the second moments of its area about the centroid
function axes(P) {
  let A = 0, sx = 0, sy = 0;
  for (let i = 0; i < P.length; i++) {
    const [x1, y1] = P[i], [x2, y2] = P[(i + 1) % P.length], c = x1 * y2 - x2 * y1;
    A += c; sx += (x1 + x2) * c; sy += (y1 + y2) * c;
  }
  A /= 2;
  const cx = sx / (6 * A), cy = sy / (6 * A);
  let ixx = 0, iyy = 0, ixy = 0;
  for (let i = 0; i < P.length; i++) {
    const x1 = P[i][0] - cx, y1 = P[i][1] - cy, x2 = P[(i + 1) % P.length][0] - cx, y2 = P[(i + 1) % P.length][1] - cy, c = x1 * y2 - x2 * y1;
    ixx += c * (x1 * x1 + x1 * x2 + x2 * x2); iyy += c * (y1 * y1 + y1 * y2 + y2 * y2); ixy += c * (x1 * y2 + 2 * x1 * y1 + 2 * x2 * y2 + x2 * y1);
  }
  // (variances: ∫x² dA / A and so on; the ring's turning sign cancels)
  const vx = ixx / 12 / A, vy = iyy / 12 / A, vxy = ixy / 24 / A;
  return { cx, cy, theta: Math.atan2(2 * vxy, vx - vy) / 2 };
}

// the ring's points every `step` mm along it
function resample(P, step) {
  const out = [];
  for (let i = 0; i < P.length; i++) {
    const [x1, y1] = P[i], [x2, y2] = P[(i + 1) % P.length], n = Math.max(1, Math.round(Math.hypot(x2 - x1, y2 - y1) / step));
    for (let k = 0; k < n; k++) out.push([x1 + ((x2 - x1) * k) / n, y1 + ((y2 - y1) * k) / n]);
  }
  return out;
}
// how far the ring's points lie from a shape's outline, on the mean (mm)
function residual(pts, h) {
  const segs = flatten(photoHoleCmds(h), 0.05);
  let t = 0;
  for (const [x, y] of pts) { let d = Infinity; for (const s of segs) d = Math.min(d, ptSeg(x, y, s)); t += d; }
  return t / pts.length;
}

/**
 * A hole's ring (mm, the die's frame) -> the die maker's shape: { shape, cx, cy, w, h, angle, r }, or { why } (small,
 * thin, irregular: not a knife). Each shape is laid on the ring by its centroid and its axes, and the one whose outline
 * the ring follows best is it - the simpler of two within a pixel's step (a circle before an oval). A half-moon's
 * straight side is on the side of its axis nearer its centroid; the board's closing (silhouette.mjs MORPH) rounds its two
 * corners a little, so its box along the axes is its measure, not its hull's longest edge.
 */
export function fitHole(P) {
  const A = Math.abs(polygonArea(P));
  if (!(A >= HOLES.area)) return { why: 'small' };
  if ((2 * A) / perimeter(P) < HOLES.thick) return { why: 'thin' };
  if (A / Math.abs(polygonArea(hull(P))) < HOLES.solid) return { why: 'irregular' };
  const { cx, cy, theta } = axes(P);
  const u = [Math.cos(theta), Math.sin(theta)], v = [-u[1], u[0]];
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const [x, y] of P) { const a = (x - cx) * u[0] + (y - cy) * u[1], b = (x - cx) * v[0] + (y - cy) * v[1]; u0 = Math.min(u0, a); u1 = Math.max(u1, a); v0 = Math.min(v0, b); v1 = Math.max(v1, b); }
  const w = u1 - u0, h = v1 - v0, fill = A / (w * h), d = 2 * Math.sqrt(A / Math.PI);
  const mu = (u0 + u1) / 2, mv = (v0 + v1) / 2, at = { cx: cx + u[0] * mu + v[0] * mv, cy: cy + u[1] * mu + v[1] * mv, w, h, angle: (theta * 180) / Math.PI };
  // the half-moon: its straight side along the axis on the near side, its bulge the far side
  const flat = -v0 < v1 ? v0 : v1, bulge = flat === v0 ? 1 : -1;
  const cands = [
    { shape: 'circle', cx, cy, w: d, h: d, angle: 0 },
    ...(w >= 1.9 * h ? [{ shape: 'segment', cx: cx + u[0] * mu + v[0] * flat, cy: cy + u[1] * mu + v[1] * flat, w, h, angle: (Math.atan2(v[1] * bulge, v[0] * bulge) * 180) / Math.PI }] : []),
    { shape: 'oval', ...at },
    { shape: 'slot', ...at },
    { shape: 'rect', ...at },
    ...(fill > Math.PI / 4 && fill < 1 ? [{ shape: 'roundrect', ...at, r: Math.min(Math.sqrt(((1 - fill) * w * h) / (4 - Math.PI)), Math.min(w, h) / 2) }] : []),
  ];
  const pts = resample(P, 0.5), scored = cands.map((c) => ({ c, e: residual(pts, c) }));
  const least = Math.min(...scored.map((x) => x.e));
  const pick = scored.find((x) => x.e <= least + 0.15);
  if (pick.e > Math.max(0.6, 0.08 * Math.min(w, h))) return { why: 'irregular' };
  const c = pick.c;
  return { shape: c.shape, cx: r2(c.cx), cy: r2(c.cy), w: r2(c.w), h: r2(c.h), angle: r2(c.angle), ...(c.r ? { r: r2(c.r) } : {}) };
}

// an arc as cubics: centre (ox, oy), radius R, from angle t0 through sweep (radians; quarter turns at most a piece)
function arcCubics(ox, oy, R, t0, sweep) {
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9)), d = sweep / n, k = (4 / 3) * Math.tan(d / 4) * R, out = [];
  for (let i = 0; i < n; i++) {
    const s = t0 + d * i, e = s + d, x0 = ox + R * Math.cos(s), y0 = oy + R * Math.sin(s), x3 = ox + R * Math.cos(e), y3 = oy + R * Math.sin(e);
    out.push(['C', x0 - k * Math.sin(s), y0 + k * Math.cos(s), x3 + k * Math.sin(e), y3 - k * Math.cos(e), x3, y3]);
  }
  return out;
}

/** a photo hole as closed path commands, its centre at (cx, cy) */
export function photoHoleCmds(h, cx = h.cx, cy = h.cy) {
  if (h.shape !== 'segment') return holeCmds(h, cx, cy);
  const t = (h.angle * Math.PI) / 180, nx = Math.cos(t), ny = Math.sin(t), c = h.w, s = h.h, R = (c * c / 4 + s * s) / (2 * s);
  const ox = cx + nx * (s - R), oy = cy + ny * (s - R), a = [cx + ny * (c / 2), cy - nx * (c / 2)], b = [cx - ny * (c / 2), cy + nx * (c / 2)];
  // from b round through the bulge to a
  const a0 = Math.atan2(b[1] - oy, b[0] - ox), a1 = Math.atan2(a[1] - oy, a[0] - ox), mod = (x) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const ccw = mod(a1 - a0), sweep = mod(t - a0) < ccw ? ccw : ccw - 2 * Math.PI;
  return [['M', ...a], ['L', ...b], ...arcCubics(ox, oy, R, a0, sweep), ['Z']];
}

/** the parameter as given (a screen or another app may send anything): { size, holes } or null */
export function normalizePhotoHoles(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const size = Array.isArray(v.size) ? v.size.map(Number) : [];
  if (size.length !== 2 || !size.every((x) => x > 0 && x < 5000)) return null;
  const fin = (x) => (Number.isFinite(+x) ? +x : NaN);
  const holes = (Array.isArray(v.holes) ? v.holes : []).slice(0, HOLES.count).map((h) => {
    if (!h || typeof h !== 'object' || !PHOTO_HOLE_SHAPES.includes(h.shape)) return null;
    const o = { shape: h.shape, cx: fin(h.cx), cy: fin(h.cy), w: fin(h.w), h: h.shape === 'circle' ? fin(h.w) : fin(h.h), angle: Number.isFinite(+h.angle) ? +h.angle : 0 };
    if (h.shape === 'roundrect') o.r = Number.isFinite(+h.r) ? Math.max(0, +h.r) : 0;
    return [o.cx, o.cy, o.w, o.h].every(Number.isFinite) && o.w > 0 && o.h > 0 && o.w <= 1000 && o.h <= 1000 ? o : null;
  }).filter(Boolean);
  return holes.length ? { size, holes } : null;
}

const inside = (P, x, y) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const [xi, yi] = P[i], [xj, yj] = P[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c; } return c; };
const cross = (p, q) => { const o = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])); const [a, b, c, d] = [[p[0], p[1]], [p[2], p[3]], [q[0], q[1]], [q[2], q[3]]]; return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b); };
const segSeg = (p, q) => (cross(p, q) ? 0 : Math.min(ptSeg(p[0], p[1], q), ptSeg(p[2], p[3], q), ptSeg(q[0], q[1], p), ptSeg(q[2], q[3], p)));
const boxOf = (segs) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const s of segs) { x0 = Math.min(x0, s[0], s[2]); x1 = Math.max(x1, s[0], s[2]); y0 = Math.min(y0, s[1], s[3]); y1 = Math.max(y1, s[1], s[3]); } return { x0, y0, x1, y1 }; };
// how near a set of lines comes to a hole (0 when one crosses it or lies inside it); only those within `reach` looked at
function nearHole(holeSegs, pts, lines, reach) {
  const b = boxOf(holeSegs);
  let best = Infinity;
  for (const s of lines) {
    if (Math.max(s[0], s[2]) < b.x0 - reach || Math.min(s[0], s[2]) > b.x1 + reach || Math.max(s[1], s[3]) < b.y0 - reach || Math.min(s[1], s[3]) > b.y1 + reach) continue;
    if (inside(pts, s[0], s[1])) return 0;
    for (const q of holeSegs) best = Math.min(best, segSeg(s, q));
    if (best === 0) return 0;
  }
  return best;
}

/** the style's own cuts: its cut paths that are not its outline (a die maker's die draws its outline in pieces) */
export function ownCuts(geom, outline) {
  const edges = outline.map((p, i) => [p[0], p[1], outline[(i + 1) % outline.length][0], outline[(i + 1) % outline.length][1]]);
  const onEdge = (x, y) => { for (const e of edges) if (ptSeg(x, y, e) <= 0.5) return true; return false; };
  return geom.filter((g) => g.role === 'cut').map((g) => g.cmds).filter((cmds) => !flatten(cmds, 0.5).every((s) => onEdge(s[0], s[1]) && onEdge(s[2], s[3])));
}

/**
 * The photo's holes on a die: raw (the parameter), outline and box (the die's, after its move to 0, 0), cuts (the style's
 * own: ownCuts). Each centre is scaled from the die the holes were laid on to this one; a hole is kept inside the outline
 * and HOLES.edge clear of it, of the style's cuts (HOLES.own: the same hole) and of the holes kept before it. Returns
 * { cuts: [cmds], holes (those kept, as given), dropped }.
 */
export function photoHolesOn(raw, outline, box, cuts = []) {
  const v = normalizePhotoHoles(raw);
  if (!v) return { cuts: [], holes: [], dropped: 0 };
  const sx = box.w / v.size[0], sy = box.h / v.size[1], area = Math.abs(polygonArea(outline));
  const edges = outline.map((p, i) => [p[0], p[1], outline[(i + 1) % outline.length][0], outline[(i + 1) % outline.length][1]]);
  const own = cuts.flatMap((c) => flatten(c, 0.3));
  const out = [], kept = [], segsKept = [];
  let dropped = 0;
  for (const h of v.holes) {
    const cmds = photoHoleCmds(h, box.x0 + h.cx * sx, box.y0 + h.cy * sy), segs = flatten(cmds, 0.2), pts = segs.map((s) => [s[0], s[1]]);
    const ok = pts.length >= 3 && Math.abs(polygonArea(pts)) <= HOLES.share * area
      && pts.every(([x, y]) => inside(outline, x, y)) && nearHole(segs, pts, edges, HOLES.edge) >= HOLES.edge
      && nearHole(segs, pts, own, HOLES.own) > HOLES.own && nearHole(segs, pts, segsKept, HOLES.edge) >= HOLES.edge
      && !kept.some((k) => inside(pts, k.pts[0][0], k.pts[0][1]) || inside(k.pts, pts[0][0], pts[0][1]));
    if (!ok) { dropped++; continue; }
    out.push(cmds); kept.push({ h, pts }); segsKept.push(...segs);
  }
  return { cuts: out, holes: kept.map((k) => k.h), dropped };
}

/** "12 עגולים, חצי ירח": the holes in words */
export function holesInWords(holes) {
  const names = { circle: ['עגול', 'עגולים'], segment: ['חצי ירח', 'חצאי ירח'], oval: ['אליפסה', 'אליפסות'], slot: ['חריץ', 'חריצים'], rect: ['מלבן', 'מלבנים'], roundrect: ['מלבן מעוגל', 'מלבנים מעוגלים'] };
  const n = {};
  for (const h of holes) n[h.shape] = (n[h.shape] || 0) + 1;
  return Object.entries(n).map(([s, k]) => (k === 1 ? names[s][0] : `${k} ${names[s][1]}`)).join(', ');
}
