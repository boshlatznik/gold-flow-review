// node tools/generator-check.mjs [outDir] : generates every box style at several sizes and checks
// the die numerically, measured back from the output geometry (not from the generator's own numbers):
//   - crease-to-crease distances = inside size + allowance (panel widths, body height, lid depth, mailer walls)
//   - the cut outline is one simple polygon; every crease ends on the cut line or on another crease
//   - crash-lock glue creases run at 45°
// Then nests one size per style on 700x1000 and writes PDF + CF2 (+ CF2 checks) to outDir.
import fs from 'node:fs';
import path from 'node:path';
import ClipperPkg from 'clipper-lib';
import { generateUnit, generateJob, jobName } from '../../src/lib/nest/engine/generator/index.mjs';
import { runLayout } from '../../src/lib/nest/engine/pipeline.mjs';
import { nestCount } from '../../src/lib/nest/engine/parallel.mjs';
import { polygonArea } from '../../src/lib/nest/engine/geom.mjs';
import { flatten } from '../../src/lib/nest/engine/geom.mjs';
import { splitPath, mergeLines } from '../../src/lib/nest/engine/output.mjs';

const C = ClipperPkg;
const outDir = process.argv[2] || null;
const TOL = 0.01;
let fails = 0;
const ok = (cond, msg) => { if (!cond) { fails++; console.log('  FAIL ' + msg); } return cond; };
const near = (a, b, tol = TOL) => Math.abs(a - b) <= tol;
const uniq = (vals) => vals.sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > 0.001);

const SIZES = {
  ste: [[80, 40, 120, 0.45], [55, 55, 55, 0.35], [150, 30, 200, 0.6]],
  rte: [[80, 40, 120, 0.45], [120, 80, 40, 0.5]],
  // glue-end cartons (family 17: DOT144104, DOT157134, F~b PF8041)
  sealEnd: [[109, 29, 154, 0.45], [89, 53, 172, 0.45], [140, 29, 160, 0.4]],
  crash: [[100, 60, 150, 0.5], [70, 70, 90, 0.45]],
  mailer: [[200, 150, 60, 1.5], [300, 220, 100, 3]],
  sleeve: [[80, 40, 120, 0.45], [180, 25, 60, 0.4]],
  tray: [[129, 129, 35, 0.5], [200, 120, 50, 0.5], [90, 60, 25, 0.4]],
  trayEars: [[190, 140, 40, 0.5], [250, 180, 60, 0.6], [120, 90, 30, 0.4]],
  pillow: [[156, 81.96, 0, 0.45], [120, 60, 0, 0.4], [220, 110, 0, 0.5]], // L = body length, W = panel
  // take-away trays from die makers' dies: the reference size first, then a different one
  bioShnitzel: [[230, 157.1, 40, 0.6], [260, 180, 50, 0.6], [200, 140, 35, 0.6]],
  bio3: [[221.375, 115.565, 75.042, 0.6], [180, 140, 60, 0.6]],
  bioPack: [[118.928, 118.759, 90.745, 0.6], [140, 100, 70, 0.6]],
  // the one BIO in the list: each die maker's size picks its own die, other sizes the closest
  bio: [[230, 157.1, 40, 0.6], [221.375, 115.565, 75.042, 0.6], [118.928, 118.759, 90.745, 0.6], [150, 150, 50, 0.6], [200, 120, 70, 0.6]],
  // BIO burger (variant 4, JobData DOT151893 drawn at 45°): checked separately below
  // corner-glued trays from the plant's dies (0.5 kg, 1.5 kg-size, 08.31); the second corners4 size has walls + rim
  // taller than half of W, so its 45° folds meet inside the wall
  corners4: [[159, 215, 82, 0.5], [289, 215, 85, 0.5], [220, 300, 60, 0.6]],
  corners6: [[200, 275, 63, 0.5], [150, 220, 50, 0.45]],
  // gusset-corner double-wall tray (JobData AKK156174, DOT140284): the reference size first
  gussetTray: [[315, 245, 50, 0.5], [380, 250, 50, 0.5], [311, 230, 84, 0.5]],
  // rolled double long walls (JobData AKK160468): the reference size first, then E-flute
  rolledTray: [[256, 162, 101.5, 0.5], [174, 162, 51, 0.5], [316, 239, 41, 1.6]],
  // hollow-wall tray (JobData DOT146219; LOCK with a wide rim): the reference size first
  hollowTray: [[363, 277, 30, 0.5], [254, 331, 64.5, 0.5]],
  // 1-2-3 snap-lock bottom with tuck top (JobData DOT152460): the reference size first
  snapLock: [[247, 184.25, 229, 0.5], [97, 97, 96, 0.5], [70, 70, 56, 0.45]],
  // ear box (JobData AKK160468 whole): the reference size first, then E-flute
  earBox: [[256, 162, 101.5, 0.5], [232.5, 189.6, 85.5, 0.5], [264, 193, 120, 1.6]],
  // tray with hinged lid and tuck (JobData AKK156106): the reference size first
  lidTray: [[279.3, 180, 55, 0.5], [245, 165, 50, 0.5], [200, 160, 40, 0.45]],
  // tort box from the die maker's CF2 (MY155167): the reference size first
  // the last one: the lid as long as its wall (METUKA, 25.10.2026)
  tort: [[130, 130, 70, 0.5], [180, 150, 90, 0.5], [100, 100, 60, 0.45], [90, 170, 90, 0.5]],
};

