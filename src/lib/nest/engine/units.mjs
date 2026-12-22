// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Piece (unit) extraction from cut/crease lines.
// Steps: (1) solid components of the cut lines; (2) drop drawing frames / title blocks;
// (3) split multi-up (common-cut) components into their individual units;
// (4) trace and snap the outline of each unit; (5) assign die paths; (6) group identical units.
import { simplifyRing, polygonArea, polygonBBox, bboxOfSegs } from './geom.mjs';
import ClipperPkg from 'clipper-lib';
import { Grid, label, traceBoundary, SegIndex, MIN_PIECE_AREA } from './raster.mjs';

const C = ClipperPkg;
import { isDie, INTERIOR } from './rules.mjs';
import { classifyCreases } from './autocrease.mjs';
import { splitPath, mergeLines } from './output.mjs';

/**
 * opts: { resolution, autoCrease, asCrease: [[x1, y1, x2, y2]], split: [[x, y]] } — the user's corrections, in
 * page mm: cut lines to treat as creases (a crease drawn in the cut colour: they no longer separate anything), and
 * points on the die lines of components to cut into their regions.
 * Each part may carry `separators`: straight cut runs that cross it from outline to outline (they would cut it in
 * two). The returned array also carries `links`: pairs of different parts cut out of one component, touching
 * along a shared cut (`sep`), with `hint` when the lines of one run straight on into the other (one part split by a
 * crease drawn in the cut colour).
 */
