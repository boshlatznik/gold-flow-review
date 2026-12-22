// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Writes the imposed sheet as a vector PDF:
//   layer "Graphics"  - the source page placed once per unit, clipped to the die outline + bleed
//   one layer + spot color per die rule type (CutContour, Crease, ReverseCrease, Perforation,
//   PartialCut); shared common-cut edges merged so no rule is doubled
//   layer "Marks"     - sheet edge, gripper / anti-gripper, registration marks, job slug
import ClipperPkg from 'clipper-lib';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { mul, apply, transformPath, PT_PER_MM } from './geom.mjs';
import { ROLES, ROLE_IDS } from './rules.mjs';

const C = ClipperPkg;
const f = (n) => (Math.round(n * 1000) / 1000).toString();

// pages: the source's parsed pages (each unit's artwork comes from the page it was found on); default [parsed]
export async function writeSheetPdf({ srcBytes, parsed, pages, roles, types, layout, opts }) {
  const { sheetW, sheetH } = opts;
  const Wpt = sheetW * PT_PER_MM, Hpt = sheetH * PT_PER_MM;
  const mmToPt = [PT_PER_MM, 0, 0, -PT_PER_MM, 0, Hpt]; // sheet mm (y down) -> sheet pt
  const P = ([x, y]) => apply(mmToPt, x, y);

  const doc = await PDFDocument.create();
  doc.setTitle(opts.title || 'GOLD-NEST layout');
  doc.setCreator('GOLD-NEST');
  const page = doc.addPage([Wpt, Hpt]);
  const ctx = doc.context;
  const font = await doc.embedFont(StandardFonts.Helvetica);

  // ---- resources: spot colors, overprint, layers, source page form ----
  const sep = (name, cmyk) => ctx.obj([
    PDFName.of('Separation'), PDFName.of(name), PDFName.of('DeviceCMYK'),
    ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: cmyk, N: 1 }),
  ]);
  const csDict = {};
  for (const r of ROLE_IDS) csDict['CS_' + r] = sep(ROLES[r].spot, ROLES[r].cmyk);
  const colorSpaces = ctx.obj({
    ...csDict,
    CSReg: ctx.obj([PDFName.of('Separation'), PDFName.of('All'), PDFName.of('DeviceCMYK'),
      ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [1, 1, 1, 1], N: 1 })]),
  });
  const gsOP = ctx.obj({ Type: 'ExtGState', OP: true, op: true, OPM: 1 });

  const layerNames = { graphics: 'Graphics', ...Object.fromEntries(ROLE_IDS.map((r) => [r, ROLES[r].layer])), marks: 'Marks' };
  const ocgRefs = {};
  for (const [k, name] of Object.entries(layerNames)) {
    ocgRefs[k] = ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of(name) }));
  }
  const allOcgs = ctx.obj(Object.values(ocgRefs));
  doc.catalog.set(PDFName.of('OCProperties'), ctx.obj({
    OCGs: allOcgs,
    D: ctx.obj({ Order: ctx.obj(Object.values(ocgRefs)), ON: ctx.obj(Object.values(ocgRefs)) }),
  }));

  // source pages as form XObjects, one per page that placed units come from
  const xobjects = {};
  const forms = new Map(); // page number -> { name, toMm }
  const pageOf = new Map(types.map((t) => [t.type, t.page || 1]));
  if (opts.includeGraphics && srcBytes) {
    const src = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
    const list = pages && pages.length ? pages : [parsed];
    for (const n of new Set(layout.placements.map((pl) => pageOf.get(pl.type) || 1))) {
      const pg = list.find((p) => (p.page.number || 1) === n) || list[0];
      const [vx0, vy0, vx1, vy1] = pg.page.view;
      const form = await doc.embedPage(src.getPage(n - 1), { left: vx0, bottom: vy0, right: vx1, top: vy1 }, [1, 0, 0, 1, 0, 0]);
      xobjects['Src' + n] = form.ref;
      forms.set(n, { name: 'Src' + n, toMm: pg.page.toMm });
    }
  }

  const resources = ctx.obj({
    ColorSpace: colorSpaces,
    ExtGState: ctx.obj({ GSOP: gsOP }),
    Font: ctx.obj({ F1: font.ref }),
    XObject: ctx.obj(xobjects),
    Properties: ctx.obj(Object.fromEntries(Object.keys(layerNames).map((k) => ['OC_' + k, ocgRefs[k]]))),
  });
  page.node.set(PDFName.of('Resources'), resources);

  const ops = [];

  // ---- graphics ----
  if (forms.size) {
    ops.push('/OC /OC_graphics BDC');
    const bx = Math.max(0, opts.bleedX ?? opts.bleed ?? 0), by = Math.max(0, opts.bleedY ?? opts.bleed ?? 0);
    for (const pl of layout.placements) {
      const form = forms.get(pageOf.get(pl.type) || 1);
      const clip = grow(pl.outline, bx, by);
      ops.push('q');
      for (const ring of clip) {
        ring.forEach((pt, i) => { const [x, y] = P(pt); ops.push(`${f(x)} ${f(y)} ${i ? 'l' : 'm'}`); });
        ops.push('h');
      }
      ops.push('W n');
      const m = mul(mul(form.toMm, pl.matrix), mmToPt);
      ops.push(`${m.map(f).join(' ')} cm /${form.name} Do Q`);
    }
    ops.push('EMC');
  }

  // ---- die lines: one layer + spot per rule type; perforations drawn with their tooth pattern ----
  const lw = (opts.dieLineWidthPt ?? 0.5);
  const rules = opts.rules || {};
  const geo = collectDieGeometry(types, layout);
  for (const role of ROLE_IDS) {
    const { lines, curves } = geo[role];
    if (!lines.length && !curves.length) continue;
    const dash = role === 'perf' && rules.perf && rules.perf.dash ? `[${rules.perf.dash.map((v) => f(v * PT_PER_MM)).join(' ')}] 0 d` : '';
    ops.push(`/OC /OC_${role} BDC q /GSOP gs /CS_${role} CS 1 SCN ${f(lw)} w 0 J 1 j ${dash}`);
    for (const [x1, y1, x2, y2] of lines) {
      const a = P([x1, y1]), b = P([x2, y2]);
      ops.push(`${f(a[0])} ${f(a[1])} m ${f(b[0])} ${f(b[1])} l S`);
    }
    for (const c of curves) {
      const a = P([c[0], c[1]]), b1 = P([c[2], c[3]]), b2 = P([c[4], c[5]]), b3 = P([c[6], c[7]]);
      ops.push(`${f(a[0])} ${f(a[1])} m ${[...b1, ...b2, ...b3].map(f).join(' ')} c S`);
    }
    ops.push('Q EMC');
  }

  // ---- marks ----
  ops.push('/OC /OC_marks BDC q /CSReg CS /CSReg cs 1 SCN 1 scn 0.25 w');
  ops.push(`0 0 ${f(Wpt)} ${f(Hpt)} re S`);
  const mg = { top: 10, right: 10, bottom: 10, left: 10, ...(opts.margins || {}) };
  const regMark = (cx, cy, r) => {
    const [x, y] = P([cx, cy]), R = r * PT_PER_MM;
    ops.push(`${f(x - R * 1.6)} ${f(y)} m ${f(x + R * 1.6)} ${f(y)} l S ${f(x)} ${f(y - R * 1.6)} m ${f(x)} ${f(y + R * 1.6)} l S`);
    const k = 0.5523 * R;
    ops.push(`${f(x + R)} ${f(y)} m ${f(x + R)} ${f(y + k)} ${f(x + k)} ${f(y + R)} ${f(x)} ${f(y + R)} c ${f(x - k)} ${f(y + R)} ${f(x - R)} ${f(y + k)} ${f(x - R)} ${f(y)} c ${f(x - R)} ${f(y - k)} ${f(x - k)} ${f(y - R)} ${f(x)} ${f(y - R)} c ${f(x + k)} ${f(y - R)} ${f(x + R)} ${f(y - k)} ${f(x + R)} ${f(y)} c S`);
  };
  if (mg.top >= 6) regMark(sheetW / 2, mg.top / 2, 2);
  if (mg.bottom >= 6) regMark(sheetW / 2, sheetH - mg.bottom / 2, 2);
  if (mg.left >= 6) regMark(mg.left / 2, sheetH / 2, 2);
  if (mg.right >= 6) regMark(sheetW - mg.right / 2, sheetH / 2, 2);
  // gripper and anti-gripper (tail) edges
  const g = opts.gripper || 'bottom';
  const tail = { bottom: 'top', top: 'bottom', left: 'right', right: 'left' }[g];
  const txt = (s, x, y, size, angle = 0) => {
    const [px, py] = P([x, y]);
    const r = (angle * Math.PI) / 180, c = Math.cos(r), sn = Math.sin(r);
    ops.push(`BT /F1 ${f(size)} Tf ${f(c)} ${f(sn)} ${f(-sn)} ${f(c)} ${f(px)} ${f(py)} Tm (${pdfEsc(s)}) Tj ET`);
  };
  const edgeLabel = (edge, label, along) => {
    const d = mg[edge];
    if (d < 4) return;
    if (edge === 'bottom') txt(label, sheetW * along, sheetH - d / 2 + 1, 6);
    if (edge === 'top') txt(label, sheetW * along, d / 2 + 1, 6);
    if (edge === 'left') txt(label, d / 2 + 1, sheetH * (1 - along), 6, 90);
    if (edge === 'right') txt(label, sheetW - d / 2 - 1, sheetH * along, 6, -90);
  };
  edgeLabel(g, `GRIPPER ${mg[g]}mm`, 0.2);
  edgeLabel(tail, `ANTI-GRIPPER ${mg[tail]}mm`, 0.2);
  // job slug on the anti-gripper edge
  const slugEdge = tail;
  const slug = opts.slug || '';
  const sm = mg[slugEdge];
  if (slug && sm >= 4) {
    if (slugEdge === 'top') txt(slug, sheetW * 0.55, sm / 2 + 1, 6);
    if (slugEdge === 'bottom') txt(slug, sheetW * 0.55, sheetH - sm / 2 + 1, 6);
    if (slugEdge === 'left') txt(slug, sm / 2 + 1, sheetH * 0.45, 6, 90);
    if (slugEdge === 'right') txt(slug, sheetW - sm / 2 - 1, sheetH * 0.55, 6, -90);
  }
  ops.push('Q EMC');

  const stream = ctx.flateStream(ops.join('\n'));
  page.node.set(PDFName.of('Contents'), ctx.register(stream));
  return await doc.save();
}

