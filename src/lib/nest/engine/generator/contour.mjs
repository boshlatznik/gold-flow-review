// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Closed outlines from corner lists with optional fillets, as die path commands (exact circular
// arcs as cubics, which the CF2 writer turns back into A entities) and as a polygon for nesting.
//   ring: [[x, y, r?], ...]  r = fillet radius at that corner (0 / missing = sharp)

const EPS = 1e-6;

export function roundedRing(ring) {
  const v = clean(ring);
  const n = v.length;
  const P = (i) => v[(i + n) % n];
  // requested tangent length per corner, then scaled so two fillets never overlap on one edge
  const corner = v.map((p, i) => {
    const a = P(i - 1), b = P(i + 1);
    const u = unit(a[0] - p[0], a[1] - p[1]), w = unit(b[0] - p[0], b[1] - p[1]);
    const th = Math.acos(Math.max(-1, Math.min(1, u[0] * w[0] + u[1] * w[1])));
    const r = p[2] || 0;
    const ok = r > EPS && th > 1e-3 && th < Math.PI - 1e-3;
    return { u, w, th, d: ok ? r / Math.tan(th / 2) : 0 };
  });
  const fac = corner.map(() => 1);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, L = Math.hypot(P(j)[0] - P(i)[0], P(j)[1] - P(i)[1]);
    const s = corner[i].d + corner[j].d;
    if (s > L) { fac[i] = Math.min(fac[i], L / s); fac[j] = Math.min(fac[j], L / s); }
  }
  const arcs = corner.map((c, i) => {
    const d = c.d * fac[i];
    const p = v[i];
    if (d < EPS) return { a: [p[0], p[1]], b: [p[0], p[1]] };
    const r = d * Math.tan(c.th / 2), phi = Math.PI - c.th, h = (4 / 3) * Math.tan(phi / 4) * r;
    const a = [p[0] + c.u[0] * d, p[1] + c.u[1] * d], b = [p[0] + c.w[0] * d, p[1] + c.w[1] * d];
    return { a, b, c1: [a[0] - c.u[0] * h, a[1] - c.u[1] * h], c2: [b[0] - c.w[0] * h, b[1] - c.w[1] * h], phi };
  });

  const cmds = [['M', ...arcs[0].b]];
  const poly = [arcs[0].b];
  for (let k = 1; k <= n; k++) {
    const f = arcs[k % n];
    if (dist(poly.at(-1), f.a) > EPS) { cmds.push(['L', ...f.a]); poly.push(f.a); }
    if (f.c1) {
      cmds.push(['C', ...f.c1, ...f.c2, ...f.b]);
      const steps = Math.max(2, Math.ceil(f.phi / (Math.PI / 30)));
      for (let s = 1; s <= steps; s++) poly.push(bez(f.a, f.c1, f.c2, f.b, s / steps));
    }
  }
  cmds.push(['Z']);
  poly.pop(); // last point closes onto the first
  return { cmds, poly };
}

// Straight open path
export const line = (x1, y1, x2, y2) => [['M', x1, y1], ['L', x2, y2]];