// each path as [x1, y1, x2, y2] from its first to its last point (straight creases: the crease itself)
function segs(u, role) {
  return u.geom.filter((g) => g.role === role).map((g) => { const e = g.cmds.at(-1); return [g.cmds[0][1], g.cmds[0][2], e.at(-2), e.at(-1), g.cmds.length === 2]; });
}
function distToSeg(px, py, [x1, y1, x2, y2]) {
  const vx = x2 - x1, vy = y2 - y1, L2 = vx * vx + vy * vy;
  const t = L2 ? Math.max(0, Math.min(1, ((px - x1) * vx + (py - y1) * vy) / L2)) : 0;
  return Math.hypot(x1 + vx * t - px, y1 + vy * t - py);
}

for (const [style, sizes] of Object.entries(SIZES)) {
  for (const [L, W, D, caliper] of sizes) {
    const p = { L, W, D, caliper };
    const u = generateUnit(style, p);
    const a = caliper;
    console.log(`${style} ${L}x${W}x${D} t${caliper}: blank ${u.bbox.w.toFixed(2)} x ${u.bbox.h.toFixed(2)} mm`);
    const cr = segs(u, 'crease');
    const V = cr.filter((s) => s[4] && near(s[0], s[2], 1e-6)), Hz = cr.filter((s) => s[4] && near(s[1], s[3], 1e-6));

    // outline: one simple polygon
    const pc = u.outline.map(([x, y]) => ({ X: Math.round(x * 1000), Y: Math.round(y * 1000) }));
    const simp = C.Clipper.SimplifyPolygon(pc, C.PolyFillType.pftNonZero);
    ok(simp.length === 1, `outline splits into ${simp.length} polygons (self-intersection)`);

    // crease ends: on the cut outline or on another crease
    const edges = u.outline.map((q, i) => [...q, ...u.outline[(i + 1) % u.outline.length]]);
    let dangling = 0;
    // dies from die makers' templates: measured on their own cut lines, where creases may stop up to 1 mm short
    const bioStyle = style.startsWith('bio') || ['tort', 'gussetTray', 'rolledTray', 'hollowTray', 'snapLock', 'earBox', 'lidTray'].includes(style);
    // corner-glued trays: creases also end on inner cuts (cut-crease lines, tuck relief slits)
    const ownCuts = bioStyle || style.startsWith('corners');
    const cutSegs = ownCuts ? u.geom.filter((g) => g.role === 'cut').flatMap((g) => flatten(g.cmds, 0.05)) : edges;
    const cutTol = bioStyle ? 1.0 : 0.05;
    for (const s of cr) for (const [x, y] of [[s[0], s[1]], [s[2], s[3]]]) {
      const onCut = cutSegs.some((e) => distToSeg(x, y, e) < cutTol);
      const onCrease = cr.some((o) => o !== s && distToSeg(x, y, o) < 0.01);
      if (!onCut && !onCrease) dangling++;
    }
    ok(dangling === 0, `${dangling} crease ends are not on a cut or crease`);

    if (style === 'gussetTray') {
      // blank = 2 x (15 tab + (D-1) + D) + L across, 2 x ((D-2) + D) + W along (tabs on the long sides only)
      ok(near(u.bbox.w, 2 * (15 + D - 1 + D) + L, 0.05) && near(u.bbox.h, 2 * (D - 2 + D) + W, 0.05), `gusset tray blank ${u.bbox.w.toFixed(2)}x${u.bbox.h.toFixed(2)}`);
    }
    if (style === 'bio') {
      const want = { '230x157.1x40': 1, '221.375x115.565x75.042': 2, '118.928x118.759x90.745': 3, '150x150x50': 1, '200x120x70': 2 }[`${L}x${W}x${D}`];
      ok(u.resolved.variant === want, `BIO ${L}x${W}x${D}: die ${u.resolved.variant}, expected ${want}`);
    }
    if (style === 'hollowTray') {
      // blank = L + 2 x (D + 0.5 + rim + inner + tab) across, W + 2 x (D + rim + inner + tab) along (rim 12, tab 11, inner D - 0.5)
      const add = (d) => 2 * (d + 12 + (D - 0.5) + 11);
      ok(near(u.bbox.w, L + add(D + 0.5) - 2 * 11.5 + 2 * 11.5, 0.05) && near(u.bbox.h, W + add(D), 0.05), `hollow tray blank ${u.bbox.w.toFixed(2)}x${u.bbox.h.toFixed(2)}`);
    } else if (['gussetTray', 'rolledTray', 'snapLock', 'earBox', 'lidTray', 'sealEnd'].includes(style)) {
      // checked above (blank sizes) or by compare-die; the generic tube checks do not apply
    } else if (style.startsWith('bio')) {
      // base L x W and the walls, between the long creases (crease to crease, as the die maker names them)
      // (axis-aligned within 0.1 mm: a template taken from a tilted drawing is turned to within a hair)
      const long = (s) => Math.hypot(s[2] - s[0], s[3] - s[1]) > 15;
      const xs = uniq(cr.filter((s) => long(s) && Math.abs(s[2] - s[0]) < 0.1).map((s) => (s[0] + s[2]) / 2));
      const ys = uniq(cr.filter((s) => long(s) && Math.abs(s[3] - s[1]) < 0.1).map((s) => (s[1] + s[3]) / 2));
      const gaps = (v) => v.slice(1).map((x, i) => x - v[i]);
      const T = 0.05; // the template's own precision (a die drawn tilted is turned to within a hair)
      ok(gaps(xs).some((g) => near(g, W, T)), `base W ${W} not between creases: ${gaps(xs).map((g) => g.toFixed(2))}`);
      ok(gaps(ys).some((g) => near(g, L, T)), `base L ${L} not between creases: ${gaps(ys).map((g) => g.toFixed(2))}`);
      ok([...gaps(xs), ...gaps(ys)].some((g) => near(g, D, T)), `no wall of height D ${D}`);
    } else if (style === 'tort') {
      // as the die maker names it: lid L, W, back wall D (+0.5), base L + 1, front wall and base walls H, all crease to
      // crease; the four gusset diagonals stay partial cuts
      const r = u.resolved;
      const long = (q) => Math.hypot(q[2] - q[0], q[3] - q[1]) > 15;
      const xs = uniq(V.filter(long).map((q) => q[0])), ys = uniq(Hz.filter(long).map((q) => q[1]));
      const gaps = (v) => v.slice(1).map((x, i) => x - v[i]);
      const pairs = (v) => v.flatMap((a, i) => v.slice(i + 1).map((b) => b - a));
      const T = 0.01;
      for (const [nom, what] of [[L, 'lid L'], [D + 0.5, 'back wall D+0.5'], [L + 1, 'base L+1']]) {
        ok(pairs(xs).some((g) => near(g, nom, T)), `${what} ${nom} not between creases: ${gaps(xs).map((g) => g.toFixed(2))}`);
      }
      ok(near(u.bbox.w - xs.at(-1), r.H, T), `front wall ${(u.bbox.w - xs.at(-1)).toFixed(2)} != H ${r.H}`);
      ok(pairs(ys).some((g) => near(g, W, T)), `W ${W} not between creases: ${gaps(ys).map((g) => g.toFixed(2))}`);
      ok(gaps(xs).concat(gaps(ys)).every((g) => g > 0.45), `crease steps shrank below 0.5 mm: ${gaps(xs).concat(gaps(ys)).map((g) => g.toFixed(2))}`);
      ok(u.geom.filter((g) => g.role === 'partial').length === 4, 'expected 4 partial-cut gusset diagonals');
    } else if (style.startsWith('corners')) {
      // base W between the front and back hinges (the rows spanning exactly L), front wall D, side walls hinged one
      // caliper outside the base, blank = L + 2 (t + D + rim) wide, folds at 45°
      const r = u.resolved;
      const rowX = (y) => Hz.filter((s) => near(s[1], y, 1e-6)).flatMap((s) => [s[0], s[2]]);
      const rows = uniq(Hz.map((s) => s[1])).filter((y) => { const xs = rowX(y); return near(Math.max(...xs) - Math.min(...xs), L); });
      ok(rows.length >= 2 && near(rows[1] - rows[0], W), `base W between hinges ${rows.length >= 2 ? (rows[1] - rows[0]).toFixed(3) : '?'} != ${W}`);
      ok(near(rows[0], D), `front wall ${rows[0]?.toFixed(3)} != D ${D}`);
      // side wall hinges: the crease pieces beside the base (a lid crease may share their x further down)
      const colY = (x) => V.filter((s) => near(s[0], x, 1e-6) && Math.min(s[1], s[3]) >= rows[0] - 1e-6 && Math.max(s[1], s[3]) <= rows[1] + 1e-6).flatMap((s) => [s[1], s[3]]);
      const cols = uniq(V.map((s) => s[0])).filter((x) => { const ys = colY(x); return ys.length && near(Math.min(...ys), rows[0] + a) && near(Math.max(...ys), rows[1] - a); });
      ok(cols.length === 2 && near(cols[1] - cols[0], L + 2 * a), `side wall hinges ${cols.length === 2 ? (cols[1] - cols[0]).toFixed(3) : '?'} != L+2t ${L + 2 * a}`);
      ok(near(u.bbox.w, L + 2 * (a + D + r.rim)), `blank width ${u.bbox.w.toFixed(2)} != L+2(t+D+rim) ${L + 2 * (a + D + r.rim)}`);
      const wantH = style === 'corners4' ? 2 * D + 2 * W + a + r.tuck : 2 * D + 2 * W + r.lidExtra + r.skirt;
      ok(near(u.bbox.h, wantH), `blank height ${u.bbox.h.toFixed(2)} != ${wantH}`);
      const diag = cr.filter((s) => !near(s[0], s[2], 1e-6) && !near(s[1], s[3], 1e-6));
      ok(diag.length >= 4 && diag.every((s) => near(Math.abs(s[2] - s[0]), Math.abs(s[3] - s[1]), 1e-6)), `folds not all at 45° (${diag.length})`);
    } else if (style === 'trayEars') {
      // base L x W between creases, walls D (no allowance), walls leaning out by 10°
      const xs = uniq(V.map((s) => s[0])), ys = uniq(Hz.map((s) => s[1]));
      ok(xs.length === 2 && near(xs[1] - xs[0], L), `base L ${xs.length === 2 ? (xs[1] - xs[0]).toFixed(3) : '?'} != ${L}`);
      ok(ys.length === 2 && near(ys[1] - ys[0], W), `base W ${ys.length === 2 ? (ys[1] - ys[0]).toFixed(3) : '?'} != ${W}`);
      ok(near(u.bbox.w, L + 2 * D) && near(u.bbox.h, W + 2 * D), `blank ${u.bbox.w.toFixed(2)}x${u.bbox.h.toFixed(2)} != (L+2D)x(W+2D)`);
      const slanted = cr.filter((s) => !s[4] || (!near(s[0], s[2], 1e-6) && !near(s[1], s[3], 1e-6)));
      ok(slanted.length === 4 && slanted.every((s) => near(Math.abs(s[2] - s[0]) / Math.abs(s[3] - s[1]), Math.tan(Math.PI / 18), 1e-4)), 'wall side creases not at 10°');
    } else if (style === 'pillow') {
      const xs = uniq(V.map((s) => s[0]));
      ok(xs.length === 2 && near(xs[1] - xs[0], W), `glue-side panel ${(xs[1] - xs[0]).toFixed(3)} != W ${W}`);
      ok(near(xs[0], W - u.resolved.trim), `free panel ${xs[0].toFixed(3)} != W - trim`);
      ok(V.every((s) => near(Math.abs(s[3] - s[1]), L)), `body length != L ${L}`);
      const curved = u.geom.filter((g) => g.role === 'crease' && g.cmds.some((c) => c[0] === 'C'));
      ok(curved.length === 4, `expected 4 curved creases, got ${curved.length}`);
      // the glue-side panel's top crease: deepest point = sag below the corner line
      const top = Math.min(...V.map((s) => Math.min(s[1], s[3])));
      const arc = curved.find((g) => near(g.cmds[0][1], xs[0], 1e-6) && near(g.cmds[0][2], top, 1e-6));
      const deep = arc && Math.max(...flatten(arc.cmds, 0.005).map((sg) => sg[3]));
      ok(arc && near(deep - top, u.resolved.creaseSag, 0.02), `crease sag ${arc ? (deep - top).toFixed(3) : '?'} != ${u.resolved.creaseSag}`);
    } else if (style === 'tray') {
      // no allowance: base = L x W, wall = D, fold-in flap = D, on both axes
      const xs = uniq(V.map((s) => s[0])), ys = uniq(Hz.map((s) => s[1]).filter((y, i) => near(Hz[i][1], Hz[i][3], 1e-6)));
      for (const [v, name, nom] of [[xs, 'x', L], [ys, 'y', W]]) {
        ok(v.length === 4, `${name}: expected 4 creases, got ${v.length}`);
        ok(near(v[2] - v[1], nom), `base ${name} ${(v[2] - v[1]).toFixed(3)} != ${nom}`);
        ok(near(v[1] - v[0], D) && near(v[3] - v[2], D), `walls ${name} != D ${D}`);
      }
      const bw = u.bbox.w, bh = u.bbox.h;
      ok(near(bw, L + 4 * D) && near(bh, W + 4 * D), `blank ${bw.toFixed(2)}x${bh.toFixed(2)} != (L+4D)x(W+4D)`);
      ok(cr.length === 12, `expected 12 creases (4 base, 4 fold, 4 ear hinges), got ${cr.length}`);
    } else if (style === 'mailer') {
      const xs = uniq(V.map((s) => s[0])), ys = uniq(Hz.map((s) => s[1]));
      // horizontal: tuck hinge, lid hinge, base top, base bottom
      const [yT, yLid, yBase, yFront] = ys;
      ok(near(yLid - yT, W + 2 * a), `lid ${(yLid - yT).toFixed(3)} != W+2a ${W + 2 * a}`);
      ok(near(yBase - yLid, D + a), `rear wall ${(yBase - yLid).toFixed(3)} != D+a ${D + a}`);
      ok(near(yFront - yBase, W + a), `base W ${(yFront - yBase).toFixed(3)} != W+a ${W + a}`);
      // vertical: inner-wall crease, roll crease, outer wall crease, base L ... mirrored
      const mid = xs.length / 2, left = xs.slice(0, mid), right = xs.slice(mid);
      ok(near(right[0] - left.at(-1), L + a), `base L ${(right[0] - left.at(-1)).toFixed(3)} != L+a ${L + a}`);
      ok(near(right[1] - right[0], D + a), `end wall ${(right[1] - right[0]).toFixed(3)} != D+a ${D + a}`);
      ok(near(left.at(-1) - left.at(-2), D + a), `end wall (left) != D+a`);
      ok(near(right[2] - right[1], u.resolved.roll), `roll ${(right[2] - right[1]).toFixed(3)} != ${u.resolved.roll}`);
      ok(u.geom.filter((g) => g.role === 'cut').length === 5, 'mailer: expected outline + 4 tab slots');
    } else {
      const xs = uniq(V.map((s) => s[0]));
      ok(xs.length === 4, `expected 4 vertical creases, got ${xs.length}`);
      const top = Math.min(...V.map((s) => Math.min(s[1], s[3]))), bot = Math.max(...V.map((s) => Math.max(s[1], s[3])));
      // right end of the body: the outline edge crossing mid-height furthest to the right
      const ym = (top + bot) / 2;
      const x4 = Math.max(...edges.filter((e) => (e[1] - ym) * (e[3] - ym) < 0).map((e) => e[0] + ((ym - e[1]) * (e[2] - e[0])) / (e[3] - e[1])));
      const panels = [xs[1] - xs[0], xs[2] - xs[1], xs[3] - xs[2], x4 - xs[3]];
      const want = [L + a, W + a, L + a, W + a];
      panels.forEach((v, i) => ok(near(v, want[i]), `panel ${i + 1} ${v.toFixed(3)} != ${want[i]}`));
      ok(near(bot - top, D + a), `body height ${(bot - top).toFixed(3)} != D+a ${D + a}`);
      const glue = xs[0] - Math.min(...u.outline.map(([x]) => x));
      ok(near(glue, u.resolved.glue), `glue flap ${glue.toFixed(3)} != ${u.resolved.glue}`);
      if (style !== 'sleeve') {
        const ys = uniq(Hz.map((s) => s[1]));
        const lidTop = ys[0];
        ok(near(top - lidTop, W + a), `top lid ${(top - lidTop).toFixed(3)} != W+a ${W + a}`);
        if (style !== 'crash') ok(near(ys.at(-1) - bot, W + a), `bottom lid ${(ys.at(-1) - bot).toFixed(3)} != W+a`);
        // the tuck lid hinges on P3 (top); bottom on P3 (ste) or P1 (rte)
        const hinge = (y) => Hz.filter((s) => near(s[1], y, 1e-6)).find((s) => near(Math.abs(s[2] - s[0]), L + a));
        ok(hinge(top) && near(Math.min(hinge(top)[0], hinge(top)[2]), xs[2]), 'top lid not hinged on panel 3');
        if (style === 'ste') ok(hinge(bot) && near(Math.min(hinge(bot)[0], hinge(bot)[2]), xs[2]), 'bottom lid not on panel 3');
        if (style === 'rte') ok(hinge(bot) && near(Math.min(hinge(bot)[0], hinge(bot)[2]), xs[0]), 'bottom lid not on panel 1');
      }
      if (style === 'crash') {
        const diag = cr.filter((s) => !near(s[0], s[2], 1e-6) && !near(s[1], s[3], 1e-6));
        ok(diag.length === 2, `expected 2 glue diagonals, got ${diag.length}`);
        for (const s of diag) ok(near(Math.abs(s[2] - s[0]), Math.abs(s[3] - s[1]), 1e-6), 'diagonal not at 45°');
      }
      if (style === 'ste' || style === 'rte') {
        const arcs = u.geom[0].cmds.filter((c) => c[0] === 'C').length;
        ok(arcs >= 4, `expected rounded tuck corners, got ${arcs} curves`);
      }
    }
  }
}

