// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Geometric cut / crease classification for dies drawn in a single colour.
// Rules (per unit, in source mm):
//   - anything on the unit's outer outline is a cut;
//   - curves are cuts (notches, holes, tabs);
//   - interior lines not connected to the outline (holes, windows, isolated slots) are cuts;
//   - a straight interior run anchored at both ends (on the outline or on another interior
//     line) and at least MIN_CREASE long is a crease; a run with a free end is a cut (slit);
//   - dashed interior lines are creases (the usual one-colour drawing convention), whether
//     the dashes come from a dash pattern or are drawn as separate short pieces; they are
//     written out as one continuous crease rule.
import { splitPath, mergeLines } from './output.mjs';
import { SegIndex } from './raster.mjs';

const ON_OUTLINE = 0.15; // mm
const ANCHOR = 1.0; // mm: creases often stop 0.5-1 mm short of the cut (crease setback)
const MIN_CREASE = 5; // mm
const DASH_MAX = 8; // mm: longest piece that can be a drawn dash
const DASH_GAP = 4; // mm: largest gap between dashes
const SLOT_WIDTH = 25; // mm: widest closed loop with arcs that is still a slot

export function classifyCreases(geom, outline) {
  const lines = [], curves = [], dashedLines = [];
  for (const g of geom) splitPath(g.cmds, g.dashed ? dashedLines : lines, curves);
  const { solid, dashed } = joinDrawnDashes(lines);
  const dashedRuns = mergeLines(dashedLines, DASH_GAP).concat(dashed);
  const outlineSegs = outline.map((p, i) => [p[0], p[1], outline[(i + 1) % outline.length][0], outline[(i + 1) % outline.length][1]]);
  const outIdx = new SegIndex(outlineSegs);
  const onOutline = (x, y) => !!outIdx.nearest(x, y, ON_OUTLINE);

  // split merged straight runs into on-outline / interior parts
  const cutLines = [], interior = [];
  for (const [x1, y1, x2, y2] of mergeLines(solid, 0.03)) {
    const L = Math.hypot(x2 - x1, y2 - y1), n = Math.max(1, Math.ceil(L / 0.5));
    const at = (t) => [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t];
    const state = [];
    for (let i = 0; i < n; i++) state.push(onOutline(...at((i + 0.5) / n)));
    for (let i = 0; i < n;) {
      let j = i;
      while (j < n && state[j] === state[i]) j++;
      const a = at(i / n), b = at(j / n);
      (state[i] ? cutLines : interior).push([a[0], a[1], b[0], b[1]]);
      i = j;
    }
  }
  const curveSegs = curves.map((c) => [c[0], c[1], c[6], c[7]]);
  const flatCurve = (c) => {
    const out = [];
    let px = c[0], py = c[1];
    for (let k = 1; k <= 12; k++) {
      const t = k / 12, u = 1 - t;
      const x = u * u * u * c[0] + 3 * u * u * t * c[2] + 3 * u * t * t * c[4] + t * t * t * c[6];
      const y = u * u * u * c[1] + 3 * u * u * t * c[3] + 3 * u * t * t * c[5] + t * t * t * c[7];
      out.push([px, py, x, y]); px = x; py = y;
    }
    return out;
  };
  const curveFlat = curves.flatMap(flatCurve);

  // connectivity of interior runs (+ interior curves) and whether each component reaches the outline
  const items = interior.map((s) => ({ s, kind: 'line' }));
  curves.forEach((c, i) => { if (!flatCurve(c).every(([x, y]) => onOutline(x, y))) items.push({ s: curveSegs[i], kind: 'curve', flat: flatCurve(c) }); });
  const segsOf = (it) => (it.kind === 'curve' ? it.flat : [it.s]);
  const all = items.flatMap((it, i) => segsOf(it).map((s) => ({ s, i })));
  const parent = items.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const touchesOutline = new Array(items.length).fill(false);
  const ends = (it) => (it.kind === 'curve' ? [[it.flat[0][0], it.flat[0][1]], [it.flat.at(-1)[2], it.flat.at(-1)[3]]] : [[it.s[0], it.s[1]], [it.s[2], it.s[3]]]);
  const anchoredOther = (x, y, self) => {
    // any other interior item within ANCHOR of this end
    for (const a of near(x, y)) if (a.i !== self) return a.i;
    return -1;
  };
  const near = (x, y) => {
    const res = [];
    for (const a of all) {
      const s = a.s, vx = s[2] - s[0], vy = s[3] - s[1], L2 = vx * vx + vy * vy;
      if (Math.abs(x - s[0]) > 50 && Math.abs(x - s[2]) > 50) continue;
      const t = L2 ? Math.max(0, Math.min(1, ((x - s[0]) * vx + (y - s[1]) * vy) / L2)) : 0;
      if (Math.hypot(s[0] + vx * t - x, s[1] + vy * t - y) <= ANCHOR) res.push(a);
    }
    return res;
  };
  const endInfo = items.map((it, i) => ends(it).map(([x, y]) => {
    const out = onOutline(x, y) || !!outIdx.nearest(x, y, ANCHOR);
    if (out) touchesOutline[i] = true;
    const other = anchoredOther(x, y, i);
    if (other >= 0) parent[find(i)] = find(other);
    return out || other >= 0;
  }));
  // a component reaches the outline if any member touches it anywhere
  const compOut = new Map();
  items.forEach((it, i) => {
    const r = find(i);
    const any = touchesOutline[i] || segsOf(it).some(([x1, y1, x2, y2]) => onOutline((x1 + x2) / 2, (y1 + y2) / 2));
    compOut.set(r, (compOut.get(r) || false) || any);
  });

  // closed loops with curves (slots, rounded holes): items joined end to end into a cycle that
  // contains an arc are cut outlines, even where a crease runs through them
  const inSlot = slotItems(items, ends);
  // a straight run that flows tangentially into an arc is part of a smooth cut contour
  // (slot sides, rounded tabs); creases meet curves at an angle, if at all
  const interiorCurves = curves.filter((c) => !flatCurve(c).every(([x, y]) => onOutline(x, y)));
  const smoothAt = (x, y, ux, uy) => interiorCurves.some((c) =>
    [[c[0], c[1], c[2] - c[0], c[3] - c[1]], [c[6], c[7], c[6] - c[4], c[7] - c[5]]].some(([px, py, tx, ty]) => {
      const tl = Math.hypot(tx, ty);
      return tl > 1e-6 && Math.hypot(px - x, py - y) <= 0.3 && Math.abs(ux * ty - uy * tx) / tl < 0.17; // within ~10°
    }));
  // both ends must flow into arcs (slot sides); one tangent arc alone is common next to creases
  const smoothIntoCurve = (x1, y1, x2, y2) => {
    const L = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / L, uy = (y2 - y1) / L;
    return smoothAt(x1, y1, ux, uy) && smoothAt(x2, y2, ux, uy);
  };

  const out = [];
  for (const s of cutLines) out.push({ role: 'cut', cmds: [['M', s[0], s[1]], ['L', s[2], s[3]]] });
  for (const s of dashedRuns) {
    const mid = onOutline((s[0] + s[2]) / 2, (s[1] + s[3]) / 2);
    out.push({ role: mid ? 'cut' : 'crease', cmds: [['M', s[0], s[1]], ['L', s[2], s[3]]] });
  }
  const nearOutline = (x, y) => onOutline(x, y) || !!outIdx.nearest(x, y, ANCHOR);
  items.forEach((it, i) => {
    if (it.kind === 'curve') return;
    const [x1, y1, x2, y2] = it.s;
    const len = Math.hypot(x2 - x1, y2 - y1);
    const crease = !inSlot[i] && !smoothIntoCurve(x1, y1, x2, y2) && compOut.get(find(i)) && endInfo[i][0] && endInfo[i][1] && len >= MIN_CREASE;
    if (!crease) { out.push({ role: 'cut', cmds: [['M', x1, y1], ['L', x2, y2]] }); return; }
    // a crease run can carry a flap separator at its end (see flapSeparators)
    for (const sub of flapSeparators(it.s, interior, nearOutline, (x, y) => anchoredOther(x, y, i) >= 0)) {
      out.push({ role: sub.cut ? 'cut' : 'crease', cmds: [['M', sub.s[0], sub.s[1]], ['L', sub.s[2], sub.s[3]]] });
    }
  });
  for (const c of curves) out.push({ role: 'cut', cmds: [['M', c[0], c[1]], ['C', c[2], c[3], c[4], c[5], c[6], c[7]]] });
  return out;
}

