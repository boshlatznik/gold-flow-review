// The reverse check (owner, 20.10.2026): the models answer from the photos first; only then the die maker's file gives
// the truth, the answers are scored, the winner is the closest (the faster within a tie), and each model learns its
// skill from its own misses. No API key needed (fake models).   node tools/test-calibration.mjs
import assert from 'node:assert/strict';
import { generateJob } from '../../src/lib/nest/engine/generator/index.mjs';
import { runLayout } from '../../src/lib/nest/engine/pipeline.mjs';
import { loadDie, dieTruth } from '../../src/lib/nest/engine/generator/truth.mjs';
import { scoreAnswer, rankModels, learnSize, learnSkill, checkBench, TIE } from '../../src/lib/nest/engine/generator/calibration.mjs';
import { applySkill, skillPrompt } from '../../src/lib/nest/engine/generator/skill.mjs';
import { suggestFromPhotos } from '../../src/lib/nest/engine/generator/photo.mjs';

let ok = 0;
const check = async (name, fn) => {
  try { await fn(); ok++; console.log('ok   ', name); } catch (e) { console.log('FAIL ', name, '\n     ', e.stack || e.message); process.exitCode = 1; }
};

// a die maker's file: a generated die, one up on a small sheet, written as CF2
async function dieFile(style, params) {
  const { cf2 } = await runLayout(generateJob(style, params), null, {
    sheetW: 400, sheetH: 400, gapX: 4, gapY: 4, gripper: 'bottom', gripperMm: 12, antiGripperMm: 10, sideMm: 10,
    timeLimit: 2, jobName: 'T', types: [{ type: 0, ratio: 1, rotations: [0] }],
  });
  return Buffer.from(cf2.text, 'latin1');
}

const TRAY = { L: 129, W: 121, D: 35, caliper: 0.5 };
const die = await loadDie(await dieFile('tray', TRAY));
const truth = await dieTruth(die, { expectStyle: 'tray', guesses: [{ style: 'tray', L: 133, W: 118, D: 36 }] });
const answer = (o) => ({ known: true, style: 'tray', L: TRAY.L, W: TRAY.W, D: TRAY.D, caliper: 0.5, features: ['בסיס', 'דפנות כפולות', 'אוזני פינה'], ...o });

await check('the truth from the die maker\'s file: the style, and the sizes that rebuild its die', () => {
  assert.equal(truth.style, 'tray');
  assert.ok(truth.mean < 0.1, `mean ${truth.mean}`);
  for (const k of ['L', 'W', 'D']) assert.ok(Math.abs(truth.params[k] - TRAY[k]) < 0.3, `${k} ${truth.params[k]} != ${TRAY[k]}`);
  assert.equal(truth.conflict, '');
});

await check('the user named a style the die is not: a conflict, and the truth is "none"', async () => {
  const t = await dieTruth(die, { expectStyle: 'pillow' });
  assert.equal(t.style, 'none');
  assert.match(t.conflict, /pillow/);
});

await check('no check without the die maker\'s file', () => {
  assert.throws(() => scoreAnswer(answer(), truth, null), /קובץ הסכין/);
  assert.throws(() => checkBench([{ case: 'A', model: 'm', ms: 1, answer: answer() }], { A: truth }, {}), /חסר קובץ PDF \/ CF2 ל-A/);
});

await check('scores: right style and sizes 100; 5% off 85; wrong style 0; an error 0; "none" for a die that is none 70', () => {
  const exact = scoreAnswer(answer(), truth, die);
  assert.ok(exact.styleOk && exact.score > 99 && exact.dieMean < 0.1, JSON.stringify(exact));
  const off = scoreAnswer(answer({ L: TRAY.L * 1.05, W: TRAY.W * 1.05, D: TRAY.D * 1.05 }), truth, die);
  assert.ok(Math.abs(off.score - 85) < 0.5 && Math.abs(off.sizeErr - 0.05) < 0.001 && off.dieMean > 2, JSON.stringify(off));
  assert.equal(scoreAnswer(answer({ style: 'mailer' }), truth, die).score, 0);
  assert.equal(scoreAnswer(answer({ known: false, style: null }), truth, die).score, 0);
  assert.equal(scoreAnswer({ error: 'timeout' }, truth, die).score, 0);
  const none = { ...truth, style: 'none', params: null };
  const said = scoreAnswer({ known: false, style: null, L: 100, W: 90, D: 30 }, none, die);
  assert.deepEqual([said.styleOk, said.score], [true, 70]);
});