// ---- BIO burger (variant 4) ----
{
  const u = generateUnit('bio', { L: 138.8, W: 195.3, D: 48, variant: 4 });
  ok(near(u.bbox.w, 438.3, 0.1) && near(u.bbox.h, 437.7, 0.1) && u.resolved.variant === 4, `BIO burger blank ${u.bbox.w.toFixed(1)}x${u.bbox.h.toFixed(1)}`);
  const v = generateUnit('bio', { L: 100, W: 80, D: 60, variant: 4 });
  ok(v.bbox.w > 200 && v.resolved.variant === 4, 'BIO burger at another size');
  console.log('BIO burger checked');
}

// ---- lock tongue on the tuck boxes (JobData X0856) ----
for (const style of ['ste', 'rte']) {
  const p = { L: 139.5, W: 22.5, D: 135.5, glue: 15, tuck: 19 };
  const a = generateUnit(style, p), u = generateUnit(style, { ...p, lockTab: 1 });
  const cuts = segs(u, 'cut').filter((s) => s[4]), creases = segs(u, 'crease');
  // two slits (top and bottom tuck), each 3 straight cuts, on top of the plain box's cuts
  ok(segs(u, 'cut').length === segs(a, 'cut').length + 6, `${style} lock: ${segs(u, 'cut').length - segs(a, 'cut').length} slit cuts, 6 expected`);
  const slits = cuts.filter((s) => near(s[1], s[3], 0.01) && near(Math.abs(s[2] - s[0]), 29.4 + 0.6, 0.15));
  ok(slits.length === 2, `${style} lock: ${slits.length} slits 30 wide`);
  const tongues = creases.filter((s) => near(s[1], s[3], 0.01) && near(Math.abs(s[2] - s[0]), 29.4, 0.15));
  ok(tongues.length === 2, `${style} lock: ${tongues.length} tongue hinges 29.4 wide`);
  ok(near(u.bbox.w, a.bbox.w, 0.01) && near(u.bbox.h, a.bbox.h, 0.01), `${style} lock: the tongue stays inside the blank`);
  ok(generateUnit(style, { ...p, lockTab: 1, tuck: 9 }).resolved.lockTab === 1, `${style} lock with a short tuck`);
}
console.log('lock tongue checked');

