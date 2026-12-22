// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Raster helpers shared by role detection and unit extraction.
import { polygonArea } from './geom.mjs';

export const MIN_PIECE_AREA = 300; // mm²

// ---------- raster helpers ----------
export class Grid {
  constructor(bb, R, pad = 4) {
    this.R = R;
    this.ox = bb.x0 - pad / R;
    this.oy = bb.y0 - pad / R;
    this.W = Math.ceil(bb.w * R) + 2 * pad + 1;
    this.H = Math.ceil(bb.h * R) + 2 * pad + 1;
    this.a = new Uint8Array(this.W * this.H);
  }
  px(x) { return Math.round((x - this.ox) * this.R); }
  py(y) { return Math.round((y - this.oy) * this.R); }
  drawSeg(s, thick = 0) {
    const L = Math.hypot(s[2] - s[0], s[3] - s[1]) * this.R * 2 + 1;
    for (let k = 0; k <= L; k++) {
      const u = k / L;
      const X = this.px(s[0] + (s[2] - s[0]) * u), Y = this.py(s[1] + (s[3] - s[1]) * u);
      for (let dy = -thick; dy <= thick; dy++) for (let dx = -thick; dx <= thick; dx++) {
        const x = X + dx, y = Y + dy;
        if (x >= 0 && y >= 0 && x < this.W && y < this.H) this.a[y * this.W + x] = 1;
      }
    }
  }
  // Marks everything reachable from the border without crossing set cells (4-connected).
  floodOutside() {
    const { W, H, a } = this;
    const out = new Uint8Array(W * H);
    const st = [];
    const push = (p) => { if (!out[p] && !a[p]) { out[p] = 1; st.push(p); } };
    for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
    for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
    while (st.length) {
      const p = st.pop(), x = p % W;
      if (x > 0) push(p - 1);
      if (x < W - 1) push(p + 1);
      if (p >= W) push(p - W);
      if (p < W * (H - 1)) push(p + W);
    }
    return out;
  }
}

// Labels 8-connected components of cells where mask[p] is truthy.
export function label(mask, W, H) {
  const lab = new Int32Array(W * H);
  const comps = [];
  const st = [];
  for (let p0 = 0; p0 < W * H; p0++) {
    if (!mask[p0] || lab[p0]) continue;
    const id = comps.length + 1;
    const c = { id, n: 0, x0: Infinity, y0: Infinity, x1: -1, y1: -1, start: p0 };
    lab[p0] = id; st.push(p0);
    while (st.length) {
      const p = st.pop(), x = p % W, y = (p / W) | 0;
      c.n++;
      if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const q = ny * W + nx;
        if (mask[q] && !lab[q]) { lab[q] = id; st.push(q); }
      }
    }
    comps.push(c);
  }
  return { lab, comps };
}

// Outer boundary of component `id` by linking pixel-edge cracks into loops (inside on the right).
// Returns the loop with the largest area, as pixel-corner coordinates.
export function traceBoundary(lab, W, H, c) {
  const id = c.id, V = W + 1;
  const inC = (x, y) => x >= 0 && y >= 0 && x < W && y < H && lab[y * W + x] === id;
  const next = new Map(); // start vertex -> [end vertices]
  const add = (x0, y0, x1, y1) => {
    const k = y0 * V + x0;
    const e = next.get(k);
    if (e) e.push(y1 * V + x1); else next.set(k, [y1 * V + x1]);
  };
  for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) {
    if (!inC(x, y)) continue;
    if (!inC(x, y - 1)) add(x, y, x + 1, y);
    if (!inC(x + 1, y)) add(x + 1, y, x + 1, y + 1);
    if (!inC(x, y + 1)) add(x + 1, y + 1, x, y + 1);
    if (!inC(x - 1, y)) add(x, y + 1, x, y);
  }
  let best = null, bestA = 0;
  for (const [k0] of next) {
    if (!next.get(k0) || !next.get(k0).length) continue;
    const loop = [];
    let prev = null, k = k0;
    for (let guard = 0; guard < 4 * W * H; guard++) {
      const outs = next.get(k);
      if (!outs || !outs.length) break;
      let j = 0;
      if (outs.length > 1 && prev !== null) {
        // pinch point: take the right-most turn to keep loops simple
        const px = prev % V, py = (prev / V) | 0, kx = k % V, ky = (k / V) | 0;
        const dx = kx - px, dy = ky - py;
        let bestTurn = -Infinity;
        outs.forEach((o, i) => {
          const ox = (o % V) - kx, oy = ((o / V) | 0) - ky;
          const cross = dx * oy - dy * ox; // >0 = right turn in y-down coords
          if (cross > bestTurn) { bestTurn = cross; j = i; }
        });
      }
      const n = outs.splice(j, 1)[0];
      loop.push([k % V, (k / V) | 0]);
      prev = k; k = n;
      if (k === k0) break;
    }
    if (loop.length < 4) continue;
    const a = Math.abs(polygonArea(loop));
    if (a > bestA) { bestA = a; best = loop; }
  }
  return best;
}

// Spatial hash of segments for nearest-point projection.
export class SegIndex {
  constructor(segs, cell = 2) {
    this.cell = cell; this.map = new Map(); this.segs = segs;
    segs.forEach((s, i) => {
      const x0 = Math.floor(Math.min(s[0], s[2]) / cell), x1 = Math.floor(Math.max(s[0], s[2]) / cell);
      const y0 = Math.floor(Math.min(s[1], s[3]) / cell), y1 = Math.floor(Math.max(s[1], s[3]) / cell);
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const k = x + ',' + y;
        let b = this.map.get(k); if (!b) this.map.set(k, (b = []));
        b.push(i);
      }
    });
  }
  nearest(x, y, maxD) {
    const c = this.cell, cx = Math.floor(x / c), cy = Math.floor(y / c);
    let best = null, bd = maxD * maxD;
    const seen = new Set();
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const b = this.map.get(cx + dx + ',' + (cy + dy));
      if (!b) continue;
      for (const i of b) {
        if (seen.has(i)) continue; seen.add(i);
        const s = this.segs[i];
        const vx = s[2] - s[0], vy = s[3] - s[1], L2 = vx * vx + vy * vy;
        let t = L2 ? ((x - s[0]) * vx + (y - s[1]) * vy) / L2 : 0;
        t = Math.max(0, Math.min(1, t));
        const px = s[0] + vx * t, py = s[1] + vy * t;
        const d = (px - x) ** 2 + (py - y) ** 2;
        if (d < bd) { bd = d; best = [px, py]; }
      }
    }
    return best;
  }
}

