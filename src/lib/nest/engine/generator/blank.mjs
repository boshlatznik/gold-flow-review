// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// A die line built from a description of the blank (owner, 20.10.2026: a photo of a box that is none of the styles
// must still give its die line, with every hole and slot - they are knives too). The vision model describes the
// unfolded blank as a grid of panels (columns and rows in mm), each panel a cell of the grid with its own corners
// (round / chamfer), insets, edge notches, holes and extra lines; this module draws the die from that description.
// The description is the job's only parameter (style 'photoBlank'), so the die can be saved and rebuilt from it.
//
// Rules: two cells that share an edge are folded along it (a crease) unless the description lists them as cut
// apart; every other edge is cut. Corner shapes, notches, holes and cut lines are knives; lines can also be
// creases, partial cuts or perforations. Sizes are the model's estimate from the photo: the screen says so.
import ClipperPkg from 'clipper-lib';

const C = ClipperPkg;
const K = 0.5523; // quarter ellipse as a cubic
const EPS = 0.01;
const LIMITS = { grid: 16, cells: 48, holes: 80, lines: 80, notches: 40, size: 2500 };
const CORNERS = ['tl', 'tr', 'br', 'bl'];
const SIDES = ['top', 'right', 'bottom', 'left'];
export const HOLE_SHAPES = ['slot', 'oval', 'circle', 'rect', 'roundrect'];
export const LINE_ROLES = ['cut', 'crease', 'partial', 'perf'];
export const NOTCH_SHAPES = ['v', 'rect', 'trap', 'round'];
export const CELL_KINDS = ['base', 'wall', 'lid', 'tuck', 'flap', 'ear', 'glue', 'rim', 'panel'];

// ---- the JSON schema the vision model fills (strict: every field required) ----
const num = (description) => ({ type: 'number', description });
const corner = { type: 'object', properties: { type: { type: 'string', enum: ['none', 'round', 'chamfer'] }, dx: num('mm along the top / bottom edge'), dy: num('mm along the left / right edge') }, required: ['type', 'dx', 'dy'], additionalProperties: false };
export const BLANK_SCHEMA = {
  type: 'object',
  description: 'The unfolded blank as a grid of panels, in mm, as seen from the photo (y down). Every knife counts: outline, holes, slots, slits, notches.',
  properties: {
    cols: { type: 'array', items: { type: 'number' }, description: 'column widths left to right, mm (each column edge is where panels meet: a crease or a cut)' },
    rows: { type: 'array', items: { type: 'number' }, description: 'row heights top to bottom, mm' },
    cells: {
      type: 'array',
      description: 'every panel and flap: one cell (or a span of cells) of the grid',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'short unique name, e.g. base, lid, tuck, wallFront, earFL' },
          kind: { type: 'string', enum: CELL_KINDS },
          col: { type: 'integer' }, row: { type: 'integer' }, colSpan: { type: 'integer' }, rowSpan: { type: 'integer' },
          inset: { type: 'object', description: 'mm the panel stops short of its grid cell on each side (a flap narrower than its column); 0 = fills it', properties: { left: num(''), right: num(''), top: num(''), bottom: num('') }, required: ['left', 'right', 'top', 'bottom'], additionalProperties: false },
          corners: { type: 'object', description: 'shape of each corner: round (quarter ellipse dx by dy) or chamfer (straight cut dx by dy); none = square', properties: { tl: corner, tr: corner, br: corner, bl: corner }, required: CORNERS, additionalProperties: false },
        },
        required: ['id', 'kind', 'col', 'row', 'colSpan', 'rowSpan', 'inset', 'corners'],
        additionalProperties: false,
      },
    },
    cutBetween: { type: 'array', description: 'pairs of neighbouring cells separated by a cut (not folded), e.g. an ear and the side wall next to it', items: { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } }, required: ['a', 'b'], additionalProperties: false } },
    holes: {
      type: 'array',
      description: 'every hole, slot, vent, handle or window (all are knives): centre in mm from the top-left corner of its cell',
      items: { type: 'object', properties: { cell: { type: 'string' }, shape: { type: 'string', enum: HOLE_SHAPES }, cx: num('mm from the cell\'s left edge'), cy: num('mm from the cell\'s top edge'), w: num('length, mm'), h: num('width, mm'), angle: num('degrees, clockwise from horizontal'), r: num('corner radius for roundrect, mm') }, required: ['cell', 'shape', 'cx', 'cy', 'w', 'h', 'angle', 'r'], additionalProperties: false },
    },
    lines: {
      type: 'array',
      description: 'other lines inside a cell: lock slits and tab cuts (cut), extra folds and diagonal gussets (crease), partial cuts, perforations; points in mm from the cell\'s top-left corner',
      items: { type: 'object', properties: { cell: { type: 'string' }, role: { type: 'string', enum: LINE_ROLES }, points: { type: 'array', items: { type: 'array', items: { type: 'number' } } } }, required: ['cell', 'role', 'points'], additionalProperties: false },
    },
    notches: {
      type: 'array',
      description: 'cut-outs on a cell\'s free edge (thumb notch, V notch, recess): centre "at" in mm from the edge\'s start (left end for top / bottom, top end for left / right)',
      items: { type: 'object', properties: { cell: { type: 'string' }, side: { type: 'string', enum: SIDES }, at: num(''), width: num(''), depth: num(''), shape: { type: 'string', enum: NOTCH_SHAPES } }, required: ['cell', 'side', 'at', 'width', 'depth', 'shape'], additionalProperties: false },
    },
  },
  required: ['cols', 'rows', 'cells', 'cutBetween', 'holes', 'lines', 'notches'],
  additionalProperties: false,
};