// ---- count-only nest (GOLD FLOW pricing lays out every stock sheet): a straight tuck 80x40x120 on 72x102 with the
// pricing margins holds 10 in a grid and 11 free-form; the count finds at least the grid, never more than fit ----
{
  const u = generateUnit('ste', { L: 80, W: 40, D: 120 });
  const types = [{ type: 0, outline: u.outline, area: Math.abs(polygonArea(u.outline)), ratio: 1, rotations: [0, 90, 180, 270] }];
  const o = { sheetW: 720, sheetH: 1020, gapX: 4, gapY: 4, margins: { top: 10, bottom: 12, left: 10, right: 10 }, style: 'max' };
  const cache = new Map();
  const a = await nestCount(types, o, cache);
  const b = await nestCount(types, { ...o, sheetW: 360, sheetH: 510 }, cache);
  ok(a.sets >= 10 && a.sets <= 11 && a.placements.length === a.sets, `count 72x102: ${a.sets} sets (10..11 expected)`);
  ok(b.sets === 2 && b.elapsedMs < 4000, `count 36x51: ${b.sets} sets in ${b.elapsedMs} ms (2 expected, warm cache)`);
  console.log(`count-only nest checked (${a.sets} on 72x102, ${b.sets} on 36x51 in ${b.elapsedMs} ms)`);
}

