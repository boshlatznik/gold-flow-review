// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Styles made from a die maker's die (a template, tools/template-from-die.mjs): the reference unit is stretched
// zone by zone. Zone lines run along the die's long creases; each zone between them follows one parameter (the
// base L or W, the wall height D, a lid flap that covers the base) or keeps its size (lips, tabs). Inside a zone the
// stretch is linear, so straight lines stay straight and gusset diagonals keep running corner to corner. Holes,
// slots, notches and rounded corners are moved whole and keep their size and shape. At the reference sizes the
// result is the die maker's die itself.

import ClipperPkg from 'clipper-lib';

const C = ClipperPkg;
const KEY = (x, y) => `${Math.round(x * 100)},${Math.round(y * 100)}`;

// piecewise-linear map of one axis: breaks (reference positions) and a factor per zone
function axisMap(breaks, factors) {
  const out = [0];
  for (let i = 0; i + 1 < breaks.length; i++) out.push(out[i] + (breaks[i + 1] - breaks[i]) * factors[i]);
  return (v) => {
    let i = 0;
    while (i < breaks.length - 2 && v > breaks[i + 1]) i++;
    return out[i] + (v - breaks[i]) * factors[i];
  };
}

/**
 * tpl: template data. zones: { x: { breaks, kinds }, y: { breaks, kinds } }, kinds per zone: 'fixed' or a name in
 * `factor` ({ W: newW / refW, ... }). Returns { outer: { cmds: [], poly }, cuts, creases, others: [{ role, line }], map } in mm,
 * y down.
 * opts.stretchCurvesOver (mm): a curved part of the outline bigger than this stretches with its zones instead of moving
 * whole. opts.stretchCorners: a curved part that turns a corner of the outline (its two free ends on two different
 * edges: a round ear, a flap's rounded corner) stretches with its zones; one that dips into a single edge (a finger
 * notch, a slot's rounded end: both free ends on one line) keeps its size (owner, 25.10.2026, quote 26/Q00004: the
 * ear box's round lid ears and its lid flaps' corners, as big as the wall, kept the 101.5 reference die's size on a
 * box with walls of 60). Holes and slots stay rigid either way.
 */