await check('the winner: the highest score; within TIE points the faster one', () => {
  const r = rankModels([
    { model: 'slow-best', score: 95, avgMs: 30000 },
    { model: 'fast-close', score: 95 - TIE / 2, avgMs: 5000 },
    { model: 'fast-far', score: 80, avgMs: 2000 },
  ]);
  assert.deepEqual(r.map((x) => x.model), ['fast-close', 'slow-best', 'fast-far']);
});

const blanks = (f, noise = () => 0) => [[129, 121, 35], [190, 140, 40], [82, 156, 0], [300, 200, 60]].map(([L, W, D], i) => ({
  case: `c${i}`, pairs: Object.entries({ L, W, D }).filter(([, v]) => v).map(([key, v]) => ({ key, truth: v, said: v * (f + noise(i, key)) })),
}));

await check('a constant 5% miss is learned from 3+ blanks and corrected; noise is not; 2 blanks are not enough', () => {
  const s = learnSize(blanks(1.05, (i) => [0.004, -0.003, 0.002, -0.004][i]));
  assert.equal(s.kind, 'scale');
  assert.ok(Math.abs(s.factor - 1.05) < 0.005 && s.before > 0.045 && s.after < 0.008, JSON.stringify(s));
  const noise = learnSize(blanks(1, (i, k) => ({ L: [0.06, -0.05, 0.04, -0.06], W: [-0.05, 0.06, -0.04, 0.05], D: [0.03, -0.06, 0, 0.05] })[k][i]));
  assert.equal(noise.kind, 'none', JSON.stringify(noise));
  assert.equal(learnSize(blanks(1.05).slice(0, 2)).kind, 'none');
  // a fixed mm miss on one size (D measured 3 mm long): mm per size
  const off = learnSize([[129, 121, 35], [190, 140, 40], [100, 80, 60], [300, 200, 25]].map(([L, W, D], i) => ({
    case: `o${i}`, pairs: [{ key: 'L', truth: L, said: L }, { key: 'W', truth: W, said: W }, { key: 'D', truth: D, said: D + 3 }],
  })));
  assert.equal(off.kind, 'offset', JSON.stringify(off));
  assert.equal(off.offsets.D, 3);
});

await check('what a model keeps missing goes to its prompt: a confused style with the winner\'s parts list, "none" for known styles, L and W swapped', () => {
  const truths = {
    a: { style: 'tray', params: { L: 129, W: 121, D: 35 }, size: [269, 261] },
    b: { style: 'none', params: null, size: [158, 297] },
    c: { style: 'trayEars', params: { L: 190, W: 140, D: 40 }, size: [270, 220] },
  };
  const t = (c, a, ok = false) => ({ case: c, ms: 5000, answer: { confidence: 'high', ...a }, score: { styleOk: ok } });
  const winnerTries = [t('a', { known: true, style: 'tray', features: ['בסיס מרובע', 'דפנות כפולות', 'ארבע אוזני פינה'] }, true)];
  const tries = [
    t('a', { known: true, style: 'mailer' }), t('a', { known: true, style: 'mailer' }),
    t('b', { known: true, style: 'corners6' }), t('b', { known: true, style: 'tray' }),
    t('c', { known: true, style: 'trayEars', L: 140, W: 190, D: 40 }, true), t('c', { known: true, style: 'trayEars', L: 141, W: 189, D: 40 }, true),
  ];
  const s = learnSkill('m', tries, { truths, winner: 'w', winnerTries });
  const p = skillPrompt(s);
  assert.match(p, /tray .* was answered as mailer .*\(2 times\).*listed its parts: בסיס מרובע; דפנות כפולות; ארבע אוזני פינה/);
  assert.match(p, /none of the styles was answered as corners6/);
  assert.match(p, /You named a style in 2 of 2 answers/);
  assert.match(p, /You swapped L and W 2 times/);
  assert.ok(s.notes.length <= 6 && s.summary.some((l) => /מתבלבל: tray ← ענה mailer \(2\)/.test(l)), s.summary.join('\n'));
  assert.equal(s.size.kind, 'none');
});