export function extractPieces(parsed, roles, opts = {}) {
  const R = opts.resolution || 4; // px per mm
  const diePaths = parsed.paths.filter((p) => isDie(roles[p.color]));
  // a real crease colour carries a good share of the die; a stray short line in another colour
  // (one 55 mm line against 2.3 m of cut) does not, and must not switch off geometric creases
  const lenOf = (pred) => diePaths.filter(pred).reduce((s, p) => s + p.length, 0);
  const interiorLen = lenOf((p) => INTERIOR.has(roles[p.color])), cutLen = lenOf((p) => roles[p.color] === 'cut');
  const hasCrease = interiorLen > 0 && interiorLen >= cutLen * 0.1;
  // tolerances of the corrections below follow a scale the user applied to the page (drawing slack scales too)
  const onAsCrease = lineMatcher(opts.asCrease, parsed.page?.scale || 1);
  let cutItems = diePaths.filter((p) => roles[p.color] === 'cut').flatMap((p) => p.segs.filter((s) => !onAsCrease(s)).map((s) => ({ s, pid: p.id })));
  if (!cutItems.length) return [];

  let g, out, lab, comps, rlab, rcomps;
  const build = () => {
    const bb = bboxOfSegs(cutItems.map((c) => c.s));
    g = new Grid(bb, R);
    cutItems.forEach((c) => g.drawSeg(c.s, 1)); // ~0.75mm thick: closes tiny joint gaps
    out = g.floodOutside();
    const solid = new Uint8Array(g.W * g.H), inner = new Uint8Array(g.W * g.H);
    for (let i = 0; i < solid.length; i++) { solid[i] = out[i] ? 0 : 1; inner[i] = !out[i] && !g.a[i] ? 1 : 0; }
    ({ lab, comps } = label(solid, g.W, g.H));
    ({ lab: rlab, comps: rcomps } = label(inner, g.W, g.H));
  };
  // sizes as drawn: a scale the user applied to the page must not turn small table cells or text into parts
  const S = parsed.page?.scale || 1;
  const minPx = MIN_PIECE_AREA * S * S * R * R;
  // length of interior (crease-type) lines per inner region of the current raster
  const interiorPerRegion = () => {
    const m = new Map();
    if (!hasCrease) return m;
    for (const p of diePaths) {
      if (!INTERIOR.has(roles[p.color])) continue;
      for (const s of p.segs) {
        const X = g.px((s[0] + s[2]) / 2), Y = g.py((s[1] + s[3]) / 2);
        if (X < 0 || Y < 0 || X >= g.W || Y >= g.H) continue;
        const r = rlab[Y * g.W + X];
        if (r) m.set(r, (m.get(r) || 0) + Math.hypot(s[2] - s[0], s[3] - s[1]));
      }
    }
    return m;
  };
  const within = (r, c) => r.x0 >= c.x0 && r.x1 <= c.x1 && r.y0 >= c.y0 && r.y1 <= c.y1;

  // region adjacency of the current raster: does a region touch the outside, and which regions border it
  const adjacency = () => {
    const nearOut = new Uint8Array(rcomps.length + 1), nb = new Map();
    for (let y = 0; y < g.H; y++) for (let x = 0; x < g.W; x++) {
      const p = y * g.W + x;
      if (!g.a[p] || out[p]) continue;
      if ((x & 1) || (y & 1)) continue; // sampling every other line pixel is plenty
      const seen = new Set(); let touchesOut = false;
      for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= g.W || ny >= g.H) continue;
        const q = ny * g.W + nx;
        if (rlab[q]) seen.add(rlab[q]); else if (out[q]) touchesOut = true;
      }
      for (const r of seen) {
        if (touchesOut) nearOut[r] = 1;
        let set = nb.get(r); if (!set) nb.set(r, (set = new Set()));
        for (const o of seen) if (o !== r) set.add(o);
      }
    }
    return { nearOut, nb };
  };
  // length of lines of any other colour (creases, dimensions, text) inside each region of the current raster
  const otherPerRegion = () => {
    const m = new Map();
    for (const p of parsed.paths) {
      if (roles[p.color] === 'cut' || p.color === '#ffffff') continue;
      for (const s of p.segs) {
        const X = g.px((s[0] + s[2]) / 2), Y = g.py((s[1] + s[3]) / 2);
        if (X < 0 || Y < 0 || X >= g.W || Y >= g.H) continue;
        const r = rlab[Y * g.W + X];
        if (r) m.set(r, (m.get(r) || 0) + Math.hypot(s[2] - s[0], s[3] - s[1]));
      }
    }
    return m;
  };

  // A drawing frame's blank paper. With a crease colour it is a region without creases (die panels have them).
  // Without one (a one-colour die, or the first pass of role detection) every die panel would pass that test, and
  // a band or a shallow lid was taken for a frame and wiped out. There the paper is recognised by what it is: it
  // spans the frame (85% of it both ways), and a drawing lies inside it: an enclosed area holding lines of other
  // colours (a die with its creases, dimensions), or divided into several areas (a one-colour die). A window cut
  // in a blank is an empty enclosed area.
  const spans = (r, c) => r.x1 - r.x0 + 1 >= (c.x1 - c.x0 + 1) * 0.85 && r.y1 - r.y0 + 1 >= (c.y1 - c.y0 + 1) * 0.85;
  const drawingInside = (c, paper) => {
    const { nearOut, nb } = adjacency(), other = otherPerRegion();
    const minA = (paper.x1 - paper.x0 + 1) * (paper.y1 - paper.y0 + 1) * 0.03;
    return rcomps.some((q) => q !== paper && q.n >= minPx && within(q, c) && lab[q.start] === c.id && !nearOut[q.id]
      && (q.x1 - q.x0 + 1) * (q.y1 - q.y0 + 1) >= minA
      && ((other.get(q.id) || 0) >= 20 || [...(nb.get(q.id) || [])].some((o) => o !== paper.id && !nearOut[o])));
  };
  const isPaper = (r, c, inner) => (hasCrease ? (inner.get(r.id) || 0) < 5 : spans(r, c) && drawingInside(c, r));

  // (2) frames: a near-perfect rectangle that contains several separate enclosed regions, whose
  // biggest region is blank paper (a rectangular multi-up has creases in its biggest region)
  for (let iter = 0; iter < 4; iter++) {
    build();
    const inner = interiorPerRegion();
    const frames = [];
    for (const c of comps) {
      if (c.n < minPx) continue;
      const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1;
      if (c.n / (bw * bh) < 0.97) continue;
      const inside = rcomps.filter((r) => r.n >= minPx && within(r, c));
      if (!inside.length) continue;
      const big = inside.reduce((a, b) => (b.n > a.n ? b : a));
      if (!isPaper(big, c, inner)) continue;
      if (inside.length >= 2 || (inside.length === 1 && inside[0].n < c.n * 0.6)) frames.push(c);
    }
    if (!frames.length) break;
    const tol = 2;
    const onFrame = (x, y, c) => {
      const X = g.px(x), Y = g.py(y);
      const nearX = Math.abs(X - c.x0) <= tol || Math.abs(X - c.x1) <= tol;
      const nearY = Math.abs(Y - c.y0) <= tol || Math.abs(Y - c.y1) <= tol;
      return (nearX && Y >= c.y0 - tol && Y <= c.y1 + tol) || (nearY && X >= c.x0 - tol && X <= c.x1 + tol);
    };
    const before = cutItems.length;
    cutItems = cutItems.filter(({ s }) => !frames.some((c) =>
      onFrame(s[0], s[1], c) && onFrame(s[2], s[3], c) && onFrame((s[0] + s[2]) / 2, (s[1] + s[3]) / 2, c)));
    if (cutItems.length === before || !cutItems.length) break;
  }
  if (!cutItems.length) return [];

  // (2b) whiskers: die lines with the outside on both sides along most of their length are not part
  // of any unit - fragments of neighbouring units left in a one-up cut out of a common-cut layout,
  // registration crosses touching the die. (Outline edges have board on one side, slits and creases
  // inside a unit on both.) They would otherwise add spikes to the outline and stray knives.
  const outside = (x, y) => { const X = g.px(x), Y = g.py(y); return X < 0 || Y < 0 || X >= g.W || Y >= g.H || !!out[Y * g.W + X]; };
  const whisker = new Set();
  for (const p of diePaths) {
    let wl = 0, tl = 0;
    for (const s of p.segs) {
      const dx = s[2] - s[0], dy = s[3] - s[1], L = Math.hypot(dx, dy);
      if (L < 1e-6) continue;
      const nx = -dy / L, ny = dx / L;
      for (const t of [0.2, 0.5, 0.8]) {
        const x = s[0] + dx * t, y = s[1] + dy * t;
        tl += L / 3;
        if (outside(x + nx, y + ny) && outside(x - nx, y - ny)) wl += L / 3;
      }
    }
    if (tl && wl / tl > 0.6) whisker.add(p.id);
  }
  if (whisker.size) {
    const before = cutItems.length;
    cutItems = cutItems.filter((c) => !whisker.has(c.pid));
    if (!cutItems.length) return [];
    if (cutItems.length !== before) build();
  }
  const idx = new SegIndex(cutItems.map((c) => c.s));
  // cut paths that survived the frame removal, and those the user turned (partly) into creases
  const frameFree = new Set(cutItems.map((c) => c.pid));
  for (const p of diePaths) if (roles[p.color] === 'cut' && p.segs.some(onAsCrease)) frameFree.add(p.id);
  const W = g.W, H = g.H;

  // hole detection: a region that does not touch the outside and borders at most one other region
  const { nearOut, nb } = adjacency();
  const isHole = (r) => !nearOut[r.id] && (nb.get(r.id) || new Set()).size <= 1;

  // regions that contain crease lines (real units do; waste pockets between units don't)
  const creaseIn = interiorPerRegion();

  // the user's corrections: points on the die lines of a component to keep whole, or to cut into its regions
  const inComp = (pts, c) => (pts || []).some(([x, y]) => {
    const X = g.px(x), Y = g.py(y);
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const x1 = X + dx, y1 = Y + dy;
      if (x1 >= 0 && y1 >= 0 && x1 < W && y1 < H && lab[y1 * W + x1] === c.id) return true;
    }
    return false;
  });

  // (3) units: split a component into its regions only when it is clearly a multi-up
  // (several regions with creases covering most of it); otherwise the component is one unit
  const units = [];
  for (const c of comps) {
    if (c.n < minPx) continue;
    const inC = rcomps.filter((r) => r.n >= minPx && within(r, c) && lab[r.start] === c.id);
    // a drawing frame with an irregular (but rectilinear) border: its biggest region is the
    // blank paper; everything else inside it is a candidate unit (title cells are dropped later)
    const bg = inC.length ? inC.reduce((a, b) => (b.n > a.n ? b : a)) : null;
    if (inC.length >= 2 && isPaper(bg, c, creaseIn) && isRectilinear(traceBoundary(lab, W, H, c))) {
      // a die lying alone on the paper looks like a hole (enclosed, one neighbour), but its neighbour is the
      // paper; a window's neighbour is the die it is cut in
      const onPaper = (r) => (nb.get(r.id) || new Set()).has(bg.id);
      inC.filter((r) => r !== bg && (!isHole(r) || onPaper(r))).forEach((r) => units.push({ lab: rlab, c: r, region: true, comp: c.id }));
      continue;
    }
    const forced = inComp(opts.split, c);
    const open = inC.filter((r) => !isHole(r));
    const regs = forced ? open : open.filter((r) => (creaseIn.get(r.id) || 0) > 5);
    const cover = regs.reduce((s, r) => s + r.n, 0) / c.n;
    if (regs.length >= 2 && (forced || cover > 0.7)) regs.forEach((r) => units.push({ lab: rlab, c: r, region: true, comp: c.id }));
    // with a crease colour, a component whose cut lines enclose several regions can be cut into them by the user
    else units.push({ lab, c, region: false, comp: c.id, splittable: hasCrease && open.length >= 2 });
  }

  // (4) outlines, snapped to the true cut lines
  const pieces = units.map((u) => {
    const raw = traceBoundary(u.lab, W, H, u.c);
    const pts = raw.map(([x, y]) => {
      const mx = g.ox + (x - 0.5) / R, my = g.oy + (y - 0.5) / R;
      return idx.nearest(mx, my, 1.2) || [mx, my];
    });
    let outline = simplifyRing(dedupe(pts), 0.06);
    if (polygonArea(outline) < 0) outline.reverse();
    return { unit: u, outline, area: Math.abs(polygonArea(outline)), bbox: polygonBBox(outline), paths: [] };
  });

  // (5) die paths -> units; shared common-cut edges belong to both neighbours
  for (const p of diePaths) {
    if (roles[p.color] === 'cut' && !frameFree.has(p.id)) continue;
    if (whisker.has(p.id)) continue;
    const votes = new Map();
    let n = 0;
    for (const s of p.segs) {
      const X = g.px((s[0] + s[2]) / 2), Y = g.py((s[1] + s[3]) / 2);
      if (X < 3 || Y < 3 || X >= W - 3 || Y >= H - 3) continue;
      n++;
      for (const pc of pieces) {
        const u = pc.unit;
        let hit = false;
        if (u.region) {
          for (let dy = -3; dy <= 3 && !hit; dy++) for (let dx = -3; dx <= 3; dx++) {
            if (u.lab[(Y + dy) * W + X + dx] === u.c.id) { hit = true; break; }
          }
        } else hit = lab[Y * W + X] === u.c.id;
        if (hit) votes.set(pc, (votes.get(pc) || 0) + 1);
      }
    }
    for (const [pc, v] of votes) if (v >= n * 0.4) pc.paths.push(p.id);
  }

  // die geometry per unit: whole source paths for stand-alone units, except a line running on outside the unit (a
  // die maker's common cut shared with the next row, drawn across this unit's own gap: CF2 MY155167) is cut back
  // to the outline, with half a millimetre to spare for the traced outline; for units split out of a multi-up, the
  // paths clipped to the unit outline (source paths often run across neighbours)
  for (const pc of pieces) {
    if (!pc.unit.region) {
      pc.geom = clipToOutline(pc.paths.map((id) => parsed.paths[id]), pc.outline, roles, 0.5);
    } else {
      pc.geom = clipToOutline(pc.paths.map((id) => parsed.paths[id]), pc.outline, roles);
    }
    // one colour for cut and crease: tell them apart by geometry
    if (!hasCrease && opts.autoCrease !== false) {
      pc.geom = classifyCreases(pc.geom, pc.outline);
      pc.autoCrease = true;
    }
    if (opts.asCrease?.length) pc.geom = applyAsCrease(pc.geom, onAsCrease);
    // a crease drawn on top of a knife line (a copy of the die in a second colour, JobData MY166395) is not a fold
    pc.geom = dropOnCut(pc.geom);
    // with a crease colour, a cut line crossing the part from edge to edge would cut it in two
    if (hasCrease && !pc.unit.region) pc.separators = separatorsOf(pc.geom, pc.outline);
  }
  // one colour for cut and crease, several boxes touching (a lid beside its base, JobData DOT124999 / DOT142579 /
  // MY177495): split along the line they share (splitByCuts)
  if (!hasCrease && opts.autoCrease !== false) {
    for (const pc of pieces.slice()) {
      if (pc.unit.region) continue;
      const parts = splitByCuts(pc, S);
      if (parts.length < 2) continue;
      pieces.splice(pieces.indexOf(pc), 1, ...parts.map((p) => ({ ...p, unit: { ...pc.unit, region: true, splitByCuts: true }, paths: pc.paths, autoCrease: true })));
    }
  }

  // (6) plain rectangles without creases next to real dies are table cells / title blocks
  const isRect = (pc) => pc.area / (pc.bbox.w * pc.bbox.h) > 0.985;
  // creases the part really has: by colour when the file has a crease colour at all (table cells get "creases"
  // from geometry too); in a one-colour file, the ones found from the geometry (a band is a near rectangle, and
  // must not be taken for a table cell)
  const hasCreasePath = interiorLen > 0
    ? (pc) => pc.paths.some((id) => INTERIOR.has(roles[parsed.paths[id].color]))
    : (pc) => pc.geom.some((g) => INTERIOR.has(g.role));
  const real = pieces.filter((pc) => !isRect(pc) || hasCreasePath(pc));
  let kept = (real.length ? real : pieces).filter((pc) => pc.paths.length);
  // small crease-less clusters of many short strokes next to real dies are text blocks
  if (kept.some(hasCreasePath)) {
    const maxA = Math.max(...kept.map((pc) => pc.area));
    kept = kept.filter((pc) => {
      if (hasCreasePath(pc) || pc.area > maxA * 0.25) return true;
      const lens = pc.paths.map((id) => parsed.paths[id].length);
      return !(lens.length > 20 && lens.filter((l) => l < 3 * S).length > lens.length * 0.5);
    });
  }
  // different parts cut out of one component, touching along a shared cut: the user may join them
  const links = [];
  const edgeIdx = new Map(kept.map((pc) => [pc, new SegIndex(edgesOf(pc.outline))]));
  for (let i = 0; i < kept.length; i++) for (let k = i + 1; k < kept.length; k++) {
    const A = kept[i], B = kept[k];
    if (!A.unit.region || !B.unit.region || A.unit.comp !== B.unit.comp || sameShape(A, B)) continue;
    const ia = edgeIdx.get(A), ib = edgeIdx.get(B);
    const sep = mergeLines(cutItems.map((c) => c.s).filter((s) => {
      const mx = (s[0] + s[2]) / 2, my = (s[1] + s[3]) / 2;
      return ia.nearest(mx, my, 0.5 * S) && ib.nearest(mx, my, 0.5 * S);
    }), 0.03).filter((s) => Math.hypot(s[2] - s[0], s[3] - s[1]) >= S);
    if (!sep.length) continue;
    links.push({ a: A, b: B, sep, hint: continuations(A, B, S) + continuations(B, A, S) >= 2 });
  }

  kept.sort((a, b) => b.area - a.area);
  kept.forEach((p, i) => {
    p.id = i;
    if (p.unit.splittable) { p.splittable = true; p.splitAt = p.outline[0]; }
    if (!p.separators?.length) delete p.separators;
    delete p.unit;
  });
  const types = groupTypes(kept);
  types.links = links.map((l) => ({ a: l.a.typeIdx, b: l.b.typeIdx, sep: l.sep, hint: l.hint }));
  return types;
}

