// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Step-and-repeat (grid) layouts, the way die layouts are usually built: rows of units at a
// constant pitch, rows stacked at a constant pitch, optionally alternating 0/180 inside a row or
// between rows, and optionally staggered so neighbouring rows interlock.
// Works on the Packer's shapes/NFPs (clipper units, shapes normalised to bbox origin).

// Open x-intervals where the horizontal line y = c is inside the NFP (even-odd over all rings).
function lineIntervals(nfp, c, transpose) {
  const xs = [];
  for (const ring of nfp) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      let ax = ring[j].X, ay = ring[j].Y, bx = ring[i].X, by = ring[i].Y;
      if (transpose) { [ax, ay] = [ay, ax]; [bx, by] = [by, bx]; }
      if ((ay > c) !== (by > c)) xs.push(ax + ((c - ay) * (bx - ax)) / (by - ay));
    }
  }
  xs.sort((a, b) => a - b);
  const iv = [];
  for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > 1) iv.push([xs[i], xs[i + 1]]);
  return iv;
}

// Smallest v >= from that lies in none of the (open) intervals.
function firstFree(intervals, from) {
  intervals.sort((a, b) => a[0] - b[0]);
  let v = from;
  for (let changed = true; changed;) {
    changed = false;
    for (const [a, b] of intervals) if (v > a + 0.5 && v < b - 0.5) { v = Math.ceil(b); changed = true; }
  }
  return v;
}

/**
 * Builds a grid for one type. `pattern`: { axis: 'x'|'y', row: [keyA, keyB?], flip: bool, stagger }
 * Rows run along `axis`; `row` keys repeat inside a row; when `flip`, every other row uses the
 * row keys rotated 180 (given by `flipKey`). Returns positions [{key, x, y}] inside `usable`.
 */
function buildGrid(pk, usable, pattern, flipKey) {
  const T = pattern.axis === 'y';
  const dim = (key) => { const s = pk.shapes.get(key); return T ? [s.h, s.w] : [s.w, s.h]; };
  const nfp = (a, b) => pk.nfp(a, b);
  const U = T ? { a0: usable.y0, a1: usable.y1, b0: usable.x0, b1: usable.x1 } : { a0: usable.x0, a1: usable.x1, b0: usable.y0, b1: usable.y1 };

  // one row: units along the axis, each as close as its last few neighbours allow
  const makeRow = (keys, start) => {
    const units = [];
    let pos = start;
    for (let i = 0; ; i++) {
      const key = keys[i % keys.length];
      const iv = [];
      for (let j = Math.max(0, units.length - 3); j < units.length; j++) {
        for (const [a, b] of lineIntervals(nfp(units[j].key, key), 0, T)) iv.push([a + units[j].a, b + units[j].a]);
      }
      pos = firstFree(iv, units.length ? units[units.length - 1].a : start);
      if (pos + dim(key)[0] > U.a1) break;
      units.push({ key, a: pos });
      if (units.length > 400) break;
    }
    return units;
  };

  const rows = [];
  let b = U.b0;
  for (let k = 0; k < 400; k++) {
    const flipped = pattern.flip && k % 2 === 1;
    const keys = flipped ? pattern.row.map(flipKey) : pattern.row;
    const units = makeRow(keys, U.a0 + (k % 2 === 1 ? pattern.stagger : 0));
    if (!units.length) break;
    // lowest offset across the axis that clears the previous two rows
    let off = b;
    if (rows.length) {
      const iv = [];
      for (const prev of rows.slice(-2)) {
        for (const u of units) for (const v of prev.units) {
          const rel = u.a - v.a;
          for (const [lo, hi] of lineIntervals(nfp(v.key, u.key), rel, !T)) iv.push([lo + prev.b, hi + prev.b]);
        }
      }
      off = firstFree(iv, rows[rows.length - 1].b);
    }
    const maxD = Math.max(...units.map((u) => dim(u.key)[1]));
    if (off + maxD > U.b1) {
      // the row may still fit partially (units of different depth); keep the ones that fit
      const fit = units.filter((u) => off + dim(u.key)[1] <= U.b1);
      if (fit.length) rows.push({ units: fit, b: off });
      break;
    }
    rows.push({ units, b: off });
    b = off;
  }
  const positions = [];
  rows.forEach((r, ri) => r.units.forEach((u, ui) => positions.push({ key: u.key, x: T ? r.b : u.a, y: T ? u.a : r.b, row: ri, col: ui })));
  return positions;
}

// Candidate staggers for the second row: a spread of offsets within one row pitch.
function staggers(pk, key, T) {
  const s = pk.shapes.get(key);
  const w = T ? s.h : s.w;
  const out = new Set([0]);
  for (const f of [0.125, 0.25, 0.333, 0.5, 0.667, 0.75, 0.875]) out.add(Math.round(w * f));
  return [...out];
}

/**
 * All grid layouts for one type, best first (most units, then smallest footprint).
 * rotations: allowed rotations; returns [{ positions, count, pattern }]
 */
export function gridLayouts(pk, usable, type, rotations, limit = 6) {
  const key = (r) => type + '@' + (((r % 360) + 360) % 360);
  const has = (r) => rotations.includes(((r % 360) + 360) % 360);
  const results = [];
  for (const r of rotations) {
    const flipKey = (k) => { const rot = +k.split('@')[1]; return has(rot + 180) ? key(rot + 180) : k; };
    const rowsOpts = [[key(r)]];
    if (has(r + 180)) rowsOpts.push([key(r), key(r + 180)]);
    for (const axis of ['x', 'y']) {
      for (const row of rowsOpts) {
        for (const flip of has(r + 180) ? [false, true] : [false]) {
          for (const stagger of staggers(pk, key(r), axis === 'y')) {
            const pattern = { axis, row, flip, stagger };
            const positions = buildGrid(pk, usable, pattern, flipKey);
            if (positions.length) results.push({ positions, count: positions.length, pattern });
          }
        }
      }
    }
  }
  const foot = (res) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of res.positions) { const s = pk.shapes.get(p.key); x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x + s.w); y1 = Math.max(y1, p.y + s.h); }
    return (x1 - x0) * (y1 - y0);
  };
  results.forEach((r) => (r.foot = foot(r)));
  results.sort((a, b) => b.count - a.count || a.foot - b.foot);
  return results.slice(0, limit);
}
