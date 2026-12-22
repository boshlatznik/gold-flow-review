// Unit detection checks on customer-style files built here from generated dies (no customer files needed):
// one-colour and two-colour drawings of every box style, several parts on a page or on several pages, page borders
// and printer's marks, a crease drawn in the cut colour (joined or turned into a crease), a drawing printed at half
// size with its dimension labels, the set proportions of a file. Real files are checked too when they are present.
//   node tools/test-units.mjs
import { pathToFileURL as goldNestUrl } from 'node:url';
// GOLD FLOW: the reference files (customer files) stay in the GOLD-NEST folder — not in this repo. GOLD_NEST_DIR overrides
const GOLD_NEST = process.env.GOLD_NEST_DIR ? goldNestUrl(`${process.env.GOLD_NEST_DIR}/`) : new URL('../../../../gold-nest/', import.meta.url);
import fs from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { analyze, describe, runLayout } from '../../src/lib/nest/engine/pipeline.mjs';
import { generateUnit } from '../../src/lib/nest/engine/generator/index.mjs';
import { writeSheetPdf } from '../../src/lib/nest/engine/output.mjs';
import { resolveRules } from '../../src/lib/nest/engine/rules.mjs';
import { PT_PER_MM } from '../../src/lib/nest/engine/geom.mjs';