const sameShape = (p, q) => {
  if (Math.abs(q.area - p.area) > q.area * 0.005) return false;
  const same = Math.abs(q.bbox.w - p.bbox.w) < 0.5 && Math.abs(q.bbox.h - p.bbox.h) < 0.5;
  const rot = Math.abs(q.bbox.w - p.bbox.h) < 0.5 && Math.abs(q.bbox.h - p.bbox.w) < 0.5;
  return same || rot;
};

const edgesOf = (ring) => ring.map((p, k) => [p[0], p[1], ...ring[(k + 1) % ring.length]]);

// straight lines of a part (any role) that do not lie on its outline
const innerLines = (pc) => {
  const idx = new SegIndex(edgesOf(pc.outline)), ls = [], cs = [];
  for (const g of pc.geom) splitPath(g.cmds, ls, cs);
  return ls.filter((s) => !idx.nearest((s[0] + s[2]) / 2, (s[1] + s[3]) / 2, 0.15));
};

// How many inner lines of A end on B's outline and run straight on there, as an edge or an inner line of B? Two
// or more: A and B are most likely one part, split by a crease drawn in the cut colour (PAC11002: the crease of
// the flaps continues as the top and the bottom edge of the panel next to it, 1.4 mm on, past a corner chamfer).
function continuations(A, B, S = 1) {
  const NEAR = 2.0 * S;
  const edges = edgesOf(B.outline), onB = new SegIndex(edges, Math.max(2, NEAR)), ahead = edges.concat(innerLines(B));
  let n = 0;
  for (const [x1, y1, x2, y2] of innerLines(A)) {
    const L = Math.hypot(x2 - x1, y2 - y1);
    if (L < 3 * S) continue;
    const ux = (x2 - x1) / L, uy = (y2 - y1) / L;
    for (const [px, py, dir] of [[x1, y1, -1], [x2, y2, 1]]) {
      if (!onB.nearest(px, py, NEAR)) continue;
      if (ahead.some(([a1, b1, a2, b2]) => {
        const l = Math.hypot(a2 - a1, b2 - b1);
        if (l < 3 * S || Math.abs((ux * (b2 - b1) - uy * (a2 - a1)) / l) > 0.02) return false;
        const d1 = Math.hypot(a1 - px, b1 - py), d2 = Math.hypot(a2 - px, b2 - py);
        if (Math.min(d1, d2) > NEAR) return false;
        const [fx, fy] = d1 < d2 ? [a2, b2] : [a1, b1];
        return ((fx - px) * ux + (fy - py) * uy) * dir > S;
      })) n++;
    }
  }
  return n;
}

