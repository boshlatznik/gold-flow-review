// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// CF2 (Common File Format 2) export, in the structure die makers' files use:
//   $BOF / V2 / ORDER / END / MAIN,name / UM / LL / UR / SCALE,1,1
//   MAIN: C,sub,x,y,angle,1,1 per placed unit + non-knife items (type 0: sheet outline, gripper
//         mark, job text), END
//   SUB,name ... END per unit type (geometry once, centred on the unit), $EOF
// Entities:
//   L,pointage,type,subtype,x1,y1,x2,y2,nbridges,wbridges
//   A,pointage,type,subtype,xs,ys,xe,ye,xc,yc,dir,nbridges,wbridges   (dir: 1 = CCW, -1 = CW)
//   T,pointage,type,subtype,x,y,angle,height,width  (text on the next line)
// Units mm, y up, origin at the sheet's lower-left corner. Cubic curves become circular arcs
// (recursive fit within `tol`). mode 'flat' writes every line in MAIN with shared (common-cut)
// edges merged instead of SUB calls.
import { ROLE_IDS } from './rules.mjs';
import { apply, transformPath, polygonBBox } from './geom.mjs';
import { splitPath, mergeLines } from './output.mjs';

const n = (v) => (Math.abs(v) < 5e-4 ? 0 : v).toFixed(3);

export function writeCf2({ types, layout, rules, sheetW, sheetH, name = 'LAYOUT', mode = 'sub', gripper = 'bottom', margins, text, tol = 0.02 }) {
  const stats = { lines: 0, arcs: 0, calls: 0 };
  const main = [];
  const subs = [];
  const H = sheetH;

  // entity writers; `xf` maps a point (sheet or local mm, y down) to CF2 coordinates
  const emit = (out, geo, xf) => {
    for (const role of ROLE_IDS) {
      const g = geo[role];
      if (!g) continue;
      const head = `${n(rules[role].pt).replace(/\.?0+$/, '')},${rules[role].cf2Type},0`;
      for (const [x1, y1, x2, y2] of g.lines) {
        const a = xf(x1, y1), b = xf(x2, y2);
        out.push(`L,${head},${n(a[0])},${n(a[1])},${n(b[0])},${n(b[1])},0,0.000`);
        stats.lines++;
      }
      for (const c of g.curves) {
        const pts = [xf(c[0], c[1]), xf(c[2], c[3]), xf(c[4], c[5]), xf(c[6], c[7])];
        for (const e of fitCubic(pts, tol, 0)) {
          if (e.type === 'L') { out.push(`L,${head},${n(e.a[0])},${n(e.a[1])},${n(e.b[0])},${n(e.b[1])},0,0.000`); stats.lines++; }
          else { out.push(`A,${head},${n(e.a[0])},${n(e.a[1])},${n(e.b[0])},${n(e.b[1])},${n(e.c[0])},${n(e.c[1])},${e.dir},0,0.000`); stats.arcs++; }
        }
      }
    }
  };
  const sheetXf = (x, y) => [x, H - y];

  if (mode === 'flat') {
    emit(main, collectGeometry(types, layout), sheetXf);
  } else {
    const typeById = new Map(types.map((t) => [t.type, t]));
    const usedTypes = [...new Set(layout.placements.map((p) => p.type))];
    const subName = (type) => (usedTypes.length === 1 ? 'One_Up' : `Up_${type + 1}`);
    for (const type of usedTypes) {
      const t = typeById.get(type);
      const b = polygonBBox(t.outline), cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
      t._cf2Centre = [cx, cy];
      const geo = {};
      for (const role of ROLE_IDS) {
        const lines = [], curves = [];
        for (const g of t.geom) if (g.role === role) splitPath(g.cmds, lines, curves);
        geo[role] = { lines: mergeLines(lines, 0.03), curves };
      }
      const body = [`SUB,${subName(type)}`];
      emit(body, geo, (x, y) => [x - cx, cy - y]); // local, y up, centred on the unit
      body.push('END');
      subs.push(...body);
    }
    for (const pl of layout.placements) {
      const [cx, cy] = typeById.get(pl.type)._cf2Centre;
      const [x, y] = apply(pl.matrix, cx, cy);
      // our rotations are clockwise on screen (y down); CF2 angles are counter-clockwise (y up)
      const angle = (360 - pl.rot) % 360;
      main.push(`C,${subName(pl.type)},${n(x)},${n(H - y)},${n(angle)},1.000,1.000`);
      stats.calls++;
    }
  }

  // non-knife items (type 0): sheet outline, gripper arrow, job text
  const L0 = (x1, y1, x2, y2) => main.push(`L,0,0,0,${n(x1)},${n(y1)},${n(x2)},${n(y2)},0,0.000`);
  L0(0, 0, sheetW, 0); L0(sheetW, 0, sheetW, sheetH); L0(sheetW, sheetH, 0, sheetH); L0(0, sheetH, 0, 0);
  const gm = margins ? margins[gripper] : 10;
  const arrow = { bottom: [sheetW / 2, 0, 0, 1], top: [sheetW / 2, sheetH, 0, -1], left: [0, sheetH / 2, 1, 0], right: [sheetW, sheetH / 2, -1, 0] }[gripper];
  if (arrow) {
    const [ax, ay, dx, dy] = arrow, len = Math.max(4, Math.min(gm * 0.8, 12));
    const tipX = ax + dx * len, tipY = ay + dy * len, px = -dy, py = dx;
    L0(ax, ay, tipX, tipY);
    L0(tipX, tipY, tipX - dx * 3 + px * 2, tipY - dy * 3 + py * 2);
    L0(tipX, tipY, tipX - dx * 3 - px * 2, tipY - dy * 3 - py * 2);
    main.push(`T,0,0,0,${n(ax + px * 3 + dx * 2)},${n(ay + py * 3 + dy * 2)},${n(dx ? (dx > 0 ? 90 : 270) : 0)},3.000,1.800`, 'GRIPPER');
  }
  if (text) main.push(`T,0,0,0,${n(5)},${n(sheetH - 6)},0.000,3.000,1.800`, cf2Text(text));

  const out = ['$BOF', 'V2', 'ORDER', 'END', 'MAIN,' + cf2Name(name), 'UM', 'LL,0.000,0.000', `UR,${n(sheetW)},${n(sheetH)}`, 'SCALE,1,1',
    ...main, 'END', ...subs, '$EOF'];
  return { text: out.join('\r\n') + '\r\n', stats };
}

