// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Drawing scale from the dimension labels printed on it. Customer drawings are sometimes shrunk to fit the page
// (PAC11002: printed at 58%); the knife lines then measure less than the sizes written next to them, and every
// layout made from them is wrong. Each number on the page is paired with the straight line it labels (parallel to
// the text, a few mm away; a line broken around the text counts whole), and a ratio label / measured length that
// at least two labels share is the drawing's scale.
const NEAR = 8; // mm: largest distance from a label to its dimension line
const MIN_LINE = 5; // mm: shorter lines are arrowheads and ticks
const AGREE = 0.015; // ratios within 1.5% agree

/** -> { verdict: 'ok' | 'scaled' | 'unknown' | 'none', ratio, agree, labels, paired, samples: [{ value, measured }] } */
export function checkScale(parsed) {
  const labels = (parsed.numbers || []).filter((n) => n.value >= 5 && n.value <= 3000);
  if (!labels.length) return { verdict: 'none', labels: 0 };
  const lines = [];
  for (const p of parsed.paths) for (const s of p.segs) {
    const L = Math.hypot(s[2] - s[0], s[3] - s[1]);
    if (L >= MIN_LINE) lines.push(s);
  }
  const pairs = [];
  for (const lb of labels) {
    const m = measure(lb, lines);
    if (m) pairs.push({ value: lb.value, measured: m, r: lb.value / m });
  }
  if (!pairs.length) return { verdict: 'unknown', labels: labels.length, paired: 0 };
  const agreeing = (r) => pairs.filter((q) => Math.abs(q.r / r - 1) <= AGREE);
  let best = null;
  for (const p of pairs) {
    const a = agreeing(p.r);
    if (!best || a.length > best.length || (a.length === best.length && Math.abs(Math.log(p.r)) < Math.abs(Math.log(best.r)))) best = Object.assign(a, { r: p.r });
  }
  const one = agreeing(1);
  const rs = best.map((q) => q.r).sort((a, b) => a - b), ratio = rs[Math.floor(rs.length / 2)];
  const base = { labels: labels.length, paired: pairs.length };
  if (Math.abs(ratio - 1) > AGREE && best.length >= 2 && best.length >= 2 * one.length) {
    return { ...base, verdict: 'scaled', ratio: round3(ratio), agree: best.length, samples: best.slice(0, 4).map(sample) };
  }
  if (one.length >= 2) return { ...base, verdict: 'ok', ratio: 1, agree: one.length, samples: one.slice(0, 4).map(sample) };
  return { ...base, verdict: 'unknown' };
}

// Length of the dimension line a label belongs to: the nearest line parallel to the text whose extent covers the
// label, or two collinear pieces on both sides of it (a line broken around its text).
function measure(lb, lines) {
  const { x, y, ux, uy } = lb;
  let best = null;
  const pieces = [];
  for (const s of lines) {
    const L = Math.hypot(s[2] - s[0], s[3] - s[1]), vx = (s[2] - s[0]) / L, vy = (s[3] - s[1]) / L;
    if (Math.abs(ux * vy - uy * vx) > 0.03) continue;
    const d = (x - s[0]) * -vy + (y - s[1]) * vx; // signed distance of the label from the line
    if (Math.abs(d) > NEAR) continue;
    // the line's extent along the text direction, relative to the label centre
    const t0 = (s[0] - x) * ux + (s[1] - y) * uy, t1 = (s[2] - x) * ux + (s[3] - y) * uy;
    const a = Math.min(t0, t1), b = Math.max(t0, t1);
    if (a <= 2 && b >= -2) { if (!best || Math.abs(d) < best.d) best = { d: Math.abs(d), len: L }; } else pieces.push({ d, a, b });
  }
  if (best) return best.len;
  // broken around the text: the closest pieces before and after the label on one line
  let pair = null;
  for (const p of pieces) {
    if (p.b >= 0) continue;
    for (const q of pieces) {
      if (q.a <= 0 || Math.abs(q.d - p.d) > 0.2 || q.a - p.b > lb.w + 10) continue;
      if (!pair || Math.abs(p.d) < pair.d) pair = { d: Math.abs(p.d), len: q.b - p.a };
    }
  }
  return pair ? pair.len : null;
}

const round3 = (v) => Math.round(v * 1000) / 1000;
const sample = (q) => ({ value: q.value, measured: Math.round(q.measured * 10) / 10 });