// Straight cut runs inside a part that go from outline to outline: they would cut it in two. Almost always a
// crease drawn in the cut colour (a glue flap's crease), sometimes two parts drawn touching.
function separatorsOf(geom, outline) {
  const idx = new SegIndex(edgesOf(outline)), on = (x, y, d) => !!idx.nearest(x, y, d);
  const lines = [];
  for (const g of geom) if (g.role === 'cut') splitPath(g.cmds, lines, []);
  const out = [];
  for (const [x1, y1, x2, y2] of mergeLines(lines, 0.03)) {
    // the run's parts away from the outline, each with both ends on it
    const L = Math.hypot(x2 - x1, y2 - y1), n = Math.max(1, Math.ceil(L / 0.5));
    const at = (t) => [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t];
    const st = [];
    for (let i = 0; i < n; i++) st.push(on(...at((i + 0.5) / n), 0.15));
    for (let i = 0; i < n;) {
      let j = i;
      while (j < n && st[j] === st[i]) j++;
      const a = at(i / n), b = at(j / n);
      if (!st[i] && on(a[0], a[1], 0.5) && on(b[0], b[1], 0.5) && Math.hypot(b[0] - a[0], b[1] - a[1]) >= 5) out.push([...a, ...b]);
      i = j;
    }
  }
  return out;
}