// ---- ear tray locked by a window in each ear (families 21 / 23: MY182120, MY177680) ----
for (const [L, W, D] of [[104, 109, 31.5], [200, 60, 30], [95, 67, 42]]) {
  const a = generateUnit('trayEars', { L, W, D }), u = generateUnit('trayEars', { L, W, D, earWindow: 1 });
  const win = u.geom.filter((g) => g.role === 'cut').length - a.geom.filter((g) => g.role === 'cut').length;
  ok(win === 4, `trayEars ${L}x${W}x${D} window: ${win} windows, 4 expected`);
  ok(near(u.bbox.w, a.bbox.w) && near(u.bbox.h, a.bbox.h) && !u.warnings.length, `trayEars ${L}x${W}x${D} window: blank or warnings changed (${u.warnings.join('; ')})`);
  // each window inside the blank's ear corner square (D x D)
  const ws = u.geom.filter((g) => g.role === 'cut' && g.cmds.length === 6);
  ok(ws.every((g) => g.cmds.every(([, x, y]) => (x < D || x > u.bbox.w - D) && (y < D || y > u.bbox.h - D))), `trayEars ${L}x${W}x${D}: a window outside the ear corners`);
}
console.log('ear windows checked');

// ---- seal end: majors and dust flaps glued shut, both ends ----
{
  const u = generateUnit('sealEnd', { L: 109, W: 29, D: 154, glue: 15 });
  // height: body + 2 x (major + one caliper of hinge step, 0.5)
  ok(near(u.bbox.h, 154.45 + 2 * (u.resolved.major + 0.5), 0.05), `sealEnd height ${u.bbox.h.toFixed(2)}: body + 2 majors expected`);
  ok(near(u.resolved.major, 28.5, 0.01) && u.resolved.dust > 20 && !u.warnings.length, `sealEnd defaults major ${u.resolved.major} dust ${u.resolved.dust} (${u.warnings.join('; ')})`);
  const v = generateUnit('sealEnd', { L: 89, W: 53, D: 172, major: 30, major2: 50 });
  ok(near(v.bbox.h, 172.45 + 100 + 1, 0.05) && !v.warnings.length, `sealEnd inner / outer majors: height ${v.bbox.h.toFixed(2)} (${v.warnings.join('; ')})`);
  ok(generateUnit('sealEnd', { L: 89, W: 53, D: 172, major: 10, major2: 10 }).warnings.length === 1, 'sealEnd: majors that do not meet give a warning');
  console.log('seal end checked');
}

