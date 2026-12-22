// Accuracy of the single-colour cut/crease classifier against files whose roles are known
// (separate colours or CF2 line types). Every unit is reclassified as if drawn in one colour.
//   node tools/test-autocrease.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCf2 } from '../../src/lib/nest/engine/cf2read.mjs';
import { analyze } from '../../src/lib/nest/engine/pipeline.mjs';
import { extractPieces } from '../../src/lib/nest/engine/shapes.mjs';
import { classifyCreases } from '../../src/lib/nest/engine/autocrease.mjs';
import { SegIndex } from '../../src/lib/nest/engine/raster.mjs';
import { flatten } from '../../src/lib/nest/engine/geom.mjs';

// GOLD FLOW: the die-maker reference files (customer files) stay in the GOLD-NEST folder — not in this repo.
// GOLD_NEST_DIR overrides; default: Documents/gold-nest next to the netiv-test folder
const ROOT = process.env.GOLD_NEST_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'gold-nest');
// four files ship in refs/; the other six are the user's own samples on the original machine
// (GOLD_NEST_SAMPLES points at another folder). Missing files are skipped, the total says how many ran.
const SAMPLES = process.env.GOLD_NEST_SAMPLES || 'C:/Users/owner/Documents/הזמנות לדוגמא/New folder';
const FILES = [
  path.join(ROOT, 'refs/RE__DOT164459/DOT164459.cf2'),
  path.join(ROOT, 'refs/RE__DOT165746-V4_6UP/DOT165746_v5.cf2'),
  path.join(ROOT, 'refs/FW__TAMARA/DOT166449.cf2'),
  path.join(ROOT, 'refs/FW__TAMARA/DOT166450.cf2'),
  'C:/Users/owner/Downloads/DOT167158_v2.pdf',
  ...['DOT159684_1UP.pdf', 'PAC13003-D8.pdf', 'body butter.pdf', 'PAC11002-A1.pdf'].map((f) => path.join(SAMPLES, f)),
  ...(fs.existsSync(SAMPLES) ? fs.readdirSync(SAMPLES).filter((f) => f.includes('344')).map((f) => path.join(SAMPLES, f)) : []),
].filter((f) => fs.existsSync(f));

let T = { cc: 0, ck: 0, kc: 0, kk: 0 }; // truth cut->cut, cut->crease, crease->cut, crease->crease (mm)
for (const f of FILES) {
  let parsed, roles;
  if (/\.cf2$/i.test(f)) ({ parsed, roles } = parseCf2(fs.readFileSync(f, 'utf8')));
  else ({ parsed, roles } = await analyze(fs.readFileSync(f)));
  const truthCut = parsed.paths.filter((p) => roles[p.color] === 'cut').flatMap((p) => p.segs);
  const truthCrease = parsed.paths.filter((p) => ['crease', 'rcrease', 'perf', 'partial'].includes(roles[p.color])).flatMap((p) => p.segs);
  const iCut = new SegIndex(truthCut), iCrease = new SegIndex(truthCrease);
  const truthAt = (x, y) => {
    const a = iCut.nearest(x, y, 0.3), b = iCrease.nearest(x, y, 0.3);
    if (a && b) return Math.hypot(a[0] - x, a[1] - y) <= Math.hypot(b[0] - x, b[1] - y) ? 'cut' : 'crease';
    return a ? 'cut' : b ? 'crease' : null;
  };
  const types = extractPieces(parsed, roles);
  const r = { cc: 0, ck: 0, kc: 0, kk: 0, miss: 0 };
  for (const t of types) {
    const mono = t.geom.map((g) => ({ role: 'cut', cmds: g.cmds }));
    for (const g of classifyCreases(mono, t.outline)) {
      for (const s of flatten(g.cmds, 0.1)) {
        const L = Math.hypot(s[2] - s[0], s[3] - s[1]);
        const truth = truthAt((s[0] + s[2]) / 2, (s[1] + s[3]) / 2);
        if (!truth) { r.miss += L; continue; }
        const k = (truth === 'cut' ? 'c' : 'k') + (g.role === 'cut' ? 'c' : 'k');
        r[k] += L;
      }
    }
  }
  for (const k of ['cc', 'ck', 'kc', 'kk']) T[k] += r[k];
  const pct = (a, b) => (a + b ? ((100 * a) / (a + b)).toFixed(1) + '%' : '-');
  console.log(path.basename(f).padEnd(34), 'cut ok', pct(r.cc, r.ck).padStart(6), ' crease ok', pct(r.kk, r.kc).padStart(6),
    ` (cut->crease ${r.ck.toFixed(0)}mm, crease->cut ${r.kc.toFixed(0)}mm)`);
}
const pct = (a, b) => ((100 * a) / (a + b)).toFixed(1) + '%';
console.log(`TOTAL (${FILES.length} files)`.padEnd(34), 'cut ok', pct(T.cc, T.ck).padStart(6), ' crease ok', pct(T.kk, T.kc).padStart(6));