const fin = (v, d = 0) => (Number.isFinite(+v) ? +v : d);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r3 = (v) => Math.round(v * 1000) / 1000;

// ---- a die traced from the photo itself (owner, 26.10.2026) ----
// A box that is none of the styles, whose outline the photo's own pixels give (silhouette.mjs, outline-match.mjs): the
// outline and the holes as the photo shows them, in mm, and the folds - the model's, or the nearest style's, where they
// agree with the photo. description.trace = { outline: [[x, y]], holes: [[[x, y]]], creases: [[x1, y1, x2, y2]],
// partials, perfs and cuts (open polylines: a perforated curve, a lock tab's slit), from } takes the place of the grid; the job keeps it as its only parameter, like a described die.
const TRACE = { points: 3000, holes: 150, lines: 400 };
const pts = (a, max) => (Array.isArray(a) ? a : []).slice(0, max).filter((p) => Array.isArray(p) && Number.isFinite(+p[0]) && Number.isFinite(+p[1])).map((p) => [r3(+p[0]), r3(+p[1])]);
const segs = (a) => (Array.isArray(a) ? a : []).slice(0, TRACE.lines).filter((q) => Array.isArray(q) && q.length >= 4 && q.slice(0, 4).every((v) => Number.isFinite(+v))).map((q) => q.slice(0, 4).map((v) => r3(+v)));
export function normalizeTrace(t) {
  const outline = pts(t?.outline, TRACE.points);
  if (outline.length < 3) throw new Error('קו המתאר מהתמונה ריק');
  if (outline.some(([x, y]) => Math.abs(x) > LIMITS.size || Math.abs(y) > LIMITS.size)) throw new Error('קו המתאר מהתמונה גדול מדי');
  const holes = (Array.isArray(t.holes) ? t.holes : []).slice(0, TRACE.holes).map((h) => pts(h, 400)).filter((h) => h.length >= 3);
  // perforations and inner cuts (a lock tab's slit): open polylines
  const lines = (a) => (Array.isArray(a) ? a : []).slice(0, TRACE.lines).map((l) => pts(l, 400)).filter((l) => l.length >= 2);
  return { outline, holes, creases: segs(t.creases), partials: segs(t.partials), perfs: lines(t.perfs), cuts: lines(t.cuts), from: String(t.from || '').slice(0, 40) };
}