// Flap separators. Where flaps hinge on a crease line (a lid and a dust flap on the body's top
// crease), the line between the two flaps often continues the body crease straight on, drawn as
// one line: it reads as one crease, but the part beyond the crossing is a cut, or the flaps could
// not open separately. Splits the run at its junctions and marks as cut a part that
//   - starts at a crossing: other interior lines leave that point on both sides of the run,
//   - ends on the outline with no junction in between,
//   - continues on the other side of the crossing into a part that ends at a junction (the body).
function flapSeparators(run, interior, nearOutline, anchoredAt) {
  const [x1, y1, x2, y2] = run;
  const L = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / L, uy = (y2 - y1) / L;
  const at = (t) => [x1 + ux * t, y1 + uy * t];
  // junction positions along the run, with the other lines (arms) leaving each one
  const junctions = [];
  const addArm = (t, arm) => {
    let j = junctions.find((q) => Math.abs(q.t - t) <= ANCHOR);
    if (!j) junctions.push((j = { t, arms: [] }));
    j.arms.push(arm);
  };
  for (const s of interior) {
    if (s === run) continue;
    const sl = Math.hypot(s[2] - s[0], s[3] - s[1]);
    if (sl < 1e-6) continue;
    const vx = (s[2] - s[0]) / sl, vy = (s[3] - s[1]) / sl;
    if (Math.abs(ux * vy - uy * vx) < 0.05) continue; // parallel: no crossing
    // where the other line's carrier meets the run
    const den = ux * vy - uy * vx;
    const t = ((s[0] - x1) * vy - (s[1] - y1) * vx) / den, u = ((s[0] - x1) * uy - (s[1] - y1) * ux) / den;
    if (t <= ANCHOR || t >= L - ANCHOR || u < -ANCHOR || u > sl + ANCHOR) continue;
    if (u > ANCHOR) addArm(t, { s, sl, u, dir: -1, dx: -vx, dy: -vy }); // the other line leaves backwards
    if (u < sl - ANCHOR) addArm(t, { s, sl, u, dir: 1, dx: vx, dy: vy }); // ... and forwards
  }
  if (!junctions.length) return [{ s: run, cut: false }];
  junctions.sort((a, b) => a.t - b.t);
  // an arm is a hinge (a crease the flaps fold on) when it runs on to another junction, or its end
  // is held by another line, instead of running out to the outline
  const hinge = (arm) => {
    const { s, sl, u, dir } = arm;
    const vx = (s[2] - s[0]) / sl, vy = (s[3] - s[1]) / sl;
    const end = dir > 0 ? [s[2], s[3]] : [s[0], s[1]];
    for (const r of interior) {
      if (r === s || r === run) continue;
      const rl = Math.hypot(r[2] - r[0], r[3] - r[1]);
      if (rl < 1e-6) continue;
      const wx = (r[2] - r[0]) / rl, wy = (r[3] - r[1]) / rl;
      const den = vx * wy - vy * wx;
      if (Math.abs(den) < 0.05) continue;
      const a = ((r[0] - s[0]) * wy - (r[1] - s[1]) * wx) / den, b = ((r[0] - s[0]) * vy - (r[1] - s[1]) * vx) / den;
      if (b < -ANCHOR || b > rl + ANCHOR) continue;
      // another junction on the arm, beyond this one
      if (dir > 0 ? a > u + ANCHOR && a <= sl + ANCHOR : a < u - ANCHOR && a >= -ANCHOR) return true;
    }
    return !nearOutline(...end) && anchoredAt(...end);
  };
  const side = (arm) => ux * arm.dy - uy * arm.dx;
  // a crossing: a hinge leaves the junction on each side of the run, and no line leaves it into the
  // part itself (a diagonal there is a gusset fold: the corner is folded, not two separate flaps)
  const crossing = (j, px, py) => j.arms.some((a) => side(a) > 0.2 && hinge(a)) && j.arms.some((a) => side(a) < -0.2 && hinge(a))
    && !j.arms.some((a) => a.dx * px + a.dy * py > 0.2);
  const cuts = [0, ...junctions.map((j) => j.t), L];
  const parts = [];
  for (let k = 0; k + 1 < cuts.length; k++) parts.push({ a: cuts[k], b: cuts[k + 1], cut: false });
  const first = parts[0], last = parts[parts.length - 1];
  // the far end of the continuation is a junction, or the run's end held by another line
  const bodyEnd = (k, side) => (side < 0 ? k > 0 : k < parts.length - 1) || anchoredAt(...at(side < 0 ? 0 : L));
  if (parts.length >= 2) {
    const j0 = junctions[0], jn = junctions[junctions.length - 1];
    // a separator is a flap's depth: clearly shorter than the body part the line continues into
    const short = (p) => p.b - p.a >= 1 && p.b - p.a <= (L - (p.b - p.a)) * 0.5;
    if (crossing(j0, -ux, -uy) && nearOutline(...at(0)) && short(first) && bodyEnd(1, +1)) first.cut = true;
    if (crossing(jn, ux, uy) && nearOutline(...at(L)) && short(last) && bodyEnd(parts.length - 2, -1)) last.cut = true;
    // one crossing, two parts: only one of them can be the separator, the clearly shorter one
    if (parts.length === 2 && first.cut && last.cut) {
      const a = first.b - first.a, b = last.b - last.a;
      first.cut = a <= b * 0.5;
      last.cut = b <= a * 0.5;
    }
  }
  if (!first.cut && !last.cut) return [{ s: run, cut: false }];
  return parts.map((p) => ({ s: [...at(p.a), ...at(p.b)], cut: p.cut }))
    // keep the crease parts as one line between the separators
    .reduce((acc, p) => {
      const prev = acc[acc.length - 1];
      if (prev && !prev.cut && !p.cut) { prev.s = [prev.s[0], prev.s[1], p.s[2], p.s[3]]; return acc; }
      acc.push(p);
      return acc;
    }, []);
}