// Matches a segment lying on one of the given lines (within 0.3 mm of it, inside its extent; times the scale).
function lineMatcher(list, S = 1) {
  const ls = (list || []).map(([x1, y1, x2, y2]) => {
    const L = Math.hypot(x2 - x1, y2 - y1);
    return L > 0 ? { x1, y1, ux: (x2 - x1) / L, uy: (y2 - y1) / L, L } : null;
  }).filter(Boolean);
  if (!ls.length) return () => false;
  return (s) => ls.some((l) => [[s[0], s[1]], [s[2], s[3]]].every(([x, y]) => {
    const t = (x - l.x1) * l.ux + (y - l.y1) * l.uy, d = Math.abs((x - l.x1) * -l.uy + (y - l.y1) * l.ux);
    return d <= 0.3 * S && t >= -0.5 * S && t <= l.L + 0.5 * S;
  }));
}

// The user's "this is a crease": straight cut lines lying on the given lines become creases.
function applyAsCrease(geom, isCrease) {
  const out = [];
  for (const g of geom) {
    if (g.role !== 'cut') { out.push(g); continue; }
    const ls = [], cs = [];
    splitPath(g.cmds, ls, cs);
    if (!ls.some(isCrease)) { out.push(g); continue; }
    for (const c of cs) out.push({ role: 'cut', cmds: [['M', c[0], c[1]], ['C', ...c.slice(2)]] });
    for (const s of ls) out.push({ role: isCrease(s) ? 'crease' : 'cut', cmds: [['M', s[0], s[1]], ['L', s[2], s[3]]] });
  }
  return out;
}