// Flat geometry: every placed line in sheet mm with shared edges merged.
function collectGeometry(types, layout) {
  const typeById = new Map(types.map((t) => [t.type, t]));
  const out = {};
  for (const role of ROLE_IDS) {
    const lines = [], curves = [];
    for (const pl of layout.placements) {
      for (const g of typeById.get(pl.type).geom) if (g.role === role) splitPath(transformPath(g.cmds, pl.matrix), lines, curves);
    }
    out[role] = { lines: mergeLines(lines, 0.03), curves };
  }
  return out;
}

function cf2Name(s) {
  return String(s).replace(/[^A-Za-z0-9_\-.]/g, '_').slice(0, 60) || 'LAYOUT';
}

function cf2Text(s) {
  return String(s).replace(/[^\x20-\x7e]/g, '?').replace(/,/g, ' ');
}

const bez = (p, t) => {
  const u = 1 - t;
  return [0, 1].map((k) => u * u * u * p[0][k] + 3 * u * u * t * p[1][k] + 3 * u * t * t * p[2][k] + t * t * t * p[3][k]);
};

function split(p, t = 0.5) {
  const lerp = (a, b) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const a = lerp(p[0], p[1]), b = lerp(p[1], p[2]), c = lerp(p[2], p[3]);
  const d = lerp(a, b), e = lerp(b, c), m = lerp(d, e);
  return [[p[0], a, d, m], [m, e, c, p[3]]];
}

function circle3(a, b, c) {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-12) return null;
  const a2 = a[0] ** 2 + a[1] ** 2, b2 = b[0] ** 2 + b[1] ** 2, c2 = c[0] ** 2 + c[1] ** 2;
  const x = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const y = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  return { c: [x, y], r: Math.hypot(a[0] - x, a[1] - y) };
}

function distToSeg(p, a, b) {
  const vx = b[0] - a[0], vy = b[1] - a[1], L2 = vx * vx + vy * vy;
  const t = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / L2)) : 0;
  return Math.hypot(a[0] + vx * t - p[0], a[1] + vy * t - p[1]);
}

// Returns a list of {type:'L', a, b} | {type:'A', a, b, c, dir}
function fitCubic(p, tol, depth) {
  const samples = [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875].map((t) => bez(p, t));
  if (samples.every((q) => distToSeg(q, p[0], p[3]) < tol)) return [{ type: 'L', a: p[0], b: p[3] }];
  const mid = samples[3];
  const circ = circle3(p[0], mid, p[3]);
  if (circ && circ.r < 1e5 && samples.every((q) => Math.abs(Math.hypot(q[0] - circ.c[0], q[1] - circ.c[1]) - circ.r) < tol)) {
    const cross = (mid[0] - p[0][0]) * (p[3][1] - p[0][1]) - (mid[1] - p[0][1]) * (p[3][0] - p[0][0]);
    // y up: cross > 0 puts the mid point right of the chord direction -> counter-clockwise arc
    // (e.g. (1,0) -> (0,1) -> (-1,0) around the origin)
    return [{ type: 'A', a: p[0], b: p[3], c: circ.c, dir: cross > 0 ? 1 : -1 }];
  }
  if (depth >= 8) return [{ type: 'L', a: p[0], b: p[3] }];
  const [l, r] = split(p);
  return fitCubic(l, tol, depth + 1).concat(fitCubic(r, tol, depth + 1));
}