// Marks items lying on a cycle (end-to-end connections only) whose cycle contains a curve.
// Graph: nodes = clustered item end points, edges = items; cycle edges = non-bridges (Tarjan),
// grouped into 2-edge-connected components.
function slotItems(items, ends) {
  const nodes = [];
  const nodeOf = ([x, y]) => {
    for (let k = 0; k < nodes.length; k++) if (Math.hypot(nodes[k][0] - x, nodes[k][1] - y) <= 0.3) return k;
    nodes.push([x, y]);
    return nodes.length - 1;
  };
  const edges = items.map((it) => ends(it).map(nodeOf));
  const adj = nodes.map(() => []);
  edges.forEach(([a, b], e) => { if (a !== b) { adj[a].push([b, e]); adj[b].push([a, e]); } });
  const disc = new Array(nodes.length).fill(-1), low = new Array(nodes.length).fill(0);
  const bridge = new Array(items.length).fill(false);
  let time = 0;
  for (let s = 0; s < nodes.length; s++) {
    if (disc[s] >= 0) continue;
    // iterative DFS: stack of [node, parentEdge, adjacency index]
    const st = [[s, -1, 0]];
    disc[s] = low[s] = time++;
    while (st.length) {
      const top = st[st.length - 1];
      const [u, pe] = top;
      if (top[2] < adj[u].length) {
        const [v, e] = adj[u][top[2]++];
        if (e === pe) continue;
        if (disc[v] < 0) { disc[v] = low[v] = time++; st.push([v, e, 0]); }
        else low[u] = Math.min(low[u], disc[v]);
      } else {
        st.pop();
        if (st.length) {
          const p = st[st.length - 1][0];
          low[p] = Math.min(low[p], low[u]);
          if (low[u] > disc[p]) bridge[pe] = true;
        }
      }
    }
  }
  // 2-edge-connected components over non-bridge edges
  const comp = new Array(nodes.length).fill(-1);
  let nc = 0;
  for (let s = 0; s < nodes.length; s++) {
    if (comp[s] >= 0) continue;
    const st = [s]; comp[s] = nc;
    while (st.length) {
      const u = st.pop();
      for (const [v, e] of adj[u]) if (!bridge[e] && comp[v] < 0) { comp[v] = nc; st.push(v); }
    }
    nc++;
  }
  const hasCurve = new Array(nc).fill(false);
  edges.forEach(([a, b], e) => { if (!bridge[e] && a !== b && items[e].kind === 'curve') hasCurve[comp[a]] = true; });
  // a slot is narrow; a wide loop with arcs is a crease pattern (a pillow box's body: two straight creases and the
  // curved creases of its end flaps)
  const box = Array.from({ length: nc }, () => [Infinity, Infinity, -Infinity, -Infinity]);
  nodes.forEach(([x, y], k) => { const b = box[comp[k]]; b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); });
  const narrow = box.map((b) => Math.min(b[2] - b[0], b[3] - b[1]) <= SLOT_WIDTH);
  return edges.map(([a, b], e) => !bridge[e] && a !== b && hasCurve[comp[a]] && narrow[comp[a]]);
}