// The parts a one-colour unit falls into: two boxes drawn touching share one straight line from edge to edge, which
// the crease detector takes for a fold (board on both sides). Every straight line that crosses the unit from outline
// to outline is tried as a cut: it splits the unit when both sides are big (20% each), the line is shorter than both
// sides along it (85%), each side has 40 mm of creases and a big panel (10%) of its own, and fewer than two lines run on straight across it (in one box, the creases crossing a fold continue on
// the other side: a tuck box's panel creases, a tray's wall hinges). Parts split again (a box, its lid and an insert).
export function splitByCuts(pc, S = 1, depth = 0, total = pc.area) {
  if (depth > 3) return [];
  const lines = [];
  for (const q of pc.geom) if (q.role === 'cut' || q.role === 'crease') splitPath(q.cmds, lines, []);
  const idx = new SegIndex(edgesOf(pc.outline)), on = (x, y, d) => !!idx.nearest(x, y, d);
  const cands = [];
  for (const [x1, y1, x2, y2] of mergeLines(lines, 0.03)) {
    const L = Math.hypot(x2 - x1, y2 - y1);
    if (L < 40 * S) continue;
    const n = Math.max(1, Math.ceil(L / 0.5)), at = (t) => [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t];
    const st = [];
    for (let i = 0; i < n; i++) st.push(on(...at((i + 0.5) / n), 0.15));
    for (let i = 0; i < n;) {
      let j = i;
      while (j < n && st[j] === st[i]) j++;
      const p = at(i / n), q = at(j / n);
      if (!st[i] && on(p[0], p[1], 0.5) && on(q[0], q[1], 0.5) && Math.hypot(q[0] - p[0], q[1] - p[1]) >= 40 * S) cands.push([...p, ...q]);
      i = j;
    }
  }
  cands.sort((u, v) => Math.hypot(v[2] - v[0], v[3] - v[1]) - Math.hypot(u[2] - u[0], u[3] - u[1]));
  const K = 1000, toC = (ring) => ring.map(([x, y]) => ({ X: Math.round(x * K), Y: Math.round(y * K) }));
  const passed = [];
  for (const [x1, y1, x2, y2] of cands) {
    // cut the outline along the line (a strip of 0.04 mm, run on 1 mm past both ends)
    const L = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / L, uy = (y2 - y1) / L, nx = -uy * 0.02, ny = ux * 0.02;
    const strip = [[x1 - ux + nx, y1 - uy + ny], [x2 + ux + nx, y2 + uy + ny], [x2 + ux - nx, y2 + uy - ny], [x1 - ux - nx, y1 - uy - ny]];
    const cl = new C.Clipper();
    cl.AddPath(toC(pc.outline), C.PolyType.ptSubject, true);
    cl.AddPath(toC(strip), C.PolyType.ptClip, true);
    const res = new C.Paths();
    cl.Execute(C.ClipType.ctDifference, res, C.PolyFillType.pftNonZero, C.PolyFillType.pftNonZero);
    const polys = res.map((r) => r.map((q) => [q.X / K, q.Y / K])).filter((r) => Math.abs(polygonArea(r)) > 100 * S * S);
    if (polys.length !== 2) continue;
    // a crease that runs on across the end of the line (a tube's bottom flap fold across the end of a panel fold,
    // JobData family 14: X2975 / DOT139107) makes it a fold. Not a crease across its middle: a die maker may draw the
    // collinear folds of two trays side by side as one line (DOT124999)
    if (creaseCrosses(pc, [x1, y1, x2, y2], 3 * S)) continue;
    const parts = polys.map((r) => {
      const outline = polygonArea(r) < 0 ? r.slice().reverse() : r;
      return { outline, area: Math.abs(polygonArea(outline)), bbox: polygonBBox(outline) };
    });
    if (parts.some((p) => p.area < total * 0.2)) continue;
    // two boxes touch along part of their sides (the outline narrows in at both ends of the shared line); a fold runs
    // the full width of its panel (a sleeve's or a mailer's panels)
    const along = (p) => { const t = p.outline.map(([x, y]) => (x - x1) * ux + (y - y1) * uy); return Math.max(...t) - Math.min(...t); };
    if (parts.some((p) => L > along(p) * 0.85)) continue;
    const onSep = (x, y) => Math.abs((x - x1) * -uy + (y - y1) * ux) < 0.3 && (x - x1) * ux + (y - y1) * uy > -0.5 && (x - x1) * ux + (y - y1) * uy < L + 0.5;
    for (const p of parts) {
      const co = new C.ClipperOffset(2, 10);
      co.AddPath(toC(p.outline), C.JoinType.jtMiter, C.EndType.etClosedPolygon);
      const grown = new C.Paths();
      co.Execute(grown, 500);
      const ring = (grown[0] || []).map((q) => [q.X / K, q.Y / K]);
      p.geom = pc.geom.filter((q) => {
        const pts = flattenCmds(q.cmds).flatMap((t) => [[t[0], t[1]], [(t[0] + t[2]) / 2, (t[1] + t[3]) / 2], [t[2], t[3]]]);
        return pts.length && pts.filter(([x, y]) => pointIn(x, y, ring)).length / pts.length >= 0.6;
      }).map((q) => {
        // the shared line is a knife for both parts
        if (q.role !== 'crease') return q;
        const pts = flattenCmds(q.cmds).flatMap((t) => [[t[0], t[1]], [t[2], t[3]]]);
        return pts.every(([x, y]) => onSep(x, y)) ? { ...q, role: 'cut' } : q;
      });
      p.creaseLen = p.geom.filter((q) => q.role === 'crease').flatMap((q) => flattenCmds(q.cmds)).reduce((t, q) => t + Math.hypot(q[2] - q[0], q[3] - q[1]), 0);
    }
    if (parts.some((p) => p.creaseLen < 40 * S)) continue;
    // each side is a box of its own: it holds a big panel (a base, a lid top), not only a strip of wall
    if (parts.some((p) => largestPanel(p) < Math.max(3000 * S * S, total * 0.05))) continue;
    if (continuations(parts[0], parts[1], S) + continuations(parts[1], parts[0], S) >= 2) continue;
    // at both ends of a hinge, folds from both sides meet it (a lid's side creases and its wall's, a mailer's); where
    // two boxes touch, the line's ends are flap corners
    if (isHinge(pc, [x1, y1, x2, y2], S)) continue;

    passed.push({ parts, twins: sameShape(parts[0], parts[1]) });
  }
  if (!passed.length) return [];
  // the same box twice on one sheet: prefer the line that gives two equal parts (a flap's own hinge, just beside the
  // line the two boxes share, passes the tests too: KNC151835, two BIOs tip to tip)
  const pick = passed.find((c) => c.twins) || passed[0];
  return pick.parts.flatMap((p) => { const sub = splitByCuts(p, S, depth + 1, total); return sub.length ? sub : [p]; });
}
// A crease crosses the line at one of its ends: one straight piece of it reaches at least `reach` beyond the line on
// both sides, and crosses it within `reach` of an end
function creaseCrosses(pc, [x1, y1, x2, y2], reach) {
  const L = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / L, uy = (y2 - y1) / L;
  for (const q of pc.geom) {
    if (q.role !== 'crease') continue;
    for (const [a, b, c, d] of flattenCmds(q.cmds)) {
      const sa = (a - x1) * -uy + (b - y1) * ux, sc = (c - x1) * -uy + (d - y1) * ux;
      if (!(Math.min(sa, sc) < -reach && Math.max(sa, sc) > reach)) continue;
      const k = sa / (sa - sc), px = a + (c - a) * k, py = b + (d - b) * k;
      const t = (px - x1) * ux + (py - y1) * uy;
      if ((t > -0.5 && t < reach) || (t > L - reach && t < L + 0.5)) return true;
    }
  }
  return false;
}
// A line is a hinge when, at each of its two ends, creases from both of its sides end there.
function isHinge(pc, [x1, y1, x2, y2], S = 1) {
  const L = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / L, uy = (y2 - y1) / L;
  const side = (x, y) => (x - x1) * -uy + (y - y1) * ux;
  const creases = pc.geom.filter((q) => q.role === 'crease').flatMap((q) => flattenCmds(q.cmds))
    .filter((t) => !(Math.abs(side(t[0], t[1])) < 0.3 && Math.abs(side(t[2], t[3])) < 0.3));
  const meets = (ex, ey) => {
    const got = new Set();
    for (const t of creases) for (const [[ax, ay], [bx, by]] of [[[t[0], t[1]], [t[2], t[3]]], [[t[2], t[3]], [t[0], t[1]]]]) {
      if (Math.hypot(ax - ex, ay - ey) > 8 * S) continue;
      const sd = side(bx, by);
      if (Math.abs(sd) > 0.5) got.add(Math.sign(sd));
    }
    return got.size === 2;
  };
  return meets(x1, y1) && meets(x2, y2);
}