export function stretchTemplate(tpl, zones, factor, opts = {}) {
  const f = (k) => (k === 'fixed' ? 1 : factor[k] ?? 1);
  const mx = axisMap(zones.x.breaks, zones.x.kinds.map(f)), my = axisMap(zones.y.breaks, zones.y.kinds.map(f));
  const stretch = ([x, y]) => [mx(x), my(y)];

  // rigid pieces: groups of cut curves touching each other (notches, rounded corners, round holes), and small closed
  // groups of cut lines that do not touch the outline (slots)
  const items = [...tpl.cut.map((s) => ({ kind: 'L', p: s })), ...tpl.cutCurves.map((c) => ({ kind: 'C', p: c }))];
  const ends = (it) => (it.kind === 'L' ? [[it.p[0], it.p[1]], [it.p[2], it.p[3]]] : [[it.p[0], it.p[1]], [it.p[6], it.p[7]]]);
  const parent = items.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const byEnd = new Map();
  items.forEach((it, i) => ends(it).forEach(([x, y]) => {
    const k = KEY(x, y);
    if (byEnd.has(k)) parent[find(i)] = find(byEnd.get(k)); else byEnd.set(k, i);
  }));
  const comps = new Map();
  items.forEach((it, i) => { const r = find(i); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(i); });
  const pts = (ids) => ids.flatMap((i) => (items[i].kind === 'L' ? ends(items[i]) : [0, 2, 4, 6].map((k) => [items[i].p[k], items[i].p[k + 1]])));
  const bboxOf = (ps) => ps.reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity]);
  const groupOf = new Map(); // item index -> group id
  const groups = [];
  for (const ids of comps.values()) {
    const b = bboxOf(pts(ids));
    if (Math.max(b[2] - b[0], b[3] - b[1]) <= 40) { groups.push(b); ids.forEach((i) => groupOf.set(i, groups.length - 1)); continue; }
    // part of the outline: its curves, joined where they touch, are moved whole
    const curveIds = ids.filter((i) => items[i].kind === 'C');
    const cp = curveIds.map((i) => i), cpar = new Map(cp.map((i) => [i, i]));
    const cf = (i) => (cpar.get(i) === i ? i : (cpar.set(i, cf(cpar.get(i))), cpar.get(i)));
    const ce = new Map();
    for (const i of cp) for (const [x, y] of ends(items[i])) { const k = KEY(x, y); if (ce.has(k)) cpar.set(cf(i), cf(ce.get(k))); else ce.set(k, i); }
    const sub = new Map();
    for (const i of cp) { const r = cf(i); if (!sub.has(r)) sub.set(r, []); sub.get(r).push(i); }
    // notches keep their shape; a small rounded corner stretches with the edges it joins (moved whole, it would sit
    // between two edges and pull both a little off line)
    for (const sids of sub.values()) {
      const b = bboxOf(pts(sids));
      if (Math.max(b[2] - b[0], b[3] - b[1]) < 5) continue;
      if (opts.stretchCurvesOver && Math.max(b[2] - b[0], b[3] - b[1]) > opts.stretchCurvesOver) continue;
      if (opts.stretchCorners) {
        // the group's free ends: curve ends not shared inside the group
        const cnt = new Map();
        for (const i of sids) for (const [x, y] of ends(items[i])) { const k = KEY(x, y); cnt.set(k, (cnt.get(k) || 0) + 1); }
        const free = sids.flatMap((i) => ends(items[i]).filter(([x, y]) => cnt.get(KEY(x, y)) === 1));
        if (free.length === 2 && Math.abs(free[0][0] - free[1][0]) > 1 && Math.abs(free[0][1] - free[1][1]) > 1) continue;
      }
      groups.push(b); sids.forEach((i) => groupOf.set(i, groups.length - 1));
    }
  }
  // a piece moves as much as the points where it joins the rest of the die (a notch moves with the edge it sits on,
  // so the edge stays straight); a hole or a slot, joined to nothing, with its centre
  const members = groups.map(() => new Set());
  for (const [i, g] of groupOf) members[g].add(i);
  const touching = new Map();
  items.forEach((it, i) => ends(it).forEach(([x, y]) => { const k = KEY(x, y); if (!touching.has(k)) touching.set(k, []); touching.get(k).push(i); }));
  // (a notch drawn on a crease line, a thumb notch on a tuck crease, is joined to the crease ends)
  const creaseEnds = new Set(['crease', 'partial', 'perf'].flatMap((r) => (tpl[r] || []).flatMap((q) => [KEY(q[0], q[1]), KEY(q[2], q[3])])));
  const offsets = groups.map((b, g) => {
    const joins = [];
    for (const i of members[g]) for (const [x, y] of ends(items[i])) {
      if (touching.get(KEY(x, y)).some((j) => !members[g].has(j)) || creaseEnds.has(KEY(x, y))) joins.push([x, y]);
    }
    const at = joins.length ? joins : [[(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]];
    const d = at.map(([x, y]) => { const [nx, ny] = stretch([x, y]); return [nx - x, ny - y]; });
    return [d.reduce((s, v) => s + v[0], 0) / d.length, d.reduce((s, v) => s + v[1], 0) / d.length];
  });
  // every end point of a moved piece moves with it, so straight lines meeting it stay connected
  const pinned = new Map();
  items.forEach((it, i) => { if (groupOf.has(i)) ends(it).forEach(([x, y]) => pinned.set(KEY(x, y), offsets[groupOf.get(i)])); });
  const map = ([x, y]) => { const o = pinned.get(KEY(x, y)); return o ? [x + o[0], y + o[1]] : stretch([x, y]); };

  const cuts = items.map((it, i) => {
    if (it.kind === 'L') { const [a, b] = ends(it).map(map); return [['M', ...a], ['L', ...b]]; }
    const o = groupOf.has(i) ? offsets[groupOf.get(i)] : null;
    const q = [0, 2, 4, 6].map((k) => (o ? [it.p[k] + o[0], it.p[k + 1] + o[1]] : stretch([it.p[k], it.p[k + 1]])));
    return [['M', ...q[0]], ['C', ...q[1], ...q[2], ...q[3]]];
  });
  // a crease that ends at a moved piece (a lip crease broken by finger notches) ends there still
  const inGroup = ([x, y], m = 0.3) => groups.findIndex((b) => x >= b[0] - m && x <= b[2] + m && y >= b[1] - m && y <= b[3] + m);
  // (only when it meets one of the piece's own line ends: a crease merely passing near a rounded corner stretches -
  // the snap-lock die's dust-flap hinges beside its lid's corner)
  const pieceEnds = [];
  items.forEach((it, i) => { if (groupOf.has(i)) ends(it).forEach(([x, y]) => pieceEnds.push([x, y, groupOf.get(i)])); });
  const meets = ([x, y]) => { let best = -1, bd = 1.0; for (const [ex, ey, g] of pieceEnds) { const d = Math.hypot(ex - x, ey - y); if (d < bd) { bd = d; best = g; } } return best; };
  const creaseEnd = (p) => { const g = meets(p); return g >= 0 ? [p[0] + offsets[g][0], p[1] + offsets[g][1]] : stretch(p); };
  const creases = tpl.crease.map((s) => [...creaseEnd([s[0], s[1]]), ...creaseEnd([s[2], s[3]])]);
  // other rule types of the die maker's die (partial cuts, perforations: a CF2 keeps them apart) stretch like creases
  const others = ['partial', 'perf'].flatMap((role) => (tpl[role] || []).map((s) => ({ role, line: [...creaseEnd([s[0], s[1]]), ...creaseEnd([s[2], s[3]])] })));
  // the outline: points inside a moved piece move with it, the rest stretch
  const raw = tpl.outline.map((p) => { const g = inGroup(p); return g >= 0 ? [p[0] + offsets[g][0], p[1] + offsets[g][1]] : stretch(p); });
  // a point moved with a piece can fold back over its neighbour by a hair (a sliver of no area): keep the main ring
  const S = 1000;
  const parts = C.Clipper.SimplifyPolygon(raw.map(([x, y]) => ({ X: Math.round(x * S), Y: Math.round(y * S) })), C.PolyFillType.pftNonZero);
  const main = parts.reduce((m, q) => (Math.abs(C.Clipper.Area(q)) > Math.abs(C.Clipper.Area(m)) ? q : m), parts[0]);
  const poly = parts.length > 1 ? main.map((q) => [q.X / S, q.Y / S]) : raw;
  return { outer: { cmds: [], poly }, cuts, creases, others, map: stretch };
}

/** zone sizes of the reference, by kind: { W: [..], D: [..], ... } */
export function zoneSizes(zones) {
  const out = {};
  for (const ax of ['x', 'y']) {
    const { breaks, kinds } = zones[ax];
    kinds.forEach((k, i) => { (out[k] = out[k] || []).push(+(breaks[i + 1] - breaks[i]).toFixed(3)); });
  }
  return out;
}
