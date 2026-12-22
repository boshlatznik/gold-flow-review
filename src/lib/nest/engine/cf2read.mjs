// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// CF2 reader: expands MAIN / SUB / C calls into flat geometry and returns a `parsed` object in
// the same shape parse.mjs produces (paths in mm, y down), plus roles by CF2 line type, so a CF2
// file can go through unit detection and nesting like a PDF.
import { flatten, PT_PER_MM } from './geom.mjs';

// CF2 line type -> our role. Types seen in die makers' files: 1 cut, 2 crease, 3 perforation,
// 6 cut-crease; 0 / 7 / 31 and others are drawing items (board, dimensions, strip knives).
const TYPE_ROLE = { 1: 'cut', 2: 'crease', 3: 'perf', 4: 'partial', 6: 'perf' };
const TYPE_COLOR = (t) => '#' + ((t * 2654435761) >>> 8 & 0xffffff).toString(16).padStart(6, '0');

export function parseCf2(text) {
  const rows = text.split(/\r?\n/);
  const blocks = { MAIN: [] };
  const calls = [];
  let cur = null, skipText = false;
  for (const l of rows) {
    if (skipText) { skipText = false; continue; }
    const f = l.split(',');
    const k = f[0].trim();
    if (k === 'MAIN') { cur = blocks.MAIN; continue; }
    if (k === 'SUB') { cur = blocks[f[1]] = []; continue; }
    if (k === 'END') { cur = null; continue; }
    if (!cur) continue;
    if (k === 'T') { skipText = true; continue; }
    if (k === 'L') cur.push({ k, pt: +f[1], type: +f[2], p: f.slice(4, 8).map(Number) });
    else if (k === 'A') cur.push({ k, pt: +f[1], type: +f[2], p: f.slice(4, 10).map(Number), dir: +f[10] });
    else if (k === 'C') cur.push({ k, name: f[1], x: +f[2], y: +f[3], ang: +f[4], sx: +(f[5] || 1), sy: +(f[6] || 1) });
  }
  for (const e of blocks.MAIN) if (e.k === 'C') calls.push({ sub: e.name, x: e.x, y: e.y, angle: e.ang });

  // flatten to absolute entities (y up)
  const ents = [];
  const expand = (list, tf, depth) => {
    for (const e of list) {
      if (e.k === 'C') {
        if (depth > 8) continue;
        const a = (e.ang * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
        expand(blocks[e.name] || [], (x, y) => tf(c * x * e.sx - s * y * e.sy + e.x, s * x * e.sx + c * y * e.sy + e.y), depth + 1);
      } else if (e.k === 'L') {
        ents.push({ k: 'L', type: e.type, pt: e.pt, a: tf(e.p[0], e.p[1]), b: tf(e.p[2], e.p[3]) });
      } else {
        // arcs are kept by their three defining points; transformed exactly (rigid motion)
        const r = Math.hypot(e.p[0] - e.p[4], e.p[1] - e.p[5]);
        let a0 = Math.atan2(e.p[1] - e.p[5], e.p[0] - e.p[4]), a1 = Math.atan2(e.p[3] - e.p[5], e.p[2] - e.p[4]);
        if (e.dir === 1) { while (a1 <= a0) a1 += 2 * Math.PI; } else { while (a1 >= a0) a1 -= 2 * Math.PI; }
        ents.push({ k: 'A', type: e.type, pt: e.pt, c: tf(e.p[4], e.p[5]), s: tf(e.p[0], e.p[1]), r, sweep: a1 - a0 });
      }
    }
  };
  expand(blocks.MAIN, (x, y) => [x, y], 0);

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = ([x, y]) => { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); };
  for (const e of ents) { if (e.k === 'L') { grow(e.a); grow(e.b); } else { grow([e.c[0] - e.r, e.c[1] - e.r]); grow([e.c[0] + e.r, e.c[1] + e.r]); } }
  const pad = 10;
  const ox = minX - pad, top = maxY + pad;
  const toDown = ([x, y]) => [x - ox, top - y]; // mm, y down, origin at top-left of the drawing

  const paths = [];
  for (const e of ents) {
    const color = TYPE_COLOR(e.type);
    let cmds;
    if (e.k === 'L') {
      const a = toDown(e.a), b = toDown(e.b);
      cmds = [['M', ...a], ['L', ...b]];
    } else {
      cmds = arcToCubics(e, toDown);
    }
    const p = { id: paths.length, color, width: e.pt * 0.3528, dashed: false, cmds, cf2Type: e.type };
    p.segs = flatten(cmds, 0.05);
    p.length = p.segs.reduce((s, g) => s + Math.hypot(g[2] - g[0], g[3] - g[1]), 0);
    paths.push(p);
  }
  const wMm = maxX - minX + 2 * pad, hMm = maxY - minY + 2 * pad;
  const byType = new Map();
  for (const p of paths) {
    let c = byType.get(p.color);
    if (!c) byType.set(p.color, (c = { color: p.color, cf2Type: p.cf2Type, paths: 0, length: 0, dashed: 0, widths: [Math.round(p.width * 100) / 100] }));
    c.paths++; c.length += p.length;
  }
  const colors = [...byType.values()].map((c) => ({ ...c, length: Math.round(c.length) })).sort((a, b) => b.length - a.length);
  const roles = {};
  for (const c of colors) roles[c.color] = TYPE_ROLE[c.cf2Type] || 'ignore';
  const parsed = {
    page: { view: [0, 0, wMm * PT_PER_MM, hMm * PT_PER_MM], wMm, hMm, toMm: [1 / PT_PER_MM, 0, 0, -1 / PT_PER_MM, 0, hMm] },
    paths, colors, fillUse: {}, artwork: { fills: 0, images: 0, shadings: 0, texts: 0 },
  };
  return { parsed, roles, info: { calls, subs: Object.keys(blocks).filter((k) => k !== 'MAIN'), extent: { w: maxX - minX, h: maxY - minY }, origin: { ox, top } } };
}

// Circular arc -> cubic Béziers (<= 90° each), output in y-down mm.
function arcToCubics(e, toDown) {
  // C calls are rotations + translations, which keep the radius and the signed sweep, so the
  // transformed centre and start point are enough (mirrored calls do not occur in die files)
  const [cx, cy] = e.c, [sx, sy] = e.s;
  let a0 = Math.atan2(sy - cy, sx - cx);
  const sweep = e.sweep;
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2)));
  const d = sweep / n, k = (4 / 3) * Math.tan(d / 4), r = e.r;
  const cmds = [['M', ...toDown([cx + r * Math.cos(a0), cy + r * Math.sin(a0)])]];
  for (let i = 0; i < n; i++) {
    const a1 = a0 + d;
    const p0 = [cx + r * Math.cos(a0), cy + r * Math.sin(a0)], p3 = [cx + r * Math.cos(a1), cy + r * Math.sin(a1)];
    const c1 = [p0[0] - k * r * Math.sin(a0), p0[1] + k * r * Math.cos(a0)];
    const c2 = [p3[0] + k * r * Math.sin(a1), p3[1] - k * r * Math.cos(a1)];
    cmds.push(['C', ...toDown(c1), ...toDown(c2), ...toDown(p3)]);
    a0 = a1;
  }
  return cmds;
}