// ---- ear box away from its reference (quote 26/Q00004, 25.10.2026: 250 x 350 x 60 on E came out distorted) ----
// the lid flaps' slanted ends keep the source die's angle (15° at 256 x 162 x 101.5; E's wider fold step flattens it
// a little), the round ears and flap corners follow the wall, and the layout on E creases with E's 3pt rule
{
  const slants = (u) => {
    const P = u.outline, out = [];
    for (let i = 0; i < P.length; i++) {
      const p = P[i], q = P[(i + 1) % P.length], dx = Math.abs(q[0] - p[0]), dy = Math.abs(q[1] - p[1]);
      if (Math.hypot(dx, dy) > 20 && dx > 5 && dy > 2 && Math.max(p[1], q[1]) < u.bbox.h * 0.6) out.push((Math.atan2(dy, dx) * 180) / Math.PI);
    }
    return out;
  };
  for (const [p, lo, hi] of [[{ L: 256, W: 162, D: 101.5 }, 14.9, 15.1], [{ L: 250, W: 350, D: 60, material: 'E' }, 12.5, 15.5], [{ L: 300, W: 200, D: 80 }, 13.5, 15.5]]) {
    const u = generateUnit('earBox', p), s = slants(u);
    ok(s.length === 4 && s.every((v) => v >= lo && v <= hi), `earBox ${p.L}x${p.W}x${p.D}: lid flap slants ${s.map((v) => v.toFixed(1)).join(' / ')}° (${lo}..${hi} expected)`);
  }
  // the ears: as wide as the wall (92.6 at D 101.5) - the blank's top row is the lid front flap with its two ears
  const e = generateUnit('earBox', { L: 250, W: 350, D: 60, material: 'E' });
  const top = e.outline.filter(([, y]) => y < 60 * 0.9), xs = top.map(([x]) => x);
  const lidSpan = Math.max(...xs) - Math.min(...xs);
  ok(lidSpan < 250 + 2 * 60 + 10, `earBox 250x350x60: the lid front flap with its ears spans ${lidSpan.toFixed(1)} (ears follow the wall)`);
  const job = generateJob('earBox', { L: 250, W: 350, D: 60, material: 'E' });
  const r = await runLayout(job, null, { sheetW: 600, sheetH: 1020, gapX: 4, gapY: 4, timeLimit: 5, jobName: 'earBox E', types: [{ type: 0, ratio: 1, rotations: [0, 90, 180, 270] }] });
  ok(r.layout.sets === 1 && r.rules.crease.pt === 3, `earBox on E: ${r.layout.sets} up, crease ${r.rules.crease.pt}pt (3pt expected)`);
  const d = await runLayout(generateJob('earBox', { L: 250, W: 350, D: 60 }), null, { sheetW: 600, sheetH: 1020, gapX: 4, gapY: 4, timeLimit: 5, jobName: 'earBox duplex', types: [{ type: 0, ratio: 1, rotations: [0, 90, 180, 270] }] });
  ok(d.rules.crease.pt === 2, `earBox on duplex: crease ${d.rules.crease.pt}pt (2pt expected)`);
  console.log('ear box away from its reference checked');
}