/** The model's description -> a checked, normalised one (throws a Hebrew message when it cannot make a die). */
export function normalizeBlank(d) {
  if (!d || typeof d !== 'object') throw new Error('אין תיאור של הפריסה');
  if (d.trace) return { trace: normalizeTrace(d.trace) };
  const sizes = (a, what) => {
    const v = (Array.isArray(a) ? a : []).map((x) => fin(x)).filter((x) => x > 0);
    if (!v.length || v.length > LIMITS.grid) throw new Error(`תיאור הפריסה: ${what} חסרות או רבות מדי`);
    if (v.some((x) => x > LIMITS.size)) throw new Error(`תיאור הפריסה: ${what} גדולות מדי`);
    return v.map(r3);
  };
  const cols = sizes(d.cols, 'עמודות'), rows = sizes(d.rows, 'שורות');
  const ids = new Set();
  const cells = (Array.isArray(d.cells) ? d.cells : []).slice(0, LIMITS.cells).map((c, i) => {
    let id = String(c?.id || `c${i + 1}`).trim().slice(0, 40) || `c${i + 1}`;
    while (ids.has(id)) id += '_';
    ids.add(id);
    const col = clamp(Math.round(fin(c.col)), 0, cols.length - 1), row = clamp(Math.round(fin(c.row)), 0, rows.length - 1);
    const colSpan = clamp(Math.round(fin(c.colSpan, 1)) || 1, 1, cols.length - col), rowSpan = clamp(Math.round(fin(c.rowSpan, 1)) || 1, 1, rows.length - row);
    const inset = Object.fromEntries(['left', 'right', 'top', 'bottom'].map((k) => [k, Math.max(0, r3(fin(c.inset?.[k])))]));
    const corners = Object.fromEntries(CORNERS.map((k) => {
      const q = c.corners?.[k] || {};
      const type = ['round', 'chamfer'].includes(q.type) ? q.type : 'none';
      const dx = Math.max(0, r3(fin(q.dx))), dy = Math.max(0, r3(fin(q.dy)));
      return [k, type !== 'none' && dx > EPS && dy > EPS ? { type, dx, dy } : { type: 'none', dx: 0, dy: 0 }];
    }));
    return { id, kind: CELL_KINDS.includes(c.kind) ? c.kind : 'panel', col, row, colSpan, rowSpan, inset, corners };
  });
  if (!cells.length) throw new Error('תיאור הפריסה: אין פאנלים');
  const has = (id) => ids.has(String(id));
  const cutBetween = (Array.isArray(d.cutBetween) ? d.cutBetween : []).filter((p) => p && has(p.a) && has(p.b)).map((p) => ({ a: String(p.a), b: String(p.b) }));
  const holes = (Array.isArray(d.holes) ? d.holes : []).slice(0, LIMITS.holes).filter((h) => h && has(h.cell) && fin(h.w) > 0 && (fin(h.h) > 0 || h.shape === 'circle')).map((h) => ({
    cell: String(h.cell), shape: HOLE_SHAPES.includes(h.shape) ? h.shape : 'oval',
    cx: r3(fin(h.cx)), cy: r3(fin(h.cy)), w: r3(fin(h.w)), h: r3(h.shape === 'circle' ? fin(h.w) : fin(h.h)), angle: r3(fin(h.angle)), r: Math.max(0, r3(fin(h.r))),
  }));
  const lines = (Array.isArray(d.lines) ? d.lines : []).slice(0, LIMITS.lines).filter((l) => l && has(l.cell) && Array.isArray(l.points)).map((l) => ({
    cell: String(l.cell), role: LINE_ROLES.includes(l.role) ? l.role : 'cut',
    points: l.points.filter((p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(+p[0]) && Number.isFinite(+p[1])).map((p) => [r3(+p[0]), r3(+p[1])]),
  })).filter((l) => l.points.length >= 2);
  const notches = (Array.isArray(d.notches) ? d.notches : []).slice(0, LIMITS.notches).filter((n) => n && has(n.cell) && SIDES.includes(n.side) && fin(n.width) > 0 && fin(n.depth) > 0).map((n) => ({
    cell: String(n.cell), side: n.side, at: r3(fin(n.at)), width: r3(fin(n.width)), depth: r3(fin(n.depth)), shape: NOTCH_SHAPES.includes(n.shape) ? n.shape : 'v',
  }));
  // two cells on the same grid square cannot both be there
  const taken = new Map();
  for (const c of cells) for (let i = c.col; i < c.col + c.colSpan; i++) for (let j = c.row; j < c.row + c.rowSpan; j++) {
    const k = `${i},${j}`;
    if (taken.has(k)) throw new Error(`תיאור הפריסה: ${c.id} ו-${taken.get(k)} באותו מקום`);
    taken.set(k, c.id);
  }
  return { cols, rows, cells, cutBetween, holes, lines, notches };
}

// ---- geometry ----
function cellRect(desc, c) {
  const at = (sz, i) => sz.slice(0, i).reduce((s, v) => s + v, 0);
  const x0 = at(desc.cols, c.col) + c.inset.left, x1 = at(desc.cols, c.col + c.colSpan) - c.inset.right;
  const y0 = at(desc.rows, c.row) + c.inset.top, y1 = at(desc.rows, c.row + c.rowSpan) - c.inset.bottom;
  if (x1 - x0 < 1 || y1 - y0 < 1) throw new Error(`תיאור הפריסה: ${c.id} קטן מדי אחרי ההיסט`);
  // corners never take more than the edge they sit on
  const k = { ...c.corners };
  const fit = (a, b, len, axis) => { const s = k[a][axis] + k[b][axis]; if (s > len) { const f = len / s; k[a] = { ...k[a], [axis]: k[a][axis] * f }; k[b] = { ...k[b], [axis]: k[b][axis] * f }; } };
  fit('tl', 'tr', x1 - x0, 'dx'); fit('bl', 'br', x1 - x0, 'dx'); fit('tl', 'bl', y1 - y0, 'dy'); fit('tr', 'br', y1 - y0, 'dy');
  return { x0, x1, y0, y1, k };
}

// the four straight sides of a cell between its corners: { side, fixed, a, b } (a < b along the side)
function sidesOf(r) {
  const { x0, x1, y0, y1, k } = r;
  return [
    { side: 'top', axis: 'x', fixed: y0, a: x0 + k.tl.dx, b: x1 - k.tr.dx },
    { side: 'right', axis: 'y', fixed: x1, a: y0 + k.tr.dy, b: y1 - k.br.dy },
    { side: 'bottom', axis: 'x', fixed: y1, a: x0 + k.bl.dx, b: x1 - k.br.dx },
    { side: 'left', axis: 'y', fixed: x0, a: y0 + k.tl.dy, b: y1 - k.bl.dy },
  ];
}
const pt = (s, t) => (s.axis === 'x' ? [t, s.fixed] : [s.fixed, t]);

// a corner curve or chamfer from the end of one side to the start of the next (clockwise), as path commands
function cornerCmds(r, name) {
  const { x0, x1, y0, y1, k } = r, q = k[name];
  if (q.type === 'none') return null;
  const P = {
    tr: { a: [x1 - q.dx, y0], b: [x1, y0 + q.dy], c1: [x1 - q.dx + K * q.dx, y0], c2: [x1, y0 + q.dy - K * q.dy] },
    br: { a: [x1, y1 - q.dy], b: [x1 - q.dx, y1], c1: [x1, y1 - q.dy + K * q.dy], c2: [x1 - q.dx + K * q.dx, y1] },
    bl: { a: [x0 + q.dx, y1], b: [x0, y1 - q.dy], c1: [x0 + q.dx - K * q.dx, y1], c2: [x0, y1 - q.dy + K * q.dy] },
    tl: { a: [x0, y0 + q.dy], b: [x0 + q.dx, y0], c1: [x0, y0 + q.dy - K * q.dy], c2: [x0 + q.dx - K * q.dx, y0] },
  }[name];
  return q.type === 'round' ? [['M', ...P.a], ['C', ...P.c1, ...P.c2, ...P.b]] : [['M', ...P.a], ['L', ...P.b]];
}

// a notch on a side, from t0 to t1 along it, cut `depth` into the cell
function notchPoints(s, n, r) {
  const inward = { top: [0, 1], bottom: [0, -1], left: [1, 0], right: [-1, 0] }[s.side];
  const origin = s.axis === 'x' ? r.x0 : r.y0;
  const c = origin + n.at, t0 = c - n.width / 2, t1 = c + n.width / 2, d = n.depth;
  const at = (t, dd) => { const [x, y] = pt(s, t); return [x + inward[0] * dd, y + inward[1] * dd]; };
  if (n.shape === 'rect') return { t0, t1, pts: [at(t0, 0), at(t0, d), at(t1, d), at(t1, 0)] };
  if (n.shape === 'trap') { const e = Math.min(d, n.width / 4); return { t0, t1, pts: [at(t0, 0), at(t0 + e, d), at(t1 - e, d), at(t1, 0)] }; }
  if (n.shape === 'round') { const pts = []; for (let i = 0; i <= 16; i++) { const a = (Math.PI * i) / 16; pts.push(at(c - (n.width / 2) * Math.cos(a), d * Math.sin(a))); } return { t0, t1, pts }; }
  return { t0, t1, pts: [at(t0, 0), at(c, d), at(t1, 0)] };
}

// a hole as closed path commands (centre cx, cy in die coordinates)
export function holeCmds(h, cx, cy) {
  const th = (h.angle * Math.PI) / 180, cs = Math.cos(th), sn = Math.sin(th);
  const tr = ([x, y]) => [cx + x * cs - y * sn, cy + x * sn + y * cs];
  const w = h.w / 2, hh = h.h / 2;
  const ellipse = (rx, ry, ox = 0) => {
    const q = [[rx, 0, rx, K * ry, K * rx, ry, 0, ry], [0, ry, -K * rx, ry, -rx, K * ry, -rx, 0], [-rx, 0, -rx, -K * ry, -K * rx, -ry, 0, -ry], [0, -ry, K * rx, -ry, rx, -K * ry, rx, 0]];
    return q.map((s) => s.map((v, i) => (i % 2 ? v : v + ox)));
  };
  const cmds = [];
  const curve = (s) => cmds.push(['C', ...tr([s[2], s[3]]), ...tr([s[4], s[5]]), ...tr([s[6], s[7]])]);
  if (h.shape === 'oval' || h.shape === 'circle') {
    const q = ellipse(w, h.shape === 'circle' ? w : hh);
    cmds.push(['M', ...tr([q[0][0], q[0][1]])]); q.forEach(curve); cmds.push(['Z']);
    return cmds;
  }
  if (h.shape === 'rect') {
    const p = [[-w, -hh], [w, -hh], [w, hh], [-w, hh]].map(tr);
    return [['M', ...p[0]], ...p.slice(1).map((q) => ['L', ...q]), ['L', ...p[0]], ['Z']];
  }
  // slot (stadium) and rounded rectangle: straight sides and quarter arcs
  const rr = h.shape === 'slot' ? Math.min(w, hh) : Math.min(h.r || 0, w, hh);
  const ax = w - rr, ay = hh - rr;
  const arc = (cx0, cy0, a0) => { // quarter circle centred (cx0, cy0) from angle a0 (deg) clockwise 90
    const p = (a) => [cx0 + rr * Math.cos((a * Math.PI) / 180), cy0 + rr * Math.sin((a * Math.PI) / 180)];
    const s = p(a0), e = p(a0 + 90), t = (deg) => [-Math.sin((deg * Math.PI) / 180), Math.cos((deg * Math.PI) / 180)];
    const t0 = t(a0), t1 = t(a0 + 90);
    return ['C', ...tr([s[0] + K * rr * t0[0], s[1] + K * rr * t0[1]]), ...tr([e[0] - K * rr * t1[0], e[1] - K * rr * t1[1]]), ...tr(e)];
  };
  cmds.push(['M', ...tr([-ax, -hh])], ['L', ...tr([ax, -hh])]);
  if (rr > EPS) cmds.push(arc(ax, -ay, -90));
  cmds.push(['L', ...tr([w, ay])]);
  if (rr > EPS) cmds.push(arc(ax, ay, 0));
  cmds.push(['L', ...tr([-ax, hh])]);
  if (rr > EPS) cmds.push(arc(-ax, ay, 90));
  cmds.push(['L', ...tr([-w, -ay])]);
  if (rr > EPS) cmds.push(arc(-ax, -ay, 180));
  cmds.push(['Z']);
  return cmds;
}

// sample a corner curve for the nesting outline
const sampleCorner = (cmds) => {
  if (!cmds) return [];
  const [, x0, y0] = cmds[0], c = cmds[1];
  if (c[0] === 'L') return [[x0, y0], [c[1], c[2]]];
  const out = [];
  for (let i = 0; i <= 8; i++) {
    const t = i / 8, u = 1 - t;
    out.push([u * u * u * x0 + 3 * u * u * t * c[1] + 3 * u * t * t * c[3] + t * t * t * c[5], u * u * u * y0 + 3 * u * u * t * c[2] + 3 * u * t * t * c[4] + t * t * t * c[6]]);
  }
  return out;
};

/**
 * Description -> { outer: { cmds: [], poly }, cuts, creases, others, dims, warnings, resolved }: the shape the
 * generator's styles return. The outline polygon (for nesting) is the union of the panels.
 */
export function buildBlank(raw) {
  const desc = normalizeBlank(raw);
  if (desc.trace) return buildTrace(desc.trace);
  const warnings = [];
  const rects = new Map(desc.cells.map((c) => [c.id, cellRect(desc, c)]));
  const cutPair = new Set(desc.cutBetween.flatMap(({ a, b }) => [`${a}|${b}`, `${b}|${a}`]));
  const notchesOf = (id, side) => desc.notches.filter((n) => n.cell === id && n.side === side);
  const cuts = [], creases = [], others = [];
  const seg = (a, b) => cuts.push([['M', ...a], ['L', ...b]]);

  // shared stretches between facing sides of two cells
  const sides = desc.cells.flatMap((c) => sidesOf(rects.get(c.id)).map((s) => ({ ...s, id: c.id })));
  const OPP = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
  const shared = new Map(sides.map((s) => [s, []]));
  for (const s of sides) for (const o of sides) {
    if (o.id === s.id || OPP[s.side] !== o.side || Math.abs(s.fixed - o.fixed) > EPS) continue;
    const a = Math.max(s.a, o.a), b = Math.min(s.b, o.b);
    if (b - a > 0.1) shared.get(s).push({ a, b, other: o.id });
  }
  const drawn = new Set();
  for (const s of sides) {
    const r = rects.get(s.id);
    // free stretches: the side minus the shared ones; notches cut into the free stretches
    let free = [[s.a, s.b]];
    for (const sh of shared.get(s)) {
      free = free.flatMap(([a, b]) => (sh.b <= a || sh.a >= b ? [[a, b]] : [[a, Math.max(a, sh.a)], [Math.min(b, sh.b), b]].filter(([p, q]) => q - p > EPS)));
      const key = [s.id, sh.other].sort().join('|') + `@${s.axis}${r3(s.fixed)}:${r3(sh.a)}`;
      if (drawn.has(key)) continue;
      drawn.add(key);
      const [p, q] = [pt(s, sh.a), pt(s, sh.b)];
      if (cutPair.has(`${s.id}|${sh.other}`)) seg(p, q); else creases.push([...p, ...q]);
    }
    for (const n of notchesOf(s.id, s.side)) {
      const { t0, t1, pts } = notchPoints(s, n, r);
      if (!free.some(([a, b]) => t0 >= a - EPS && t1 <= b + EPS)) { warnings.push(`חריץ ב-${s.id} לא על קצה חופשי: לא צויר`); continue; }
      free = free.flatMap(([a, b]) => (t1 <= a || t0 >= b ? [[a, b]] : [[a, t0], [t1, b]].filter(([p, q]) => q - p > EPS)));
      cuts.push([['M', ...pts[0]], ...pts.slice(1).map((p) => ['L', ...p])]);
    }
    for (const [a, b] of free) seg(pt(s, a), pt(s, b));
  }
  for (const c of desc.cells) for (const k of CORNERS) { const cmd = cornerCmds(rects.get(c.id), k); if (cmd) cuts.push(cmd); }

  // holes and lines, placed in their cells
  for (const h of desc.holes) {
    const r = rects.get(h.cell);
    const cx = r.x0 + h.cx, cy = r.y0 + h.cy;
    if (cx < r.x0 - EPS || cx > r.x1 + EPS || cy < r.y0 - EPS || cy > r.y1 + EPS) warnings.push(`חור ב-${h.cell} מחוץ לפאנל`);
    cuts.push(holeCmds(h, cx, cy));
  }
  for (const l of desc.lines) {
    const r = rects.get(l.cell);
    const p = l.points.map(([x, y]) => [r.x0 + x, r.y0 + y]);
    if (l.role === 'cut') { cuts.push([['M', ...p[0]], ...p.slice(1).map((q) => ['L', ...q])]); continue; }
    for (let i = 0; i + 1 < p.length; i++) {
      if (l.role === 'crease') creases.push([...p[i], ...p[i + 1]]);
      else others.push({ role: l.role, line: [...p[i], ...p[i + 1]] });
    }
  }

  // outline for nesting: the union of the panels (corners and notches included)
  const S = 1000;
  const polys = desc.cells.map((c) => {
    const r = rects.get(c.id);
    const ring = [];
    sidesOf(r).forEach((s, i) => {
      const ns = notchesOf(c.id, s.side).map((n) => notchPoints(s, n, r)).sort((a, b) => a.t0 - b.t0);
      const rev = s.side === 'bottom' || s.side === 'left'; // walk clockwise
      const list = rev ? ns.slice().reverse() : ns;
      ring.push(pt(s, rev ? s.b : s.a));
      for (const n of list) ring.push(...(rev ? n.pts.slice().reverse() : n.pts));
      ring.push(pt(s, rev ? s.a : s.b));
      ring.push(...sampleCorner(cornerCmds(r, CORNERS[(i + 1) % 4])));
    });
    return ring.map(([x, y]) => ({ X: Math.round(x * S), Y: Math.round(y * S) }));
  });
  const cl = new C.Clipper();
  cl.AddPaths(polys, C.PolyType.ptSubject, true);
  const out = new C.Paths();
  cl.Execute(C.ClipType.ctUnion, out, C.PolyFillType.pftNonZero, C.PolyFillType.pftNonZero);
  if (!out.length) throw new Error('תיאור הפריסה: לא נוצר קו מתאר');
  const outer = out.reduce((a, b) => (Math.abs(C.Clipper.Area(b)) > Math.abs(C.Clipper.Area(a)) ? b : a));
  if (out.filter((p) => C.Clipper.Area(p) > 0).length > 1) warnings.push('חלק מהפאנלים לא מחוברים לשאר: נלקח החלק הגדול');
  const poly = C.Clipper.CleanPolygon(outer, 0.01 * S).map((p) => [p.X / S, p.Y / S]);

  const W = desc.cols.reduce((s, v) => s + v, 0), H = desc.rows.reduce((s, v) => s + v, 0);
  return {
    outer: { cmds: [], poly }, cuts, creases, others, creasePaths: [], warnings,
    dims: [
      { key: 'size', label: 'פריסה', value: `${r3(W)} × ${r3(H)}` },
      { key: 'cols', label: 'עמודות', value: desc.cols.join(' / ') },
      { key: 'rows', label: 'שורות', value: desc.rows.join(' / ') },
      { key: 'holes', label: 'חורים וחריצים', value: desc.holes.length },
    ],
    resolved: { description: desc },
  };
}

// the traced die: the outline and the holes are knives, the folds creases (partial cuts as partial cuts)
function buildTrace(t) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of t.outline) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const ring = (P) => [['M', ...P[0]], ...P.slice(1).map((p) => ['L', ...p]), ['L', ...P[0]], ['Z']];
  return {
    outer: { cmds: [], poly: t.outline }, cuts: [ring(t.outline), ...t.holes.map(ring), ...t.cuts.map((P) => [['M', ...P[0]], ...P.slice(1).map((p) => ['L', ...p])])],
    creases: t.creases, creasePaths: [],
    others: [...t.partials.map((line) => ({ role: 'partial', line })), ...t.perfs.flatMap((P) => P.slice(1).map((p, i) => ({ role: 'perf', line: [...P[i], ...p] })))], warnings: t.creases.length ? [] : ['קווי הקיפול לא זוהו: רק קו החיתוך והחורים מהתמונה'],
    dims: [
      { key: 'size', label: 'פריסה', value: `${r3(x1 - x0)} × ${r3(y1 - y0)}` },
      { key: 'holes', label: 'חורים וחריצים', value: t.holes.length },
      { key: 'from', label: 'מקור', value: t.from ? `קו המתאר מהתמונה, הקיפולים לפי ${t.from}` : 'קו המתאר מהתמונה' },
    ],
    resolved: { description: { trace: t } },
  };
}

/** a short name for the job: PHOTO_<width>x<height> */
export const blankName = (desc) => {
  const d = normalizeBlank(desc);
  const n = (v) => String(Math.round(v));
  if (d.trace) { const xs = d.trace.outline.map((p) => p[0]), ys = d.trace.outline.map((p) => p[1]); return `PHOTO_${n(Math.max(...xs) - Math.min(...xs))}x${n(Math.max(...ys) - Math.min(...ys))}`; }
  return `PHOTO_${n(d.cols.reduce((s, v) => s + v, 0))}x${n(d.rows.reduce((s, v) => s + v, 0))}`;
};