// the biggest area closed off by the part's lines (any role): its base or lid panel
function largestPanel(p) {
  const g = new Grid(p.bbox, 1);
  for (const q of p.geom) for (const t of flattenCmds(q.cmds)) g.drawSeg(t, 1);
  const out = g.floodOutside();
  const free = new Uint8Array(g.W * g.H);
  for (let i = 0; i < free.length; i++) free[i] = !out[i] && !g.a[i] ? 1 : 0;
  const { comps } = label(free, g.W, g.H);
  return comps.reduce((m, c) => Math.max(m, c.n), 0);
}
function pointIn(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Fold lines (creases, partial cuts, perforations) that lie on a cut line for most of their length are copies of the
// knife, not folds: dropped.
function dropOnCut(geom) {
  const cut = geom.filter((g) => g.role === 'cut').flatMap((g) => flattenCmds(g.cmds));
  if (!cut.length) return geom;
  const idx = new SegIndex(cut);
  return geom.filter((g) => {
    if (g.role === 'cut' || g.role === 'ignore') return true;
    let on = 0, all = 0;
    for (const q of flattenCmds(g.cmds)) {
      const L = Math.hypot(q[2] - q[0], q[3] - q[1]);
      const n = Math.max(1, Math.ceil(L / 2));
      for (let k = 0; k < n; k++) {
        const t = (k + 0.5) / n;
        if (idx.nearest(q[0] + (q[2] - q[0]) * t, q[1] + (q[3] - q[1]) * t, 0.3)) on += L / n;
      }
      all += L;
    }
    return !all || on / all < 0.8;
  });
}
const flattenCmds = (cmds) => { const lines = [], curves = []; splitPath(cmds, lines, curves); return [...lines, ...curves.flatMap((c) => [[c[0], c[1], c[6], c[7]]])]; };

// Clips die paths (as flattened polylines) to an outline grown by a hair, with exact intersections.
function clipToOutline(paths, outline, roles, grow = 0.1) {
  const S = 1000; // µm
  const co = new C.ClipperOffset(2, 0.01 * S);
  co.AddPath(outline.map(([x, y]) => ({ X: Math.round(x * S), Y: Math.round(y * S) })), C.JoinType.jtMiter, C.EndType.etClosedPolygon);
  const grown = new C.Paths();
  co.Execute(grown, grow * S);
  const out = [];
  const inside = (x, y) => grown.some((ring) => C.Clipper.PointInPolygon({ X: Math.round(x * S), Y: Math.round(y * S) }, ring) !== 0);
  for (const p of paths) {
    // a path wholly inside the unit keeps its exact geometry (curves stay curves); a straight line is checked along
    // its length, not only at its ends (it can leave the unit across a gap between two flaps and come back)
    const along = (s) => {
      const n = Math.max(1, Math.ceil(Math.hypot(s[2] - s[0], s[3] - s[1])));
      for (let k = 0; k <= n; k++) if (!inside(s[0] + ((s[2] - s[0]) * k) / n, s[1] + ((s[3] - s[1]) * k) / n)) return false;
      return true;
    };
    if (p.segs.length && p.segs.every(along)) {
      out.push({ role: roles[p.color], cmds: p.cmds, dashed: p.dashed });
      continue;
    }
    // chain the flattened segments into polylines
    const lines = [];
    let cur = null;
    for (const s of p.segs) {
      if (cur && Math.abs(cur.at(-1).X - Math.round(s[0] * S)) <= 1 && Math.abs(cur.at(-1).Y - Math.round(s[1] * S)) <= 1) {
        cur.push({ X: Math.round(s[2] * S), Y: Math.round(s[3] * S) });
      } else {
        cur = [{ X: Math.round(s[0] * S), Y: Math.round(s[1] * S) }, { X: Math.round(s[2] * S), Y: Math.round(s[3] * S) }];
        lines.push(cur);
      }
    }
    const c = new C.Clipper();
    c.AddPaths(lines, C.PolyType.ptSubject, false);
    c.AddPaths(grown, C.PolyType.ptClip, true);
    const tree = new C.PolyTree();
    c.Execute(C.ClipType.ctIntersection, tree, C.PolyFillType.pftNonZero, C.PolyFillType.pftNonZero);
    for (const ol of C.Clipper.OpenPathsFromPolyTree(tree)) {
      if (ol.length < 2) continue;
      const cmds = ol.map((q, i) => [i ? 'L' : 'M', q.X / S, q.Y / S]);
      const len = ol.reduce((s, q, i) => (i ? s + Math.hypot(q.X - ol[i - 1].X, q.Y - ol[i - 1].Y) : 0), 0) / S;
      if (len > 0.3) out.push({ role: roles[p.color], cmds, dashed: p.dashed });
    }
  }
  return out;
}

// True when a traced pixel boundary is made of long straight horizontal/vertical runs only
// (drawing frames), as opposed to die outlines with slopes and curves.
function isRectilinear(loop) {
  let axis = 0, total = 0, run = 0, dir = null;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i], b = loop[(i + 1) % loop.length];
    const d = a[0] === b[0] ? 'v' : 'h';
    if (d === dir) run++; else { if (run >= 12) axis += run; total += run; run = 1; dir = d; }
  }
  total += run; if (run >= 12) axis += run;
  return total > 0 && axis / total > 0.97;
}

function dedupe(pts) {
  const out = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.abs(q[0] - p[0]) > 1e-6 || Math.abs(q[1] - p[1]) > 1e-6) out.push(p);
  }
  return out;
}

// Groups identical pieces (same area and bbox, possibly rotated) into types.
function groupTypes(pieces) {
  const types = [];
  for (const p of pieces) {
    const t = types.find((t) => {
      const q = t.pieces[0];
      if (Math.abs(q.area - p.area) > q.area * 0.005) return false;
      const same = Math.abs(q.bbox.w - p.bbox.w) < 0.5 && Math.abs(q.bbox.h - p.bbox.h) < 0.5;
      const rot = Math.abs(q.bbox.w - p.bbox.h) < 0.5 && Math.abs(q.bbox.h - p.bbox.w) < 0.5;
      return same || rot;
    });
    if (t) t.pieces.push(p); else types.push({ pieces: [p] });
  }
  types.forEach((t, i) => t.pieces.forEach((p) => (p.typeIdx = i)));
  return types.map((t, i) => ({
    type: i, count: t.pieces.length, ...t.pieces[0],
    instances: t.pieces.map((p) => p.id), allOutlines: t.pieces.map((p) => p.outline),
  }));
}
