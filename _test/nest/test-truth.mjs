// The truth on other die makers' dies (JobData): exact, structure match, none. Slow (about a minute a die).
//   node tools/test-truth.mjs
import fs from 'node:fs';
import { dieTruth } from '../../src/lib/nest/engine/generator/truth.mjs';

const CASES = [
  // the 4 corners' gusset die (AKK156106) by another die maker: exact once the tuck and flaps are fitted too
  { file: 'refs/jobdata/burger/f22-DOT156792.pdf', match: 'exact', style: 'corners4' },
  { file: 'refs/jobdata/burger/f22-DOT157690.pdf', match: 'exact', style: 'corners4' },
  // a tuck box with a lock tongue: by the mean nearer the mailer; with its own tuck and glue flap fitted, a straight tuck
  { file: 'refs/jobdata/X0856.cf2', match: 'exact', style: 'ste' },
  // a glued-end carton (family 17), a locked ear tray (family 23, the ears on the long walls)
  { file: 'refs/jobdata/next/n17-DOT157134-302×275.pdf', match: 'exact', style: 'sealEnd' },
  { file: 'refs/jobdata/next/n23-MY176651-130×290.pdf', match: 'exact', style: 'trayEars' },
  // a tuck top with a lock bottom of another die maker (family 14, whole since the splitter fix): its bottom flaps,
  // drawn without the 1-2-3 hooks, are neither the 1-2-3 nor the crash bottom; counted fold by fold with their angles
  // (25.10.2026) it is no style (it came out a structure match by fold length alone, the two bottoms level at 1.82)
  { file: 'refs/jobdata/next/n14-X2975-140×270.pdf', match: 'none', style: 'none' },
  { file: 'refs/jobdata/next/n14-X2975-140×270.pdf', expectStyle: 'crash', match: 'none', style: 'none' },
  // the corner-glued tray with lid (family 24): exact once its ears and skirt are fitted
  { file: 'refs/jobdata/next/n24-W8949-345×495.pdf', match: 'exact', style: 'corners6' },
  // the standard crash-lock bottom (JobData family 1), the tuck lid beside the glue flap; and the one from family 14
  { file: 'refs/jobdata/crash/DOT158571-357x244.pdf', match: 'exact', style: 'crash' },
  { file: 'refs/jobdata/next/n14-DOT159080-215×405.pdf', match: 'exact', style: 'crash' },
  // METUKA MY175551 (cake box with a window, a scalloped front and half-moons in its lid): the tort with its lid as long
  // as its wall; by its folds, the window and the half-moons left out (owner, 25.10.2026)
  { file: 'refs/metuka/METUKA_MY175551_1UP.pdf', match: 'structure', style: 'tort' },
  // X0856 is no mailer (nearer it than the tuck on the mean of everything), AKK153278 no ear tray (0.79 on the mean,
  // a third of its folds matching nothing)
  { file: 'refs/jobdata/X0856.cf2', expectStyle: 'mailer', match: 'none', style: 'none' },
  { file: 'refs/jobdata/next/n22-AKK153278_Cover_D-452×257.pdf', expectStyle: 'trayEars', match: 'none', style: 'none' },
  // and three boxes that are no tort, even when the tort is named: their folds lie elsewhere
  { file: 'refs/jobdata/X0856.cf2', expectStyle: 'tort', match: 'none', style: 'none' },
  { file: 'refs/jobdata/next/n22-AKK153278_Cover_D-452×257.pdf', expectStyle: 'tort', match: 'none', style: 'none' },
  { file: 'refs/jobdata/next/n14-X2975-140×270.pdf', expectStyle: 'tort', match: 'none', style: 'none' },
  // another box: none
  { file: 'refs/jobdata/fam1/AKK154741.pdf', match: 'none', style: 'none' },
  // a cover with rolled end walls: the rolled tray (its long walls end in wider corner flaps: 1.4 mm on the outline)
  { file: 'refs/jobdata/next/n22-AKK153278_Cover_D-452×257.pdf', match: 'exact', style: 'rolledTray' },
];

let fails = 0;
for (const c of CASES) {
  if (!fs.existsSync(c.file)) { console.log(`skip ${c.file} (not here)`); continue; }
  const r = await dieTruth(fs.readFileSync(c.file), c.expectStyle ? { expectStyle: c.expectStyle } : {});
  const ok = r.match === c.match && [].concat(c.style).includes(r.style);
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${c.file.split('/').pop()}: ${r.match} ${r.style} (mean ${r.mean}${r.structure ? `, folds ${r.structure.foldMean}` : ''}) expected ${c.match} ${c.style}${c.expectStyle ? ` (as ${c.expectStyle})` : ''}  [${Math.round(r.ms / 1000)}s]`);
}
console.log(fails ? `${fails} failed` : 'truth checks passed');
process.exit(fails ? 1 : 0);