let ok = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); ok++; console.log('ok   ', name); } catch (e) { failed++; console.log('FAIL ', name, '\n     ', e.message); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const sz = (t) => `${t.bbox.w.toFixed(1)}x${t.bbox.h.toFixed(1)}`;
const same = (t, u, tol = 0.5) => Math.abs(t.bbox.w - u.bbox.w) <= tol && Math.abs(t.bbox.h - u.bbox.h) <= tol;
const creases = (t) => t.geom.filter((g) => g.role === 'crease').length;

const BLACK = rgb(0, 0, 0), RED = rgb(1, 0, 0), BLUE = rgb(0, 0, 1);
const d = (cmds, dx, dy, k = 1) => cmds.map((c) => (c[0] === 'Z' ? 'Z' : c[0] + c.slice(1).map((v, i) => (v * k + (i % 2 ? dy : dx)).toFixed(3)).join(' '))).join(' ');
// pages: [[w, h, [{ unit, x, y, k (drawing scale), colour: (g) => rgb }]]] in mm
async function pdfOf(pages, extra) {
  const doc = await PDFDocument.create();
  for (const [w, h, items] of pages) {
    const page = doc.addPage([w * PT_PER_MM, h * PT_PER_MM]);
    for (const { unit, x, y, k = 1, colour } of items) {
      for (const g of unit.geom) page.drawSvgPath(d(g.cmds, x, y, k), { x: 0, y: page.getHeight(), scale: PT_PER_MM, borderColor: colour(g), borderWidth: 0.6 });
    }
    if (extra) await extra(doc, page);
  }
  return Buffer.from(await doc.save());
}
const twoColours = (g) => (g.role === 'cut' ? BLACK : RED);
const oneColour = () => BLACK;

const STYLES = [
  ['ste', { L: 80, W: 40, D: 120, caliper: 0.45 }], ['rte', { L: 120, W: 80, D: 40, caliper: 0.5 }],
  ['crash', { L: 100, W: 60, D: 150, caliper: 0.5 }], ['mailer', { L: 200, W: 150, D: 60, caliper: 1.5 }],
  ['sleeve', { L: 141, W: 41, D: 190, caliper: 0.5 }], ['tray', { L: 129, W: 129, D: 35, caliper: 0.5 }],
  ['trayEars', { L: 133, W: 133, D: 20, caliper: 0.5 }], ['trayEars', { L: 190, W: 140, D: 40, caliper: 0.5 }],
  ['pillow', { L: 156, W: 82, caliper: 0.45 }],
];
for (const [style, p] of STYLES) {
  const u = generateUnit(style, p);
  for (const [label, colour] of [['two colours', twoColours], ['one colour', oneColour]]) {
    await check(`${style} ${p.L}x${p.W}x${p.D ?? ''}, ${label}: found whole (${sz(u)})`, async () => {
      const j = await analyze(await pdfOf([[u.bbox.w + 40, u.bbox.h + 40, [{ unit: u, x: 20, y: 20, colour }]]]));
      expect(j.types.length === 1 && same(j.types[0], u), `found ${j.types.map(sz).join(' + ') || 'nothing'}`);
      expect(creases(j.types[0]) > 0, 'no creases');
    });
  }
}

const tray = generateUnit('tray', { L: 129, W: 129, D: 35, caliper: 0.5 });
const lid = generateUnit('trayEars', { L: 133, W: 133, D: 20, caliper: 0.5 });
const stage = generateUnit('ste', { L: 120, W: 80, D: 40, caliper: 0.45 });
const band = generateUnit('sleeve', { L: 141, W: 41, D: 190, caliper: 0.5 });
const threeParts = (colour) => [[700, 620, [{ unit: tray, x: 20, y: 20, colour }, { unit: lid, x: 320, y: 20, colour }, { unit: stage, x: 20, y: 320, colour }]]];
const sizesOf = (j, units) => units.every((u) => j.types.some((t) => same(t, u)));

for (const [label, colour] of [['two colours', twoColours], ['one colour', oneColour]]) {
  await check(`tray + lid + stage on one page, ${label}: 3 parts`, async () => {
    const j = await analyze(await pdfOf(threeParts(colour)));
    expect(j.types.length === 3 && sizesOf(j, [tray, lid, stage]), `found ${j.types.map(sz).join(' + ')}`);
  });
}

await check('base + band on one page, one colour: the band is kept (a near rectangle, not a table cell)', async () => {
  const base = generateUnit('trayEars', { L: 190, W: 140, D: 40, caliper: 0.5 });
  const j = await analyze(await pdfOf([[700, 300, [{ unit: base, x: 20, y: 20, colour: oneColour }, { unit: band, x: 310, y: 20, colour: oneColour }]]]));
  expect(j.types.length === 2 && sizesOf(j, [base, band]), `found ${j.types.map(sz).join(' + ')}`);
});

await check('three parts inside a page border with registration marks (one colour for all marks): 3 parts', async () => {
  const types = [tray, lid, stage].map((u, i) => ({ ...u, type: i }));
  const at = [[20, 20], [320, 20], [20, 320]];
  const layout = { placements: types.map((t, i) => ({ type: i, rot: 0, matrix: [1, 0, 0, 1, ...at[i]], outline: t.outline.map(([x, y]) => [x + at[i][0], y + at[i][1]]) })) };
  const stub = { page: { view: [0, 0, 0, 0], toMm: [1, 0, 0, 1, 0, 0] }, paths: [], colors: [] };
  const bytes = await writeSheetPdf({ srcBytes: null, parsed: stub, roles: {}, types, layout, opts: { sheetW: 700, sheetH: 650, margins: { top: 10, right: 10, bottom: 10, left: 10 }, rules: resolveRules(), slug: 'test', includeGraphics: false } });
  const j = await analyze(Buffer.from(bytes));
  expect(j.types.length === 3 && sizesOf(j, [tray, lid, stage]), `found ${j.types.map(sz).join(' + ')}`);
});

await check('tray on page 1, lid on page 2: both found, each with its page; artwork of both pages in the layout', async () => {
  const bytes = await pdfOf([[310, 310, [{ unit: tray, x: 20, y: 20, colour: twoColours }]], [215, 215, [{ unit: lid, x: 20, y: 20, colour: twoColours }]]]);
  const j = await analyze(bytes);
  expect(j.types.length === 2 && j.types.map((t) => t.page).join() === '1,2' && sizesOf(j, [tray, lid]), `found ${j.types.map((t) => `p${t.page}:${sz(t)}`).join(' + ')}`);
  const r = await runLayout(j, bytes, { sheetW: 700, sheetH: 1000, gapX: 4, gapY: 4, timeLimit: 5, includeGraphics: true, bleed: 0, types: [{ type: 0, ratio: 1 }, { type: 1, ratio: 1 }] });
  expect(r.layout.sets > 0, 'no sets');
  const out = await PDFDocument.load(r.pdf);
  const res = out.getPage(0).node.Resources().toString();
  expect(/\/Src1\b/.test(res) && /\/Src2\b/.test(res), 'the layout PDF does not embed both source pages');
});

await check('a box split in two by a crease drawn in the cut colour: flagged as one part, joined on request', async () => {
  const box = generateUnit('ste', { L: 80, W: 40, D: 120, caliper: 0.45 });
  // the body's vertical creases, left to right: glue flap, then between panels 1 and 2, ...
  const verticals = box.geom.filter((g) => g.role === 'crease' && Math.abs(g.cmds[0][1] - g.cmds[1][1]) < 1e-6).sort((a, b) => a.cmds[0][1] - b.cmds[0][1]);
  const panelCrease = verticals[1];
  const bytes = await pdfOf([[box.bbox.w + 40, box.bbox.h + 40, [{ unit: box, x: 20, y: 20, colour: (g) => (g.role === 'cut' || g === panelCrease ? BLACK : RED) }]]]);
  const j = await analyze(bytes);
  expect(j.types.length === 2, `expected the split, found ${j.types.map(sz).join(' + ')}`);
  const link = describe(j).links[0];
  expect(link && link.hint, 'no "looks like one part" hint');
  const fixed = await analyze(bytes, null, { asCrease: j.links.flatMap((l) => l.sep) });
  expect(fixed.types.length === 1 && same(fixed.types[0], box), `joined: ${fixed.types.map(sz).join(' + ')}`);
  expect(creases(fixed.types[0]) === creases(box), `creases ${creases(fixed.types[0])}, generated ${creases(box)}`);
});

await check('a glue-flap crease drawn in the cut colour: a cut line crossing the part, turned into a crease', async () => {
  const box = generateUnit('ste', { L: 80, W: 40, D: 120, caliper: 0.45 });
  // the left-most vertical crease is the glue flap's
  const glue = box.geom.filter((g) => g.role === 'crease' && Math.abs(g.cmds[0][1] - g.cmds[1][1]) < 1e-6).sort((a, b) => a.cmds[0][1] - b.cmds[0][1])[0];
  const bytes = await pdfOf([[box.bbox.w + 40, box.bbox.h + 40, [{ unit: box, x: 20, y: 20, colour: (g) => (g.role === 'cut' || g === glue ? BLACK : RED) }]]]);
  const j = await analyze(bytes);
  expect(j.types.length === 1 && (j.types[0].separators || []).length === 1, `crossing lines: ${(j.types[0]?.separators || []).length}`);
  const fixed = await analyze(bytes, null, { asCrease: j.types[0].separators });
  expect(!(fixed.types[0].separators || []).length && creases(fixed.types[0]) === creases(box) && same(fixed.types[0], box), `after the fix: ${creases(fixed.types[0])} creases, ${(fixed.types[0].separators || []).length} crossing`);
});

// a die with its dimension lines and labels, drawn at scale k
async function dimensioned(k) {
  const u = tray, W = u.bbox.w, H = u.bbox.h;
  return pdfOf([[W * k + 80, H * k + 80, [{ unit: u, x: 40, y: 40, k, colour: twoColours }]]], async (doc, page) => {
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const P = (x, y) => [x * PT_PER_MM, page.getHeight() - y * PT_PER_MM];
    const line = (x1, y1, x2, y2) => page.drawLine({ start: { x: P(x1, y1)[0], y: P(x1, y1)[1] }, end: { x: P(x2, y2)[0], y: P(x2, y2)[1] }, color: BLUE, thickness: 0.4 });
    line(40, 30, 40 + W * k, 30); // width, above the die
    const [tx, ty] = P(40 + (W * k) / 2 - 5, 28);
    page.drawText(W.toFixed(1), { x: tx, y: ty, size: 7, font, color: BLUE });
    line(30, 40, 30, 40 + H * k); // height, left of the die, text rotated
    const [vx, vy] = P(28, 40 + (H * k) / 2 + 5);
    page.drawText(H.toFixed(1), { x: vx, y: vy, size: 7, font, color: BLUE, rotate: { type: 'degrees', angle: 90 } });
  });
}

await check('a drawing printed at half size: its dimension labels give the scale, applying it restores the size', async () => {
  const bytes = await dimensioned(0.5);
  const j = await analyze(bytes);
  const s = j.scale[0];
  expect(s.verdict === 'scaled' && Math.abs(s.ratio - 2) < 0.02, `scale check: ${JSON.stringify(s)}`);
  const fixed = await analyze(bytes, null, { scales: { 1: s.ratio } });
  expect(same(fixed.types[0], tray, 1), `after scaling: ${sz(fixed.types[0])}`);
  expect(fixed.scale[0].verdict === 'ok', `check after scaling: ${fixed.scale[0].verdict}`);
});

await check('a drawing at 1:1 with its dimension labels: the labels agree', async () => {
  const j = await analyze(await dimensioned(1));
  expect(j.scale[0].verdict === 'ok' && same(j.types[0], tray), `scale check: ${JSON.stringify(j.scale[0])}`);
});

await check('a file with one tray and two lids: the set proposed as 1 tray + 2 lids', async () => {
  const bytes = await pdfOf([[700, 330, [{ unit: tray, x: 20, y: 20, colour: twoColours }, { unit: lid, x: 320, y: 20, colour: twoColours }, { unit: lid, x: 510, y: 20, colour: twoColours }]]]);
  const r = describe(await analyze(bytes)).types.map((t) => `${t.count}:${t.suggestedRatio}`).join(' ');
  expect(r === '1:1 2:2', `counts:ratios ${r}`);
});

// real files, when they are on this machine
const SAMPLES = process.env.GOLD_NEST_SAMPLES || 'C:/Users/owner/Documents/הזמנות לדוגמא/New folder';
const real = (f) => (fs.existsSync(f) ? fs.readFileSync(f) : null);
const dot159684 = real(`${SAMPLES}/DOT159684_1UP.pdf`), pac = real(`${SAMPLES}/PAC11002-A1.pdf`), dot167158 = real('C:/Users/owner/Downloads/DOT167158_v2.pdf');
if (dot159684) await check('DOT159684_1UP.pdf: the insert on page 2 is found', async () => {
  const j = await analyze(dot159684);
  expect(j.types.length === 2 && j.types[1].page === 2, `found ${j.types.map((t) => `p${t.page}:${sz(t)}`).join(' + ')}`);
});
if (pac) await check('PAC11002-A1.pdf: one box split by a cut-coloured crease is flagged, joined, and scaled to its labels (197.2 wide)', async () => {
  const j = await analyze(pac);
  expect(j.types.length === 2 && describe(j).links[0]?.hint, 'no hint');
  const asCrease = j.links.flatMap((l) => l.sep);
  const joined = await analyze(pac, null, { asCrease });
  expect(joined.types.length === 1, `joined: ${joined.types.map(sz).join(' + ')}`);
  const scaled = await analyze(pac, null, { asCrease, scales: { 1: 197.2 / joined.types[0].bbox.w } });
  expect(scaled.types.length === 1 && Math.abs(scaled.types[0].bbox.h - 223) < 0.5, `scaled: ${scaled.types.map(sz).join(' + ')}`);
});
if (dot167158) await check('DOT167158_v2.pdf: box + stage, the printed dimensions agree with the drawing', async () => {
  const j = await analyze(dot167158);
  expect(j.types.length === 2 && j.scale[0].verdict === 'ok' && j.scale[0].agree >= 5, JSON.stringify(j.scale[0]));
});

// JobData dies (refs/jobdata, internal; skipped when missing): touching one-colour boxes split along the line they
// share, and a lid hinged on a box stays on it (owner, 23.10.2026: the ear box AKK160468 was cut in two)
const jd = (f) => new URL('refs/jobdata/' + f, GOLD_NEST);
for (const [file, want, what] of [
  ['rounded/AKK160468.pdf', [[674, 628.5]], 'an ear box: its lid hinged on the back wall stays on'],
  ['touch/DOT124999.pdf', [[411.4, 422.4], [290.5, 485]], 'two different trays drawn touching: two parts'],
  ['touch/KNC151835.pdf', [[345, 469.2], [345, 469.2]], 'two BIOs tip to tip: two parts'],
  // a tube's last panel fold, crossed at its end by the bottom flap fold, is not a seam (family 14, 23.10.2026)
  ['next/n14-X2975-140×270.pdf', [[202.4, 270.4], [202.4, 270.4], [202.4, 270.4]], 'tuck top / lock bottom, 3 pages: each box whole'],
  ['next/n14-DOT139107-249×404.pdf', [[346.5, 403.8], [346.5, 403.8]], 'tuck top / lock bottom: whole'],
  ['next/n14-DOT159080-215×405.pdf', [[305.5, 405]], 'tuck top / lock bottom with a hang slot: whole'],
]) {
  if (!fs.existsSync(jd(file))) continue;
  await check(`JobData ${file}: ${what}`, async () => {
    const j = await analyze(fs.readFileSync(jd(file)));
    const got = j.types.flatMap((t) => Array(t.count).fill([+t.bbox.w.toFixed(1), +t.bbox.h.toFixed(1)]));
    const key = (a) => a.map((s) => s.slice().sort((x, y) => x - y).join('x')).sort().join(' + ');
    expect(key(got) === key(want), key(got));
  });
}

console.log(`\n${ok} ok${failed ? ` · ${failed} FAILED` : ''}`);
process.exitCode = failed ? 1 : 0;
