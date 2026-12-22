// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Die-line role detection (cut / crease / ignore). Everything is in page mm, y down.
import { bboxOfSegs } from './geom.mjs';
import { Grid, label, SegIndex, MIN_PIECE_AREA } from './raster.mjs';
import { extractPieces } from './units.mjs';
export { extractPieces };

// ---------- role detection ----------
// Returns { [color]: 'cut' | 'crease' | 'ignore' }
export function guessRoles(parsed) {
  const roles = {};
  const byColor = new Map();
  for (const p of parsed.paths) {
    if (!byColor.has(p.color)) byColor.set(p.color, []);
    byColor.get(p.color).push(p);
  }
  const allSegs = parsed.paths.flatMap((p) => p.segs);
  if (!allSegs.length) return roles;
  const bb = bboxOfSegs(allSegs);

  // 1. colors that enclose sizeable regions on their own are cut candidates
  const enclosing = [], borders = [];
  for (const [color, ps] of byColor) {
    roles[color] = 'ignore';
    if (color === '#ffffff') continue;
    const g = new Grid(bb, 1);
    ps.forEach((p) => p.segs.forEach((s) => g.drawSeg(s)));
    const out = g.floodOutside();
    const inside = new Uint8Array(g.W * g.H);
    for (let i = 0; i < inside.length; i++) inside[i] = !out[i] && !g.a[i] ? 1 : 0;
    const { comps } = label(inside, g.W, g.H);
    const big = comps.filter((c) => c.n >= MIN_PIECE_AREA);
    if (!big.length) continue;
    // a page border: one rectangular enclosure around the whole drawing, with nothing ending on it (creases end
    // on a die's outline). Registration marks, crop marks and text in the same colour (printer's marks) are fine.
    const segs = ps.flatMap((p) => p.segs), sbb = bboxOfSegs(segs);
    const coversAll = sbb.w > bb.w * 0.97 && sbb.h > bb.h * 0.97;
    const rect = big.length === 1 && big[0].n >= (big[0].x1 - big[0].x0 + 1) * (big[0].y1 - big[0].y0 + 1) * 0.97;
    let border = rect && coversAll;
    if (border) {
      const idx = new SegIndex(segs);
      let ends = 0;
      for (const [other, qs] of byColor) {
        if (other === color) continue;
        for (const q of qs) {
          const a = q.segs[0], b = q.segs[q.segs.length - 1];
          if (a && idx.nearest(a[0], a[1], 0.8)) ends++;
          if (b && idx.nearest(b[2], b[3], 0.8)) ends++;
        }
      }
      border = ends <= 2;
    }
    // straight lines along the axes only (a sheet frame, a bleed rectangle): kept to compare with the others below
    const axisLen = segs.reduce((s, q) => s + (Math.abs(q[0] - q[2]) < 0.05 || Math.abs(q[1] - q[3]) < 0.05 ? Math.hypot(q[2] - q[0], q[3] - q[1]) : 0), 0);
    const totLen = segs.reduce((s, q) => s + Math.hypot(q[2] - q[0], q[3] - q[1]), 0);
    const frameLike = sbb.w > bb.w * 0.9 && sbb.h > bb.h * 0.9 && totLen > 0 && axisLen / totLen > 0.98;
    (border ? borders : enclosing).push({ color, area: big.reduce((s, c) => s + c.n, 0), frameLike });
  }
  // frames of an imposition (sheet edge, bleed or paper rectangles around every up) can have marks and bleed lines
  // ending on them, so the rule above keeps them; but rectangles around the whole drawing that hold another
  // colour's die shapes are frames, not the die (JobData MY166395: 18 ups inside a sheet frame; AKK124081: a tray
  // drawn in one colour inside sheet and bleed rectangles)
  const shapes = enclosing.filter((e) => !e.frameLike);
  const shapeArea = shapes.reduce((s, e) => s + e.area, 0);
  for (const e of enclosing.filter((x) => x.frameLike)) {
    if (shapes.length && shapeArea >= e.area * 0.15) { enclosing.splice(enclosing.indexOf(e), 1); borders.push(e); }
  }
  // a border is not the die when another colour encloses shapes; alone, it may be a rectangular die
  if (!enclosing.length) enclosing.push(...borders);
  if (!enclosing.length) return roles;
  // the cut colors are the ones that form the outer boundary of the enclosed shapes
  const g = new Grid(bb, 1);
  const colorAt = new Map();
  enclosing.forEach((e, ei) => byColor.get(e.color).forEach((p) => p.segs.forEach((s) => {
    const L = Math.hypot(s[2] - s[0], s[3] - s[1]) * 2 + 1;
    for (let k = 0; k <= L; k++) {
      const u = k / L, X = g.px(s[0] + (s[2] - s[0]) * u), Y = g.py(s[1] + (s[3] - s[1]) * u);
      g.a[Y * g.W + X] = 1; colorAt.set(Y * g.W + X, ei);
    }
  })));
  const out = g.floodOutside();
  const share = enclosing.map(() => 0);
  let totalB = 0;
  for (const [p, ei] of colorAt) {
    if (out[p - 1] || out[p + 1] || out[p - g.W] || out[p + g.W]) { share[ei]++; totalB++; }
  }
  // among outer-boundary colors, the die is the one other lines (creases) terminate on;
  // artwork strokes (frames around backgrounds) rarely have lines ending on them
  let outerC = enclosing.filter((e, ei) => share[ei] / totalB >= 0.1);
  // a color the artwork also fills shapes with is artwork, when a stroke-only candidate exists
  const fills = (c) => (parsed.fillUse || {})[c] || 0;
  if (outerC.some((e) => fills(e.color) < 3) && outerC.some((e) => fills(e.color) >= 10)) {
    outerC = outerC.filter((e) => fills(e.color) < 3);
  }
  if (outerC.length > 1) {
    for (const e of outerC) {
      const idxC = new SegIndex(byColor.get(e.color).flatMap((p) => p.segs));
      let t = 0;
      for (const [color, ps] of byColor) {
        if (color === e.color || color === '#ffffff') continue;
        for (const p of ps) {
          const s0 = p.segs[0], s1 = p.segs[p.segs.length - 1];
          if (!s0) continue;
          if (idxC.nearest(s0[0], s0[1], 0.5)) t++;
          if (idxC.nearest(s1[2], s1[3], 0.5)) t++;
        }
      }
      e.attach = t;
    }
    const maxT = Math.max(...outerC.map((e) => e.attach));
    outerC.forEach((e) => { if (maxT === 0 || e.attach >= maxT * 0.3) roles[e.color] = 'cut'; });
  } else outerC.forEach((e) => (roles[e.color] = 'cut'));

  // creases: lines that sit inside the die units (not just inside a drawing frame)
  // and connect to the cut lines
  const cutSegs = parsed.paths.filter((p) => roles[p.color] === 'cut').flatMap((p) => p.segs);
  const units = extractPieces(parsed, roles, { resolution: 2, autoCrease: false });
  const outlines = units.flatMap((t) => t.allOutlines || [t.outline]);
  const isInside = (x, y) => outlines.some((o) => pointInPolygon(x, y, o));
  const idx = new SegIndex(cutSegs);
  for (const [color, ps] of byColor) {
    if (roles[color] === 'cut' || color === '#ffffff') continue;
    let touching = 0, inside = 0, total = 0, onCut = 0;
    for (const p of ps) {
      total += p.length;
      for (const s of p.segs) {
        const L = Math.hypot(s[2] - s[0], s[3] - s[1]), mx = (s[0] + s[2]) / 2, my = (s[1] + s[3]) / 2;
        if (isInside(mx, my)) inside += L;
        if (idx.nearest(mx, my, 0.3)) onCut += L;
      }
      const s0 = p.segs[0], s1 = p.segs[p.segs.length - 1];
      if (!s0) continue;
      if (idx.nearest(s0[0], s0[1], 0.8) || idx.nearest(s1[2], s1[3], 0.8)) touching += p.length;
    }
    if (!total || inside / total < 0.7) continue;
    // a copy of the die drawn over the knife (a second die-line spot, JobData MY166395) is not creases
    if (onCut / total > 0.5) continue;
    if (touching / total > 0.3) roles[color] = 'crease';
  }
  return roles;
}

function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