// ---- material (duplex / E / B) and the lid from the base (owner, 22.10.2026) ----
{
  const { MATERIALS } = await import('../../src/lib/nest/engine/generator/materials.mjs');
  const { lidFor } = await import('../../src/lib/nest/engine/generator/index.mjs');
  const d = generateUnit('ste', { L: 80, W: 40, D: 120, material: 'duplex' }), e = generateUnit('ste', { L: 80, W: 40, D: 120, material: 'E' });
  ok(d.resolved.caliper === 0.45 && e.resolved.caliper === MATERIALS.E.caliper.def, `material sets the caliper: ${d.resolved.caliper} / ${e.resolved.caliper}`);
  ok(e.resolved.glue >= MATERIALS.E.glueFlap.min && d.resolved.glue <= MATERIALS.duplex.glueFlap.max, `glue flap follows the material: ${d.resolved.glue} / ${e.resolved.glue}`);
  ok(e.bbox.w > d.bbox.w + 4 * (MATERIALS.E.caliper.def - 0.45) - 0.01, 'E-flute panels are larger by the thickness');
  ok(generateUnit('ste', { L: 80, W: 40, D: 120, material: 'E', caliper: 1.3 }).resolved.caliper === 1.3, 'a given caliper wins over the material default');
  ok(generateUnit('corners4', { L: 159, W: 215, D: 82 }).resolved.caliper === 0.5, "a style's own default thickness stays on its own board");
  ok(generateUnit('ste', { L: 80, W: 40, D: 120, material: 'B' }).warnings.some((w) => /גל B/.test(w)), 'a board the style is not built for: a warning');
  const m = generateUnit('mailer', { L: 200, W: 150, D: 60, material: 'E' });
  ok(Math.abs(m.resolved.roll - MATERIALS.E.fold180(MATERIALS.E.caliper.def)) < 0.06, `rolled wall = the material's 180° fold: ${m.resolved.roll}`);
  for (const mat of ['duplex', 'E']) {
    const base = { L: 200, W: 150, D: 50, material: mat };
    const u = generateUnit('tray', base), l = lidFor('tray', base);
    const add = 2 * (u.resolved.flare + 2 * u.resolved.caliper + MATERIALS[mat].lidClearance);
    ok(l && Math.abs(l.params.L - (200 + add)) < 0.06 && Math.abs(l.params.W - (150 + add)) < 0.06 && l.params.D === 52, `tray lid (${mat}): ${l && l.params.L}×${l && l.params.W}×${l && l.params.D}`);
  }
  ok(lidFor('ste', { L: 80, W: 40, D: 120 }) === null, 'a style without a lid: null');
  const j = generateJob('tray', { L: 200, W: 150, D: 50 }, { lid: true, lidDepth: 30 });
  ok(j.types.length === 2 && j.types[1].type === 1 && j.generated.lid.params.D === 30, 'base + lid job: two elements, the lid at its depth');
  console.log('materials and lids checked');
}