// Finds lines drawn as separate dashes: runs of >= 3 short collinear pieces with small gaps.
// Returns the remaining solid lines and the dashed runs (each as one segment end to end).
function joinDrawnDashes(segs) {
  const groups = new Map();
  segs.forEach((s, idx) => {
    const [x1, y1, x2, y2] = s;
    const L = Math.hypot(x2 - x1, y2 - y1);
    if (L < 1e-6) return;
    let ux = (x2 - x1) / L, uy = (y2 - y1) / L;
    if (ux < -1e-9 || (Math.abs(ux) < 1e-9 && uy < 0)) { ux = -ux; uy = -uy; }
    const d = x1 * -uy + y1 * ux;
    const k = Math.round(Math.atan2(uy, ux) * 2000) + ':' + Math.round(d / 0.05);
    let g = groups.get(k);
    if (!g) groups.set(k, (g = { ux, uy, d, iv: [] }));
    const t1 = x1 * ux + y1 * uy, t2 = x2 * ux + y2 * uy;
    g.iv.push({ a: Math.min(t1, t2), b: Math.max(t1, t2), idx: [idx] });
  });
  const dashedIdx = new Set(), dashed = [];
  for (const g of groups.values()) {
    g.iv.sort((p, q) => p.a - q.a);
    // union overlapping pieces first (dashes are sometimes drawn twice)
    const iv = [];
    for (const r of g.iv) {
      const last = iv[iv.length - 1];
      if (last && r.a <= last.b + 0.05) { last.b = Math.max(last.b, r.b); last.idx.push(...r.idx); } else iv.push({ ...r, idx: [...r.idx] });
    }
    let run = [];
    const flush = () => {
      if (run.length >= 3) {
        run.forEach((r) => r.idx.forEach((i) => dashedIdx.add(i)));
        const a = run[0].a, b = run[run.length - 1].b, nx = -g.uy, ny = g.ux;
        dashed.push([g.ux * a + nx * g.d, g.uy * a + ny * g.d, g.ux * b + nx * g.d, g.uy * b + ny * g.d]);
      }
      run = [];
    };
    for (const r of iv) {
      const short = r.b - r.a <= DASH_MAX;
      if (short && run.length && r.a - run[run.length - 1].b <= DASH_GAP && r.a - run[run.length - 1].b > 0.05) run.push(r);
      else { flush(); if (short) run.push(r); }
    }
    flush();
  }
  return { solid: segs.filter((_, i) => !dashedIdx.has(i)), dashed };
}