// Path with lines and true circular arcs (as cubics, max 90° each), plus a sampled polygon.
//   arc(to, centre, via): the arc around `centre` from the current point to `to` that passes the side of
//   `via` (any point on the wanted arc, e.g. its middle); via = null takes the shorter arc.
export class ArcPath {
  constructor([x, y]) { this.cmds = [['M', x, y]]; this.poly = [[x, y]]; this.cur = [x, y]; }
  line([x, y]) {
    if (dist(this.cur, [x, y]) < EPS) return this;
    this.cmds.push(['L', x, y]); this.poly.push([x, y]); this.cur = [x, y];
    return this;
  }
  arc(to, c, via = null) {
    const r = dist(this.cur, c);
    const a0 = Math.atan2(this.cur[1] - c[1], this.cur[0] - c[0]);
    let a1 = Math.atan2(to[1] - c[1], to[0] - c[0]);
    let d = a1 - a0;
    while (d <= -Math.PI) d += 2 * Math.PI;
    while (d > Math.PI) d -= 2 * Math.PI;
    if (via) {
      // pick the sweep (d or its complement) that contains the via direction
      const av = Math.atan2(via[1] - c[1], via[0] - c[0]);
      let dv = av - a0;
      if (d >= 0) { while (dv < 0) dv += 2 * Math.PI; while (dv >= 2 * Math.PI) dv -= 2 * Math.PI; if (dv > d) d -= 2 * Math.PI; }
      else { while (dv > 0) dv -= 2 * Math.PI; while (dv <= -2 * Math.PI) dv += 2 * Math.PI; if (dv < d) d += 2 * Math.PI; }
    }
    if (Math.abs(d) < 1e-9) return this.line(to);
    const n = Math.max(1, Math.ceil(Math.abs(d) / (Math.PI / 2) - 1e-9));
    const step = d / n, k = (4 / 3) * Math.tan(step / 4);
    for (let i = 0; i < n; i++) {
      const t0 = a0 + step * i, t1 = t0 + step;
      const p0 = [c[0] + r * Math.cos(t0), c[1] + r * Math.sin(t0)];
      const p3 = i === n - 1 ? to : [c[0] + r * Math.cos(t1), c[1] + r * Math.sin(t1)];
      const p1 = [p0[0] - k * r * Math.sin(t0), p0[1] + k * r * Math.cos(t0)];
      const p2 = [p3[0] + k * r * Math.sin(t1), p3[1] - k * r * Math.cos(t1)];
      this.cmds.push(['C', ...p1, ...p2, ...p3]);
      const m = Math.max(2, Math.ceil(Math.abs(step) / (Math.PI / 60)));
      for (let j = 1; j <= m; j++) { const t = t0 + (step * j) / m; this.poly.push([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]); }
    }
    this.poly[this.poly.length - 1] = to.slice();
    this.cur = to.slice();
    return this;
  }
  close() {
    if (dist(this.cur, this.poly[0]) > EPS) this.line(this.poly[0]);
    this.cmds.push(['Z']);
    this.poly.pop();
    return this;
  }
}

// Intersections of two circles (centre, radius); [] when they don't meet.
export function circleX([x1, y1], r1, [x2, y2], r2) {
  const dx = x2 - x1, dy = y2 - y1, d = Math.hypot(dx, dy);
  if (d < EPS || d > r1 + r2 || d < Math.abs(r1 - r2)) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, r1 * r1 - a * a));
  const mx = x1 + (a * dx) / d, my = y1 + (a * dy) / d;
  return [[mx - (h * dy) / d, my + (h * dx) / d], [mx + (h * dy) / d, my - (h * dx) / d]];
}

function clean(ring) {
  const out = [];
  for (const p of ring) {
    const q = out.at(-1);
    if (q && Math.abs(q[0] - p[0]) < EPS && Math.abs(q[1] - p[1]) < EPS) { q[2] = Math.max(q[2] || 0, p[2] || 0); continue; }
    out.push([p[0], p[1], p[2] || 0]);
  }
  while (out.length > 1 && dist(out[0], out.at(-1)) < EPS) out.pop();
  // drop sharp collinear points (keeps the polygon free of zero-angle corners)
  return out.filter((p, i) => {
    if (p[2]) return true;
    const a = out[(i - 1 + out.length) % out.length], b = out[(i + 1) % out.length];
    return Math.abs((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])) > 1e-7 || dist(a, b) < EPS;
  });
}

function unit(x, y) { const L = Math.hypot(x, y) || 1; return [x / L, y / L]; }
function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }
function bez(p0, p1, p2, p3, t) {
  const u = 1 - t;
  return [0, 1].map((k) => u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k]);
}