await check('stable between repeats: one repeat is enough; a style that flips keeps two', () => {
  const truths = Object.fromEntries(['a', 'b', 'c'].map((c) => [c, { style: 'tray', params: { L: 129, W: 121, D: 35 }, size: [269, 261] }]));
  const two = (c, d = 0) => [0, 1].map((r) => ({ case: c, ms: 4000, answer: { known: true, style: r && d === 'flip' ? 'mailer' : 'tray', L: 129 + (r ? +d || 0 : 0), W: 121, D: 35 }, score: { styleOk: true } }));
  assert.equal(learnSkill('m', [...two('a'), ...two('b'), ...two('c')], { truths }).repeats, 1);
  assert.equal(learnSkill('m', [...two('a'), ...two('b', 'flip'), ...two('c')], { truths }).repeats, 2);
});

await check('the skill in the photo call: its notes in the prompt, sizes corrected, the model\'s own numbers kept', async () => {
  const skill = { model: 'fake', learnedAt: '2026-10-20T00:00:00Z', cases: 4, size: { kind: 'scale', factor: 1.05 }, notes: ['A blank that is tray was answered as mailer.'] };
  let sent = '';
  const call = async (content) => {
    sent = content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    return { json: { features: ['בסיס', 'דפנות כפולות', 'אוזניים'], style: 'tray', fit: 'exact', unexplained: [], L: 135.5, W: 127, D: 36.8, caliper: 0.5, rulerFound: true, confidence: 'high', notes: '', blank: { cols: [], rows: [], cells: [] } }, model: 'fake' };
  };
  const jpeg = { bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), mediaType: 'image/jpeg' };
  const r = await suggestFromPhotos([jpeg], { call, skill });
  assert.match(sent, /Notes for you from earlier checks of your own answers .*\(4 blanks\):\n- A blank that is tray was answered as mailer\./);
  assert.deepEqual([r.L, r.W, r.D], [129, 121, 35]);
  assert.deepEqual(r.raw, { L: 135.5, W: 127, D: 36.8 });
  assert.equal(r.corrected.length, 3);
  // without a skill: the prompt and the numbers as before
  const plain = await suggestFromPhotos([jpeg], { call });
  assert.doesNotMatch(sent, /Notes for you/);
  assert.deepEqual([plain.L, plain.raw], [135.5, undefined]);
  // a box that is none of the styles: its numbers do not build the die, nothing is corrected
  assert.equal(applySkill({ known: false, style: null, L: 100 }, skill).L, 100);
});

await check('the whole check: tries scored against the file, models ranked, the winner, each model\'s skill', () => {
  const none = { ...truth, style: 'none', params: null };
  const tries = [];
  for (const rep of [1, 2]) {
    tries.push({ case: 'T', model: 'exact-slow', ms: 30000, answer: answer() });
    tries.push({ case: 'T', model: 'big-fast', ms: 6000, answer: answer({ L: 135.5, W: 127, D: 36.8 }) });
    tries.push({ case: 'N', model: 'exact-slow', ms: 30000, answer: answer({ known: false, style: null }) });
    tries.push({ case: 'N', model: 'big-fast', ms: 6000, answer: answer() });
  }
  const r = checkBench(tries, { T: truth, N: none }, { T: die, N: die });
  assert.equal(r.winner, 'exact-slow');
  assert.ok(tries.every((t) => t.score && typeof t.score.score === 'number'));
  assert.deepEqual(r.lines.map((l) => l.model), ['exact-slow', 'big-fast']);
  assert.match(skillPrompt(r.skills['big-fast']), /none of the styles was answered as tray/);
  assert.equal(r.skills['exact-slow'].notes.length, 0);
});

console.log(`\n${ok} ok`);