// ---- nest + PDF + CF2 for one size per style ----
if (outDir) fs.mkdirSync(outDir, { recursive: true });
for (const [style, sizes] of Object.entries(SIZES)) {
  const [L, W, D, caliper] = sizes[0];
  const job = generateJob(style, { L, W, D, caliper });
  const name = jobName(style, { L, W, D });
  const sheet = style === 'mailer' ? [1020, 1420] : [700, 1000];
  const { layout, pdf, cf2 } = await runLayout(job, null, {
    sheetW: sheet[0], sheetH: sheet[1], gapX: 4, gapY: 4, gripper: 'bottom', gripperMm: 12, antiGripperMm: 10, sideMm: 10,
    timeLimit: 6, jobName: name, types: [{ type: 0, ratio: 1, rotations: [0, 90, 180, 270] }],
  });
  ok(layout.sets > 0, `${style}: nothing nested`);
  const text = cf2.text;
  const sub = text.slice(text.indexOf('SUB,'), text.indexOf('END', text.indexOf('SUB,')));
  // straight creases become L entities, curved ones A (arcs)
  const creaseLines = (sub.match(/^L,[\d.]+,2,/gm) || []).length, creaseArcs = (sub.match(/^A,[\d.]+,2,/gm) || []).length;
  const cg = job.types[0].geom.filter((g) => g.role === 'crease'), curvedN = cg.filter((g) => g.cmds.some((c) => c[0] === 'C')).length;
  // collinear folds that meet end to end are one line in the CF2 (a crash bottom's hinge runs across all four panels,
  // as on the die makers' dies)
  const straight = [];
  for (const q of cg.filter((g) => !g.cmds.some((c) => c[0] === 'C'))) splitPath(q.cmds, straight, []);
  const wantLines = mergeLines(straight, 0.05).length;
  ok(creaseLines === wantLines, `${style}: CF2 crease lines ${creaseLines} != ${wantLines}`);
  ok(creaseArcs >= curvedN, `${style}: CF2 crease arcs ${creaseArcs} < ${curvedN}`);
  // other rule types (a die maker's partial cuts) keep their own CF2 type
  const partialN = job.types[0].geom.filter((g) => g.role === 'partial').length;
  if (partialN) ok((sub.match(/^L,[\d.]+,4,/gm) || []).length === partialN, `${style}: CF2 partial-cut lines != ${partialN}`);
  const calls = (text.match(/^C,/gm) || []).length;
  ok(calls === layout.sets, `${style}: CF2 calls ${calls} != sets ${layout.sets}`);
  console.log(`${style}: ${layout.sets} up on ${sheet.join('x')} (${(layout.utilization * 100).toFixed(1)}%), CF2 ${cf2.stats.lines} lines / ${cf2.stats.arcs} arcs, ${calls} calls`);
  if (outDir) {
    fs.writeFileSync(path.join(outDir, `${name}.pdf`), pdf);
    fs.writeFileSync(path.join(outDir, `${name}.cf2`), text);
  }
}
console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
