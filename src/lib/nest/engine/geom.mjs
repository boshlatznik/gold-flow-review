// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Basic 2D geometry helpers. Affine matrices are [a, b, c, d, e, f] (PDF convention):
// x' = a*x + c*y + e, y' = b*x + d*y + f
export const PT_PER_MM = 72 / 25.4;
export const MM_PER_PT = 25.4 / 72;

export const IDENTITY = [1, 0, 0, 1, 0, 0];

// Returns m1 applied first, then m2.
export function mul(m1, m2) {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}

export function apply(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export function invert(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  return [
    m[3] / det, -m[1] / det, -m[2] / det, m[0] / det,
    (m[2] * m[5] - m[3] * m[4]) / det,
    (m[1] * m[4] - m[0] * m[5]) / det,
  ];
}

// Rotation by deg (multiple of 90 handled exactly) around origin, y-down coordinates.
export function rotation(deg) {
  const r = ((deg % 360) + 360) % 360;
  if (r === 0) return [1, 0, 0, 1, 0, 0];
  if (r === 90) return [0, 1, -1, 0, 0, 0];
  if (r === 180) return [-1, 0, 0, -1, 0, 0];
  if (r === 270) return [0, -1, 1, 0, 0, 0];
  const t = (r * Math.PI) / 180;
  return [Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t), 0, 0];
}

export function translate(tx, ty) {
  return [1, 0, 0, 1, tx, ty];
}

// Path representation: array of commands
//   ['M', x, y] | ['L', x, y] | ['C', x1, y1, x2, y2, x, y] | ['Z']
export function transformPath(cmds, m) {
  return cmds.map((c) => {
    if (c[0] === 'Z') return c;
    const out = [c[0]];
    for (let i = 1; i < c.length; i += 2) out.push(...apply(m, c[i], c[i + 1]));
    return out;
  });
}

// Flattens a path into line segments [x1, y1, x2, y2].
export function flatten(cmds, tol = 0.1) {
  const segs = [];
  let cx = 0, cy = 0, sx = 0, sy = 0;
  for (const c of cmds) {
    if (c[0] === 'M') { cx = sx = c[1]; cy = sy = c[2]; }
    else if (c[0] === 'L') { segs.push([cx, cy, c[1], c[2]]); cx = c[1]; cy = c[2]; }
    else if (c[0] === 'C') {
      const [, x1, y1, x2, y2, x3, y3] = c;
      const len = Math.hypot(x1 - cx, y1 - cy) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x3 - x2, y3 - y2);
      const n = Math.max(2, Math.min(64, Math.ceil(Math.sqrt(len / tol))));
      let px = cx, py = cy;
      for (let k = 1; k <= n; k++) {
        const t = k / n, u = 1 - t;
        const x = u * u * u * cx + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3;
        const y = u * u * u * cy + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3;
        segs.push([px, py, x, y]);
        px = x; py = y;
      }
      cx = x3; cy = y3;
    } else if (c[0] === 'Z') {
      if (cx !== sx || cy !== sy) segs.push([cx, cy, sx, sy]);
      cx = sx; cy = sy;
    }
  }
  return segs;
}

export function pathLength(cmds) {
  return flatten(cmds, 0.2).reduce((s, g) => s + Math.hypot(g[2] - g[0], g[3] - g[1]), 0);
}

export function bboxOfSegs(segs) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of segs) {
    x0 = Math.min(x0, s[0], s[2]); x1 = Math.max(x1, s[0], s[2]);
    y0 = Math.min(y0, s[1], s[3]); y1 = Math.max(y1, s[1], s[3]);
  }
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}

export function polygonArea(poly) {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += (poly[j][0] + poly[i][0]) * (poly[j][1] - poly[i][1]);
  return a / 2;
}

export function polygonBBox(poly) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}

// Douglas-Peucker for a closed ring.
export function simplifyRing(pts, tol) {
  if (pts.length < 4) return pts;
  // Split the ring at the two most distant points to run open-polyline DP.
  let ia = 0, ib = 0, best = -1;
  for (let i = 0; i < pts.length; i++) {
    const d = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2;
    if (d > best) { best = d; ib = i; }
  }
  const a = pts.slice(ia, ib + 1), b = pts.slice(ib).concat([pts[0]]);
  const sa = dp(a, tol), sb = dp(b, tol);
  return sa.slice(0, -1).concat(sb.slice(0, -1));
}

function dp(pts, tol) {
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    let md = -1, mi = -1;
    const [x1, y1] = pts[s], [x2, y2] = pts[e];
    const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1e-12;
    for (let i = s + 1; i < e; i++) {
      const d = Math.abs((pts[i][0] - x1) * dy - (pts[i][1] - y1) * dx) / L;
      if (d > md) { md = d; mi = i; }
    }
    if (md > tol) { keep[mi] = 1; stack.push([s, mi], [mi, e]); }
  }
  return pts.filter((_, i) => keep[i]);
}