function pdfEsc(s) {
  return String(s).replace(/[\\()]/g, (m) => '\\' + m).replace(/[^\x20-\x7e]/g, '?');
}

// Grows an outline by dx horizontally and dy vertically (equal values: round offset).
function grow(poly, dx, dy = dx) {
  if (!dx && !dy) return [poly];
  const S = 100;
  const path = poly.map(([x, y]) => ({ X: Math.round(x * S), Y: Math.round(y * S) }));
  if (dx === dy) {
    const co = new C.ClipperOffset(2, 0.02 * S);
    co.AddPath(path, C.JoinType.jtRound, C.EndType.etClosedPolygon);
    const out = new C.Paths();
    co.Execute(out, dx * S);
    return out.map((r) => r.map((p) => [p.X / S, p.Y / S]));
  }
  const pat = [{ X: -dx * S, Y: -dy * S }, { X: dx * S, Y: -dy * S }, { X: dx * S, Y: dy * S }, { X: -dx * S, Y: dy * S }];
  const sum = C.Clipper.MinkowskiSum(pat, path, true);
  const c = new C.Clipper();
  c.AddPaths([...sum, C.Clipper.Orientation(path) ? path : path.slice().reverse()], C.PolyType.ptSubject, true);
  const out = new C.Paths();
  c.Execute(C.ClipType.ctUnion, out, C.PolyFillType.pftNonZero, C.PolyFillType.pftNonZero);
  return out.map((r) => r.map((p) => [p.X / S, p.Y / S]));
}

