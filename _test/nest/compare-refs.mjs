// Regression check against die makers' finished layouts:
// takes ONE unit out of each reference (CF2 or PDF), re-nests it from scratch on the press sheet
// and compares the number of ups and the knife-to-knife size with the reference.
//   node tools/compare-refs.mjs [outDir]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCf2 } from '../../src/lib/nest/engine/cf2read.mjs';
import { analyze, runLayout } from '../../src/lib/nest/engine/pipeline.mjs';
import { extractPieces } from '../../src/lib/nest/engine/shapes.mjs';
import { flatten, bboxOfSegs } from '../../src/lib/nest/engine/geom.mjs';

// GOLD FLOW: the die-maker reference files (customer files) stay in the GOLD-NEST folder — not in this repo.
// GOLD_NEST_DIR overrides; default: Documents/gold-nest next to the netiv-test folder
const ROOT = process.env.GOLD_NEST_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'gold-nest');
const OUT = process.argv[2] || path.join(ROOT, 'tmp', 'compare');
fs.mkdirSync(OUT, { recursive: true });

// Reference cases: file, how to get one unit, reference ups and knife-to-knife size (mm)
const CASES = [
  { name: 'DOT164459 (BIO Shnitzel)', file: 'refs/RE__DOT164459/DOT164459.cf2', ups: 4, k2k: [895, 688] },
  { name: 'DOT165746 (Tray Lid 6UP)', file: 'refs/RE__DOT165746-V4_6UP/DOT165746_v5.cf2', ups: 6, k2k: [945, 630] },
  { name: 'DOT166449 (Tamara Tray)', file: 'refs/FW__TAMARA/DOT166449.cf2', ups: 1, k2k: [684, 597] },
  // the lid file holds the tray too, on page 2
  { name: 'DOT166450 (Tamara Lid)', file: 'refs/FW__TAMARA/die line_gold.pdf', page: 1, ups: 1, k2k: [558, 473] },
  { name: 'MY155167 (tort box)', file: 'refs/tort/155167.CF2', ups: 4, k2k: [894, 560.5] },
  { name: 'Bisscotti Small 4UP', file: 'refs/Bisscotti_Small_4UP/Bisscotti_Small_4UP.pdf', ups: 4, grid: [2, 2], k2k: [883, 710] },
  // the reference is 710 tall on a 720 sheet, so it was laid out with ~5 mm margins
  { name: 'Bisscotti-5mm Small 4UP (5mm margins)', file: 'refs/Bisscotti_Small_4UP/Bisscotti_Small_4UP.pdf', ups: 4, grid: [2, 2], k2k: [883, 710], margins: { gripperMm: 5, antiGripperMm: 5, sideMm: 5 } },
];

// A single-colour multi-up (cut and crease in one colour) cannot be split by colour; for the test
// we cut one cell out of the cols x rows grid of the drawing, like a customer's one-up file.
function oneCell(parsed, roles, cols, rows) {
  const segs = parsed.paths.filter((p) => roles[p.color] === 'cut').flatMap((p) => p.segs);
  const bb = bboxOfSegs(segs);
  const cw = bb.w / cols, ch = bb.h / rows;
  const inCell = (x, y) => x >= bb.x0 - 1 && x <= bb.x0 + cw + 0.6 && y >= bb.y0 - 1 && y <= bb.y0 + ch + 0.6;
  const paths = parsed.paths.filter((p) => p.segs.length && p.segs.every((s) => inCell(s[0], s[1]) && inCell(s[2], s[3])));
  paths.forEach((p, i) => (p.id = i));
  return { ...parsed, paths };
}

const opts = {
  sheetW: 1020, sheetH: 720, gripper: 'bottom', gripperMm: 12, antiGripperMm: 10, sideMm: 10,
  gapX: 0, gapY: 0, timeLimit: +(process.env.T || 20),
};

const rows = [];
const only = process.env.ONLY;
for (const c of CASES) {
  if (only && !c.name.includes(only)) continue;
  const file = path.join(ROOT, c.file);
  let parsed, roles, types, bytes = null;
  if (/\.cf2$/i.test(file)) {
    ({ parsed, roles } = parseCf2(fs.readFileSync(file, 'utf8')));
    types = extractPieces(parsed, roles);
  } else {
    bytes = fs.readFileSync(file);
    ({ parsed, roles, types } = await analyze(bytes));
    if (c.grid) { parsed = oneCell(parsed, roles, ...c.grid); types = extractPieces(parsed, roles); }
  }
  // the one-up: the biggest unit type (on the case's page), a single copy
  const pool = c.page ? types.filter((t) => (t.page || 1) === c.page) : types;
  const unit = pool.reduce((a, b) => (b.area > a.area ? b : a));
  const job = { parsed, roles, types: [{ ...unit, type: 0, count: 1 }], hasArtwork: false };
  const res = {};
  for (const style of ['max', 'grid']) {
    const r = await runLayout(job, null, { ...opts, ...(c.margins || {}), style, jobName: c.name.split(' ')[0], types: [{ type: 0, ratio: 1, rotations: [0, 90, 180, 270] }] });
    res[style] = r;
    if (r.pdf) fs.writeFileSync(path.join(OUT, `${c.name.split(' ')[0]}_${style}.pdf`), r.pdf);
    if (r.cf2) fs.writeFileSync(path.join(OUT, `${c.name.split(' ')[0]}_${style}.cf2`), r.cf2.text);
  }
  const fmt = (r) => r.layout.sets ? `${r.layout.sets} (${r.layout.used.w.toFixed(0)}x${r.layout.used.h.toFixed(0)})${r.layout.regular ? ' grid' : ''}` : '0';
  rows.push({
    name: c.name, unit: `${unit.bbox.w.toFixed(1)}x${unit.bbox.h.toFixed(1)}`, detected: types.reduce((s, t) => s + t.count, 0),
    ref: `${c.ups}${c.k2k ? ` (${c.k2k.join('x')})` : ''}`, max: fmt(res.max), grid: fmt(res.grid),
    verdict: Math.max(res.max.layout.sets, res.grid.layout.sets) >= c.ups ? (Math.max(res.max.layout.sets, res.grid.layout.sets) > c.ups ? 'BETTER' : 'SAME') : 'WORSE',
  });
  console.log(JSON.stringify(rows[rows.length - 1]));
}
fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(rows, null, 2));