// All placed die geometry per rule type, in sheet mm: merged straight lines + cubic curves.
export function collectDieGeometry(types, layout) {
  const typeById = new Map(types.map((t) => [t.type, t]));
  const out = {};
  for (const role of ROLE_IDS) {
    const lines = [], curves = [];
    for (const pl of layout.placements) {
      for (const g of typeById.get(pl.type).geom) {
        if (g.role === role) splitPath(transformPath(g.cmds, pl.matrix), lines, curves);
      }
    }
    out[role] = { lines: mergeLines(lines, 0.03), curves };
  }
  return out;
}

// Splits path commands into straight segments and single cubic curves (absolute mm).
export function splitPath(cmds, lines, curves) {
  let cx = 0, cy = 0, sx = 0, sy = 0;
  for (const c of cmds) {
    if (c[0] === 'M') { cx = sx = c[1]; cy = sy = c[2]; }
    else if (c[0] === 'L') { lines.push([cx, cy, c[1], c[2]]); cx = c[1]; cy = c[2]; }
    else if (c[0] === 'C') {
      // a "curve" whose control points are on the chord is a straight line (common in CAD exports)
      const straight = distToLine(c[1], c[2], cx, cy, c[5], c[6]) < 0.01 && distToLine(c[3], c[4], cx, cy, c[5], c[6]) < 0.01;
      if (straight) lines.push([cx, cy, c[5], c[6]]); else curves.push([cx, cy, c[1], c[2], c[3], c[4], c[5], c[6]]);
      cx = c[5]; cy = c[6];
    } else if (c[0] === 'Z') {
      if (Math.hypot(cx - sx, cy - sy) > 1e-6) lines.push([cx, cy, sx, sy]);
      cx = sx; cy = sy;
    }
  }
}

function distToLine(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy);
  if (L < 1e-9) return Math.hypot(px - x1, py - y1);
  return Math.abs((px - x1) * dy - (py - y1) * dx) / L;
}

// Merges collinear overlapping segments so shared (common-cut) edges are drawn once.
export function mergeLines(segs, tol) {
  const groups = new Map();
  for (const s of segs) {
    let [x1, y1, x2, y2] = s;
    const L = Math.hypot(x2 - x1, y2 - y1);
    if (L < 1e-6) continue;
    let ux = (x2 - x1) / L, uy = (y2 - y1) / L;
    if (ux < -1e-9 || (Math.abs(ux) < 1e-9 && uy < 0)) { ux = -ux; uy = -uy; }
    const ang = Math.round(Math.atan2(uy, ux) * 2000); // ~0.03° buckets
    const off = Math.round((x1 * -uy + y1 * ux) / tol); // signed distance of the line from origin
    const k = ang + ':' + off;
    let g = groups.get(k);
    if (!g) groups.set(k, (g = { ux, uy, n: [-uy, ux], d: (x1 * -uy + y1 * ux), iv: [] }));
    const t1 = x1 * ux + y1 * uy, t2 = x2 * ux + y2 * uy;
    g.iv.push([Math.min(t1, t2), Math.max(t1, t2)]);
  }
  const out = [];
  for (const g of groups.values()) {
    g.iv.sort((a, b) => a[0] - b[0]);
    let cur = null;
    const emit = ([a, b]) => out.push([
      g.ux * a + g.n[0] * g.d, g.uy * a + g.n[1] * g.d,
      g.ux * b + g.n[0] * g.d, g.uy * b + g.n[1] * g.d,
    ]);
    for (const iv of g.iv) {
      if (cur && iv[0] <= cur[1] + tol) cur[1] = Math.max(cur[1], iv[1]);
      else { if (cur) emit(cur); cur = iv.slice(); }
    }
    if (cur) emit(cur);
  }
  return out;
}
